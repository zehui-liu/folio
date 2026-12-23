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

import { Component, type ErrorInfo, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./Icon";
import { tr } from "../i18n";

type Props = { children: ReactNode };
type State = { error: Error | null };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info);
    invoke("log_frontend_error", {
      message: error.message || String(error),
      stack: [error.stack, info.componentStack].filter(Boolean).join("\n"),
    }).catch(() => undefined);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="error-boundary">
          <div className="error-card">
            <span className="error-mark">
              <Icon name="alert" />
            </span>
            <h1>{tr("ui.something_went_wrong")}</h1>
            <p>{this.state.error.message || tr("ui.unknown_error")}</p>
            <div className="error-actions">
              <button className="btn primary" onClick={() => window.location.reload()}>
                {tr("ui.reload")}
              </button>
              <button
                className="btn"
                onClick={() => {
                  this.setState({ error: null });
                }}
              >
                {tr("ui.try_to_recover")}
              </button>
            </div>
            <small>
              {tr("ui.the_error_was_written_to_app_log_in_the_application_data_directory")}
            </small>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
