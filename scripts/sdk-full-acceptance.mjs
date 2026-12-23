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

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sidecarPath = fileURLToPath(
  new URL("../sidecar/index.mjs", import.meta.url),
);
const cwd = mkdtempSync(join(tmpdir(), "claude-sessions-acceptance-"));
const env = { ...process.env };
delete env.CLAUDE_CODE_CHILD_SESSION;
delete env.CLAUDECODE;
delete env.CLAUDE_CODE_ENTRYPOINT;

const child = spawn(process.execPath, [sidecarPath], {
  cwd,
  env,
  stdio: ["pipe", "pipe", "inherit"],
});
const pending = new Map();
let nextId = 0;
let current = null;
const sessionIds = new Set();

function request(method, params = {}, timeoutMs = 90_000) {
  const id = ++nextId;
  child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`timeout: ${method}`));
    }, timeoutMs);
    pending.set(id, (value) => {
      clearTimeout(timer);
      if (value.error) reject(new Error(value.error.message));
      else resolve(value.result);
    });
  });
}

function assistantText(events) {
  const streamed = events
    .filter(
      (event) =>
        (event.event === "sdk.delta" && event.text) ||
        (event.event === "sdk.message" &&
          event.message?.type === "stream_event" &&
          event.message.event?.delta?.type === "text_delta"),
    )
    .map((event) =>
      event.event === "sdk.delta"
        ? event.text || ""
        : event.message.event.delta.text || "",
    )
    .join("");
  if (streamed) return streamed;
  return events
    .filter(
      (event) =>
        event.event === "sdk.message" &&
        event.message?.type === "assistant" &&
        Array.isArray(event.message.message?.content),
    )
    .flatMap((event) =>
      event.message.message.content
        .filter((block) => block.type === "text" && block.text)
        .map((block) => block.text),
    )
    .join("");
}

function toolNames(events) {
  return events
    .filter(
      (event) =>
        event.event === "sdk.message" &&
        event.message?.type === "assistant" &&
        Array.isArray(event.message.message?.content),
    )
    .flatMap((event) =>
      event.message.message.content
        .filter((block) => block.type === "tool_use")
        .map((block) => block.name || ""),
    );
}

function toolResults(events) {
  return events
    .filter(
      (event) =>
        event.event === "sdk.message" &&
        event.message?.type === "user" &&
        Array.isArray(event.message.message?.content),
    )
    .flatMap((event) =>
      event.message.message.content
        .filter((block) => block.type === "tool_result")
        .map((block) => ({
          text: JSON.stringify(block.content ?? ""),
          isError: Boolean(block.is_error),
        })),
    );
}

function taskEvents(events) {
  return events
    .filter(
      (event) =>
        event.event === "sdk.message" &&
        event.message?.type === "system" &&
        typeof event.message.subtype === "string" &&
        event.message.subtype.startsWith("task_"),
    )
    .map((event) => event.message.subtype);
}

async function runScenario(name, options) {
  const events = [];
  const permissionResponses = new Set();
  const runId = `acceptance-${name}-${Date.now()}`;
  const scenario = {
    name,
    events,
    permissionBehavior: options.permissionBehavior || "allow",
    autoAllowRules: options.autoAllowRules || [],
    stopAfterFirstText: Boolean(options.stopAfterFirstText),
    stopRequested: false,
  };
  current = scenario;
  console.log(`\n=== ${name} ===`);
  await request("sdk.start_query", {
    runId,
    cwd,
    prompt: options.prompt,
    permissionMode: options.permissionMode || "default",
    autoAllowRules: current.autoAllowRules,
  });
  const started = Date.now();
  while (Date.now() - started < (options.timeoutMs || 150_000)) {
    for (const event of events) {
      if (event.event !== "sdk.permission") continue;
      if (permissionResponses.has(event.requestId)) continue;
      permissionResponses.add(event.requestId);
      const remember =
        options.rememberPermission && scenario.permissionBehavior === "allow";
      await request("sdk.permission_response", {
        requestId: event.requestId,
        behavior: scenario.permissionBehavior,
        remember,
        message:
          scenario.permissionBehavior === "deny"
            ? "The user denied this tool call during acceptance testing."
            : undefined,
      }).catch((error) =>
        console.error("permission response failed:", error.message),
      );
    }
    const done = events.some((event) => event.event === "sdk.done");
    const failed = events.some(
      (event) =>
        event.event === "sdk.error" &&
        !String(event.error?.message || "").includes("aborted"),
    );
    if (done || failed) break;
    if (
      scenario.stopAfterFirstText &&
      !scenario.stopRequested &&
      assistantText(events).trim().length > 0
    ) {
      scenario.stopRequested = true;
      await request("sdk.stop_query", { runId }).catch((error) =>
        console.error("stop failed:", error.message),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await request("sdk.stop_query", { runId }).catch(() => undefined);
  for (const event of events) {
    if (event.event === "sdk.message" && event.message?.session_id) {
      sessionIds.add(event.message.session_id);
    }
  }
  current = null;
  const outputPath = options.outputFile ? join(cwd, options.outputFile) : null;
  return {
    events,
    text: assistantText(events),
    tools: toolNames(events),
    results: toolResults(events),
    file:
      outputPath && existsSync(outputPath)
        ? readFileSync(outputPath, "utf8")
        : null,
    tasks: taskEvents(events),
    permissions: events
      .filter((event) => event.event === "sdk.permission")
      .map((event) => event.toolName),
    stopRequested: scenario.stopRequested,
    done: events.some((event) => event.event === "sdk.done"),
    errors: events
      .filter((event) => event.event === "sdk.error")
      .map((event) => event.error?.message || "unknown"),
  };
}

function check(allow, deny, rule, subagent, stop) {
  return {
    allow:
      allow.permissions.includes("Write") &&
      allow.tools.includes("Write") &&
      allow.results.length > 0 &&
      !allow.results.every((result) => result.isError) &&
      Boolean(allow.file?.includes("ACCEPTANCE_ALLOW_OK")),
    deny:
      deny.permissions.includes("Write") &&
      deny.file === null &&
      (deny.text.toLowerCase().includes("deny") ||
        deny.text.toLowerCase().includes("denied") ||
        deny.results.some((result) => result.isError)),
    rule:
      rule.permissions.length === 0 &&
      rule.tools.includes("Write") &&
      Boolean(rule.file?.includes("ACCEPTANCE_RULE_OK")),
    subagent:
      subagent.tasks.some((task) => task === "task_started") &&
      subagent.tasks.some((task) => task === "task_notification") &&
      subagent.text.length > 0,
    stop: stop.stopRequested && stop.done && stop.text.length > 0,
  };
}

createInterface({ input: child.stdout }).on("line", (line) => {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return;
  }
  if (value.event) {
    if (current) current.events.push(value);
    return;
  }
  const resolve = pending.get(value.id);
  if (resolve) {
    pending.delete(value.id);
    resolve(value);
  }
});

try {
  const hello = await request("hello");
  console.log("sidecar:", hello.node, hello.sdk);

  const allow = await runScenario("allow-once + write tool", {
    prompt:
      "Use the Write tool to create acceptance-allow.txt in the current working directory with exactly the content ACCEPTANCE_ALLOW_OK. Do not use Bash. Then reply with the content only.",
    outputFile: "acceptance-allow.txt",
  });
  const deny = await runScenario("deny permission", {
    prompt:
      "Use the Write tool to create acceptance-deny.txt in the current working directory with exactly the content ACCEPTANCE_DENY_OK. Do not use Bash. If permission is denied, reply with DENIED.",
    outputFile: "acceptance-deny.txt",
    permissionBehavior: "deny",
  });
  const rule = await runScenario("persistent allow rule", {
    prompt:
      "Use the Write tool to create acceptance-rule.txt in the current working directory with exactly the content ACCEPTANCE_RULE_OK. Do not use Bash. Then reply with the content only.",
    outputFile: "acceptance-rule.txt",
    autoAllowRules: [
      { id: "acceptance-rule", tool: "Write", pattern: "ACCEPTANCE_RULE_OK" },
    ],
  });
  const subagent = await runScenario("subagent task", {
    prompt:
      "Use the Agent tool to spawn a subagent whose only instruction is: reply with exactly SUBAGENT_ACCEPTANCE_OK. Then reply with what the subagent returned.",
    timeoutMs: 240_000,
  });
  const stop = await runScenario("stop streaming", {
    prompt:
      "Count from 1 to 100, one number per line, with no other text. Do not stop early.",
    stopAfterFirstText: true,
    timeoutMs: 60_000,
  });

  const checks = check(allow, deny, rule, subagent, stop);
  const summary = {
    allowOnce: checks.allow,
    deny: checks.deny,
    persistentRule: checks.rule,
    subagent: checks.subagent,
    stop: checks.stop,
    allowPermissionEvents: allow.permissions,
    denyPermissionEvents: deny.permissions,
    rulePermissionEvents: rule.permissions,
    taskEvents: subagent.tasks,
    stopRequested: stop.stopRequested,
    stopDone: stop.done,
    errors: {
      allow: allow.errors,
      deny: deny.errors,
      rule: rule.errors,
      subagent: subagent.errors,
      stop: stop.errors,
    },
  };
  console.log("\n=== RESULT ===");
  console.log(JSON.stringify(summary, null, 2));
  if (!Object.values(checks).every(Boolean)) process.exitCode = 1;
  await request("shutdown").catch(() => undefined);
} finally {
  child.kill();
  rmSync(cwd, { recursive: true, force: true });
  const projects = join(homedir(), ".claude", "projects");
  let removed = 0;
  try {
    for (const project of readdirSync(projects)) {
      for (const sessionId of sessionIds) {
        const file = join(projects, project, `${sessionId}.jsonl`);
        try {
          if (statSync(file).isFile()) {
            rmSync(file);
            removed += 1;
          }
        } catch {
          // Not in this project.
        }
        rmSync(join(projects, project, sessionId), {
          recursive: true,
          force: true,
        });
      }
      const dir = join(projects, project);
      if (
        project.includes("claude-sessions-acceptance-") &&
        readdirSync(dir).length === 0
      ) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    console.log(`cleanup: removed ${removed} session file(s)`);
  } catch {
    // Best-effort cleanup.
  }
}
