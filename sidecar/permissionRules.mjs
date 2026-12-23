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

import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

/**
 * JSON with stable key order. Two equivalent SDK inputs must compare equal
 * regardless of property insertion order; the old substring matcher had the
 * opposite problem and allowed values that merely appeared anywhere in the
 * serialized object.
 */
export function stableJson(value) {
  const visit = (item) => {
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === "object") {
      const result = {};
      for (const key of Object.keys(item).sort()) {
        result[key] = visit(item[key]);
      }
      return result;
    }
    return item;
  };
  try {
    return JSON.stringify(visit(value ?? {}));
  } catch {
    return "";
  }
}

function expandHome(value) {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return resolve(homedir(), value.slice(2));
  return value;
}

function resolvedPath(value, cwd) {
  if (typeof value !== "string" || !value.trim()) return null;
  const expanded = expandHome(value.trim());
  if (!isAbsolute(expanded)) {
    if (!cwd) return null;
    return resolve(cwd, expanded);
  }
  return resolve(expanded);
}

function inputPath(input) {
  for (const key of ["file_path", "path", "notebook_path"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

function sameDirectory(left, right) {
  if (!left || !right) return false;
  if (!isAbsolute(left) || !isAbsolute(right)) return false;
  return resolve(left) === resolve(right);
}

/**
 * Anchored permission matching. Rules are built from structured tool input:
 * - command: whole trimmed Bash command, never a substring
 * - path: one resolved absolute file path
 * - origin: scheme + host + port for WebFetch
 * - input: exact stable JSON for tools without a narrower safe field
 *
 * Legacy display-summary rules have no `match` and therefore never auto-allow.
 */
export function matchesRule(host, rules, toolName, input) {
  if (!Array.isArray(rules) || !rules.length) return false;
  const data =
    input && typeof input === "object" && !Array.isArray(input) ? input : {};
  return rules.some((rule) => {
    if (!rule || rule.tool !== toolName || !rule.match || !rule.value) {
      return false;
    }
    if (
      rule.scope === "project" &&
      !sameDirectory(rule.projectPath, host?.cwd)
    ) {
      return false;
    }
    switch (rule.match) {
      case "command":
        return (
          typeof data.command === "string" &&
          data.command.trim() === String(rule.value).trim()
        );
      case "path": {
        const candidate = inputPath(data);
        if (!candidate) return false;
        return (
          resolvedPath(candidate, host?.cwd) ===
          resolvedPath(rule.value, host?.cwd)
        );
      }
      case "origin": {
        try {
          return new URL(String(data.url || "")).origin === String(rule.value);
        } catch {
          return false;
        }
      }
      case "input":
        return stableJson(data) === String(rule.value);
      default:
        return false;
    }
  });
}
