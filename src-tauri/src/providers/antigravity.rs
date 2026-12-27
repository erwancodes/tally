use super::{project_name, Provider, UsageEvent};
use anyhow::Result;
use chrono::{DateTime, Utc};
use rusqlite::{Connection, OpenFlags};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Google Antigravity. One SQLite database per conversation, in
/// `conversations/<id>.db`. Each `gen_metadata` row is one model call, stored as
/// a protobuf message without a published schema: the field numbers below come
/// from reading real conversations.
pub struct Antigravity;

impl Provider for Antigravity {
    fn id(&self) -> &'static str {
        "antigravity"
    }

    fn display_name(&self) -> &'static str {
        "Antigravity"
    }

    /// The app, the IDE and the CLI each have their own data folder.
    fn default_paths(&self) -> Vec<PathBuf> {
        let gemini = super::home().join(".gemini");
        ["antigravity", "antigravity-ide", "antigravity-cli"].iter().map(|d| gemini.join(d).join("conversations")).collect()
    }

    /// The database; its WAL maps back to it.
    fn source(&self, path: &Path) -> Option<PathBuf> {
        let name = path.file_name()?.to_str()?;
        let db = name.strip_suffix("-wal").unwrap_or(name);
        db.ends_with(".db").then(|| path.with_file_name(db))
    }

    /// Read whole each time; dedup on the response id keeps totals right.
    fn parse_file(&self, path: &Path, _from_offset: u64) -> Result<(Vec<UsageEvent>, u64)> {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
        let session = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let project = conn
            .query_row("SELECT data FROM trajectory_metadata_blob LIMIT 1", [], |r| r.get::<_, Vec<u8>>(0))
            .ok()
            .and_then(|blob| workspace(&blob));

        let mut stmt = conn.prepare("SELECT idx, data FROM gen_metadata WHERE data IS NOT NULL ORDER BY idx")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?)))?;
        let calls: Vec<_> = rows.filter_map(Result::ok).filter_map(|(idx, blob)| Some((idx, parse_call(&blob)?))).collect();

        // A call sometimes lacks the model name but keeps its number: borrow the name from another call.
        let names: HashMap<u64, String> = calls.iter().filter_map(|(_, c)| Some((c.model_number?, c.model.clone()?))).collect();
        let mut step_time = conn.prepare("SELECT metadata FROM steps WHERE idx = ?1")?;
        let events = calls
            .into_iter()
            .filter_map(|(idx, c)| {
                // Recent versions no longer date the call itself, only the step it produced.
                let timestamp = c.timestamp.or_else(|| {
                    let blob: Vec<u8> = step_time.query_row([c.step?], |r| r.get(0)).ok()?;
                    time(bytes(&blob, &[1])?)
                })?;
                Some(UsageEvent {
                    id: c.response.unwrap_or_else(|| format!("{session}:{idx}")),
                    agent: "antigravity".into(),
                    model: c.model.or_else(|| names.get(&c.model_number?).cloned()),
                    timestamp,
                    input: c.input,
                    output: c.output,
                    cache_read: c.cache_read,
                    cache_write: c.cache_write,
                    project: project.clone(),
                    session: Some(session.clone()),
                })
            })
            .collect();
        Ok((events, 0))
    }
}

struct Call {
    response: Option<String>,
    model: Option<String>,
    model_number: Option<u64>,
    timestamp: Option<DateTime<Utc>>,
    /// First step this call produced.
    step: Option<i64>,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
}

/// `None` for calls without usage (failed or cancelled).
fn parse_call(blob: &[u8]) -> Option<Call> {
    let chat = bytes(blob, &[1])?;
    // Adds up every attempt when a call was retried. Input excludes cache, output includes thinking.
    let usage = bytes(chat, &[4])?;
    let n = |field| number(usage, field).unwrap_or(0);
    let call = Call {
        response: text(usage, &[11]),
        model: text(chat, &[19]),
        model_number: number(usage, 1),
        timestamp: bytes(chat, &[9, 4]).and_then(time),
        step: bytes(blob, &[2]).and_then(|packed| varint(packed)).and_then(|(v, _)| i64::try_from(v).ok()),
        input: n(2),
        output: n(3),
        cache_read: n(5),
        cache_write: n(4),
    };
    (call.input + call.output + call.cache_read + call.cache_write > 0).then_some(call)
}

/// Project name from the first workspace URI, e.g. `file:///c:/dev/My%20App`.
fn workspace(blob: &[u8]) -> Option<String> {
    let uri = text(blob, &[1, 1])?;
    project_name(Some(&percent_decode(&uri)))
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| b.get(i + 1..i + 3)).flatten();
        match hex.and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok()) {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(b[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

// Just enough protobuf to walk a message by field number.

enum Value<'a> {
    Number(u64),
    Bytes(&'a [u8]),
    Fixed,
}

/// Reads one varint, returns it with the rest of the buffer.
fn varint(b: &[u8]) -> Option<(u64, &[u8])> {
    let mut value = 0u64;
    for (i, byte) in b.iter().take(10).enumerate() {
        value |= u64::from(byte & 0x7f) << (7 * i);
        if byte & 0x80 == 0 {
            return Some((value, &b[i + 1..]));
        }
    }
    None
}

/// Fields of a message, stopping at the first byte that doesn't parse.
fn fields(mut b: &[u8]) -> impl Iterator<Item = (u64, Value<'_>)> {
    std::iter::from_fn(move || {
        let (tag, rest) = varint(b)?;
        let (value, rest) = match tag & 7 {
            0 => varint(rest).map(|(v, rest)| (Value::Number(v), rest))?,
            1 => (Value::Fixed, rest.get(8..)?),
            2 => {
                let (len, rest) = varint(rest)?;
                let len = usize::try_from(len).ok()?;
                (Value::Bytes(rest.get(..len)?), &rest[len..])
            }
            5 => (Value::Fixed, rest.get(4..)?),
            _ => return None,
        };
        b = rest;
        Some((tag >> 3, value))
    })
}

fn bytes<'a>(b: &'a [u8], path: &[u64]) -> Option<&'a [u8]> {
    path.iter().try_fold(b, |b, want| {
        fields(b).find_map(|(field, v)| match v {
            Value::Bytes(x) if field == *want => Some(x),
            _ => None,
        })
    })
}

fn number(b: &[u8], want: u64) -> Option<u64> {
    fields(b).find_map(|(field, v)| match v {
        Value::Number(x) if field == want => Some(x),
        _ => None,
    })
}

fn text(b: &[u8], path: &[u64]) -> Option<String> {
    bytes(b, path).and_then(|x| std::str::from_utf8(x).ok()).filter(|s| !s.is_empty()).map(str::to_string)
}

/// `google.protobuf.Timestamp`.
fn time(b: &[u8]) -> Option<DateTime<Utc>> {
    let nanos = number(b, 2).and_then(|n| u32::try_from(n).ok()).unwrap_or(0);
    DateTime::from_timestamp(i64::try_from(number(b, 1)?).ok()?, nanos)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put_varint(out: &mut Vec<u8>, mut v: u64) {
        while v >= 0x80 {
            out.push(v as u8 | 0x80);
            v >>= 7;
        }
        out.push(v as u8);
    }

    fn num(field: u64, v: u64) -> Vec<u8> {
        let mut out = Vec::new();
        put_varint(&mut out, field << 3);
        put_varint(&mut out, v);
        out
    }

    fn msg(field: u64, body: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        put_varint(&mut out, field << 3 | 2);
        put_varint(&mut out, body.len() as u64);
        out.extend_from_slice(body);
        out
    }

    /// One `gen_metadata` blob: usage, optional date and model name, produced step.
    fn call(usage: &[u8], date: Option<u64>, model: Option<&str>, step: u8) -> Vec<u8> {
        let mut chat = msg(4, usage);
        chat.extend(msg(9, &date.map(|s| msg(4, &num(1, s))).unwrap_or_default()));
        if let Some(m) = model {
            chat.extend(msg(19, m.as_bytes()));
        }
        [msg(2, &[step]), msg(1, &chat)].concat()
    }

    #[test]
    fn reads_calls_with_usage() {
        let dir = std::env::temp_dir().join(format!("tally-antigravity-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("c1.db");
        let _ = std::fs::remove_file(&db);
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            "CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
             CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB);
             CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);",
        )
        .unwrap();
        let usage = |id: &str| [num(1, 1026), num(2, 2154), num(3, 35), num(5, 19135), num(9, 21), num(10, 14), msg(11, id.as_bytes())].concat();
        let blobs = [
            call(&usage("r1"), Some(1_779_432_853), Some("claude-opus-4-6-thinking"), 1),
            // Newer format: dated by its step. Also misses the model name.
            call(&usage("r2"), None, None, 3),
            // Failed call, no usage.
            call(&[], Some(1_779_432_860), None, 5),
            // No date anywhere, then a broken blob.
            call(&usage("r3"), None, None, 9),
            vec![0x0a, 0xff, 0xff],
        ];
        for (i, b) in blobs.iter().enumerate() {
            conn.execute("INSERT INTO gen_metadata VALUES (?1, ?2)", rusqlite::params![i as i64, b]).unwrap();
        }
        conn.execute("INSERT INTO steps VALUES (3, ?1)", [msg(1, &num(1, 1_797_093_507))]).unwrap();
        conn.execute("INSERT INTO trajectory_metadata_blob VALUES ('main', ?1)", [msg(1, &msg(1, b"file:///c:/dev/My%20App"))]).unwrap();
        drop(conn);

        let (events, _) = Antigravity.parse_file(&db, 0).unwrap();
        assert_eq!(events.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["r1", "r2"]);
        let e = &events[0];
        assert_eq!((e.input, e.output, e.cache_read, e.cache_write), (2154, 35, 19135, 0));
        assert_eq!(e.timestamp.timestamp(), 1_779_432_853);
        assert_eq!(e.project.as_deref(), Some("My App"));
        assert_eq!(e.session.as_deref(), Some("c1"));
        assert_eq!(events[1].timestamp.timestamp(), 1_797_093_507);
        assert_eq!(events[1].model.as_deref(), Some("claude-opus-4-6-thinking"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn maps_wal_to_db() {
        assert_eq!(Antigravity.source(Path::new("C:/x/c1.db-wal")), Some(PathBuf::from("C:/x/c1.db")));
        assert_eq!(Antigravity.source(Path::new("C:/x/c1.db")), Some(PathBuf::from("C:/x/c1.db")));
        assert_eq!(Antigravity.source(Path::new("C:/x/c1.db-shm")), None);
    }
}
