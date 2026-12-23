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

import type { ReactNode } from "react";

/**
 * Shared vertical shell for both interaction modes.
 *
 * Tabs and the identity header live above this container; both modes then
 * share one content column and one optional bottom slot. Chat puts its
 * composer in the content column, terminal puts its status strip in the
 * footer slot.
 */
export function SessionShell({
  footer,
  children,
}: {
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="session-shell">
      <div className="session-shell-content">{children}</div>
      {footer}
    </div>
  );
}
