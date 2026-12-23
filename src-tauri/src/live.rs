/*
 * Copyright 2026 Folio contributors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LiveSession {
    pub pid: u32,
    pub session_id: String,
    pub cwd: String,
    pub name: String,
    pub status: String,
    pub started_at: u64,
    pub updated_at: u64,
    pub waiting_for: Option<String>,
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

fn process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    let result = unsafe { libc::kill(pid as libc::pid_t, 0) };
    if result == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// A stale registry entry can outlive its process, and macOS may reuse the PID
/// for an unrelated app. Verify that the live PID still looks like a Claude
/// process before showing an external-terminal warning.
#[cfg(target_os = "macos")]
fn process_is_claude(pid: u32) -> bool {
    let mut buffer = vec![0_u8; 4096];
    let length = unsafe {
        libc::proc_pidpath(
            pid as libc::c_int,
            buffer.as_mut_ptr().cast(),
            buffer.len() as u32,
        )
    };
    if length > 0 {
        let path = String::from_utf8_lossy(&buffer[..length as usize]).to_lowercase();
        if path.contains("claude") {
            return true;
        }
    }
    let Ok(output) = std::process::Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "command="])
        .output()
    else {
        return false;
    };
    let command = String::from_utf8_lossy(&output.stdout).to_lowercase();
    command.contains("claude")
}

#[cfg(not(target_os = "macos"))]
fn process_is_claude(_pid: u32) -> bool {
    true
}

fn value_u64(value: &Value, key: &str) -> u64 {
    value.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn parse_live_session(value: &Value) -> Option<LiveSession> {
    let pid = value.get("pid").and_then(Value::as_u64)? as u32;
    if !process_alive(pid) || !process_is_claude(pid) {
        return None;
    }
    let session_id = value
        .get("sessionId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if session_id.is_empty() {
        return None;
    }

    let cwd = value
        .get("cwd")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let name = value
        .get("name")
        .and_then(Value::as_str)
        .map(ToString::to_string)
        .unwrap_or_else(|| {
            PathBuf::from(&cwd)
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("claude")
                .to_string()
        });
    let status = value
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("idle")
        .to_string();

    Some(LiveSession {
        pid,
        session_id,
        cwd,
        name,
        status,
        started_at: value_u64(value, "startedAt"),
        updated_at: value_u64(value, "updatedAt"),
        waiting_for: value
            .get("waitingFor")
            .and_then(Value::as_str)
            .map(ToString::to_string),
    })
}

fn from_session_files() -> Vec<LiveSession> {
    let Some(home) = home_dir() else {
        return Vec::new();
    };
    let dir = home.join(".claude").join("sessions");
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };

    let mut sessions = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        if let Some(session) = parse_live_session(&value) {
            sessions.push(session);
        }
    }

    sessions.sort_by(|left, right| {
        status_rank(&right.status)
            .cmp(&status_rank(&left.status))
            .then_with(|| right.updated_at.cmp(&left.updated_at))
    });
    sessions
}

fn status_rank(status: &str) -> u8 {
    match status {
        "busy" => 3,
        "waiting" => 2,
        "idle" => 1,
        _ => 0,
    }
}

static AGENTS_FALLBACK_CACHE: OnceLock<Mutex<Option<(Instant, Vec<LiveSession>)>>> =
    OnceLock::new();

fn from_agents_cli() -> Vec<LiveSession> {
    // Spawning the Node CLI is expensive. The 8s live poll hits this fallback
    // whenever the file registry is empty, so cache even an empty result.
    let cache = AGENTS_FALLBACK_CACHE.get_or_init(|| Mutex::new(None));
    let Ok(mut guard) = cache.lock() else {
        return Vec::new();
    };
    if let Some((built_at, sessions)) = guard.as_ref() {
        if built_at.elapsed() < Duration::from_secs(30) {
            return sessions.clone();
        }
    }
    let sessions = (|| {
        let output = std::process::Command::new("claude")
            .args(["agents", "--json"])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let value = serde_json::from_slice::<Value>(&output.stdout).ok()?;
        Some(
            value
                .as_array()?
                .iter()
                .filter_map(parse_live_session)
                .collect::<Vec<_>>(),
        )
    })()
    .unwrap_or_default();
    *guard = Some((Instant::now(), sessions.clone()));
    sessions
}

/// Reads the live-process registry that Claude Code maintains in
/// `~/.claude/sessions`. Falls back to `claude agents --json` when the
/// registry is unavailable.
pub fn list_live_sessions() -> Vec<LiveSession> {
    let sessions = from_session_files();
    if sessions.is_empty() {
        from_agents_cli()
    } else {
        sessions
    }
}

/// Read a process environment through KERN_PROCARGS2. Unlike `ps eww`, this
/// works for foreground TUI processes on macOS without printing credentials.
#[cfg(target_os = "macos")]
fn process_environment(pid: u32) -> Vec<Vec<u8>> {
    const KERN_PROCARGS2: libc::c_int = 49;
    unsafe {
        let mut mib = [libc::CTL_KERN, KERN_PROCARGS2, pid as libc::c_int];
        let mut size: libc::size_t = 0;
        if libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as libc::c_uint,
            std::ptr::null_mut(),
            &mut size,
            std::ptr::null_mut(),
            0,
        ) != 0
            || size == 0
        {
            return Vec::new();
        }
        let mut buffer = vec![0u8; size];
        if libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as libc::c_uint,
            buffer.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        ) != 0
        {
            return Vec::new();
        }
        buffer.truncate(size);
        if buffer.len() < 4 {
            return Vec::new();
        }
        let argc = i32::from_ne_bytes([buffer[0], buffer[1], buffer[2], buffer[3]]);
        if !(0..=4096).contains(&argc) {
            return Vec::new();
        }
        let mut parts = buffer[4..].split(|byte| *byte == 0);
        let _exec_path = parts.next();
        for _ in 0..argc {
            if parts.next().is_none() {
                return Vec::new();
            }
        }
        parts
            .filter(|part| !part.is_empty())
            .map(|part| part.to_vec())
            .collect()
    }
}

#[cfg(not(target_os = "macos"))]
fn process_environment(pid: u32) -> Vec<Vec<u8>> {
    let Ok(output) = std::process::Command::new("ps")
        .args(["eww", "-p", &pid.to_string(), "-o", "command="])
        .output()
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .split_whitespace()
        .map(|token| token.as_bytes().to_vec())
        .collect()
}

fn environment_belongs_to_native(environment: &[Vec<u8>], session_id: &str) -> bool {
    let needle = format!("csd-native-{session_id}");
    environment.iter().any(|entry| {
        entry
            .strip_prefix(b"STY=")
            .map(|value| String::from_utf8_lossy(value).contains(&needle))
            .unwrap_or(false)
    })
}

/// A Claude process launched by one of this app's persistent native terminals
/// carries the screen session name in `STY`. Such a process is not an external
/// terminal, even while its screen server is shutting down.
fn process_belongs_to_native_screen(pid: u32, session_id: &str) -> bool {
    environment_belongs_to_native(&process_environment(pid), session_id)
}

/// True only when the session is live in a terminal that this app does not
/// own. `list_live_sessions` still includes native terminals for status display,
/// but opening native mode must ignore those to avoid self-conflicts.
pub fn session_is_live(session_id: &str) -> bool {
    from_session_files().iter().any(|session| {
        session.session_id == session_id
            && !process_belongs_to_native_screen(session.pid, session_id)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_our_screen_sty_in_environment() {
        let environment = vec![
            b"PATH=/usr/bin".to_vec(),
            b"STY=123.csd-native-s1".to_vec(),
        ];
        assert!(environment_belongs_to_native(&environment, "s1"));
        assert!(!environment_belongs_to_native(&environment, "s2"));
        assert!(!environment_belongs_to_native(&environment, "s1-extra"));
    }

    #[test]
    fn reads_live_sessions_if_available() {
        let sessions = list_live_sessions();
        println!("found {} live Claude sessions", sessions.len());
        for session in sessions.iter().take(3) {
            assert!(!session.session_id.is_empty());
            assert!(session.pid > 0);
        }
    }
}
