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

import type { MessageDto, SessionView } from "./types";
import { fmtCost } from "./lib";

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function toolText(tool: MessageDto["tools"][number]) {
  const lines = [`Tool: ${tool.name}`];
  if (tool.summary) lines.push(`Call: ${tool.summary}`);
  if (tool.output) lines.push(`Result:\n${tool.output}`);
  return lines.join("\n");
}

export function sessionToMarkdown(
  session: SessionView,
  messages: MessageDto[],
) {
  const lines = [
    `# ${session.title}`,
    "",
    `- Project: ${session.project}`,
    `- Working directory: ${session.cwd || "—"}`,
    `- Branch: ${session.branch || "—"}`,
    `- Model: ${session.model || "—"}`,
    `- Messages: ${session.messageCount}`,
    `- Cost: ${session.hasCost ? fmtCost(session.cost) : "unknown"}`,
    `- Updated: ${session.updatedAt || "—"}`,
    session.tags.length ? `- Tags: ${session.tags.join(", ")}` : "",
    "",
    "---",
    "",
  ].filter((line) => line !== "");

  for (const message of messages) {
    lines.push(`## ${message.role === "user" ? "You" : "Claude"}`, "");
    if (message.timestamp) lines.push(`_${message.timestamp}_`, "");
    if (message.text) lines.push(message.text, "");
    if (message.thinking) {
      lines.push("<details><summary>Thinking</summary>", "", message.thinking, "", "</details>", "");
    }
    for (const tool of message.tools) {
      lines.push("```text", toolText(tool), "```", "");
    }
  }
  return `${lines.join("\n")}\n`;
}

export function sessionToHtml(
  session: SessionView,
  messages: MessageDto[],
) {
  const title = escapeHtml(session.title);
  const meta = [
    ["Project", session.project],
    ["Working directory", session.cwd || "—"],
    ["Branch", session.branch || "—"],
    ["Model", session.model || "—"],
    ["Messages", String(session.messageCount)],
    ["Cost", session.hasCost ? fmtCost(session.cost) : "unknown"],
    ["Updated", session.updatedAt || "—"],
    ["Tags", session.tags.join(", ") || "—"],
  ]
    .map(
      ([label, value]) =>
        `<div><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`,
    )
    .join("");

  const body = messages
    .map((message) => {
      const isUser = message.role === "user";
      const text = escapeHtml(message.text).replace(/\n/g, "<br />");
      const thinking = message.thinking
        ? `<details><summary>Thinking</summary><pre>${escapeHtml(
            message.thinking,
          )}</pre></details>`
        : "";
      const tools = message.tools
        .map(
          (tool) => `<details class="tool"><summary>${escapeHtml(
            tool.name,
          )}</summary><pre>${escapeHtml(toolText(tool))}</pre></details>`,
        )
        .join("");
      return `<article class="msg ${isUser ? "user" : "assistant"}">
        <header><b>${isUser ? "You" : "Claude"}</b><time>${escapeHtml(
          message.timestamp || "",
        )}</time></header>
        <div class="text">${text}</div>
        ${thinking}${tools}
      </article>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>
  :root { color-scheme: light dark; }
  body { max-width: 860px; margin: 0 auto; padding: 40px 24px 80px; font: 15px/1.7 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  h1 { font-size: 26px; margin: 0 0 18px; }
  .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px 24px; padding: 16px 0 24px; border-bottom: 1px solid #9993; }
  .meta div { display: flex; justify-content: space-between; gap: 16px; font-size: 13px; }
  .meta span { opacity: .6; }
  .msg { padding: 18px 0; border-bottom: 1px solid #9992; }
  .msg header { display: flex; justify-content: space-between; margin-bottom: 10px; font-size: 12px; opacity: .7; }
  .msg.user .text { background: #8881; border-radius: 10px; padding: 12px 14px; }
  .text { overflow-wrap: anywhere; }
  details { margin-top: 10px; font-size: 13px; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; background: #8881; padding: 12px; border-radius: 8px; }
</style>
</head>
<body>
<h1>${title}</h1>
<div class="meta">${meta}</div>
${body}
</body>
</html>`;
}
