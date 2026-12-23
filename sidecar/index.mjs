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

import { createInterface } from "node:readline";
import { execFileSync } from "node:child_process";
import process from "node:process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { matchesRule } from "./permissionRules.mjs";
import {
  forkSession,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  query,
  renameSession,
} from "@anthropic-ai/claude-agent-sdk";

const write = (payload) => {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
};

const pendingPermissions = new Map();
const SUPPORTED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_ATTACHMENT_BYTES = 2 * 1024 * 1024;

function pidLooksLikeClaude(pid) {
  try {
    const command = execFileSync(
      "ps",
      ["-p", String(pid), "-o", "command="],
      { encoding: "utf8", timeout: 1500 },
    ).toLowerCase();
    return command.includes("claude");
  } catch {
    return false;
  }
}

function externalSessionLive(sessionId) {
  if (!sessionId) return false;
  let entries;
  try {
    entries = readdirSync(join(homedir(), ".claude", "sessions"));
  } catch {
    return false;
  }
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    try {
      const data = JSON.parse(
        readFileSync(join(homedir(), ".claude", "sessions", name), "utf8"),
      );
      if (String(data.sessionId || "") !== sessionId) continue;
      const pid = Number(data.pid) || 0;
      if (!pid) continue;
      try {
        process.kill(pid, 0);
        return pidLooksLikeClaude(pid);
      } catch (error) {
        if (error?.code === "EPERM") return pidLooksLikeClaude(pid);
      }
    } catch {
      // Ignore partial/unreadable live registry files.
    }
  }
  return false;
}

function resolveClaudeExecutable() {
  const explicit = process.env.CLAUDE_CODE_EXECUTABLE;
  if (explicit && statSafe(explicit)) return explicit;
  const candidates = [];
  for (const directory of (process.env.PATH || "").split(delimiter)) {
    if (directory) candidates.push(join(directory, "claude"));
  }
  const home = homedir();
  candidates.push(
    join(home, ".local", "bin", "claude"),
    join(home, ".claude", "local", "claude"),
    join(home, ".npm-global", "bin", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    "/usr/bin/claude",
  );
  for (const candidate of candidates) {
    if (statSafe(candidate)) return candidate;
  }
  return undefined;
}

function statSafe(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const CLAUDE_EXECUTABLE = resolveClaudeExecutable();

const errorPayload = (id, error) => ({
  id,
  error: {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  },
});

const PERMISSION_MODES = new Set([
  "auto",
  "default",
  "acceptEdits",
  "plan",
  "dontAsk",
]);
const EFFORT_LEVELS = new Set(["low", "medium", "high", "xhigh", "max"]);
// One persistent Claude process per session. The async input queue lets a
// session handle multiple turns without respawning the CLI; every emitted
// event is tagged with the runId that owns the current turn.
const sessionHosts = new Map();
const runHosts = new Map();
const HOST_IDLE_MS = 10 * 60 * 1000;
const MAX_SESSION_HOSTS = 4;

function createMessageQueue() {
  const values = [];
  const waiters = [];
  let closed = false;
  return {
    push(value) {
      if (closed) return false;
      const waiter = waiters.shift();
      if (waiter) waiter({ value, done: false });
      else values.push(value);
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      while (waiters.length) waiters.shift()({ value: undefined, done: true });
    },
    async *stream() {
      while (true) {
        if (values.length) {
          yield values.shift();
          continue;
        }
        const next = await new Promise((resolve) => waiters.push(resolve));
        if (next.done) return;
        yield next.value;
      }
    },
  };
}

function buildUserMessage(prompt, contentBlocks) {
  return {
    type: "user",
    message: {
      role: "user",
      content: contentBlocks.length
        ? [{ type: "text", text: String(prompt) }, ...contentBlocks]
        : String(prompt),
    },
    parent_tool_use_id: null,
  };
}

function readAttachmentBlocks(inputs) {
  const blocks = [];
  for (const attachment of inputs) {
    const path = String(attachment?.path || "");
    const mediaType = String(attachment?.mediaType || "");
    const name = String(attachment?.name || "");
    const info = statSync(path);
    if (!info.isFile()) throw new Error(`Attachment is not a file: ${path}`);
    if (SUPPORTED_IMAGE_TYPES.has(mediaType)) {
      if (info.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(`Attachment is too large (max 20 MB): ${path}`);
      }
      blocks.push({
        type: "image",
        source: {
          type: "base64",
          media_type: mediaType,
          data: readFileSync(path).toString("base64"),
        },
      });
      continue;
    }
    if (mediaType === "application/pdf") {
      if (info.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(`PDF is too large (max 20 MB): ${path}`);
      }
      blocks.push({
        type: "document",
        title: name || undefined,
        source: {
          type: "base64",
          media_type: "application/pdf",
          data: readFileSync(path).toString("base64"),
        },
      });
      continue;
    }
    if (mediaType.startsWith("text/") || mediaType === "application/json") {
      if (info.size > MAX_TEXT_ATTACHMENT_BYTES) {
        throw new Error(`Text attachment is too large (max 2 MB): ${path}`);
      }
      blocks.push({
        type: "document",
        title: name || undefined,
        source: {
          type: "text",
          media_type: "text/plain",
          data: readFileSync(path, "utf8"),
        },
      });
      continue;
    }
    throw new Error(`Unsupported attachment type: ${mediaType || path}`);
  }
  return blocks;
}

function emitHost(host, payload, runId = host.activeRunId) {
  write({
    ...payload,
    event: payload.event,
    runId: runId || "",
    sessionId: host.sessionId ?? null,
  });
}

// Text/thinking deltas arrive far faster than the UI needs them. Coalesce
// them for up to 16ms while preserving the host's byte order.
function flushHostDelta(host) {
  if (host.deltaTimer) {
    clearTimeout(host.deltaTimer);
    host.deltaTimer = null;
  }
  const { text, thinking } = host.delta;
  if (!text && !thinking) return;
  host.delta = { text: "", thinking: "" };
  emitHost(host, { event: "sdk.delta", text, thinking });
}

function scheduleHostDelta(host) {
  if (host.deltaTimer) return;
  host.deltaTimer = setTimeout(() => {
    host.deltaTimer = null;
    flushHostDelta(host);
  }, 16);
  host.deltaTimer.unref?.();
}

function emitHostMessage(host, message) {
  if (
    message?.type === "stream_event" &&
    message.event?.type === "content_block_delta"
  ) {
    const delta = message.event.delta;
    if (delta?.type === "text_delta") {
      host.delta.text += delta.text || "";
      scheduleHostDelta(host);
      return;
    }
    if (delta?.type === "thinking_delta") {
      host.delta.thinking += delta.thinking || "";
      scheduleHostDelta(host);
      return;
    }
  }
  flushHostDelta(host);
  emitHost(host, { event: "sdk.message", message });
}

function denyPermissionsForRun(host, runId, message) {
  for (const [requestId, pending] of pendingPermissions) {
    if (pending.hostKey !== host.key) continue;
    if (runId && pending.runId !== runId) continue;
    pendingPermissions.delete(requestId);
    pending.cleanup();
    pending.resolve({
      behavior: "deny",
      message: message || "The run ended before permission was granted.",
      toolUseID: pending.toolUseID,
    });
  }
}

function scheduleIdleClose(host) {
  if (host.closed || !host.sessionId) return;
  if (host.idleTimer) clearTimeout(host.idleTimer);
  host.idleTimer = setTimeout(() => closeHost(host), HOST_IDLE_MS);
  host.idleTimer.unref?.();
}

function finishRun(host, runId, permissionMessage) {
  if (!runId || host.activeRunId !== runId) return;
  flushHostDelta(host);
  host.activeRunId = null;
  host.lastUsed = Date.now();
  runHosts.delete(runId);
  denyPermissionsForRun(host, runId, permissionMessage);
  emitHost(host, { event: "sdk.done" }, runId);
  if (!host.sessionId) {
    closeHost(host);
    return;
  }
  scheduleIdleClose(host);
}

function closeHost(host, { emitDone = false } = {}) {
  if (host.closed) return;
  host.closed = true;
  if (host.deltaTimer) {
    clearTimeout(host.deltaTimer);
    host.deltaTimer = null;
  }
  if (host.idleTimer) {
    clearTimeout(host.idleTimer);
    host.idleTimer = null;
  }
  const runId = host.activeRunId;
  flushHostDelta(host);
  host.activeRunId = null;
  denyPermissionsForRun(host, runId, "Session closed.");
  try {
    host.queue.close();
  } catch {
    // Best-effort cleanup.
  }
  try {
    host.abortController.abort();
  } catch {
    // Best-effort cleanup.
  }
  try {
    host.query?.close();
  } catch {
    // Closing twice is harmless.
  }
  if (sessionHosts.get(host.key) === host) sessionHosts.delete(host.key);
  if (runId) {
    runHosts.delete(runId);
    if (emitDone) emitHost(host, { event: "sdk.done" }, runId);
  }
}

function canUseToolForHost(host, toolName, input, options) {
  const runId = host.activeRunId || "";
  const requestId = options.requestId || randomUUID();
  return new Promise((resolve) => {
    if (!host.activeRunId) {
      resolve({
        behavior: "deny",
        message: "No active run is waiting for this tool call.",
        toolUseID: options.toolUseID,
      });
      return;
    }
    if (matchesRule(host, host.autoAllowRules, toolName, input)) {
      resolve({
        behavior: "allow",
        updatedInput: input,
        toolUseID: options.toolUseID,
      });
      return;
    }
    if (options.signal.aborted) {
      resolve({
        behavior: "deny",
        message: "Tool call aborted",
        toolUseID: options.toolUseID,
      });
      return;
    }
    const onAbort = () => {
      const pending = pendingPermissions.get(requestId);
      if (!pending) return;
      pendingPermissions.delete(requestId);
      pending.resolve({
        behavior: "deny",
        message: "Tool call aborted",
        toolUseID: pending.toolUseID,
      });
    };
    options.signal.addEventListener("abort", onAbort, { once: true });
    pendingPermissions.set(requestId, {
      runId,
      hostKey: host.key,
      input,
      toolUseID: options.toolUseID,
      suggestions: options.suggestions,
      resolve,
      cleanup: () => options.signal.removeEventListener("abort", onAbort),
    });
    emitHost(host, {
      event: "sdk.permission",
      requestId,
      toolName,
      toolUseId: options.toolUseID,
      input,
      title: options.title,
      displayName: options.displayName,
      description: options.description,
      decisionReason: options.decisionReason,
      blockedPath: options.blockedPath,
      defaultToNo: options.defaultToNo,
      canRemember:
        Boolean(options.suggestions?.length) &&
        !options.suppressAlwaysAllowRule,
      agentId: options.agentID,
    }, runId);
  });
}

function createSessionHost({
  sessionId,
  cwd,
  model,
  permissionMode,
  autoAllowRules,
  effort,
  thinkingTokens,
  newSession = false,
}) {
  const host = {
    key: sessionId ? `session:${sessionId}` : `run:${randomUUID()}`,
    sessionId,
    cwd,
    queue: createMessageQueue(),
    abortController: new AbortController(),
    activeRunId: null,
    startingRunId: null,
    cancelStartingRunId: null,
    autoAllowRules,
    permissionMode,
    delta: { text: "", thinking: "" },
    deltaTimer: null,
    idleTimer: null,
    lastUsed: Date.now(),
    closed: false,
    query: null,
  };
  host.query = query({
    prompt: host.queue.stream(),
    options: {
      ...(sessionId
        ? newSession
          ? { sessionId }
          : { resume: sessionId }
        : {}),
      cwd,
      model: model || undefined,
      effort:
        effort && EFFORT_LEVELS.has(effort) ? effort : undefined,
      thinking:
        thinkingTokens === 0
          ? { type: "disabled" }
          : typeof thinkingTokens === "number" && thinkingTokens > 0
            ? { type: "enabled", budgetTokens: thinkingTokens }
            : undefined,
      includePartialMessages: true,
      enableFileCheckpointing: true,
      permissionMode,
      pathToClaudeCodeExecutable: CLAUDE_EXECUTABLE,
      abortController: host.abortController,
      canUseTool: (toolName, input, options) =>
        canUseToolForHost(host, toolName, input, options),
    },
  });
  void consumeHost(host);
  return host;
}

async function consumeHost(host) {
  try {
    for await (const message of host.query) {
      const runId = host.activeRunId;
      emitHostMessage(host, message);
      if (message?.type === "result" && !message.parent_tool_use_id) {
        const subtype =
          typeof message.subtype === "string" ? message.subtype : "";
        const failed =
          message.is_error === true || subtype.startsWith("error_");
        if (runId && failed) {
          flushHostDelta(host);
          const detail =
            (typeof message.result === "string" && message.result.trim()) ||
            (Array.isArray(message.errors)
              ? message.errors.filter(Boolean).join("; ")
              : "") ||
            `The query ended with ${subtype || "an error"}.`;
          emitHost(
            host,
            { event: "sdk.error", error: { message: detail } },
            runId,
          );
        }
        if (runId) finishRun(host, runId);
      }
    }
  } catch (error) {
    const runId = host.activeRunId;
    if (runId) {
      flushHostDelta(host);
      emitHost(host, {
        event: "sdk.error",
        error: {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        },
      }, runId);
    }
  } finally {
    const runId = host.activeRunId;
    if (runId) finishRun(host, runId);
    closeHost(host);
  }
}

function evictIdleHosts() {
  if (sessionHosts.size < MAX_SESSION_HOSTS) return;
  const idle = [...new Set(sessionHosts.values())]
    .filter(
      (host) => !host.closed && !host.activeRunId && !host.startingRunId,
    )
    .sort((left, right) => left.lastUsed - right.lastUsed);
  while (sessionHosts.size >= MAX_SESSION_HOSTS && idle.length) {
    closeHost(idle.shift());
  }
}

const handle = async (request) => {
  const { id, method, params = {} } = request;

  switch (method) {
    case "hello":
      return {
        id,
        result: {
          ok: true,
          node: process.version,
          cwd: process.cwd(),
          pid: process.pid,
          sdk: "0.3.318",
        },
      };

    case "sdk.list_sessions": {
      const sessions = await listSessions({
        limit: Number(params.limit) || 50,
        offset: Number(params.offset) || 0,
        includeProgrammatic: true,
      });
      return { id, result: { sessions } };
    }

    case "sdk.get_session_info": {
      const info = await getSessionInfo(String(params.sessionId), {
        dir: params.dir ? String(params.dir) : undefined,
      });
      return { id, result: { info: info ?? null } };
    }

    case "sdk.get_messages": {
      const messages = await getSessionMessages(String(params.sessionId), {
        dir: params.dir ? String(params.dir) : undefined,
      });
      return { id, result: { messages } };
    }

    case "sdk.fork_session": {
      const sessionId = String(params.sessionId || "");
      if (!sessionId) return { id, error: { message: "sessionId is required" } };
      const result = await forkSession(sessionId, {
        upToMessageId: params.upToMessageId
          ? String(params.upToMessageId)
          : undefined,
        title: params.title ? String(params.title) : undefined,
        dir: params.dir ? String(params.dir) : undefined,
      });
      return { id, result };
    }

    case "sdk.rename_session": {
      const sessionId = String(params.sessionId || "");
      const title = String(params.title || "").trim();
      if (!sessionId || !title) {
        return { id, error: { message: "sessionId and title are required" } };
      }
      await renameSession(sessionId, title, {
        dir: params.dir ? String(params.dir) : undefined,
      });
      return { id, result: { ok: true } };
    }

    case "sdk.list_commands": {
      const abortController = new AbortController();
      const handle = query({
        prompt: "",
        options: {
          cwd: params.cwd ? String(params.cwd) : undefined,
          includePartialMessages: false,
          permissionMode: "default",
          pathToClaudeCodeExecutable: CLAUDE_EXECUTABLE,
          abortController,
        },
      });
      try {
        const commands = await handle.supportedCommands();
        return {
          id,
          result: {
            commands: commands.map((command) => ({
              name: command.name,
              description: command.description,
              argumentHint: command.argumentHint,
              aliases: command.aliases,
              builtin: Boolean(command.builtin),
            })),
          },
        };
      } finally {
        abortController.abort();
        handle.close();
      }
    }

    case "sdk.start_query": {
      const runId = String(params.runId || randomUUID());
      const sessionId = params.sessionId ? String(params.sessionId) : undefined;
      const cwd = params.cwd ? String(params.cwd) : undefined;
      const newSession = Boolean(params.newSession);
      if (!params.prompt || !String(params.prompt).trim()) {
        return { id, error: { message: "prompt is empty" } };
      }
      if (runHosts.has(runId)) {
        return { id, error: { message: `run already active: ${runId}` } };
      }
      const permissionMode = PERMISSION_MODES.has(String(params.permissionMode))
        ? String(params.permissionMode)
        : "default";
      const autoAllowRules = Array.isArray(params.autoAllowRules)
        ? params.autoAllowRules
        : [];
      const effort =
        params.effort === null || params.effort === undefined
          ? undefined
          : String(params.effort);
      const thinkingTokens =
        params.thinkingTokens === null || params.thinkingTokens === undefined
          ? undefined
          : Number(params.thinkingTokens);
      const validThinking =
        thinkingTokens !== undefined &&
        Number.isFinite(thinkingTokens) &&
        thinkingTokens >= 0
          ? Math.floor(thinkingTokens)
          : undefined;
      let contentBlocks = [];
      try {
        contentBlocks = readAttachmentBlocks(
          Array.isArray(params.attachments) ? params.attachments : [],
        );
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }

      const key = sessionId ? `session:${sessionId}` : `run:${runId}`;
      let host = sessionHosts.get(key);
      let reused = false;
      if (host?.activeRunId) {
        return {
          id,
          error: { message: `session already has an active run: ${sessionId}` },
        };
      }
      if (host?.startingRunId) {
        return {
          id,
          error: { message: `session is already starting a run: ${sessionId}` },
        };
      }
      if (host && (host.closed || host.cwd !== cwd)) {
        closeHost(host);
        host = null;
      }
      if (!host) {
        if (sessionId && !newSession && externalSessionLive(sessionId)) {
          return {
            id,
            error: {
              message:
                "session is already running in another terminal; close it before sending from the app",
            },
          };
        }
        evictIdleHosts();
        host = createSessionHost({
          sessionId,
          cwd,
          model: params.model ? String(params.model) : null,
          permissionMode,
          autoAllowRules,
          effort,
          thinkingTokens: validThinking,
          newSession,
        });
        sessionHosts.set(host.key, host);
      } else {
        reused = true;
        // Reserve the host synchronously. The awaits below (permission mode,
        // model, effort) would otherwise let a second start_query pass the
        // activeRunId check and overwrite the first run.
        host.startingRunId = runId;
        if (host.idleTimer) {
          clearTimeout(host.idleTimer);
          host.idleTimer = null;
        }
        host.autoAllowRules = autoAllowRules;
        host.permissionMode = permissionMode;
        try {
          await host.query.setPermissionMode(permissionMode);
        } catch {
          // The query may already be closed; the next run falls back to a new host.
        }
        try {
          await host.query.setModel(
            params.model ? String(params.model) : undefined,
          );
        } catch {
          // Model changes are best-effort on reused sessions.
        }
        if (effort !== undefined) {
          try {
            await host.query.applyFlagSettings({
              effortLevel: EFFORT_LEVELS.has(effort) ? effort : null,
            });
          } catch {
            // Effort changes are best-effort on reused sessions.
          }
        }
        if (validThinking !== undefined) {
          try {
            await host.query.setMaxThinkingTokens(validThinking);
          } catch {
            // Thinking budget changes are best-effort on reused sessions.
          }
        }
      }
      if (host.cancelStartingRunId === runId) {
        // Stop arrived while a reused host was still reconfiguring. Nothing
        // has been queued yet, so acknowledge the stop instead of running the
        // prompt after the UI already marked the run stopped.
        host.startingRunId = null;
        host.cancelStartingRunId = null;
        host.lastUsed = Date.now();
        if (host.sessionId) scheduleIdleClose(host);
        emitHost(host, { event: "sdk.done" }, runId);
        return {
          id,
          result: {
            ok: true,
            runId,
            sessionId: sessionId ?? null,
            reused,
            stopped: true,
          },
        };
      }
      host.startingRunId = null;
      host.activeRunId = runId;
      host.lastUsed = Date.now();
      runHosts.set(runId, host);
      const pushed = host.queue.push(
        buildUserMessage(String(params.prompt), contentBlocks),
      );
      if (!pushed) {
        runHosts.delete(runId);
        host.activeRunId = null;
        closeHost(host);
        return {
          id,
          error: { message: "session host closed before the prompt was queued" },
        };
      }
      return {
        id,
        result: {
          ok: true,
          runId,
          sessionId: sessionId ?? null,
          reused,
        },
      };
    }

    case "sdk.permission_response": {
      const requestId = String(params.requestId || "");
      const pending = pendingPermissions.get(requestId);
      if (!pending) {
        return { id, result: { ok: false, reason: "request not found" } };
      }
      pendingPermissions.delete(requestId);
      pending.cleanup();
      if (params.behavior === "allow") {
        // The app is the single source of truth for remembered rules. Do not
        // also hand the SDK its suggestions: that creates a second, invisible
        // grant that Settings cannot revoke. Apply the app's complete rule
        // list to this host immediately so repeated calls in the current run
        // are covered without waiting for the next turn.
        if (Array.isArray(params.permissionRules)) {
          const host =
            runHosts.get(pending.runId) ||
            sessionHosts.get(pending.hostKey) ||
            null;
          if (host) host.autoAllowRules = params.permissionRules;
        }
        const updatedInput =
          params.updatedInput &&
          typeof params.updatedInput === "object" &&
          !Array.isArray(params.updatedInput)
            ? params.updatedInput
            : pending.input;
        pending.resolve({
          behavior: "allow",
          updatedInput,
          toolUseID: pending.toolUseID,
        });
      } else {
        pending.resolve({
          behavior: "deny",
          message:
            params.message && String(params.message).trim()
              ? String(params.message)
              : "The user denied this tool call.",
          toolUseID: pending.toolUseID,
        });
      }
      return { id, result: { ok: true } };
    }

    case "sdk.cancel_pending_permissions": {
      // A WebView reload loses the request ids held by the frontend. Deny the
      // orphaned requests so canUseTool can settle and the run can finish
      // instead of keeping the session permanently "active".
      const runId = params.runId ? String(params.runId) : "";
      let cancelled = 0;
      for (const [requestId, pending] of [...pendingPermissions.entries()]) {
        if (runId && pending.runId !== runId) continue;
        pendingPermissions.delete(requestId);
        pending.cleanup();
        pending.resolve({
          behavior: "deny",
          message: "The permission request was lost when the UI reloaded.",
          toolUseID: pending.toolUseID,
        });
        cancelled += 1;
      }
      return { id, result: { ok: true, cancelled } };
    }

    case "sdk.sync_permission_rules": {
      // Settings add/delete/clear must reach warm hosts immediately; otherwise
      // a revoked rule keeps auto-approving until the host is recreated.
      const rules = Array.isArray(params.rules) ? params.rules : [];
      for (const host of new Set([
        ...sessionHosts.values(),
        ...runHosts.values(),
      ])) {
        host.autoAllowRules = rules;
      }
      return { id, result: { ok: true } };
    }

    case "sdk.mcp_status": {
      const sessionId = String(params.sessionId || "");
      const runId = String(params.runId || "");
      const host =
        (runId && runHosts.get(runId)) ||
        (sessionId && sessionHosts.get(`session:${sessionId}`)) ||
        null;
      if (!host?.query) {
        return { id, result: { available: false, servers: [] } };
      }
      try {
        return {
          id,
          result: {
            available: true,
            servers: await host.query.mcpServerStatus(),
          },
        };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.mcp_reconnect":
    case "sdk.mcp_toggle": {
      const sessionId = String(params.sessionId || "");
      const runId = String(params.runId || "");
      const host =
        (runId && runHosts.get(runId)) ||
        (sessionId && sessionHosts.get(`session:${sessionId}`)) ||
        null;
      if (!host?.query) {
        return { id, result: { ok: false, reason: "no session host" } };
      }
      const serverName = String(params.serverName || "");
      if (!serverName) {
        return { id, error: { message: "serverName is required" } };
      }
      try {
        if (method === "sdk.mcp_toggle") {
          await host.query.toggleMcpServer(
            serverName,
            Boolean(params.enabled),
          );
        } else {
          await host.query.reconnectMcpServer(serverName);
        }
        return { id, result: { ok: true } };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.agents": {
      const sessionId = String(params.sessionId || "");
      const runId = String(params.runId || "");
      const host =
        (runId && runHosts.get(runId)) ||
        (sessionId && sessionHosts.get(`session:${sessionId}`)) ||
        null;
      if (!host?.query) return { id, result: { available: false, agents: [] } };
      try {
        return {
          id,
          result: {
            available: true,
            agents: await host.query.supportedAgents(),
          },
        };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.skills": {
      const sessionId = String(params.sessionId || "");
      const runId = String(params.runId || "");
      const host =
        (runId && runHosts.get(runId)) ||
        (sessionId && sessionHosts.get(`session:${sessionId}`)) ||
        null;
      if (!host?.query) return { id, result: { available: false, skills: [] } };
      try {
        return {
          id,
          result: {
            available: true,
            skills: await host.query.supportedCommands(),
          },
        };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.context_usage": {
      const sessionId = String(params.sessionId || "");
      const runId = String(params.runId || "");
      const host =
        (runId && runHosts.get(runId)) ||
        (sessionId && sessionHosts.get(`session:${sessionId}`)) ||
        null;
      if (!host?.query) {
        return { id, result: { available: false } };
      }
      try {
        const usage = await host.query.getContextUsage({ detail: "summary" });
        return { id, result: { available: true, usage } };
      } catch (error) {
        return {
          id,
          result: {
            available: false,
            error: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.supported_models": {
      const sessionId = String(params.sessionId || "");
      const runId = String(params.runId || "");
      const host =
        (runId && runHosts.get(runId)) ||
        (sessionId && sessionHosts.get(`session:${sessionId}`)) ||
        null;
      if (!host?.query) return { id, result: { models: [] } };
      try {
        return {
          id,
          result: { models: await host.query.supportedModels() },
        };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.set_model": {
      const sessionId = String(params.sessionId || "");
      const runId = String(params.runId || "");
      const host =
        (runId && runHosts.get(runId)) ||
        (sessionId && sessionHosts.get(`session:${sessionId}`)) ||
        null;
      if (!host?.query) return { id, result: { ok: false, reason: "no session host" } };
      const model = params.model ? String(params.model) : undefined;
      try {
        await host.query.setModel(model);
        return { id, result: { ok: true, model: model || null } };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.set_effort": {
      const sessionId = String(params.sessionId || "");
      const runId = String(params.runId || "");
      const host =
        (runId && runHosts.get(runId)) ||
        (sessionId && sessionHosts.get(`session:${sessionId}`)) ||
        null;
      if (!host?.query) return { id, result: { ok: false, reason: "no session host" } };
      const effort = params.effort ? String(params.effort) : null;
      try {
        await host.query.applyFlagSettings({ effortLevel: effort });
        return { id, result: { ok: true, effort } };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.set_thinking_tokens": {
      const sessionId = String(params.sessionId || "");
      const runId = String(params.runId || "");
      const host =
        (runId && runHosts.get(runId)) ||
        (sessionId && sessionHosts.get(`session:${sessionId}`)) ||
        null;
      if (!host?.query) return { id, result: { ok: false, reason: "no session host" } };
      const tokens =
        params.tokens === null || params.tokens === undefined
          ? null
          : Number(params.tokens);
      try {
        await host.query.setMaxThinkingTokens(tokens);
        return { id, result: { ok: true, tokens } };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.stop_task": {
      const runId = String(params.runId || "");
      const host = runHosts.get(runId);
      const taskId = String(params.taskId || "");
      if (!host?.query || !taskId) {
        return { id, result: { ok: false, reason: "task not found" } };
      }
      try {
        await host.query.stopTask(taskId);
        return { id, result: { ok: true } };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.background_task": {
      const runId = String(params.runId || "");
      const host = runHosts.get(runId);
      const toolUseId = String(params.toolUseId || "");
      if (!host?.query) {
        return { id, result: { ok: false, reason: "run not found" } };
      }
      try {
        const backgrounded = await host.query.backgroundTasks(
          toolUseId || undefined,
        );
        return { id, result: { ok: true, backgrounded } };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.rewind_files": {
      const sessionId = String(params.sessionId || "");
      const runId = String(params.runId || "");
      const userMessageId = String(params.userMessageId || "");
      if (!userMessageId) {
        return { id, error: { message: "userMessageId is required" } };
      }
      const dryRun = Boolean(params.dryRun);
      const host =
        (runId && runHosts.get(runId)) ||
        (sessionId && sessionHosts.get(`session:${sessionId}`)) ||
        null;
      try {
        let result;
        if (host?.query) {
          result = await host.query.rewindFiles(userMessageId, { dryRun });
        } else if (sessionId) {
          // No warm host: open a short-lived streaming Query on the resumed
          // session so the checkpoint control request can be issued.
          const abortController = new AbortController();
          const temp = query({
            prompt: (async function* () {
              await new Promise(() => {});
            })(),
            options: {
              resume: sessionId,
              cwd: params.cwd ? String(params.cwd) : undefined,
              enableFileCheckpointing: true,
              pathToClaudeCodeExecutable: CLAUDE_EXECUTABLE,
              abortController,
            },
          });
          try {
            result = await temp.rewindFiles(userMessageId, { dryRun });
          } finally {
            try {
              temp.close();
            } catch {
              // Best-effort cleanup.
            }
            abortController.abort();
          }
        } else {
          return { id, result: { ok: false, reason: "no session" } };
        }
        return { id, result: { ok: true, ...result } };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.set_permission_mode": {
      const runId = String(params.runId || "");
      const mode = String(params.mode || "");
      if (!PERMISSION_MODES.has(mode)) {
        return { id, error: { message: `unsupported permission mode: ${mode}` } };
      }
      const host = runHosts.get(runId);
      if (!host) {
        return { id, result: { ok: false, reason: "run not found" } };
      }
      try {
        await host.query.setPermissionMode(mode);
        host.permissionMode = mode;
        return { id, result: { ok: true, mode } };
      } catch (error) {
        return {
          id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    }

    case "sdk.close_session": {
      const requestedSession = String(params.sessionId || "");
      if (!requestedSession) {
        return { id, error: { message: "sessionId is required" } };
      }
      const host = sessionHosts.get(`session:${requestedSession}`);
      if (!host) return { id, result: { closed: false } };
      if (host.activeRunId) {
        return {
          id,
          error: { message: "session has an active run" },
        };
      }
      closeHost(host);
      return { id, result: { closed: true } };
    }

    case "sdk.stop_query": {
      // Interrupt keeps the host warm for the next turn. If the CLI does not
      // settle within 2 seconds, close the host and let the next turn resume.
      const runId = String(params.runId || "");
      let host = runHosts.get(runId);
      if (!host) {
        // A reused host reserves startingRunId before its async reconfiguration.
        // Mark it so the start path acknowledges the stop instead of queuing.
        for (const candidate of new Set(sessionHosts.values())) {
          if (candidate.startingRunId === runId) {
            candidate.cancelStartingRunId = runId;
            return { id, result: { ok: true, stopped: true } };
          }
        }
        return { id, result: { ok: true, stopped: false } };
      }
      if (host.activeRunId !== runId) {
        return { id, result: { ok: true, stopped: false } };
      }
      denyPermissionsForRun(host, runId, "The run was stopped by the user.");
      try {
        await host.query.interrupt();
      } catch {
        closeHost(host, { emitDone: true });
        runHosts.delete(runId);
        return { id, result: { ok: true, stopped: true } };
      }
      const fallback = setTimeout(() => {
        if (host.activeRunId === runId) {
          closeHost(host, { emitDone: true });
        }
      }, 2000);
      fallback.unref?.();
      return { id, result: { ok: true, stopped: true } };
    }

    case "shutdown":
      for (const host of [...new Set(sessionHosts.values())]) {
        closeHost(host);
      }
      for (const host of [...new Set(runHosts.values())]) {
        closeHost(host);
      }
      setImmediate(() => process.exit(0));
      return { id, result: { ok: true } };

    default:
      return {
        id,
        error: { message: `unknown method: ${method}` },
      };
  }
};

const rl = createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on("line", async (line) => {
  if (!line.trim()) return;

  let request;
  try {
    request = JSON.parse(line);
  } catch {
    write({
      id: null,
      error: { message: "invalid JSON request" },
    });
    return;
  }

  try {
    const response = await handle(request);
    write(response);
  } catch (error) {
    write(errorPayload(request.id ?? null, error));
  }
});

rl.on("close", () => {
  process.exit(0);
});

process.stderr.write("claude-sessions sidecar ready\n");
