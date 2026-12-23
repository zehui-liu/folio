# Building Folio

## Prerequisites

- macOS with Xcode Command Line Tools
- Rust 1.90+
- Node.js 22+
- Claude Code CLI (`claude` on `PATH`, or set `CLAUDE_CODE_EXECUTABLE`)
- `screen` for the native terminal sessions (bundled with macOS)

## Setup

```bash
npm install
cd sidecar && npm install && cd ..
npm run tauri dev
```

The sidecar uses the local `claude` CLI; the Agent SDK's bundled native CLI is not required at runtime.

## Tests

```bash
# Rust backend
cd src-tauri && cargo test && cd ..

# Sidecar permission rules
node sidecar/permissionRules.test.mjs

# Targeted UI tests (Playwright)
npx playwright test -g "loads sessions|composer focus|zen mode"
```

## Release

```bash
npm run tauri build
```

This prepares a pruned `sidecar-runtime/` and builds `src-tauri/target/release/claude-sessions-desktop`.
The configuration has `bundle.active: false`, so no `.app` is produced by default. Set it to `true`

> Do not install a binary built with plain `cargo build --release`. That omits the
> `custom-protocol` feature, so Tauri treats it as a dev build, expects the Vite server at
> `http://localhost:1420`, and shows a blank/transparent window. Use `npm run tauri build`, or
> `cargo build --release --features custom-protocol` when invoking Cargo directly.
in `src-tauri/tauri.conf.json` if you want Tauri to create `target/release/bundle/macos/Folio.app`,
or assemble a local app shell manually from the release binary and the prepared `sidecar-runtime/`.

## Data

Application data is keyed by the bundle identifier `local.claude.sessions.desktop`:

- SQLite index: `~/Library/Application Support/local.claude.sessions.desktop/index.sqlite3`
- Preferences, tabs and archives: WebKit localStorage for the same identifier
