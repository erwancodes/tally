//! Grok CLI logs its billing period each time it fetches it. The percentage is
//! only there on paid plans: a free account has no reading.

use super::{last_line, ms, title, Reading, Snapshot};
use crate::providers::{Grok, Provider};
use crate::settings::Settings;
use serde::Deserialize;
use std::path::{Path, PathBuf};

pub const ID: &str = "grok";

#[derive(Deserialize)]
struct Line {
    ts: String,
    ctx: Context,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Context {
    config: Config,
    subscription_tier: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    /// Left out at 0% too, so its absence says nothing: never shown as 0%.
    credit_usage_percent: Option<f64>,
    current_period: Option<Period>,
}

#[derive(Deserialize)]
struct Period {
    #[serde(rename = "type")]
    kind: String,
    start: String,
    end: String,
}

/// `logs/unified.jsonl`, next to the sessions folder.
pub fn files(settings: &Settings) -> Vec<PathBuf> {
    let roots = settings.roots(ID, Grok.default_paths());
    roots.iter().filter_map(|r| Some(r.parent()?.join("logs").join("unified.jsonl"))).collect()
}

pub fn read(path: &Path) -> anyhow::Result<Option<Snapshot>> {
    Ok(last_line(path, "\"creditUsagePercent\"", parse)?)
}

fn parse(line: &str) -> Option<Snapshot> {
    let line: Line = serde_json::from_str(line).ok()?;
    let percent = line.ctx.config.credit_usage_percent?;
    let period = line.ctx.config.current_period?;
    let (id, label) = match period.kind.as_str() {
        "USAGE_PERIOD_TYPE_WEEKLY" => ("weekly", "Weekly"),
        "USAGE_PERIOD_TYPE_MONTHLY" => ("monthly", "Monthly"),
        _ => return None,
    };
    let (start, end) = (ms(Some(&period.start))?, ms(Some(&period.end))?);
    if end <= start {
        return None;
    }
    let reading = Reading { id: id.into(), label: label.into(), percent, precise: percent, resets_ms: Some(end), length_ms: end - start };
    Some(Snapshot { agent: ID, fetched_ms: ms(Some(&line.ts))?, plan: line.ctx.subscription_tier.as_deref().and_then(title), readings: vec![reading] })
}

#[cfg(test)]
mod tests {
    use super::super::short;
    use super::*;

    const FREE: &str = r#"{"ts":"2026-11-16T10:52:15.579Z","msg":"billing: fetched credits config","ctx":{"config":{"currentPeriod":{"type":"USAGE_PERIOD_TYPE_WEEKLY","start":"2026-11-10T04:41:58.404269+00:00","end":"2026-11-17T04:41:58.404269+00:00"},"onDemandCap":{"val":0}},"onDemandEnabled":null,"subscriptionTier":"Free"}}"#;

    #[test]
    fn reads_the_weekly_credits() {
        let paid = FREE.replace(r#""config":{"#, r#""config":{"creditUsagePercent":42.5,"#).replace("Free", "SuperGrok");
        let s = parse(&paid).unwrap();
        let l = s.at(s.fetched_ms);
        assert_eq!(l.plan.as_deref(), Some("SuperGrok"));
        assert_eq!((l.windows[0].percent, l.windows[0].length_ms), (42.5, super::super::WEEK_MS));
        assert!(short(&l).starts_with("Grok: week 4"));
    }

    #[test]
    fn a_free_account_has_no_limits() {
        assert_eq!(parse(FREE), None);
    }
}
