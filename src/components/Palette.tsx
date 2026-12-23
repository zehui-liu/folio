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
import type { SessionView } from "../types";
import { fmtCost } from "../lib";
import { Icon } from "./Icon";
import { tr } from "../i18n";

export type PaletteAction = {
  id: string;
  label: string;
  hint?: string;
  icon: string;
  keys?: string;
  run: () => void;
};

export function Palette({
  open,
  onClose,
  sessions,
  actions,
  onOpenSession,
}: {
  open: boolean;
  onClose: () => void;
  sessions: SessionView[];
  actions: PaletteAction[];
  onOpenSession: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  const items = useMemo(() => {
    const search = query.trim().toLowerCase();
    const sessionItems = sessions
      .filter((session) => {
        if (!search) return true;
        return `${session.title} ${session.project} ${session.firstPrompt || ""}`
          .toLowerCase()
          .includes(search);
      })
      .slice(0, 8)
      .map((session) => ({
        id: `session-${session.id}`,
        group: tr("ui.sessions"),
        icon: "sessions",
        title: session.title,
        hint: tr("msg.palette.session_hint", {
          project: session.project,
          cost: session.hasCost ? fmtCost(session.cost) : tr("ui.cost_unknown"),
          count: session.messageCount,
        }),
        key: "↵",
        run: () => onOpenSession(session.id),
      }));

    const actionItems = actions
      .filter((action) => {
        if (!search) return true;
        return `${action.label} ${action.hint || ""}`.toLowerCase().includes(search);
      })
      .map((action) => ({
        id: action.id,
        group: tr("ui.actions"),
        icon: action.icon,
        title: action.label,
        hint: action.hint || "",
        key: action.keys || "",
        run: action.run,
      }));

    return [...sessionItems, ...actionItems];
  }, [sessions, actions, query, onOpenSession]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  if (!open) return null;

  const choose = (index: number) => {
    const item = items[index];
    if (!item) return;
    item.run();
    onClose();
  };

  const grouped = items.reduce<Record<string, typeof items>>((groups, item) => {
    groups[item.group] = groups[item.group] || [];
    groups[item.group].push(item);
    return groups;
  }, {});

  return (
    <div className="overlay palette-overlay" onMouseDown={onClose}>
      <div
        className="palette"
        role="dialog"
        aria-label={tr("ui.command_palette")}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="palette-input">
          <Icon name="search" />
          <input
            ref={inputRef}
            placeholder={tr("ui.search_sessions_jumps_and_actions")}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((value) => Math.min(items.length - 1, value + 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((value) => Math.max(0, value - 1));
              } else if (event.key === "Enter") {
                event.preventDefault();
                choose(active);
              }
            }}
          />
          <kbd>esc</kbd>
        </div>
        <div className="palette-list">
          {Object.entries(grouped).map(([group, groupItems]) => (
            <div key={group}>
              <div className="palette-section">{group}</div>
              {groupItems.map((item) => {
                const index = items.indexOf(item);
                return (
                  <button
                    className={`palette-item${index === active ? " active" : ""}`}
                    key={item.id}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => choose(index)}
                  >
                    <span className="pi-icon">
                      <Icon name={item.icon} />
                    </span>
                    <span className="pi-main" style={{ textAlign: "left" }}>
                      <span className="pi-title">{item.title}</span>
                      {item.hint ? <span className="pi-hint">{item.hint}</span> : null}
                    </span>
                    {item.key ? <span className="pi-key">{item.key}</span> : null}
                  </button>
                );
              })}
            </div>
          ))}
          {!items.length ? (
            <div className="palette-empty">{tr("ui.no_matching_results")}</div>
          ) : null}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> {tr("ui.select")}
          </span>
          <span>
            <kbd>↵</kbd> {tr("ui.open")}
          </span>
          <span className="grow" />
          <span>
            {tr("ui.total")} <b>{items.length}</b> {tr("ui.items")}
          </span>
        </div>
      </div>
    </div>
  );
}
