# Tally

**Your AI tokens, right next to the clock.**

Tally lives in the Windows taskbar and counts the tokens you burn with your AI coding agents, by day, week and month. Everything is read locally: no API, no key, no account.

[Download for Windows](https://github.com/erwancodes/tally/releases/latest) · [tally.erwanx.com](https://tally.erwanx.com)

![Tally](landing/og.png)

## What it does

- A system tray icon, with a `Today: 1.2M tokens` tooltip on hover.
- One click opens the window: today, 7 days, current month, a 30-day chart, and a breakdown by agent and by model.
- Input, output, cache read and cache write, with a setting to count cache or not.
- The 5-hour and weekly limits of Claude Code, Codex and Grok CLI: how much is used, when they reset, and whether your pace gets you there. A notification at 80% and at the reset.
- Live updates while an agent writes.
- Optional launch at Windows startup.
- Updates itself when a new version is out.

## Agents

| Agent | Files read | Status |
| --- | --- | --- |
| Claude Code | `~\.claude\projects\**\*.jsonl` | Supported |
| Codex CLI | `~\.codex\sessions\**\rollout-*.jsonl` | Supported |
| OpenCode | `~\.local\share\opencode\opencode.db` (and legacy `storage\message\**\*.json`) | Supported |
| Kimi Code | `~\.kimi\sessions\**\wire.jsonl` | Supported |
| Grok CLI | `~\.grok\sessions\**\usage.json` | Supported |
| Cursor | `%APPDATA%\Cursor\User\globalStorage\state.vscdb` | Partial: Cursor saves token counts for only some messages |
| Antigravity | `~\.gemini\antigravity\conversations\*.db` (also `antigravity-ide` and `antigravity-cli`) | Supported |

Your agent isn't there? [Add it](docs/ADD_A_PROVIDER.md), it's one Rust file.

## Install

Download the `.msi` or `.exe` from the [latest release](https://github.com/erwancodes/tally/releases/latest) and run it. Windows 10 or 11.

From 0.2.0 on, Tally checks GitHub for new versions and offers to install them in one click. If you are on 0.1.x, install 0.2.0 over it once; your data is kept.

## Remote machines

Claude Code or Codex running on a VPS? Tally reads their sessions over SSH and adds them to your totals. Nothing is installed on the server. In Settings, under **Remote machines**, type the host as you would after `ssh` (an alias from `~/.ssh/config` or `user@ip`). SSH must log in with a key, with no password prompt. Tally copies only the new lines, every minute.

## Command line

`tally.exe` is also a CLI (`%LOCALAPPDATA%\Tally\tally.exe`):

```
tally today --json          # tokens today, per agent
tally limits                # 5-hour and weekly limits per agent
tally summary | daily 30 | models | wrapped
tally remote test my-vps    # check SSH, change nothing
tally remote add my-vps     # track a VPS
tally remote list | sync | remove my-vps
```

Run `tally help` for everything. For AI agents, [skills/tally/SKILL.md](skills/tally/SKILL.md) is a ready-made skill: copy the `skills/tally` folder into `~/.claude/skills/` (Claude Code) or `~/.codex/skills/` (Codex), and your agent can read your usage and connect a VPS for you.

## FAQ

**Does my data leave my PC?**
No. Tally reads the logs your agents already write to your disk and only keeps counters in `%APPDATA%\Tally\tally.db`. The only network request is the update check against GitHub Releases, plus SSH to the remote machines you add yourself. No telemetry.

**Where do the limits come from?**
From the last reading each agent saved on your disk: Claude Code in `~\.claude.json`, Codex in its session files, Grok CLI in its log (paid plans only). Tally does not use your logins or call anyone, so the numbers are as fresh as your last use of that agent. OpenCode, Kimi Code, Cursor and Antigravity were not found to save theirs, so they have none.

**Does Tally change my agents' files?**
No, it only reads them.

**macOS and Linux?**
Not yet. Tally is built with Tauri, so it is possible later.

## Develop

You need Node 22+, stable Rust and the [Tauri prerequisites for Windows](https://v2.tauri.app/start/prerequisites/).

```bash
npm install
npm run tauri dev
```

Tests:

```bash
npm test
cd src-tauri && cargo test
```

Release build (`.msi` and `.exe` in `src-tauri/target/release/bundle/`):

```bash
npm run tauri build
```

Outside Tauri (`npm run dev`), the front end shows demo data.

### Layout

```
src/              React + TypeScript + Tailwind front end
src-tauri/src/
  providers/      one file per agent
  store.rs        SQLite, incremental reads, dedup
  watcher.rs      watches the agents' folders
  tray.rs         icon, tooltip and menu
fixtures/         scrubbed sessions for tests
landing/          tally.erwanx.com, static page
```

## License

MIT, see [LICENSE](LICENSE). Made by [@ErwanCodes](https://x.com/ErwanCodes).
