//! Subscription limits (5-hour, weekly) of the agents that save them locally.
//!
//! Claude Code, Codex and Grok CLI write their last reading to disk. Tally only
//! reads those files: no token, no network call, nothing written. The formats are
//! undocumented, so an unknown shape means "no limits", never an error.

mod claude;
mod codex;
mod grok;

use crate::settings::Settings;
use crate::AppState;
use chrono::DateTime;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter};

const HOUR_MS: i64 = 3_600_000;
const SESSION_MS: i64 = 5 * HOUR_MS;
const WEEK_MS: i64 = 7 * 24 * HOUR_MS;
/// Too early in a window, a pace says nothing.
const MIN_ELAPSED: f64 = 0.05;

/// One window as last read, before looking at the clock.
#[derive(Debug, Clone, PartialEq)]
pub struct Reading {
    pub id: String,
    pub label: String,
    /// As the agent shows it, sometimes rounded.
    percent: f64,
    precise: f64,
    pub resets_ms: Option<i64>,
    length_ms: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    pub agent: &'static str,
    pub fetched_ms: i64,
    plan: Option<String>,
    pub readings: Vec<Reading>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Window {
    pub id: String,
    pub label: String,
    pub percent: f64,
    pub resets_ms: Option<i64>,
    pub length_ms: i64,
    /// The window ended after the last reading: usage since then is unknown.
    pub reset: bool,
    /// Percentage expected at the reset, at the average pace of this window.
    pub projected: Option<f64>,
    /// When the limit is reached at that pace, if that is before the reset.
    pub runs_out_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Limits {
    pub agent: &'static str,
    pub plan: Option<String>,
    pub fetched_ms: i64,
    pub windows: Vec<Window>,
}

fn ms(iso: Option<&str>) -> Option<i64> {
    DateTime::parse_from_rfc3339(iso?).ok().map(|d| d.timestamp_millis())
}

/// `max_5x` → `Max 5x`.
fn title(raw: &str) -> Option<String> {
    let mut chars = raw.chars();
    let first = chars.next()?;
    Some(first.to_uppercase().chain(chars).collect::<String>().replace('_', " "))
}

/// The last line holding `needle` that `parse` accepts. Logs reach tens of
/// megabytes, so only the end is read: a little first, then more.
fn last_line<T>(path: &Path, needle: &str, parse: impl Fn(&str) -> Option<T>) -> std::io::Result<Option<T>> {
    let mut file = std::fs::File::open(path)?;
    let size = file.metadata()?.len();
    for tail in [256 * 1024, 8 * 1024 * 1024] {
        let start = size.saturating_sub(tail);
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = Vec::new();
        file.by_ref().take(size - start).read_to_end(&mut bytes)?;
        let text = String::from_utf8_lossy(&bytes);
        // Cut lines, at either end, are not valid JSON: `parse` refuses them.
        if let Some(found) = text.lines().rev().filter(|l| l.contains(needle)).find_map(&parse) {
            return Ok(Some(found));
        }
        if start == 0 {
            break;
        }
    }
    Ok(None)
}

impl Snapshot {
    /// What the reading means at `now`.
    pub fn at(&self, now: i64) -> Limits {
        let windows = self.readings.iter().map(|r| r.at(self.fetched_ms, now)).collect();
        Limits { agent: self.agent, plan: self.plan.clone(), fetched_ms: self.fetched_ms, windows }
    }
}

impl Reading {
    fn at(&self, fetched: i64, now: i64) -> Window {
        let reset = self.resets_ms.is_some_and(|r| r <= now);
        let mut w = Window {
            id: self.id.clone(),
            label: self.label.clone(),
            percent: if reset { 0.0 } else { self.percent },
            resets_ms: self.resets_ms.filter(|_| !reset),
            length_ms: self.length_ms,
            reset,
            projected: None,
            runs_out_ms: None,
        };
        let Some(end) = w.resets_ms else { return w };
        // The pace is measured when the percentage was, not now.
        let start = end - self.length_ms;
        let elapsed = (fetched - start) as f64;
        if elapsed / self.length_ms as f64 >= MIN_ELAPSED && self.precise > 0.0 {
            w.projected = Some((self.precise / elapsed * self.length_ms as f64).max(self.percent));
            let full = start + (elapsed * 100.0 / self.precise) as i64;
            // Already passed without a newer reading: the estimate was wrong, drop it.
            if self.precise < 100.0 && full < end && full > now {
                w.runs_out_ms = Some(full);
            }
        }
        w
    }
}

/// Last reading of each file, with the modification time it was read at.
#[derive(Default)]
pub struct Reader(HashMap<PathBuf, (SystemTime, Option<Snapshot>)>);

impl Reader {
    /// The latest reading of every agent, rereading only files that changed.
    pub fn read(&mut self, settings: &Settings) -> Vec<Snapshot> {
        type Read = fn(&Path) -> anyhow::Result<Option<Snapshot>>;
        let sources: [(Vec<PathBuf>, Read); 3] = [
            (claude::files(), claude::read),
            (codex::files(settings), codex::read),
            (grok::files(settings), grok::read),
        ];
        let mut seen = HashMap::new();
        let mut out = Vec::new();
        for (files, read) in sources {
            let mut latest: Option<Snapshot> = None;
            for path in files {
                let old = self.0.remove(&path);
                let modified = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
                let entry = match (modified, old) {
                    (Some(m), Some(old)) if old.0 == m => old,
                    (Some(m), old) => match read(&path) {
                        Ok(snapshot) => (m, snapshot),
                        // Caught mid-write: keep the last reading and try again next time.
                        Err(_) => (SystemTime::UNIX_EPOCH, old.and_then(|o| o.1)),
                    },
                    (None, Some(old)) => old,
                    (None, None) => continue,
                };
                if let Some(s) = &entry.1 {
                    if latest.as_ref().is_none_or(|l| s.fetched_ms > l.fetched_ms) {
                        latest = Some(s.clone());
                    }
                }
                seen.insert(path, entry);
            }
            out.extend(latest);
        }
        self.0 = seen;
        out
    }
}

/// What to show at `now`: agents turned off in the settings are left out, and so
/// are those not used for a week (a cancelled plan would stay there forever).
pub fn visible(snapshots: &[Snapshot], settings: &Settings, now: i64) -> Vec<Limits> {
    snapshots
        .iter()
        .filter(|s| !settings.provider(s.agent).disabled)
        .map(|s| s.at(now))
        .filter(|l| now - l.fetched_ms < WEEK_MS || l.windows.iter().any(|w| !w.reset))
        .collect()
}

pub fn current(state: &AppState) -> Vec<Limits> {
    visible(&state.limits.lock(), &state.settings.lock(), chrono::Utc::now().timestamp_millis())
}

/// How notifications and the tray call an agent.
pub fn name(agent: &str) -> &str {
    match agent {
        claude::ID => "Claude",
        codex::ID => "Codex",
        grok::ID => "Grok",
        other => other,
    }
}

/// `Claude: 5h 4% · week 91%`, for the tray. Empty when every window has reset.
pub fn short(l: &Limits) -> String {
    let part = |id: &str, name: &str| l.windows.iter().find(|w| w.id == id && !w.reset).map(|w| format!("{name} {:.0}%", w.percent));
    let parts: Vec<_> = [part("session", "5h"), part("weekly", "week"), part("monthly", "month")].into_iter().flatten().collect();
    if parts.is_empty() {
        return String::new();
    }
    format!("{}: {}", name(l.agent), parts.join(" · "))
}

/// Rereads the files when they change, and watches the clock for resets.
pub fn spawn(app: AppHandle, state: Arc<AppState>) {
    std::thread::spawn(move || {
        let mut reader = Reader::default();
        let mut shown: Vec<Limits> = Vec::new();
        loop {
            let settings = state.settings.lock().clone();
            let snapshots = reader.read(&settings);
            *state.limits.lock() = snapshots;
            let now = current(&state);
            for l in &now {
                crate::alerts::check_limits(&app, &state, l);
            }
            if now != shown {
                shown = now;
                crate::refresh_tooltip(&app, &state);
                let _ = app.emit("limits-updated", ());
            }
            std::thread::sleep(Duration::from_secs(10));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_the_average_pace() {
        // Read exactly halfway through the week, at 60%.
        let r = Reading { id: "weekly".into(), label: "Weekly".into(), percent: 60.0, precise: 60.0, resets_ms: Some(WEEK_MS), length_ms: WEEK_MS };
        let half = WEEK_MS / 2;
        let w = r.at(half, half);
        assert!((w.projected.unwrap() - 120.0).abs() < 1e-6);
        assert!((w.runs_out_ms.unwrap() - half * 10 / 6).abs() <= 1);
        // On pace to stay under: no end date.
        let calm = Reading { precise: 40.0, ..r.clone() }.at(half, half);
        assert_eq!(calm.runs_out_ms, None);
        // `percent` is rounded up, a projection never goes below it.
        assert_eq!(Reading { percent: 5.0, precise: 4.2, ..r.clone() }.at(WEEK_MS - 1, WEEK_MS - 1).projected, Some(5.0));
        // Too early to tell.
        assert_eq!(r.at(HOUR_MS, HOUR_MS).projected, None);
    }

    #[test]
    fn hides_disabled_and_abandoned_agents() {
        let r = Reading { id: "weekly".into(), label: "Weekly".into(), percent: 60.0, precise: 60.0, resets_ms: Some(HOUR_MS), length_ms: WEEK_MS };
        let s = [Snapshot { agent: codex::ID, fetched_ms: 0, plan: None, readings: vec![r] }];
        let mut settings = Settings::default();
        assert_eq!(visible(&s, &settings, 0).len(), 1);
        // Reset, but used this week: still there, without a tray line.
        let recent = visible(&s, &settings, 2 * HOUR_MS);
        assert_eq!((recent.len(), short(&recent[0])), (1, String::new()));
        assert!(visible(&s, &settings, WEEK_MS).is_empty());
        settings.providers.insert(codex::ID.into(), crate::settings::ProviderSettings { disabled: true, path: None });
        assert!(visible(&s, &settings, 0).is_empty());
    }

    #[test]
    fn finds_the_last_line_far_from_the_end() {
        let path = std::env::temp_dir().join(format!("tally-last-line-{}", std::process::id()));
        std::fs::write(&path, format!("hit 1\nhit 2\n{}", "filler line\n".repeat(60_000))).unwrap();
        let hit = |l: &str| l.strip_prefix("hit ").map(str::to_string);
        assert_eq!(last_line(&path, "hit", hit).unwrap().as_deref(), Some("2"));
        assert_eq!(last_line(&path, "none", hit).unwrap(), None);
        std::fs::remove_file(&path).ok();
    }
}
