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

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use serde_json::json;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command as StdCommand, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const BUFFER_LIMIT: usize = 1024 * 1024;
const BUFFER_TRIM_SLACK: usize = 256 * 1024;
const OUTPUT_CHANNEL_CHUNKS: usize = 128;
const SCREEN_SESSION_PREFIX: &str = "csd-native-";
const SCREEN_HISTORY_LINES: u32 = 10_000;
static NEXT_INSTANCE: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyAttach {
    pub reused: bool,
    pub instance: u64,
    pub data: String,
    pub seq: u64,
    pub cols: u16,
    pub rows: u16,
    pub running: bool,
}

/// Ring buffer of the most recent terminal bytes. `total` is monotonic and
/// lets the renderer de-duplicate replay vs. live chunks after a WebView remount.
#[derive(Default)]
struct PtyBuffer {
    data: Vec<u8>,
    total: u64,
}

impl PtyBuffer {
    fn append(&mut self, bytes: &[u8]) -> (u64, u64) {
        let start = self.total;
        self.total += bytes.len() as u64;
        self.data.extend_from_slice(bytes);
        // Trim in 256KB batches. Draining on every 16KB read would repeatedly
        // memmove the entire 1MB buffer during sustained terminal output.
        if self.data.len() > BUFFER_LIMIT + BUFFER_TRIM_SLACK {
            let overflow = self.data.len() - BUFFER_LIMIT;
            self.data.drain(0..overflow);
        }
        (start, self.total)
    }
}

pub(crate) fn find_claude() -> PathBuf {
    if let Some(configured) = crate::configured_claude_path() {
        return configured;
    }
    if let Ok(explicit) = std::env::var("CLAUDE_CODE_EXECUTABLE") {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            return path;
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(paths) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&paths) {
            candidates.push(directory.join("claude"));
        }
    }
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        candidates.push(home.join(".local/bin/claude"));
        candidates.push(home.join(".claude/local/claude"));
        candidates.push(home.join(".npm-global/bin/claude"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/claude"));
    candidates.push(PathBuf::from("/usr/local/bin/claude"));
    candidates.push(PathBuf::from("/usr/bin/claude"));
    for candidate in candidates {
        if candidate.is_file() {
            return candidate;
        }
    }
    PathBuf::from("claude")
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PersistentPtyInfo {
    pub supported: bool,
    pub ids: Vec<String>,
}

fn find_screen() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("CLAUDE_SESSIONS_SCREEN") {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            return Some(path);
        }
    }
    let mut candidates = vec![
        PathBuf::from("/usr/bin/screen"),
        PathBuf::from("/opt/homebrew/bin/screen"),
        PathBuf::from("/usr/local/bin/screen"),
    ];
    if let Some(paths) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&paths) {
            candidates.push(directory.join("screen"));
        }
    }
    candidates.into_iter().find(|path| path.is_file())
}

fn screen_name(id: &str) -> String {
    format!("csd-{id}")
}

fn parse_screen_list(output: &str) -> Vec<(String, bool)> {
    output
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            let (pid, name) = line.split_whitespace().next()?.split_once('.')?;
            if pid.is_empty() || !pid.chars().all(|value| value.is_ascii_digit()) {
                return None;
            }
            Some((name.to_string(), !line.contains("(Dead")))
        })
        .collect()
}

fn screen_list(screen: &Path) -> Vec<(String, bool)> {
    StdCommand::new(screen)
        .arg("-ls")
        .output()
        .ok()
        .map(|output| parse_screen_list(&String::from_utf8_lossy(&output.stdout)))
        .unwrap_or_default()
}

fn screen_exists(screen: &Path, name: &str) -> bool {
    screen_list(screen)
        .into_iter()
        .any(|(candidate, alive)| alive && candidate == name)
}

fn screen_session_pid(screen: &Path, name: &str) -> Option<u32> {
    let output = StdCommand::new(screen).arg("-ls").output().ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    for line in text.lines() {
        let line = line.trim();
        let Some(token) = line.split_whitespace().next() else {
            continue;
        };
        let Some((pid, candidate)) = token.split_once('.') else {
            continue;
        };
        if candidate == name && !line.contains("(Dead") {
            return pid.parse().ok();
        }
    }
    None
}

fn wait_screen_exists(screen: &Path, name: &str, timeout: Duration) -> bool {
    let started = Instant::now();
    while started.elapsed() < timeout {
        if screen_exists(screen, name) {
            return true;
        }
        thread::sleep(Duration::from_millis(40));
    }
    screen_exists(screen, name)
}

fn wait_screen_gone(screen: &Path, name: &str, timeout: Duration) -> bool {
    let started = Instant::now();
    while started.elapsed() < timeout {
        if !screen_exists(screen, name) {
            return true;
        }
        thread::sleep(Duration::from_millis(40));
    }
    !screen_exists(screen, name)
}

fn kill_screen(screen: &Path, name: &str) {
    // Screen's -X commands are asynchronous and can be ignored by a stuck
    // server. Try the protocol command first, then terminate the server PID.
    let _ = StdCommand::new(screen)
        .args(["-S", name, "-X", "quit"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    thread::sleep(Duration::from_millis(80));
    if screen_exists(screen, name) {
        if let Some(pid) = screen_session_pid(screen, name) {
            let _ = StdCommand::new("/bin/kill")
                .args(["-TERM", &pid.to_string()])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            thread::sleep(Duration::from_millis(120));
            if screen_exists(screen, name) {
                let _ = StdCommand::new("/bin/kill")
                    .args(["-KILL", &pid.to_string()])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
        }
    }
    let _ = StdCommand::new(screen)
        .arg("-wipe")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

pub fn persistent_info() -> PersistentPtyInfo {
    let Some(screen) = find_screen() else {
        return PersistentPtyInfo {
            supported: false,
            ids: Vec::new(),
        };
    };
    let mut ids = screen_list(&screen)
        .into_iter()
        .filter(|(_, alive)| *alive)
        .filter_map(|(name, _)| {
            name.strip_prefix(SCREEN_SESSION_PREFIX)
                .map(ToString::to_string)
        })
        .collect::<Vec<_>>();
    ids.sort();
    ids.dedup();
    PersistentPtyInfo {
        supported: true,
        ids,
    }
}

fn claude_path_env(claude: &Path) -> std::ffi::OsString {
    let mut path_entries: Vec<PathBuf> =
        std::env::split_paths(&crate::enriched_path()).collect();
    if let Some(parent) = claude.parent() {
        if !path_entries.iter().any(|entry| entry == parent) {
            path_entries.insert(0, parent.to_path_buf());
        }
    }
    std::env::join_paths(path_entries)
        .unwrap_or_else(|_| crate::enriched_path())
}

fn configure_claude_env_std(command: &mut StdCommand, claude: &Path) {
    command.env("TERM", "xterm-256color");
    // macOS screen (4.00.03) only stores 16 colors. Advertising truecolor
    // makes Claude emit 24-bit SGR sequences that screen mis-parses into
    // bright green/magenta cell backgrounds. Leaving COLORTERM unset makes
    // Claude choose its 16-color palette, which screen repaints faithfully.
    command.env_remove("COLORTERM");
    command.env("TERM_PROGRAM", "ClaudeSessions");
    command.env("PATH", claude_path_env(claude));
    command.env_remove("CLAUDECODE");
    command.env_remove("CLAUDE_CODE_ENTRYPOINT");
    command.env_remove("CLAUDE_CODE_CHILD_SESSION");
    command.env_remove("STY");
}

fn configure_claude_env_pty(command: &mut CommandBuilder, claude: &Path) {
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("TERM_PROGRAM", "ClaudeSessions");
    command.env("PATH", claude_path_env(claude));
    command.env_remove("CLAUDECODE");
    command.env_remove("CLAUDE_CODE_ENTRYPOINT");
    command.env_remove("CLAUDE_CODE_CHILD_SESSION");
    command.env_remove("STY");
}

fn create_screen_session(
    screen: &Path,
    name: &str,
    claude: &Path,
    cwd: &str,
    resume_session_id: Option<&str>,
    new_session_id: Option<&str>,
) -> Result<(), String> {
    let _ = StdCommand::new(screen)
        .arg("-wipe")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let mut command = StdCommand::new(screen);
    command
        .arg("-c")
        .arg("/dev/null")
        .arg("-q")
        .arg("-U")
        // Keep Ctrl-A and the usual readline keys for Claude. Screen's
        // default Ctrl-A command key would otherwise swallow them.
        .arg("-e")
        .arg("^^^")
        .arg("-h")
        .arg(SCREEN_HISTORY_LINES.to_string())
        .arg("-dmS")
        .arg(name)
        .arg(claude);
    if let Some(session_id) = resume_session_id.filter(|value| !value.trim().is_empty()) {
        command.arg("-r").arg(session_id);
    } else if let Some(session_id) = new_session_id.filter(|value| !value.trim().is_empty()) {
        command.arg("--session-id").arg(session_id);
    }
    command
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    configure_claude_env_std(&mut command, claude);
    let output = command
        .output()
        .map_err(|error| format!("failed to start screen session: {error}"))?;
    if !output.status.success() || !wait_screen_exists(screen, name, Duration::from_secs(2)) {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "screen did not keep the session alive".to_string()
        } else {
            format!("screen failed: {stderr}")
        });
    }
    Ok(())
}

type SpawnedPty = (
    Box<dyn MasterPty + Send>,
    Box<dyn Write + Send>,
    Box<dyn Child + Send + Sync>,
    Box<dyn Read + Send>,
);

fn spawn_pty_command(
    command: CommandBuilder,
    cols: u16,
    rows: u16,
) -> Result<SpawnedPty, String> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| format!("failed to open PTY: {error}"))?;
    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| format!("failed to start process in PTY: {error}"))?;
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|error| format!("failed to read PTY: {error}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|error| format!("failed to write PTY: {error}"))?;
    Ok((pair.master, writer, child, reader))
}

struct PtySession {
    instance: u64,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
    buffer: Arc<Mutex<PtyBuffer>>,
    cols: u16,
    rows: u16,
}

fn snapshot_session(session: &mut PtySession, reused: bool) -> Result<PtyAttach, String> {
    let running = session
        .child
        .try_wait()
        .map(|status| status.is_none())
        .unwrap_or(false);
    let (data, seq) = {
        let buffer = session
            .buffer
            .lock()
            .map_err(|_| "PTY buffer lock poisoned".to_string())?;
        (BASE64.encode(&buffer.data), buffer.total)
    };
    Ok(PtyAttach {
        reused,
        instance: session.instance,
        data,
        seq,
        cols: session.cols,
        rows: session.rows,
        running,
    })
}

#[derive(Default)]
pub struct PtyState {
    operation: Mutex<()>,
    sessions: Mutex<HashMap<String, PtySession>>,
    /// App-local session modes. Kept in memory so starting a terminal never
    /// waits behind a long SQLite index write.
    modes: Mutex<HashMap<String, String>>,
}

impl PtyState {
    pub fn set_modes(&self, modes: HashMap<String, String>) {
        if let Ok(mut cached) = self.modes.lock() {
            *cached = modes;
        }
    }

    pub fn modes_snapshot(&self) -> HashMap<String, String> {
        self.modes
            .lock()
            .map(|modes| modes.clone())
            .unwrap_or_default()
    }

    pub fn remember_mode(&self, session_id: &str, mode: &str) {
        if let Ok(mut modes) = self.modes.lock() {
            modes.insert(session_id.to_string(), mode.to_string());
        }
    }

    pub fn forget_mode(&self, session_id: &str) {
        if let Ok(mut modes) = self.modes.lock() {
            modes.remove(session_id);
        }
    }

    pub fn mode(&self, session_id: &str) -> Option<String> {
        self.modes
            .lock()
            .ok()
            .and_then(|modes| modes.get(session_id).cloned())
    }

    pub fn is_structured(&self, session_id: &str) -> bool {
        self.mode(session_id).as_deref() == Some("structured")
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start(
        &self,
        app: AppHandle,
        id: String,
        cwd: String,
        resume_session_id: Option<String>,
        new_session_id: Option<String>,
        cols: u16,
        rows: u16,
        restart: bool,
    ) -> Result<PtyAttach, String> {
        let _operation = self
            .operation
            .lock()
            .map_err(|_| "PTY operation lock poisoned".to_string())?;
        if !restart {
            // The stable native-<sessionId> id means a remounted WebView can
            // attach to the existing PTY and replay its buffer.
            let mut sessions = self
                .sessions
                .lock()
                .map_err(|_| "PTY state lock poisoned".to_string())?;
            if let Some(session) = sessions.get_mut(&id) {
                return snapshot_session(session, true);
            }
        }
        {
            let mut sessions = self
                .sessions
                .lock()
                .map_err(|_| "PTY state lock poisoned".to_string())?;
            if let Some(mut session) = sessions.remove(&id) {
                let _ = session.child.kill();
                let _ = session.child.wait();
            }
        }

        let claude = find_claude();
        let screen_backend = if let Some(screen) = find_screen() {
            let name = screen_name(&id);
            let mut existed = screen_exists(&screen, &name);
            if restart && existed {
                kill_screen(&screen, &name);
                wait_screen_gone(&screen, &name, Duration::from_secs(1));
                existed = false;
            }
            if !existed {
                if let Err(error) = create_screen_session(
                    &screen,
                    &name,
                    &claude,
                    &cwd,
                    resume_session_id.as_deref(),
                    new_session_id.as_deref(),
                ) {
                    // screen is an enhancement: when it cannot start, fall back
                    // to the previous in-process PTY path instead of failing.
                    eprintln!("persistent PTY unavailable for {id}: {error}");
                }
            }
            if screen_exists(&screen, &name) {
                let mut command = CommandBuilder::new(&screen);
                // The server is started with -U; the attach client needs the
                // same flag or screen 4.00.03 replaces every wide (CJK/emoji)
                // cell with "?" while relaying the virtual screen.
                for argument in ["-c", "/dev/null", "-q", "-U", "-e", "^^^", "-x"] {
                    command.arg(argument);
                }
                command.arg(&name);
                command.env("TERM", "xterm-256color");
                command.env("COLORTERM", "truecolor");
                command.env_remove("STY");
                match spawn_pty_command(command, cols, rows) {
                    Ok((master, writer, child, reader)) => Some((
                        master,
                        writer,
                        child,
                        reader,
                        Some(name),
                        existed,
                    )),
                    // If a persistent screen exists, never start a second
                    // Claude process in parallel; report the attach failure.
                    Err(error) => {
                        return Err(format!(
                            "failed to attach persistent terminal: {error}"
                        ))
                    }
                }
            } else {
                None
            }
        } else {
            None
        };

        let instance = NEXT_INSTANCE.fetch_add(1, Ordering::Relaxed);
        let (master, writer, child, reader, _screen_name, reused) =
            match screen_backend {
                Some(backend) => backend,
                None => {
                    let mut command = CommandBuilder::new(claude.clone());
                    if let Some(session_id) =
                        resume_session_id.filter(|value| !value.trim().is_empty())
                    {
                        command.arg("-r");
                        command.arg(session_id);
                    } else if let Some(session_id) =
                        new_session_id.filter(|value| !value.trim().is_empty())
                    {
                        // The fallback must bind a fresh native session to the
                        // id the app generated, exactly like the screen backend.
                        command.arg("--session-id");
                        command.arg(session_id);
                    }
                    command.cwd(&cwd);
                    configure_claude_env_pty(&mut command, &claude);
                    let (master, writer, child, reader) =
                        spawn_pty_command(command, cols, rows)?;
                    (master, writer, child, reader, None, false)
                }
            };

        let buffer = Arc::new(Mutex::new(PtyBuffer::default()));
        // Bounded channel: if the emitter/UI falls behind, the reader blocks
        // instead of letting terminal output grow without limit in memory.
        let (chunk_tx, chunk_rx) = mpsc::sync_channel::<Vec<u8>>(OUTPUT_CHANNEL_CHUNKS);
        thread::spawn(move || {
            let mut read_buffer = [0u8; 16 * 1024];
            let mut reader = reader;
            loop {
                match reader.read(&mut read_buffer) {
                    Ok(0) => break,
                    Ok(bytes) => {
                        if chunk_tx.send(read_buffer[..bytes].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });

        let emit_id = id.clone();
        let emit_instance = instance;
        let emit_buffer = Arc::clone(&buffer);
        thread::spawn(move || {
            let mut pending: Vec<u8> = Vec::new();
            let mut pending_start = 0u64;
            let mut pending_end = 0u64;
            let mut last_flush = Instant::now();
            loop {
                match chunk_rx.recv_timeout(Duration::from_millis(8)) {
                    Ok(chunk) => {
                        if let Ok(mut buffer) = emit_buffer.lock() {
                            let (start, end) = buffer.append(&chunk);
                            if pending.is_empty() {
                                pending_start = start;
                            }
                            pending_end = end;
                        }
                        pending.extend_from_slice(&chunk);
                        if pending.len() >= 64 * 1024
                            || last_flush.elapsed() >= Duration::from_millis(16)
                        {
                            flush_output(
                                &app,
                                &emit_id,
                                emit_instance,
                                &mut pending,
                                pending_start,
                                pending_end,
                            );
                            last_flush = Instant::now();
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        if !pending.is_empty() {
                            flush_output(
                                &app,
                                &emit_id,
                                emit_instance,
                                &mut pending,
                                pending_start,
                                pending_end,
                            );
                            last_flush = Instant::now();
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        if !pending.is_empty() {
                            flush_output(
                                &app,
                                &emit_id,
                                emit_instance,
                                &mut pending,
                                pending_start,
                                pending_end,
                            );
                        }
                        break;
                    }
                }
            }
            let _ = app.emit(
                "pty://exit",
                json!({ "id": emit_id, "instance": emit_instance }),
            );
        });

        self.sessions
            .lock()
            .map_err(|_| "PTY state lock poisoned".to_string())?
            .insert(
                id,
                PtySession {
                    instance,
                    master,
                    writer,
                    child,
                    buffer,
                    cols: cols.max(1),
                    rows: rows.max(1),
                },
            );
        Ok(PtyAttach {
            reused,
            instance,
            data: String::new(),
            seq: 0,
            cols: cols.max(1),
            rows: rows.max(1),
            running: true,
        })
    }

    pub fn is_running(&self, id: &str) -> Result<bool, String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "PTY state lock poisoned".to_string())?;
        let Some(session) = sessions.get_mut(id) else {
            return Ok(false);
        };
        Ok(session
            .child
            .try_wait()
            .map(|status| status.is_none())
            .unwrap_or(false))
    }

    pub fn write(&self, id: &str, data: &str) -> Result<(), String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "PTY state lock poisoned".to_string())?;
        let session = sessions
            .get_mut(id)
            .ok_or_else(|| format!("PTY session not found: {id}"))?;
        session
            .writer
            .write_all(data.as_bytes())
            .map_err(|error| format!("failed to write PTY: {error}"))?;
        session
            .writer
            .flush()
            .map_err(|error| format!("failed to flush PTY: {error}"))
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "PTY state lock poisoned".to_string())?;
        let session = sessions
            .get_mut(id)
            .ok_or_else(|| format!("PTY session not found: {id}"))?;
        session
            .master
            .resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| format!("failed to resize PTY: {error}"))?;
        session.cols = cols.max(1);
        session.rows = rows.max(1);
        Ok(())
    }

    pub fn stop(&self, id: &str) -> Result<(), String> {
        let _operation = self
            .operation
            .lock()
            .map_err(|_| "PTY operation lock poisoned".to_string())?;
        let removed = {
            let mut sessions = self
                .sessions
                .lock()
                .map_err(|_| "PTY state lock poisoned".to_string())?;
            sessions.remove(id)
        };
        if let Some(mut session) = removed {
            let _ = session.child.kill();
            let _ = session.child.wait();
        }
        if let Some(screen) = find_screen() {
            let name = screen_name(id);
            if screen_exists(&screen, &name) {
                kill_screen(&screen, &name);
                // Screen's kill command is asynchronous. Waiting keeps an
                // immediate reconnect from attaching to the dying session.
                wait_screen_gone(&screen, &name, Duration::from_millis(800));
            }
        }
        Ok(())
    }

    pub fn stop_all(&self) {
        let Ok(_operation) = self.operation.lock() else {
            return;
        };
        let removed = self
            .sessions
            .lock()
            .map(|mut sessions| sessions.drain().collect::<Vec<_>>())
            .unwrap_or_default();
        for (_, mut session) in removed {
            let _ = session.child.kill();
            let _ = session.child.wait();
        }
        if let Some(screen) = find_screen() {
            for (name, alive) in screen_list(&screen) {
                if alive && name.starts_with(SCREEN_SESSION_PREFIX) {
                    kill_screen(&screen, &name);
                }
            }
        }
    }

    /// Close only the local attach clients. Persistent screen sessions keep
    /// running so the next app launch can reconnect to the same Claude TUI.
    pub fn detach_all(&self) {
        let Ok(_operation) = self.operation.lock() else {
            return;
        };
        let removed = self
            .sessions
            .lock()
            .map(|mut sessions| sessions.drain().collect::<Vec<_>>())
            .unwrap_or_default();
        for (_, mut session) in removed {
            let _ = session.child.kill();
            let _ = session.child.wait();
        }
    }
}

fn flush_output(
    app: &AppHandle,
    id: &str,
    instance: u64,
    pending: &mut Vec<u8>,
    seq_start: u64,
    seq_end: u64,
) {
    if pending.is_empty() {
        return;
    }
    let data = BASE64.encode(&pending);
    pending.clear();
    let _ = app.emit(
        "pty://data",
        json!({
            "id": id,
            "instance": instance,
            "data": data,
            "encoding": "base64",
            "seqStart": seq_start,
            "seqEnd": seq_end,
        }),
    );
}

impl Drop for PtyState {
    fn drop(&mut self) {
        // App shutdown must preserve background screen sessions. Explicit
        // stop_all() is used when the user closes a terminal or restarts
        // runtimes.
        self.detach_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buffer_keeps_only_the_recent_tail_and_tracks_sequence() {
        let mut buffer = PtyBuffer::default();
        let first = vec![b'a'; BUFFER_LIMIT + BUFFER_TRIM_SLACK + 1024];
        let (start, end) = buffer.append(&first);
        assert_eq!((start, end), (0, first.len() as u64));
        assert_eq!(buffer.data.len(), BUFFER_LIMIT);
        let (start, end) = buffer.append(b"tail");
        assert_eq!(start, first.len() as u64);
        assert_eq!(end, first.len() as u64 + 4);
        assert!(buffer.data.len() <= BUFFER_LIMIT + BUFFER_TRIM_SLACK);
        assert_eq!(&buffer.data[buffer.data.len() - 4..], b"tail");
    }

    #[test]
    fn parses_screen_sessions_and_names() {
        let output = "There are screens on:\n\t123.csd-native-abc\t(Detached)\n\t456.csd-native-dead\t(Dead ???)\n";
        assert_eq!(
            parse_screen_list(output),
            vec![
                ("csd-native-abc".to_string(), true),
                ("csd-native-dead".to_string(), false),
            ]
        );
        assert_eq!(screen_name("native-abc"), "csd-native-abc");
        assert!(parse_screen_list("No Sockets found").is_empty());
    }

    #[test]
    fn creates_a_detached_screen_for_a_command() {
        use std::os::unix::fs::PermissionsExt;
        let Some(screen) = find_screen() else {
            return;
        };
        let dir = std::env::temp_dir().join(format!(
            "csd-screen-create-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let script = dir.join("fake-claude");
        std::fs::write(&script, "#!/bin/sh\nprintf 'ready\\n'\nsleep 5\n")
            .expect("write script");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .expect("chmod script");
        let name = format!(
            "csd-native-test-create-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let created = create_screen_session(
            &screen,
            &name,
            &script,
            dir.to_str().unwrap_or("/tmp"),
            Some("resume-probe"),
            None,
        );
        assert!(created.is_ok(), "create screen: {created:?}");
        assert!(screen_exists(&screen, &name));
        let expected_id = name
            .strip_prefix(SCREEN_SESSION_PREFIX)
            .unwrap_or(&name)
            .to_string();
        let info = persistent_info();
        assert!(info.supported);
        assert!(info.ids.contains(&expected_id));
        kill_screen(&screen, &name);
        wait_screen_gone(&screen, &name, Duration::from_secs(1));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn screen_session_survives_detach_and_preserves_utf8() {
        let Some(screen) = find_screen() else {
            return;
        };
        let name = format!(
            "csd-native-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let created = StdCommand::new(&screen)
            .args([
                "-c",
                "/dev/null",
                "-q",
                "-U",
                "-dmS",
                &name,
                "/bin/sh",
                "-c",
                "printf 'ready 中文\n'; sleep 5",
            ])
            .status();
        if !created.map(|status| status.success()).unwrap_or(false) {
            return;
        }
        if !wait_screen_exists(&screen, &name, Duration::from_secs(2)) {
            kill_screen(&screen, &name);
            return;
        }

        let mut command = CommandBuilder::new(&screen);
        for argument in ["-c", "/dev/null", "-q", "-U", "-e", "^^^", "-x"] {
            command.arg(argument);
        }
        command.arg(&name);
        command.env("TERM", "xterm-256color");
        let (master, writer, mut child, mut reader) =
            spawn_pty_command(command, 80, 24).expect("attach screen");
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            let mut buffer = [0u8; 4096];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(bytes) => {
                        if tx.send(buffer[..bytes].to_vec()).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        let needle = "中文".as_bytes();
        let mut output = Vec::new();
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while std::time::Instant::now() < deadline {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            match rx.recv_timeout(remaining.min(Duration::from_millis(500))) {
                Ok(chunk) => {
                    output.extend_from_slice(&chunk);
                    if output.windows(needle.len()).any(|window| window == needle) {
                        break;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        assert!(!output.is_empty(), "screen attach produced no output");
        assert!(
            output.windows(needle.len()).any(|window| window == needle),
            "screen attach should preserve UTF-8 wide characters"
        );

        // Closing the local client must leave the daemonized screen and its
        // child alive for the next app launch.
        let _ = child.kill();
        let _ = child.wait();
        drop(writer);
        drop(master);
        thread::sleep(Duration::from_millis(250));
        assert!(
            screen_exists(&screen, &name),
            "screen session should survive client close"
        );
        kill_screen(&screen, &name);
        wait_screen_gone(&screen, &name, Duration::from_secs(1));
    }

    #[test]
    fn launches_claude_inside_a_pty_when_available() {
        let claude = find_claude();
        if !claude.is_file() {
            return;
        }
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 100,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("open pty");
        let mut command = CommandBuilder::new(claude);
        command.arg("--version");
        command.env("TERM", "xterm-256color");
        let mut child = pair.slave.spawn_command(command).expect("spawn claude");
        let mut reader = pair.master.try_clone_reader().expect("clone reader");
        let mut output = Vec::new();
        let mut buffer = [0u8; 4096];
        for _ in 0..8 {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(bytes) => {
                    output.extend_from_slice(&buffer[..bytes]);
                    if String::from_utf8_lossy(&output).contains("Claude Code") {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let text = String::from_utf8_lossy(&output);
        assert!(text.contains("Claude Code"), "unexpected output: {text}");
        let _ = child.kill();
        let _ = child.wait();
    }
}
