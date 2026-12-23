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

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

struct SidecarClient {
    child: Mutex<Child>,
    stdin: Mutex<ChildStdin>,
    // Requests may run concurrently; the reader dispatches responses by id.
    pending: Arc<Mutex<HashMap<u64, Sender<Value>>>>,
    next_id: AtomicU64,
    alive: Arc<AtomicBool>,
}

impl SidecarClient {
    fn start(app: Option<AppHandle>) -> Result<Self, String> {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let dev_script = manifest_dir
            .join("..")
            .join("sidecar")
            .join("index.mjs");
        let packaged_script = app
            .as_ref()
            .and_then(|app| app.path().resource_dir().ok())
            .map(|dir| dir.join("sidecar").join("index.mjs"))
            .filter(|path| path.exists());
        let script = packaged_script.unwrap_or(dev_script);

        if !script.exists() {
            return Err(format!("sidecar script not found: {}", script.display()));
        }

        let node = find_node();
        let mut command = Command::new(node);
        command
            .arg(&script)
            .env("PATH", crate::enriched_path())
            .env_remove("CLAUDE_CODE_CHILD_SESSION")
            .env_remove("CLAUDECODE")
            .env_remove("CLAUDE_CODE_ENTRYPOINT")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(claude) = crate::configured_claude_path() {
            command.env("CLAUDE_CODE_EXECUTABLE", claude);
        }
        let mut child = command.spawn().map_err(|error| {
            format!("failed to start sidecar with node. Make sure `node` is on PATH: {error}")
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "failed to capture sidecar stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "failed to capture sidecar stdout".to_string())?;
        if let Some(stderr) = child.stderr.take() {
            let log_app = app.clone();
            thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    if let Some(app) = log_app.as_ref() {
                        append_sidecar_log(app, &line);
                    } else {
                        eprintln!("[sidecar] {line}");
                    }
                }
            });
        }
        let pending: Arc<Mutex<HashMap<u64, Sender<Value>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let alive = Arc::new(AtomicBool::new(true));
        let reader_pending = Arc::clone(&pending);
        let reader_alive = Arc::clone(&alive);

        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                if value.get("event").is_some() {
                    if let Some(app) = app.as_ref() {
                        let _ = app.emit("sdk://event", value);
                    }
                    continue;
                }
                let Some(id) = value.get("id").and_then(Value::as_u64) else {
                    continue;
                };
                let sender = reader_pending
                    .lock()
                    .ok()
                    .and_then(|mut pending| pending.remove(&id));
                if let Some(sender) = sender {
                    let _ = sender.send(value);
                }
            }
            reader_alive.store(false, Ordering::SeqCst);
            if let Ok(mut pending) = reader_pending.lock() {
                // Dropping the senders wakes every waiting request immediately.
                pending.clear();
            }
            if let Some(app) = app.as_ref() {
                let _ = app.emit(
                    "sdk://event",
                    json!({ "event": "sdk.sidecar_exit", "runId": "" }),
                );
            }
        });

        Ok(Self {
            child: Mutex::new(child),
            stdin: Mutex::new(stdin),
            pending,
            next_id: AtomicU64::new(0),
            alive,
        })
    }

    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        if !self.is_alive() {
            return Err("sidecar exited before responding".to_string());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        let (sender, receiver) = mpsc::channel::<Value>();
        self.pending
            .lock()
            .map_err(|_| "sidecar pending map lock poisoned".to_string())?
            .insert(id, sender);

        let request = json!({
            "id": id,
            "method": method,
            "params": params,
        });
        let written = (|| -> Result<(), String> {
            let mut stdin = self
                .stdin
                .lock()
                .map_err(|_| "sidecar stdin lock poisoned".to_string())?;
            writeln!(stdin, "{request}")
                .map_err(|error| format!("failed to write sidecar request: {error}"))?;
            stdin
                .flush()
                .map_err(|error| format!("failed to flush sidecar request: {error}"))
        })();
        if let Err(error) = written {
            if let Ok(mut pending) = self.pending.lock() {
                pending.remove(&id);
            }
            self.alive.store(false, Ordering::SeqCst);
            return Err(error);
        }

        let deadline = Instant::now() + Duration::from_secs(180);
        let outcome = loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break Err("sidecar request timed out".to_string());
            }
            match receiver.recv_timeout(remaining) {
                Ok(response) => {
                    if response.get("id").and_then(Value::as_u64) != Some(id) {
                        continue;
                    }
                    if let Some(error) = response.get("error") {
                        let message = error
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("unknown sidecar error");
                        break Err(message.to_string());
                    }
                    break Ok(response.get("result").cloned().unwrap_or(Value::Null));
                }
                Err(RecvTimeoutError::Timeout) => {
                    break Err("sidecar request timed out".to_string())
                }
                Err(RecvTimeoutError::Disconnected) => {
                    break Err("sidecar exited before responding".to_string())
                }
            }
        };
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&id);
        }
        outcome
    }
}

pub(crate) fn append_sidecar_log(app: &AppHandle, line: &str) {
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    let _ = std::fs::create_dir_all(&dir);
    let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("app.log"))
    else {
        return;
    };
    let _ = writeln!(file, "[sidecar] {line}");
}

pub(crate) fn find_node() -> std::path::PathBuf {
    if let Some(configured) = crate::configured_node_path() {
        return configured;
    }
    if let Ok(explicit) = std::env::var("CLAUDE_SESSIONS_NODE") {
        let path = std::path::PathBuf::from(explicit);
        if path.is_file() {
            return path;
        }
    }
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Some(paths) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&paths) {
            candidates.push(directory.join("node"));
        }
    }
    for candidate in [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
        "/opt/local/bin/node",
    ] {
        candidates.push(std::path::PathBuf::from(candidate));
    }
    if let Some(home) = std::env::var_os("HOME") {
        candidates.push(std::path::PathBuf::from(home).join(".local/bin/node"));
    }
    for path in candidates {
        if path.is_file() {
            return path;
        }
    }
    std::path::PathBuf::from("node")
}

impl Drop for SidecarClient {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[derive(Default)]
struct SidecarRetry {
    attempts: u32,
    next_attempt: Option<Instant>,
}

#[derive(Default)]
pub struct SidecarState {
    inner: Mutex<Option<Arc<SidecarClient>>>,
    app: Mutex<Option<AppHandle>>,
    retry: Mutex<SidecarRetry>,
    start_lock: Mutex<()>,
}

impl SidecarState {
    pub fn attach(&self, app: AppHandle) {
        if let Ok(mut guard) = self.app.lock() {
            *guard = Some(app);
        }
    }

    pub fn is_alive(&self) -> bool {
        self.inner
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|client| client.is_alive()))
            .unwrap_or(false)
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            *guard = None;
        }
        if let Ok(mut retry) = self.retry.lock() {
            retry.attempts = 0;
            retry.next_attempt = None;
        }
    }

    pub fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        let app = self
            .app
            .lock()
            .map_err(|_| "sidecar app state lock poisoned".to_string())?
            .clone();
        let mut client = {
            let guard = self
                .inner
                .lock()
                .map_err(|_| "sidecar state lock poisoned".to_string())?;
            guard
                .as_ref()
                .filter(|client| client.is_alive())
                .cloned()
        };

        if client.is_none() {
            let _starting = self
                .start_lock
                .lock()
                .map_err(|_| "sidecar start lock poisoned".to_string())?;
            // Another request may have restarted it while we waited.
            {
                let mut guard = self
                    .inner
                    .lock()
                    .map_err(|_| "sidecar state lock poisoned".to_string())?;
                if let Some(existing) = guard.as_ref() {
                    if existing.is_alive() {
                        client = Some(Arc::clone(existing));
                    } else {
                        *guard = None;
                    }
                }
            }
            if client.is_none() {
                let wait = self
                    .retry
                    .lock()
                    .map_err(|_| "sidecar retry lock poisoned".to_string())?
                    .next_attempt
                    .map(|at| at.saturating_duration_since(Instant::now()))
                    .unwrap_or_default();
                if !wait.is_zero() {
                    thread::sleep(wait);
                }
                match SidecarClient::start(app) {
                    Ok(started) => {
                        let started = Arc::new(started);
                        *self
                            .inner
                            .lock()
                            .map_err(|_| "sidecar state lock poisoned".to_string())? =
                            Some(Arc::clone(&started));
                        if let Ok(mut retry) = self.retry.lock() {
                            retry.attempts = 0;
                            retry.next_attempt = None;
                        }
                        client = Some(started);
                    }
                    Err(error) => {
                        if let Ok(mut retry) = self.retry.lock() {
                            retry.attempts = retry.attempts.saturating_add(1);
                            let delay = 300u64
                                .saturating_mul(1u64 << retry.attempts.min(4))
                                .min(5_000);
                            retry.next_attempt =
                                Some(Instant::now() + Duration::from_millis(delay));
                        }
                        return Err(error);
                    }
                }
            }
        }
        let client = client.expect("sidecar was just initialized");

        let result = client.request(method, params);

        if !client.is_alive() {
            if let Ok(mut guard) = self.inner.lock() {
                let stale = guard
                    .as_ref()
                    .map(|current| Arc::ptr_eq(current, &client))
                    .unwrap_or(false);
                if stale {
                    // Dropping the client kills the process, so the next request starts fresh.
                    *guard = None;
                }
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sidecar_can_list_sessions_through_sdk() {
        let state = SidecarState::default();
        let hello = state.request("hello", json!({})).expect("sidecar hello");
        assert_eq!(hello.get("ok").and_then(Value::as_bool), Some(true));

        let result = state
            .request("sdk.list_sessions", json!({ "limit": 3 }))
            .expect("sdk.list_sessions");
        let sessions = result
            .get("sessions")
            .and_then(Value::as_array)
            .expect("sessions array");
        assert!(!sessions.is_empty(), "expected at least one local session");

        let empty = state.request(
            "sdk.start_query",
            json!({ "runId": "empty", "prompt": "" }),
        );
        assert!(empty.is_err(), "empty prompts must be rejected");

        let permission = state
            .request(
                "sdk.permission_response",
                json!({ "requestId": "missing", "behavior": "deny" }),
            )
            .expect("respond to missing permission");
        assert_eq!(
            permission.get("ok").and_then(Value::as_bool),
            Some(false)
        );

        let stopped = state
            .request("sdk.stop_query", json!({ "runId": "missing" }))
            .expect("stop missing query");
        assert_eq!(
            stopped.get("stopped").and_then(Value::as_bool),
            Some(false)
        );
    }

    #[test]
    fn concurrent_requests_are_routed_by_id() {
        let state = Arc::new(SidecarState::default());
        state.request("hello", json!({})).expect("warm sidecar");

        let slow_state = Arc::clone(&state);
        let slow = thread::spawn(move || {
            slow_state.request("sdk.list_commands", json!({ "cwd": "/tmp" }))
        });
        thread::sleep(Duration::from_millis(80));

        let started = Instant::now();
        let hello = state.request("hello", json!({})).expect("concurrent hello");
        let elapsed = started.elapsed();
        let slow_result = slow.join().expect("slow request thread");

        assert_eq!(hello.get("ok").and_then(Value::as_bool), Some(true));
        assert!(
            slow_result
                .as_ref()
                .ok()
                .and_then(|value| value.get("commands"))
                .and_then(Value::as_array)
                .is_some(),
            "list_commands failed: {slow_result:?}"
        );
        assert!(
            elapsed < Duration::from_millis(500),
            "hello was blocked behind list_commands for {elapsed:?}"
        );
    }
}
