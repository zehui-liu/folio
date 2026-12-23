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

import { memo, useState } from "react";
import type { InteractionMode, SessionView, TagSummary } from "../types";
import {
  absTime,
  fmtBytes,
  fmtCost,
  fmtNum,
  projectTone,
  relTime,
  shortId,
  statusDot,
  statusLabel,
  tagTone,
} from "../lib";
import { Icon } from "./Icon";
import { tr } from "../i18n";
import {
  terminalProcessLabel,
  type TerminalProcessStatus,
} from "./SessionStatus";

export const Inspector = memo(function Inspector({
  session,
  tags,
  mode,
  terminalStatus,
  drawerOpen = false,
  drawerClosing = false,
  onClose,
  onAssignTag,
  onRemoveTag,
  onCopyId,
  onTagClick,
}: {
  session: SessionView | null;
  tags: TagSummary[];
  mode?: InteractionMode;
  terminalStatus?: TerminalProcessStatus | null;
  drawerOpen?: boolean;
  drawerClosing?: boolean;
  onClose: () => void;
  onAssignTag: (name: string) => void;
  onRemoveTag: (name: string) => void;
  onCopyId: () => void;
  onTagClick: (name: string) => void;
}) {
  const [tagInput, setTagInput] = useState("");
  if (!session) {
    return (
      <aside
      className={`inspector${drawerOpen ? " drawer-open" : ""}${
        drawerClosing ? " drawer-closing" : ""
      }`}
      id="inspector"
    >
        <div className="insp-head">
          <span>{tr("ui.session_details")}</span>
          <button
            className="icon-btn"
            title={tr("ui.close")}
            aria-label={tr("ui.close")}
            onClick={onClose}
          >
            <Icon name="x" />
          </button>
        </div>
        <div className="insp-section">
          <div className="muted" style={{ fontSize: 12 }}>
            {tr("ui.select_a_session_to_view_details")}
          </div>
        </div>
      </aside>
    );
  }

  const maxToken = Math.max(
    1,
    session.inputTokens,
    session.outputTokens,
    session.cacheReadTokens,
    session.cacheCreationTokens,
  );
  const topTools = [...session.tools].slice(0, 6);
  const maxTool = Math.max(1, ...topTools.map((tool) => tool.count));

  const submitTag = () => {
    const value = tagInput.trim();
    if (!value) return;
    onAssignTag(value);
    setTagInput("");
  };

  return (
    <aside
      className={`inspector${drawerOpen ? " drawer-open" : ""}${
        drawerClosing ? " drawer-closing" : ""
      }`}
      id="inspector"
    >
      <div className="insp-head">
        <span>{tr("ui.session_details")}</span>
        <button
          className="icon-btn"
          data-close-inspector
          title={tr("ui.close")}
          aria-label={tr("ui.close")}
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </div>

      <div className="insp-section">
        <div className="insp-title">{tr("ui.overview")}</div>
        <dl className="kv">
          <dt>{tr("ui.status")}</dt>
          <dd>
            <i
              className={`dot ${
                session.external
                  ? "external"
                  : mode === "native"
                    ? terminalStatus
                      ? `terminal-${terminalStatus}`
                      : "off"
                    : statusDot(session.status)
              }`}
            />
            {session.external
              ? tr("ui.system_terminal")
              : mode === "native"
                ? terminalProcessLabel(terminalStatus)
                : statusLabel(session.status)}
          </dd>
          <dt>{tr("ui.session_id")}</dt>
          <dd className="mono copyable">
            <span>{shortId(session.id)}…</span>
            <button data-copy-id title={tr("ui.copy_full_id")} onClick={onCopyId}>
              <Icon name="copy" />
            </button>
          </dd>
          <dt>{tr("ui.project")}</dt>
          <dd title={session.cwd || ""}>{session.project}</dd>
          <dt>{tr("ui.branch")}</dt>
          <dd>{session.branch || "main"}</dd>
          <dt>{tr("ui.model")}</dt>
          <dd className="mono">{session.model || "—"}</dd>
          <dt>{tr("ui.created")}</dt>
          <dd>{absTime(session.createdAt)}</dd>
          <dt>{tr("ui.active_2")}</dt>
          <dd>{relTime(session.updatedAt)}</dd>
          <dt>{tr("ui.messages")}</dt>
          <dd>{tr("msg.inspector.message_count", { count: fmtNum(session.messageCount) })}</dd>
          <dt>{tr("ui.tool_calls")}</dt>
          <dd>{tr("msg.inspector.tool_call_count", { count: fmtNum(session.toolCalls) })}</dd>
          <dt>{tr("ui.file_size")}</dt>
          <dd>{fmtBytes(session.fileSize)}</dd>
        </dl>
      </div>

      <div className="insp-section">
        <div className="insp-title">
          {tr("ui.tools")} <span className="muted">{session.tools.length}</span>
        </div>
        {topTools.length ? (
          <div className="usage-row" style={{ display: "block" }}>
            {topTools.map((tool) => (
              <div className="usage-row" key={tool.name}>
                <span className="label" style={{ width: 64 }}>
                  {tool.name}
                </span>
                <span className="track">
                  <i style={{ width: `${(tool.count / maxTool) * 100}%` }} />
                </span>
                <span className="val">{fmtNum(tool.count)}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="muted" style={{ fontSize: 11 }}>
            {tr("ui.no_tool_calls_recorded_in_the_head_of_this_session")}
          </div>
        )}
      </div>

      <div className="insp-section">
        <div className="insp-title">{tr("ui.usage")}</div>
        <div className="usage-row">
          <span className="label">{tr("ui.input")}</span>
          <span className="track">
            <i style={{ width: `${(session.inputTokens / maxToken) * 100}%` }} />
          </span>
          <span className="val">{fmtNum(session.inputTokens)}</span>
        </div>
        <div className="usage-row">
          <span className="label">{tr("ui.output")}</span>
          <span className="track">
            <i style={{ width: `${(session.outputTokens / maxToken) * 100}%` }} />
          </span>
          <span className="val">{fmtNum(session.outputTokens)}</span>
        </div>
        <div className="usage-row">
          <span className="label">{tr("ui.cache_read")}</span>
          <span className="track">
            <i style={{ width: `${(session.cacheReadTokens / maxToken) * 100}%` }} />
          </span>
          <span className="val">{fmtNum(session.cacheReadTokens)}</span>
        </div>
        <div className="usage-row">
          <span className="label">{tr("ui.cache_write")}</span>
          <span className="track">
            <i style={{ width: `${(session.cacheCreationTokens / maxToken) * 100}%` }} />
          </span>
          <span className="val">{fmtNum(session.cacheCreationTokens)}</span>
        </div>
        <div className="cost-line">
          <span>{tr("ui.total_session_cost")}</span>
          <b>{session.hasCost ? fmtCost(session.cost) : tr("ui.not_recorded")}</b>
        </div>
        <div className="session-size-note">
          {tr("msg.inspector.indexed_events", {
            size: fmtBytes(session.fileSize),
            count: fmtNum(session.messageCount),
          })}
          {!session.hasCost
            ? tr("ui.no_cost_state_in_this_session_cost_is_unknown")
            : ""}
        </div>
      </div>

      <div className="insp-section">
        <div className="insp-title">
          {tr("ui.tags")} <span className="muted">{session.tags.length}</span>
        </div>
        <div className="tags-wrap">
          {session.tags.map((name) => {
            const tag = tags.find((item) => item.name === name);
            return (
              <span
                className="tag-chip"
                key={name}
                data-open-tag={name}
                title={tr("msg.manage_tag", { name })}
                onClick={() => onTagClick(name)}
              >
                <i className={`tag-dot t${tagTone(tag?.color)}`} style={{ width: 6, height: 6 }} />
                {name}
                <button
                  data-remove-tag={name}
                  title={tr("ui.remove")}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemoveTag(name);
                  }}
                >
                  <Icon name="x" />
                </button>
              </span>
            );
          })}
          <input
            className="tag-input"
            id="tagInput"
            placeholder={tr("ui.tag")}
            maxLength={24}
            value={tagInput}
            onChange={(event) => setTagInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                submitTag();
              }
            }}
          />
        </div>
        <div className="session-size-note" style={{ marginTop: 8 }}>
          {tr("ui.type_a_tag_name_and_press_enter_missing_tags_are_created_automatically")}
        </div>
      </div>

      <div className="insp-section">
        <div className="insp-title">{tr("ui.project")}</div>
        <div className={`proj-badge tone-${projectTone(session.project)}`} style={{ display: "inline-grid" }}>
          {session.project.slice(0, 1).toUpperCase()}
        </div>
        <div className="session-size-note mono" style={{ marginTop: 8, overflowWrap: "anywhere" }}>
          {session.cwd || session.path}
        </div>
      </div>
    </aside>
  );
});
