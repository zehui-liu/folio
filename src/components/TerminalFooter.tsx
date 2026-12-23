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

import { tr } from "../i18n";
import {
  terminalProcessLabel,
  type TerminalProcessStatus,
} from "./SessionStatus";

/**
 * Shared bottom rhythm for terminal sessions. It mirrors the chat
 * composer/footer without pretending to be an input surface.
 */
export function TerminalFooter({
  status,
}: {
  status?: TerminalProcessStatus | null;
}) {
  const effective = status ?? "running";
  return (
    <div className="terminal-footer" data-terminal-footer>
      <span className={`terminal-footer-status ${effective}`}>
        <i className={`dot terminal-${effective}`} />
        {terminalProcessLabel(effective)}
      </span>
      <span className="terminal-footer-sep">·</span>
      <span className="terminal-footer-hint">
        {effective === "running"
          ? tr("ui.terminal_footer_hint")
          : tr("ui.terminal_reconnect_hint")}
      </span>
    </div>
  );
}
