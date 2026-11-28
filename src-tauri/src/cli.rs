//! Command line: `tally today`, `tally week --json`… Reads the same database as
//! the app (WAL allows it while the app runs) and prints, without opening a window.

use crate::settings::Settings;
use crate::store::{Period, Store};
use serde_json::json;

const HELP: &str = "Tally - AI coding tokens, from the command line

Usage: tally <command> [--json] [--no-cache]

Commands:
  today          Tokens today (default)
  week           Last 7 days
  month          This month
  summary        Today, week and month
  daily [N]      One line per day for the last N days (default 7)
  models         All-time totals per model, with estimated cost
  wrapped [YEAR] Yearly recap (default: this year)
  help           This help

Options:
  --json         Machine-readable output
  --no-cache     Leave cache tokens out of totals (default: your app setting)

Example for a status line: tally today --json";

const COMMANDS: &[&str] = &["today", "week", "month", "summary", "daily", "models", "wrapped", "help"];

/// Runs a CLI command when the arguments ask for one; returns the exit code.
/// `None` means: start the app as usual.
pub fn run() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let first = args.first()?.as_str();
    let is_cli = COMMANDS.contains(&first) || matches!(first, "--json" | "--help" | "-h" | "--no-cache" | "--version" | "-V");
    if !is_cli {
        return None;
    }
    attach_console();
    Some(match exec(&args) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("tally: {e}");
            1
        }
    })
}

/// The release build is a GUI program: borrow the parent terminal for output.
#[cfg(windows)]
fn attach_console() {
    use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
    unsafe {
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

#[cfg(not(windows))]
fn attach_console() {}

fn exec(args: &[String]) -> anyhow::Result<()> {
    let json = args.iter().any(|a| a == "--json");
    let positional: Vec<&str> = args.iter().map(String::as_str).filter(|a| !a.starts_with('-')).collect();
    let cmd = positional.first().copied().unwrap_or("today");
    if args.iter().any(|a| a == "--help" || a == "-h") || cmd == "help" {
        println!("{HELP}");
        return Ok(());
    }
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("tally {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }

    let dir = crate::data_dir();
    let settings = Settings::load(&dir.join("settings.json"));
    let cache = settings.include_cache && !args.iter().any(|a| a == "--no-cache");
    crate::pricing::load(&dir.join("prices.json"));
    let agents: Vec<String> = crate::providers::registry()
        .iter()
        .filter(|p| !settings.provider(p.id()).disabled)
        .map(|p| p.id().to_string())
        .collect();
    let store = Store::open(&dir.join("tally.db"))?;

    let period_json = |p: &Period| {
        json!({
            "total": p.totals.total(cache),
            "previous": p.previous.total(cache),
            "totals": p.totals,
            "by_agent": p.by_agent.iter().map(|a| json!({ "agent": a.agent, "total": a.totals.total(cache), "totals": a.totals })).collect::<Vec<_>>(),
        })
    };
    let period_line = |label: &str, p: &Period| {
        let total = p.totals.total(cache);
        let prev = p.previous.total(cache);
        let delta = if prev > 0 {
            let v = (total as f64 - prev as f64) / prev as f64 * 100.0;
            format!("  ({}{:.0}%)", if v >= 0.0 { "+" } else { "" }, v)
        } else {
            String::new()
        };
        format!("{label:<8}{:>10} tokens{delta}", crate::format::compact(total))
    };

    match cmd {
        "today" | "week" | "month" => {
            let s = store.summary(&agents)?;
            let (label, p) = match cmd {
                "today" => ("Today", &s.today),
                "week" => ("7 days", &s.week),
                _ => ("Month", &s.month),
            };
            if json {
                println!("{}", period_json(p));
            } else {
                println!("{}", period_line(label, p));
            }
        }
        "summary" => {
            let s = store.summary(&agents)?;
            if json {
                println!(
                    "{}",
                    json!({ "today": period_json(&s.today), "week": period_json(&s.week), "month": period_json(&s.month), "include_cache": cache })
                );
            } else {
                println!("{}", period_line("Today", &s.today));
                println!("{}", period_line("7 days", &s.week));
                println!("{}", period_line("Month", &s.month));
            }
        }
        "daily" => {
            let n: u32 = positional.get(1).and_then(|n| n.parse().ok()).unwrap_or(7).clamp(1, 366);
            let days = store.daily(n, &agents)?;
            let rows: Vec<(String, u64)> =
                days.iter().map(|d| (d.day.clone(), d.by_agent.iter().map(|a| a.totals.total(cache)).sum())).collect();
            if json {
                println!("{}", json!(rows.iter().map(|(d, t)| json!({ "day": d, "total": t })).collect::<Vec<_>>()));
            } else {
                for (d, t) in rows {
                    println!("{d}  {:>10}", crate::format::compact(t));
                }
            }
        }
        "models" => {
            let mut models: Vec<_> = store.models()?.into_iter().filter(|m| agents.contains(&m.agent)).collect();
            models.sort_by(|a, b| b.totals.total(cache).cmp(&a.totals.total(cache)));
            if json {
                println!("{}", serde_json::to_string(&models)?);
            } else {
                for m in models {
                    let cost = m.cost.map(|c| format!("${c:.2}")).unwrap_or_else(|| "-".into());
                    let name = if m.model.is_empty() { "(unknown)" } else { &m.model };
                    println!("{:<28}{:<14}{:>10}  {cost:>9}", name, m.agent, crate::format::compact(m.totals.total(cache)));
                }
            }
        }
        "wrapped" => {
            use chrono::Datelike;
            let year = positional.get(1).and_then(|y| y.parse().ok()).unwrap_or_else(|| chrono::Local::now().year());
            let w = store.wrapped(year, &agents, cache)?;
            let totals: Vec<u64> = w.daily.iter().map(|d| d.by_agent.iter().map(|a| a.totals.total(cache)).sum()).collect();
            let total: u64 = totals.iter().sum();
            let active = totals.iter().filter(|t| **t > 0).count();
            let longest = totals.iter().fold((0, 0), |(best, run), t| if *t > 0 { (best.max(run + 1), run + 1) } else { (best, 0) }).0;
            let record = totals.iter().enumerate().max_by_key(|(_, t)| **t).filter(|(_, t)| **t > 0).map(|(i, t)| (w.daily[i].day.clone(), *t));
            let cost: f64 = w.models.iter().filter_map(|m| m.cost).sum();
            let top = w.models.iter().max_by_key(|m| m.totals.total(cache)).map(|m| m.model.clone());
            if json {
                println!(
                    "{}",
                    json!({ "year": year, "total": total, "cost": cost, "active_days": active, "longest_streak": longest,
                            "record_day": record.as_ref().map(|r| json!({ "day": r.0, "total": r.1 })), "top_model": top, "sessions": w.sessions })
                );
            } else {
                println!("Tally Wrapped {year}");
                println!("  Tokens         {}", crate::format::compact(total));
                println!("  Est. API cost  ${cost:.2}");
                println!("  Active days    {active}");
                println!("  Longest streak {longest} days");
                println!("  Sessions       {}", w.sessions);
                if let Some((d, t)) = record {
                    println!("  Record day     {d} ({})", crate::format::compact(t));
                }
                if let Some(m) = top {
                    println!("  Top model      {m}");
                }
            }
        }
        other => anyhow::bail!("unknown command '{other}'. Try: tally help"),
    }
    Ok(())
}
