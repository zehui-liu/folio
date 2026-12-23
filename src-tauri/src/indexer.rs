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
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ToolCount {
    pub name: String,
    pub count: usize,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub input: Option<Value>,
    pub output: Option<String>,
    pub is_error: bool,
}

#[derive(Clone, Debug, Default)]
pub struct SearchMessage {
    pub id: String,
    pub role: String,
    pub text: String,
    pub timestamp: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub project: String,
    pub cwd: Option<String>,
    pub branch: Option<String>,
    pub model: Option<String>,
    pub updated_at: Option<String>,
    pub created_at: Option<String>,
    pub modified_at_ms: u64,
    pub message_count: usize,
    pub file_size: u64,
    pub invalid_lines: usize,
    pub first_prompt: Option<String>,
    pub last_prompt: Option<String>,
    pub path: String,
    pub cost: f64,
    pub has_cost: bool,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_creation_tokens: u64,
    pub tool_calls: usize,
    pub tools: Vec<ToolCount>,
    pub tags: Vec<String>,
    /// 0 means message full-text rows have not been built yet. Summaries are
    /// always indexed; message search is built lazily per session.
    pub search_indexed_at: u64,
    #[serde(skip)]
    pub search_messages: Vec<SearchMessage>,
    #[serde(skip)]
    pub search_messages_full: bool,
    #[serde(skip)]
    pub content_hash: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ToolUpdate {
    pub id: String,
    pub output: Option<String>,
    pub is_error: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPage {
    pub messages: Vec<MessageDto>,
    pub next_offset: u64,
    pub eof: bool,
    pub invalid_lines: usize,
    pub start_offset: u64,
    pub has_earlier: bool,
    pub tool_updates: Vec<ToolUpdate>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptDelta {
    pub messages: Vec<MessageDto>,
    pub tool_updates: Vec<ToolUpdate>,
    pub next_offset: u64,
    pub restarted: bool,
    pub invalid_lines: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MessageDto {
    pub id: String,
    pub role: String,
    pub text: String,
    pub thinking: Option<String>,
    pub timestamp: Option<String>,
    pub tools: Vec<ToolCall>,
    pub parent_uuid: Option<String>,
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

fn projects_dir() -> Result<PathBuf, String> {
    let home = home_dir().ok_or_else(|| "HOME is not set".to_string())?;
    let dir = home.join(".claude").join("projects");
    if !dir.exists() {
        return Err(format!("Claude projects directory not found: {}", dir.display()));
    }
    Ok(dir)
}

fn jsonl_files() -> Result<Vec<PathBuf>, String> {
    let dir = projects_dir()?;
    let mut files = Vec::new();

    let project_entries = fs::read_dir(&dir)
        .map_err(|error| format!("failed to read {}: {error}", dir.display()))?;

    for project_entry in project_entries {
        let project_entry = project_entry
            .map_err(|error| format!("failed to read {}: {error}", dir.display()))?;
        let project_path = project_entry.path();
        if !project_path.is_dir() {
            continue;
        }
        // A transient permission/IO error must abort the scan. Returning a
        // partial file list would make the caller treat every missing session
        // as deleted and cascade-delete tags.
        let entries = fs::read_dir(&project_path)
            .map_err(|error| format!("failed to read {}: {error}", project_path.display()))?;
        for entry in entries {
            let entry = entry.map_err(|error| {
                format!("failed to read {}: {error}", project_path.display())
            })?;
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) == Some("jsonl") {
                files.push(path);
            }
        }
    }

    files.sort();
    if let Some(cache) = SESSION_PATH_CACHE.get() {
        if let Ok(mut cache) = cache.lock() {
            cache.clear();
            for path in &files {
                if let Some(stem) = path.file_stem().and_then(|value| value.to_str()) {
                    cache.insert(stem.to_string(), path.clone());
                }
            }
        }
    }
    Ok(files)
}

static SESSION_PATH_CACHE: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();

fn string_at<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn bounded_tool_input(block: &Value) -> Option<Value> {
    let input = block.get("input")?;
    let size = serde_json::to_vec(input).ok()?.len();
    if size > 32 * 1024 {
        return None;
    }
    Some(input.clone())
}

fn tool_summary(input: Option<&Value>) -> String {
    let Some(input) = input else {
        return String::new();
    };
    if let Some(text) = input.as_str() {
        return truncate(text, 100);
    }
    let Some(object) = input.as_object() else {
        return String::new();
    };

    for key in [
        "command",
        "description",
        "file_path",
        "path",
        "pattern",
        "query",
        "url",
        "prompt",
        "skill",
    ] {
        if let Some(text) = object.get(key).and_then(Value::as_str) {
            if !text.trim().is_empty() {
                return truncate(text, 100);
            }
        }
    }

    serde_json::to_string(input)
        .map(|text| truncate(&text, 100))
        .unwrap_or_default()
}

fn text_from_content(
    content: Option<&Value>,
    tools: &mut Vec<ToolCall>,
    tool_counts: &mut HashMap<String, usize>,
    thinking: &mut String,
) -> String {
    let Some(content) = content else {
        return String::new();
    };

    if let Some(text) = content.as_str() {
        return text.to_string();
    }

    let Some(blocks) = content.as_array() else {
        return String::new();
    };

    let mut parts = Vec::new();
    for block in blocks {
        match string_at(block, "type") {
            Some("text") => {
                if let Some(text) = string_at(block, "text") {
                    if !text.trim().is_empty() {
                        parts.push(text.to_string());
                    }
                }
            }
            Some("tool_use") => {
                if let Some(name) = string_at(block, "name") {
                    *tool_counts.entry(name.to_string()).or_insert(0) += 1;
                    tools.push(ToolCall {
                        id: string_at(block, "id").unwrap_or("").to_string(),
                        name: name.to_string(),
                        summary: tool_summary(block.get("input")),
                        input: bounded_tool_input(block),
                        output: None,
                        is_error: false,
                    });
                }
            }
            Some("thinking") => {
                if let Some(text) = string_at(block, "thinking") {
                    if !text.trim().is_empty() {
                        if !thinking.is_empty() {
                            thinking.push_str("\n\n");
                        }
                        thinking.push_str(text);
                    }
                }
            }
            Some("redacted_thinking") => {}
            Some("tool_result") => {
                // Tool results are attached to their tool_use in read_messages.
            }
            _ => {}
        }
    }

    parts.join("\n\n")
}

fn truncate(value: &str, max: usize) -> String {
    let trimmed = value.trim();
    if trimmed.chars().count() <= max {
        return trimmed.to_string();
    }
    let mut result: String = trimmed.chars().take(max).collect();
    result.push('…');
    result
}

fn is_system_prompt(value: &str) -> bool {
    let trimmed = value.trim_start();
    trimmed.starts_with("<local-command-")
        || trimmed.starts_with("<command-")
        || trimmed.starts_with("<local-command-stdout>")
}

#[derive(Default)]
struct CostState {
    cost: f64,
    seen: bool,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    cache_creation_tokens: u64,
}

fn apply_cost_state(value: &Value, state: &mut CostState) {
    state.seen = true;
    if let Some(cost) = value.get("totalCostUSD").and_then(Value::as_f64) {
        state.cost = cost;
    }

    let Some(usage) = value.get("modelUsage").and_then(Value::as_object) else {
        return;
    };

    let mut input = 0u64;
    let mut output = 0u64;
    let mut cache_read = 0u64;
    let mut cache_creation = 0u64;
    for model in usage.values() {
        input += model
            .get("inputTokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        output += model
            .get("outputTokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        cache_read += model
            .get("cacheReadInputTokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        cache_creation += model
            .get("cacheCreationInputTokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
    }

    if input + output + cache_read + cache_creation > 0 {
        state.input_tokens = input;
        state.output_tokens = output;
        state.cache_read_tokens = cache_read;
        state.cache_creation_tokens = cache_creation;
    }
}

fn apply_usage(value: &Value, state: &mut CostState) {
    let Some(usage) = value.get("message").and_then(|item| item.get("usage")) else {
        return;
    };
    state.input_tokens += usage
        .get("input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    state.output_tokens += usage
        .get("output_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    state.cache_read_tokens += usage
        .get("cache_read_input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    state.cache_creation_tokens += usage
        .get("cache_creation_input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
}

fn read_tail_lines(path: &Path, max_bytes: u64) -> Vec<String> {
    let Ok(mut file) = File::open(path) else {
        return Vec::new();
    };
    let Ok(length) = file.metadata().map(|metadata| metadata.len()) else {
        return Vec::new();
    };
    let start = length.saturating_sub(max_bytes);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return Vec::new();
    }

    let mut buffer = Vec::new();
    if file.read_to_end(&mut buffer).is_err() {
        return Vec::new();
    }

    let text = String::from_utf8_lossy(&buffer);
    let text = if start > 0 {
        text.split_once('\n').map(|(_, rest)| rest).unwrap_or("")
    } else {
        &text
    };

    text.lines().map(ToString::to_string).collect()
}

fn parse_session(path: &Path) -> Option<SessionSummary> {
    let file = File::open(path).ok()?;
    let metadata = file.metadata().ok();
    let modified_at_ms = metadata
        .as_ref()
        .and_then(|value| value.modified().ok())
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|value| value.as_millis() as u64)
        .unwrap_or(0);
    // Metadata and the first prompt live at the head of the JSONL. Cap the
    // read so multi-hundred-MB sessions do not freeze the app during indexing.
    let reader = BufReader::new(file).take(4 * 1024 * 1024);

    let mut session_id = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("unknown")
        .to_string();
    let mut cwd: Option<String> = None;
    let mut branch: Option<String> = None;
    let mut model: Option<String> = None;
    let mut updated_at: Option<String> = None;
    let mut created_at: Option<String> = None;
    let mut custom_title: Option<String> = None;
    let mut agent_name: Option<String> = None;
    let mut summary_text: Option<String> = None;
    let mut first_prompt: Option<String> = None;
    let mut last_prompt: Option<String> = None;
    let mut message_count = 0usize;
    let mut invalid_lines = 0usize;
    let mut tool_calls = 0usize;
    let mut tool_counts: HashMap<String, usize> = HashMap::new();
    let mut cost_state = CostState::default();

    for line in reader.lines().map_while(Result::ok) {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            invalid_lines += 1;
            continue;
        };

        if let Some(id) = string_at(&value, "sessionId") {
            session_id = id.to_string();
        }
        if cwd.is_none() {
            if let Some(value) = string_at(&value, "cwd") {
                cwd = Some(value.to_string());
            }
        }
        if branch.is_none() {
            if let Some(value) = string_at(&value, "gitBranch") {
                branch = Some(value.to_string());
            }
        }
        if let Some(timestamp) = string_at(&value, "timestamp") {
            if created_at.is_none() {
                created_at = Some(timestamp.to_string());
            }
            updated_at = Some(timestamp.to_string());
        }

        match string_at(&value, "type") {
            Some("custom-title") => {
                custom_title = string_at(&value, "customTitle").map(ToString::to_string);
            }
            Some("agent-name") => {
                agent_name = string_at(&value, "agentName").map(ToString::to_string);
            }
            Some("summary") => {
                summary_text = string_at(&value, "summary").map(ToString::to_string);
            }
            Some("last-prompt") => {
                last_prompt = string_at(&value, "lastPrompt").map(ToString::to_string);
            }
            Some("cost-state") => apply_cost_state(&value, &mut cost_state),
            Some("user") | Some("assistant") => {
                message_count += 1;
                let message = value.get("message");
                let role = message.and_then(|item| string_at(item, "role"));
                let mut tools = Vec::new();
                let mut ignored_thinking = String::new();
                let text = text_from_content(
                    message.and_then(|item| item.get("content")),
                    &mut tools,
                    &mut tool_counts,
                    &mut ignored_thinking,
                );
                tool_calls += tools.len();

                if role == Some("assistant") {
                    if model.is_none() {
                        model = message
                            .and_then(|item| string_at(item, "model"))
                            .map(ToString::to_string);
                    }
                    apply_usage(&value, &mut cost_state);
                }

                if role == Some("user")
                    && first_prompt.is_none()
                    && !text.trim().is_empty()
                    && !is_system_prompt(&text)
                {
                    first_prompt = Some(truncate(&text, 240));
                }
            }
            _ => {}
        }
    }

    // Cost state is written at the tail of the JSONL and can sit outside the
    // head window. A small tail read keeps full-session costs available without
    // parsing hundreds of megabytes.
    for line in read_tail_lines(path, 384 * 1024) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if string_at(&value, "type") == Some("cost-state") {
            apply_cost_state(&value, &mut cost_state);
        }
        if let Some(timestamp) = string_at(&value, "timestamp") {
            updated_at = Some(timestamp.to_string());
        }
        if string_at(&value, "type") == Some("custom-title") {
            if let Some(title) = string_at(&value, "customTitle") {
                custom_title = Some(title.to_string());
            }
        }
        if string_at(&value, "type") == Some("last-prompt") {
            if let Some(prompt) = string_at(&value, "lastPrompt") {
                last_prompt = Some(prompt.to_string());
            }
        }
    }

    let mut tools = tool_counts
        .into_iter()
        .map(|(name, count)| ToolCount { name, count })
        .collect::<Vec<_>>();
    tools.sort_by(|left, right| {
        right
            .count
            .cmp(&left.count)
            .then_with(|| left.name.cmp(&right.name))
    });

    let title = custom_title
        .filter(|value| !is_system_prompt(value))
        .or(agent_name)
        .or_else(|| summary_text.clone().filter(|value| !is_system_prompt(value)))
        .or_else(|| first_prompt.clone().filter(|value| !is_system_prompt(value)))
        .or_else(|| last_prompt.clone().filter(|value| !is_system_prompt(value)))
        .unwrap_or_else(|| {
            format!(
                "未命名会话 {}",
                session_id.chars().take(8).collect::<String>()
            )
        });

    let project = cwd
        .as_deref()
        .and_then(|value| Path::new(value).file_name())
        .and_then(|value| value.to_str())
        .map(ToString::to_string)
        .or_else(|| {
            path.parent()
                .and_then(|value| value.file_name())
                .and_then(|value| value.to_str())
                .map(ToString::to_string)
        })
        .unwrap_or_else(|| "unknown".to_string());

    Some(SessionSummary {
        id: session_id,
        title,
        project,
        cwd,
        branch,
        model,
        updated_at,
        created_at,
        modified_at_ms,
        message_count,
        file_size: metadata.map(|value| value.len()).unwrap_or(0),
        invalid_lines,
        first_prompt,
        last_prompt,
        path: path.to_string_lossy().to_string(),
        cost: cost_state.cost,
        has_cost: cost_state.seen,
        input_tokens: cost_state.input_tokens,
        output_tokens: cost_state.output_tokens,
        cache_read_tokens: cost_state.cache_read_tokens,
        cache_creation_tokens: cost_state.cache_creation_tokens,
        tool_calls,
        tools,
        tags: Vec::new(),
        search_indexed_at: 0,
        search_messages: Vec::new(),
        search_messages_full: false,
        content_hash: None,
    })
}

fn modified_at_ms(path: &Path) -> Option<u64> {
    fs::metadata(path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|value| value.as_millis() as u64)
}

const HASH_WINDOW: u64 = 64 * 1024;
const HASH_OFFSETS: [u64; 8] = [
    0,
    64 * 1024,
    256 * 1024,
    1024 * 1024,
    4 * 1024 * 1024,
    16 * 1024 * 1024,
    64 * 1024 * 1024,
    256 * 1024 * 1024,
];

/// Hash a few fixed offsets rather than the whole JSONL. Appends do not move
/// the fixed windows, so this stays stable while still catching most in-place
/// rewrites that keep the file size and first prompt unchanged.
fn sampled_content_hash(path: &Path, limit: u64) -> Option<String> {
    let mut file = File::open(path).ok()?;
    if limit == 0 {
        return Some("0000000000000000".to_string());
    }
    let mut hash = 0xcbf29ce484222325_u64;
    let mut feed = |bytes: &[u8], offset: u64| {
        for byte in offset.to_le_bytes().iter().chain(bytes.iter()) {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x100000001b3);
        }
    };

    if limit <= HASH_WINDOW {
        file.seek(SeekFrom::Start(0)).ok()?;
        let mut buffer = vec![0_u8; limit as usize];
        file.read_exact(&mut buffer).ok()?;
        feed(&buffer, 0);
    } else {
        let mut buffer = vec![0_u8; HASH_WINDOW as usize];
        for offset in HASH_OFFSETS {
            if offset.saturating_add(HASH_WINDOW) > limit {
                break;
            }
            file.seek(SeekFrom::Start(offset)).ok()?;
            file.read_exact(&mut buffer).ok()?;
            feed(&buffer, offset);
        }
    }
    Some(format!("{hash:016x}"))
}

fn content_hash_changed(
    path: &Path,
    cached: Option<&SessionSummary>,
    session: &SessionSummary,
) -> bool {
    let Some(cached) = cached else {
        return true;
    };
    if cached.content_hash.is_none() {
        // Databases created before schema v6 have no hash yet. Treat this as
        // an append-only change and seed the hash; forcing a full reindex of
        // every legacy multi-hundred-MB JSONL here would block startup.
        return false;
    }
    let compare_limit = cached.file_size.min(session.file_size);
    match (
        cached.content_hash.as_deref(),
        sampled_content_hash(path, compare_limit).as_deref(),
    ) {
        (Some(previous), Some(current)) => previous != current,
        _ => true,
    }
}

const SEARCH_INDEX_SEED_BYTES: u64 = 256 * 1024;

/// Above this size, an append-only file keeps the incremental tail path even
/// when the sampled hash heuristic says the head moved. Rebuilding the FTS
/// rows for a multi-hundred-MB active session is far more expensive than the
/// stale middle rows it would recover, and it can hold the index writer busy
/// long enough to make the app feel frozen.
const LARGE_INCREMENTAL_INDEX_BYTES: u64 = 16 * 1024 * 1024;

fn sort_sessions(sessions: &mut [SessionSummary]) {
    sessions.sort_by(|left, right| {
        right
            .modified_at_ms
            .cmp(&left.modified_at_ms)
            .then_with(|| right.updated_at.cmp(&left.updated_at))
    });
}

pub struct ScanDelta {
    pub sessions: Vec<SessionSummary>,
    pub changed: Vec<SessionSummary>,
}

fn parse_paths_delta(paths: &[PathBuf], previous: &[SessionSummary]) -> ScanDelta {
    let cache = previous
        .iter()
        .map(|session| (session.path.as_str(), session))
        .collect::<HashMap<_, _>>();
    let mut sessions = Vec::new();
    let mut changed = Vec::new();

    for path in paths {
        let path_text = path.to_string_lossy();
        let cached = cache.get(path_text.as_ref());
        let metadata = fs::metadata(path).ok();
        if let Some(cached) = cached {
            let unchanged = metadata
                .as_ref()
                .map(|metadata| {
                    metadata.len() == cached.file_size
                        && modified_at_ms(path) == Some(cached.modified_at_ms)
                })
                .unwrap_or(false);
            if unchanged {
                let mut session = (*cached).clone();
                session.tags.clear();
                sessions.push(session);
                continue;
            }
        }

        if let Some(mut session) = parse_session(path) {
            let had_cached = cached.is_some();
            // Message search is opt-in per session. Until the user searches
            // this session (or a clear/evict reset it), a file change only
            // refreshes the cheap summary row.
            session.search_indexed_at = cached
                .map(|cached| cached.search_indexed_at)
                .unwrap_or(0);
            if session.search_indexed_at == 0 {
                session.search_messages.clear();
                session.search_messages_full = false;
                session.content_hash = sampled_content_hash(path, session.file_size);
                changed.push(session.clone());
                sessions.push(session);
                continue;
            }
            let shrunk = cached
                .and_then(|cached| {
                    metadata
                        .as_ref()
                        .map(|metadata| metadata.len() < cached.file_size)
                })
                .unwrap_or(false);
            // A compaction can rewrite the head while keeping the file the
            // same size or larger. A changed first prompt/creation time (or a
            // lower message count) means the cached middle is not trustworthy.
            let prefix_changed = cached
                .map(|cached| {
                    cached.first_prompt != session.first_prompt
                        || cached.created_at != session.created_at
                        || session.message_count < cached.message_count
                })
                .unwrap_or(false);
            let appended_large = cached
                .map(|cached| {
                    session.file_size > cached.file_size
                        && cached.file_size >= LARGE_INCREMENTAL_INDEX_BYTES
                })
                .unwrap_or(false);
            let hash_changed = content_hash_changed(path, cached.copied(), &session);
            let full = !had_cached
                || shrunk
                || prefix_changed
                || (hash_changed && !appended_large);
            session.search_messages = if full {
                search_messages_for_path(path)
            } else if let Some(cached) = cached {
                // Appends are indexed from the previous EOF (plus a small seed
                // for tool-result attachment) instead of re-reading the whole
                // file. This is what keeps active 100MB+ JSONL files cheap.
                search_messages_for_path_from(
                    path,
                    cached.file_size.saturating_sub(SEARCH_INDEX_SEED_BYTES),
                )
            } else {
                Vec::new()
            };
            session.search_messages_full = full;
            session.content_hash = sampled_content_hash(path, session.file_size);
            changed.push(session.clone());
            sessions.push(session);
        }
    }

    sort_sessions(&mut sessions);
    sort_sessions(&mut changed);
    ScanDelta { sessions, changed }
}

pub fn scan_sessions_delta(previous: &[SessionSummary]) -> Result<ScanDelta, String> {
    let paths = jsonl_files()?;
    Ok(parse_paths_delta(&paths, previous))
}

pub fn scan_sessions_delta_with_progress<F>(
    previous: &[SessionSummary],
    cancel: &AtomicBool,
    mut progress: F,
) -> Result<ScanDelta, String>
where
    F: FnMut(usize, usize),
{
    let paths = jsonl_files()?;
    let total = paths.len();
    let cache = previous
        .iter()
        .map(|session| (session.path.as_str(), session))
        .collect::<HashMap<_, _>>();
    let mut sessions = Vec::new();
    let mut changed = Vec::new();

    for (index, path) in paths.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err("index cancelled".to_string());
        }
        progress(index, total);
        let path_text = path.to_string_lossy();
        let cached = cache.get(path_text.as_ref());
        let metadata = fs::metadata(path).ok();
        if let Some(cached) = cached {
            let unchanged = metadata
                .as_ref()
                .map(|metadata| {
                    metadata.len() == cached.file_size
                        && modified_at_ms(path) == Some(cached.modified_at_ms)
                })
                .unwrap_or(false);
            if unchanged {
                let mut session = (*cached).clone();
                session.tags.clear();
                sessions.push(session);
                continue;
            }
        }

        if let Some(mut session) = parse_session(path) {
            let had_cached = cached.is_some();
            // Message search is opt-in per session. Until the user searches
            // this session (or a clear/evict reset it), a file change only
            // refreshes the cheap summary row.
            session.search_indexed_at = cached
                .map(|cached| cached.search_indexed_at)
                .unwrap_or(0);
            if session.search_indexed_at == 0 {
                session.search_messages.clear();
                session.search_messages_full = false;
                session.content_hash = sampled_content_hash(path, session.file_size);
                changed.push(session.clone());
                sessions.push(session);
                continue;
            }
            let shrunk = cached
                .and_then(|cached| {
                    metadata
                        .as_ref()
                        .map(|metadata| metadata.len() < cached.file_size)
                })
                .unwrap_or(false);
            // A compaction can rewrite the head while keeping the file the
            // same size or larger. A changed first prompt/creation time (or a
            // lower message count) means the cached middle is not trustworthy.
            let prefix_changed = cached
                .map(|cached| {
                    cached.first_prompt != session.first_prompt
                        || cached.created_at != session.created_at
                        || session.message_count < cached.message_count
                })
                .unwrap_or(false);
            let appended_large = cached
                .map(|cached| {
                    session.file_size > cached.file_size
                        && cached.file_size >= LARGE_INCREMENTAL_INDEX_BYTES
                })
                .unwrap_or(false);
            let hash_changed = content_hash_changed(path, cached.copied(), &session);
            let full = !had_cached
                || shrunk
                || prefix_changed
                || (hash_changed && !appended_large);
            session.search_messages = if full {
                search_messages_for_path(path)
            } else if let Some(cached) = cached {
                // Appends are indexed from the previous EOF (plus a small seed
                // for tool-result attachment) instead of re-reading the whole
                // file. This is what keeps active 100MB+ JSONL files cheap.
                search_messages_for_path_from(
                    path,
                    cached.file_size.saturating_sub(SEARCH_INDEX_SEED_BYTES),
                )
            } else {
                Vec::new()
            };
            session.search_messages_full = full;
            session.content_hash = sampled_content_hash(path, session.file_size);
            changed.push(session.clone());
            sessions.push(session);
        }
    }
    progress(total, total);
    sort_sessions(&mut sessions);
    sort_sessions(&mut changed);
    Ok(ScanDelta { sessions, changed })
}

fn find_session_file(session_id: &str) -> Result<PathBuf, String> {
    let cache = SESSION_PATH_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(cache) = cache.lock() {
        if let Some(path) = cache.get(session_id) {
            if path.exists() {
                return Ok(path.clone());
            }
        }
    }
    jsonl_files()?
        .into_iter()
        .find(|path| {
            path.file_stem().and_then(|value| value.to_str()) == Some(session_id)
        })
        .ok_or_else(|| format!("session not found: {session_id}"))
}

fn tool_result_value(block: &Value) -> String {
    let Some(content) = block.get("content") else {
        return String::new();
    };
    if let Some(text) = content.as_str() {
        return text.to_string();
    }
    let Some(items) = content.as_array() else {
        return serde_json::to_string(content).unwrap_or_default();
    };

    let mut parts = Vec::new();
    for item in items {
        if let Some(text) = string_at(item, "text") {
            parts.push(text.to_string());
        } else if let Some(text) = string_at(item, "content") {
            parts.push(text.to_string());
        }
    }
    parts.join("\n")
}

fn collect_tool_results(
    content: Option<&Value>,
    results: &mut Vec<(String, String, bool)>,
) {
    let Some(blocks) = content.and_then(Value::as_array) else {
        return;
    };
    for block in blocks {
        if string_at(block, "type") != Some("tool_result") {
            continue;
        }
        let Some(tool_use_id) = string_at(block, "tool_use_id") else {
            continue;
        };
        let output = truncate(&tool_result_value(block), 64_000);
        let is_error = block
            .get("is_error")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        results.push((tool_use_id.to_string(), output, is_error));
    }
}

pub fn read_messages(session_id: &str) -> Result<Vec<MessageDto>, String> {
    let path = find_session_file(session_id)?;
    read_messages_from_path(&path)
}

/// Read the complete transcript. Export, branch comparison and search jumps
/// must not silently operate on the 1200-message / 16 MB preview window; this
/// variant has no cap and is only used for those explicit user actions.
pub fn read_messages_full(session_id: &str) -> Result<Vec<MessageDto>, String> {
    let path = find_session_file(session_id)?;
    read_all_messages_from_path(&path)
}

struct MessageCollector {
    messages: Vec<MessageDto>,
    tool_index: HashMap<String, (usize, usize)>,
    limit: usize,
    invalid_lines: usize,
}

impl MessageCollector {
    fn new(limit: usize) -> Self {
        Self {
            messages: Vec::new(),
            tool_index: HashMap::new(),
            limit,
            invalid_lines: 0,
        }
    }

    fn push_line(&mut self, line: &str) {
        if line.trim().is_empty() {
            return;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            self.invalid_lines += 1;
            return;
        };
        let kind = string_at(&value, "type");
        if kind != Some("user") && kind != Some("assistant") {
            return;
        }

        let message = value.get("message");
        let Some(role) = message.and_then(|item| string_at(item, "role")) else {
            return;
        };
        let content = message.and_then(|item| item.get("content"));
        let mut tools = Vec::new();
        let mut tool_counts = HashMap::new();
        let mut thinking = String::new();
        let text = text_from_content(content, &mut tools, &mut tool_counts, &mut thinking);

        if role == "user" {
            let mut results = Vec::new();
            collect_tool_results(content, &mut results);
            for (tool_use_id, output, is_error) in results {
                if let Some((message_index, tool_position)) = self.tool_index.get(&tool_use_id) {
                    if let Some(tool) = self
                        .messages
                        .get_mut(*message_index)
                        .and_then(|message| message.tools.get_mut(*tool_position))
                    {
                        tool.output = Some(output);
                        tool.is_error = is_error;
                    }
                }
            }

            if text.trim().is_empty() || is_system_prompt(&text) {
                return;
            }
        }

        if text.trim().is_empty() && tools.is_empty() && thinking.trim().is_empty() {
            return;
        }
        if self.messages.len() >= self.limit {
            return;
        }

        let message_index = self.messages.len();
        let message_id = string_at(&value, "uuid")
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("message-{}", message_index + 1));
        let message_thinking = if thinking.trim().is_empty() {
            None
        } else {
            Some(thinking)
        };

        for (tool_position, tool) in tools.iter().enumerate() {
            if !tool.id.is_empty() {
                self.tool_index
                    .insert(tool.id.clone(), (message_index, tool_position));
            }
        }

        self.messages.push(MessageDto {
            id: message_id,
            role: role.to_string(),
            text,
            thinking: message_thinking,
            timestamp: string_at(&value, "timestamp").map(ToString::to_string),
            tools,
            parent_uuid: string_at(&value, "parentUuid").map(ToString::to_string),
        });
    }
}

fn messages_from_lines<I>(lines: I) -> Vec<MessageDto>
where
    I: IntoIterator<Item = String>,
{
    let mut collector = MessageCollector::new(1200);
    for line in lines {
        collector.push_line(&line);
    }
    collector.messages
}

pub fn read_subagent_messages(path: &str) -> Result<Vec<MessageDto>, String> {
    let path = Path::new(path);
    let is_subagent_jsonl = path.extension().and_then(|value| value.to_str()) == Some("jsonl")
        && path
            .components()
            .any(|component| component.as_os_str() == "subagents");
    if !is_subagent_jsonl {
        return Err("not a subagent transcript path".into());
    }
    read_messages_from_path(path)
}

fn read_all_messages_from_path(path: &Path) -> Result<Vec<MessageDto>, String> {
    let file = File::open(path)
        .map_err(|error| format!("failed to open {}: {error}", path.display()))?;
    let mut collector = MessageCollector::new(usize::MAX);
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        collector.push_line(&line);
    }
    Ok(collector.messages)
}

fn read_messages_from_path(path: &Path) -> Result<Vec<MessageDto>, String> {
    let file = File::open(path)
        .map_err(|error| format!("failed to open {}: {error}", path.display()))?;
    let reader = BufReader::new(file).take(16 * 1024 * 1024);
    Ok(messages_from_lines(reader.lines().map_while(Result::ok)))
}

fn read_recent_messages_from_path(path: &Path, max_bytes: u64) -> Vec<MessageDto> {
    messages_from_lines(read_tail_lines(path, max_bytes))
}

fn search_rows_from_messages<I>(messages: I) -> Vec<SearchMessage>
where
    I: IntoIterator<Item = MessageDto>,
{
    let mut seen = HashSet::new();
    let mut rows = Vec::new();
    for message in messages {
        if !seen.insert(message.id.clone()) {
            continue;
        }
        let mut text = message.text;
        if let Some(thinking) = message.thinking {
            if !thinking.trim().is_empty() {
                text.push_str("\n\n");
                text.push_str(&thinking);
            }
        }
        for tool in message.tools {
            text.push_str("\n\n");
            text.push_str(&tool.name);
            if !tool.summary.trim().is_empty() {
                text.push(' ');
                text.push_str(&tool.summary);
            }
            if let Some(output) = tool.output {
                text.push('\n');
                text.push_str(&truncate(&output, 4_000));
            }
        }
        let text = truncate(&text, 16_000);
        if text.trim().is_empty() {
            continue;
        }
        rows.push(SearchMessage {
            id: message.id,
            role: message.role,
            text,
            timestamp: message.timestamp,
        });
    }
    rows
}

fn is_searchable_message_line(line: &str) -> bool {
    line.contains("\"type\":\"user\"")
        || line.contains("\"type\":\"assistant\"")
        || line.contains("\"type\": \"user\"")
        || line.contains("\"type\": \"assistant\"")
}

/// Full-file message index used for first-time scans and explicit rebuilds.
/// This intentionally streams the JSONL instead of applying the 16MB head cap
/// used for transcript previews; non-message records are rejected cheaply.
pub(crate) fn search_messages_for_path(path: &Path) -> Vec<SearchMessage> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    let reader = BufReader::new(file);
    let mut rows: Vec<SearchMessage> = Vec::new();
    let mut last_assistant: Option<usize> = None;
    let mut line_index = 0usize;
    for line in reader.lines().map_while(Result::ok) {
        line_index += 1;
        if line.trim().is_empty() || !is_searchable_message_line(&line) {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let kind = string_at(&value, "type");
        if kind != Some("user") && kind != Some("assistant") {
            continue;
        }
        let Some(message) = value.get("message") else {
            continue;
        };
        let Some(role) = string_at(message, "role") else {
            continue;
        };
        let content = message.get("content");
        let mut tools = Vec::new();
        let mut tool_counts = HashMap::new();
        let mut thinking = String::new();
        let text = text_from_content(content, &mut tools, &mut tool_counts, &mut thinking);
        let mut tool_results = Vec::new();
        if role == "user" {
            collect_tool_results(content, &mut tool_results);
        }
        if !tool_results.is_empty() {
            if let Some(index) = last_assistant {
                let mut combined = rows[index].text.clone();
                for (_, output, _) in tool_results {
                    if output.trim().is_empty() {
                        continue;
                    }
                    combined.push_str("\n\n");
                    combined.push_str(&truncate(&output, 4_000));
                }
                rows[index].text = truncate(&combined, 16_000);
            }
        }
        let has_regular_text = !text.trim().is_empty() && !is_system_prompt(&text);
        if role == "user" && !has_regular_text {
            continue;
        }
        if text.trim().is_empty() && tools.is_empty() && thinking.trim().is_empty() {
            continue;
        }
        let mut combined = text;
        if !thinking.trim().is_empty() {
            combined.push_str("\n\n");
            combined.push_str(&thinking);
        }
        for tool in tools {
            combined.push_str("\n\n");
            combined.push_str(&tool.name);
            if !tool.summary.trim().is_empty() {
                combined.push(' ');
                combined.push_str(&tool.summary);
            }
        }
        let combined = truncate(&combined, 16_000);
        if combined.trim().is_empty() {
            continue;
        }
        let id = string_at(&value, "uuid")
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("search-{line_index}"));
        let row = SearchMessage {
            id,
            role: role.to_string(),
            text: combined,
            timestamp: string_at(&value, "timestamp").map(ToString::to_string),
        };
        if role == "assistant" {
            last_assistant = Some(rows.len());
        }
        rows.push(row);
    }
    rows
}

fn search_messages_for_path_from(path: &Path, start_offset: u64) -> Vec<SearchMessage> {
    match read_messages_after_from_path(path, start_offset) {
        Ok(delta) => search_rows_from_messages(delta.messages),
        Err(_) => Vec::new(),
    }
}

pub fn read_recent_messages(session_id: &str) -> Result<Vec<MessageDto>, String> {
    let path = find_session_file(session_id)?;
    Ok(read_recent_messages_from_path(&path, 4 * 1024 * 1024))
}

pub fn read_messages_page(
    session_id: &str,
    offset: u64,
    max_bytes: u64,
    limit: usize,
) -> Result<TranscriptPage, String> {
    let path = find_session_file(session_id)?;
    read_messages_page_from_path(&path, offset, max_bytes, limit)
}

fn read_messages_page_from_path(
    path: &Path,
    offset: u64,
    max_bytes: u64,
    limit: usize,
) -> Result<TranscriptPage, String> {
    let file = File::open(path)
        .map_err(|error| format!("failed to open {}: {error}", path.display()))?;
    let file_len = file.metadata().map(|metadata| metadata.len()).unwrap_or(0);
    let start = offset.min(file_len);
    let seed_size = 4 * 1024 * 1024u64;
    let seed_start = start.saturating_sub(seed_size);
    let mut reader = BufReader::new(file);
    use std::io::Seek;
    reader
        .seek(SeekFrom::Start(seed_start))
        .map_err(|error| format!("failed to seek {}: {error}", path.display()))?;

    let mut collector = MessageCollector::new(usize::MAX);
    let mut position = seed_start;
    if seed_start > 0 {
        // The first line is likely a partial line; skip it.
        let mut partial = String::new();
        let bytes = reader
            .read_line(&mut partial)
            .map_err(|error| format!("failed to read {}: {error}", path.display()))?;
        position += bytes as u64;
    }
    while position < start {
        let mut line = String::new();
        let bytes = reader
            .read_line(&mut line)
            .map_err(|error| format!("failed to read {}: {error}", path.display()))?;
        if bytes == 0 {
            break;
        }
        position += bytes as u64;
        collector.push_line(&line);
    }
    let seed_message_count = collector.messages.len();
    let seed_invalid = collector.invalid_lines;

    reader
        .seek(SeekFrom::Start(start))
        .map_err(|error| format!("failed to seek {}: {error}", path.display()))?;
    let mut consumed = 0u64;
    let mut reached_eof = false;
    while consumed < max_bytes
        && collector.messages.len().saturating_sub(seed_message_count) < limit
    {
        let mut line = String::new();
        let bytes = reader
            .read_line(&mut line)
            .map_err(|error| format!("failed to read {}: {error}", path.display()))?;
        if bytes == 0 {
            reached_eof = true;
            break;
        }
        // Do not advance past a line that may still be written. The next
        // poll will replay it once the newline (and therefore the JSONL
        // record) is complete.
        if !line.ends_with('\n') {
            break;
        }
        consumed += bytes as u64;
        collector.push_line(&line);
    }

    let next_offset = start + consumed;
    let eof = reached_eof || next_offset >= file_len;
    let seed_tools = collector.messages[..seed_message_count]
        .iter()
        .flat_map(|message| message.tools.iter())
        .filter(|tool| tool.output.is_some())
        .map(|tool| ToolUpdate {
            id: tool.id.clone(),
            output: tool.output.clone(),
            is_error: tool.is_error,
        })
        .filter(|update| !update.id.is_empty())
        .collect::<Vec<_>>();
    let messages = collector.messages.split_off(seed_message_count);
    Ok(TranscriptPage {
        messages,
        next_offset,
        eof,
        invalid_lines: collector.invalid_lines - seed_invalid,
        start_offset: start,
        has_earlier: start > 0,
        tool_updates: seed_tools,
    })
}

fn read_messages_before_from_path(
    path: &Path,
    before: u64,
    max_bytes: u64,
) -> Result<TranscriptPage, String> {
    let file = File::open(path)
        .map_err(|error| format!("failed to open {}: {error}", path.display()))?;
    let file_len = file.metadata().map(|metadata| metadata.len()).unwrap_or(0);
    let end = before.min(file_len);
    let mut window = max_bytes.max(1);
    let mut start = end.saturating_sub(window);
    let mut buffer = Vec::new();
    let mut reader = BufReader::new(file);
    // A single JSONL line (large pasted image or tool result) can exceed the
    // tail window. Expand backwards until a line boundary is found instead of
    // returning an empty page with has_earlier=false, which made the whole
    // session look empty and unrecoverable.
    loop {
        buffer.clear();
        if end > start {
            reader
                .seek(SeekFrom::Start(start))
                .map_err(|error| format!("failed to seek {}: {error}", path.display()))?;
            (&mut reader)
                .take(end - start)
                .read_to_end(&mut buffer)
                .map_err(|error| format!("failed to read {}: {error}", path.display()))?;
        }
        // The file's own trailing newline terminates the last line; it is not
        // a usable "start of a later line" boundary. Ignore it when looking
        // for the boundary, otherwise a window containing only the tail of one
        // long line plus that newline would drain the whole buffer.
        let content_end = if buffer.last() == Some(&b'\n') {
            buffer.len().saturating_sub(1)
        } else {
            buffer.len()
        };
        if start == 0 || buffer[..content_end].iter().any(|byte| *byte == b'\n') {
            break;
        }
        let next_window = window.saturating_mul(2).min(end);
        if next_window == window {
            start = 0;
            break;
        }
        window = next_window;
        start = end.saturating_sub(window);
    }

    let mut has_earlier = start > 0;
    if start > 0 {
        let content_end = if buffer.last() == Some(&b'\n') {
            buffer.len().saturating_sub(1)
        } else {
            buffer.len()
        };
        match buffer[..content_end]
            .iter()
            .position(|byte| *byte == b'\n')
        {
            Some(position) => {
                start += position as u64 + 1;
                buffer.drain(..=position);
            }
            None => {
                start = end;
                buffer.clear();
                has_earlier = false;
            }
        }
    }

    let text = String::from_utf8_lossy(&buffer);
    let mut collector = MessageCollector::new(usize::MAX);
    for line in text.lines() {
        collector.push_line(line);
    }

    Ok(TranscriptPage {
        messages: collector.messages,
        next_offset: end,
        eof: true,
        invalid_lines: collector.invalid_lines,
        start_offset: start,
        has_earlier,
        tool_updates: Vec::new(),
    })
}

fn read_messages_after_from_path(
    path: &Path,
    offset: u64,
) -> Result<TranscriptDelta, String> {
    let file = File::open(path)
        .map_err(|error| format!("failed to open {}: {error}", path.display()))?;
    let file_len = file.metadata().map(|metadata| metadata.len()).unwrap_or(0);
    if offset > file_len {
        return Ok(TranscriptDelta {
            messages: Vec::new(),
            tool_updates: Vec::new(),
            next_offset: file_len,
            restarted: true,
            invalid_lines: 0,
        });
    }

    let mut reader = BufReader::new(file);
    reader
        .seek(SeekFrom::Start(offset))
        .map_err(|error| format!("failed to seek {}: {error}", path.display()))?;
    let mut collector = MessageCollector::new(usize::MAX);
    let mut tool_updates = Vec::new();
    let mut next_offset = offset;
    loop {
        let mut line = String::new();
        let bytes = reader
            .read_line(&mut line)
            .map_err(|error| format!("failed to read {}: {error}", path.display()))?;
        if bytes == 0 {
            break;
        }
        // Do not consume a line that is still being written.
        if !line.ends_with('\n') {
            break;
        }
        next_offset += bytes as u64;
        if let Ok(value) = serde_json::from_str::<Value>(&line) {
            if string_at(&value, "type") == Some("user") {
                if let Some(content) = value
                    .get("message")
                    .and_then(|item| item.get("content"))
                {
                    let mut results = Vec::new();
                    collect_tool_results(Some(content), &mut results);
                    for (id, output, is_error) in results {
                        if !id.is_empty() {
                            tool_updates.push(ToolUpdate {
                                id,
                                output: Some(output),
                                is_error,
                            });
                        }
                    }
                }
            }
        }
        collector.push_line(&line);
    }

    Ok(TranscriptDelta {
        messages: collector.messages,
        tool_updates,
        next_offset,
        restarted: false,
        invalid_lines: collector.invalid_lines,
    })
}

pub fn read_messages_after(
    session_id: &str,
    offset: u64,
) -> Result<TranscriptDelta, String> {
    let path = find_session_file(session_id)?;
    read_messages_after_from_path(&path, offset)
}

pub fn read_messages_before(
    session_id: &str,
    before: u64,
    max_bytes: u64,
) -> Result<TranscriptPage, String> {
    let path = find_session_file(session_id)?;
    read_messages_before_from_path(&path, before, max_bytes)
}

pub fn read_messages_tail(session_id: &str) -> Result<TranscriptPage, String> {
    let path = find_session_file(session_id)?;
    let file_len = fs::metadata(&path).map(|value| value.len()).unwrap_or(0);
    read_messages_before_from_path(&path, file_len, 4 * 1024 * 1024)
}

/// Session ids are UUIDs. Reject `.`/`..`, separators and anything else that
/// could make `parent.join(id)` escape the project directory: a corrupt JSONL
/// file stem must never turn a delete into a recursive project/tree wipe.
fn is_safe_session_id(session_id: &str) -> bool {
    !session_id.is_empty()
        && session_id.len() <= 128
        && session_id != "."
        && session_id != ".."
        && session_id
            .chars()
            .all(|value| value.is_ascii_alphanumeric() || value == '-' || value == '_')
}

fn delete_session_files(path: &Path, session_id: &str) -> Result<(), String> {
    if !is_safe_session_id(session_id) {
        return Err(format!("refusing to delete unsafe session id: {session_id}"));
    }
    let parent = path
        .parent()
        .ok_or_else(|| format!("session path has no parent: {}", path.display()))?;
    let session_dir = parent.join(session_id);
    if session_dir == parent {
        return Err("refusing to delete the project directory".to_string());
    }

    std::fs::remove_file(path)
        .map_err(|error| format!("failed to delete {}: {error}", path.display()))?;
    if session_dir.is_dir() {
        std::fs::remove_dir_all(&session_dir).map_err(|error| {
            format!(
                "session file deleted, but failed to delete subagents {}: {error}",
                session_dir.display()
            )
        })?;
    }
    Ok(())
}

pub fn delete_session(session_id: &str) -> Result<String, String> {
    let path = find_session_file(session_id)?;
    delete_session_files(&path, session_id)?;
    Ok(path.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cost_tokens_and_tools_from_jsonl() {
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join("session-1.jsonl");
        let lines = [
            r#"{"type":"user","uuid":"u1","sessionId":"session-1","cwd":"/tmp/demo","gitBranch":"main","timestamp":"2026-11-06T10:00:00Z","message":{"role":"user","content":"build the thing"}}"#,
            r#"{"type":"assistant","uuid":"a1","timestamp":"2026-11-06T10:00:01Z","message":{"role":"assistant","model":"claude-sonnet-5-5","usage":{"input_tokens":10,"output_tokens":20,"cache_read_input_tokens":30,"cache_creation_input_tokens":40},"content":[{"type":"thinking","thinking":"I should inspect the directory."},{"type":"text","text":"working"},{"type":"tool_use","id":"tool-1","name":"Bash","input":{"command":"ls"}}]}}"#,
            r#"{"type":"user","uuid":"u2","timestamp":"2026-11-06T10:00:02Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tool-1","content":"file1\nfile2"}]}}"#,
            r#"{"type":"cost-state","totalCostUSD":1.5,"modelUsage":{"claude-sonnet-5-5":{"inputTokens":100,"outputTokens":200,"cacheReadInputTokens":300,"cacheCreationInputTokens":400,"costUSD":1.5}}}"#,
        ];
        fs::write(&path, format!("{}\n", lines.join("\n"))).expect("write fixture");

        let session = parse_session(&path).expect("parse session");
        assert_eq!(session.id, "session-1");
        assert_eq!(session.cost, 1.5);
        assert!(session.has_cost);
        assert_eq!(session.input_tokens, 100);
        assert_eq!(session.output_tokens, 200);
        assert_eq!(session.cache_read_tokens, 300);
        assert_eq!(session.cache_creation_tokens, 400);
        assert_eq!(session.tool_calls, 1);
        assert_eq!(session.tools[0].name, "Bash");

        let messages = read_messages_from_path(&path).expect("read messages");
        assert_eq!(messages.len(), 2);
        assert_eq!(
            messages[1].thinking.as_deref(),
            Some("I should inspect the directory.")
        );
        assert_eq!(messages[1].tools.len(), 1);
        assert_eq!(messages[1].tools[0].id, "tool-1");
        assert_eq!(
            messages[1].tools[0].output.as_deref(),
            Some("file1\nfile2")
        );
        let recent = read_recent_messages_from_path(&path, 1024 * 1024);
        assert_eq!(recent.len(), 2);
        assert_eq!(
            recent[1].tools[0].output.as_deref(),
            Some("file1\nfile2")
        );

        let first_page = read_messages_page_from_path(&path, 0, 1024 * 1024, 1)
            .expect("first page");
        assert_eq!(first_page.messages.len(), 1);
        assert!(!first_page.eof);
        assert_eq!(first_page.invalid_lines, 0);
        assert_eq!(first_page.start_offset, 0);
        assert!(!first_page.has_earlier);
        let second_page = read_messages_page_from_path(
            &path,
            first_page.next_offset,
            1024 * 1024,
            10,
        )
        .expect("second page");
        assert_eq!(second_page.messages.len(), 1);
        assert!(second_page.eof);
        assert_eq!(second_page.start_offset, first_page.next_offset);

        let boundary = read_messages_page_from_path(&path, 0, 1024 * 1024, 2)
            .expect("page through tool_use")
            .next_offset;
        let updates_page = read_messages_page_from_path(&path, boundary, 1024 * 1024, 10)
            .expect("page after tool_use");
        assert!(updates_page.messages.is_empty());
        assert_eq!(updates_page.tool_updates.len(), 1);
        assert_eq!(
            updates_page.tool_updates[0].output.as_deref(),
            Some("file1\nfile2")
        );
        assert!(second_page.has_earlier);

        let before_page =
            read_messages_before_from_path(&path, first_page.next_offset, 1024 * 1024)
                .expect("messages before");
        assert_eq!(before_page.messages.len(), 1);
        assert_eq!(before_page.messages[0].id, "u1");
        assert_eq!(before_page.start_offset, 0);
        assert!(!before_page.has_earlier);

        let file_len = fs::metadata(&path).expect("metadata").len();
        let tail_page = read_messages_before_from_path(&path, file_len, 1024 * 1024)
            .expect("tail page");
        assert_eq!(tail_page.messages.len(), 2);
        assert!(tail_page.eof);
        assert_eq!(tail_page.invalid_lines, 0);
        assert!(tail_page.messages[1].tools[0].output.is_some());

        fs::write(
            &path,
            format!("{}\nnot-json\n", lines.join("\n")),
        )
        .expect("append invalid line");
        let invalid_page = read_messages_page_from_path(&path, 0, 1024 * 1024, 10)
            .expect("invalid page");
        assert_eq!(invalid_page.invalid_lines, 1);

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn reads_only_new_complete_lines_after_offset() {
        use std::io::Write as _;
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-delta-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join("session-delta.jsonl");
        let head = [
            r#"{"type":"assistant","uuid":"a1","message":{"role":"assistant","content":[{"type":"text","text":"working"},{"type":"tool_use","id":"tool-1","name":"Bash","input":{"command":"ls"}}]}}"#,
            r#"{"type":"user","uuid":"u1","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tool-1","content":"file1"}]}}"#,
        ]
        .join("\n")
            + "\n";
        fs::write(&path, &head).expect("write fixture");
        let offset = fs::metadata(&path).expect("metadata").len();

        let partial = r#"{"type":"user","uuid":"u2","message":{"role":"user","content":"written next"}}"#;
        fs::write(&path, format!("{head}{partial}")).expect("append partial line");
        let delta = read_messages_after_from_path(&path, offset).expect("delta");
        assert!(delta.messages.is_empty());
        assert!(delta.tool_updates.is_empty());
        assert!(!delta.restarted);
        assert_eq!(
            delta.next_offset, offset,
            "a line without a trailing newline must wait for the next delta"
        );

        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("open append")
            .write_all(b"\n")
            .expect("finish line");
        let completed = read_messages_after_from_path(&path, delta.next_offset).expect("completed");
        assert_eq!(completed.messages.len(), 1);
        assert_eq!(completed.messages[0].id, "u2");
        assert_eq!(
            completed.next_offset,
            fs::metadata(&path).expect("metadata").len()
        );

        let restarted = read_messages_after_from_path(&path, completed.next_offset + 10)
            .expect("restarted");
        assert!(restarted.restarted);
        assert!(restarted.messages.is_empty());

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn cached_scan_reuses_unchanged_files() {
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-cache-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join("session-cache.jsonl");
        fs::write(
            &path,
            r#"{"type":"custom-title","customTitle":"original"}
{"type":"user","uuid":"u1","sessionId":"session-cache","cwd":"/tmp/demo","message":{"role":"user","content":"hello"}}"#,
        )
        .expect("write fixture");

        let first = parse_paths_delta(&[path.clone()], &[]).sessions;
        assert_eq!(first.len(), 1);
        let mut cached = first[0].clone();
        cached.title = "from-cache".to_string();

        let reused = parse_paths_delta(&[path.clone()], &[cached.clone()]).sessions;
        assert_eq!(reused[0].title, "from-cache");

        fs::write(
            &path,
            r#"{"type":"custom-title","customTitle":"changed-title"}
{"type":"user","uuid":"u1","sessionId":"session-cache","cwd":"/tmp/demo","message":{"role":"user","content":"hello again"}}
"#,
        )
        .expect("rewrite fixture");
        let reparsed = parse_paths_delta(&[path.clone()], &[cached]).sessions;
        assert_eq!(reparsed[0].title, "changed-title");

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn appends_use_incremental_search_range() {
        use std::io::Write as _;
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-append-index-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join("session-append.jsonl");
        fs::write(
            &path,
            r#"{"type":"user","uuid":"u1","sessionId":"append","cwd":"/tmp/demo","message":{"role":"user","content":"old needle"}}"#,
        )
        .expect("write fixture");
        let first = parse_paths_delta(&[path.clone()], &[]).sessions;
        assert_eq!(first[0].search_indexed_at, 0);
        assert!(first[0].search_messages.is_empty());
        assert!(!first[0].search_messages_full);
        let mut cached = first[0].clone();
        // Simulate a session whose lazy message index has been built.
        cached.search_indexed_at = 1;
        // Simulate a database from before schema v6; it must not force a
        // full reindex just to seed the hash.
        cached.content_hash = None;

        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("open append")
            .write_all(
                b"\n{\"type\":\"user\",\"uuid\":\"u2\",\"message\":{\"role\":\"user\",\"content\":\"fresh needle\"}}\n",
            )
            .expect("append");

        let second = parse_paths_delta(&[path.clone()], &[cached]).sessions;
        assert!(!second[0].search_messages_full);
        assert!(second[0]
            .search_messages
            .iter()
            .any(|message| message.text.contains("fresh needle")));
        assert!(second[0].content_hash.is_some());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn sampled_hash_detects_middle_rewrite_and_ignores_appends() {
        use std::io::Write as _;
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-hash-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join("session-hash.jsonl");
        fs::write(&path, vec![b'a'; 200 * 1024]).expect("write fixture");
        let limit = 200 * 1024;
        let before = sampled_content_hash(&path, limit).expect("hash before");
        assert_eq!(
            sampled_content_hash(&path, limit).as_deref(),
            Some(before.as_str())
        );

        let mut bytes = fs::read(&path).expect("read fixture");
        bytes[100_000] = b'b';
        fs::write(&path, &bytes).expect("rewrite middle");
        let after = sampled_content_hash(&path, limit).expect("hash after");
        assert_ne!(before, after);

        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("open append")
            .write_all(b"tail")
            .expect("append");
        assert_eq!(
            sampled_content_hash(&path, limit).as_deref(),
            Some(after.as_str())
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn read_first_session_messages_if_available() {
        if let Ok(delta) = scan_sessions_delta(&[]) {
            let sessions = delta.sessions;
            if let Some(session) = sessions.first() {
                let messages = read_messages(&session.id).expect("read session messages");
                println!(
                    "read {} messages from {}",
                    messages.len(),
                    session.title
                );
            }
        }
    }

    #[test]
    fn scan_local_sessions_if_available() {
        match scan_sessions_delta(&[]).map(|delta| delta.sessions) {
            Ok(sessions) => {
                println!("indexed {} local sessions", sessions.len());
                if let Some(session) = sessions.first() {
                    println!(
                        "first session: cost={} has_cost={} input={} output={} cache={} tools={}",
                        session.cost,
                        session.has_cost,
                        session.input_tokens,
                        session.output_tokens,
                        session.cache_read_tokens,
                        session.tool_calls
                    );
                }
                for session in sessions.iter().take(12) {
                    println!(
                        "  {} cost={} has_cost={} title={}",
                        &session.id[..8.min(session.id.len())],
                        session.cost,
                        session.has_cost,
                        session.title
                    );
                }
            }
            Err(error) => {
                println!("local scan unavailable: {error}");
            }
        }
    }
    #[test]
    fn page_reader_does_not_consume_a_partial_tail() {
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-page-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join("page.jsonl");
        let first = r#"{"type":"user","uuid":"u1","message":{"role":"user","content":"first"}}"#;
        let second = r#"{"type":"user","uuid":"u2","message":{"role":"user","content":"second"}}"#;
        let partial = &second[..24];
        fs::write(&path, format!("{first}\n{partial}")).expect("write partial tail");

        let page = read_messages_page_from_path(&path, 0, 1024 * 1024, 10)
            .expect("read page");
        assert_eq!(page.messages.len(), 1);
        assert_eq!(page.messages[0].text, "first");
        assert_eq!(page.next_offset, (first.len() + 1) as u64);
        assert!(!page.eof);

        fs::write(&path, format!("{first}\n{second}\n")).expect("complete tail");
        let next = read_messages_page_from_path(
            &path,
            page.next_offset,
            1024 * 1024,
            10,
        )
        .expect("read completed tail");
        assert_eq!(next.messages.len(), 1);
        assert_eq!(next.messages[0].text, "second");
        assert!(next.eof);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn search_indexes_messages_beyond_the_old_head_window() {
        use std::io::Write as _;
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-full-search-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join("session.jsonl");
        let mut file = File::create(&path).expect("create jsonl");
        writeln!(
            file,
            r#"{{"type":"user","uuid":"first","message":{{"role":"user","content":"opening message"}}}}"#
        )
        .unwrap();
        let padding = "x".repeat(1000);
        for index in 0..17_000 {
            writeln!(
                file,
                r#"{{"type":"progress","index":{index},"pad":"{padding}"}}"#
            )
            .unwrap();
        }
        writeln!(
            file,
            r#"{{"type":"user","uuid":"far","message":{{"role":"user","content":"farawayneedle in the middle"}}}}"#
        )
        .unwrap();
        file.flush().unwrap();
        drop(file);

        let rows = search_messages_for_path(&path);
        assert!(
            rows.iter().any(|row| row.text.contains("farawayneedle")),
            "expected full-file search index"
        );
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn rejects_unsafe_session_delete_ids() {
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-delete-unsafe-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("..jsonl");
        std::fs::write(&path, "{}").unwrap();

        assert!(!is_safe_session_id("."));
        assert!(!is_safe_session_id(".."));
        assert!(!is_safe_session_id("../victim"));
        assert!(delete_session_files(&path, "..").is_err());
        assert!(delete_session_files(&path, ".").is_err());
        assert!(path.exists(), "unsafe ids must not delete anything");
        assert!(dir.is_dir());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn deletes_session_file_and_subagent_directory() {
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-delete-safe-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let session_id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
        std::fs::create_dir_all(dir.join(session_id).join("subagents")).unwrap();
        let path = dir.join(format!("{session_id}.jsonl"));
        std::fs::write(&path, "{}").unwrap();

        delete_session_files(&path, session_id).unwrap();
        assert!(!path.exists());
        assert!(!dir.join(session_id).exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn tail_reader_expands_past_a_single_large_line() {
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-tail-large-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("large.jsonl");
        let payload = "x".repeat(8_000);
        let line = format!(
            r#"{{"type":"user","uuid":"big","message":{{"role":"user","content":"{payload}"}}}}"#
        );
        let earlier =
            r#"{"type":"user","uuid":"small","message":{"role":"user","content":"earlier"}}"#;
        std::fs::write(&path, format!("{earlier}\n{line}\n")).unwrap();
        let len = std::fs::metadata(&path).unwrap().len();

        let page = read_messages_before_from_path(&path, len, 1024).unwrap();
        assert!(
            page.messages.iter().any(|message| message.id == "big"),
            "expected the large final line to be read, got {} messages",
            page.messages.len()
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    #[ignore = "manual perf probe for large active JSONL indexing"]
    fn profile_large_session_scan() {
        let dir = std::env::temp_dir().join(format!(
            "claude-sessions-perf-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join("large.jsonl");
        let padding = "alpha beta gamma delta ".repeat(40);
        let mut body = String::new();
        for index in 0..18_000 {
            body.push_str(&format!(
                "{{\"type\":\"user\",\"sessionId\":\"large\",\"uuid\":\"u{index}\",\"timestamp\":\"2026-11-23T00:00:{:02}Z\",\"message\":{{\"role\":\"user\",\"content\":[{{\"type\":\"text\",\"text\":\"synthetic {index} {padding}\"}}]}}}}\n",
                index % 60
            ));
        }
        fs::write(&path, &body).expect("write fixture");
        drop(body);

        let started = std::time::Instant::now();
        let first = parse_session(&path).expect("parse head");
        eprintln!("parse_session head: {:?}", started.elapsed());

        let started = std::time::Instant::now();
        let rows = search_messages_for_path(&path);
        eprintln!(
            "search_messages_for_path full ({} rows): {:?}",
            rows.len(),
            started.elapsed()
        );

        let mut appended = String::new();
        for index in 0..200 {
            appended.push_str(&format!(
                "{{\"type\":\"user\",\"sessionId\":\"large\",\"uuid\":\"tail{index}\",\"timestamp\":\"2026-11-23T00:01:{:02}Z\",\"message\":{{\"role\":\"user\",\"content\":[{{\"type\":\"text\",\"text\":\"tail {index} {padding}\"}}]}}}}\n",
                index % 60
            ));
        }
        {
            use std::io::Write;
            let mut file = fs::OpenOptions::new()
                .append(true)
                .open(&path)
                .expect("open append");
            file.write_all(appended.as_bytes()).expect("append");
        }

        let started = std::time::Instant::now();
        let second = parse_session(&path).expect("parse tail");
        eprintln!("parse_session after append: {:?}", started.elapsed());

        let started = std::time::Instant::now();
        let delta = search_messages_for_path_from(
            &path,
            first.file_size.saturating_sub(SEARCH_INDEX_SEED_BYTES),
        );
        eprintln!(
            "search tail after append ({} rows): {:?}",
            delta.len(),
            started.elapsed()
        );
        assert!(second.file_size > first.file_size);
        std::fs::remove_dir_all(&dir).ok();
    }

}
