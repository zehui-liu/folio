# Third-Party Notices

Folio's own source code is licensed under the Apache License 2.0. Third-party
dependencies remain under their respective licenses and terms.

## Claude Agent SDK

`@anthropic-ai/claude-agent-sdk` and its platform packages are proprietary
software of Anthropic PBC:

- Copyright Anthropic PBC. All rights reserved.
- Use is subject to Anthropic's legal agreements:
  <https://code.claude.com/docs/en/legal-and-compliance>
- This package is **not** covered by Folio's Apache-2.0 license. Review
  Anthropic's terms before redistributing it, including in a packaged Folio
  release.

## Other dependencies

Tauri, React, xterm.js, rusqlite, and the other packages referenced in
`package.json`, `sidecar/package.json`, `src-tauri/Cargo.toml`, and their
lockfiles are distributed under their own licenses. Their license texts are
included with the packages when installed; consult the lockfiles and package
metadata for the exact terms.

If you distribute a binary, include the license and NOTICE files required by
the dependencies you ship.
