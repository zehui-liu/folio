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

export type Highlighter = {
  highlight: (code: string, language: string) => string;
};

const SUPPORTED_LANGUAGES = new Set([
  "bash",
  "cpp",
  "csharp",
  "css",
  "diff",
  "go",
  "java",
  "javascript",
  "json",
  "kotlin",
  "markdown",
  "php",
  "python",
  "ruby",
  "rust",
  "sql",
  "swift",
  "typescript",
  "xml",
  "yaml",
]);

const ALIASES: Record<string, string> = {
  c: "cpp",
  "c++": "cpp",
  cs: "csharp",
  html: "xml",
  js: "javascript",
  jsx: "javascript",
  md: "markdown",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  shell: "bash",
  ts: "typescript",
  tsx: "typescript",
  yml: "yaml",
  zsh: "bash",
};

let runtime: Highlighter | null = null;
let loading: Promise<Highlighter> | null = null;

export function normalizeLanguage(language?: string | null): string {
  const raw = String(language || "")
    .trim()
    .toLowerCase()
    .replace(/^language-/, "")
    .split(/[\s,;]/)[0];
  if (!raw) return "plaintext";
  const normalized = ALIASES[raw] || raw;
  return SUPPORTED_LANGUAGES.has(normalized) ? normalized : "plaintext";
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Highlighting code is a separate chunk; keep it out of the startup bundle. */
export function ensureHighlighter(): Promise<Highlighter> {
  if (runtime) return Promise.resolve(runtime);
  if (!loading) {
    loading = import("./highlightRuntime").then((module) => {
      runtime = module;
      return module;
    });
  }
  return loading;
}

export function isHighlighterReady(): boolean {
  return runtime !== null;
}

export function highlightCodeSync(code: string, language: string): string {
  if (!runtime || language === "plaintext") return escapeHtml(code);
  return runtime.highlight(code, language);
}
