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
import type {
  EnvironmentInfo,
  LiveSession,
  McpConfigEntry,
  McpScope,
  MessageDto,
  MessageSearchHit,
  SessionBranchLink,
  SessionSummary,
  TagSummary,
  TranscriptPage,
} from "./types";

const now = Date.now();
const mockLiveSessions = new Set<string>();
const mockLiveStatus = new Map<string, string>();
let mockPtyStopDelay = 0;
const mockSdkCloseable = new Set<string>();
const MOCK_MODES_KEY = "cs-desktop-mock-session-modes";
function readMockModes(): Record<string, string> {
  try {
    const stored = JSON.parse(localStorage.getItem(MOCK_MODES_KEY) || "{}");
    if (stored && typeof stored === "object") return stored;
  } catch {
    // fall through to defaults
  }
  return {};
}
function writeMockModes(modes: Record<string, string>) {
  localStorage.setItem(MOCK_MODES_KEY, JSON.stringify(modes));
}
function ensureMockModes(): Record<string, string> {
  if (localStorage.getItem(MOCK_MODES_KEY) !== null) {
    return readMockModes();
  }
  const modes: Record<string, string> = {};
  for (const id of ["s1", "s2", "s3", "s4", "s5"]) {
    modes[id] = "structured";
  }
  writeMockModes(modes);
  return modes;
}

let sessions: SessionSummary[] = [
  {
    id: "s1",
    title: "Alpha planning",
    project: "alpha",
    cwd: "/tmp/alpha",
    branch: "main",
    model: "claude-sonnet-5-5",
    updatedAt: new Date(now - 60_000).toISOString(),
    createdAt: new Date(now - 3_600_000).toISOString(),
    modifiedAtMs: now - 60_000,
    messageCount: 2,
    fileSize: 4096,
    invalidLines: 0,
    firstPrompt: "Plan the alpha release",
    lastPrompt: "Continue",
    path: "/tmp/.claude/projects/alpha/s1.jsonl",
    cost: 1.25,
    hasCost: true,
    inputTokens: 120,
    outputTokens: 80,
    cacheReadTokens: 300,
    cacheCreationTokens: 10,
    toolCalls: 1,
    tools: [{ name: "Bash", count: 1 }],
    tags: ["work"],
  },
  {
    id: "s2",
    title: "Beta review",
    project: "beta",
    cwd: "/tmp/beta",
    branch: "dev",
    model: "claude-haiku-5-5",
    updatedAt: new Date(now - 86_400_000).toISOString(),
    createdAt: new Date(now - 172_800_000).toISOString(),
    modifiedAtMs: now - 86_400_000,
    messageCount: 1,
    fileSize: 2048,
    invalidLines: 0,
    firstPrompt: "Review beta",
    lastPrompt: null,
    path: "/tmp/.claude/projects/beta/s2.jsonl",
    cost: 0,
    hasCost: false,
    inputTokens: 50,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    toolCalls: 0,
    tools: [],
    tags: [],
  },
  {
    id: "s3",
    title: "Long transcript",
    project: "delta",
    cwd: "/tmp/delta",
    branch: "main",
    model: "claude-sonnet-5-5",
    updatedAt: new Date(now - 600_000).toISOString(),
    createdAt: new Date(now - 3_600_000).toISOString(),
    modifiedAtMs: now - 600_000,
    messageCount: 5,
    fileSize: 9000,
    invalidLines: 0,
    firstPrompt: "Paged message 1",
    lastPrompt: "Paged message 5",
    path: "/tmp/.claude/projects/delta/s3.jsonl",
    cost: 0,
    hasCost: true,
    inputTokens: 500,
    outputTokens: 400,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    toolCalls: 0,
    tools: [],
    tags: [],
  },
  {
    id: "s4",
    title: "Scroll memory",
    project: "epsilon",
    cwd: "/tmp/epsilon",
    branch: "main",
    model: "claude-opus-5-5",
    updatedAt: new Date(now - 90_000).toISOString(),
    createdAt: new Date(now - 3_600_000).toISOString(),
    modifiedAtMs: now - 90_000,
    messageCount: 120,
    fileSize: 64_000,
    invalidLines: 0,
    firstPrompt: "Scroll message 1",
    lastPrompt: "Scroll message 120",
    path: "/tmp/.claude/projects/epsilon/s4.jsonl",
    cost: 0,
    hasCost: false,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    toolCalls: 0,
    tools: [],
    tags: [],
  },
  {
    id: "s5",
    title: "Branch retry",
    project: "branch",
    cwd: "/tmp/branch",
    branch: "main",
    model: "claude-sonnet-5-5",
    updatedAt: new Date(now - 3 * 86_400_000).toISOString(),
    createdAt: new Date(now - 4 * 86_400_000).toISOString(),
    modifiedAtMs: now - 3 * 86_400_000,
    messageCount: 4,
    fileSize: 12_000,
    invalidLines: 0,
    firstPrompt: "First question",
    lastPrompt: "Second question",
    path: "/tmp/.claude/projects/branch/s5.jsonl",
    cost: 0,
    hasCost: false,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    toolCalls: 0,
    tools: [],
    tags: [],
  },
];

let branchLinks: Record<string, SessionBranchLink> = {};
let fullscreenToggleCount = 0;

const MOCK_PERSISTENT_PTYS_KEY = "cs-desktop-mock-persistent-ptys";

function readPersistentPtys(): string[] {
  try {
    const value = JSON.parse(
      localStorage.getItem(MOCK_PERSISTENT_PTYS_KEY) || "[]",
    );
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function writePersistentPtys(ids: string[]) {
  try {
    localStorage.setItem(MOCK_PERSISTENT_PTYS_KEY, JSON.stringify(ids));
  } catch {
    // Test-only best effort.
  }
}

let tags: TagSummary[] = [
  { id: "tag-work", name: "work", color: "t0", count: 1, createdAt: now },
  { id: "tag-review", name: "review", color: "t2", count: 0, createdAt: now },
];

const messages: Record<string, MessageDto[]> = {
  s1: [
    {
      id: "m1",
      role: "user",
      text: "Plan the alpha release",
      thinking: null,
      timestamp: new Date(now - 120_000).toISOString(),
      tools: [],
    },
    {
      id: "m2",
      role: "assistant",
      text: "I will inspect the workspace first.",
      thinking: "The user wants a release plan.",
      timestamp: new Date(now - 60_000).toISOString(),
      tools: [
        {
          id: "tool-1",
          name: "Bash",
          summary: "ls -la",
          input: { command: "ls -la" },
          output: "total 0",
          isError: false,
        },
      ],
    },
  ],
  s2: [
    {
      id: "m3",
      role: "user",
      text: "Review beta",
      thinking: null,
      timestamp: new Date(now - 86_400_000).toISOString(),
      tools: [],
    },
  ],
  s3: Array.from({ length: 5 }, (_, index) => ({
    id: `m${index + 4}`,
    role: index % 2 === 0 ? "user" : "assistant",
    text: `Paged message ${index + 1}`,
    thinking: null,
    timestamp: new Date(now - 600_000 + index * 10_000).toISOString(),
    tools: [],
  })),
  s4: Array.from({ length: 120 }, (_, index) => ({
    id: `m4-${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    text: `Scroll message ${index + 1}\n\n${"A longer paragraph keeps the virtual list tall enough to scroll.".repeat(2)}`,
    thinking: null,
    timestamp: new Date(now - 90_000 + index * 1_000).toISOString(),
    tools: [],
  })),
  s5: [
    {
      id: "u1",
      role: "user",
      text: "First question",
      thinking: null,
      timestamp: new Date(now - 3 * 86_400_000).toISOString(),
      tools: [],
      parentUuid: null,
    },
    {
      id: "a1",
      role: "assistant",
      text: "First answer",
      thinking: null,
      timestamp: new Date(now - 3 * 86_400_000 + 1000).toISOString(),
      tools: [],
      parentUuid: "u1",
    },
    {
      id: "u2",
      role: "user",
      text: "Second question",
      thinking: null,
      timestamp: new Date(now - 3 * 86_400_000 + 2000).toISOString(),
      tools: [],
      parentUuid: "a1",
    },
    {
      id: "a2",
      role: "assistant",
      text: "Second answer",
      thinking: null,
      timestamp: new Date(now - 3 * 86_400_000 + 3000).toISOString(),
      tools: [],
      parentUuid: "u2",
    },
  ],
};

function pageFor(id: string, offset = 0): TranscriptPage {
  const all = messages[id] || [];
  const start = Math.min(offset, all.length);
  const pageSize = id === "s4" ? all.length : 2;
  const page = all.slice(start, start + pageSize);
  const nextOffset = Math.min(start + page.length, all.length);
  return {
    messages: page,
    nextOffset,
    eof: nextOffset >= all.length,
    invalidLines: 0,
    startOffset: start,
    hasEarlier: start > 0,
    toolUpdates: [],
  };
}

function tailFor(id: string): TranscriptPage {
  const all = messages[id] || [];
  const start = id === "s4" ? 0 : Math.max(0, all.length - 2);
  return {
    messages: all.slice(start),
    nextOffset: all.length,
    eof: true,
    invalidLines: 0,
    startOffset: start,
    hasEarlier: start > 0,
    toolUpdates: [],
  };
}

function beforeFor(id: string, before: number): TranscriptPage {
  const all = messages[id] || [];
  const end = Math.max(0, Math.min(before, all.length));
  return {
    messages: all.slice(0, end),
    nextOffset: end,
    eof: true,
    invalidLines: 0,
    startOffset: 0,
    hasEarlier: false,
    toolUpdates: [],
  };
}

export function installTauriMock() {
  const callbacks = new Map<number, (...args: unknown[]) => void>();
  const eventHandlers = new Map<string, number>();
  const activeRuns = new Map<string, number[]>();
  const permissionRuns = new Map<string, string>();
  let lastPermissionResponse: Record<string, unknown> = {};
  let lastForkArgs: Record<string, unknown> = {};
  let sdkHostCold = false;
  let mcpConfigServers: McpConfigEntry[] = [
    {
      name: "mock-mcp",
      scope: "project",
      path: "/tmp/alpha/.mcp.json",
      approved: true,
      config: {
        type: "stdio",
        command: "npx",
        args: ["-y", "mock-mcp"],
        env: { TOKEN: "super-secret-token" },
      },
    },
  ];
  let callbackId = 1;
  let eventId = 1;

  (window as unknown as {
    __TAURI_EVENT_PLUGIN_INTERNALS__: {
      unregisterListener: (event: string, id: number) => void;
    };
  }).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (_event, id) => {
      callbacks.delete(Number(id));
    },
  };

  const internals = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" },
    },
    transformCallback(callback: (...args: unknown[]) => void, once = false) {
      const id = callbackId++;
      callbacks.set(id, (...args) => {
        callback(...args);
        if (once) callbacks.delete(id);
      });
      return id;
    },
    unregisterCallback(id: number) {
      callbacks.delete(id);
    },
    convertFileSrc(value: string) {
      return value;
    },
    async invoke(cmd: string, args: Record<string, unknown> = {}) {
      switch (cmd) {
        case "refresh_index":
        case "rebuild_index":
        case "rescan_project_index":
        case "list_sessions": {
          const query = String(args.query || "").toLowerCase();
          if (!query) return sessions;
          return sessions.filter((session) =>
            [session.title, session.project, session.cwd, session.firstPrompt]
              .filter(Boolean)
              .some((value) => String(value).toLowerCase().includes(query)),
          );
        }
        case "list_tags":
          return tags;
        case "list_session_branches":
          return Object.values(branchLinks).sort(
            (left, right) => left.createdAt - right.createdAt,
          );
        case "mock_clear_branch_links":
          branchLinks = {};
          return null;
        case "record_session_branch": {
          const sessionId = String(args.sessionId || "");
          const parentId = String(args.parentId || "");
          if (!sessionId || !parentId || sessionId === parentId) {
            throw new Error("invalid session branch");
          }
          branchLinks[sessionId] = {
            sessionId,
            parentId,
            sourceMessageId: args.sourceMessageId
              ? String(args.sourceMessageId)
              : null,
            kind: String(args.kind || "fork"),
            label: args.label ? String(args.label) : null,
            createdAt: Date.now(),
          };
          return null;
        }
        case "environment_info":
          return {
            home: "/Users/test",
            claudeDir: "/Users/test/.claude",
            projectsDir: "/Users/test/.claude/projects",
            claudeDirExists: true,
            projectsDirExists: true,
            claudeVersion: "mock",
            node: "v22.0.0",
          } satisfies EnvironmentInfo;
        case "get_session_modes":
          return ensureMockModes();
        case "set_session_mode": {
          const modes = ensureMockModes();
          modes[String(args.sessionId)] = String(args.mode);
          writeMockModes(modes);
          return null;
        }
        case "mock_set_session_mode": {
          const modes = ensureMockModes();
          modes[String(args.sessionId)] = String(args.mode);
          writeMockModes(modes);
          return null;
        }
        case "mock_clear_session_mode": {
          const modes = ensureMockModes();
          delete modes[String(args.sessionId)];
          writeMockModes(modes);
          return null;
        }
        case "live_sessions":
          return [...mockLiveSessions].map(
            (sessionId, index): LiveSession => ({
              pid: 9000 + index,
              sessionId,
              cwd: "/tmp",
              name: sessionId,
              status: mockLiveStatus.get(sessionId) || "idle",
              startedAt: now,
              updatedAt: Date.now(),
              waitingFor: null,
            }),
          );
        case "search_index_status":
        case "ensure_search_index":
        case "clear_search_index":
          return { total: sessions.length, indexed: sessions.length, pending: 0 };
        case "cancel_search_index":
          return null;
        case "search_messages": {
          const query = String(args.query || "").toLowerCase();
          const limit = Number(args.limit || 30);
          return sessions
            .flatMap((session) =>
              (messages[session.id] || [])
                .filter((message) =>
                  `${message.text} ${message.thinking || ""}`
                    .toLowerCase()
                    .includes(query),
                )
                .map(
                  (message): MessageSearchHit => ({
                    sessionId: session.id,
                    messageId: message.id,
                    role: message.role,
                    snippet: message.text.slice(0, 160),
                    timestamp: message.timestamp,
                    sessionTitle: session.title,
                    project: session.project,
                  }),
                ),
            )
            .slice(0, limit);
        }
        case "get_session_messages_page":
          return pageFor(String(args.sessionId), Number(args.offset || 0));
        case "get_session_messages_tail":
          return tailFor(String(args.sessionId));
        case "get_session_messages_after": {
          const sessionId = String(args.sessionId);
          const all = messages[sessionId] || [];
          const offset = Number(args.offset || 0);
          if (offset > all.length) {
            return {
              messages: [],
              toolUpdates: [],
              nextOffset: all.length,
              restarted: true,
              invalidLines: 0,
            };
          }
          return {
            messages: all.slice(offset),
            toolUpdates: [],
            nextOffset: all.length,
            restarted: false,
            invalidLines: 0,
          };
        }
        case "mock_append_session_message": {
          const sessionId = String(args.sessionId);
          const all = messages[sessionId] || [];
          messages[sessionId] = [
            ...all,
            {
              id: `external-${sessionId}-${all.length}-${Date.now()}`,
              role: "assistant",
              text: String(args.text || "External update"),
              thinking: null,
              timestamp: new Date().toISOString(),
              tools: [],
            },
          ];
          return null;
        }
        case "set_app_menu":
          return null;
        case "toggle_fullscreen":
          fullscreenToggleCount += 1;
          return true;
        case "mock_last_fullscreen_toggle":
          return fullscreenToggleCount;
        case "read_clipboard_text":
          return "";
        case "save_pasted_image":
          return "/tmp/pasted-image.png";
        case "mock_emit_tray": {
          const event = String(args.event);
          const handler = eventHandlers.get(event);
          if (handler != null) {
            callbacks.get(handler)?.({
              event,
              id: eventId++,
              payload: args.payload || {},
            });
          }
          return null;
        }
        case "mock_last_permission_response": {
          return lastPermissionResponse;
        }
        case "mock_set_sdk_host_cold": {
          sdkHostCold = Boolean(args.cold);
          return { ok: true };
        }
        case "mock_last_fork": {
          return lastForkArgs;
        }
        case "mock_emit_sidecar_exit": {
          const handler = eventHandlers.get("sdk://event");
          if (handler != null) {
            callbacks.get(handler)?.({
              event: "sdk://event",
              id: eventId++,
              payload: { event: "sdk.sidecar_exit", runId: "" },
            });
          }
          return null;
        }
        case "mock_emit_index_changed": {
          const handler = eventHandlers.get("index://changed");
          if (handler != null) {
            callbacks.get(handler)?.({
              event: "index://changed",
              id: eventId++,
              payload: { paths: args.paths || [] },
            });
          }
          return null;
        }
        case "get_session_messages_before":
          return beforeFor(
            String(args.sessionId),
            Number(args.before || 0),
          );
        case "get_session_recent_messages":
        case "get_session_messages":
        case "get_session_messages_full":
          return messages[String(args.sessionId)] || [];
        case "set_session_tag": {
          const sessionId = String(args.sessionId);
          const tag = tags.find((item) => item.id === String(args.tagId));
          if (!tag) return null;
          sessions = sessions.map((session) =>
            session.id === sessionId
              ? {
                  ...session,
                  tags: args.enabled
                    ? [...new Set([...session.tags, tag.name])]
                    : session.tags.filter((name) => name !== tag.name),
                }
              : session,
          );
          return null;
        }
        case "sdk_fork_session": {
          lastForkArgs = { ...args };
          const source = sessions.find(
            (session) => session.id === String(args.sessionId),
          );
          const id = `fork-${Date.now()}`;
          if (source) {
            const sourceMessages = messages[source.id] || [];
            let copied = sourceMessages;
            if (args.upToMessageId) {
              const index = sourceMessages.findIndex(
                (message) => message.id === String(args.upToMessageId),
              );
              if (index >= 0) copied = sourceMessages.slice(0, index + 1);
            }
            sessions = [
              {
                ...source,
                id,
                title: String(args.title || `${source.title} (fork)`),
                path: `/tmp/.claude/projects/${source.project}/${id}.jsonl`,
                messageCount: copied.length,
                modifiedAtMs: Date.now(),
                updatedAt: new Date().toISOString(),
                firstPrompt: copied[0]?.text || source.firstPrompt,
              },
              ...sessions,
            ];
            messages[id] = copied.map((message, index) => ({
              ...message,
              id: `${id}-${index}`,
            }));
          }
          return { sessionId: id };
        }
        case "sdk_rename_session": {
          const sessionId = String(args.sessionId);
          sessions = sessions.map((session) =>
            session.id === sessionId
              ? { ...session, title: String(args.title) }
              : session,
          );
          return { ok: true };
        }
        case "find_subagent_transcripts":
          return [
            {
              agentId: "a-mock",
              agentType: "Explore",
              description: "Inspect files",
              toolUseId: String(args.toolUseId || ""),
              path: "/tmp/mock-subagents/agent-a-mock.jsonl",
            },
          ];
        case "read_subagent_messages":
          return [
            {
              id: "subagent-user-1",
              role: "user",
              text: "Inspect the workspace files",
              tools: [],
            },
            {
              id: "subagent-assistant-1",
              role: "assistant",
              text: "The workspace contains two files.",
              tools: [
                {
                  id: "subtask-1",
                  name: "Task",
                  summary: "Nested explore",
                  input: {},
                  output: null,
                  isError: false,
                },
              ],
            },
          ];
        case "search_mention_files": {
          const query = String(args.query || "").toLowerCase();
          return ["src/App.tsx", "src/lib.ts", "README.md"].filter((file) =>
            file.toLowerCase().includes(query),
          );
        }
        case "sdk_list_commands":
          return {
            commands: [
              {
                name: "clear",
                description: "Clear the conversation history",
                argumentHint: "",
                builtin: true,
              },
              {
                name: "review",
                description: "Review a pull request or local changes",
                argumentHint: "[path]",
                builtin: true,
              },
            ],
          };
        case "start_sdk_query": {
          const runId = String(args.runId);
          const handler = eventHandlers.get("sdk://event");
          const emit = (payload: Record<string, unknown>) => {
            if (handler == null) return;
            callbacks.get(handler)?.({
              event: "sdk://event",
              id: eventId++,
              payload,
            });
          };
          if (String(args.prompt || "").includes("use tool")) {
            const timers = [
              window.setTimeout(() => {
                emit({
                  event: "sdk.message",
                  runId,
                  sessionId: args.sessionId,
                  message: {
                    type: "assistant",
                    message: {
                      content: [
                        { type: "text", text: "Let me check." },
                        {
                          type: "tool_use",
                          id: "tool-live-1",
                          name: "Bash",
                          input: { command: "ls" },
                        },
                      ],
                    },
                  },
                });
              }, 30),
              window.setTimeout(() => {
                emit({
                  event: "sdk.message",
                  runId,
                  sessionId: args.sessionId,
                  message: {
                    type: "system",
                    subtype: "task_started",
                    task_id: "task-1",
                    tool_use_id: "tool-live-1",
                    description: "Inspect files",
                    subagent_type: "Explore",
                    is_backgrounded: true,
                  },
                });
              }, 50),
              window.setTimeout(() => {
                emit({
                  event: "sdk.message",
                  runId,
                  sessionId: args.sessionId,
                  message: {
                    type: "tool_progress",
                    tool_use_id: "tool-live-1",
                    tool_name: "Bash",
                    elapsed_time_seconds: 2,
                  },
                });
              }, 70),
              window.setTimeout(() => {
                emit({
                  event: "sdk.message",
                  runId,
                  sessionId: args.sessionId,
                  message: {
                    type: "user",
                    message: {
                      content: [
                        {
                          type: "tool_result",
                          tool_use_id: "tool-live-1",
                          content: "file-a\nfile-b",
                        },
                      ],
                    },
                  },
                });
              }, 100),
              window.setTimeout(() => {
                emit({
                  event: "sdk.message",
                  runId,
                  sessionId: args.sessionId,
                  message: {
                    type: "system",
                    subtype: "task_notification",
                    task_id: "task-1",
                    status: "completed",
                    summary: "Inspection complete",
                    usage: { total_tokens: 1200, duration_ms: 2400 },
                  },
                });
              }, 130),
              window.setTimeout(() => {
                emit({ event: "sdk.done", runId });
              }, 800),
            ];
            activeRuns.set(runId, timers);
            return { ok: true, runId };
          }
          if (String(args.prompt || "").includes("needs plan")) {
            permissionRuns.set("perm-plan", runId);
            const timers = [
              window.setTimeout(() => {
                emit({
                  event: "sdk.delta",
                  runId,
                  sessionId: args.sessionId,
                  text: "# Release plan\n\n1. Inspect the repo\n2. Run the tests\n",
                  thinking: "",
                });
              }, 20),
              window.setTimeout(() => {
                emit({
                  event: "sdk.permission",
                  runId,
                  sessionId: args.sessionId,
                  requestId: "perm-plan",
                  toolName: "ExitPlanMode",
                  toolUseId: "tool-plan-1",
                  input: {},
                  title: "Claude is ready to exit plan mode",
                  displayName: "ExitPlanMode",
                  canRemember: false,
                });
              }, 80),
            ];
            activeRuns.set(runId, timers);
            return { ok: true, runId };
          }
          if (String(args.prompt || "").includes("needs permission")) {
            const requestId = "perm-1";
            permissionRuns.set(requestId, runId);
            const timers = [
              window.setTimeout(() => {
                emit({
                  event: "sdk.permission",
                  runId,
                  sessionId: args.sessionId,
                  requestId,
                  toolName: "Bash",
                  toolUseId: "tool-perm-1",
                  input: { command: "rm -rf ./tmp" },
                  title: "Claude wants to run a command",
                  displayName: "Bash",
                  canRemember: true,
                });
              }, 40),
            ];
            activeRuns.set(runId, timers);
            return { ok: true, runId };
          }
          if (String(args.prompt || "").includes("needs code")) {
            const timers = [
              window.setTimeout(() => {
                emit({
                  event: "sdk.delta",
                  runId,
                  sessionId: args.sessionId,
                  text: "```ts\nconst answer = 42;\n```",
                  thinking: "",
                });
              }, 30),
              window.setTimeout(() => {
                emit({ event: "sdk.done", runId });
              }, 120),
            ];
            activeRuns.set(runId, timers);
            return { ok: true, runId };
          }
          if (String(args.prompt || "").includes("needs multiedit")) {
            const requestId = "perm-multiedit";
            permissionRuns.set(requestId, runId);
            const timers = [
              window.setTimeout(() => {
                emit({
                  event: "sdk.permission",
                  runId,
                  sessionId: args.sessionId,
                  requestId,
                  toolName: "MultiEdit",
                  toolUseId: "tool-multiedit-1",
                  input: {
                    file_path: "/tmp/multi.ts",
                    edits: [
                      {
                        old_string: "const first = 1;",
                        new_string: "const first = 2;",
                      },
                      {
                        old_string: "const second = 3;",
                        new_string: "const second = 4;",
                      },
                      {
                        old_string: "const third = 5;",
                        new_string: "const third = 6;",
                      },
                    ],
                  },
                  title: "Claude wants to make multiple edits",
                  displayName: "MultiEdit",
                  canRemember: true,
                });
              }, 40),
            ];
            activeRuns.set(runId, timers);
            return { ok: true, runId };
          }
          if (String(args.prompt || "").includes("needs edit")) {
            const requestId = "perm-edit";
            permissionRuns.set(requestId, runId);
            const timers = [
              window.setTimeout(() => {
                emit({
                  event: "sdk.permission",
                  runId,
                  sessionId: args.sessionId,
                  requestId,
                  toolName: "Edit",
                  toolUseId: "tool-edit-1",
                  input: {
                    file_path: "/tmp/example.ts",
                    old_string: "const answer = 1;",
                    new_string: "const answer = 2;",
                  },
                  title: "Claude wants to edit a file",
                  displayName: "Edit",
                  canRemember: false,
                });
              }, 40),
            ];
            activeRuns.set(runId, timers);
            return { ok: true, runId };
          }
          if (String(args.prompt || "").includes("long stream")) {
            const timers: number[] = [];
            for (let index = 0; index < 40; index += 1) {
              timers.push(
                window.setTimeout(() => {
                  emit({
                    event: "sdk.delta",
                    runId,
                    sessionId: args.sessionId,
                    text: `Streaming paragraph ${index + 1}. ${"The quick brown fox jumps over the lazy dog. ".repeat(6)}\n\n`,
                    thinking: "",
                  });
                }, 30 + index * 40),
              );
            }
            timers.push(
              window.setTimeout(() => {
                emit({ event: "sdk.done", runId });
              }, 30 + 40 * 40 + 80),
            );
            activeRuns.set(runId, timers);
            return { ok: true, runId };
          }
          const timers = [
            window.setTimeout(() => {
              emit({
                event: "sdk.delta",
                runId,
                sessionId: args.sessionId,
                text: "Mock ",
                thinking: "",
              });
            }, 30),
            window.setTimeout(() => {
              emit({
                event: "sdk.delta",
                runId,
                sessionId: args.sessionId,
                text: "response",
                thinking: "",
              });
            }, 70),
          ];
          activeRuns.set(runId, timers);
          return { ok: true, runId };
        }
        case "respond_sdk_permission": {
          const requestId = String(args.requestId);
          lastPermissionResponse = { ...args };
          const runId = permissionRuns.get(requestId);
          permissionRuns.delete(requestId);
          if (!runId) return { ok: false };
          const handler = eventHandlers.get("sdk://event");
          const emit = (payload: Record<string, unknown>) => {
            if (handler == null) return;
            callbacks.get(handler)?.({
              event: "sdk://event",
              id: eventId++,
              payload,
            });
          };
          emit({
            event: "sdk.delta",
            runId,
            message: undefined,
            text:
              args.behavior === "allow"
                ? "Permission granted"
                : "Permission denied",
            thinking: "",
          });
          emit({ event: "sdk.done", runId });
          return { ok: true };
        }
        case "sync_sdk_permission_rules":
          return { ok: true };
        case "cancel_sdk_pending_permissions":
          return { ok: true, cancelled: 0 };
        case "stop_sdk_query": {
          const runId = String(args.runId);
          const timers = activeRuns.get(runId) || [];
          timers.forEach((timer) => window.clearTimeout(timer));
          activeRuns.delete(runId);
          const handler = eventHandlers.get("sdk://event");
          if (handler != null) {
            callbacks.get(handler)?.({
              event: "sdk://event",
              id: eventId++,
              payload: {
                event: "sdk.done",
                runId,
              },
            });
          }
          return { ok: true, stopped: true };
        }
        case "ui_ready":
        case "resume_claude_session":
        case "reveal_path":
        case "open_path":
        case "open_app_log":
        case "open_app_data_dir":
        case "start_pty": {
          const ptyId = String(args.id);
          const persistent = readPersistentPtys();
          const reused = persistent.includes(ptyId);
          if (!reused) writePersistentPtys([...persistent, ptyId]);
          return {
            reused,
            instance: 1,
            data: "",
            seq: 0,
            cols: Number(args.cols) || 80,
            rows: Number(args.rows) || 24,
            running: true,
          };
        }
        case "pty_running":
          return readPersistentPtys().includes(String(args.id));
        case "persistent_pty_info":
          return {
            supported: true,
            ids: readPersistentPtys()
              .map((id) => id.replace(/^native-/, ""))
              .filter(Boolean),
          };
        case "mock_clear_persistent_ptys":
          writePersistentPtys([]);
          return null;
        case "mock_set_pty_stop_delay":
          mockPtyStopDelay = Math.max(0, Number(args.ms) || 0);
          return null;
        case "stop_pty": {
          const ptyId = String(args.id);
          writePersistentPtys(
            readPersistentPtys().filter((value) => value !== ptyId),
          );
          if (mockPtyStopDelay) {
            await new Promise((resolve) =>
              window.setTimeout(resolve, mockPtyStopDelay),
            );
          }
          return null;
        }
        case "is_session_live": {
          const sessionId = String(args.sessionId);
          if (!mockLiveSessions.has(sessionId)) return false;
          // Model the backend's exclusion of Claude processes owned by this
          // app's own persistent screen sessions.
          return !readPersistentPtys().includes(`native-${sessionId}`);
        }
        case "mock_set_live_session": {
          const sessionId = String(args.sessionId);
          if (args.live) {
            mockLiveSessions.add(sessionId);
            mockLiveStatus.set(
              sessionId,
              typeof args.status === "string" ? args.status : "idle",
            );
          } else {
            mockLiveSessions.delete(sessionId);
            mockLiveStatus.delete(sessionId);
          }
          return null;
        }
        case "mock_set_sdk_closeable":
          if (args.closeable) mockSdkCloseable.add(String(args.sessionId));
          else mockSdkCloseable.delete(String(args.sessionId));
          return null;
        case "sdk_close_session": {
          const sessionId = String(args.sessionId);
          if (!mockSdkCloseable.has(sessionId)) return { closed: false };
          mockSdkCloseable.delete(sessionId);
          mockLiveSessions.delete(sessionId);
          mockLiveStatus.delete(sessionId);
          return { closed: true };
        }
        case "dependency_status":
          return {
            claudeFound: true,
            nodeFound: true,
            screenFound: true,
            projectsDirExists: true,
          };
        case "diagnostics_info":
          return {
            appVersion: "0.1.0",
            nodePath: "/opt/homebrew/bin/node",
            nodeVersion: "v23.10.0",
            claudePath: "/Users/demo/.local/bin/claude",
            claudeVersion: "2.1.319 (Claude Code)",
            sidecarAlive: true,
            dataDir: "/tmp/claude-sessions-data",
            logPath: "/tmp/claude-sessions-data/app.log",
          };
        case "set_sdk_permission_mode":
          return { ok: true, mode: String(args.mode) };
        case "rewind_sdk_files":
          return {
            ok: true,
            canRewind: true,
            filesChanged: ["/tmp/example.ts"],
            insertions: args.dryRun ? 2 : 0,
            deletions: args.dryRun ? 1 : 0,
          };
        case "mcp_config_list":
          return mcpConfigServers;
        case "mcp_config_save": {
          const scope = String(args.scope) as McpScope;
          const name = String(args.name);
          const previousName = args.previousName
            ? String(args.previousName)
            : null;
          const previousScope = args.previousScope
            ? (String(args.previousScope) as McpScope)
            : null;
          if (previousName && previousScope) {
            mcpConfigServers = mcpConfigServers.filter(
              (server) =>
                !(server.name === previousName && server.scope === previousScope),
            );
          }
          const cwd = args.cwd ? String(args.cwd) : "";
          const path =
            scope === "project"
              ? `${cwd}/.mcp.json`
              : `${cwd || "/tmp"}/.claude.json`;
          mcpConfigServers = [
            ...mcpConfigServers.filter(
              (server) => !(server.name === name && server.scope === scope),
            ),
            {
              name,
              scope,
              path,
              approved: scope === "project" ? true : null,
              config: structuredClone(
                (args.config ?? {}) as McpConfigEntry["config"],
              ),
            },
          ];
          return { path, warning: null };
        }
        case "mcp_config_delete": {
          const scope = String(args.scope) as McpScope;
          const name = String(args.name);
          const before = mcpConfigServers.length;
          mcpConfigServers = mcpConfigServers.filter(
            (server) => !(server.name === name && server.scope === scope),
          );
          return {
            path:
              scope === "project"
                ? `${String(args.cwd || "")}/.mcp.json`
                : `${String(args.cwd || "/tmp")}/.claude.json`,
            removed: mcpConfigServers.length < before,
            warning: null,
          };
        }
        case "sdk_mcp_status":
          if (sdkHostCold) return { available: false, servers: [] };
          return {
            available: true,
            servers: [
              {
                name: "mock-mcp",
                status: "connected",
                serverInfo: { name: "Mock MCP", version: "1.0" },
                scope: "project",
                tools: [{ name: "search", description: "Search docs" }],
              },
            ],
          };
        case "sdk_mcp_reconnect":
        case "sdk_mcp_toggle":
          return { ok: true };
        case "sdk_agents":
          if (sdkHostCold) return { available: false, agents: [] };
          return {
            available: true,
            agents: [
              {
                name: "Explore",
                description: "Codebase search specialist",
                model: "haiku",
              },
            ],
          };
        case "sdk_skills":
          if (sdkHostCold) return { available: false, skills: [] };
          return {
            available: true,
            skills: [
              {
                name: "clear",
                description: "Clear the conversation history",
                argumentHint: "",
                builtin: true,
              },
            ],
          };
        case "sdk_context_usage":
          if (sdkHostCold) return { available: false };
          return {
            available: true,
            usage: {
              percentage: 42,
              totalTokens: 42000,
              maxTokens: 100000,
              autoCompactThreshold: 80000,
              isAutoCompactEnabled: true,
              model: "claude-sonnet-5-5",
            },
          };
        case "sdk_supported_models":
          if (sdkHostCold) return { models: [] };
          return {
            models: [
              {
                value: "claude-sonnet-5-5",
                displayName: "Sonnet 5.5",
                supportsEffort: true,
                supportedEffortLevels: ["low", "medium", "high"],
              },
              {
                value: "claude-haiku-5-5",
                displayName: "Haiku 5.5",
              },
            ],
          };
        case "set_sdk_model":
        case "set_sdk_effort":
        case "set_sdk_thinking_tokens":
          if (sdkHostCold) return { ok: false, reason: "no session host" };
          return { ok: true };
        case "stop_sdk_task":
          return { ok: true };
        case "background_sdk_task":
          return { ok: true, backgrounded: true };
        case "validate_tool_path":
          return { path: String(args.path), version: "mock 1.0" };
        case "set_runtime_paths":
          return {
            claudePath: args.claudePath || null,
            nodePath: args.nodePath || null,
            configPath: "/tmp/runtime-paths.json",
          };
        case "restart_runtimes":
          return null;
        case "read_app_log":
          return "[mock] frontend diagnostics ready";
        case "clear_app_log":
          return null;
        case "plugin:notification|is_permission_granted":
          return false;
        case "write_pty":
        case "resize_pty":
        case "set_close_behavior":
        case "notify":
        case "backup_index":
        case "cancel_index":
        case "plugin:event|unlisten":
        case "set_tag_color":
        case "write_export_file":
        case "log_frontend_error":
          return null;
        case "plugin:event|listen":
          eventHandlers.set(String(args.event), Number(args.handler));
          return eventId++;
        case "plugin:dialog|open":
          return localStorage.getItem("cs-desktop-mock-dialog") || "/tmp/alpha";
        case "plugin:dialog|save":
          return "/tmp/export.json";
        case "launch_claude_session": {
          const id = `new-${Date.now()}`;
          const cwd = String(args.cwd || "/tmp/new");
          sessions = [
            {
              ...sessions[0],
              id,
              title: String(args.title || "New session"),
              project: cwd.split("/").filter(Boolean).pop() || "new",
              cwd,
              model: String(args.model || sessions[0].model),
              updatedAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
              modifiedAtMs: Date.now(),
              path: `${cwd}/.claude-mock/${id}.jsonl`,
              tags: [],
            },
            ...sessions,
          ];
          messages[id] = [];
          return id;
        }
        case "delete_session": {
          const id = String(args.sessionId);
          sessions = sessions.filter((session) => session.id !== id);
          delete branchLinks[id];
          writePersistentPtys(
            readPersistentPtys().filter(
              (value) => value !== `native-${id}`,
            ),
          );
          return null;
        }
        case "create_tag": {
          const tag: TagSummary = {
            id: `tag-${Date.now()}`,
            name: String(args.name),
            color: String(args.color || "t0"),
            count: 0,
            createdAt: Date.now(),
          };
          tags = [...tags, tag];
          return tag;
        }
        case "rename_tag": {
          const id = String(args.id);
          tags = tags.map((tag) =>
            tag.id === id ? { ...tag, name: String(args.name) } : tag,
          );
          return tags;
        }
        case "delete_tag":
          tags = tags.filter((tag) => tag.id !== String(args.id));
          return tags;
        case "merge_tags":
          return tags;
        default:
          return null;
      }
    },
  };

  (window as unknown as { __TAURI_INTERNALS__: typeof internals }).__TAURI_INTERNALS__ =
    internals;
}
