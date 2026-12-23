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

import { useMemo } from "react";
import type { SessionView, TagSummary } from "../types";
import { fmtCost, fmtNum, projectTone, relTimeMs, statusDot, tagTone } from "../lib";
import { Icon } from "./Icon";
import { tr } from "../i18n";

export function TagsView({
  tags,
  sessions,
  selectedTag,
  onSelectTag,
  onCreate,
  onRename,
  onDelete,
  onMerge,
  onOpenSession,
  onRemoveFromSession,
}: {
  tags: TagSummary[];
  sessions: SessionView[];
  selectedTag: string | null;
  onSelectTag: (name: string) => void;
  onCreate: () => void;
  onRename: (tag: TagSummary) => void;
  onDelete: (tag: TagSummary) => void;
  onMerge: (tag: TagSummary) => void;
  onOpenSession: (id: string) => void;
  onRemoveFromSession: (sessionId: string, tagName: string) => void;
}) {
  const data = useMemo(() => {
    const map = new Map<
      string,
      {
        tag: TagSummary;
        sessions: SessionView[];
        cost: number;
        last: number;
      }
    >();
    for (const tag of tags) {
      map.set(tag.name, { tag, sessions: [], cost: 0, last: 0 });
    }
    for (const session of sessions) {
      for (const name of session.tags) {
        let entry = map.get(name);
        if (!entry) {
          entry = {
            tag: { id: name, name, color: "t0", count: 0, createdAt: 0 },
            sessions: [],
            cost: 0,
            last: 0,
          };
          map.set(name, entry);
        }
        entry.sessions.push(session);
        entry.cost += session.cost || 0;
        entry.last = Math.max(entry.last, session.modifiedAtMs || 0);
      }
    }
    return [...map.values()].sort(
      (left, right) =>
        right.last - left.last ||
        right.sessions.length - left.sessions.length ||
        left.tag.name.localeCompare(right.tag.name, "zh"),
    );
  }, [tags, sessions]);

  const selected =
    data.find((entry) => entry.tag.name === selectedTag) || data[0] || null;
  const taggedProjects = new Set(data.flatMap((entry) => entry.sessions.map((s) => s.project))).size;
  const totalUses = data.reduce((total, entry) => total + entry.sessions.length, 0);

  return (
    <div className="tags">
      <div className="tags-head">
        <div>
          <h1>{tr("ui.tags")}</h1>
          <p>
            {tr("msg.tags_summary", {
              tags: data.length,
              projects: taggedProjects,
              uses: totalUses,
            })}
          </p>
        </div>
        <button className="btn primary" data-tag-new onClick={onCreate}>
          <Icon name="plus" />
          {tr("ui.new_tag")}
        </button>
      </div>

      <div className="tags-body">
        <aside className="tag-list">
          <div className="tag-list-head">
            <span>{tr("ui.all_tags")}</span>
            <span>{data.length}</span>
          </div>
          {data.map((entry) => (
            <button
              className={`tag-row${entry.tag.name === selected?.tag.name ? " active" : ""}`}
              key={entry.tag.name}
              data-tag-name={entry.tag.name}
              onClick={() => onSelectTag(entry.tag.name)}
            >
              <i className={`tag-dot t${tagTone(entry.tag.color)}`} />
              <span className="tag-name">{entry.tag.name}</span>
              <span className="tag-count">{entry.sessions.length}</span>
            </button>
          ))}
          {!data.length ? <div className="tag-list-empty">{tr("ui.no_tags_yet")}</div> : null}
        </aside>

        <section className="tag-detail">
          {!selected ? (
            <div className="tag-empty">
              <b>{tr("ui.no_tags_yet")}</b>
              <p>{tr("ui.create_a_tag_then_add_it_to_a_session_from_the_details_panel")}</p>
            </div>
          ) : (
            <>
              <div className="tag-detail-head">
                <div className="tag-title-line">
                  <i className={`tag-dot big t${tagTone(selected.tag.color)}`} />
                  <h2>{selected.tag.name}</h2>
                  <span className="tag-sum">
                    {tr("msg.tag_sessions_summary", {
                      sessions: selected.sessions.length,
                      projects: new Set(
                        selected.sessions.map((session) => session.project),
                      ).size,
                    })}
                  </span>
                </div>
                <div className="tag-actions">
                  <button className="btn small ghost" data-tag-act="rename" onClick={() => onRename(selected.tag)}>
                    {tr("ui.rename")}
                  </button>
                  {data.length > 1 ? (
                    <button className="btn small ghost" data-tag-act="merge" onClick={() => onMerge(selected.tag)}>
                      {tr("ui.merge")}
                    </button>
                  ) : null}
                  <button
                    className="btn small ghost danger"
                    data-tag-act="delete"
                    onClick={() => onDelete(selected.tag)}
                  >
                    {tr("ui.delete")}
                  </button>
                </div>
                <p className="tag-detail-sub">
                  {tr("ui.total_2")} {fmtCost(selected.cost)} · {tr("ui.updated")}{" "}
                  {selected.last ? relTimeMs(selected.last) : "—"}
                </p>
              </div>

              <div className="tag-session-list">
                {selected.sessions.length ? (
                  [...selected.sessions]
                    .sort((left, right) => (right.modifiedAtMs || 0) - (left.modifiedAtMs || 0))
                    .map((session) => (
                      <div className="tag-session-row" key={session.id}>
                        <button
                          className="tag-session-main"
                          data-tag-session={session.id}
                          onClick={() => onOpenSession(session.id)}
                        >
                          <span className="ts-title">{session.title}</span>
                          <span className="ts-meta">
                            <i className={`dot ${statusDot(session.status)}`} />
                            <span className={`proj-badge tone-${projectTone(session.project)}`} style={{ width: 14, height: 14, fontSize: 8 }}>
                              {session.project.slice(0, 1).toUpperCase()}
                            </span>
                            {session.project} · {relTimeMs(session.modifiedAtMs)} ·{" "}
                            {tr("msg.messages_count", {
                              count: fmtNum(session.messageCount),
                            })}
                          </span>
                        </button>
                        <span className="ts-cost">{fmtCost(session.cost)}</span>
                        <button
                          className="tag-session-x"
                          data-tag-remove={session.id}
                          title={tr("ui.remove_tag_from_this_session")}
                          onClick={() => onRemoveFromSession(session.id, selected.tag.name)}
                        >
                          <Icon name="x" />
                        </button>
                      </div>
                    ))
                ) : (
                  <div className="tag-empty">
                    <b>{tr("ui.no_sessions_use_this_tag_yet")}</b>
                    <p>{tr("ui.open_a_session_and_add_it_from_the_tags_section_in_the_details_panel")}</p>
                  </div>
                )}
              </div>
              <p className="tag-detail-note">{tr("ui.tags_only_affect_the_local_index_and_are_never_written_to_session_jsonl")}</p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
