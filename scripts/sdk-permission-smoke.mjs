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
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sidecar = fileURLToPath(new URL("../sidecar/index.mjs", import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), "claude-sessions-permission-smoke-"));
const outsideFile = "/tmp/claude-sessions-permission-smoke-output.txt";
const env = { ...process.env };
delete env.CLAUDE_CODE_CHILD_SESSION;
delete env.CLAUDECODE;
delete env.CLAUDE_CODE_ENTRYPOINT;

const child = spawn(process.execPath, [sidecar], {
  cwd,
  env,
  stdio: ["pipe", "pipe", "inherit"],
});
const pending = new Map();
const events = [];
const permissions = [];
let nextId = 0;
let sessionId = null;
let runId = `permission-smoke-${Date.now()}`;

const send = (payload) => child.stdin.write(`${JSON.stringify(payload)}\n`);

function request(method, params = {}) {
  const id = ++nextId;
  send({ id, method, params });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`timeout: ${method}`));
    }, 120_000);
    pending.set(id, (value) => {
      clearTimeout(timer);
      if (value.error) reject(new Error(value.error.message));
      else resolve(value.result);
    });
  });
}

createInterface({ input: child.stdout }).on("line", (line) => {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return;
  }
  if (value.id && pending.has(value.id)) {
    const resolve = pending.get(value.id);
    pending.delete(value.id);
    resolve(value);
    return;
  }
  if (!value.event) return;
  events.push(value);
  if (value.event === "sdk.message" && value.message?.session_id) {
    sessionId = value.message.session_id;
  }
  if (value.event === "sdk.permission") {
    permissions.push(value);
    console.log(
      "permission requested:",
      value.toolName,
      JSON.stringify(value.input),
    );
    void request("sdk.permission_response", {
      requestId: value.requestId,
      behavior: "allow",
      remember: false,
    });
  }
});

try {
  const hello = await request("hello");
  console.log("sidecar:", hello.node, hello.sdk);
  await request("sdk.start_query", {
    runId,
    cwd,
    prompt:
      "Use the Write tool to write exactly OK to /tmp/claude-sessions-permission-smoke-output.txt. Then reply with exactly: DONE",
    permissionMode: "default",
  });

  const started = Date.now();
  while (Date.now() - started < 150_000) {
    if (events.some((event) => event.event === "sdk.done")) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const toolUse = events.find(
    (event) =>
      event.event === "sdk.message" &&
      event.message?.type === "assistant" &&
      event.message.message?.content?.some(
        (block) => block.type === "tool_use" && block.name === "Write",
      ),
  );
  const toolResult = events.find(
    (event) =>
      event.event === "sdk.message" &&
      event.message?.type === "user" &&
      event.message.message?.content?.some(
        (block) => block.type === "tool_result",
      ),
  );
  let fileContents = "";
  try {
    fileContents = readFileSync(outsideFile, "utf8").trim();
  } catch {
    // Assert below.
  }
  const text = events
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

  console.log("permission events:", permissions.length);
  console.log("tool_use:", Boolean(toolUse));
  console.log("tool_result:", Boolean(toolResult));
  console.log("outside file:", JSON.stringify(fileContents));
  console.log("stream text tail:", JSON.stringify(text.slice(-80)));
  if (!permissions.length) throw new Error("no permission request was emitted");
  if (!toolUse) throw new Error("no Write tool_use was emitted");
  if (!toolResult) throw new Error("no successful Write tool_result");
  if (fileContents !== "OK") throw new Error("Write tool did not create OK");

  await request("sdk.stop_query", { runId }).catch(() => undefined);
  await request("shutdown").catch(() => undefined);
} finally {
  child.kill();
  rmSync(cwd, { recursive: true, force: true });
  rmSync(outsideFile, { force: true });
  if (sessionId) {
    const projects = join(homedir(), ".claude", "projects");
    try {
      for (const project of readdirSync(projects)) {
        const file = join(projects, project, `${sessionId}.jsonl`);
        try {
          if (statSync(file).isFile()) rmSync(file);
        } catch {
          // Not in this project.
        }
        rmSync(join(projects, project, sessionId), {
          recursive: true,
          force: true,
        });
      }
    } catch {
      // Best-effort cleanup.
    }
  }
}
