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

import type { MessageDto } from "../types";
import { Markdown } from "./Markdown";
import { Icon } from "./Icon";
import { tr } from "../i18n";

export function SubagentView({
  messages,
  onOpenSubagent,
}: {
  messages: MessageDto[];
  onOpenSubagent?: (toolUseId: string, fallbackTitle: string) => void;
}) {
  if (!messages.length) {
    return <p className="subagent-empty">{tr("ui.subagent_transcript_empty")}</p>;
  }
  return (
    <div className="subagent-messages">
      {messages.map((message) => (
        <div className={`subagent-message ${message.role}`} key={message.id}>
          <div className="subagent-role">
            {message.role === "user" ? tr("ui.you") : "Claude"}
          </div>
          {message.thinking ? (
            <details className="subagent-thinking">
              <summary>{tr("ui.thinking")}</summary>
              <pre>{message.thinking.slice(0, 20_000)}</pre>
            </details>
          ) : null}
          {message.text ? <Markdown text={message.text} /> : null}
          {message.tools.map((tool) => {
            let input = "";
            try {
              input = JSON.stringify(tool.input ?? {}, null, 2);
            } catch {
              input = String(tool.input ?? "");
            }
            return (
              <details className="subagent-tool" key={tool.id}>
                <summary>
                  <b>{tool.name}</b>
                  <span>{tool.summary}</span>
                  {tool.id &&
                  (tool.name === "Task" || tool.name === "Agent") &&
                  onOpenSubagent ? (
                    <button
                      className="subagent-drill"
                      title={tr("ui.open_subagent_transcript")}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        onOpenSubagent(
                          tool.id,
                          tool.summary || tool.name,
                        );
                      }}
                    >
                      <Icon name="fork" />
                    </button>
                  ) : null}
                </summary>
                {input && input !== "{}" ? (
                  <>
                    <div className="subagent-tool-label">{tr("ui.input")}</div>
                    <pre>{input.slice(0, 12_000)}</pre>
                  </>
                ) : null}
                {tool.output ? (
                  <>
                    <div className="subagent-tool-label">{tr("ui.output")}</div>
                    <pre>{tool.output.slice(0, 20_000)}</pre>
                  </>
                ) : null}
              </details>
            );
          })}
        </div>
      ))}
    </div>
  );
}
