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

import type { InteractionMode, SessionView } from "../types";
import { tr } from "../i18n";
import { Icon } from "./Icon";

export type TerminalProcessStatus = "running" | "exited" | "error";

export function terminalProcessLabel(status?: TerminalProcessStatus | null) {
  if (status === "running") return tr("ui.native_running");
  if (status === "exited") return tr("ui.native_exited");
  if (status === "error") return tr("ui.native_error");
  return tr("ui.native_terminal_not_running");
}

/**
 * Shared session status chrome. The header is the single source of truth for
 * both modes: chat uses the SDK/live status, terminal uses the PTY status.
 */
export function SessionStatusPill({
  session,
  archived,
  mode,
  terminalStatus,
}: {
  session: SessionView;
  archived: boolean;
  mode?: InteractionMode;
  terminalStatus?: TerminalProcessStatus | null;
}) {
  if (archived) {
    return (
      <span className="status-pill archived">
        <Icon name="archive" />
        {tr("ui.archived")}
      </span>
    );
  }
  if (session.external) {
    return (
      <span className="status-pill external">
        <Icon name="terminal" />
        {tr("ui.system_terminal")}
      </span>
    );
  }
  if (mode === "native") {
    if (terminalStatus === "running") {
      return (
        <span className="status-pill terminal-running" data-terminal-status="running">
          <i className="dot terminal-running" />
          {tr("ui.native_running")}
        </span>
      );
    }
    if (terminalStatus === "exited") {
      return (
        <span className="status-pill terminal-exited" data-terminal-status="exited">
          <i className="dot terminal-exited" />
          {tr("ui.native_exited")}
        </span>
      );
    }
    if (terminalStatus === "error") {
      return (
        <span className="status-pill terminal-error" data-terminal-status="error">
          <i className="dot terminal-error" />
          {tr("ui.native_error")}
        </span>
      );
    }
    return (
      <span className="status-pill terminal-off" data-terminal-status="off">
        <Icon name="terminal" />
        {tr("ui.native_terminal_not_running")}
      </span>
    );
  }
  if (session.status === "busy") {
    return (
      <span className="status-pill busy">
        <i className="dot busy" />
        {tr("ui.running")}
      </span>
    );
  }
  if (session.status === "waiting") {
    return (
      <span className="status-pill waiting">
        <i className="dot waiting" />
        {tr("ui.waiting_for_permission")}
      </span>
    );
  }
  if (session.status === "idle") {
    return (
      <span className="status-pill idle">
        <i className="dot idle" />
        {tr("ui.idle_connected")}
      </span>
    );
  }
  return <span className="status-pill">{tr("ui.ended")}</span>;
}
