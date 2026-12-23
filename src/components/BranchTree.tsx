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

import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  MessageDto,
  SessionBranchLink,
  SessionView,
} from "../types";
import { fmtCost, relTime, statusLabel } from "../lib";
import { Icon } from "./Icon";
import { tr } from "../i18n";

type TreeLink = SessionBranchLink & { inferred?: boolean };

type BranchNodeData = {
  session: SessionView;
  link: TreeLink | null;
  children: BranchNodeData[];
};

function kindLabel(kind: string) {
  if (kind === "edit") return tr("ui.branch_kind_edit");
  if (kind === "message") return tr("ui.branch_kind_message");
  if (kind === "retry") return tr("ui.branch_kind_retry");
  return tr("ui.branch_kind_fork");
}

function inferBranchLinks(
  sessions: SessionView[],
  links: SessionBranchLink[],
): TreeLink[] {
  const recorded = links.map((link) => ({ ...link, inferred: false }));
  const recordedIds = new Set(links.map((link) => link.sessionId));
  const retrySuffix = ` (${tr("ui.retry_branch")})`;
  const suffixes: Array<[string, string]> = [
    [" (fork)", "fork"],
    [retrySuffix, "retry"],
    [" (重试分支)", "retry"],
    [" (retry branch)", "retry"],
  ];
  const inferred: TreeLink[] = [];

  for (const session of sessions) {
    if (recordedIds.has(session.id)) continue;
    const match = suffixes.find(([suffix]) => session.title.endsWith(suffix));
    if (!match) continue;
    const [suffix, kind] = match;
    const base = session.title.slice(0, -suffix.length).trim();
    if (!base) continue;
    const candidates = sessions
      .filter(
        (parent) =>
          parent.id !== session.id &&
          parent.title === base &&
          parent.project === session.project &&
          (parent.cwd || "") === (session.cwd || "") &&
          (parent.modifiedAtMs || 0) <= (session.modifiedAtMs || 0),
      )
      .sort(
        (left, right) =>
          (right.modifiedAtMs || 0) - (left.modifiedAtMs || 0),
      );
    const parent = candidates[0];
    if (!parent) continue;
    inferred.push({
      sessionId: session.id,
      parentId: parent.id,
      sourceMessageId: null,
      kind,
      label: null,
      createdAt: session.modifiedAtMs || 0,
      inferred: true,
    });
  }

  return [...recorded, ...inferred];
}

function buildTree(
  sessions: SessionView[],
  links: TreeLink[],
  currentId: string,
): BranchNodeData | null {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  if (!byId.has(currentId)) return null;

  const parentOf = new Map<string, string>();
  const linkOf = new Map<string, TreeLink>();
  const childrenOf = new Map<string, string[]>();

  for (const link of links) {
    if (!byId.has(link.sessionId) || !byId.has(link.parentId)) continue;
    if (link.sessionId === link.parentId) continue;
    parentOf.set(link.sessionId, link.parentId);
    linkOf.set(link.sessionId, link);
    const children = childrenOf.get(link.parentId) || [];
    children.push(link.sessionId);
    childrenOf.set(link.parentId, children);
  }

  // Find the topmost known ancestor of the selected session. A missing parent
  // (for example, a deleted session) simply promotes the child to the root.
  let rootId = currentId;
  const ancestors = new Set([rootId]);
  while (parentOf.has(rootId)) {
    const parent = parentOf.get(rootId);
    if (!parent || ancestors.has(parent)) break;
    ancestors.add(parent);
    rootId = parent;
  }

  const build = (id: string, trail: Set<string>): BranchNodeData => {
    const children = (childrenOf.get(id) || [])
      .filter((child) => !trail.has(child))
      .sort((left, right) => {
        const a = linkOf.get(left)?.createdAt || 0;
        const b = linkOf.get(right)?.createdAt || 0;
        if (a !== b) return a - b;
        return (
          (byId.get(left)?.modifiedAtMs || 0) -
          (byId.get(right)?.modifiedAtMs || 0)
        );
      })
      .map((child) => build(child, new Set([...trail, child])));
    const session = byId.get(id);
    if (!session) {
      throw new Error(`missing branch session: ${id}`);
    }
    return { session, link: linkOf.get(id) || null, children };
  };

  return build(rootId, new Set([rootId]));
}

function NodeView({
  node,
  currentId,
  onOpenSession,
  compareIds,
  onToggleCompare,
}: {
  node: BranchNodeData;
  currentId: string;
  onOpenSession: (id: string) => void;
  compareIds: string[];
  onToggleCompare: (id: string) => void;
}) {
  const current = node.session.id === currentId;
  const compared = compareIds.includes(node.session.id);
  const compareDisabled = !compared && compareIds.length >= 2;
  return (
    <div
      className="branch-node"
      data-branch-session={node.session.id}
      data-branch-current={current ? "true" : undefined}
    >
      <div className="branch-node-card-row">
        <button
          type="button"
          className={`branch-compare-toggle${compared ? " selected" : ""}`}
          title={
            compared
              ? tr("ui.remove_from_compare")
              : compareDisabled
                ? tr("ui.compare_hint", { count: 2 })
                : tr("ui.add_to_compare")
          }
          aria-label={
            compared
              ? tr("ui.remove_from_compare")
              : tr("ui.add_to_compare")
          }
          aria-pressed={compared}
          disabled={compareDisabled}
          onClick={() => onToggleCompare(node.session.id)}
        >
          <Icon name={compared ? "check" : "plus"} />
        </button>
        <button
          type="button"
          className={`branch-node-card${current ? " current" : ""}`}
          aria-current={current ? "true" : undefined}
          title={tr("ui.open_session")}
          onClick={() => onOpenSession(node.session.id)}
        >
        <span className="branch-node-icon">
          <Icon name={node.link ? "fork" : "branch"} />
        </span>
        <span className="branch-node-main">
          <span className="branch-node-title-line">
            <b>{node.session.title}</b>
            {current ? (
              <span className="branch-node-current">{tr("ui.current")}</span>
            ) : null}
          </span>
          <span className="branch-node-meta">
            <span>{node.session.project}</span>
            <span>·</span>
            <span>
              {node.session.messageCount} {tr("ui.messages")}
            </span>
            <span>·</span>
            <span>{relTime(node.session.updatedAt)}</span>
            <span>·</span>
            <span>{statusLabel(node.session.status)}</span>
          </span>
          {node.link ? (
            <span className="branch-node-label">
              <em>{kindLabel(node.link.kind)}</em>
              {node.link.inferred ? (
                <em className="inferred" title={tr("ui.inferred_branch")}>
                  {tr("ui.inferred")}
                </em>
              ) : null}
              {node.link.label ? <span>{node.link.label}</span> : null}
            </span>
          ) : null}
        </span>
        <span className="branch-node-side">
          <span>{fmtCost(node.session.cost)}</span>
          <Icon name="chevron" />
        </span>
        </button>
      </div>
      {node.children.length ? (
        <div className="branch-children">
          {node.children.map((child) => (
            <NodeView
              key={child.session.id}
              node={child}
              currentId={currentId}
              onOpenSession={onOpenSession}
              compareIds={compareIds}
              onToggleCompare={onToggleCompare}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function commonPrefixCount(left: MessageDto[], right: MessageDto[]) {
  const limit = Math.min(left.length, right.length);
  let count = 0;
  while (count < limit) {
    const a = left[count];
    const b = right[count];
    if (a.role !== b.role || a.text.trim() !== b.text.trim()) break;
    count += 1;
  }
  return count;
}

function CompareSessionHead({ session }: { session: SessionView }) {
  return (
    <div className="compare-pane-head">
      <b>{session.title}</b>
      <span>
        {session.project} · {fmtCost(session.cost)} ·{" "}
        {session.messageCount} {tr("ui.messages")} ·{" "}
        {session.toolCalls} {tr("ui.tool_calls")}
      </span>
      <span className="compare-pane-model">{session.model || "—"}</span>
    </div>
  );
}

function CompareMessages({
  session,
  messages,
  start,
}: {
  session: SessionView;
  messages: MessageDto[];
  start: number;
}) {
  const visible = messages.slice(start, start + 300);
  return (
    <div className="compare-pane">
      <CompareSessionHead session={session} />
      <div className="compare-message-scroll">
        {visible.length ? (
          visible.map((message, index) => (
            <div className="compare-message" key={message.id}>
              <div className="compare-message-meta">
                <b>
                  {message.role === "user" ? tr("ui.you") : "Claude"}
                </b>
                <span>#{start + index + 1}</span>
                {message.tools.length ? (
                  <span>
                    {message.tools.length} {tr("ui.tools")}
                  </span>
                ) : null}
              </div>
              <p>
                {message.text.trim().slice(0, 2000) ||
                  tr("ui.no_previewable_text_messages_in_this_session")}
              </p>
            </div>
          ))
        ) : (
          <div className="compare-empty">
            {start === messages.length
              ? tr("ui.no_divergence")
              : tr("ui.branch_compare_no_messages")}
          </div>
        )}
        {messages.length > start + 300 ? (
          <div className="compare-empty">
            {tr("ui.compare_truncated", { count: 300 })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function BranchTree({
  sessions,
  links,
  currentId,
  onOpenSession,
  onClose,
}: {
  sessions: SessionView[];
  links: SessionBranchLink[];
  currentId: string;
  onOpenSession: (id: string) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const allLinks = useMemo(
    () => inferBranchLinks(sessions, links),
    [links, sessions],
  );
  const tree = buildTree(sessions, allLinks, currentId);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareMessages, setCompareMessages] = useState<{
    left: MessageDto[];
    right: MessageDto[];
  }>({ left: [], right: [] });
  const [compareLoading, setCompareLoading] = useState(false);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!compareOpen || compareIds.length !== 2) return;
    let cancelled = false;
    setCompareLoading(true);
    Promise.all(
      compareIds.map((sessionId) =>
        invoke<MessageDto[]>("get_session_messages_full", { sessionId }),
      ),
    )
      .then(([left, right]) => {
        if (!cancelled) {
          setCompareMessages({
            left: Array.isArray(left) ? left : [],
            right: Array.isArray(right) ? right : [],
          });
        }
      })
      .catch(() => {
        if (!cancelled) setCompareMessages({ left: [], right: [] });
      })
      .finally(() => {
        if (!cancelled) setCompareLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [compareIds, compareOpen]);

  const toggleCompare = (id: string) => {
    setCompareIds((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      if (current.length >= 2) return current;
      return [...current, id];
    });
  };
  const compareSessions = compareIds
    .map((id) => sessions.find((session) => session.id === id))
    .filter((session): session is SessionView => Boolean(session));
  const common =
    compareOpen && compareMessages.left.length && compareMessages.right.length
      ? commonPrefixCount(compareMessages.left, compareMessages.right)
      : 0;
  const identical =
    compareOpen &&
    compareMessages.left.length === compareMessages.right.length &&
    common === compareMessages.left.length;

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className={`modal branch-tree-modal${compareOpen ? " compare-mode" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={
          compareOpen ? tr("ui.branch_compare") : tr("ui.branch_tree")
        }
        tabIndex={-1}
        ref={dialogRef}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="branch-tree-head">
          <div>
            <h3>
              {compareOpen ? tr("ui.branch_compare") : tr("ui.branch_tree")}
            </h3>
            <p className="m-sub">
              {compareOpen
                ? tr("ui.branch_compare_note")
                : tr("ui.branch_tree_description")}
            </p>
          </div>
          <div className="branch-tree-actions">
            {!compareOpen ? (
              <>
                <span className="branch-compare-count">
                  {tr("ui.compare_hint", { count: compareIds.length })}
                </span>
                <button
                  className="btn small"
                  disabled={compareIds.length !== 2}
                  onClick={() => setCompareOpen(true)}
                >
                  <Icon name="fork" />
                  {tr("ui.compare")}
                </button>
              </>
            ) : (
              <button
                className="btn small ghost"
                onClick={() => setCompareOpen(false)}
              >
                <Icon name="chevron" className="ic rotate-up" />
                {tr("ui.back_to_branch_tree")}
              </button>
            )}
            <button
              className="icon-btn"
              title={tr("ui.close")}
              aria-label={tr("ui.close")}
              onClick={onClose}
            >
              <Icon name="x" />
            </button>
          </div>
        </div>
        {compareOpen ? (
          <div className="branch-compare">
            {compareLoading ? (
              <div className="branch-compare-loading">
                {tr("ui.loading_compare")}
              </div>
            ) : compareSessions.length === 2 ? (
              <>
                <div className="branch-compare-meta">
                  <span>
                    {tr("ui.common_prefix")} <b>{common}</b>
                  </span>
                  <span>
                    {identical
                      ? tr("ui.no_divergence")
                      : tr("ui.diverged_at", { count: common })}
                  </span>
                </div>
                <div className="compare-grid">
                  <CompareMessages
                    session={compareSessions[0]}
                    messages={compareMessages.left}
                    start={common}
                  />
                  <CompareMessages
                    session={compareSessions[1]}
                    messages={compareMessages.right}
                    start={common}
                  />
                </div>
              </>
            ) : (
              <div className="branch-compare-loading">
                {tr("ui.select_branches_to_compare")}
              </div>
            )}
          </div>
        ) : (
          <div className="branch-tree-scroll">
            {tree ? (
              <NodeView
                node={tree}
                currentId={currentId}
                onOpenSession={onOpenSession}
                compareIds={compareIds}
                onToggleCompare={toggleCompare}
              />
            ) : (
              <p className="branch-tree-empty">{tr("ui.branch_tree_empty")}</p>
            )}
            {tree && !tree.link && !tree.children.length ? (
              <p className="branch-tree-empty">{tr("ui.branch_tree_empty")}</p>
            ) : null}
          </div>
        )}
        {!compareOpen ? (
          <p className="branch-tree-note">{tr("ui.branch_tree_note")}</p>
        ) : null}
      </div>
    </div>
  );
}
