//! Codex writes the limits it gets with each response in its session files, in
//! the `token_count` events.

use super::{last_line, ms, title, Reading, Snapshot, HOUR_MS, SESSION_MS, WEEK_MS};
use crate::providers::{Codex, Provider};
use crate::settings::Settings;
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::time::SystemTime;
use walkdir::WalkDir;

pub const ID: &str = "codex";
/// Several sessions can be open at once; the latest reading among them wins.
const NEWEST: usize = 5;

#[derive(Deserialize)]
struct Line {
    timestamp: String,
    payload: Payload,
}

#[derive(Deserialize)]
struct Payload {
    rate_limits: Option<RateLimits>,
}

#[derive(Deserialize)]
struct RateLimits {
    limit_id: Option<String>,
    primary: Option<Block>,
    secondary: Option<Block>,
    plan_type: Option<String>,
}

#[derive(Deserialize)]
struct Block {
    used_percent: f64,
    window_minutes: Option<i64>,
    /// Seconds since 1970.
    resets_at: Option<i64>,
    /// Older versions count from the event instead.
    resets_in_seconds: Option<i64>,
}

/// The sessions written last. Compressed ones are finished and old: skipped.
pub fn files(settings: &Settings) -> Vec<PathBuf> {
    let mut found: Vec<(SystemTime, PathBuf)> = settings
        .roots(ID, Codex.default_paths())
        .iter()
        .flat_map(|root| WalkDir::new(root).into_iter().filter_map(Result::ok))
        .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.into_path())))
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().take(NEWEST).map(|(_, p)| p).collect()
}

pub fn read(path: &Path) -> anyhow::Result<Option<Snapshot>> {
    Ok(last_line(path, "\"rate_limits\"", parse)?)
}

fn parse(line: &str) -> Option<Snapshot> {
    let line: Line = serde_json::from_str(line).ok()?;
    let limits = line.payload.rate_limits?;
    // Other ids are separate allowances of a single model.
    if limits.limit_id.as_deref().is_some_and(|id| id != "codex") {
        return None;
    }
    let fetched_ms = ms(Some(&line.timestamp))?;
    let readings: Vec<Reading> = [limits.primary, limits.secondary].into_iter().flatten().filter_map(|b| reading(b, fetched_ms)).collect();
    (!readings.is_empty()).then(|| Snapshot { agent: ID, fetched_ms, plan: limits.plan_type.as_deref().and_then(title), readings })
}

fn reading(b: Block, fetched_ms: i64) -> Option<Reading> {
    let length_ms = b.window_minutes.filter(|m| *m > 0)? * 60_000;
    let hours = length_ms / HOUR_MS;
    // Depending on the plan, the only window can be weekly or monthly.
    let (id, label) = match length_ms {
        SESSION_MS => ("session".to_string(), "5-hour".to_string()),
        WEEK_MS => ("weekly".to_string(), "Weekly".to_string()),
        _ if (28 * 24..=31 * 24).contains(&hours) => ("monthly".to_string(), "Monthly".to_string()),
        _ if hours >= 48 => (format!("{hours}h"), format!("{}-day", hours / 24)),
        _ => (format!("{hours}h"), format!("{hours}-hour")),
    };
    let resets_ms = b.resets_at.map(|s| s * 1000).or_else(|| b.resets_in_seconds.map(|s| fetched_ms + s * 1000));
    Some(Reading { id, label, percent: b.used_percent, precise: b.used_percent, resets_ms, length_ms })
}

#[cfg(test)]
mod tests {
    use super::super::short;
    use super::*;

    const LINE: &str = r#"{"timestamp":"2026-12-19T21:10:00.000Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"limit_id":"codex","limit_name":null,"primary":{"used_percent":71.0,"window_minutes":300,"resets_at":1797728400},"secondary":{"used_percent":11.0,"window_minutes":10080,"resets_at":1798315200},"credits":{"has_credits":false},"plan_type":"plus"}}}"#;

    #[test]
    fn reads_both_windows_and_plan() {
        let s = parse(LINE).unwrap();
        let l = s.at(s.fetched_ms);
        assert_eq!(l.plan.as_deref(), Some("Plus"));
        assert_eq!(l.windows[0].resets_ms, Some(1_797_728_400_000));
        assert_eq!(short(&l), "Codex: 5h 71% · week 11%");
    }

    #[test]
    fn skips_api_keys_other_allowances_and_cut_lines() {
        assert_eq!(parse(r#"{"timestamp":"2026-12-19T21:10:00Z","payload":{"rate_limits":null}}"#), None);
        assert_eq!(parse(&LINE.replace(r#""limit_id":"codex""#, r#""limit_id":"codex_other""#)), None);
        assert_eq!(parse(&LINE[40..]), None);
    }

    #[test]
    fn reads_older_and_other_windows() {
        let s = parse(r#"{"timestamp":"1970-01-01T00:00:00Z","payload":{"rate_limits":{"primary":{"used_percent":5,"window_minutes":43200,"resets_in_seconds":60},"secondary":null}}}"#).unwrap();
        assert_eq!((s.readings[0].id.as_str(), s.readings[0].resets_ms), ("monthly", Some(60_000)));
    }
}
