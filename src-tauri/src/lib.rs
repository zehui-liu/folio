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
mod indexer;
mod live;
mod mcp_config;
mod pty;
mod sidecar;
mod store;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use notify::Watcher;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use pty::PtyState;
use sidecar::SidecarState;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use store::{IndexStore, SearchIndexStatus, TagSummary};
use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter, LogicalSize, Manager, WindowEvent};

type StoreState<'a> = tauri::State<'a, Mutex<IndexStore>>;
type CancelState<'a> = tauri::State<'a, IndexCancelState>;

static REFRESH_ACTIVE: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

fn index_trace(message: impl AsRef<str>) {
    use std::io::Write;
    if std::env::var_os("FOLIO_INDEX_TRACE").is_none() {
        return;
    }
    let line = format!("[index] {}", message.as_ref());
    eprintln!("{line}");
    // GUI launches have no usable stderr. Mirror the opt-in trace into app.log
    // so a slow refresh can be diagnosed from the settings log viewer.
    if let Some(home) = std::env::var_os("HOME") {
        let path = PathBuf::from(home)
            .join("Library/Application Support/local.claude.sessions.desktop/app.log");
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
        {
            let _ = writeln!(file, "{line}");
        }
    }
}

struct RefreshActiveGuard;

impl Drop for RefreshActiveGuard {
    fn drop(&mut self) {
        REFRESH_ACTIVE.fetch_sub(1, Ordering::Relaxed);
    }
}

struct IndexCancelState(Arc<AtomicBool>);

/// Refresh requests arrive from startup, the file watcher, run completion, and
/// manual actions. A long scan used to let them pile up, and every queued call
/// then repeated the same scan and waited on the index writer lock. The gate
/// serializes refreshes and lets callers that waited for an already-finished
/// scan return the current list instead of scanning again.
struct IndexRefreshGate {
    lock: tauri::async_runtime::Mutex<()>,
    generation: std::sync::atomic::AtomicU64,
}

impl Default for IndexRefreshGate {
    fn default() -> Self {
        Self {
            lock: tauri::async_runtime::Mutex::new(()),
            generation: std::sync::atomic::AtomicU64::new(0),
        }
    }
}

/// Serializes lazy message-index builds with a full clear, so a clear cannot
/// race a batch that is still adding rows.
struct SearchIndexGate(tauri::async_runtime::Mutex<()>);

impl Default for SearchIndexGate {
    fn default() -> Self {
        Self(tauri::async_runtime::Mutex::new(()))
    }
}

struct SearchIndexCancelState(Arc<AtomicBool>);

struct CloseBehaviorState(AtomicBool);

#[derive(Clone)]
struct DbPathState(PathBuf);

/// Run filesystem/SQLite work off the WebView thread. Tauri executes sync
/// commands on the main thread, so multi-MB transcript and index reads there
/// freeze every click until they finish.
async fn blocking<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| format!("background task failed: {error}"))?
}

#[tauri::command]
fn cancel_index(cancel: CancelState<'_>) {
    cancel.0.store(true, Ordering::Relaxed);
}

#[tauri::command]
async fn refresh_index(
    app: tauri::AppHandle,
    cancel: CancelState<'_>,
    state: StoreState<'_>,
    gate: tauri::State<'_, IndexRefreshGate>,
) -> Result<Vec<indexer::SessionSummary>, String> {
    let requested_generation = gate.generation.load(Ordering::Acquire);
    let _gate = gate.lock.lock().await;
    if gate.generation.load(Ordering::Acquire) > requested_generation {
        index_trace("refresh skipped: a newer scan already completed");
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        return store.list_sessions(None);
    }

    let refresh_active = REFRESH_ACTIVE.fetch_add(1, Ordering::Relaxed) + 1;
    let _refresh_guard = RefreshActiveGuard;
    let started = Instant::now();
    cancel.0.store(false, Ordering::Relaxed);
    let previous = {
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.list_sessions(None)?
    };
    index_trace(format!(
        "refresh start active={refresh_active} sessions={}",
        previous.len()
    ));
    let scan_previous = previous.clone();
    let cancel_flag = Arc::clone(&cancel.0);
    let progress_app = app.clone();
    let scan_started = Instant::now();
    let delta = blocking(move || {
        let mut last_progress = Instant::now() - Duration::from_secs(1);
        indexer::scan_sessions_delta_with_progress(
            &scan_previous,
            cancel_flag.as_ref(),
            |done, total| {
                // Hundreds of sessions can be scanned within a few dozen ms;
                // one event per file would flood the WebView with renders.
                if done < total && last_progress.elapsed() < Duration::from_millis(120) {
                    return;
                }
                last_progress = Instant::now();
                let _ = progress_app.emit(
                    "index://progress",
                    json!({ "done": done, "total": total }),
                );
            },
        )
    })
    .await?;
    let scan_ms = scan_started.elapsed().as_millis();
    let next_ids = delta
        .sessions
        .iter()
        .map(|session| session.id.as_str())
        .collect::<std::collections::HashSet<_>>();
    let removed = previous
        .iter()
        .filter(|session| !next_ids.contains(session.id.as_str()))
        .map(|session| session.id.clone())
        .collect::<Vec<_>>();
    let apply_started = Instant::now();
    let mut store = state
        .lock()
        .map_err(|_| "index store lock poisoned".to_string())?;
    store.apply_scan(&delta.changed, &removed)?;
    let apply_ms = apply_started.elapsed().as_millis();
    let checkpoint_started = Instant::now();
    let _ = store.checkpoint();
    let checkpoint_ms = checkpoint_started.elapsed().as_millis();
    let list = store.list_sessions(None);
    gate.generation.fetch_add(1, Ordering::Release);
    index_trace(format!(
        "refresh done active={refresh_active} scan={scan_ms}ms apply={apply_ms}ms checkpoint={checkpoint_ms}ms total={}ms changed={} removed={} bytes={}",
        started.elapsed().as_millis(),
        delta.changed.len(),
        removed.len(),
        delta.changed.iter().map(|session| session.file_size).sum::<u64>(),
    ));
    list
}

fn rebuild_lazy_messages(
    sessions: &mut [indexer::SessionSummary],
    indexed: &HashMap<String, u64>,
) {
    for session in sessions {
        if let Some(indexed_at) = indexed.get(&session.id).copied() {
            session.search_indexed_at = indexed_at;
            session.search_messages =
                indexer::search_messages_for_path(Path::new(&session.path));
            session.search_messages_full = true;
        } else {
            session.search_indexed_at = 0;
            session.search_messages.clear();
            session.search_messages_full = false;
        }
    }
}

#[tauri::command]
async fn rescan_project_index(
    project: String,
    state: StoreState<'_>,
) -> Result<Vec<indexer::SessionSummary>, String> {
    let (previous, indexed): (Vec<_>, HashMap<_, _>) = {
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        let all = store.list_sessions(None)?;
        let indexed = all
            .iter()
            .filter(|session| session.project == project && session.search_indexed_at > 0)
            .map(|session| (session.id.clone(), session.search_indexed_at))
            .collect::<HashMap<_, _>>();
        (
            all.into_iter()
                .filter(|session| session.project != project)
                .collect::<Vec<_>>(),
            indexed,
        )
    };
    let delta = blocking(move || {
        let mut delta = indexer::scan_sessions_delta(&previous)?;
        // A project rescan deliberately reparses summaries without the cache,
        // which would otherwise drop the lazy-index flag and leave stale FTS
        // rows. Rebuild message rows fully for sessions that were indexed.
        for session in &mut delta.changed {
            if let Some(indexed_at) = indexed.get(&session.id).copied() {
                session.search_indexed_at = indexed_at;
                session.search_messages =
                    indexer::search_messages_for_path(Path::new(&session.path));
                session.search_messages_full = true;
            }
        }
        Ok(delta)
    })
    .await?;
    let mut store = state
        .lock()
        .map_err(|_| "index store lock poisoned".to_string())?;
    store.apply_scan(&delta.changed, &[])?;
    let _ = store.checkpoint();
    store.list_sessions(None)
}

#[tauri::command]
async fn rebuild_index(state: StoreState<'_>) -> Result<Vec<indexer::SessionSummary>, String> {
    let indexed = {
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store
            .list_sessions(None)?
            .into_iter()
            .filter(|session| session.search_indexed_at > 0)
            .map(|session| (session.id, session.search_indexed_at))
            .collect::<HashMap<_, _>>()
    };
    let delta = blocking(move || {
        let mut delta = indexer::scan_sessions_delta(&[])?;
        rebuild_lazy_messages(&mut delta.sessions, &indexed);
        Ok(delta)
    })
    .await?;
    let mut store = state
        .lock()
        .map_err(|_| "index store lock poisoned".to_string())?;
    store.replace_sessions(&delta.sessions)?;
    let _ = store.checkpoint();
    store.list_sessions(None)
}

#[tauri::command]
async fn list_sessions(
    query: Option<String>,
    app: tauri::AppHandle,
) -> Result<Vec<indexer::SessionSummary>, String> {
    blocking(move || {
        let path = app.state::<DbPathState>().0.clone();
        let store = IndexStore::open_readonly(path)?;
        store.list_sessions(query.as_deref())
    })
    .await
}

#[tauri::command]
async fn search_messages(
    query: String,
    limit: Option<usize>,
    app: tauri::AppHandle,
) -> Result<Vec<store::MessageSearchHit>, String> {
    blocking(move || {
        let path = app.state::<DbPathState>().0.clone();
        let store = IndexStore::open_readonly(path)?;
        store.search_messages(&query, limit.unwrap_or(30))
    })
    .await
}

#[tauri::command]
async fn search_index_status(state: StoreState<'_>) -> Result<SearchIndexStatus, String> {
    let store = state
        .lock()
        .map_err(|_| "index store lock poisoned".to_string())?;
    store.search_index_status()
}

#[tauri::command]
async fn ensure_search_index(
    app: tauri::AppHandle,
    state: StoreState<'_>,
    gate: tauri::State<'_, SearchIndexGate>,
    cancel: tauri::State<'_, SearchIndexCancelState>,
) -> Result<SearchIndexStatus, String> {
    let _gate = gate.0.lock().await;
    cancel.0.store(false, Ordering::Relaxed);
    let pending = {
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store
            .list_sessions(None)?
            .into_iter()
            .filter(|session| session.search_indexed_at == 0)
            .collect::<Vec<_>>()
    };
    let total_pending = pending.len();
    for (index, session) in pending.into_iter().enumerate() {
        if cancel.0.load(Ordering::Relaxed) {
            break;
        }
        let path = PathBuf::from(&session.path);
        let messages = blocking(move || Ok(indexer::search_messages_for_path(&path))).await?;
        let mut store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.apply_search_index(&session.id, &messages)?;
        let _ = store.checkpoint();
        let progress = store.search_index_status()?;
        drop(store);
        index_trace(format!(
            "lazy search index {}/{} session={} messages={}",
            index + 1,
            total_pending,
            session.id,
            messages.len()
        ));
        let _ = app.emit("search-index://progress", &progress);
    }

    let mut store = state
        .lock()
        .map_err(|_| "index store lock poisoned".to_string())?;
    if store.evict_search_indexes()? > 0 {
        let _ = store.checkpoint();
    }
    let status = store.search_index_status()?;
    drop(store);
    let _ = app.emit("search-index://progress", &status);
    Ok(status)
}

#[tauri::command]
fn cancel_search_index(cancel: tauri::State<'_, SearchIndexCancelState>) {
    cancel.0.store(true, Ordering::Relaxed);
}

#[tauri::command]
async fn clear_search_index(
    state: StoreState<'_>,
    gate: tauri::State<'_, SearchIndexGate>,
    refresh_gate: tauri::State<'_, IndexRefreshGate>,
    cancel: tauri::State<'_, SearchIndexCancelState>,
) -> Result<SearchIndexStatus, String> {
    cancel.0.store(true, Ordering::Relaxed);
    let _gate = gate.0.lock().await;
    // A scan that started before this clear carries the old lazy flags and
    // would otherwise re-insert tail rows right after the tables are emptied.
    let _refresh_gate = refresh_gate.lock.lock().await;
    let mut store = state
        .lock()
        .map_err(|_| "index store lock poisoned".to_string())?;
    store.clear_search_index()?;
    let _ = store.checkpoint();
    store.search_index_status()
}

#[tauri::command]
async fn get_session_messages(session_id: String) -> Result<Vec<indexer::MessageDto>, String> {
    blocking(move || indexer::read_messages(&session_id)).await
}

#[tauri::command]
async fn get_session_messages_full(
    session_id: String,
) -> Result<Vec<indexer::MessageDto>, String> {
    blocking(move || indexer::read_messages_full(&session_id)).await
}

#[tauri::command]
async fn find_subagent_transcripts(
    session_path: String,
    tool_use_id: String,
) -> Result<Vec<Value>, String> {
    blocking(move || {
        let path = Path::new(&session_path);
        let (Some(parent), Some(stem)) = (path.parent(), path.file_stem()) else {
            return Ok(Vec::new());
        };
        let dir = parent.join(stem).join("subagents");
        if !dir.is_dir() {
            return Ok(Vec::new());
        }
        let mut transcripts = Vec::new();
        for entry in std::fs::read_dir(&dir).map_err(|error| error.to_string())? {
            let Ok(entry) = entry else { continue };
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.ends_with(".meta.json") {
                continue;
            }
            let Ok(raw) = std::fs::read_to_string(entry.path()) else {
                continue;
            };
            let Ok(meta) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if meta.get("toolUseId").and_then(Value::as_str) != Some(tool_use_id.as_str()) {
                continue;
            }
            let agent = name
                .trim_end_matches(".meta.json")
                .trim_start_matches("agent-");
            let transcript = dir.join(format!("agent-{agent}.jsonl"));
            if !transcript.is_file() {
                continue;
            }
            transcripts.push(json!({
                "agentId": agent,
                "agentType": meta.get("agentType").cloned().unwrap_or(Value::Null),
                "description": meta.get("description").cloned().unwrap_or(Value::Null),
                "toolUseId": tool_use_id,
                "path": transcript.to_string_lossy(),
            }));
        }
        Ok(transcripts)
    })
    .await
}

#[tauri::command]
async fn read_subagent_messages(path: String) -> Result<Vec<indexer::MessageDto>, String> {
    blocking(move || indexer::read_subagent_messages(&path)).await
}

#[tauri::command]
async fn get_session_recent_messages(
    session_id: String,
) -> Result<Vec<indexer::MessageDto>, String> {
    blocking(move || indexer::read_recent_messages(&session_id)).await
}

#[tauri::command]
async fn get_session_messages_page(
    session_id: String,
    offset: u64,
    max_bytes: u64,
    limit: usize,
) -> Result<indexer::TranscriptPage, String> {
    blocking(move || indexer::read_messages_page(&session_id, offset, max_bytes, limit)).await
}

#[tauri::command]
async fn get_session_messages_tail(
    session_id: String,
) -> Result<indexer::TranscriptPage, String> {
    blocking(move || indexer::read_messages_tail(&session_id)).await
}

#[tauri::command]
async fn get_session_messages_after(
    session_id: String,
    offset: u64,
) -> Result<indexer::TranscriptDelta, String> {
    blocking(move || indexer::read_messages_after(&session_id, offset)).await
}

#[tauri::command]
async fn get_session_messages_before(
    session_id: String,
    before: u64,
    max_bytes: u64,
) -> Result<indexer::TranscriptPage, String> {
    blocking(move || indexer::read_messages_before(&session_id, before, max_bytes)).await
}

#[tauri::command]
async fn list_tags(app: tauri::AppHandle) -> Result<Vec<TagSummary>, String> {
    blocking(move || {
        let path = app.state::<DbPathState>().0.clone();
        let store = IndexStore::open_readonly(path)?;
        store.tags()
    })
    .await
}

#[tauri::command]
async fn get_session_modes(
    app: tauri::AppHandle,
) -> Result<std::collections::HashMap<String, String>, String> {
    Ok(app.state::<PtyState>().modes_snapshot())
}

#[tauri::command]
async fn set_session_mode(
    app: tauri::AppHandle,
    session_id: String,
    mode: String,
) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<Mutex<IndexStore>>();
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.set_session_mode(&session_id, &mode)?;
        drop(store);
        app.state::<PtyState>().remember_mode(&session_id, &mode);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn list_session_branches(
    app: tauri::AppHandle,
) -> Result<Vec<store::SessionBranchLink>, String> {
    blocking(move || {
        let path = app.state::<DbPathState>().0.clone();
        let store = IndexStore::open_readonly(path)?;
        store.session_branch_links()
    })
    .await
}

#[tauri::command]
async fn record_session_branch(
    app: tauri::AppHandle,
    session_id: String,
    parent_id: String,
    source_message_id: Option<String>,
    kind: Option<String>,
    label: Option<String>,
) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<Mutex<IndexStore>>();
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.record_session_branch(
            &session_id,
            &parent_id,
            source_message_id.as_deref(),
            kind.as_deref().unwrap_or("fork"),
            label.as_deref(),
        )
    })
    .await
}

#[tauri::command]
async fn create_tag(
    app: tauri::AppHandle,
    name: String,
    color: Option<String>,
) -> Result<TagSummary, String> {
    blocking(move || {
        let state = app.state::<Mutex<IndexStore>>();
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.create_tag(&name, color.as_deref())
    })
    .await
}

#[tauri::command]
async fn rename_tag(
    app: tauri::AppHandle,
    id: String,
    name: String,
) -> Result<Vec<TagSummary>, String> {
    blocking(move || {
        let state = app.state::<Mutex<IndexStore>>();
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.rename_tag(&id, &name)?;
        store.tags()
    })
    .await
}

#[tauri::command]
async fn delete_tag(app: tauri::AppHandle, id: String) -> Result<Vec<TagSummary>, String> {
    blocking(move || {
        let state = app.state::<Mutex<IndexStore>>();
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.delete_tag(&id)?;
        store.tags()
    })
    .await
}

#[tauri::command]
async fn set_tag_color(
    app: tauri::AppHandle,
    id: String,
    color: String,
) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<Mutex<IndexStore>>();
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.set_tag_color(&id, &color)
    })
    .await
}

#[tauri::command]
async fn merge_tags(
    app: tauri::AppHandle,
    target_id: String,
    source_id: String,
) -> Result<Vec<TagSummary>, String> {
    blocking(move || {
        let state = app.state::<Mutex<IndexStore>>();
        let mut store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.merge_tags(&target_id, &source_id)?;
        store.tags()
    })
    .await
}

#[tauri::command]
async fn set_session_tag(
    app: tauri::AppHandle,
    session_id: String,
    tag_id: String,
    enabled: bool,
) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<Mutex<IndexStore>>();
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.set_session_tag(&session_id, &tag_id, enabled)
    })
    .await
}

#[tauri::command]
async fn live_sessions() -> Result<Vec<live::LiveSession>, String> {
    blocking(|| Ok(live::list_live_sessions())).await
}

#[tauri::command]
fn is_session_live(session_id: String) -> bool {
    live::session_is_live(&session_id)
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn applescript_string(value: &str) -> String {
    let value = value.replace('\r', " ").replace('\n', " ");
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

#[tauri::command]
fn launch_claude_session(
    cwd: String,
    title: Option<String>,
    model: Option<String>,
) -> Result<String, String> {
    let directory = Path::new(&cwd);
    if !directory.is_dir() {
        return Err(format!("工作目录不存在: {cwd}"));
    }

    let session_id = uuid::Uuid::new_v4().to_string();
    let mut command = format!(
        "cd {} && env -u CLAUDE_CODE_CHILD_SESSION -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT claude --session-id {}",
        shell_quote(&cwd),
        shell_quote(&session_id)
    );
    if let Some(title) = title.filter(|value| !value.trim().is_empty()) {
        command.push_str(&format!(" --name {}", shell_quote(title.trim())));
    }
    if let Some(model) = model.filter(|value| !value.trim().is_empty()) {
        command.push_str(&format!(" --model {}", shell_quote(model.trim())));
    }

    let script = format!(
        "tell application \"Terminal\"\n activate\n do script {}\nend tell",
        applescript_string(&command)
    );
    let output = std::process::Command::new("osascript")
        .args(["-e", &script])
        .output()
        .map_err(|error| format!("无法启动 Terminal: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "无法启动 Terminal 会话".to_string()
        } else {
            stderr
        });
    }
    Ok(session_id)
}

fn app_data_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|error| format!("failed to resolve app data dir: {error}"))
}

#[tauri::command]
fn open_app_log(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app_data_dir(&app)?;
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("failed to create app data dir: {error}"))?;
    let log_path = dir.join("app.log");
    if !log_path.exists() {
        std::fs::write(&log_path, "")
            .map_err(|error| format!("failed to create app.log: {error}"))?;
    }
    let status = std::process::Command::new("open")
        .arg(&log_path)
        .status()
        .map_err(|error| format!("failed to open app.log: {error}"))?;
    if status.success() { Ok(()) } else { Err("failed to open app.log".to_string()) }
}

#[tauri::command]
fn open_app_data_dir(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app_data_dir(&app)?;
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("failed to create app data dir: {error}"))?;
    let status = std::process::Command::new("open")
        .arg(&dir)
        .status()
        .map_err(|error| format!("failed to open app data dir: {error}"))?;
    if status.success() { Ok(()) } else { Err("failed to open app data dir".to_string()) }
}

#[tauri::command]
async fn backup_index(target: String, app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<Mutex<IndexStore>>();
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.backup(Path::new(&target))
    })
    .await
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    if !Path::new(&path).exists() {
        return Err(format!("路径不存在: {path}"));
    }
    let status = std::process::Command::new("open")
        .args(["-R", &path])
        .status()
        .map_err(|error| format!("无法在 Finder 中显示: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("无法在 Finder 中显示路径".to_string())
    }
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    if !Path::new(&path).exists() {
        return Err(format!("路径不存在: {path}"));
    }
    let status = std::process::Command::new("open")
        .arg(&path)
        .status()
        .map_err(|error| format!("无法打开路径: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("无法打开路径".to_string())
    }
}

#[tauri::command]
fn resume_claude_session(session_id: String, cwd: String) -> Result<(), String> {
    let directory = Path::new(&cwd);
    if !directory.is_dir() {
        return Err(format!("工作目录不存在: {cwd}"));
    }
    let command = format!(
        "cd {} && env -u CLAUDE_CODE_CHILD_SESSION -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT claude -r {}",
        shell_quote(&cwd),
        shell_quote(&session_id)
    );
    let script = format!(
        "tell application \"Terminal\"\n activate\n do script {}\nend tell",
        applescript_string(&command)
    );
    let output = std::process::Command::new("osascript")
        .args(["-e", &script])
        .output()
        .map_err(|error| format!("无法启动 Terminal: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            "无法在 Terminal 中恢复会话".to_string()
        } else {
            stderr
        })
    }
}

#[tauri::command]
async fn persistent_pty_info() -> Result<pty::PersistentPtyInfo, String> {
    blocking(|| Ok::<_, String>(pty::persistent_info())).await
}

#[tauri::command]
async fn start_pty(
    app: tauri::AppHandle,
    id: String,
    cwd: String,
    resume_session_id: Option<String>,
    new_session_id: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
    restart: Option<bool>,
) -> Result<pty::PtyAttach, String> {
    let emit_app = app.clone();
    blocking(move || {
        if let Some(session_id) = id.strip_prefix("native-") {
            if app.state::<PtyState>().is_structured(session_id) {
                return Err(
                    "session interaction mode is structured".to_string()
                );
            }
        }
        let state = app.state::<PtyState>();
        state.start(
            emit_app,
            id,
            cwd,
            resume_session_id,
            new_session_id,
            cols.unwrap_or(100),
            rows.unwrap_or(28),
            restart.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
fn write_pty(state: tauri::State<'_, PtyState>, id: String, data: String) -> Result<(), String> {
    state.write(&id, &data)
}

#[tauri::command]
fn pty_running(state: tauri::State<'_, PtyState>, id: String) -> Result<bool, String> {
    state.is_running(&id)
}

#[tauri::command]
fn resize_pty(
    state: tauri::State<'_, PtyState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.resize(&id, cols, rows)
}

#[tauri::command]
async fn stop_pty(app: tauri::AppHandle, id: String) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<PtyState>();
        state.stop(&id)
    })
    .await
}

#[tauri::command]
fn set_close_behavior(state: tauri::State<'_, CloseBehaviorState>, hide_window: bool) {
    state.0.store(hide_window, Ordering::Relaxed);
}

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn toggle_fullscreen_window(app: &tauri::AppHandle) -> Result<bool, String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    let target = !window.is_fullscreen().unwrap_or(false);
    window
        .set_fullscreen(target)
        .map_err(|error| error.to_string())?;
    Ok(target)
}

#[tauri::command]
fn toggle_fullscreen(app: tauri::AppHandle) -> Result<bool, String> {
    toggle_fullscreen_window(&app)
}

#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AppMenuLabels {
    file: Option<String>,
    edit: Option<String>,
    undo: Option<String>,
    redo: Option<String>,
    cut: Option<String>,
    copy: Option<String>,
    paste: Option<String>,
    select_all: Option<String>,
    view: Option<String>,
    session: Option<String>,
    window: Option<String>,
    help: Option<String>,
    settings: Option<String>,
    new_session: Option<String>,
    close_tab: Option<String>,
    export: Option<String>,
    export_json: Option<String>,
    export_markdown: Option<String>,
    export_html: Option<String>,
    sessions: Option<String>,
    insights: Option<String>,
    tags: Option<String>,
    toggle_inspector: Option<String>,
    toggle_theme: Option<String>,
    zen: Option<String>,
    system_terminal: Option<String>,
    fork: Option<String>,
    branch_tree: Option<String>,
    session_details: Option<String>,
    open_log: Option<String>,
    open_data: Option<String>,
    about: Option<String>,
    services: Option<String>,
    hide: Option<String>,
    hide_others: Option<String>,
    show_all: Option<String>,
    quit: Option<String>,
    minimize: Option<String>,
    zoom: Option<String>,
    fullscreen: Option<String>,
    bring_all_to_front: Option<String>,
}

fn menu_text(value: &Option<String>, fallback: &str) -> String {
    value
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(fallback)
        .to_string()
}

fn build_app_menu(
    app: &tauri::AppHandle,
    labels: &AppMenuLabels,
) -> Result<Menu<tauri::Wry>, String> {
    let app_name = app.package_info().name.clone();
    let edit_label = menu_text(&labels.edit, "Edit");
    let undo_label = menu_text(&labels.undo, "Undo");
    let redo_label = menu_text(&labels.redo, "Redo");
    let cut_label = menu_text(&labels.cut, "Cut");
    let copy_label = menu_text(&labels.copy, "Copy");
    let paste_label = menu_text(&labels.paste, "Paste");
    let select_all_label = menu_text(&labels.select_all, "Select All");
    let about_label = menu_text(&labels.about, "About Folio");
    let services_label = menu_text(&labels.services, "Services");
    let hide_label = menu_text(&labels.hide, "Hide Folio");
    let hide_others_label = menu_text(&labels.hide_others, "Hide Others");
    let show_all_label = menu_text(&labels.show_all, "Show All");
    let quit_label = menu_text(&labels.quit, "Quit Folio");
    let minimize_label = menu_text(&labels.minimize, "Minimize");
    let zoom_label = menu_text(&labels.zoom, "Zoom");
    let fullscreen_label = menu_text(&labels.fullscreen, "Enter Full Screen");
    let bring_all_label = menu_text(&labels.bring_all_to_front, "Bring All to Front");
    let about = PredefinedMenuItem::about(
        app,
        Some(about_label.as_str()),
        Some(AboutMetadata {
            name: Some(app_name.clone()),
            version: Some(app.package_info().version.to_string()),
            ..Default::default()
        }),
    )
    .map_err(|error| error.to_string())?;
    let settings = MenuItem::with_id(
        app,
        "app-menu:settings",
        menu_text(&labels.settings, "Settings…"),
        true,
        Some("CmdOrCtrl+,"),
    )
    .map_err(|error| error.to_string())?;
    let app_menu = Submenu::with_items(
        app,
        app_name.clone(),
        true,
        &[
            &about,
            &PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?,
            &settings,
            &PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?,
            &PredefinedMenuItem::services(app, Some(services_label.as_str()))
                .map_err(|error| error.to_string())?,
            &PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?,
            &PredefinedMenuItem::hide(app, Some(hide_label.as_str()))
                .map_err(|error| error.to_string())?,
            &PredefinedMenuItem::hide_others(app, Some(hide_others_label.as_str()))
                .map_err(|error| error.to_string())?,
            &PredefinedMenuItem::show_all(app, Some(show_all_label.as_str()))
                .map_err(|error| error.to_string())?,
            &PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?,
            &PredefinedMenuItem::quit(app, Some(quit_label.as_str()))
                .map_err(|error| error.to_string())?,
        ],
    )
    .map_err(|error| error.to_string())?;

    let new_session = MenuItem::with_id(
        app,
        "app-menu:new-session",
        menu_text(&labels.new_session, "New Session…"),
        true,
        Some("CmdOrCtrl+N"),
    )
    .map_err(|error| error.to_string())?;
    let close_tab = MenuItem::with_id(
        app,
        "app-menu:close-tab",
        menu_text(&labels.close_tab, "Close Tab"),
        true,
        Some("CmdOrCtrl+W"),
    )
    .map_err(|error| error.to_string())?;
    let export_json = MenuItem::with_id(
        app,
        "app-menu:export-json",
        menu_text(&labels.export_json, "Export JSON…"),
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let export_markdown = MenuItem::with_id(
        app,
        "app-menu:export-markdown",
        menu_text(&labels.export_markdown, "Export Markdown…"),
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let export_html = MenuItem::with_id(
        app,
        "app-menu:export-html",
        menu_text(&labels.export_html, "Export HTML…"),
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let export_menu = Submenu::with_items(
        app,
        menu_text(&labels.export, "Export"),
        true,
        &[&export_json, &export_markdown, &export_html],
    )
    .map_err(|error| error.to_string())?;
    let file_menu = Submenu::with_items(
        app,
        menu_text(&labels.file, "File"),
        true,
        &[
            &new_session,
            &close_tab,
            &PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?,
            &export_menu,
        ],
    )
    .map_err(|error| error.to_string())?;

    // The standard Edit menu is what routes ⌘C/⌘V/⌘X/⌘A through the macOS
    // responder chain into WKWebView. Without it, text inputs in the web UI
    // (and the terminal's paste path) do not receive those commands.
    let undo = PredefinedMenuItem::undo(app, Some(undo_label.as_str()))
        .map_err(|error| error.to_string())?;
    let redo = PredefinedMenuItem::redo(app, Some(redo_label.as_str()))
        .map_err(|error| error.to_string())?;
    let cut = PredefinedMenuItem::cut(app, Some(cut_label.as_str()))
        .map_err(|error| error.to_string())?;
    let copy = PredefinedMenuItem::copy(app, Some(copy_label.as_str()))
        .map_err(|error| error.to_string())?;
    let paste = PredefinedMenuItem::paste(app, Some(paste_label.as_str()))
        .map_err(|error| error.to_string())?;
    let select_all = PredefinedMenuItem::select_all(app, Some(select_all_label.as_str()))
        .map_err(|error| error.to_string())?;
    let edit_menu = Submenu::with_items(
        app,
        edit_label.as_str(),
        true,
        &[
            &undo,
            &redo,
            &PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?,
            &cut,
            &copy,
            &paste,
            &PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?,
            &select_all,
        ],
    )
    .map_err(|error| error.to_string())?;

    let sessions = MenuItem::with_id(
        app,
        "app-menu:view-sessions",
        menu_text(&labels.sessions, "Sessions"),
        true,
        Some("CmdOrCtrl+1"),
    )
    .map_err(|error| error.to_string())?;
    let insights = MenuItem::with_id(
        app,
        "app-menu:view-insights",
        menu_text(&labels.insights, "Insights"),
        true,
        Some("CmdOrCtrl+2"),
    )
    .map_err(|error| error.to_string())?;
    let tags = MenuItem::with_id(
        app,
        "app-menu:view-tags",
        menu_text(&labels.tags, "Tags"),
        true,
        Some("CmdOrCtrl+3"),
    )
    .map_err(|error| error.to_string())?;
    let toggle_inspector = MenuItem::with_id(
        app,
        "app-menu:toggle-inspector",
        menu_text(&labels.toggle_inspector, "Toggle Inspector"),
        true,
        Some("CmdOrCtrl+Shift+I"),
    )
    .map_err(|error| error.to_string())?;
    let toggle_theme = MenuItem::with_id(
        app,
        "app-menu:toggle-theme",
        menu_text(&labels.toggle_theme, "Toggle Theme"),
        true,
        Some("CmdOrCtrl+Shift+L"),
    )
    .map_err(|error| error.to_string())?;
    let zen = MenuItem::with_id(
        app,
        "app-menu:zen",
        menu_text(&labels.zen, "Zen Mode"),
        true,
        Some("CmdOrCtrl+Shift+J"),
    )
    .map_err(|error| error.to_string())?;
    let view_menu = Submenu::with_items(
        app,
        menu_text(&labels.view, "View"),
        true,
        &[
            &sessions,
            &insights,
            &tags,
            &PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?,
            &toggle_inspector,
            &toggle_theme,
            &zen,
        ],
    )
    .map_err(|error| error.to_string())?;

    let system_terminal = MenuItem::with_id(
        app,
        "app-menu:system-terminal",
        menu_text(&labels.system_terminal, "Open in System Terminal"),
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let fork = MenuItem::with_id(
        app,
        "app-menu:fork",
        menu_text(&labels.fork, "Fork Session"),
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let branch_tree = MenuItem::with_id(
        app,
        "app-menu:branch-tree",
        menu_text(&labels.branch_tree, "Branch Tree"),
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let session_details = MenuItem::with_id(
        app,
        "app-menu:session-details",
        menu_text(&labels.session_details, "Session Details"),
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let session_menu = Submenu::with_items(
        app,
        menu_text(&labels.session, "Session"),
        true,
        &[
            &system_terminal,
            &PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?,
            &fork,
            &branch_tree,
            &session_details,
        ],
    )
    .map_err(|error| error.to_string())?;

    let fullscreen = MenuItem::with_id(
        app,
        "app-menu:fullscreen",
        fullscreen_label,
        true,
        Some("Ctrl+Cmd+F"),
    )
    .map_err(|error| error.to_string())?;
    let window_menu = Submenu::with_items(
        app,
        menu_text(&labels.window, "Window"),
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some(minimize_label.as_str()))
                .map_err(|error| error.to_string())?,
            &PredefinedMenuItem::maximize(app, Some(zoom_label.as_str()))
                .map_err(|error| error.to_string())?,
            &fullscreen,
            &PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?,
            &PredefinedMenuItem::bring_all_to_front(app, Some(bring_all_label.as_str()))
                .map_err(|error| error.to_string())?,
        ],
    )
    .map_err(|error| error.to_string())?;

    let open_log = MenuItem::with_id(
        app,
        "app-menu:open-log",
        menu_text(&labels.open_log, "Open Log"),
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let open_data = MenuItem::with_id(
        app,
        "app-menu:open-data",
        menu_text(&labels.open_data, "Open Data Folder"),
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let help_menu = Submenu::with_items(
        app,
        menu_text(&labels.help, "Help"),
        true,
        &[&open_log, &open_data],
    )
    .map_err(|error| error.to_string())?;

    Menu::with_items(
        app,
        &[
            &app_menu,
            &file_menu,
            &edit_menu,
            &view_menu,
            &session_menu,
            &window_menu,
            &help_menu,
        ],
    )
    .map_err(|error| error.to_string())
}

#[tauri::command]
fn set_app_menu(app: tauri::AppHandle, labels: AppMenuLabels) -> Result<(), String> {
    let menu = build_app_menu(&app, &labels)?;
    app.set_menu(menu)
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
fn notify(title: String, body: String) -> Result<(), String> {
    let escape = |value: &str| value.replace('\\', "\\\\").replace('"', "\\\"");
    let script = format!(
        "display notification \"{}\" with title \"{}\"",
        escape(&body),
        escape(&title)
    );
    let status = std::process::Command::new("osascript")
        .args(["-e", &script])
        .status()
        .map_err(|error| format!("failed to show notification: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("failed to show notification".to_string())
    }
}

#[tauri::command]
fn log_frontend_error(
    app: tauri::AppHandle,
    message: String,
    stack: Option<String>,
) -> Result<(), String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("failed to resolve app data dir: {error}"))?;
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("failed to create log directory: {error}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or(0);
    let mut entry = format!("[{stamp}] frontend error: {message}\n");
    if let Some(stack) = stack {
        entry.push_str(&stack);
        entry.push('\n');
    }
    let log_path = dir.join("app.log");
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|error| format!("failed to open log file: {error}"))?;
    file.write_all(entry.as_bytes())
        .map_err(|error| format!("failed to write log file: {error}"))?;
    Ok(())
}

#[tauri::command]
async fn read_clipboard_text() -> Result<String, String> {
    blocking(|| {
        let output = std::process::Command::new("/usr/bin/pbpaste")
            .output()
            .map_err(|error| format!("failed to read clipboard: {error}"))?;
        if !output.status.success() {
            return Err("pbpaste failed".to_string());
        }
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    })
    .await
}

#[tauri::command]
async fn save_pasted_image(
    app: tauri::AppHandle,
    data: String,
    media_type: String,
    _name: Option<String>,
) -> Result<String, String> {
    blocking(move || {
        let extension = match media_type.as_str() {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            "image/webp" => "webp",
            _ => return Err(format!("unsupported pasted image type: {media_type}")),
        };
        let bytes = BASE64
            .decode(data.as_bytes())
            .map_err(|error| format!("invalid pasted image data: {error}"))?;
        if bytes.len() > 20 * 1024 * 1024 {
            return Err("pasted image is too large (max 20 MB)".to_string());
        }
        let dir = app
            .path()
            .app_cache_dir()
            .map(|dir| dir.join("pasted-images"))
            .unwrap_or_else(|_| std::env::temp_dir().join("claude-sessions-pasted"));
        std::fs::create_dir_all(&dir)
            .map_err(|error| format!("failed to create pasted image dir: {error}"))?;
        let path = dir.join(format!(
            "pasted-{}.{extension}",
            uuid::Uuid::new_v4()
        ));
        std::fs::write(&path, bytes)
            .map_err(|error| format!("failed to save pasted image: {error}"))?;
        Ok(path.to_string_lossy().to_string())
    })
    .await
}

#[tauri::command]
async fn write_export_file(path: String, contents: String) -> Result<String, String> {
    blocking(move || {
        if path.trim().is_empty() {
            return Err("导出路径不能为空".to_string());
        }
        let target = Path::new(&path);
        std::fs::write(target, contents)
            .map_err(|error| format!("写入导出文件失败 {}: {error}", target.display()))?;
        Ok(target.to_string_lossy().to_string())
    })
    .await
}

#[tauri::command]
async fn delete_session(session_id: String, app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || {
        if live::list_live_sessions()
            .iter()
            .any(|session| session.session_id == session_id)
        {
            return Err("该会话正在运行，不能删除。请先结束会话。".to_string());
        }
        indexer::delete_session(&session_id)?;
        let state = app.state::<Mutex<IndexStore>>();
        let store = state
            .lock()
            .map_err(|_| "index store lock poisoned".to_string())?;
        store.delete_session_branch(&session_id)?;
        store.delete_session_mode(&session_id)?;
        drop(store);
        app.state::<PtyState>().forget_mode(&session_id);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn sdk_fork_session(
    app: tauri::AppHandle,
    session_id: String,
    up_to_message_id: Option<String>,
    title: Option<String>,
    dir: Option<String>,
) -> Result<Value, String> {
    blocking(move || {
        app.state::<SidecarState>().request(
            "sdk.fork_session",
            json!({
                "sessionId": session_id,
                "upToMessageId": up_to_message_id,
                "title": title,
                "dir": dir,
            }),
        )
    })
    .await
}

#[tauri::command]
async fn sdk_rename_session(
    app: tauri::AppHandle,
    session_id: String,
    title: String,
    dir: Option<String>,
) -> Result<Value, String> {
    blocking(move || {
        app.state::<SidecarState>().request(
            "sdk.rename_session",
            json!({
                "sessionId": session_id,
                "title": title,
                "dir": dir,
            }),
        )
    })
    .await
}

#[tauri::command]
async fn sdk_list_commands(
    app: tauri::AppHandle,
    cwd: Option<String>,
) -> Result<Value, String> {
    blocking(move || {
        app.state::<SidecarState>()
            .request("sdk.list_commands", json!({ "cwd": cwd }))
    })
    .await
}

#[tauri::command]
async fn sdk_close_session(
    app: tauri::AppHandle,
    session_id: String,
) -> Result<Value, String> {
    blocking(move || {
        app.state::<SidecarState>().request(
            "sdk.close_session",
            json!({ "sessionId": session_id }),
        )
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn start_sdk_query(
    app: tauri::AppHandle,
    run_id: String,
    session_id: String,
    cwd: String,
    prompt: String,
    model: Option<String>,
    permission_mode: Option<String>,
    permission_rules: Option<Value>,
    attachments: Option<Value>,
    effort: Option<String>,
    thinking_tokens: Option<u32>,
    new_session: Option<bool>,
) -> Result<Value, String> {
    blocking(move || {
        if app.state::<PtyState>().mode(&session_id).as_deref() == Some("native") {
            return Err("session interaction mode is native".to_string());
        }
        app.state::<SidecarState>().request(
            "sdk.start_query",
            json!({
                "runId": run_id,
                "sessionId": session_id,
                "newSession": new_session.unwrap_or(false),
                "cwd": cwd,
                "prompt": prompt,
                "model": model,
                "permissionMode": permission_mode,
                "autoAllowRules": permission_rules,
                "attachments": attachments,
                "effort": effort,
                "thinkingTokens": thinking_tokens,
            }),
        )
    })
    .await
}

#[tauri::command]
async fn respond_sdk_permission(
    app: tauri::AppHandle,
    request_id: String,
    behavior: String,
    remember: Option<bool>,
    message: Option<String>,
    updated_input: Option<Value>,
    permission_rules: Option<Value>,
) -> Result<Value, String> {
    blocking(move || {
        app.state::<SidecarState>().request(
            "sdk.permission_response",
            json!({
                "requestId": request_id,
                "behavior": behavior,
                "remember": remember.unwrap_or(false),
                "message": message,
                "updatedInput": updated_input,
                "permissionRules": permission_rules,
            }),
        )
    })
    .await
}

#[tauri::command]
async fn cancel_sdk_pending_permissions(
    app: tauri::AppHandle,
    run_id: Option<String>,
) -> Result<Value, String> {
    blocking(move || {
        app.state::<SidecarState>().request(
            "sdk.cancel_pending_permissions",
            json!({ "runId": run_id }),
        )
    })
    .await
}

#[tauri::command]
async fn sync_sdk_permission_rules(
    app: tauri::AppHandle,
    rules: Value,
) -> Result<Value, String> {
    blocking(move || {
        app.state::<SidecarState>().request(
            "sdk.sync_permission_rules",
            json!({ "rules": rules }),
        )
    })
    .await
}

#[tauri::command]
async fn stop_sdk_query(
    app: tauri::AppHandle,
    run_id: String,
) -> Result<Value, String> {
    blocking(move || {
        app.state::<SidecarState>()
            .request("sdk.stop_query", json!({ "runId": run_id }))
    })
    .await
}

async fn sidecar_call(
    app: tauri::AppHandle,
    method: &'static str,
    params: Value,
) -> Result<Value, String> {
    blocking(move || app.state::<SidecarState>().request(method, params)).await
}

#[tauri::command]
async fn sdk_mcp_status(
    app: tauri::AppHandle,
    session_id: Option<String>,
    run_id: Option<String>,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.mcp_status",
        json!({ "sessionId": session_id, "runId": run_id }),
    )
    .await
}

#[tauri::command]
async fn sdk_mcp_reconnect(
    app: tauri::AppHandle,
    session_id: Option<String>,
    run_id: Option<String>,
    server_name: String,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.mcp_reconnect",
        json!({
            "sessionId": session_id,
            "runId": run_id,
            "serverName": server_name
        }),
    )
    .await
}

#[tauri::command]
async fn sdk_mcp_toggle(
    app: tauri::AppHandle,
    session_id: Option<String>,
    run_id: Option<String>,
    server_name: String,
    enabled: bool,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.mcp_toggle",
        json!({
            "sessionId": session_id,
            "runId": run_id,
            "serverName": server_name,
            "enabled": enabled
        }),
    )
    .await
}

#[tauri::command]
async fn mcp_config_list(
    cwd: Option<String>,
) -> Result<Vec<mcp_config::McpConfigServer>, String> {
    blocking(move || mcp_config::list(cwd.as_deref())).await
}

#[tauri::command]
async fn mcp_config_save(
    cwd: Option<String>,
    scope: String,
    name: String,
    config: Value,
    previous_name: Option<String>,
    previous_scope: Option<String>,
) -> Result<mcp_config::McpConfigSaveResult, String> {
    blocking(move || {
        mcp_config::save(
            cwd.as_deref(),
            &scope,
            &name,
            config,
            previous_name.as_deref(),
            previous_scope.as_deref(),
        )
    })
    .await
}

#[tauri::command]
async fn mcp_config_delete(
    cwd: Option<String>,
    scope: String,
    name: String,
) -> Result<mcp_config::McpConfigDeleteResult, String> {
    blocking(move || mcp_config::delete(cwd.as_deref(), &scope, &name)).await
}

#[tauri::command]
async fn sdk_agents(
    app: tauri::AppHandle,
    session_id: Option<String>,
    run_id: Option<String>,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.agents",
        json!({ "sessionId": session_id, "runId": run_id }),
    )
    .await
}

#[tauri::command]
async fn sdk_skills(
    app: tauri::AppHandle,
    session_id: Option<String>,
    run_id: Option<String>,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.skills",
        json!({ "sessionId": session_id, "runId": run_id }),
    )
    .await
}

#[tauri::command]
async fn sdk_context_usage(
    app: tauri::AppHandle,
    session_id: Option<String>,
    run_id: Option<String>,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.context_usage",
        json!({ "sessionId": session_id, "runId": run_id }),
    )
    .await
}

#[tauri::command]
async fn sdk_supported_models(
    app: tauri::AppHandle,
    session_id: Option<String>,
    run_id: Option<String>,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.supported_models",
        json!({ "sessionId": session_id, "runId": run_id }),
    )
    .await
}

#[tauri::command]
async fn set_sdk_model(
    app: tauri::AppHandle,
    session_id: Option<String>,
    run_id: Option<String>,
    model: Option<String>,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.set_model",
        json!({ "sessionId": session_id, "runId": run_id, "model": model }),
    )
    .await
}

#[tauri::command]
async fn set_sdk_effort(
    app: tauri::AppHandle,
    session_id: Option<String>,
    run_id: Option<String>,
    effort: Option<String>,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.set_effort",
        json!({ "sessionId": session_id, "runId": run_id, "effort": effort }),
    )
    .await
}

#[tauri::command]
async fn set_sdk_thinking_tokens(
    app: tauri::AppHandle,
    session_id: Option<String>,
    run_id: Option<String>,
    tokens: Option<i64>,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.set_thinking_tokens",
        json!({ "sessionId": session_id, "runId": run_id, "tokens": tokens }),
    )
    .await
}

#[tauri::command]
async fn stop_sdk_task(
    app: tauri::AppHandle,
    run_id: String,
    task_id: String,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.stop_task",
        json!({ "runId": run_id, "taskId": task_id }),
    )
    .await
}

#[tauri::command]
async fn background_sdk_task(
    app: tauri::AppHandle,
    run_id: String,
    tool_use_id: Option<String>,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.background_task",
        json!({ "runId": run_id, "toolUseId": tool_use_id }),
    )
    .await
}

#[tauri::command]
async fn rewind_sdk_files(
    app: tauri::AppHandle,
    session_id: String,
    cwd: Option<String>,
    user_message_id: String,
    dry_run: Option<bool>,
) -> Result<Value, String> {
    sidecar_call(
        app,
        "sdk.rewind_files",
        json!({
            "sessionId": session_id,
            "cwd": cwd,
            "userMessageId": user_message_id,
            "dryRun": dry_run.unwrap_or(false),
        }),
    )
    .await
}

#[tauri::command]
async fn set_sdk_permission_mode(
    app: tauri::AppHandle,
    run_id: String,
    mode: String,
) -> Result<Value, String> {
    blocking(move || {
        app.state::<SidecarState>().request(
            "sdk.set_permission_mode",
            json!({ "runId": run_id, "mode": mode }),
        )
    })
    .await
}

#[tauri::command]
async fn sidecar_hello(app: tauri::AppHandle) -> Result<Value, String> {
    blocking(move || app.state::<SidecarState>().request("hello", json!({}))).await
}

#[tauri::command]
async fn sdk_list_sessions(
    app: tauri::AppHandle,
    limit: Option<u32>,
) -> Result<Value, String> {
    blocking(move || {
        app.state::<SidecarState>()
            .request("sdk.list_sessions", json!({ "limit": limit.unwrap_or(20) }))
    })
    .await
}

#[tauri::command]
async fn sdk_get_messages(
    app: tauri::AppHandle,
    session_id: String,
) -> Result<Value, String> {
    blocking(move || {
        app.state::<SidecarState>()
            .request("sdk.get_messages", json!({ "sessionId": session_id }))
    })
    .await
}

#[tauri::command]
fn ui_ready(session_count: usize, source: String) -> Result<(), String> {
    eprintln!("UI ready: {session_count} sessions from {source}");
    index_trace(format!("ui ready: {session_count} sessions from {source}"));
    Ok(())
}

struct MentionFileCache {
    built_at: Instant,
    files: Vec<String>,
}

static MENTION_FILE_CACHE: OnceLock<Mutex<HashMap<String, MentionFileCache>>> =
    OnceLock::new();

fn collect_mention_files(root: &Path) -> Vec<String> {
    use walkdir::WalkDir;

    let mut files = Vec::new();
    let mut visited = 0usize;
    for entry in WalkDir::new(root)
        .max_depth(10)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 || !entry.file_type().is_dir() {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            !(name.starts_with('.')
                || matches!(
                    name.as_ref(),
                    "node_modules" | "target" | "dist" | "build" | "vendor" | "Pods"
                ))
        })
        .filter_map(Result::ok)
    {
        if !entry.file_type().is_file() {
            continue;
        }
        visited += 1;
        if visited > 40_000 {
            break;
        }
        let relative = entry
            .path()
            .strip_prefix(root)
            .unwrap_or(entry.path())
            .to_string_lossy()
            .replace('\\', "/");
        if !relative.is_empty() && relative.len() <= 240 {
            files.push(relative);
        }
    }
    files
}

fn search_mention_files_sync(
    cwd: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<String>, String> {
    let root = PathBuf::from(&cwd);
    if !root.is_dir() {
        return Err("working directory is unavailable".into());
    }
    let needle = query.trim().to_lowercase();
    let max = limit.unwrap_or(20).clamp(1, 100);
    let cache = MENTION_FILE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = cache
        .lock()
        .map_err(|_| "mention file cache lock poisoned".to_string())?;
    if guard.len() > 32 {
        guard.clear();
    }
    let entry = guard
        .entry(cwd)
        .or_insert_with(|| MentionFileCache {
            built_at: Instant::now(),
            files: collect_mention_files(&root),
        });
    if entry.built_at.elapsed() > Duration::from_secs(20) {
        entry.built_at = Instant::now();
        entry.files = collect_mention_files(&root);
    }

    let mut preferred = Vec::new();
    let mut contains = Vec::new();
    for relative in &entry.files {
        if needle.is_empty() {
            contains.push(relative.clone());
            continue;
        }
        let lower = relative.to_lowercase();
        let base = relative
            .rsplit('/')
            .next()
            .unwrap_or(relative)
            .to_lowercase();
        if base.starts_with(&needle) || lower.starts_with(&needle) {
            preferred.push(relative.clone());
        } else if lower.contains(&needle) {
            contains.push(relative.clone());
        }
    }
    let rank = |path: &String| (path.matches('/').count(), path.len());
    preferred.sort_by_key(rank);
    contains.sort_by_key(rank);
    preferred.extend(contains);
    preferred.truncate(max);
    Ok(preferred)
}

/// `WalkDir` over a large repository is expensive. Tauri runs synchronous
/// commands on the WebView thread, so the command stays async + blocking; the
/// cache also avoids walking again for every `@` keystroke.
#[tauri::command]
async fn search_mention_files(
    cwd: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<String>, String> {
    blocking(move || search_mention_files_sync(cwd, query, limit)).await
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimePaths {
    claude_path: Option<String>,
    node_path: Option<String>,
}

fn runtime_paths_file() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|home| {
        PathBuf::from(home)
            .join(".claude-sessions-desktop")
            .join("runtime-paths.json")
    })
}

fn read_runtime_paths() -> RuntimePaths {
    let Some(path) = runtime_paths_file() else {
        return RuntimePaths::default();
    };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub(crate) fn configured_claude_path() -> Option<PathBuf> {
    read_runtime_paths()
        .claude_path
        .map(PathBuf::from)
        .filter(|path| path.is_file())
}

pub(crate) fn configured_node_path() -> Option<PathBuf> {
    read_runtime_paths()
        .node_path
        .map(PathBuf::from)
        .filter(|path| path.is_file())
}

fn validate_runtime_executable(value: Option<String>) -> Result<Option<String>, String> {
    let Some(raw) = value.filter(|value| !value.trim().is_empty()) else {
        return Ok(None);
    };
    let path = PathBuf::from(raw.trim());
    if !path.is_file() {
        return Err(format!("not a file: {}", path.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if path
            .metadata()
            .map(|metadata| metadata.permissions().mode() & 0o111 == 0)
            .unwrap_or(true)
        {
            return Err(format!("not executable: {}", path.display()));
        }
    }
    Ok(Some(
        path.canonicalize()
            .unwrap_or(path)
            .to_string_lossy()
            .to_string(),
    ))
}

#[tauri::command]
async fn set_runtime_paths(
    claude_path: Option<String>,
    node_path: Option<String>,
) -> Result<Value, String> {
    blocking(move || {
        let claude = validate_runtime_executable(claude_path)?;
        let node = validate_runtime_executable(node_path)?;
        let paths = RuntimePaths {
            claude_path: claude.clone(),
            node_path: node.clone(),
        };
        let file = runtime_paths_file()
            .ok_or_else(|| "HOME is not set".to_string())?;
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("failed to create config dir: {error}"))?;
        }
        let serialized = serde_json::to_string_pretty(&paths)
            .map_err(|error| format!("failed to serialize runtime paths: {error}"))?;
        std::fs::write(&file, serialized)
            .map_err(|error| format!("failed to save runtime paths: {error}"))?;
        Ok(json!({
            "claudePath": claude,
            "nodePath": node,
            "configPath": file.to_string_lossy(),
        }))
    })
    .await
}

#[tauri::command]
async fn validate_tool_path(path: String) -> Result<Value, String> {
    blocking(move || {
        let candidate = validate_runtime_executable(Some(path))?;
        let Some(resolved) = candidate else {
            return Err("path is empty".to_string());
        };
        let executable = PathBuf::from(&resolved);
        let version = executable_version(&executable);
        if version == "not found" {
            return Err(format!("could not execute {}", executable.display()));
        }
        Ok(json!({ "path": resolved, "version": version }))
    })
    .await
}

#[tauri::command]
async fn restart_runtimes(
    sidecar: tauri::State<'_, SidecarState>,
    pty: tauri::State<'_, PtyState>,
) -> Result<(), String> {
    sidecar.shutdown();
    pty.stop_all();
    Ok(())
}

fn executable_version(path: &Path) -> String {
    std::process::Command::new(path)
        .arg("--version")
        .output()
        .ok()
        .map(|output| {
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if stdout.is_empty() {
                String::from_utf8_lossy(&output.stderr).trim().to_string()
            } else {
                stdout
            }
        })
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "not found".to_string())
}

#[tauri::command]
fn dependency_status() -> Value {
    let projects_dir_exists = std::env::var_os("HOME")
        .map(|home| {
            PathBuf::from(home)
                .join(".claude")
                .join("projects")
                .exists()
        })
        .unwrap_or(false);
    json!({
        "claudeFound": pty::find_claude().is_file(),
        "nodeFound": sidecar::find_node().is_file(),
        "screenFound": Path::new("/usr/bin/screen").is_file(),
        "projectsDirExists": projects_dir_exists,
    })
}

#[tauri::command]
async fn diagnostics_info(app: tauri::AppHandle) -> Result<Value, String> {
    blocking(move || {
        let data_dir = app_data_dir(&app)?;
        let node = sidecar::find_node();
        let claude = pty::find_claude();
        Ok(json!({
            "appVersion": env!("CARGO_PKG_VERSION"),
            "nodePath": node.to_string_lossy(),
            "nodeVersion": executable_version(&node),
            "claudePath": claude.to_string_lossy(),
            "claudeVersion": executable_version(&claude),
            "sidecarAlive": app.state::<SidecarState>().is_alive(),
            "dataDir": data_dir.to_string_lossy(),
            "logPath": data_dir.join("app.log").to_string_lossy(),
        }))
    })
    .await
}

#[tauri::command]
fn read_app_log(app: tauri::AppHandle, max_bytes: Option<usize>) -> Result<String, String> {
    let path = app_data_dir(&app)?.join("app.log");
    let Ok(bytes) = std::fs::read(&path) else {
        return Ok(String::new());
    };
    let limit = max_bytes.unwrap_or(16_000).clamp(1_000, 200_000);
    let start = bytes.len().saturating_sub(limit);
    Ok(String::from_utf8_lossy(&bytes[start..]).to_string())
}

#[tauri::command]
fn clear_app_log(app: tauri::AppHandle) -> Result<(), String> {
    let path = app_data_dir(&app)?.join("app.log");
    std::fs::write(path, "").map_err(|error| format!("failed to clear app.log: {error}"))
}

#[tauri::command]
async fn environment_info() -> Result<Value, String> {
    blocking(|| {
        let home = std::env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
        let claude_dir = std::path::Path::new(&home).join(".claude");
        let projects_dir = claude_dir.join("projects");
        Ok(json!({
            "home": home,
            "claudeDir": claude_dir.to_string_lossy(),
            "projectsDir": projects_dir.to_string_lossy(),
            "claudeDirExists": claude_dir.exists(),
            "projectsDirExists": projects_dir.exists(),
            "claudeVersion": env!("CARGO_PKG_VERSION"),
            "node": std::process::Command::new("node")
                .arg("--version")
                .output()
                .ok()
                .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
                .unwrap_or_else(|| "not found".to_string()),
        }))
    })
    .await
}

fn watch_claude_projects(app: tauri::AppHandle) {
    let Some(home) = std::env::var_os("HOME") else {
        return;
    };
    let projects_dir = std::path::PathBuf::from(home).join(".claude").join("projects");
    if !projects_dir.exists() {
        return;
    }

    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        let mut watcher = match notify::recommended_watcher(
            move |result: notify::Result<notify::Event>| {
                let Ok(event) = result else {
                    return;
                };
                for path in event.paths {
                    if path.extension().and_then(|value| value.to_str()) == Some("jsonl") {
                        let _ = tx.send(path.to_string_lossy().to_string());
                    }
                }
            },
        ) {
            Ok(watcher) => watcher,
            Err(_) => return,
        };

        if watcher
            .watch(&projects_dir, notify::RecursiveMode::Recursive)
            .is_err()
        {
            return;
        }

        // Keep the watcher alive for the lifetime of the application. Bursts of
        // events (streaming writes produce many) are collapsed into one reload.
        while let Ok(first_path) = rx.recv() {
            std::thread::sleep(Duration::from_millis(400));
            // Keep the event that woke the loop: draining only try_recv
            // afterwards emitted an empty paths array for a lone event, which
            // the frontend treats as a streaming-only change and skips.
            let mut paths = vec![first_path];
            while let Ok(path) = rx.try_recv() {
                if !paths.contains(&path) {
                    paths.push(path);
                }
            }
            let _ = app.emit("index://changed", json!({ "paths": paths }));
        }
    });
}

fn watch_claude_sessions(app: tauri::AppHandle) {
    let Some(home) = std::env::var_os("HOME") else {
        return;
    };
    let sessions_dir = std::path::PathBuf::from(home).join(".claude").join("sessions");
    if !sessions_dir.exists() {
        return;
    }

    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let mut watcher = match notify::recommended_watcher(
            move |result: notify::Result<notify::Event>| {
                let Ok(event) = result else {
                    return;
                };
                let touches_state = event.paths.iter().any(|path| {
                    path.extension().and_then(|value| value.to_str()) == Some("json")
                });
                if touches_state {
                    let _ = tx.send(());
                }
            },
        ) {
            Ok(watcher) => watcher,
            Err(_) => return,
        };

        if watcher
            .watch(&sessions_dir, notify::RecursiveMode::NonRecursive)
            .is_err()
        {
            return;
        }

        while rx.recv().is_ok() {
            std::thread::sleep(Duration::from_millis(250));
            while rx.try_recv().is_ok() {}
            let _ = app.emit("live://changed", ());
        }
    });
}

pub(crate) fn enriched_path() -> std::ffi::OsString {
    let mut paths: Vec<std::path::PathBuf> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    let mut extra = vec![
        std::path::PathBuf::from("/opt/homebrew/bin"),
        std::path::PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        let home = std::path::PathBuf::from(home);
        extra.push(home.join(".local/bin"));
        extra.push(home.join(".claude/local"));
        extra.push(home.join(".npm-global/bin"));
    }
    for directory in extra {
        if directory.is_dir() && !paths.contains(&directory) {
            paths.push(directory);
        }
    }
    std::env::join_paths(paths)
        .unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(SidecarState::default())
        .manage(IndexCancelState(Arc::new(AtomicBool::new(false))))
        .manage(IndexRefreshGate::default())
        .manage(SearchIndexGate::default())
        .manage(SearchIndexCancelState(Arc::new(AtomicBool::new(false))))
        .manage(PtyState::default())
        .manage(CloseBehaviorState(AtomicBool::new(true)))
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let db_path = data_dir.join("index.sqlite3");
            let store = IndexStore::open(&db_path)
                .map_err(|error| std::io::Error::other(error))?;
            app.state::<PtyState>()
                .set_modes(store.session_modes().unwrap_or_default());
            app.manage(DbPathState(db_path));
            app.manage(Mutex::new(store));
            app.state::<SidecarState>()
                .attach(app.handle().clone());
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = window.current_monitor() {
                    let scale = monitor.scale_factor();
                    let size = monitor.size();
                    // First launch uses the user's preferred 965×784 layout,
                    // shrunk only when it would not fit the current display.
                    let available_width = (size.width as f64 / scale) - 72.0;
                    let available_height = (size.height as f64 / scale) - 96.0;
                    let width = 965.0_f64.min(available_width).max(720.0);
                    let height = 784.0_f64.min(available_height).max(560.0);
                    let _ = window.set_size(LogicalSize::new(width, height));
                    let _ = window.center();
                }
            }
            let app_menu = build_app_menu(app.handle(), &AppMenuLabels::default())
                .map_err(std::io::Error::other)?;
            app.handle()
                .set_menu(app_menu)
                .map_err(std::io::Error::other)?;
            app.handle().on_menu_event(|app, event| {
                let id = event.id.as_ref();
                if let Some(action) = id.strip_prefix("app-menu:") {
                    if action == "fullscreen" {
                        let _ = toggle_fullscreen_window(app);
                        return;
                    }
                    focus_main_window(app);
                    let _ = app.emit("menu://action", json!({ "action": action }));
                }
            });
            if let Some(window) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        let hide = handle
                            .state::<CloseBehaviorState>()
                            .0
                            .load(Ordering::Relaxed);
                        if hide {
                            api.prevent_close();
                            if let Some(window) = handle.get_webview_window("main") {
                                let _ = window.hide();
                            }
                        }
                    }
                });
            }

            watch_claude_projects(app.handle().clone());
            watch_claude_sessions(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            refresh_index,
            cancel_index,
            rescan_project_index,
            rebuild_index,
            list_sessions,
            search_messages,
            search_index_status,
            ensure_search_index,
            cancel_search_index,
            clear_search_index,
            get_session_messages,
            get_session_messages_full,
            find_subagent_transcripts,
            read_subagent_messages,
            get_session_recent_messages,
            get_session_messages_page,
            get_session_messages_tail,
            get_session_messages_after,
            get_session_messages_before,
            list_tags,
            get_session_modes,
            set_session_mode,
            list_session_branches,
            record_session_branch,
            create_tag,
            rename_tag,
            delete_tag,
            set_tag_color,
            merge_tags,
            set_session_tag,
            live_sessions,
            is_session_live,
            launch_claude_session,
            delete_session,
            read_clipboard_text,
            save_pasted_image,
            write_export_file,
            log_frontend_error,
            ui_ready,
            sidecar_hello,
            sdk_fork_session,
            sdk_rename_session,
            sdk_list_commands,
            sdk_close_session,
            set_sdk_permission_mode,
            rewind_sdk_files,
            sdk_mcp_status,
            sdk_mcp_reconnect,
            sdk_mcp_toggle,
            mcp_config_list,
            mcp_config_save,
            mcp_config_delete,
            sdk_agents,
            sdk_skills,
            sdk_context_usage,
            sdk_supported_models,
            set_sdk_model,
            set_sdk_effort,
            set_sdk_thinking_tokens,
            stop_sdk_task,
            background_sdk_task,
            start_sdk_query,
            respond_sdk_permission,
            cancel_sdk_pending_permissions,
            sync_sdk_permission_rules,
            stop_sdk_query,
            sdk_list_sessions,
            sdk_get_messages,
            search_mention_files,
            environment_info,
            dependency_status,
            diagnostics_info,
            set_runtime_paths,
            validate_tool_path,
            restart_runtimes,
            read_app_log,
            clear_app_log,
            reveal_path,
            open_path,
            resume_claude_session,
            persistent_pty_info,
            start_pty,
            write_pty,
            resize_pty,
            stop_pty,
            pty_running,
            set_close_behavior,
            set_app_menu,
            toggle_fullscreen,
            notify,
            open_app_log,
            open_app_data_dir,
            backup_index,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Folio desktop app")
        .run(|app, event| {
            // macOS sends Reopen when the dock icon is clicked and no window is
            // visible. Close-to-hide hides the window without exiting, so
            // without this handler the app looks unresponsive.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &event {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(state) = app.try_state::<PtyState>() {
                    // Preserve detached screen sessions across app restarts.
                    state.detach_all();
                }
                if let Some(state) = app.try_state::<SidecarState>() {
                    state.shutdown();
                }
            }
        });
}

#[cfg(test)]
mod command_tests {
    use super::*;
    use std::fs;

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn searches_mention_files_and_skips_generated_dirs() {
        let root = temp_dir("mention");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join(".hidden")).unwrap();
        fs::write(root.join("src/App.tsx"), "x").unwrap();
        fs::write(root.join("README.md"), "x").unwrap();
        fs::write(root.join("node_modules/pkg/index.js"), "x").unwrap();
        fs::write(root.join(".hidden/secret.ts"), "x").unwrap();

        let cwd = root.to_string_lossy().into_owned();
        let hits = search_mention_files_sync(cwd.clone(), "app".into(), Some(10)).unwrap();
        assert_eq!(hits, vec!["src/App.tsx"]);

        let all = search_mention_files_sync(cwd, String::new(), Some(10)).unwrap();
        assert!(all.contains(&"README.md".to_string()));
        assert!(!all.iter().any(|path| path.contains("node_modules")));
        assert!(!all.iter().any(|path| path.contains(".hidden")));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn finds_subagent_transcript_by_tool_use_id() {
        let root = temp_dir("subagent");
        let project = root.join("project");
        let session_id = "5e381324-09eb-4d5e-8e92-f391ef2d0dee";
        let subagents = project.join(session_id).join("subagents");
        fs::create_dir_all(&subagents).unwrap();
        let main = project.join(format!("{session_id}.jsonl"));
        fs::write(&main, "").unwrap();
        fs::write(
            subagents.join("agent-abc.meta.json"),
            r#"{"agentType":"Explore","description":"Inspect","toolUseId":"call_1"}"#,
        )
        .unwrap();
        fs::write(
            subagents.join("agent-abc.jsonl"),
            "{\"type\":\"user\",\"uuid\":\"u1\",\"message\":{\"role\":\"user\",\"content\":\"hello\"}}\n",
        )
        .unwrap();

        let found = tauri::async_runtime::block_on(find_subagent_transcripts(
            main.to_string_lossy().into_owned(),
            "call_1".into(),
        ))
        .unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].get("agentId").and_then(Value::as_str), Some("abc"));
        let messages = tauri::async_runtime::block_on(read_subagent_messages(
            found[0]
                .get("path")
                .and_then(Value::as_str)
                .unwrap()
                .to_string(),
        ))
        .unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].text, "hello");
        fs::remove_dir_all(root).ok();
    }
}
