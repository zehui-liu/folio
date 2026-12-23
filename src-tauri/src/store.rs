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
use crate::indexer::{SearchMessage, SessionSummary, ToolCount};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Row};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

static TAG_COUNTER: AtomicU64 = AtomicU64::new(0);

const TAG_COLORS: [&str; 6] = ["t0", "t1", "t2", "t3", "t4", "t5"];

/// Keep lazy message indexes bounded. A user who searches hundreds of old
/// sessions should not grow the index without limit; the oldest indexed
/// sessions are evicted and rebuilt again if they are searched later.
const SEARCH_INDEX_MAX_SESSIONS: usize = 200;
const SEARCH_INDEX_RETENTION_DAYS: i64 = 365;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchIndexStatus {
    pub total: usize,
    pub indexed: usize,
    pub pending: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TagSummary {
    pub id: String,
    pub name: String,
    pub color: String,
    pub count: usize,
    pub created_at: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MessageSearchHit {
    pub session_id: String,
    pub message_id: String,
    pub role: String,
    pub snippet: String,
    pub timestamp: Option<String>,
    pub session_title: String,
    pub project: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionBranchLink {
    pub session_id: String,
    pub parent_id: String,
    pub source_message_id: Option<String>,
    pub kind: String,
    pub label: Option<String>,
    pub created_at: i64,
}

pub struct IndexStore {
    conn: Connection,
    /// The CJK/trigram backfill only has to repair a legacy or rebuilt index
    /// once per process. Running it after every incremental scan can rebuild
    /// all FTS rows and hold the writer lock for minutes.
    backfill_checked: bool,
}

fn message_snippet(text: &str, query: &str) -> String {
    let chars = text.chars().collect::<Vec<_>>();
    // Keep a 1:1 mapping between original and lowercased chars. `to_lowercase`
    // can expand one char into several (e.g. U+0130), which would shift every
    // index and make `chars[start..end]` panic when start > end.
    let lower = chars
        .iter()
        .map(|value| value.to_lowercase().next().unwrap_or(*value))
        .collect::<Vec<_>>();
    let needle = query
        .split_whitespace()
        .next()
        .unwrap_or(query)
        .chars()
        .map(|value| value.to_lowercase().next().unwrap_or(value))
        .collect::<Vec<_>>();
    let position = if needle.is_empty() || needle.len() > lower.len() {
        None
    } else {
        lower.windows(needle.len()).position(|window| window == needle.as_slice())
    };
    let Some(position) = position else {
        return chars.into_iter().take(220).collect();
    };
    let start = position.saturating_sub(60);
    let end = (position + needle.len() + 140)
        .min(chars.len())
        .max(start);
    let mut snippet = String::new();
    if start > 0 {
        snippet.push('…');
    }
    snippet.extend(chars[start..end].iter());
    if end < chars.len() {
        snippet.push('…');
    }
    snippet
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0)
}

fn fts_query(input: &str) -> String {
    input
        .split_whitespace()
        .map(|term| format!("\"{}\"*", term.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" ")
}

fn prefers_trigram(input: &str) -> bool {
    // FTS5's trigram tokenizer serves ASCII substrings too. Restricting it to
    // non-ASCII queries sent every mid-token ASCII search through a full-table
    // LIKE scan.
    input.chars().count() >= 3
}

fn is_cjk_char(character: char) -> bool {
    matches!(
        character as u32,
        0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x20000..=0x2FA1F
            | 0x3040..=0x309F
            | 0x30A0..=0x30FF
            | 0xAC00..=0xD7AF
    )
}

fn is_short_cjk_query(input: &str) -> bool {
    let trimmed = input.trim();
    let count = trimmed.chars().count();
    count >= 1 && count <= 2 && trimmed.chars().all(is_cjk_char)
}

fn cjk_tokens(text: &str) -> String {
    let mut tokens = String::with_capacity(text.len().saturating_mul(2));
    let mut last_was_space = true;
    for character in text.chars() {
        if is_cjk_char(character) {
            if !last_was_space {
                tokens.push(' ');
            }
            tokens.push(character);
            tokens.push(' ');
            last_was_space = true;
        } else {
            tokens.push(character);
            last_was_space = character.is_whitespace();
        }
    }
    tokens
}

fn cjk_phrase_query(input: &str) -> String {
    let tokens = input
        .trim()
        .chars()
        .filter(|character| is_cjk_char(*character))
        .map(|character| character.to_string())
        .collect::<Vec<_>>()
        .join(" ");
    format!("\"{}\"", tokens.replace('"', "\"\""))
}

fn like_pattern(input: &str) -> String {
    format!(
        "%{}%",
        input
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    )
}

fn sort_sessions(sessions: &mut [SessionSummary]) {
    sessions.sort_by(|left, right| {
        right
            .modified_at_ms
            .cmp(&left.modified_at_ms)
            .then_with(|| right.updated_at.cmp(&left.updated_at))
    });
}

fn row_to_session(row: &Row<'_>) -> rusqlite::Result<SessionSummary> {
    let tools_json: String = row.get("tools_json")?;
    Ok(SessionSummary {
        id: row.get("id")?,
        title: row.get("title")?,
        project: row.get("project")?,
        cwd: row.get("cwd")?,
        branch: row.get("branch")?,
        model: row.get("model")?,
        updated_at: row.get("updated_at")?,
        created_at: row.get("created_at")?,
        modified_at_ms: row.get::<_, i64>("modified_at_ms")? as u64,
        message_count: row.get::<_, i64>("message_count")? as usize,
        file_size: row.get::<_, i64>("file_size")? as u64,
        first_prompt: row.get("first_prompt")?,
        last_prompt: row.get("last_prompt")?,
        path: row.get("path")?,
        cost: row.get("cost")?,
        has_cost: row.get::<_, i64>("has_cost").unwrap_or(0) != 0,
        input_tokens: row.get::<_, i64>("input_tokens")? as u64,
        output_tokens: row.get::<_, i64>("output_tokens")? as u64,
        cache_read_tokens: row.get::<_, i64>("cache_read_tokens")? as u64,
        cache_creation_tokens: row.get::<_, i64>("cache_creation_tokens")? as u64,
        tool_calls: row.get::<_, i64>("tool_calls")? as usize,
        invalid_lines: 0,
        tools: serde_json::from_str::<Vec<ToolCount>>(&tools_json).unwrap_or_default(),
        tags: Vec::new(),
        search_indexed_at: row
            .get::<_, i64>("search_indexed_at")
            .unwrap_or(0)
            .max(0) as u64,
        search_messages: Vec::new(),
        search_messages_full: false,
        content_hash: row.get("content_hash").ok(),
    })
}

impl IndexStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("failed to create index directory: {error}"))?;
        }
        let conn = Connection::open(path)
            .map_err(|error| format!("failed to open SQLite index: {error}"))?;
        let store = Self { conn, backfill_checked: false };
        store.init()?;
        Ok(store)
    }

    /// Read-only connection used by WebView-facing queries. It can run while
    /// the writer is in a long WAL transaction instead of waiting behind the
    /// shared store mutex.
    pub fn open_readonly(path: impl AsRef<Path>) -> Result<Self, String> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|error| format!("failed to open read-only index: {error}"))?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(|error| format!("failed to configure read-only index: {error}"))?;
        conn.execute_batch("PRAGMA query_only = ON; PRAGMA foreign_keys = ON;")
            .map_err(|error| format!("failed to initialize read-only index: {error}"))?;
        Ok(Self { conn, backfill_checked: true })
    }

    /// Reclaim the WAL after a large index write. Readers can legitimately
    /// make this a no-op; the next write/restart retries it.
    pub fn checkpoint(&self) -> Result<(), String> {
        self.conn
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .map_err(|error| format!("failed to checkpoint index: {error}"))
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|error| format!("failed to open in-memory index: {error}"))?;
        let store = Self { conn, backfill_checked: false };
        store.init()?;
        Ok(store)
    }

    fn init(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                r#"
                PRAGMA journal_mode = WAL;
                PRAGMA synchronous = NORMAL;
                PRAGMA foreign_keys = ON;
                PRAGMA cache_size = -65536;
                PRAGMA mmap_size = 268435456;
                PRAGMA temp_store = MEMORY;
                PRAGMA wal_autocheckpoint = 1000;

                CREATE TABLE IF NOT EXISTS sessions (
                  id TEXT PRIMARY KEY,
                  title TEXT NOT NULL,
                  project TEXT NOT NULL,
                  cwd TEXT,
                  branch TEXT,
                  model TEXT,
                  updated_at TEXT,
                  created_at TEXT,
                  modified_at_ms INTEGER NOT NULL,
                  message_count INTEGER NOT NULL,
                  file_size INTEGER NOT NULL,
                  first_prompt TEXT,
                  last_prompt TEXT,
                  path TEXT NOT NULL,
                  cost REAL NOT NULL DEFAULT 0,
                  has_cost INTEGER NOT NULL DEFAULT 0,
                  input_tokens INTEGER NOT NULL DEFAULT 0,
                  output_tokens INTEGER NOT NULL DEFAULT 0,
                  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
                  cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
                  tool_calls INTEGER NOT NULL DEFAULT 0,
                  tools_json TEXT NOT NULL DEFAULT '[]',
                  content_hash TEXT,
                  search_indexed_at INTEGER NOT NULL DEFAULT 0
                );

                CREATE VIRTUAL TABLE IF NOT EXISTS sessions_fts USING fts5(
                  session_id UNINDEXED,
                  title,
                  project,
                  cwd,
                  first_prompt,
                  last_prompt
                );

                CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
                  session_id UNINDEXED,
                  message_id UNINDEXED,
                  role UNINDEXED,
                  timestamp UNINDEXED,
                  text
                );

                CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts_trigram USING fts5(
                  session_id UNINDEXED,
                  message_id UNINDEXED,
                  role UNINDEXED,
                  timestamp UNINDEXED,
                  text,
                  tokenize = 'trigram'
                );

                -- Pretokenized one-character CJK tokens allow exact 1-2 character
                -- phrase queries without a custom FTS5 tokenizer.
                CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts_cjk USING fts5(
                  session_id UNINDEXED,
                  message_id UNINDEXED,
                  role UNINDEXED,
                  timestamp UNINDEXED,
                  text UNINDEXED,
                  tokens,
                  tokenize = 'unicode61'
                );

                CREATE TABLE IF NOT EXISTS tags (
                  id TEXT PRIMARY KEY,
                  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                  color TEXT NOT NULL,
                  created_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS session_diagnostics (
                  session_id TEXT PRIMARY KEY,
                  invalid_lines INTEGER NOT NULL DEFAULT 0,
                  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS session_tags (
                  session_id TEXT NOT NULL,
                  tag_id TEXT NOT NULL,
                  PRIMARY KEY (session_id, tag_id),
                  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
                  FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS session_branches (
                  session_id TEXT PRIMARY KEY,
                  parent_id TEXT NOT NULL,
                  source_message_id TEXT,
                  kind TEXT NOT NULL DEFAULT 'fork',
                  label TEXT,
                  created_at INTEGER NOT NULL
                );

                -- App-local, immutable interaction mode. No foreign key: a new
                -- session can be assigned before its JSONL is indexed.
                CREATE TABLE IF NOT EXISTS session_modes (
                  session_id TEXT PRIMARY KEY,
                  mode TEXT NOT NULL CHECK(mode IN ('structured', 'native')),
                  created_at INTEGER NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_sessions_modified ON sessions(modified_at_ms DESC);
                CREATE INDEX IF NOT EXISTS idx_session_tags_tag ON session_tags(tag_id);
                CREATE INDEX IF NOT EXISTS idx_session_branches_parent ON session_branches(parent_id);
                "#,
            )
            .map_err(|error| format!("failed to initialize SQLite index: {error}"))?;
        self.migrate()
    }

    fn migrate(&self) -> Result<(), String> {
        let schema_version: i64 = self
            .conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(|error| format!("failed to read schema version: {error}"))?;
        let columns = {
            let mut statement = self
                .conn
                .prepare("PRAGMA table_info(sessions)")
                .map_err(|error| format!("failed to inspect sessions schema: {error}"))?;
            let rows = statement
                .query_map([], |row| row.get::<_, String>(1))
                .map_err(|error| format!("failed to read sessions schema: {error}"))?;
            rows.filter_map(Result::ok).collect::<HashSet<_>>()
        };

        if !columns.contains("has_cost") {
            self.conn
                .execute(
                    "ALTER TABLE sessions ADD COLUMN has_cost INTEGER NOT NULL DEFAULT 0",
                    [],
                )
                .map_err(|error| format!("failed to add has_cost column: {error}"))?;
        }
        if !columns.contains("content_hash") {
            self.conn
                .execute(
                    "ALTER TABLE sessions ADD COLUMN content_hash TEXT",
                    [],
                )
                .map_err(|error| format!("failed to add content_hash column: {error}"))?;
        }
        if !columns.contains("search_indexed_at") {
            self.conn
                .execute(
                    "ALTER TABLE sessions ADD COLUMN search_indexed_at INTEGER NOT NULL DEFAULT 0",
                    [],
                )
                .map_err(|error| format!("failed to add search_indexed_at column: {error}"))?;
        }

        if schema_version < 3 {
            // Force one re-index so cached summaries pick up new derived fields.
            self.conn
                .execute("UPDATE sessions SET modified_at_ms = 0", [])
                .map_err(|error| format!("failed to invalidate legacy index: {error}"))?;
        }
        if schema_version < 4 {
            // Message full-text rows did not exist before schema 4.
            self.conn
                .execute("UPDATE sessions SET modified_at_ms = 0", [])
                .map_err(|error| format!("failed to invalidate message index: {error}"))?;
        }
        if schema_version < 5 {
            // Diagnostics were added in schema 5; force one re-parse.
            self.conn
                .execute("UPDATE sessions SET modified_at_ms = 0", [])
                .map_err(|error| format!("failed to invalidate diagnostics: {error}"))?;
        }

        if schema_version < 9 {
            // Older builds eagerly indexed messages. Preserve real rows;
            // sessions with no rows (fresh/summary-only or a legacy database
            // whose FTS table was empty) stay unindexed and lazy-build.
            self.conn
                .execute(
                    "UPDATE sessions SET search_indexed_at = 1 WHERE id IN (SELECT DISTINCT session_id FROM messages_fts)",
                    [],
                )
                .map_err(|error| format!("failed to mark legacy search index: {error}"))?;
        }

        // v6 adds content_hash and the CJK FTS table. Both are populated
        // lazily, so do not invalidate every JSONL file just to migrate.
        // v7 adds session_branches (created by init above), which is app-local
        // metadata and never derived from the JSONL index.
        // v8 adds session_modes, also app-local and immutable per session.
        // v9 adds search_indexed_at for per-session lazy message indexing.
        self.conn
            .execute("PRAGMA user_version = 9", [])
            .map_err(|error| format!("failed to set schema version: {error}"))?;
        Ok(())
    }

    fn ensure_trigram_backfill(&self) -> Result<(), String> {
        let trigram_count: i64 = self
            .conn
            .query_row("SELECT count(*) FROM messages_fts_trigram", [], |row| {
                row.get(0)
            })
            .unwrap_or(0);
        let message_count: i64 = self
            .conn
            .query_row("SELECT count(*) FROM messages_fts", [], |row| row.get(0))
            .unwrap_or(0);
        if trigram_count != message_count && message_count > 0 {
            self.conn
                .execute("DELETE FROM messages_fts_trigram", [])
                .map_err(|error| format!("failed to reset trigram index: {error}"))?;
            self.conn
                .execute(
                    "INSERT INTO messages_fts_trigram (session_id, message_id, role, timestamp, text)
                     SELECT session_id, message_id, role, timestamp, text FROM messages_fts",
                    [],
                )
                .map_err(|error| format!("failed to backfill trigram index: {error}"))?;
        }
        Ok(())
    }

    fn ensure_cjk_backfill(&self) -> Result<(), String> {
        let message_count: i64 = self
            .conn
            .query_row("SELECT count(*) FROM messages_fts", [], |row| row.get(0))
            .unwrap_or(0);
        if message_count == 0 {
            return Ok(());
        }
        let cjk_count: i64 = self
            .conn
            .query_row("SELECT count(*) FROM messages_fts_cjk", [], |row| row.get(0))
            .unwrap_or(0);
        if cjk_count == message_count {
            return Ok(());
        }

        let transaction = self
            .conn
            .unchecked_transaction()
            .map_err(|error| format!("failed to start CJK backfill: {error}"))?;
        transaction
            .execute("DELETE FROM messages_fts_cjk", [])
            .map_err(|error| format!("failed to reset CJK index: {error}"))?;
        {
            let mut select = transaction
                .prepare(
                    "SELECT session_id, message_id, role, timestamp, text FROM messages_fts",
                )
                .map_err(|error| format!("failed to read message index: {error}"))?;
            let mut insert = transaction
                .prepare(
                    "INSERT INTO messages_fts_cjk (session_id, message_id, role, timestamp, text, tokens)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )
                .map_err(|error| format!("failed to prepare CJK backfill: {error}"))?;
            let mut rows = select
                .query([])
                .map_err(|error| format!("failed to scan message index: {error}"))?;
            while let Some(row) = rows
                .next()
                .map_err(|error| format!("failed to read message index row: {error}"))?
            {
                let session_id: String = row.get(0).map_err(|error| error.to_string())?;
                let message_id: String = row.get(1).map_err(|error| error.to_string())?;
                let role: String = row.get(2).map_err(|error| error.to_string())?;
                let timestamp: Option<String> = row.get(3).map_err(|error| error.to_string())?;
                let text: String = row.get(4).map_err(|error| error.to_string())?;
                insert
                    .execute(params![
                        session_id,
                        message_id,
                        role,
                        timestamp,
                        text,
                        cjk_tokens(&text)
                    ])
                    .map_err(|error| format!("failed to backfill CJK row: {error}"))?;
            }
        }
        transaction
            .commit()
            .map_err(|error| format!("failed to commit CJK backfill: {error}"))
    }

    pub fn replace_sessions(&mut self, sessions: &[SessionSummary]) -> Result<(), String> {
        let transaction = self
            .conn
            .transaction()
            .map_err(|error| format!("failed to start index transaction: {error}"))?;

        let incoming = sessions
            .iter()
            .map(|session| session.id.as_str())
            .collect::<HashSet<_>>();

        let existing = {
            let mut statement = transaction
                .prepare("SELECT id FROM sessions")
                .map_err(|error| format!("failed to read indexed sessions: {error}"))?;
            let rows = statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|error| format!("failed to query indexed sessions: {error}"))?;
            rows.filter_map(Result::ok).collect::<Vec<_>>()
        };

        for id in existing {
            if !incoming.contains(id.as_str()) {
                transaction
                    .execute("DELETE FROM sessions WHERE id = ?1", params![id])
                    .map_err(|error| format!("failed to remove stale session: {error}"))?;
            }
        }

        for session in sessions {
            let tools_json = serde_json::to_string(&session.tools)
                .map_err(|error| format!("failed to serialize tool counts: {error}"))?;
            transaction
                .execute(
                    r#"
                    INSERT INTO sessions (
                      id, title, project, cwd, branch, model, updated_at, created_at,
                      modified_at_ms, message_count, file_size, first_prompt, last_prompt,
                      path, cost, has_cost, input_tokens, output_tokens, cache_read_tokens,
                      cache_creation_tokens, tool_calls, tools_json, content_hash
                    ) VALUES (
                      ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                      ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23
                    )
                    ON CONFLICT(id) DO UPDATE SET
                      title = excluded.title,
                      project = excluded.project,
                      cwd = excluded.cwd,
                      branch = excluded.branch,
                      model = excluded.model,
                      updated_at = excluded.updated_at,
                      created_at = excluded.created_at,
                      modified_at_ms = excluded.modified_at_ms,
                      message_count = excluded.message_count,
                      file_size = excluded.file_size,
                      first_prompt = excluded.first_prompt,
                      last_prompt = excluded.last_prompt,
                      path = excluded.path,
                      cost = excluded.cost,
                      has_cost = excluded.has_cost,
                      input_tokens = excluded.input_tokens,
                      output_tokens = excluded.output_tokens,
                      cache_read_tokens = excluded.cache_read_tokens,
                      cache_creation_tokens = excluded.cache_creation_tokens,
                      tool_calls = excluded.tool_calls,
                      tools_json = excluded.tools_json,
                      content_hash = excluded.content_hash
                    "#,
                    params![
                        session.id,
                        session.title,
                        session.project,
                        session.cwd,
                        session.branch,
                        session.model,
                        session.updated_at,
                        session.created_at,
                        session.modified_at_ms as i64,
                        session.message_count as i64,
                        session.file_size as i64,
                        session.first_prompt,
                        session.last_prompt,
                        session.path,
                        session.cost,
                        session.has_cost as i64,
                        session.input_tokens as i64,
                        session.output_tokens as i64,
                        session.cache_read_tokens as i64,
                        session.cache_creation_tokens as i64,
                        session.tool_calls as i64,
                        tools_json,
                        session.content_hash,
                    ],
                )
                .map_err(|error| format!("failed to index session {}: {error}", session.id))?;
        }

        transaction
            .execute("DELETE FROM sessions_fts", [])
            .map_err(|error| format!("failed to clear search index: {error}"))?;
        transaction
            .execute("DELETE FROM messages_fts", [])
            .map_err(|error| format!("failed to clear message search index: {error}"))?;
        transaction
            .execute("DELETE FROM messages_fts_trigram", [])
            .map_err(|error| format!("failed to clear trigram search index: {error}"))?;
        transaction
            .execute("DELETE FROM messages_fts_cjk", [])
            .map_err(|error| format!("failed to clear CJK search index: {error}"))?;
        transaction
            .execute("DELETE FROM session_diagnostics", [])
            .map_err(|error| format!("failed to clear diagnostics: {error}"))?;
        for session in sessions {
            transaction
                .execute(
                    "INSERT INTO sessions_fts (session_id, title, project, cwd, first_prompt, last_prompt) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        session.id,
                        session.title,
                        session.project,
                        session.cwd,
                        session.first_prompt,
                        session.last_prompt,
                    ],
                )
                .map_err(|error| format!("failed to update search index: {error}"))?;
            if session.search_indexed_at > 0 {
                for message in &session.search_messages {
                transaction
                    .execute(
                        "INSERT INTO messages_fts (session_id, message_id, role, timestamp, text) VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![session.id, message.id, message.role, message.timestamp, message.text],
                    )
                    .map_err(|error| format!("failed to index message search row: {error}"))?;
                transaction
                    .execute(
                        "INSERT INTO messages_fts_trigram (session_id, message_id, role, timestamp, text) VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![session.id, message.id, message.role, message.timestamp, message.text],
                    )
                    .map_err(|error| format!("failed to index trigram search row: {error}"))?;
                transaction
                    .execute(
                        "INSERT INTO messages_fts_cjk (session_id, message_id, role, timestamp, text, tokens) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![session.id, message.id, message.role, message.timestamp, message.text, cjk_tokens(&message.text)],
                    )
                    .map_err(|error| format!("failed to index CJK search row: {error}"))?;
                }
            }
            transaction
                .execute(
                    "INSERT INTO session_diagnostics (session_id, invalid_lines) VALUES (?1, ?2)",
                    params![session.id, session.invalid_lines as i64],
                )
                .map_err(|error| format!("failed to index diagnostics: {error}"))?;
        }

        transaction
            .commit()
            .map_err(|error| format!("failed to commit index: {error}"))?;
        let indexed_at = now_ms();
        for session in sessions {
            self.conn
                .execute(
                    "UPDATE sessions SET search_indexed_at = ?1 WHERE id = ?2",
                    params![
                        if session.search_indexed_at > 0 {
                            indexed_at
                        } else {
                            0
                        },
                        session.id
                    ],
                )
                .map_err(|error| format!("failed to update search index flag: {error}"))?;
        }
        if !self.backfill_checked {
            self.ensure_trigram_backfill()?;
            self.ensure_cjk_backfill()?;
            self.backfill_checked = true;
        }
        Ok(())
    }

    pub fn apply_scan(
        &mut self,
        changed: &[SessionSummary],
        removed: &[String],
    ) -> Result<(), String> {
        if changed.is_empty() && removed.is_empty() {
            return Ok(());
        }

        let transaction = self
            .conn
            .transaction()
            .map_err(|error| format!("failed to start incremental index transaction: {error}"))?;

        for id in removed {
            transaction
                .execute("DELETE FROM sessions WHERE id = ?1", params![id])
                .map_err(|error| format!("failed to remove stale session: {error}"))?;
            transaction
                .execute("DELETE FROM sessions_fts WHERE session_id = ?1", params![id])
                .map_err(|error| format!("failed to remove stale search row: {error}"))?;
            transaction
                .execute("DELETE FROM messages_fts WHERE session_id = ?1", params![id])
                .map_err(|error| format!("failed to remove stale message search rows: {error}"))?;
            transaction
                .execute(
                    "DELETE FROM messages_fts_trigram WHERE session_id = ?1",
                    params![id],
                )
                .map_err(|error| format!("failed to remove stale trigram rows: {error}"))?;
            transaction
                .execute(
                    "DELETE FROM messages_fts_cjk WHERE session_id = ?1",
                    params![id],
                )
                .map_err(|error| format!("failed to remove stale CJK rows: {error}"))?;
            transaction
                .execute("DELETE FROM session_diagnostics WHERE session_id = ?1", params![id])
                .map_err(|error| format!("failed to remove stale diagnostics: {error}"))?;
        }

        for session in changed {
            let tools_json = serde_json::to_string(&session.tools)
                .map_err(|error| format!("failed to serialize tool counts: {error}"))?;
            transaction
                .execute(
                    r#"
                    INSERT INTO sessions (
                      id, title, project, cwd, branch, model, updated_at, created_at,
                      modified_at_ms, message_count, file_size, first_prompt, last_prompt,
                      path, cost, has_cost, input_tokens, output_tokens, cache_read_tokens,
                      cache_creation_tokens, tool_calls, tools_json, content_hash
                    ) VALUES (
                      ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                      ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23
                    )
                    ON CONFLICT(id) DO UPDATE SET
                      title = excluded.title,
                      project = excluded.project,
                      cwd = excluded.cwd,
                      branch = excluded.branch,
                      model = excluded.model,
                      updated_at = excluded.updated_at,
                      created_at = excluded.created_at,
                      modified_at_ms = excluded.modified_at_ms,
                      message_count = excluded.message_count,
                      file_size = excluded.file_size,
                      first_prompt = excluded.first_prompt,
                      last_prompt = excluded.last_prompt,
                      path = excluded.path,
                      cost = excluded.cost,
                      has_cost = excluded.has_cost,
                      input_tokens = excluded.input_tokens,
                      output_tokens = excluded.output_tokens,
                      cache_read_tokens = excluded.cache_read_tokens,
                      cache_creation_tokens = excluded.cache_creation_tokens,
                      tool_calls = excluded.tool_calls,
                      tools_json = excluded.tools_json,
                      content_hash = excluded.content_hash
                    "#,
                    params![
                        session.id,
                        session.title,
                        session.project,
                        session.cwd,
                        session.branch,
                        session.model,
                        session.updated_at,
                        session.created_at,
                        session.modified_at_ms as i64,
                        session.message_count as i64,
                        session.file_size as i64,
                        session.first_prompt,
                        session.last_prompt,
                        session.path,
                        session.cost,
                        session.has_cost as i64,
                        session.input_tokens as i64,
                        session.output_tokens as i64,
                        session.cache_read_tokens as i64,
                        session.cache_creation_tokens as i64,
                        session.tool_calls as i64,
                        tools_json,
                        session.content_hash,
                    ],
                )
                .map_err(|error| format!("failed to update session {}: {error}", session.id))?;

            transaction
                .execute(
                    "DELETE FROM sessions_fts WHERE session_id = ?1",
                    params![session.id],
                )
                .map_err(|error| format!("failed to clear session search row: {error}"))?;
            transaction
                .execute(
                    "INSERT INTO sessions_fts (session_id, title, project, cwd, first_prompt, last_prompt) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        session.id,
                        session.title,
                        session.project,
                        session.cwd,
                        session.first_prompt,
                        session.last_prompt,
                    ],
                )
                .map_err(|error| format!("failed to update session search row: {error}"))?;
            // FTS5's UNINDEXED columns are not searchable. Deleting a row with
            // `WHERE session_id = ? AND message_id = ?` therefore scans every
            // indexed message, making a 20k-message apply quadratic: minutes of
            // CPU while the writer lock is held, which is what froze the app.
            // A full refresh already clears the session in one scan; for tail
            // appends, only genuinely replaced IDs need that slow delete.
            if session.search_indexed_at == 0 {
                transaction
                    .execute(
                        "INSERT INTO session_diagnostics (session_id, invalid_lines) VALUES (?1, ?2) ON CONFLICT(session_id) DO UPDATE SET invalid_lines = excluded.invalid_lines",
                        params![session.id, session.invalid_lines as i64],
                    )
                    .map_err(|error| format!("failed to index diagnostics: {error}"))?;
                continue;
            }
            let existing_ids: HashSet<String> = if session.search_messages_full {
                transaction
                    .execute(
                        "DELETE FROM messages_fts WHERE session_id = ?1",
                        params![session.id],
                    )
                    .map_err(|error| format!("failed to clear message search rows: {error}"))?;
                transaction
                    .execute(
                        "DELETE FROM messages_fts_trigram WHERE session_id = ?1",
                        params![session.id],
                    )
                    .map_err(|error| format!("failed to clear trigram search rows: {error}"))?;
                transaction
                    .execute(
                        "DELETE FROM messages_fts_cjk WHERE session_id = ?1",
                        params![session.id],
                    )
                    .map_err(|error| format!("failed to clear CJK search rows: {error}"))?;
                HashSet::new()
            } else {
                let mut statement = transaction
                    .prepare("SELECT message_id FROM messages_fts WHERE session_id = ?1")
                    .map_err(|error| format!("failed to read indexed message IDs: {error}"))?;
                let rows = statement
                    .query_map(params![session.id], |row| row.get::<_, String>(0))
                    .map_err(|error| format!("failed to query indexed message IDs: {error}"))?;
                rows.filter_map(Result::ok).collect()
            };
            // The tail window intentionally overlaps the previous checkpoint so
            // a tool result can attach to its call. Keep one row per message.
            let mut latest: HashMap<&str, &crate::indexer::SearchMessage> = HashMap::new();
            for message in &session.search_messages {
                latest.insert(message.id.as_str(), message);
            }
            let replaced_ids = latest
                .keys()
                .copied()
                .filter(|id| existing_ids.contains(*id))
                .collect::<Vec<_>>();
            if !replaced_ids.is_empty() {
                // Deleting by message_id one at a time makes SQLite rescan the
                // whole UNINDEXED FTS column per row. Put the overlap in a temp
                // table so each FTS table is scanned once for the whole batch.
                transaction
                    .execute_batch(
                        "CREATE TEMP TABLE IF NOT EXISTS search_replace_ids (id TEXT PRIMARY KEY);
                         DELETE FROM search_replace_ids;",
                    )
                    .map_err(|error| format!("failed to prepare replacement IDs: {error}"))?;
                {
                    let mut insert = transaction
                        .prepare("INSERT OR IGNORE INTO search_replace_ids (id) VALUES (?1)")
                        .map_err(|error| format!("failed to prepare replacement insert: {error}"))?;
                    for id in &replaced_ids {
                        insert
                            .execute(params![id])
                            .map_err(|error| format!("failed to store replacement ID: {error}"))?;
                    }
                }
                for table in ["messages_fts", "messages_fts_trigram", "messages_fts_cjk"] {
                    transaction
                        .execute(
                            &format!(
                                "DELETE FROM {table} WHERE session_id = ?1 AND message_id IN (SELECT id FROM search_replace_ids)"
                            ),
                            params![session.id],
                        )
                        .map_err(|error| format!("failed to replace {table} rows: {error}"))?;
                }
            }
            for message in latest.into_values() {
                transaction
                    .execute(
                        "INSERT INTO messages_fts (session_id, message_id, role, timestamp, text) VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![session.id, message.id, message.role, message.timestamp, message.text],
                    )
                    .map_err(|error| format!("failed to index message search row: {error}"))?;
                transaction
                    .execute(
                        "INSERT INTO messages_fts_trigram (session_id, message_id, role, timestamp, text) VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![session.id, message.id, message.role, message.timestamp, message.text],
                    )
                    .map_err(|error| format!("failed to index trigram search row: {error}"))?;
                transaction
                    .execute(
                        "INSERT INTO messages_fts_cjk (session_id, message_id, role, timestamp, text, tokens) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![session.id, message.id, message.role, message.timestamp, message.text, cjk_tokens(&message.text)],
                    )
                    .map_err(|error| format!("failed to index CJK search row: {error}"))?;
            }
            transaction
                .execute(
                    "INSERT INTO session_diagnostics (session_id, invalid_lines) VALUES (?1, ?2) ON CONFLICT(session_id) DO UPDATE SET invalid_lines = excluded.invalid_lines",
                    params![session.id, session.invalid_lines as i64],
                )
                .map_err(|error| format!("failed to index diagnostics: {error}"))?;
        }

        transaction
            .commit()
            .map_err(|error| format!("failed to commit incremental index: {error}"))?;
        if !self.backfill_checked {
            self.ensure_trigram_backfill()?;
            self.ensure_cjk_backfill()?;
            self.backfill_checked = true;
        }
        Ok(())
    }

    /// Build (or rebuild) the complete message search rows for one session.
    /// Used by the lazy search path; summary rows stay untouched so a file
    /// changing during indexing cannot roll back the session metadata.
    pub fn apply_search_index(
        &mut self,
        session_id: &str,
        messages: &[SearchMessage],
    ) -> Result<(), String> {
        let transaction = self
            .conn
            .transaction()
            .map_err(|error| format!("failed to start search index transaction: {error}"))?;
        for table in ["messages_fts", "messages_fts_trigram", "messages_fts_cjk"] {
            transaction
                .execute(
                    &format!("DELETE FROM {table} WHERE session_id = ?1"),
                    params![session_id],
                )
                .map_err(|error| format!("failed to clear {table}: {error}"))?;
        }

        let mut latest: HashMap<&str, &SearchMessage> = HashMap::new();
        for message in messages {
            latest.insert(message.id.as_str(), message);
        }
        for message in latest.into_values() {
            transaction
                .execute(
                    "INSERT INTO messages_fts (session_id, message_id, role, timestamp, text) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![session_id, message.id, message.role, message.timestamp, message.text],
                )
                .map_err(|error| format!("failed to index message search row: {error}"))?;
            transaction
                .execute(
                    "INSERT INTO messages_fts_trigram (session_id, message_id, role, timestamp, text) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![session_id, message.id, message.role, message.timestamp, message.text],
                )
                .map_err(|error| format!("failed to index trigram search row: {error}"))?;
            transaction
                .execute(
                    "INSERT INTO messages_fts_cjk (session_id, message_id, role, timestamp, text, tokens) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![session_id, message.id, message.role, message.timestamp, message.text, cjk_tokens(&message.text)],
                )
                .map_err(|error| format!("failed to index CJK search row: {error}"))?;
        }
        transaction
            .execute(
                "UPDATE sessions SET search_indexed_at = ?1 WHERE id = ?2",
                params![now_ms(), session_id],
            )
            .map_err(|error| format!("failed to mark search index: {error}"))?;
        transaction
            .commit()
            .map_err(|error| format!("failed to commit search index: {error}"))
    }

    pub fn search_index_status(&self) -> Result<SearchIndexStatus, String> {
        let total: i64 = self
            .conn
            .query_row("SELECT count(*) FROM sessions", [], |row| row.get(0))
            .map_err(|error| format!("failed to count sessions: {error}"))?;
        let indexed: i64 = self
            .conn
            .query_row(
                "SELECT count(*) FROM sessions WHERE search_indexed_at > 0",
                [],
                |row| row.get(0),
            )
            .map_err(|error| format!("failed to count indexed sessions: {error}"))?;
        let total = total.max(0) as usize;
        let indexed = indexed.clamp(0, total as i64) as usize;
        Ok(SearchIndexStatus {
            total,
            indexed,
            pending: total.saturating_sub(indexed),
        })
    }

    pub fn clear_search_index(&mut self) -> Result<usize, String> {
        let transaction = self
            .conn
            .transaction()
            .map_err(|error| format!("failed to start search index clear: {error}"))?;
        let indexed: i64 = transaction
            .query_row(
                "SELECT count(*) FROM sessions WHERE search_indexed_at > 0",
                [],
                |row| row.get(0),
            )
            .map_err(|error| format!("failed to count indexed sessions: {error}"))?;
        for table in ["messages_fts", "messages_fts_trigram", "messages_fts_cjk"] {
            transaction
                .execute(&format!("DELETE FROM {table}"), [])
                .map_err(|error| format!("failed to clear {table}: {error}"))?;
        }
        transaction
            .execute("UPDATE sessions SET search_indexed_at = 0", [])
            .map_err(|error| format!("failed to reset search index flags: {error}"))?;
        transaction
            .commit()
            .map_err(|error| format!("failed to commit search index clear: {error}"))?;
        Ok(indexed.max(0) as usize)
    }

    pub fn evict_search_indexes(&mut self) -> Result<usize, String> {
        self.evict_search_indexes_with(SEARCH_INDEX_MAX_SESSIONS, SEARCH_INDEX_RETENTION_DAYS)
    }

    fn evict_search_indexes_with(
        &mut self,
        max_sessions: usize,
        retention_days: i64,
    ) -> Result<usize, String> {
        let mut evict = HashSet::new();
        let cutoff = now_ms().saturating_sub(retention_days.max(0) * 86_400_000);
        {
            let mut statement = self
                .conn
                .prepare(
                    "SELECT id FROM sessions WHERE search_indexed_at > 0 AND modified_at_ms < ?1",
                )
                .map_err(|error| format!("failed to prepare search index retention: {error}"))?;
            let rows = statement
                .query_map(params![cutoff], |row| row.get::<_, String>(0))
                .map_err(|error| format!("failed to read search index retention: {error}"))?;
            for id in rows.filter_map(Result::ok) {
                evict.insert(id);
            }
        }
        let indexed: i64 = self
            .conn
            .query_row(
                "SELECT count(*) FROM sessions WHERE search_indexed_at > 0",
                [],
                |row| row.get(0),
            )
            .map_err(|error| format!("failed to count indexed sessions: {error}"))?;
        let excess = (indexed.max(0) as usize).saturating_sub(max_sessions);
        if excess > 0 {
            let mut statement = self
                .conn
                .prepare(
                    "SELECT id FROM sessions WHERE search_indexed_at > 0 ORDER BY search_indexed_at ASC, modified_at_ms ASC LIMIT ?1",
                )
                .map_err(|error| format!("failed to prepare search index eviction: {error}"))?;
            let rows = statement
                .query_map(params![excess as i64], |row| row.get::<_, String>(0))
                .map_err(|error| format!("failed to read search index eviction: {error}"))?;
            for id in rows.filter_map(Result::ok) {
                evict.insert(id);
            }
        }
        if evict.is_empty() {
            return Ok(0);
        }

        let transaction = self
            .conn
            .transaction()
            .map_err(|error| format!("failed to start search index eviction: {error}"))?;
        for id in &evict {
            for table in ["messages_fts", "messages_fts_trigram", "messages_fts_cjk"] {
                transaction
                    .execute(
                        &format!("DELETE FROM {table} WHERE session_id = ?1"),
                        params![id],
                    )
                    .map_err(|error| format!("failed to evict {table}: {error}"))?;
            }
            transaction
                .execute(
                    "UPDATE sessions SET search_indexed_at = 0 WHERE id = ?1",
                    params![id],
                )
                .map_err(|error| format!("failed to reset evicted search index: {error}"))?;
        }
        transaction
            .commit()
            .map_err(|error| format!("failed to commit search index eviction: {error}"))?;
        Ok(evict.len())
    }

    pub fn backup(&self, target: &Path) -> Result<(), String> {
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("failed to create backup directory: {error}"))?;
        }
        if target.exists() {
            std::fs::remove_file(target)
                .map_err(|error| format!("failed to replace backup: {error}"))?;
        }
        let escaped = target.to_string_lossy().replace('\'', "''");
        self.conn
            .execute_batch(&format!("VACUUM INTO '{}'", escaped))
            .map_err(|error| format!("failed to back up index: {error}"))
    }

    pub fn list_sessions(&self, search: Option<&str>) -> Result<Vec<SessionSummary>, String> {
        let query = search.unwrap_or("").trim();
        let mut sessions = if query.is_empty() {
            let mut statement = self
                .conn
                .prepare(
                    "SELECT * FROM sessions ORDER BY modified_at_ms DESC, updated_at DESC",
                )
                .map_err(|error| format!("failed to prepare session query: {error}"))?;
            let rows = statement
                .query_map([], row_to_session)
                .map_err(|error| format!("failed to query sessions: {error}"))?;
            rows.filter_map(Result::ok).collect::<Vec<_>>()
        } else {
            let fts = fts_query(query);
            let mut statement = self
                .conn
                .prepare(
                    "SELECT * FROM sessions WHERE id IN (SELECT session_id FROM sessions_fts WHERE sessions_fts MATCH ?1) ORDER BY modified_at_ms DESC, updated_at DESC",
                )
                .map_err(|error| format!("failed to prepare search query: {error}"))?;
            let found = match statement.query_map(params![fts], row_to_session) {
                Ok(rows) => rows.filter_map(Result::ok).collect::<Vec<_>>(),
                Err(_) => self.list_sessions_like(query)?,
            };
            found
        };

        if !query.is_empty() {
            let mut seen = sessions
                .iter()
                .map(|session| session.id.clone())
                .collect::<HashSet<_>>();
            for session in self.list_sessions_by_tag(query)? {
                if seen.insert(session.id.clone()) {
                    sessions.push(session);
                }
            }
            sort_sessions(&mut sessions);
        }

        let tag_map = self.session_tag_map()?;
        let diagnostics = self.diagnostic_map()?;
        for session in &mut sessions {
            if let Some(names) = tag_map.get(&session.id) {
                session.tags = names.clone();
            }
            session.invalid_lines = diagnostics.get(&session.id).copied().unwrap_or(0);
        }
        Ok(sessions)
    }

    pub fn search_messages(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<MessageSearchHit>, String> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let limit = limit.clamp(1, 100) as i64;
        if prefers_trigram(query) {
            let trigram = format!("\"{}\"", query.replace('"', "\"\""));
            if let Ok(mut statement) = self.conn.prepare(
                r#"
                SELECT m.session_id, m.message_id, m.role, m.timestamp, m.text,
                       s.title, s.project
                FROM messages_fts_trigram m
                JOIN sessions s ON s.id = m.session_id
                WHERE messages_fts_trigram MATCH ?1
                ORDER BY rank
                LIMIT ?2
                "#,
            ) {
                if let Ok(rows) = statement.query_map(params![trigram, limit], |row| {
                    let text: String = row.get("text")?;
                    Ok(MessageSearchHit {
                        session_id: row.get("session_id")?,
                        message_id: row.get("message_id")?,
                        role: row.get("role")?,
                        snippet: message_snippet(&text, query),
                        timestamp: row.get("timestamp")?,
                        session_title: row.get("title")?,
                        project: row.get("project")?,
                    })
                }) {
                    let hits = rows.filter_map(Result::ok).collect::<Vec<_>>();
                    if !hits.is_empty() {
                        return Ok(hits);
                    }
                }
            }
        }
        if is_short_cjk_query(query) {
            let phrase = cjk_phrase_query(query);
            if let Ok(mut statement) = self.conn.prepare(
                r#"
                SELECT m.session_id, m.message_id, m.role, m.timestamp, m.text,
                       s.title, s.project
                FROM messages_fts_cjk m
                JOIN sessions s ON s.id = m.session_id
                WHERE messages_fts_cjk MATCH ?1
                ORDER BY rank, s.modified_at_ms DESC
                LIMIT ?2
                "#,
            ) {
                if let Ok(rows) = statement.query_map(params![phrase, limit], |row| {
                    let text: String = row.get("text")?;
                    Ok(MessageSearchHit {
                        session_id: row.get("session_id")?,
                        message_id: row.get("message_id")?,
                        role: row.get("role")?,
                        snippet: message_snippet(&text, query),
                        timestamp: row.get("timestamp")?,
                        session_title: row.get("title")?,
                        project: row.get("project")?,
                    })
                }) {
                    let hits = rows.filter_map(Result::ok).collect::<Vec<_>>();
                    if !hits.is_empty() {
                        return Ok(hits);
                    }
                }
            }
        }
        let mut statement = self
            .conn
            .prepare(
                r#"
                SELECT m.session_id, m.message_id, m.role, m.timestamp, m.text,
                       s.title, s.project
                FROM messages_fts m
                JOIN sessions s ON s.id = m.session_id
                WHERE messages_fts MATCH ?1
                ORDER BY rank
                LIMIT ?2
                "#,
            )
            .map_err(|error| format!("failed to prepare message search: {error}"))?;
        let fts = fts_query(query);
        let rows = statement.query_map(params![fts, limit], |row| {
            let text: String = row.get("text")?;
            Ok(MessageSearchHit {
                session_id: row.get("session_id")?,
                message_id: row.get("message_id")?,
                role: row.get("role")?,
                snippet: message_snippet(&text, query),
                timestamp: row.get("timestamp")?,
                session_title: row.get("title")?,
                project: row.get("project")?,
            })
        });
        if let Ok(rows) = rows {
            let hits = rows.filter_map(Result::ok).collect::<Vec<_>>();
            if !hits.is_empty() {
                return Ok(hits);
            }
        }

        // The 1-2 character CJK and trigram indexes cannot serve every short
        // query. Do not fall through to an unbounded LIKE scan for those; the
        // FTS/CJK hits above are the useful result set.
        if query.chars().count() < 3 {
            return Ok(Vec::new());
        }

        // Mixed or unsegmented queries that the indexes cannot serve still use
        // a bounded substring scan as the last resort.
        let pattern = like_pattern(query);
        let mut statement = self
            .conn
            .prepare(
                r#"
                SELECT m.session_id, m.message_id, m.role, m.timestamp, m.text,
                       s.title, s.project
                FROM messages_fts m
                JOIN sessions s ON s.id = m.session_id
                WHERE m.text LIKE ?1 ESCAPE '\'
                ORDER BY s.modified_at_ms DESC
                LIMIT ?2
                "#,
            )
            .map_err(|error| format!("failed to prepare message substring search: {error}"))?;
        let rows = statement
            .query_map(params![pattern, limit], |row| {
                let text: String = row.get("text")?;
                Ok(MessageSearchHit {
                    session_id: row.get("session_id")?,
                    message_id: row.get("message_id")?,
                    role: row.get("role")?,
                    snippet: message_snippet(&text, query),
                    timestamp: row.get("timestamp")?,
                    session_title: row.get("title")?,
                    project: row.get("project")?,
                })
            })
            .map_err(|error| format!("failed to search message text: {error}"))?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    fn list_sessions_like(&self, query: &str) -> Result<Vec<SessionSummary>, String> {
        let pattern = like_pattern(query);
        let mut statement = self
            .conn
            .prepare(
                r#"
                SELECT * FROM sessions
                WHERE title LIKE ?1 ESCAPE '\'
                   OR project LIKE ?1 ESCAPE '\'
                   OR cwd LIKE ?1 ESCAPE '\'
                   OR first_prompt LIKE ?1 ESCAPE '\'
                   OR last_prompt LIKE ?1 ESCAPE '\'
                ORDER BY modified_at_ms DESC, updated_at DESC
                "#,
            )
            .map_err(|error| format!("failed to prepare fallback search: {error}"))?;
        let rows = statement
            .query_map(params![pattern], row_to_session)
            .map_err(|error| format!("failed to run fallback search: {error}"))?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    fn list_sessions_by_tag(&self, query: &str) -> Result<Vec<SessionSummary>, String> {
        let pattern = like_pattern(query);
        let mut statement = self
            .conn
            .prepare(
                r#"
                SELECT * FROM sessions
                WHERE id IN (
                  SELECT st.session_id
                  FROM session_tags st
                  JOIN tags t ON t.id = st.tag_id
                  WHERE t.name LIKE ?1 ESCAPE '\'
                )
                ORDER BY modified_at_ms DESC, updated_at DESC
                "#,
            )
            .map_err(|error| format!("failed to prepare tag search: {error}"))?;
        let rows = statement
            .query_map(params![pattern], row_to_session)
            .map_err(|error| format!("failed to run tag search: {error}"))?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    fn diagnostic_map(&self) -> Result<HashMap<String, usize>, String> {
        let mut statement = self
            .conn
            .prepare("SELECT session_id, invalid_lines FROM session_diagnostics")
            .map_err(|error| format!("failed to prepare diagnostics query: {error}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? as usize))
            })
            .map_err(|error| format!("failed to query diagnostics: {error}"))?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    fn session_tag_map(&self) -> Result<HashMap<String, Vec<String>>, String> {
        let mut statement = self
            .conn
            .prepare(
                "SELECT st.session_id, t.name FROM session_tags st JOIN tags t ON t.id = st.tag_id ORDER BY t.name COLLATE NOCASE",
            )
            .map_err(|error| format!("failed to prepare session tags: {error}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| format!("failed to query session tags: {error}"))?;

        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        for row in rows.filter_map(Result::ok) {
            map.entry(row.0).or_default().push(row.1);
        }
        Ok(map)
    }

    pub fn record_session_branch(
        &self,
        session_id: &str,
        parent_id: &str,
        source_message_id: Option<&str>,
        kind: &str,
        label: Option<&str>,
    ) -> Result<(), String> {
        let session_id = session_id.trim();
        let parent_id = parent_id.trim();
        if session_id.is_empty() || parent_id.is_empty() {
            return Err("branch session and parent ids cannot be empty".to_string());
        }
        if session_id == parent_id {
            return Err("a session cannot be its own branch parent".to_string());
        }
        let kind = kind.trim();
        let kind = if kind.is_empty() { "fork" } else { kind };
        let label = label.map(str::trim).filter(|value| !value.is_empty());
        self.conn
            .execute(
                r#"
                INSERT INTO session_branches
                  (session_id, parent_id, source_message_id, kind, label, created_at)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                ON CONFLICT(session_id) DO UPDATE SET
                  parent_id = excluded.parent_id,
                  source_message_id = excluded.source_message_id,
                  kind = excluded.kind,
                  label = excluded.label,
                  created_at = excluded.created_at
                "#,
                params![
                    session_id,
                    parent_id,
                    source_message_id,
                    kind,
                    label,
                    now_ms()
                ],
            )
            .map_err(|error| format!("failed to record session branch: {error}"))?;
        Ok(())
    }

    pub fn session_branch_links(&self) -> Result<Vec<SessionBranchLink>, String> {
        let mut statement = self
            .conn
            .prepare(
                r#"
                SELECT session_id, parent_id, source_message_id, kind, label, created_at
                FROM session_branches
                ORDER BY created_at ASC, session_id ASC
                "#,
            )
            .map_err(|error| format!("failed to prepare branch query: {error}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok(SessionBranchLink {
                    session_id: row.get(0)?,
                    parent_id: row.get(1)?,
                    source_message_id: row.get(2)?,
                    kind: row.get(3)?,
                    label: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|error| format!("failed to query session branches: {error}"))?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn session_modes(&self) -> Result<HashMap<String, String>, String> {
        let mut statement = self
            .conn
            .prepare("SELECT session_id, mode FROM session_modes")
            .map_err(|error| format!("failed to read session modes: {error}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| format!("failed to query session modes: {error}"))?;
        let mut modes = HashMap::new();
        for row in rows {
            let (session_id, mode) =
                row.map_err(|error| format!("failed to decode session mode: {error}"))?;
            modes.insert(session_id, mode);
        }
        Ok(modes)
    }

    pub fn session_mode(&self, session_id: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT mode FROM session_modes WHERE session_id = ?1",
                params![session_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("failed to read session mode: {error}"))
    }

    pub fn set_session_mode(&self, session_id: &str, mode: &str) -> Result<(), String> {
        if mode != "structured" && mode != "native" {
            return Err(format!("invalid interaction mode: {mode}"));
        }
        if let Some(existing) = self.session_mode(session_id)? {
            if existing == mode {
                return Ok(());
            }
            return Err("session interaction mode is locked".to_string());
        }
        self.conn
            .execute(
                "INSERT INTO session_modes (session_id, mode, created_at) VALUES (?1, ?2, ?3)",
                params![session_id, mode, now_ms()],
            )
            .map_err(|error| format!("failed to save session mode: {error}"))?;
        Ok(())
    }

    pub fn delete_session_mode(&self, session_id: &str) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM session_modes WHERE session_id = ?1",
                params![session_id],
            )
            .map_err(|error| format!("failed to delete session mode: {error}"))?;
        Ok(())
    }

    pub fn delete_session_branch(&self, session_id: &str) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM session_branches WHERE session_id = ?1",
                params![session_id],
            )
            .map_err(|error| format!("failed to delete session branch: {error}"))?;
        Ok(())
    }

    pub fn tags(&self) -> Result<Vec<TagSummary>, String> {
        let mut statement = self
            .conn
            .prepare(
                r#"
                SELECT t.id, t.name, t.color, t.created_at, COUNT(st.session_id)
                FROM tags t
                LEFT JOIN session_tags st ON st.tag_id = t.id
                GROUP BY t.id
                ORDER BY t.created_at ASC, t.name COLLATE NOCASE ASC
                "#,
            )
            .map_err(|error| format!("failed to prepare tag query: {error}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok(TagSummary {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    color: row.get(2)?,
                    created_at: row.get(3)?,
                    count: row.get::<_, i64>(4)? as usize,
                })
            })
            .map_err(|error| format!("failed to query tags: {error}"))?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn create_tag(&self, name: &str, color: Option<&str>) -> Result<TagSummary, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("tag name cannot be empty".to_string());
        }
        if name.chars().count() > 24 {
            return Err("tag name is too long (max 24 characters)".to_string());
        }

        let exists: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE",
                params![name],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("failed to check tag name: {error}"))?;
        if exists.is_some() {
            return Err(format!("tag already exists: {name}"));
        }

        let count = self.tags()?.len();
        let color = color
            .filter(|value| !value.trim().is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| TAG_COLORS[count % TAG_COLORS.len()].to_string());
        let counter = TAG_COUNTER.fetch_add(1, Ordering::Relaxed);
        let id = format!("tag-{}-{counter}", now_ms());
        let created_at = now_ms();

        self.conn
            .execute(
                "INSERT INTO tags (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)",
                params![id, name, color, created_at],
            )
            .map_err(|error| format!("failed to create tag: {error}"))?;

        Ok(TagSummary {
            id,
            name: name.to_string(),
            color,
            count: 0,
            created_at,
        })
    }

    pub fn rename_tag(&self, id: &str, name: &str) -> Result<(), String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("tag name cannot be empty".to_string());
        }
        if name.chars().count() > 24 {
            return Err("tag name is too long (max 24 characters)".to_string());
        }

        let duplicate: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE AND id <> ?2",
                params![name, id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("failed to check tag name: {error}"))?;
        if duplicate.is_some() {
            return Err(format!("tag already exists: {name}"));
        }

        let changed = self
            .conn
            .execute("UPDATE tags SET name = ?1 WHERE id = ?2", params![name, id])
            .map_err(|error| format!("failed to rename tag: {error}"))?;
        if changed == 0 {
            return Err("tag not found".to_string());
        }
        Ok(())
    }

    pub fn delete_tag(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM tags WHERE id = ?1", params![id])
            .map_err(|error| format!("failed to delete tag: {error}"))?;
        Ok(())
    }

    pub fn set_tag_color(&self, id: &str, color: &str) -> Result<(), String> {
        if !TAG_COLORS.contains(&color) {
            return Err(format!("unsupported tag color: {color}"));
        }
        let changed = self
            .conn
            .execute(
                "UPDATE tags SET color = ?1 WHERE id = ?2",
                params![color, id],
            )
            .map_err(|error| format!("failed to update tag color: {error}"))?;
        if changed == 0 {
            return Err("tag not found".to_string());
        }
        Ok(())
    }

    pub fn merge_tags(&mut self, target_id: &str, source_id: &str) -> Result<(), String> {
        if target_id == source_id {
            return Err("cannot merge a tag into itself".to_string());
        }
        let target_exists: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM tags WHERE id = ?1",
                params![target_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("failed to read target tag: {error}"))?;
        if target_exists.is_none() {
            return Err("target tag not found".to_string());
        }

        let transaction = self
            .conn
            .transaction()
            .map_err(|error| format!("failed to start tag merge: {error}"))?;
        transaction
            .execute(
                "INSERT OR IGNORE INTO session_tags (session_id, tag_id) SELECT session_id, ?1 FROM session_tags WHERE tag_id = ?2",
                params![target_id, source_id],
            )
            .map_err(|error| format!("failed to move tag assignments: {error}"))?;
        transaction
            .execute("DELETE FROM tags WHERE id = ?1", params![source_id])
            .map_err(|error| format!("failed to remove source tag: {error}"))?;
        transaction
            .commit()
            .map_err(|error| format!("failed to commit tag merge: {error}"))?;
        Ok(())
    }

    pub fn set_session_tag(
        &self,
        session_id: &str,
        tag_id: &str,
        enabled: bool,
    ) -> Result<(), String> {
        if enabled {
            self.conn
                .execute(
                    "INSERT OR IGNORE INTO session_tags (session_id, tag_id) VALUES (?1, ?2)",
                    params![session_id, tag_id],
                )
                .map_err(|error| format!("failed to assign tag: {error}"))?;
        } else {
            self.conn
                .execute(
                    "DELETE FROM session_tags WHERE session_id = ?1 AND tag_id = ?2",
                    params![session_id, tag_id],
                )
                .map_err(|error| format!("failed to remove tag: {error}"))?;
        }
        Ok(())
    }

}

#[cfg(test)]
mod tests {
    use super::*;

    fn summary(id: &str, title: &str) -> SessionSummary {
        SessionSummary {
            id: id.to_string(),
            title: title.to_string(),
            project: "demo".to_string(),
            cwd: Some("/tmp/demo".to_string()),
            branch: Some("main".to_string()),
            model: Some("claude".to_string()),
            updated_at: Some("2026-11-07T00:00:00Z".to_string()),
            created_at: Some("2026-11-06T00:00:00Z".to_string()),
            modified_at_ms: 1,
            message_count: 4,
            file_size: 100,
            invalid_lines: 0,
            first_prompt: Some("hello world".to_string()),
            last_prompt: Some("continue".to_string()),
            path: "/tmp/demo.jsonl".to_string(),
            cost: 1.25,
            has_cost: true,
            input_tokens: 10,
            output_tokens: 20,
            cache_read_tokens: 30,
            cache_creation_tokens: 40,
            tool_calls: 2,
            tools: vec![ToolCount {
                name: "Bash".to_string(),
                count: 2,
            }],
            tags: Vec::new(),
            search_indexed_at: 0,
            search_messages: Vec::new(),
            search_messages_full: false,
            content_hash: None,
        }
    }

    #[test]
    fn read_only_connection_reads_committed_sessions() {
        let base = std::env::temp_dir().join(format!(
            "claude-sessions-ro-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let path = base.join("index.sqlite3");
        std::fs::create_dir_all(&base).expect("create temp dir");
        {
            let mut writer = IndexStore::open(&path).expect("open writer");
            writer
                .replace_sessions(&[summary("s1", "Read only")])
                .expect("index");
            writer.checkpoint().expect("checkpoint");
        }
        let reader = IndexStore::open_readonly(&path).expect("open reader");
        let sessions = reader.list_sessions(None).expect("read sessions");
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].id, "s1");
        drop(reader);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    #[ignore = "manual perf probe for indexing large change sets"]
    fn profile_apply_many_search_rows() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        let padding = "alpha beta gamma delta ".repeat(40);
        let mut messages = Vec::new();
        for index in 0..18_000 {
            messages.push(crate::indexer::SearchMessage {
                id: format!("m{index}"),
                role: if index % 2 == 0 { "user".to_string() } else { "assistant".to_string() },
                timestamp: Some("2026-11-23T00:00:00Z".to_string()),
                text: format!("synthetic {index} {padding}"),
            });
        }
        let mut session = summary("large", "Large");
        session.message_count = 18_000;
        session.file_size = 21_000_000;
        session.search_indexed_at = 1;
        session.search_messages = messages;
        session.search_messages_full = true;

        let started = std::time::Instant::now();
        store.apply_scan(&[session.clone()], &[]).expect("apply full");
        eprintln!("apply_scan full 18k rows: {:?}", started.elapsed());

        let mut tail = Vec::new();
        for index in 0..300 {
            tail.push(crate::indexer::SearchMessage {
                id: format!("t{index}"),
                role: "user".to_string(),
                timestamp: None,
                text: format!("tail {index} {padding}"),
            });
        }
        let mut update = session;
        update.search_messages = tail;
        update.search_messages_full = false;
        let started = std::time::Instant::now();
        store.apply_scan(&[update], &[]).expect("apply tail");
        eprintln!("apply_scan tail 300 rows: {:?}", started.elapsed());
    }

    #[test]
    fn incremental_apply_replaces_overlap_without_duplicates() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        let message = |id: &str, text: &str| crate::indexer::SearchMessage {
            id: id.to_string(),
            role: "user".to_string(),
            text: text.to_string(),
            timestamp: None,
        };
        let mut session = summary("s1", "Incremental");
        session.search_indexed_at = 1;
        session.search_messages = vec![
            message("m1", "alpha one"),
            message("m2", "bravo two"),
        ];
        session.search_messages_full = true;
        store.apply_scan(&[session.clone()], &[]).expect("first apply");

        session.search_messages = vec![
            message("m2", "bravo two updated"),
            message("m3", "charlie three"),
        ];
        session.search_messages_full = false;
        store.apply_scan(&[session], &[]).expect("tail apply");

        for table in ["messages_fts", "messages_fts_trigram", "messages_fts_cjk"] {
            let count: i64 = store
                .conn
                .query_row(
                    &format!("SELECT count(*) FROM {table} WHERE session_id = 's1'"),
                    [],
                    |row| row.get(0),
                )
                .expect("count rows");
            assert_eq!(count, 3, "{table} should keep one row per message");
        }
        let hits = store.search_messages("updated", 10).expect("search");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].message_id, "m2");
        let old = store.search_messages("alpha", 10).expect("search old");
        assert_eq!(old.len(), 1, "untouched messages must stay searchable");
    }

    #[test]
    fn v9_migration_marks_only_sessions_with_message_rows() {
        let base = std::env::temp_dir().join(format!(
            "claude-sessions-migrate-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let path = base.join("index.sqlite3");
        std::fs::create_dir_all(&base).expect("create temp dir");
        {
            let mut store = IndexStore::open(&path).expect("open writer");
            let mut indexed = summary("indexed", "Indexed");
            indexed.search_indexed_at = 1;
            indexed.search_messages = vec![crate::indexer::SearchMessage {
                id: "m1".to_string(),
                role: "user".to_string(),
                text: "legacy message".to_string(),
                timestamp: None,
            }];
            let empty = summary("empty", "Empty");
            store
                .replace_sessions(&[indexed, empty])
                .expect("seed");
            store
                .conn
                .execute("UPDATE sessions SET search_indexed_at = 0", [])
                .expect("clear lazy flags");
            store
                .conn
                .execute("PRAGMA user_version = 8", [])
                .expect("set old schema");
            store.checkpoint().expect("checkpoint");
        }
        let store = IndexStore::open(&path).expect("reopen and migrate");
        let sessions = store.list_sessions(None).expect("list");
        let indexed = sessions
            .iter()
            .find(|session| session.id == "indexed")
            .expect("indexed session");
        let empty = sessions
            .iter()
            .find(|session| session.id == "empty")
            .expect("empty session");
        assert!(indexed.search_indexed_at > 0);
        assert_eq!(empty.search_indexed_at, 0);
        drop(store);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn unindexed_sessions_keep_only_summary_rows() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        let mut session = summary("lazy", "Lazy");
        session.search_messages = vec![crate::indexer::SearchMessage {
            id: "m1".to_string(),
            role: "user".to_string(),
            text: "not indexed yet".to_string(),
            timestamp: None,
        }];
        session.search_messages_full = true;
        store.apply_scan(&[session], &[]).expect("summary apply");

        let count: i64 = store
            .conn
            .query_row("SELECT count(*) FROM messages_fts", [], |row| row.get(0))
            .expect("count messages");
        assert_eq!(count, 0);
        let status = store.search_index_status().expect("status");
        assert_eq!(status.total, 1);
        assert_eq!(status.indexed, 0);
        assert_eq!(status.pending, 1);
    }

    #[test]
    fn lazy_search_index_builds_and_clears() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        store
            .apply_scan(&[summary("lazy", "Lazy")], &[])
            .expect("summary apply");
        let messages = vec![crate::indexer::SearchMessage {
            id: "m1".to_string(),
            role: "assistant".to_string(),
            text: "lazy indexing finds this phrase".to_string(),
            timestamp: None,
        }];
        store
            .apply_search_index("lazy", &messages)
            .expect("lazy index");
        let status = store.search_index_status().expect("status");
        assert_eq!(status.indexed, 1);
        assert_eq!(status.pending, 0);
        assert_eq!(store.search_messages("phrase", 10).expect("search").len(), 1);

        store.clear_search_index().expect("clear");
        let status = store.search_index_status().expect("status");
        assert_eq!(status.indexed, 0);
        assert_eq!(status.pending, 1);
        assert!(store.search_messages("phrase", 10).expect("search").is_empty());
    }

    #[test]
    fn evicts_indices_beyond_the_cap() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        let mut first = summary("first", "First");
        first.modified_at_ms = now_ms() as u64;
        let mut second = summary("second", "Second");
        second.modified_at_ms = now_ms() as u64;
        store
            .apply_scan(&[first, second], &[])
            .expect("apply summaries");
        store.apply_search_index("first", &[]).expect("first index");
        store.apply_search_index("second", &[]).expect("second index");
        let evicted = store
            .evict_search_indexes_with(1, 365)
            .expect("evict");
        assert_eq!(evicted, 1);
        let status = store.search_index_status().expect("status");
        assert_eq!(status.indexed, 1);
        assert_eq!(status.pending, 1);
    }

    #[test]
    fn indexes_and_searches_sessions_with_fts() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        store
            .replace_sessions(&[summary("s1", "Build the index"), summary("s2", "Design review")])
            .expect("index sessions");

        let all = store.list_sessions(None).expect("list all");
        assert_eq!(all.len(), 2);
        assert!(all.iter().all(|session| session.has_cost));

        let found = store.list_sessions(Some("index")).expect("search");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, "s1");
        assert_eq!(found[0].tools[0].name, "Bash");
    }

    #[test]
    fn indexes_and_searches_message_content() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        let mut session = summary("s1", "Deploy notes");
        session.search_indexed_at = 1;
        session.search_messages = vec![crate::indexer::SearchMessage {
            id: "m1".to_string(),
            role: "assistant".to_string(),
            text: "Run the deploy pipeline after the database migration finalize the rollout".to_string(),
            timestamp: Some("2026-11-07T00:00:00Z".to_string()),
        }];
        store.replace_sessions(&[session]).expect("index session");

        let hits = store
            .search_messages("pipeline", 10)
            .expect("search message content");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].session_id, "s1");
        assert_eq!(hits[0].message_id, "m1");
        assert!(hits[0].snippet.contains("pipeline"));

        let fallback = store
            .search_messages("database", 10)
            .expect("substring search");
        assert_eq!(fallback.len(), 1);

        // ASCII substrings in the middle of a token must use the trigram
        // index instead of falling back to a full-table LIKE scan.
        let mid_token = store
            .search_messages("inalize", 10)
            .expect("trigram substring search");
        assert_eq!(mid_token.len(), 1);
        assert_eq!(mid_token[0].message_id, "m1");
    }

    #[test]
    fn searches_chinese_with_trigram_index() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        let mut session = summary("s1", "中文会话");
        session.search_indexed_at = 1;
        session.search_messages = vec![crate::indexer::SearchMessage {
            id: "cm1".to_string(),
            role: "assistant".to_string(),
            text: "这是一个中文全文搜索测试，包含关键词语义检索。".to_string(),
            timestamp: None,
        }];
        store.replace_sessions(&[session]).expect("index session");

        let hits = store
            .search_messages("语义检索", 10)
            .expect("trigram search");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].message_id, "cm1");

        let short = store.search_messages("中文", 10).expect("short CJK");
        assert_eq!(short.len(), 1);
        assert!(short[0].snippet.contains("中文"));

        let single = store.search_messages("中", 10).expect("single CJK");
        assert_eq!(single.len(), 1);

        let non_adjacent = store
            .search_messages("中测", 10)
            .expect("non-adjacent CJK");
        assert!(non_adjacent.is_empty());
    }

    #[test]
    fn repairs_cjk_index_from_message_fts() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        let mut session = summary("s1", "中文会话");
        session.search_indexed_at = 1;
        session.search_messages = vec![crate::indexer::SearchMessage {
            id: "cm1".to_string(),
            role: "assistant".to_string(),
            text: "这是一个中文全文搜索测试。".to_string(),
            timestamp: None,
        }];
        store.replace_sessions(&[session]).expect("index session");
        store
            .conn
            .execute("DELETE FROM messages_fts_cjk", [])
            .expect("damage cjk index");
        store.ensure_cjk_backfill().expect("backfill cjk index");

        let hits = store.search_messages("中文", 10).expect("backfilled search");
        assert_eq!(hits.len(), 1);
        let count: i64 = store
            .conn
            .query_row("SELECT count(*) FROM messages_fts_cjk", [], |row| row.get(0))
            .expect("count cjk");
        assert_eq!(count, 1);
    }

    #[test]
    fn incremental_scan_updates_only_changed_rows() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        store
            .replace_sessions(&[summary("s1", "Old title"), summary("s2", "Keep")])
            .expect("index");
        let tag = store.create_tag("重要", None).expect("create tag");
        store
            .set_session_tag("s1", &tag.id, true)
            .expect("assign tag");

        let mut updated = summary("s1", "New title");
        updated.modified_at_ms = 2;
        store
            .apply_scan(&[updated], &["s2".to_string()])
            .expect("apply delta");

        let sessions = store.list_sessions(None).expect("list");
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].title, "New title");
        assert_eq!(sessions[0].tags, vec!["重要".to_string()]);
        let found = store.list_sessions(Some("New title")).expect("search updated");
        assert_eq!(found.len(), 1);
        let removed = store.list_sessions(Some("Keep")).expect("search removed");
        assert!(removed.is_empty());
    }

    #[test]
    fn tags_survive_reindex_and_can_be_removed() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        store.replace_sessions(&[summary("s1", "Build")]).expect("index");
        let tag = store.create_tag("工作", None).expect("create tag");
        store
            .set_session_tag("s1", &tag.id, true)
            .expect("assign tag");

        store.replace_sessions(&[summary("s1", "Build v2")]).expect("reindex");
        let sessions = store.list_sessions(None).expect("list");
        assert_eq!(sessions[0].tags, vec!["工作".to_string()]);
        assert_eq!(store.tags().expect("tags")[0].count, 1);

        let by_tag = store.list_sessions(Some("工作")).expect("search by tag");
        assert_eq!(by_tag.len(), 1);
        assert_eq!(by_tag[0].id, "s1");

        store
            .set_tag_color(&tag.id, "t5")
            .expect("set tag color");
        assert_eq!(store.tags().expect("tags")[0].color, "t5");

        store
            .set_session_tag("s1", &tag.id, false)
            .expect("unassign tag");
        assert_eq!(store.tags().expect("tags")[0].count, 0);
    }
    #[test]
    fn records_and_upserts_session_branches() {
        let store = IndexStore::open_in_memory().expect("open store");
        store
            .record_session_branch("child", "root", None, "fork", Some("full fork"))
            .expect("record fork");
        store
            .record_session_branch("child-2", "root", Some("message-1"), "retry", Some("try again"))
            .expect("record retry");

        let links = store.session_branch_links().expect("list branches");
        assert_eq!(links.len(), 2);
        assert_eq!(links[0].session_id, "child");
        assert_eq!(links[0].parent_id, "root");
        assert_eq!(links[0].kind, "fork");
        assert_eq!(links[0].label.as_deref(), Some("full fork"));

        store
            .record_session_branch("child", "child-2", Some("message-2"), "edit", None)
            .expect("upsert branch");
        let links = store.session_branch_links().expect("list branches");
        assert_eq!(links.len(), 2);
        let updated = links
            .iter()
            .find(|link| link.session_id == "child")
            .expect("updated link");
        assert_eq!(updated.parent_id, "child-2");
        assert_eq!(updated.kind, "edit");
        assert_eq!(updated.label, None);

        store.delete_session_branch("child").expect("delete branch");
        assert_eq!(
            store
                .session_branch_links()
                .expect("list branches")
                .len(),
            1
        );
        assert!(store
            .record_session_branch("same", "same", None, "fork", None)
            .is_err());
    }

    #[test]
    fn session_modes_are_set_once_and_locked() {
        let store = IndexStore::open_in_memory().expect("open store");
        store
            .set_session_mode("s1", "structured")
            .expect("set structured");
        assert_eq!(
            store.session_mode("s1").expect("read mode").as_deref(),
            Some("structured")
        );
        // Re-saving the same mode is idempotent.
        store
            .set_session_mode("s1", "structured")
            .expect("same mode");
        // A different mode is rejected for the lifetime of the session.
        assert!(store.set_session_mode("s1", "native").is_err());
        assert_eq!(
            store.session_mode("s1").expect("read mode").as_deref(),
            Some("structured")
        );
        assert!(store.set_session_mode("s2", "invalid").is_err());
        store.delete_session_mode("s1").expect("delete mode");
        assert_eq!(store.session_mode("s1").expect("read mode"), None);
    }

    #[test]
    fn merges_tags_without_duplicate_assignments() {
        let mut store = IndexStore::open_in_memory().expect("open store");
        store
            .replace_sessions(&[summary("s1", "One"), summary("s2", "Two")])
            .expect("index");
        let source = store.create_tag("source", None).expect("source tag");
        let target = store.create_tag("target", None).expect("target tag");
        store
            .set_session_tag("s1", &source.id, true)
            .expect("assign source");
        store
            .set_session_tag("s1", &target.id, true)
            .expect("assign target");
        store
            .set_session_tag("s2", &source.id, true)
            .expect("assign source");

        store
            .merge_tags(&target.id, &source.id)
            .expect("merge tags");

        let tags = store.tags().expect("list tags");
        assert_eq!(tags.len(), 1);
        assert_eq!(tags[0].name, "target");
        assert_eq!(tags[0].count, 2);
        let sessions = store.list_sessions(None).expect("sessions");
        assert!(sessions.iter().all(|session| session.tags == vec!["target"]));
    }

    #[test]
    fn message_snippet_handles_unicode_lowercase_expansion() {
        let text = format!("{}x", "İ".repeat(200));
        let snippet = message_snippet(&text, "x");
        assert!(snippet.contains('x'));
    }

}
