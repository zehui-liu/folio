<p align="center">
  <img src="src-tauri/icons/icon.png" width="96" height="96" alt="Folio icon" />
</p>

<h1 align="center">Folio</h1>

<p align="center">
  <strong>A local-first Claude Code session workbench for macOS</strong>
</p>

<p align="center">
  <a href="README.zh-CN.md">中文</a> | English
</p>

Folio is a desktop client that runs entirely on your Mac. It browses, searches, and manages the Claude Code sessions stored in `~/.claude/projects`, and lets each session use either a structured chat surface or a native terminal.

Folio is not an official Anthropic product. It does not provide a Claude account, model access, or a proxy; Claude Code must be installed and signed in locally.

## Screenshots

![Session workspace](docs/screenshots/workspace.png)

| First-run onboarding | Help center |
| --- | --- |
| ![First-run onboarding](docs/screenshots/onboarding.png) | ![Help center](docs/screenshots/help-center.png) |

| Insights | Appearance & themes |
| --- | --- |
| ![Insights](docs/screenshots/insights.png) | ![Settings](docs/screenshots/settings.png) |

*Screenshots use demo data generated in mock mode.*

## 1. Project Introduction

Folio is built for developers who use Claude Code locally every day. Session files remain owned by Claude Code; Folio only indexes, displays, and interacts with them. Folio itself has no cloud service.

Key ideas:

- **Local-first**: reads local JSONL files and builds a SQLite + FTS5 index. The app does not sync sessions to a server of its own.
- **Two locked modes**: every session is created as either structured chat or native terminal and stays in that mode for its lifetime, so two processes never write the same JSONL at once.
- **Paper interface**: a single-sheet workspace with hairline dividers, 12 themes (Celadon by default), English by default, with Chinese available.
- **Built for long histories**: virtualized transcripts, paging, streaming rendering, and incremental indexing work with hundreds of sessions and multi-GB JSONL trees.
- **Traceable usage**: cost, tokens, tool calls, cache hit rate, and activity are available in Insights.

Status: P1 and P2.1–P2.11 are complete; P3 has not started. See the [development plan](docs/DEVELOPMENT_PLAN.md) (Chinese) for implementation details, history, and known limitations.

## 2. Features

### 2.1 Sessions and indexing

- Scans `~/.claude/projects/**/*.jsonl` and maintains an incremental SQLite FTS5 index, including Chinese and English message text and tool output
- Session summaries are always indexed; message full-text indexes are built on demand during search and can be cleared or rebuilt lazily from settings
- Search across titles, projects, working directories, first/last prompts, tags, and message bodies, with jump-to-hit navigation
- Session list with favorites, archive, tags, batch tagging/export, batch archive, and batch delete for archived sessions
- Context menu: rename, resume or stop a background process, fork, branch tree, export to JSON/Markdown/HTML, reveal in Finder, copy session ID, session details, and delete
- Transcript with paging, virtualization, thinking folding, tool calls/results, TodoWrite lists, Edit/Write diffs, and subagent transcript drill-down
- Session details panel with project, cost, token, tool, and activity information

### 2.2 Structured chat

- Driven by a Node sidecar and the Claude Agent SDK
- Streaming text, thinking, tool calls, and task progress; stop, retry, edit-and-resend, and file rewind
- Permission approvals: auto-classification by default, with default / acceptEdits / plan modes and project-scoped remember rules
- Message queue and steering, slash commands, `@file` completion, image and PDF attachments
- Model and effort selection, project-level run defaults, and a prompt-template library
- Run center for active and recent runs, with stop, retry, and history clearing
- MCP configuration, subagent transcripts, and system notifications

### 2.3 Native terminal

- Embedded xterm.js + PTY running the real Claude Code TUI
- GNU `screen` keeps terminals alive in the background and reattaches after a window close, reinstall, or WebView crash
- Copy/paste, terminal search, wheel/trackpad browsing, font zoom, CJK wide characters, and theme following
- Terminal footer with PTY status, shortcuts, and reconnection hints; idle terminals can be reclaimed and the instance limit is configurable

### 2.4 Insights, tags, and organization

- Insights: cost, tokens, tool calls, cache hit rate, 12-week activity, project/model breakdowns, daily cost, most expensive sessions, and date ranges
- Tags with SQLite persistence, colors, merge, and assignment/removal from session details
- Favorites, archive, batch operations, and JSON/Markdown/HTML export

### 2.5 Appearance and settings

- Paper-style workspace: one sheet, hairline dividers, no nested cards; drawer layouts at narrow widths
- 12 themes: Celadon (default), Paper, Sakura, Sand, Mist, Linen, Graphite, Midnight, Plum, Ember, Slate, Moss, plus follow-system mode
- Interface language: English (default) or Chinese, switched immediately
- Settings for list density, multi-row tabs, project badges, notifications, terminal, indexing/data, models/cost, projects, prompts, shortcuts, extensions, and diagnostics
- Window dragging, double-click zoom, native fullscreen, zen mode, and adaptive sidebar/inspector
- First-run onboarding: 4-step setup wizard, environment checks, getting-started checklist, help center, shortcuts, and an optional interface tour

### 2.6 Local data and privacy

- Session source: `~/.claude/projects/**/*.jsonl`
- Index database: `~/Library/Application Support/local.claude.sessions.desktop/index.sqlite3`
- Preferences, tabs, favorites, and archives live in local WebKit localStorage
- The app stores no Claude account credentials and has no server of its own; prompts and tool results are sent to the model provider (Anthropic by default) through your local Claude Code / Agent SDK setup
- Deleting a session removes its JSONL and subagent data; back up important sessions before deleting

## 3. Deployment

### 3.1 Requirements

- macOS (the primary supported platform)
- Xcode Command Line Tools
- Rust 1.90+
- Node.js 22+
- Claude Code CLI installed and signed in, with `claude` on `PATH` or `CLAUDE_CODE_EXECUTABLE` set
- macOS's built-in `screen` for native terminal sessions

### 3.2 Run from source

```bash
npm install
(cd sidecar && npm install)
npm run tauri dev
```

The first launch indexes local sessions. This can take a while for large session collections or GB-sized JSONL files.

### 3.3 Build a release

```bash
npm run tauri build
```

This prepares a pruned `sidecar-runtime/` and builds `src-tauri/target/release/claude-sessions-desktop`. The current configuration has `bundle.active: false`, so Tauri does not produce a `.app` by default. Set it to `true` in `src-tauri/tauri.conf.json` if you want Tauri to create `target/release/bundle/macos/Folio.app`, or assemble a local app shell from the release binary and `sidecar-runtime/` as described in [docs/BUILD.md](docs/BUILD.md).

### 3.4 Data and backup

- Session files: `~/.claude/projects`
- SQLite index: `~/Library/Application Support/local.claude.sessions.desktop/index.sqlite3`
- The settings page includes index backup, project rescan, and an open-data-folder action. Back up the session directory and index before upgrades or large deletions.

See [docs/BUILD.md](docs/BUILD.md) for full dependency, test, and packaging instructions.

## 4. Disclaimer

- **Unofficial project**: Folio is an independent personal project, not affiliated with, endorsed by, or sponsored by Anthropic. Claude, Claude Code, and related names are trademarks of their respective owners.
- **Bring your own account**: Folio does not provide Claude access, accounts, or API keys. Costs, quotas, and compliance obligations from using Claude Code are yours, and use is subject to Anthropic's terms of service.
- **Local data risk**: Folio reads, renames, forks, and deletes local session files; deletion is irreversible. Back up important data and verify the scope before batch operations.
- **Permission and command risk**: Tool approvals and native-terminal commands run with your macOS user privileges. Review approval requests carefully and do not approve unknown or high-risk actions.
- **No warranty**: The project is provided "as is", without warranties of merchantability, fitness for a particular purpose, security, or compatibility with future Claude Code versions. The author is not liable for data loss, costs, service interruption, or indirect damages.
- **Personal use**: Folio has not been designed or audited for multi-user, enterprise-compliance, or sensitive environments. Evaluate it yourself before using it in production or on sensitive data.

## 5. Tech Stack

| Layer | Technology |
| --- | --- |
| Desktop shell | Tauri 2, Rust |
| UI | React 19, TypeScript, Vite |
| Indexing | SQLite, FTS5, rusqlite |
| Model integration | Node.js sidecar, Claude Agent SDK |
| Terminal | xterm.js, portable-pty, GNU screen |
| Data | Local JSONL, SQLite, WebKit localStorage |

## 6. Directory Structure

```text
folio-src/
  src/                  React UI, paper styles, types, locales
  src-tauri/            Tauri shell, SQLite/FTS5 index, PTY, menus
  sidecar/              Node + Agent SDK JSON-RPC service
  e2e/                  Playwright UI tests
  scripts/              Sidecar pruning and SDK smoke scripts
  docs/
    BUILD.md            Dependencies, development, testing, and builds
    DEVELOPMENT_PLAN.md Development stages, implementation log, limitations
    design/             Paper-style design mock
  .cargo/config.toml    Cargo mirror configuration
```

## 7. Documentation

- [Build and development](docs/BUILD.md)
- [Development plan and implementation log (Chinese)](docs/DEVELOPMENT_PLAN.md)
- [Paper-style design mock](docs/design/paper-mockup.html)

## 8. License

The source code is licensed under the [Apache License 2.0](LICENSE), Copyright 2026 Folio contributors.

The license covers this project's code only; the Folio name, icon, and trademarks are not licensed. Source files carry SPDX headers; keep [LICENSE](LICENSE) and [NOTICE](NOTICE) with binary distributions. Third-party dependencies remain under their own licenses or terms. In particular, `@anthropic-ai/claude-agent-sdk` is proprietary Anthropic software and is not covered by Apache-2.0; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
