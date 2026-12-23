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
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sidecar = fileURLToPath(new URL("../sidecar/index.mjs", import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), "claude-sessions-multiturn-"));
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
let nextId = 0;
let sessionId = null;

createInterface({ input: child.stdout }).on("line", (line) => {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return;
  }
  if (value.event) {
    value.receivedAt = Date.now();
    events.push(value);
    if (value.sessionId) sessionId = value.sessionId;
    if (value.event === "sdk.message" && value.message?.session_id) {
      sessionId = value.message.session_id;
    }
    return;
  }
  const resolve = pending.get(value.id);
  if (resolve) {
    pending.delete(value.id);
    resolve(value);
  }
});

function request(method, params = {}) {
  const id = ++nextId;
  child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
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

function runText(runId) {
  return events
    .filter(
      (event) =>
        event.runId === runId &&
        ((event.event === "sdk.delta" && event.text) ||
          (event.event === "sdk.message" &&
            event.message?.type === "stream_event" &&
            event.message.event?.delta?.type === "text_delta")),
    )
    .map((event) =>
      event.event === "sdk.delta"
        ? event.text || ""
        : event.message.event.delta.text || "",
    )
    .join("");
}

async function waitForDone(runId, timeoutMs = 90_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const done = events.find(
      (event) => event.runId === runId && event.event === "sdk.done",
    );
    if (done) return done;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timeout waiting for ${runId}`);
}

async function send(runId, prompt, extra = {}) {
  const started = Date.now();
  const result = await request("sdk.start_query", {
    runId,
    cwd,
    sessionId,
    prompt,
    permissionMode: "default",
    ...extra,
  });
  const ackMs = Date.now() - started;
  await waitForDone(runId);
  const first = events.find(
    (event) =>
      event.runId === runId &&
      (event.event === "sdk.delta" ||
        (event.event === "sdk.message" &&
          event.message?.type === "stream_event")),
  );
  return {
    result,
    ackMs,
    firstMs: first ? first.receivedAt - started : null,
    text: runText(runId),
  };
}

try {
  const hello = await request("hello");
  console.log("sidecar:", hello.node, hello.sdk);

  const first = await send("multi-1", "Reply with exactly: ONE");
  sessionId = first.result.sessionId || sessionId;
  console.log(
    "first:",
    JSON.stringify(first.text),
    "reused:",
    first.result.reused,
    "ack:",
    first.ackMs,
    "ms first:",
    first.firstMs,
    "ms",
  );
  if (!first.text.includes("ONE")) throw new Error("first turn failed");
  if (first.result.reused) throw new Error("first turn should create a host");

  const second = await send("multi-2", "Reply with exactly: TWO");
  console.log(
    "second:",
    JSON.stringify(second.text),
    "reused:",
    second.result.reused,
    "ack:",
    second.ackMs,
    "ms first:",
    second.firstMs,
    "ms",
  );
  if (!second.text.includes("TWO")) throw new Error("second turn failed");
  if (second.result.reused) throw new Error("second turn starts the resumable host");

  const third = await send(
    "multi-3",
    "Count from 1 to 200, one number per line.",
  );
  console.log(
    "third length:",
    third.text.length,
    "reused:",
    third.result.reused,
    "ack:",
    third.ackMs,
    "ms first:",
    third.firstMs,
    "ms",
  );
  if (!third.result.reused) throw new Error("third turn should reuse the host");

  const stopRun = "multi-stop";
  await request("sdk.start_query", {
    runId: stopRun,
    cwd,
    sessionId,
    prompt: "Count slowly from 1 to 300, one number per line.",
    permissionMode: "default",
  });
  const stopStarted = Date.now();
  while (
    Date.now() - stopStarted < 30_000 &&
    !runText(stopRun).length &&
    !events.some(
      (event) => event.runId === stopRun && event.event === "sdk.done",
    )
  ) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await request("sdk.stop_query", { runId: stopRun });
  await waitForDone(stopRun, 30_000);
  console.log("stopped after", runText(stopRun).length, "chars");

  const after = await send("multi-4", "Reply with exactly: AFTER_STOP");
  console.log("after stop:", JSON.stringify(after.text), "reused:", after.result.reused);
  if (!after.text.includes("AFTER_STOP")) {
    throw new Error("host did not recover after stop");
  }
  if (!after.result.reused) throw new Error("expected host reuse after stop");

  await request("shutdown").catch(() => undefined);
} finally {
  child.kill();
  rmSync(cwd, { recursive: true, force: true });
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
