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
import { memo, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type {
  MessageSearchHit,
  SearchIndexStatus,
  SessionView,
  TagSummary,
} from "../types";
import {
  fmtCost,
  projectLetter,
  projectTone,
  relTimeMs,
  statusDot,
} from "../lib";
import { Icon } from "./Icon";
import { tr } from "../i18n";
import { GettingStartedCard, type ChecklistState } from "./Onboarding";

export type SessionFilter = "all" | "live" | "starred" | "archived";
export type SessionSort = "recent" | "cost" | "messages";
export type DateFilter = "all" | "7d" | "30d";

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function Highlight({ text, query }: { text: string; query: string }) {
  const trimmed = query.trim();
  if (!trimmed) return <>{text}</>;
  const parts = text.split(new RegExp(`(${escapeRegExp(trimmed)})`, "ig"));
  return (
    <>
      {parts.map((part, index) =>
        part.toLowerCase() === trimmed.toLowerCase() ? (
          <mark key={`${part}-${index}`}>{part}</mark>
        ) : (
          <span key={`${part}-${index}`}>{part}</span>
        ),
      )}
    </>
  );
}

export const Sidebar = memo(function Sidebar({
  sessions,
  selectedId,
  language,
  query,
  messageHits,
  searchIndexStatus,
  searchIndexFailed,
  onOpenMessage,
  onQuery,
  filter,
  onFilter,
  sort,
  onSort,
  starred,
  archived,
  onSelect,
  onStar,
  onRestore,
  onNewSession,
  onContextMenu,
  batchMode,
  batchSelected,
  onToggleBatchMode,
  onToggleBatchSelect,
  onBatchAction,
  tags,
  models,
  tagFilter,
  modelFilter,
  dateFilter,
  onTagFilter,
  onModelFilter,
  onDateFilter,
  guide,
}: {
  sessions: SessionView[];
  selectedId: string | null;
  language: string;
  query: string;
  messageHits: MessageSearchHit[];
  searchIndexStatus: SearchIndexStatus | null;
  searchIndexFailed: boolean;
  onOpenMessage: (sessionId: string, messageId: string) => void;
  onQuery: (value: string) => void;
  filter: SessionFilter;
  onFilter: (value: SessionFilter) => void;
  sort: SessionSort;
  onSort: (value: SessionSort) => void;
  starred: Set<string>;
  archived: Set<string>;
  onSelect: (id: string) => void;
  onStar: (id: string) => void;
  onRestore: (id: string) => void;
  onNewSession: () => void;
  onContextMenu: (id: string, x: number, y: number) => void;
  batchMode: boolean;
  batchSelected: Set<string>;
  onToggleBatchMode: () => void;
  onToggleBatchSelect: (id: string) => void;
  onBatchAction: (action: "tag" | "archive" | "export" | "delete") => void;
  tags: TagSummary[];
  models: string[];
  tagFilter: string;
  modelFilter: string;
  dateFilter: DateFilter;
  onTagFilter: (value: string) => void;
  onModelFilter: (value: string) => void;
  onDateFilter: (value: DateFilter) => void;
  guide: {
    state: ChecklistState;
    onToggleCollapse: () => void;
    onDismiss: () => void;
    onOpenSession: () => void;
    onFocusSearch: () => void;
    onNewSession: () => void;
    onOpenSettings: () => void;
    onOpenPermissions: () => void;
  } | null;
}) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const visible = useMemo(() => {
    const archiveMode = filter === "archived";
    const cutoff =
      dateFilter === "all"
        ? 0
        : Date.now() - (dateFilter === "7d" ? 7 : 30) * 86400000;
    const list = sessions.filter((session) => {
      const isArchived = archived.has(session.id);
      if (archiveMode ? !isArchived : isArchived) return false;
      if (filter === "live" && !session.live) return false;
      if (filter === "starred" && !starred.has(session.id)) return false;
      if (tagFilter && !session.tags.includes(tagFilter)) return false;
      if (modelFilter && session.model !== modelFilter) return false;
      if (cutoff && (session.modifiedAtMs || 0) < cutoff) return false;
      return true;
    });

    list.sort((left, right) => {
      if (sort === "cost") return (right.cost || 0) - (left.cost || 0);
      if (sort === "messages") return (right.messageCount || 0) - (left.messageCount || 0);
      return (right.modifiedAtMs || 0) - (left.modifiedAtMs || 0);
    });
    return list;
  }, [
    sessions,
    filter,
    starred,
    archived,
    sort,
    tagFilter,
    modelFilter,
    dateFilter,
  ]);

  const archiveMode = filter === "archived";
  const live = archiveMode ? [] : visible.filter((session) => session.live);
  const rest = archiveMode ? visible : visible.filter((session) => !session.live);
  const scrollRef = useRef<HTMLDivElement>(null);
  const projectCount = new Set(sessions.map((session) => session.project)).size;
  const totalCost = sessions.reduce((total, session) => total + (session.cost || 0), 0);
  const unknownCostCount = sessions.filter((session) => !session.hasCost).length;

  const item = (session: SessionView) => {
    const isArchived = archived.has(session.id);
    const isStarred = starred.has(session.id);
    return (
      <div
        key={session.id}
        className={`session-item${session.id === selectedId ? " active" : ""}${
          isArchived ? " archived" : ""
        }${batchSelected.has(session.id) ? " batch-selected" : ""}${
          batchMode ? " batch-mode" : ""
        }`}
        role="button"
        tabIndex={0}
        title={session.title}
        onClick={() => {
          if (batchMode) onToggleBatchSelect(session.id);
          else onSelect(session.id);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          onContextMenu(session.id, event.clientX, event.clientY);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (batchMode) onToggleBatchSelect(session.id);
            else onSelect(session.id);
          }
        }}
      >
        {batchMode ? (
          <span className="batch-check">
            {batchSelected.has(session.id) ? <Icon name="check" /> : null}
          </span>
        ) : null}
        <div
          className={`proj-badge tone-${projectTone(session.project)}`}
          title={session.project}
        >
          {projectLetter(session.project)}
        </div>
        <div className="s-main">
          <div className="s-title">
            <Highlight text={session.title} query={query} />
          </div>
          <div className="s-meta">
            {session.status === "busy" ? (
              <span className="s-working">
                <i className="dot busy" />
                {tr("ui.working")}
              </span>
            ) : session.live || session.external ? (
              <i
                className={`s-status ${
                  session.external ? "external" : statusDot(session.status)
                }`}
                title={
                  session.external
                    ? tr("ui.system_terminal")
                    : undefined
                }
              />
            ) : null}
            {session.mode ? (
              <span
                className={`s-mode-ico ${session.mode}`}
                title={tr(
                  session.mode === "native"
                    ? "ui.terminal_mode"
                    : "ui.chat_mode",
                )}
              >
                <Icon
                  name={session.mode === "native" ? "terminal" : "panel"}
                  className="ic tiny"
                />
              </span>
            ) : null}
            <span>
              {isArchived
                ? `${tr("ui.archived_2")} ${relTimeMs(session.modifiedAtMs)}`
                : relTimeMs(session.modifiedAtMs)}
            </span>
            {session.cost ? (
              <>
                <span className="sev">·</span>
                <span className="cost">{fmtCost(session.cost)}</span>
              </>
            ) : null}
          </div>
        </div>
        {isArchived ? (
          <div className="s-row-actions">
            <button
              className="s-act"
              data-archive-restore={session.id}
              title={tr("ui.restore_to_session_list")}
              onClick={(event) => {
                event.stopPropagation();
                onRestore(session.id);
              }}
            >
              <Icon name="restore" />
            </button>
          </div>
        ) : (
          <button
            className={`s-star${isStarred ? " on" : ""}`}
            data-star={session.id}
            title={isStarred ? tr("ui.remove_from_favorites") : tr("ui.favorite")}
            onClick={(event) => {
              event.stopPropagation();
              onStar(session.id);
            }}
          >
            <Icon name="star" />
          </button>
        )}
      </div>
    );
  };

  const rows: Array<{ key: string; node: React.ReactNode; estimate: number }> =
    [];
  const section = (key: string, label: string, count: number) => {
    rows.push({
      key,
      estimate: 36,
      node: (
        <div className="section-label">
          {label} <span className="count">{count}</span>
        </div>
      ),
    });
  };
  if (live.length) {
    section("live-header", tr("ui.active"), live.length);
    for (const session of live) {
      rows.push({ key: session.id, estimate: 56, node: item(session) });
    }
  }
  if (rest.length) {
    section(
      "rest-header",
      archiveMode ? tr("ui.archived") : tr("ui.session_history"),
      rest.length,
    );
    for (const session of rest) {
      rows.push({ key: session.id, estimate: 56, node: item(session) });
    }
  }
  const searchIndexPending = Boolean(
    query.trim() && searchIndexStatus && searchIndexStatus.pending > 0,
  );
  if (searchIndexPending && searchIndexStatus) {
    rows.push({
      key: "search-index-progress",
      estimate: 42,
      node: (
        <div className={`search-index-note${searchIndexFailed ? " failed" : ""}`}>
          {searchIndexFailed ? null : (
            <span className="spinner search-index-spinner" aria-hidden="true" />
          )}
          <span>
            {searchIndexFailed
              ? tr("ui.message_index_incomplete")
              : tr("ui.message_index_progress", {
                  indexed: searchIndexStatus.indexed,
                  total: searchIndexStatus.total,
                })}
          </span>
        </div>
      ),
    });
  }
  if (query.trim() && messageHits.length) {
    section("hits-header", tr("ui.message_matches"), messageHits.length);
    for (const hit of messageHits) {
      rows.push({
        key: `${hit.sessionId}-${hit.messageId}`,
        estimate: 58,
        node: (
          <button
            className="message-hit"
            onClick={() => onOpenMessage(hit.sessionId, hit.messageId)}
          >
            <span className="mh-title">
              {hit.sessionTitle}
              <em>{hit.project}</em>
            </span>
            <span className="mh-snippet">
              <Highlight text={hit.snippet} query={query} />
            </span>
          </button>
        ),
      });
    }
  }
  if (!visible.length && !messageHits.length && !searchIndexPending) {
    rows.push({
      key: "empty",
      estimate: 80,
      node: (
        <div className="empty-list">
          {archiveMode
            ? query.trim()
              ? tr("ui.no_archived_sessions_match")
              : tr("ui.no_archived_sessions_yet")
            : tr("ui.no_matching_sessions")}
        </div>
      ),
    });
  }

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => rows[index]?.estimate ?? 56,
    overscan: 8,
  });

  return (
    <aside className="sidebar" lang={language}>
      <div className="sidebar-top" data-tour="sidebar">
        <div className="sidebar-heading">
          <h2>{tr("ui.sessions")}</h2>
          <div className="sidebar-heading-actions">
            <button
              className={`icon-btn${batchMode ? " active" : ""}`}
              title={tr("ui.batch_select")}
              onClick={onToggleBatchMode}
            >
              <Icon name="check" />
            </button>
            <button
              className="icon-btn accent"
              title={tr("ui.new_session")}
              data-tour="new-session"
              onClick={onNewSession}
            >
              <Icon name="plus" />
            </button>
          </div>
        </div>
        <label className="search-field" data-tour="search">
          <Icon name="search" />
          <input
            id="searchInput"
            type="search"
            placeholder={tr("ui.search_titles_projects_prompts_tags")}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
          />
          <kbd>⌘K</kbd>
        </label>
        <div className="filter-row">
          <button
            className={`chip${filter === "all" ? " active" : ""}`}
            data-filter="all"
            onClick={() => onFilter("all")}
          >
            {tr("ui.all")}
          </button>
          <button
            className={`chip${filter === "live" ? " active" : ""}`}
            data-filter="live"
            onClick={() => onFilter("live")}
          >
            <i className="dot busy" />
            {tr("ui.active")}
          </button>
          <button
            className={`chip${filter === "starred" ? " active" : ""}`}
            data-filter="starred"
            onClick={() => onFilter("starred")}
          >
            <Icon name="star" className="ic tiny" />
            {tr("ui.favorites")}
          </button>
          <button
            className={`chip${filter === "archived" ? " active" : ""}`}
            data-filter="archived"
            title={tr("ui.archiving_only_hides_sessions_deletion_requires_confirmation")}
            onClick={() => onFilter("archived")}
          >
            {tr("ui.archive")}
          </button>
          <select
            className="mini-select"
            title={tr("ui.sort")}
            value={sort}
            onChange={(event) => onSort(event.target.value as SessionSort)}
          >
            <option value="recent">{tr("ui.recent")}</option>
            <option value="cost">{tr("ui.cost")}</option>
            <option value="messages">{tr("ui.messages")}</option>
          </select>
          <button
            className={`chip filter-toggle${filtersOpen || tagFilter || modelFilter || dateFilter !== "all" ? " active" : ""}`}
            aria-expanded={filtersOpen}
            title={tr("ui.filters")}
            onClick={() => setFiltersOpen((value) => !value)}
          >
            {tagFilter || modelFilter || dateFilter !== "all" ? (
              <span className="filter-count">
                {[tagFilter, modelFilter, dateFilter !== "all" ? "date" : ""].filter(Boolean).length}
              </span>
            ) : (
              <Icon name="sliders" className="ic tiny" />
            )}
            {tr("ui.filters")}
          </button>
        </div>
        {filtersOpen ? (
          <div className="filter-extra">
            <label>
              <span>{tr("ui.tag")}</span>
              <select value={tagFilter} onChange={(event) => onTagFilter(event.target.value)}>
                <option value="">{tr("ui.all_tags")}</option>
                {tags.map((tag) => (
                  <option value={tag.name} key={tag.id}>
                    {tag.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{tr("ui.model")}</span>
              <select value={modelFilter} onChange={(event) => onModelFilter(event.target.value)}>
                <option value="">{tr("ui.all_models")}</option>
                {models.map((model) => (
                  <option value={model} key={model}>
                    {model}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{tr("ui.date")}</span>
              <select
                value={dateFilter}
                onChange={(event) => onDateFilter(event.target.value as DateFilter)}
              >
                <option value="all">{tr("ui.all_time")}</option>
                <option value="7d">{tr("ui.last_7_days")}</option>
                <option value="30d">{tr("ui.last_30_days")}</option>
              </select>
            </label>
            {tagFilter || modelFilter || dateFilter !== "all" ? (
              <button
                className="filter-clear"
                onClick={() => {
                  onTagFilter("");
                  onModelFilter("");
                  onDateFilter("all");
                }}
              >
                {tr("ui.clear")}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {guide ? <GettingStartedCard {...guide} /> : null}

      <div className="session-scroll" id="sessionScroll" ref={scrollRef}>
        <div
          style={{
            height: `${rowVirtualizer.getTotalSize()}px`,
            position: "relative",
            width: "100%",
          }}
        >
          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
            const row = rows[virtualRow.index];
            if (!row) return null;
            return (
              <div
                key={row.key}
                data-index={virtualRow.index}
                ref={rowVirtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${virtualRow.start}px)`,
                }}
              >
                {row.node}
              </div>
            );
          })}
        </div>
      </div>

      {batchMode ? (
        <div className="batch-bar">
          <span className="batch-count">
            {tr("msg.selected_count", { count: batchSelected.size })}
          </span>
          <button
            disabled={!batchSelected.size}
            onClick={() => onBatchAction("tag")}
          >
            {tr("ui.tag")}
          </button>
          {archiveMode ? (
            <button
              className="batch-delete"
              disabled={!batchSelected.size}
              onClick={() => onBatchAction("delete")}
            >
              {tr("ui.batch_delete_button")}
            </button>
          ) : (
            <button
              disabled={!batchSelected.size}
              onClick={() => onBatchAction("archive")}
            >
              {tr("ui.archive")}
            </button>
          )}
          <button
            disabled={!batchSelected.size}
            onClick={() => onBatchAction("export")}
          >
            {tr("ui.export")}
          </button>
          <button className="batch-close" onClick={onToggleBatchMode}>
            <Icon name="x" />
          </button>
        </div>
      ) : null}

      <div className="sidebar-foot">
        <div className="usage-mini">
          <div className="usage-mini-top">
            <span>
              {unknownCostCount
                ? tr("ui.known_session_cost")
                : tr("ui.total_session_cost_2")}
            </span>
            <b>{fmtCost(totalCost)}</b>
          </div>
          <div className="usage-mini-sub">
            {tr("msg.sessions_count", { count: sessions.length })} ·{" "}
            {tr("msg.projects_count", { count: projectCount })}
            {unknownCostCount
              ? tr("msg.unknown_cost_records_suffix", { count: unknownCostCount })
              : ""}
          </div>
        </div>
      </div>
    </aside>
  );
});
