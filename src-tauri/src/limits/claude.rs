//! Claude Code keeps its last usage reading in `~/.claude.json`, whichever app
//! runs it (terminal, desktop, SDK).

use super::{ms, Reading, Snapshot, SESSION_MS, WEEK_MS};
use serde::Deserialize;
use std::path::{Path, PathBuf};

pub const ID: &str = "claude-code";

// Only these fields are deserialized; the rest of the file is skipped.
#[derive(Deserialize)]
struct File {
    #[serde(rename = "cachedUsageUtilization")]
    usage: Option<Cached>,
    #[serde(rename = "oauthAccount")]
    account: Option<Account>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cached {
    fetched_at_ms: i64,
    account_uuid: Option<String>,
    utilization: Utilization,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    account_uuid: Option<String>,
    organization_type: Option<String>,
    organization_rate_limit_tier: Option<String>,
}

#[derive(Deserialize)]
struct Utilization {
    five_hour: Option<Simple>,
    seven_day: Option<Simple>,
    limits: Option<Vec<Entry>>,
}

#[derive(Deserialize)]
struct Simple {
    utilization: Option<f64>,
    utilization_precise: Option<f64>,
    resets_at: Option<String>,
}

#[derive(Deserialize)]
struct Entry {
    kind: Option<String>,
    group: Option<String>,
    percent: Option<f64>,
    percent_precise: Option<f64>,
    resets_at: Option<String>,
    scope: Option<Scope>,
}

#[derive(Deserialize)]
struct Scope {
    model: Option<ScopeModel>,
}

#[derive(Deserialize)]
struct ScopeModel {
    display_name: Option<String>,
}

pub fn files() -> Vec<PathBuf> {
    let dir = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()).map(PathBuf::from).or_else(dirs::home_dir);
    dir.map(|d| d.join(".claude.json")).into_iter().collect()
}

/// `default_claude_max_5x` → `Max 5x`, else `claude_pro` → `Pro`.
fn plan(account: &Account) -> Option<String> {
    let tier = account.organization_rate_limit_tier.as_deref().and_then(|t| t.strip_prefix("default_claude_")).filter(|t| t.starts_with("max"));
    super::title(tier.or_else(|| account.organization_type.as_deref().and_then(|t| t.strip_prefix("claude_")))?)
}

fn parse(json: &str) -> serde_json::Result<Option<Snapshot>> {
    let file: File = serde_json::from_str(json)?;
    let Some(cached) = file.usage else { return Ok(None) };
    let current = file.account.as_ref().and_then(|a| a.account_uuid.as_deref());
    // Right after switching accounts the block still belongs to the previous one.
    if let (Some(a), Some(b)) = (current, cached.account_uuid.as_deref()) {
        if a != b {
            return Ok(None);
        }
    }

    let mut readings: Vec<Reading> = Vec::new();
    for e in cached.utilization.limits.unwrap_or_default() {
        let Some(percent) = e.percent.or(e.percent_precise) else { continue };
        let kind = e.kind.unwrap_or_default();
        let model = e.scope.and_then(|s| s.model).and_then(|m| m.display_name);
        let session = e.group.as_deref() == Some("session") || kind == "session";
        let (id, label) = match (session, model) {
            (true, _) => ("session".to_string(), "5-hour".to_string()),
            (false, Some(m)) => (format!("weekly:{}", m.to_lowercase()), format!("Weekly · {m}")),
            (false, None) if kind == "weekly_all" => ("weekly".to_string(), "Weekly".to_string()),
            // A kind of limit Tally does not know: better absent than mislabeled.
            _ => continue,
        };
        if readings.iter().any(|r| r.id == id) {
            continue;
        }
        readings.push(Reading {
            id,
            label,
            percent,
            precise: e.percent_precise.unwrap_or(percent),
            resets_ms: ms(e.resets_at.as_deref()),
            length_ms: if session { SESSION_MS } else { WEEK_MS },
        });
    }
    // Older versions only have the two plain blocks.
    if readings.is_empty() {
        for (id, label, block, length_ms) in [
            ("session", "5-hour", cached.utilization.five_hour, SESSION_MS),
            ("weekly", "Weekly", cached.utilization.seven_day, WEEK_MS),
        ] {
            let Some(b) = block else { continue };
            let Some(percent) = b.utilization.or(b.utilization_precise) else { continue };
            readings.push(Reading {
                id: id.into(),
                label: label.into(),
                percent,
                precise: b.utilization_precise.unwrap_or(percent),
                resets_ms: ms(b.resets_at.as_deref()),
                length_ms,
            });
        }
    }
    if readings.is_empty() {
        return Ok(None);
    }
    Ok(Some(Snapshot { agent: ID, fetched_ms: cached.fetched_at_ms, plan: file.account.as_ref().and_then(plan), readings }))
}

pub fn read(path: &Path) -> anyhow::Result<Option<Snapshot>> {
    Ok(parse(&std::fs::read_to_string(path)?)?)
}

#[cfg(test)]
mod tests {
    use super::super::short;
    use super::*;

    const FIXTURE: &str = include_str!("../../../fixtures/claude-limits.json");
    fn at(iso: &str) -> i64 {
        ms(Some(iso)).unwrap()
    }

    #[test]
    fn reads_windows_and_plan() {
        let l = parse(FIXTURE).unwrap().unwrap().at(at("2026-12-27T14:10:00Z"));
        assert_eq!(l.plan.as_deref(), Some("Max 5x"));
        let got: Vec<_> = l.windows.iter().map(|w| (w.id.as_str(), w.percent, w.reset)).collect();
        assert_eq!(got, [("session", 4.0, false), ("weekly", 91.0, false), ("weekly:fable", 0.0, false)]);
        assert_eq!(short(&l), "Claude: 5h 4% · week 91%");
    }

    #[test]
    fn a_finished_window_is_empty_again() {
        let l = parse(FIXTURE).unwrap().unwrap().at(at("2026-12-27T14:30:00Z"));
        assert_eq!((l.windows[0].percent, l.windows[0].reset, l.windows[0].resets_ms), (0.0, true, None));
        assert!(!l.windows[1].reset);
    }

    #[test]
    fn ignores_another_account_and_missing_data() {
        assert_eq!(parse(&FIXTURE.replacen("account-1", "account-2", 1)).unwrap(), None);
        assert_eq!(parse("{}").unwrap(), None);
        assert!(parse("{\"cachedUsage").is_err());
    }

    #[test]
    fn falls_back_to_the_plain_blocks() {
        let json = r#"{"cachedUsageUtilization":{"fetchedAtMs":1,"utilization":{"five_hour":{"utilization":12,"resets_at":null},"seven_day":null}}}"#;
        let s = parse(json).unwrap().unwrap();
        assert_eq!((s.readings.len(), s.readings[0].percent), (1, 12.0));
    }
}
