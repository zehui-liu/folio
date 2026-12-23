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

import type { PermissionRequest } from "./types";

export type PermissionDiffLine = {
  kind: "add" | "del";
  text: string;
};

export type PermissionDiffHunk = {
  index: number;
  lines: PermissionDiffLine[];
  oldText: string;
  newText: string;
  selectable: boolean;
};

export type PermissionDiffPreview = {
  hunks: PermissionDiffHunk[];
  selectable: boolean;
  truncated: boolean;
};

const MAX_LINES = 240;
const MAX_HUNK_LINES = 80;
const MAX_LINE_CHARS = 240;

/**
 * Split a permission request into the units a user can approve independently.
 * Only MultiEdit exposes real hunk boundaries; Edit/Write remain whole-file
 * operations because their SDK input cannot express a disjoint subset.
 */
export function permissionDiffHunks(
  request: PermissionRequest,
): PermissionDiffPreview | null {
  const input =
    request.input && typeof request.input === "object"
      ? (request.input as Record<string, unknown>)
      : null;
  if (!input) return null;

  let truncated = false;
  let totalLines = 0;
  const makeHunk = (
    index: number,
    oldValue: unknown,
    newValue: unknown,
    selectable: boolean,
  ): PermissionDiffHunk | null => {
    const oldText = typeof oldValue === "string" ? oldValue : "";
    const newText = typeof newValue === "string" ? newValue : "";
    const lines: PermissionDiffLine[] = [];
    const addLines = (value: string, kind: "add" | "del") => {
      if (!value) return;
      const raw = value.split("\n");
      if (raw.length > MAX_HUNK_LINES) truncated = true;
      for (const rawLine of raw.slice(0, MAX_HUNK_LINES)) {
        if (rawLine.length > MAX_LINE_CHARS) truncated = true;
        if (totalLines >= MAX_LINES) {
          truncated = true;
          break;
        }
        lines.push({
          kind,
          text: rawLine.slice(0, MAX_LINE_CHARS),
        });
        totalLines += 1;
      }
    };
    addLines(oldText, "del");
    addLines(newText, "add");
    if (!lines.length) return null;
    return { index, lines, oldText, newText, selectable };
  };

  const hunks: PermissionDiffHunk[] = [];
  if (request.toolName === "Edit") {
    const hunk = makeHunk(0, input.old_string, input.new_string, false);
    if (hunk) hunks.push(hunk);
  } else if (request.toolName === "Write") {
    const hunk = makeHunk(0, "", input.content, false);
    if (hunk) hunks.push(hunk);
  } else if (request.toolName === "MultiEdit" && Array.isArray(input.edits)) {
    const selectable = input.edits.length > 1;
    for (let index = 0; index < input.edits.length; index += 1) {
      const edit = input.edits[index];
      if (!edit || typeof edit !== "object") continue;
      const item = edit as Record<string, unknown>;
      const hunk = makeHunk(index, item.old_string, item.new_string, selectable);
      if (hunk) hunks.push(hunk);
    }
  } else {
    return null;
  }

  if (!hunks.length) return null;
  if (truncated) {
    for (const hunk of hunks) hunk.selectable = false;
  }
  return {
    hunks,
    selectable: hunks.length > 1 && hunks.every((hunk) => hunk.selectable),
    truncated,
  };
}

export function permissionUpdatedInput(
  request: PermissionRequest,
  hunks: PermissionDiffHunk[],
  selected: Set<number> | null,
): Record<string, unknown> | undefined {
  if (
    request.toolName !== "MultiEdit" ||
    !request.input ||
    typeof request.input !== "object"
  ) {
    return undefined;
  }
  const input = request.input as Record<string, unknown>;
  if (!Array.isArray(input.edits)) return undefined;
  if (!hunks.some((hunk) => hunk.selectable)) return undefined;
  const selectedEdits = input.edits.filter((_, index) =>
    selected ? selected.has(index) : true,
  );
  return { ...input, edits: selectedEdits };
}
