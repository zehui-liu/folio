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
export interface ToolCount {
  name: string;
  count: number;
}

export interface ComposerAttachment {
  id: string;
  name: string;
  path: string;
  mediaType: string;
}

export interface QueuedPrompt {
  id: string;
  text: string;
  attachments: ComposerAttachment[];
}

export interface SubagentTranscriptInfo {
  agentId: string;
  agentType?: string | null;
  description?: string | null;
  toolUseId: string;
  path: string;
}

export interface SlashCommandInfo {
  name: string;
  description: string;
  argumentHint?: string;
  aliases?: string[];
  builtin?: boolean;
}

export interface ToolCall {
  id: string;
  name: string;
  summary: string;
  input?: unknown;
  output?: string | null;
  isError: boolean;
  running?: boolean;
}

export type InteractionMode = "structured" | "native";

export interface SessionSummary {
  id: string;
  title: string;
  project: string;
  cwd?: string | null;
  branch?: string | null;
  model?: string | null;
  updatedAt?: string | null;
  createdAt?: string | null;
  modifiedAtMs?: number;
  messageCount: number;
  fileSize: number;
  invalidLines: number;
  firstPrompt?: string | null;
  lastPrompt?: string | null;
  path: string;
  cost: number;
  hasCost: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  toolCalls: number;
  tools: ToolCount[];
  tags: string[];
  searchIndexedAt?: number;
}

export interface SearchIndexStatus {
  total: number;
  indexed: number;
  pending: number;
}

export interface ToolUpdate {
  id: string;
  output?: string | null;
  isError: boolean;
}

export interface TranscriptPage {
  messages: MessageDto[];
  nextOffset: number;
  eof: boolean;
  invalidLines: number;
  startOffset: number;
  hasEarlier: boolean;
  toolUpdates: ToolUpdate[];
}

export interface TranscriptDelta {
  messages: MessageDto[];
  toolUpdates: ToolUpdate[];
  nextOffset: number;
  restarted: boolean;
  invalidLines: number;
}

export type McpScope = "user" | "project" | "local";

export interface McpServerConfigDto {
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  timeout?: number;
  alwaysLoad?: boolean;
  [key: string]: unknown;
}

export interface McpConfigEntry {
  name: string;
  scope: McpScope;
  config: McpServerConfigDto;
  path: string;
  approved?: boolean | null;
}

export interface McpConfigSaveResult {
  path: string;
  warning?: string | null;
}

export interface McpConfigDeleteResult {
  path: string;
  removed: boolean;
  warning?: string | null;
}

export interface MessageDto {
  id: string;
  role: "user" | "assistant" | string;
  text: string;
  thinking?: string | null;
  timestamp?: string | null;
  tools: ToolCall[];
  attachments?: string[];
  parentUuid?: string | null;
  /** Synthetic messages subscribe to the live-text store by this id. */
  liveRunId?: string;
}

export interface PersistentPtyInfo {
  supported: boolean;
  ids: string[];
}

export interface LiveSession {
  pid: number;
  sessionId: string;
  cwd: string;
  name: string;
  status: "busy" | "idle" | "waiting" | string;
  startedAt: number;
  updatedAt: number;
  waitingFor?: string | null;
}

export interface TagSummary {
  id: string;
  name: string;
  color: string;
  count: number;
  createdAt: number;
}

export interface SessionView extends SessionSummary {
  live?: LiveSession;
  status: "busy" | "idle" | "waiting" | "ended";
  external?: boolean;
  mode?: InteractionMode;
}

export interface SessionBranchLink {
  sessionId: string;
  parentId: string;
  sourceMessageId?: string | null;
  kind: string;
  label?: string | null;
  createdAt: number;
}

export type ProjectRunConfig = {
  model?: string;
  permissionMode?: string;
  effort?: string;
  thinking?: string;
  sessionMode?: InteractionMode | "";
};

export type PromptTemplate = {
  id: string;
  name: string;
  text: string;
  createdAt: number;
  updatedAt: number;
};

export interface MessageSearchHit {
  sessionId: string;
  messageId: string;
  role: string;
  snippet: string;
  timestamp?: string | null;
  sessionTitle: string;
  project: string;
}

export interface EnvironmentInfo {
  home: string;
  claudeDir: string;
  projectsDir: string;
  claudeDirExists: boolean;
  projectsDirExists: boolean;
  claudeVersion: string;
  node: string;
}

export interface DiagnosticsInfo {
  appVersion: string;
  nodePath: string;
  nodeVersion: string;
  claudePath: string;
  claudeVersion: string;
  sidecarAlive: boolean;
  dataDir: string;
  logPath: string;
}

export interface DependencyStatus {
  claudeFound: boolean;
  nodeFound: boolean;
  screenFound?: boolean;
  projectsDirExists?: boolean;
}

export interface Preferences {
  [key: string]: string | boolean | number;
  themeMode: string;
  showInspector: boolean;
  hideCost: boolean;
  showBadges: boolean;
  compact: boolean;
  showTools: boolean;
  expandClaude: boolean;
  expandThinking: boolean;
  language: string;
  reduceMotion: boolean;
  autoIndex: boolean;
  restoreLast: boolean;
  startView: string;
  density: string;
  defaultModel: string;
  closeBehavior: string;
  notifyDone: boolean;
  notifyPermission: boolean;
  notifyError: boolean;
  notifyTimeout: boolean;
  notifyQueue: boolean;
  notifyWaiting: boolean;
  autoRecoverRuns: boolean;
  termFontSize: number;
  termScrollback: number;
  termTheme: string;
  termCursorStyle: "bar" | "block" | "underline";
  termCursorBlink: boolean;
  termIdleMinutes: number;
  nativeTerminalLimit: number;
  multiRowTabs: boolean;
}

export interface SdkEventPayload {
  event:
    | "sdk.message"
    | "sdk.done"
    | "sdk.error"
    | "sdk.permission"
    | "sdk.sidecar_exit"
    | "sdk.delta";
  runId: string;
  sessionId?: string | null;
  text?: string;
  thinking?: string;
  requestId?: string;
  toolName?: string;
  toolUseId?: string;
  input?: unknown;
  title?: string;
  displayName?: string;
  description?: string;
  decisionReason?: string;
  blockedPath?: string;
  defaultToNo?: boolean;
  canRemember?: boolean;
  agentId?: string;
  message?: {
    type?: string;
    subtype?: string;
    parent_tool_use_id?: string | null;
    event?: {
      type?: string;
      delta?: {
        type?: string;
        text?: string;
        thinking?: string;
      };
      content_block?: {
        type?: string;
        name?: string;
      };
    };
    error?: string;
    result?: string;
    content?: Array<{
      type?: string;
      text?: string;
      thinking?: string;
      name?: string;
      id?: string;
      input?: Record<string, unknown>;
      tool_use_id?: string;
      content?: unknown;
      is_error?: boolean;
    }>;
    status?: string;
    task_id?: string;
    tool_use_id?: string;
    tool_name?: string;
    description?: string;
    summary?: string;
    subagent_type?: string;
    last_tool_name?: string;
    elapsed_time_seconds?: number;
    is_backgrounded?: boolean;
    slash_commands?: string[];
    patch?: {
      status?: string;
      description?: string;
      error?: string;
      is_backgrounded?: boolean;
    };
    usage?: {
      total_tokens?: number;
      tool_uses?: number;
      duration_ms?: number;
    };
    message?: {
      content?: Array<{
        type?: string;
        text?: string;
        thinking?: string;
        name?: string;
        id?: string;
        input?: Record<string, unknown>;
        tool_use_id?: string;
        content?: unknown;
        is_error?: boolean;
      }>;
    };
  };
  error?: {
    message: string;
    stack?: string;
  };
}

export interface PermissionRequest {
  requestId: string;
  runId: string;
  sessionId?: string | null;
  toolName: string;
  toolUseId?: string;
  input?: unknown;
  title?: string;
  displayName?: string;
  description?: string;
  decisionReason?: string;
  blockedPath?: string;
  defaultToNo?: boolean;
  canRemember?: boolean;
  createdAt: number;
}

export type PermissionRuleMatch = "command" | "path" | "origin" | "input";

export interface PermissionRule {
  id: string;
  tool: string;
  /**
   * Structured matcher. Rules without one (legacy display-summary rules) are
   * never auto-applied; they are migrated to a safe matcher on load.
   */
  match?: PermissionRuleMatch;
  value?: string;
  /** Legacy display pattern; read only for migration. */
  pattern?: string;
  scope?: "global" | "project";
  project?: string | null;
  /** Absolute session cwd used to scope project rules. */
  projectPath?: string | null;
  createdAt: number;
}

export interface PermissionAuditEntry {
  id: string;
  tool: string;
  decision: "allow" | "deny" | "remember";
  summary?: string;
  createdAt: number;
}

export interface RunHistoryEntry {
  runId: string;
  sessionId: string;
  userText: string;
  status: "running" | "stopping" | "done" | "error" | "stopped" | "interrupted";
  startedAt: number;
  endedAt?: number;
  error?: string;
  attachments?: string[];
  ackAt?: number;
  firstTokenAt?: number;
  autoRecoveredAt?: number;
}
