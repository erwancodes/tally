---
name: tally
description: Read AI coding token usage from Tally and connect remote machines (a VPS where Claude Code or Codex run) to it from the command line. Use when the user asks how many tokens they used today, this week or month, per model or per day, what it cost, or wants Tally to count the agents running on a server ("add my VPS to Tally", "Tally doesn't count my server").
---

# Tally CLI

Tally is a desktop app that counts the tokens AI coding agents use (Claude Code, Codex, OpenCode, Cursor…). Its executable is also a CLI. Everything below runs on the user's own Windows PC, where the Tally app is installed, never on the VPS.

## Find the executable

Tally runs on Windows. Try `tally --version` first (on PATH), then `& "$env:LOCALAPPDATA\Tally\tally.exe" --version` (the default install, not on PATH). From Git Bash the second one is `"$LOCALAPPDATA/Tally/tally.exe"`.

If neither works, Tally is not installed: say so and stop.

Always pass `--json` and parse it. Text output is for humans.

## Read usage

| Command | Gives |
|---|---|
| `tally today --json` | `{total, previous, totals, by_agent}` for today; `previous` is yesterday at the same time |
| `tally week --json` / `tally month --json` | Same for the last 7 days / this month |
| `tally summary --json` | Today, week and month at once |
| `tally daily 30 --json` | One row per day |
| `tally limits --json` | Subscription limits of Claude Code, Codex and Grok CLI, `[]` when none: `[{agent, plan, fetched_ms, windows:[{id, label, percent, resets_ms, reset, projected, runs_out_ms}]}]`. `percent` is used, not left; say how old `fetched_ms` is |
| `tally models --json` | All-time totals per model, with estimated cost |
| `tally wrapped 2026 --json` | Yearly recap |

`--no-cache` leaves cache tokens out (cache reads are most of the volume with Claude Code). Without it, the user's app setting applies. Say which one you report.

## Connect a remote machine (VPS)

Tally reads the VPS sessions over SSH: `~/.claude/projects` (Claude Code), `~/.codex/sessions` and `~/.codex/archived_sessions` (Codex). It copies only new bytes into a local mirror. Nothing is installed on the server.

1. **Pick the host.** Use what the user types after `ssh`: an alias from `~/.ssh/config` or `user@ip`. Use the user that runs the agents: their files live in that user's home. If unsure, read `~/.ssh/config` and ask which alias.
2. **Check SSH works without a prompt:** `ssh -o BatchMode=yes <host> true`. If it fails, stop and tell the user. They need key-based login, and the host must already be in `known_hosts`. Never set up keys or accept host keys for them.
3. **Probe, changing nothing:** `tally remote test <host> --json` gives `{reachable, files, agents:{claude-code, codex}}`. With 0 files, it is probably the wrong user: say so before adding.
4. **Add:** `tally remote add <host> --json`. This saves the host and copies the session files.
5. **The Tally app does the counting.** The CLI only copies files. The running app reads them within seconds and then syncs every minute. If the app is closed, ask the user to open it. Then check with `tally today --json`.

Other commands:

- `tally remote list --json`: tracked hosts, `{host, enabled, mirror}`
- `tally remote sync [host] --json`: copy new sessions now
- `tally remote remove <host>`: stop tracking. Tokens already counted stay.

## Rules

- Never write to or delete Tally's data folder (`tally.db`, `settings.json`, `remotes/`) yourself. Go through the CLI.
- Machine time zone: days are cut at local midnight of the computer running Tally, not the VPS.
- Report numbers short: e.g. "Today 18.1M tokens (−12% vs yesterday at this time), 14.9M Claude Code, 3.2M Codex."
