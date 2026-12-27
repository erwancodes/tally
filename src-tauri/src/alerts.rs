//! Threshold notifications. Remembers what already fired so an alert shows once
//! per period and limit, even across restarts.

use crate::limits::{Limits, Window};
use crate::store::Summary;
use crate::{format, AppState};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

/// Period key and limit of the last alert.
type Last = Option<(String, u64)>;

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Fired {
    day: Last,
    month: Last,
    /// Per agent and limit window: its reset time and the threshold that fired.
    limits: BTreeMap<String, (i64, u64)>,
}

impl Fired {
    pub fn load(path: &Path) -> Fired {
        std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }

    fn save(&self, path: &Path) {
        if let Ok(json) = serde_json::to_string(self) {
            let _ = std::fs::write(path, json);
        }
    }
}

/// Records the alert and returns the limit when `total` newly passes it.
/// Changing the limit re-arms the alert.
fn cross(last: &mut Last, period: &str, limit: Option<u64>, total: u64) -> Option<u64> {
    let limit = limit.filter(|l| *l > 0 && total >= *l)?;
    if last.as_ref().is_some_and(|(p, l)| p == period && *l == limit) {
        return None;
    }
    *last = Some((period.to_string(), limit));
    Some(limit)
}

pub fn check(app: &AppHandle, state: &AppState, summary: &Summary) {
    let (daily, monthly, include_cache) = {
        let s = state.settings.lock();
        (s.alert_daily, s.alert_monthly, s.include_cache)
    };
    let now = Local::now();
    let today = summary.today.totals.total(include_cache);
    let month = summary.month.totals.total(include_cache);

    let mut fired = state.alerts.lock();
    let day_hit = cross(&mut fired.day, &now.format("%Y-%m-%d").to_string(), daily, today);
    let month_hit = cross(&mut fired.month, &now.format("%Y-%m").to_string(), monthly, month);
    if day_hit.is_some() || month_hit.is_some() {
        fired.save(&state.alerts_path);
    }
    drop(fired);

    if let Some(limit) = day_hit {
        show(app, &format!("You passed {} tokens today", format::compact(limit)), today);
    }
    if let Some(limit) = month_hit {
        show(app, &format!("You passed {} tokens this month", format::compact(limit)), month);
    }
}

/// The same window can come back with a reset time a few seconds apart.
const SAME_WINDOW_MS: i64 = 30 * 60_000;
/// Past this, "your limit has reset" is old news (the PC was off).
const RESET_NEWS_MS: i64 = 60 * 60_000;

#[derive(Debug, PartialEq)]
enum LimitNews {
    Reached,
    Reset,
}

/// Fires once when a window passes `threshold`, then once when that window ends.
fn limit_news(fired: &mut BTreeMap<String, (i64, u64)>, key: &str, w: &Window, threshold: Option<u64>, now: i64) -> Option<LimitNews> {
    if let Some(&(resets, _)) = fired.get(key) {
        if resets <= now {
            fired.remove(key);
            if threshold.is_some() && now - resets < RESET_NEWS_MS {
                return Some(LimitNews::Reset);
            }
        } else if w.resets_ms.is_some_and(|r| (r - resets).abs() > SAME_WINDOW_MS) {
            // Reset ahead of time: forget the old window.
            fired.remove(key);
        }
    }
    let threshold = threshold.filter(|t| *t > 0 && w.percent >= *t as f64)?;
    let resets = w.resets_ms?;
    if fired.get(key).is_some_and(|(_, t)| *t == threshold) {
        return None;
    }
    fired.insert(key.to_string(), (resets, threshold));
    Some(LimitNews::Reached)
}

pub fn check_limits(app: &AppHandle, state: &AppState, limits: &Limits) {
    let threshold = state.settings.lock().alert_limits;
    let now = Local::now().timestamp_millis();
    let mut news = Vec::new();
    {
        let mut fired = state.alerts.lock();
        let before = fired.limits.clone();
        for w in &limits.windows {
            if let Some(n) = limit_news(&mut fired.limits, &format!("{}:{}", limits.agent, w.id), w, threshold, now) {
                news.push((w, n));
            }
        }
        if fired.limits != before {
            fired.save(&state.alerts_path);
        }
    }
    let name = crate::limits::name(limits.agent);
    for (w, n) in news {
        match n {
            LimitNews::Reached => {
                let reset = w.resets_ms.map(|r| format!("Resets {}.", format::local_time(r))).unwrap_or_default();
                notify(app, &format!("{name} {} limit at {:.0}%", w.label, w.percent), &reset);
            }
            LimitNews::Reset => notify(app, &format!("{name} {} limit has reset", w.label), "You can go again."),
        }
    }
}

fn show(app: &AppHandle, title: &str, total: u64) {
    notify(app, title, &format!("{} tokens so far.", format::compact(total)));
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        eprintln!("tally: notification failed: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fires_once_per_period_and_limit() {
        let mut last = None;
        assert_eq!(cross(&mut last, "2026-11-01", Some(100), 99), None);
        assert_eq!(cross(&mut last, "2026-11-01", Some(100), 100), Some(100));
        assert_eq!(cross(&mut last, "2026-11-01", Some(100), 500), None);
        assert_eq!(cross(&mut last, "2026-11-02", Some(100), 500), Some(100));
    }

    fn window(percent: f64, resets_ms: Option<i64>) -> Window {
        Window { id: "session".into(), label: "5-hour".into(), percent, resets_ms, length_ms: 1, reset: false, projected: None, runs_out_ms: None }
    }

    #[test]
    fn limit_fires_once_then_at_the_reset() {
        let mut f = BTreeMap::new();
        let end = 10_000_000;
        assert_eq!(limit_news(&mut f, "session", &window(79.0, Some(end)), Some(80), 0), None);
        assert_eq!(limit_news(&mut f, "session", &window(80.0, Some(end)), Some(80), 0), Some(LimitNews::Reached));
        assert_eq!(limit_news(&mut f, "session", &window(95.0, Some(end + 900)), Some(80), 0), None);
        assert_eq!(limit_news(&mut f, "session", &window(0.0, None), Some(80), end), Some(LimitNews::Reset));
        assert_eq!(limit_news(&mut f, "session", &window(0.0, None), Some(80), end + 1), None);
    }

    #[test]
    fn limit_stays_quiet_when_off_late_or_reset_early() {
        let end = 10_000_000;
        let armed = || BTreeMap::from([("session".to_string(), (end, 80))]);
        assert_eq!(limit_news(&mut BTreeMap::new(), "session", &window(99.0, Some(end)), None, 0), None);
        assert_eq!(limit_news(&mut armed(), "session", &window(0.0, None), Some(80), end + RESET_NEWS_MS), None);
        let mut f = armed();
        assert_eq!(limit_news(&mut f, "session", &window(2.0, Some(end + 5 * SAME_WINDOW_MS)), Some(80), 0), None);
        assert!(f.is_empty());
    }

    #[test]
    fn new_limit_rearms_and_none_or_zero_never_fires() {
        let mut last = None;
        assert_eq!(cross(&mut last, "d", None, 500), None);
        assert_eq!(cross(&mut last, "d", Some(0), 500), None);
        assert_eq!(cross(&mut last, "d", Some(100), 500), Some(100));
        assert_eq!(cross(&mut last, "d", Some(200), 500), Some(200));
    }
}
