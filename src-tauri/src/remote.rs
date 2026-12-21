//! Remote machines over SSH (a VPS where agents run).
//!
//! Tally mirrors the agents' session files from each host into a local folder,
//! then reads that folder like any other. Only the bytes that are new since the
//! last pass are copied: JSONL files only grow, so each one resumes at its local size.
//! Uses the system `ssh` (keys, agent and `~/.ssh/config` aliases all work);
//! the remote only needs a POSIX shell, GNU `find`, `stat`, `tail` and `head`.

use crate::AppState;
use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::AppHandle;

/// Folders read on the remote, relative to its home, and the provider that reads each.
pub const REMOTE_ROOTS: [(&str, &str); 3] =
    [(".claude/projects", "claude-code"), (".codex/sessions", "codex"), (".codex/archived_sessions", "codex")];

const INTERVAL: Duration = Duration::from_secs(60);
/// Files requested per SSH call, so a first sync of a big history stays bounded.
const BATCH: usize = 300;

#[derive(Debug, Clone, Default, Serialize)]
pub struct RemoteStatus {
    pub last_sync_ms: Option<i64>,
    pub error: Option<String>,
    /// Session files mirrored from this host.
    pub files: usize,
    pub syncing: bool,
}

pub fn valid_host(host: &str) -> bool {
    let h = host.trim();
    !h.is_empty() && !h.starts_with('-') && !h.chars().any(|c| c.is_whitespace() || "'\"`$;&|<>\\".contains(c))
}

/// Local mirror folder of one host.
pub fn mirror_dir(host: &str) -> PathBuf {
    let slug: String = host.trim().chars().map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' }).collect();
    crate::data_dir().join("remotes").join(slug)
}

/// Mirror folders of every enabled host, with the provider that reads each.
pub fn roots(settings: &crate::settings::Settings) -> Vec<(&'static str, PathBuf)> {
    settings
        .remotes
        .iter()
        .filter(|r| !r.disabled && valid_host(&r.host))
        .flat_map(|r| {
            let dir = mirror_dir(&r.host);
            REMOTE_ROOTS.iter().map(move |(rel, agent)| (*agent, join_rel(&dir, rel)))
        })
        .collect()
}

fn join_rel(base: &Path, rel: &str) -> PathBuf {
    rel.split('/').filter(|s| !s.is_empty() && *s != "." && *s != "..").fold(base.to_path_buf(), |p, s| p.join(s))
}

fn ssh(host: &str) -> Command {
    let mut cmd = Command::new("ssh");
    cmd.args(["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-T", host.trim()]);
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn stderr_of(out: &std::process::Output) -> String {
    let s = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if s.is_empty() { format!("ssh exited with {}", out.status) } else { s }
}

/// `(size, path)` of every session file on the host, paths relative to its home.
pub(crate) fn list(host: &str) -> Result<Vec<(u64, String)>> {
    let dirs: Vec<&str> = REMOTE_ROOTS.iter().map(|(d, _)| *d).collect();
    let script = format!(
        "cd ~ && for d in {}; do [ -d \"$d\" ] && find \"$d\" -type f \\( -name '*.jsonl' -o -name '*.jsonl.zst' \\) -printf '%s\\t%p\\n'; done; true\n",
        dirs.join(" ")
    );
    let mut child = ssh(host).args(["sh", "-s"]).spawn().context("could not run ssh")?;
    child.stdin.take().unwrap().write_all(script.as_bytes())?;
    let out = child.wait_with_output()?;
    if !out.status.success() {
        bail!(stderr_of(&out));
    }
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let (size, path) = l.split_once('\t')?;
            Some((size.parse().ok()?, path.trim_start_matches("./").to_string()))
        })
        .collect())
}

/// Streams the requested `(offset, path)` ranges in one SSH call and writes them
/// into the mirror. Returns the local files written.
fn fetch(host: &str, dir: &Path, wants: &[(u64, String)]) -> Result<Vec<PathBuf>> {
    let mut script = String::from(
        "cd ~ || exit 1\n\
         while IFS=\"$(printf '\\t')\" read -r off p; do\n\
           if [ ! -f \"$p\" ]; then printf '%s\\t0\\t0\\n' \"$p\"; continue; fi\n\
           s=$(stat -c %s \"$p\")\n\
           if [ \"$off\" -gt \"$s\" ]; then off=0; fi\n\
           n=$((s - off))\n\
           printf '%s\\t%s\\t%s\\n' \"$p\" \"$off\" \"$n\"\n\
           tail -c +$((off + 1)) \"$p\" | head -c \"$n\"\n\
         done <<'TALLY_EOF'\n",
    );
    for (off, path) in wants {
        script.push_str(&format!("{off}\t{path}\n"));
    }
    script.push_str("TALLY_EOF\n");

    let mut child = ssh(host).args(["sh", "-s"]).spawn().context("could not run ssh")?;
    let mut stdin = child.stdin.take().unwrap();
    std::thread::spawn(move || {
        let _ = stdin.write_all(script.as_bytes());
    });
    let mut stderr = child.stderr.take().unwrap();
    let err_thread = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stderr.read_to_string(&mut s);
        s
    });
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut written = Vec::new();
    let mut header = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    let result = (|| -> Result<()> {
        loop {
            header.clear();
            if out.read_until(b'\n', &mut header)? == 0 {
                return Ok(());
            }
            let line = String::from_utf8_lossy(&header);
            let mut parts = line.trim_end_matches('\n').split('\t');
            let (Some(path), Some(off), Some(n)) = (parts.next(), parts.next(), parts.next()) else {
                bail!("unexpected reply from {host}");
            };
            let off: u64 = off.parse()?;
            let mut n: u64 = n.parse()?;
            let local = join_rel(dir, path);
            if let Some(parent) = local.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let mut file = OpenOptions::new().create(true).write(true).truncate(false).open(&local)?;
            file.set_len(off)?;
            use std::io::Seek;
            file.seek(std::io::SeekFrom::Start(off))?;
            while n > 0 {
                let len = n.min(buf.len() as u64) as usize;
                let k = out.read(&mut buf[..len])?;
                if k == 0 {
                    bail!("connection to {host} closed mid-file");
                }
                file.write_all(&buf[..k])?;
                n -= k as u64;
            }
            written.push(local);
        }
    })();
    let status = child.wait()?;
    let err = err_thread.join().unwrap_or_default();
    result?;
    if !status.success() {
        bail!(if err.trim().is_empty() { format!("ssh exited with {status}") } else { err.trim().to_string() });
    }
    Ok(written)
}

/// One pass for one host: lists, fetches what changed, returns the files written.
pub fn sync_host(host: &str) -> Result<(Vec<PathBuf>, usize)> {
    sync_into(host, &mirror_dir(host))
}

fn sync_into(host: &str, dir: &Path) -> Result<(Vec<PathBuf>, usize)> {
    if !valid_host(host) {
        return Err(anyhow!("invalid host"));
    }
    let remote = list(host)?;
    let total = remote.len();
    let wants: Vec<(u64, String)> = remote
        .into_iter()
        .filter_map(|(size, path)| {
            let local = std::fs::metadata(join_rel(dir, &path)).map(|m| m.len()).unwrap_or(0);
            if local == size {
                return None;
            }
            // JSONL only grows: resume. A compressed file is fetched whole.
            let from = if !path.ends_with(".zst") && size > local { local } else { 0 };
            Some((from, path))
        })
        .collect();
    let mut written = Vec::new();
    for chunk in wants.chunks(BATCH) {
        written.extend(fetch(host, dir, chunk)?);
    }
    Ok((written, total))
}

/// Reads mirrored files into the store; returns how many new events were added.
pub fn ingest(store: &parking_lot::Mutex<crate::store::Store>, providers: &[Box<dyn crate::providers::Provider>], host: &str, files: &[PathBuf]) -> usize {
    let dir = mirror_dir(host);
    let mut added = 0;
    for file in files {
        let agent = REMOTE_ROOTS.iter().find(|(rel, _)| file.starts_with(join_rel(&dir, rel))).map(|(_, a)| *a);
        let Some(p) = agent.and_then(|a| providers.iter().find(|p| p.id() == a)) else { continue };
        let Some(src) = p.source(file) else { continue };
        match crate::watcher::scan_file(store, p.as_ref(), &src) {
            Ok(n) => added += n,
            Err(e) => eprintln!("tally: {}: {e}", src.display()),
        }
    }
    added
}

/// Picks up a settings file changed by someone else (the CLI): an agent can
/// add a machine with `tally remote add` while the app runs.
fn reload_settings(app: &AppHandle, state: &AppState, seen: &mut Option<std::time::SystemTime>) {
    let Ok(mtime) = std::fs::metadata(&state.settings_path).and_then(|m| m.modified()) else { return };
    if seen.replace(mtime).is_none_or(|old| old == mtime) {
        return;
    }
    let disk = crate::settings::Settings::load(&state.settings_path);
    let roots_changed = {
        let mut cur = state.settings.lock();
        if *cur == disk {
            return;
        }
        let changed = cur.providers != disk.providers || cur.remotes != disk.remotes;
        *cur = disk;
        changed
    };
    if roots_changed {
        *state.watch_generation.lock() += 1;
        *state.remote_kick.lock() = true;
    }
    use tauri::Emitter;
    let _ = app.emit("settings-changed", ());
    crate::notify_updated(app, state);
}

/// Syncs every enabled host and reads the files that changed.
pub fn sync_all(app: &AppHandle, state: &AppState) {
    let hosts: Vec<String> = state.settings.lock().remotes.iter().filter(|r| !r.disabled && valid_host(&r.host)).map(|r| r.host.trim().to_string()).collect();
    let mut changed = false;
    let mut new_roots = false;
    for host in hosts {
        state.remote_status.lock().entry(host.clone()).or_default().syncing = true;
        let had_dir = mirror_dir(&host).exists();
        let res = sync_host(&host);
        let mut status = state.remote_status.lock();
        let st = status.entry(host.clone()).or_default();
        st.syncing = false;
        match res {
            Ok((written, total)) => {
                st.last_sync_ms = Some(chrono::Utc::now().timestamp_millis());
                st.error = None;
                st.files = total;
                drop(status);
                new_roots |= !had_dir && !written.is_empty();
                changed |= ingest(&state.store, &state.providers, &host, &written) > 0;
            }
            Err(e) => st.error = Some(e.to_string()),
        }
    }
    if new_roots {
        // A first sync created the mirror: let the watcher watch it.
        *state.watch_generation.lock() += 1;
    }
    if changed {
        crate::notify_updated(app, state);
    }
}

/// Syncs every minute, and right away when `remote_kick` is set.
pub fn spawn(app: AppHandle, state: Arc<AppState>) {
    std::thread::spawn(move || {
        let mut last: Option<Instant> = None;
        let mut seen = None;
        loop {
            reload_settings(&app, &state, &mut seen);
            let kicked = std::mem::take(&mut *state.remote_kick.lock());
            if kicked || last.is_none_or(|t| t.elapsed() >= INTERVAL) {
                last = Some(Instant::now());
                sync_all(&app, &state);
            }
            std::thread::sleep(Duration::from_secs(1));
        }
    });
}

pub type Statuses = BTreeMap<String, RemoteStatus>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts_are_checked() {
        assert!(valid_host("netcup-t3"));
        assert!(valid_host("claude@100.1.2.3"));
        assert!(!valid_host("-oProxyCommand=x"));
        assert!(!valid_host("a b"));
        assert!(!valid_host("a;rm"));
        assert!(!valid_host(" "));
    }

    #[test]
    fn rel_paths_stay_inside() {
        let base = PathBuf::from("base");
        assert_eq!(join_rel(&base, ".claude/projects/x/a.jsonl"), base.join(".claude").join("projects").join("x").join("a.jsonl"));
        assert_eq!(join_rel(&base, "../../etc/passwd"), base.join("etc").join("passwd"));
    }

    /// Live test against a real host: `TALLY_TEST_HOST=my-vps cargo test live_sync -- --ignored --nocapture`.
    /// Mirrors into a temp folder, checks a second pass copies nothing, then counts today's tokens.
    #[test]
    #[ignore]
    fn live_sync() {
        use crate::providers::{registry, Provider};
        let host = std::env::var("TALLY_TEST_HOST").expect("set TALLY_TEST_HOST");
        let dir = std::env::temp_dir().join(format!("tally-remote-test-{}", std::process::id()));
        let t = Instant::now();
        let (written, total) = sync_into(&host, &dir).unwrap();
        println!("first pass: {} of {total} files in {:?}", written.len(), t.elapsed());
        let t = Instant::now();
        let (again, _) = sync_into(&host, &dir).unwrap();
        println!("second pass: {} files in {:?}", again.len(), t.elapsed());

        let providers = registry();
        let today = chrono::Local::now().date_naive();
        let mut by_agent: BTreeMap<String, (u64, u64)> = BTreeMap::new();
        let mut seen = std::collections::HashSet::new();
        for (rel, agent) in REMOTE_ROOTS {
            let p: &dyn Provider = providers.iter().find(|p| p.id() == agent).unwrap().as_ref();
            for f in p.files(&join_rel(&dir, rel)) {
                for e in p.parse_file(&f, 0).unwrap().0 {
                    if e.timestamp.with_timezone(&chrono::Local).date_naive() == today && seen.insert((e.agent.clone(), e.id.clone())) {
                        let a = by_agent.entry(e.agent.clone()).or_default();
                        a.0 += e.input + e.output;
                        a.1 += e.input + e.output + e.cache_read + e.cache_write;
                    }
                }
            }
        }
        println!("today on {host} (without cache, with cache): {by_agent:?}");
        let _ = std::fs::remove_dir_all(&dir);
        assert!(total == 0 || !written.is_empty());
    }
}
