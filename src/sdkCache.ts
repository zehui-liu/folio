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

/**
 * Last-known SDK read model per session. The sidecar closes idle hosts, so
 * context usage, models and extension status must survive a cold host and be
 * marked stale by the UI rather than disappearing.
 */
export type CachedContextUsage = {
  available: boolean;
  error?: string;
  usage?: {
    percentage?: number;
    totalTokens?: number;
    maxTokens?: number;
    autoCompactThreshold?: number;
    isAutoCompactEnabled?: boolean;
    model?: string;
  };
};

export type CachedSdkModel = {
  value: string;
  displayName: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
};

export type CachedMcpServer = {
  name: string;
  status: string;
  serverInfo?: { name?: string; version?: string };
  error?: string;
  tools?: Array<{ name: string; description?: string }>;
  scope?: string;
  source?: string;
};

export type CachedAgent = {
  name: string;
  description: string;
  model?: string;
};

export type CachedSkill = {
  name: string;
  description: string;
  argumentHint?: string;
  builtin?: boolean;
};

export type SdkSessionCache = {
  usage?: CachedContextUsage;
  models?: CachedSdkModel[];
  model?: string;
  effort?: string;
  thinking?: string;
  mcp?: { available: boolean; servers: CachedMcpServer[] };
  agents?: CachedAgent[];
  skills?: CachedSkill[];
  updatedAt: number;
};

const CACHE_KEY = "cs-desktop-sdk-cache";
const MAX_SESSIONS = 20;

function readAll(): Record<string, SdkSessionCache> {
  try {
    const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, SdkSessionCache>)
      : {};
  } catch {
    return {};
  }
}

export function readSdkCache(sessionId: string | null | undefined): SdkSessionCache | null {
  if (!sessionId) return null;
  const entry = readAll()[sessionId];
  return entry && typeof entry === "object" ? entry : null;
}

export function updateSdkCache(
  sessionId: string | null | undefined,
  patch: Partial<SdkSessionCache>,
) {
  if (!sessionId) return;
  try {
    const all = readAll();
    const previous = all[sessionId];
    all[sessionId] = {
      ...(previous || { updatedAt: 0 }),
      ...patch,
      updatedAt: Date.now(),
    };
    const entries = Object.entries(all)
      .sort((left, right) => (right[1].updatedAt || 0) - (left[1].updatedAt || 0))
      .slice(0, MAX_SESSIONS);
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Caching is best-effort; a full or blocked localStorage must not break UI.
  }
}
