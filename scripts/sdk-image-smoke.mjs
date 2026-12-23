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
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sidecar = fileURLToPath(new URL("../sidecar/index.mjs", import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), "claude-sessions-image-smoke-"));
const imagePath = join(cwd, "pixel.png");
writeFileSync(
  imagePath,
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64",
  ),
);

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
    events.push(value);
    if (value.event === "sdk.message" && value.message?.session_id) {
      sessionId = value.message.session_id;
    }
    if (value.event === "sdk.error") {
      console.error("SDK error:", value.error?.message);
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
    }, 90_000);
    pending.set(id, (value) => {
      clearTimeout(timer);
      if (value.error) reject(new Error(value.error.message));
      else resolve(value.result);
    });
  });
}

try {
  const hello = await request("hello");
  console.log("sidecar:", hello.node, hello.sdk);

  const runId = `image-smoke-${Date.now()}`;
  await request("sdk.start_query", {
    runId,
    cwd,
    prompt: "Reply with exactly: IMAGE_OK",
    permissionMode: "default",
    attachments: [
      { path: imagePath, name: "pixel.png", mediaType: "image/png" },
    ],
  });

  const started = Date.now();
  while (Date.now() - started < 75_000) {
    if (events.some((event) => event.event === "sdk.done")) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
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
  console.log("stream text:", JSON.stringify(text));
  if (!text.includes("IMAGE_OK")) {
    throw new Error("image prompt did not produce IMAGE_OK");
  }
  await request("sdk.stop_query", { runId }).catch(() => undefined);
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
