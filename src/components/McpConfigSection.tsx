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

import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  McpConfigDeleteResult,
  McpConfigEntry,
  McpConfigSaveResult,
  McpScope,
  McpServerConfigDto,
} from "../types";
import { tr } from "../i18n";
import { Icon } from "./Icon";
import { Modal } from "./Modal";

type LiveMcpServer = {
  name: string;
  status: string;
  scope?: string;
  source?: string;
  error?: string;
};

type EditorState = {
  mode: "add" | "edit";
  scope: McpScope;
  name: string;
  transport: "stdio" | "http" | "sse";
  command: string;
  args: string;
  env: string;
  url: string;
  headers: string;
  timeout: string;
  alwaysLoad: boolean;
  previous?: McpConfigEntry;
};

function scopeLabel(scope: McpScope) {
  const labels: Record<McpScope, string> = {
    user: tr("ui.mcp_scope_user"),
    project: tr("ui.mcp_scope_project"),
    local: tr("ui.mcp_scope_local"),
  };
  return labels[scope];
}

function argsText(config: McpServerConfigDto) {
  return Array.isArray(config.args) ? config.args.join("\n") : "";
}

function pairsText(value: Record<string, string> | undefined, separator: string) {
  if (!value) return "";
  return Object.entries(value)
    .map(([key, item]) => `${key}${separator}${item}`)
    .join("\n");
}

function editorFor(
  entry: McpConfigEntry | null,
  projectCwd: string | null,
): EditorState {
  const config = entry?.config ?? {};
  const transport: EditorState["transport"] =
    config.type === "http" || config.type === "sse" ? config.type : "stdio";
  return {
    mode: entry ? "edit" : "add",
    scope: entry?.scope ?? (projectCwd ? "local" : "user"),
    name: entry?.name ?? "",
    transport,
    command: typeof config.command === "string" ? config.command : "",
    args: argsText(config),
    env: pairsText(config.env, "="),
    url: typeof config.url === "string" ? config.url : "",
    headers: pairsText(config.headers, ": "),
    timeout:
      typeof config.timeout === "number" && Number.isFinite(config.timeout)
        ? String(config.timeout)
        : "",
    alwaysLoad: config.alwaysLoad === true,
    previous: entry ?? undefined,
  };
}

function parsePairs(
  text: string,
  separator: "=" | ":",
  label: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    const at = line.indexOf(separator);
    if (at <= 0) {
      throw new Error(
        tr("ui.mcp_invalid_pair", {
          field: label,
          line: index + 1,
          separator,
        }),
      );
    }
    const key = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (!key) {
      throw new Error(
        tr("ui.mcp_invalid_pair", {
          field: label,
          line: index + 1,
          separator,
        }),
      );
    }
    result[key] = value;
  }
  return result;
}

function configFromEditor(
  editor: EditorState,
  projectCwd: string | null,
): McpServerConfigDto {
  if (!editor.name.trim()) throw new Error(tr("ui.mcp_name_required"));
  if ((editor.scope === "project" || editor.scope === "local") && !projectCwd) {
    throw new Error(tr("ui.mcp_no_project"));
  }
  const config: McpServerConfigDto = { ...(editor.previous?.config ?? {}) };
  if (editor.transport === "stdio") {
    const command = editor.command.trim();
    if (!command) throw new Error(tr("ui.mcp_command_required"));
    const args = editor.args
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const env = parsePairs(editor.env, "=", tr("ui.mcp_env"));
    delete config.url;
    delete config.headers;
    config.type = "stdio";
    config.command = command;
    if (args.length) config.args = args;
    else delete config.args;
    if (Object.keys(env).length) config.env = env;
    else delete config.env;
  } else {
    const url = editor.url.trim();
    if (!url) throw new Error(tr("ui.mcp_url_required"));
    if (!/^https?:\/\//i.test(url)) throw new Error(tr("ui.mcp_url_invalid"));
    const headers = parsePairs(editor.headers, ":", tr("ui.mcp_headers"));
    delete config.command;
    delete config.args;
    delete config.env;
    config.type = editor.transport;
    config.url = url;
    if (Object.keys(headers).length) config.headers = headers;
    else delete config.headers;
  }
  const timeout = editor.timeout.trim();
  if (timeout) {
    const parsed = Number(timeout);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(tr("ui.mcp_timeout_invalid"));
    }
    config.timeout = Math.floor(parsed);
  } else {
    delete config.timeout;
  }
  if (editor.alwaysLoad) config.alwaysLoad = true;
  else delete config.alwaysLoad;
  return config;
}

function summaryFor(config: McpServerConfigDto) {
  if (typeof config.command === "string" && config.command.trim()) {
    const args = Array.isArray(config.args) ? config.args : [];
    return [config.command, ...args].join(" ");
  }
  return typeof config.url === "string" ? config.url : "";
}

export function McpConfigSection({
  projectCwd,
  runtimeSessionId,
  runtimeBusy,
  liveServers,
  onToast,
  onReloadLive,
}: {
  projectCwd: string | null;
  runtimeSessionId: string | null;
  runtimeBusy: boolean;
  liveServers: LiveMcpServer[];
  onToast: (message: string, type?: "ok" | "warn") => void;
  onReloadLive: () => void;
}) {
  const [servers, setServers] = useState<McpConfigEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [saveBusy, setSaveBusy] = useState(false);
  const [deleting, setDeleting] = useState<McpConfigEntry | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await invoke<McpConfigEntry[]>("mcp_config_list", {
        cwd: projectCwd,
      });
      setServers(Array.isArray(list) ? list : []);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // Reload when the active project changes; the file scopes depend on it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectCwd]);

  const liveByName = useMemo(() => {
    const map = new Map<string, LiveMcpServer>();
    for (const server of liveServers) map.set(server.name, server);
    return map;
  }, [liveServers]);

  const duplicates = useMemo(() => {
    const counts = new Map<string, number>();
    for (const server of servers) {
      counts.set(server.name, (counts.get(server.name) ?? 0) + 1);
    }
    return counts;
  }, [servers]);

  const applyToHost = async () => {
    if (!runtimeSessionId || runtimeBusy) return;
    try {
      await invoke("sdk_close_session", { sessionId: runtimeSessionId });
    } catch {
      // A running session cannot be closed; the next cold host picks it up.
    }
    onReloadLive();
  };

  const save = async () => {
    if (!editor || saveBusy) return;
    setEditorError(null);
    let config: McpServerConfigDto;
    try {
      config = configFromEditor(editor, projectCwd);
    } catch (cause) {
      setEditorError(String(cause));
      return;
    }
    setSaveBusy(true);
    try {
      const result = await invoke<McpConfigSaveResult>("mcp_config_save", {
        cwd: projectCwd,
        scope: editor.scope,
        name: editor.name.trim(),
        config,
        previousName: editor.previous?.name ?? null,
        previousScope: editor.previous?.scope ?? null,
      });
      setEditor(null);
      await load();
      onToast(
        result?.warning
          ? tr("ui.mcp_saved_with_warning", { warning: result.warning })
          : tr("ui.mcp_saved"),
        result?.warning ? "warn" : "ok",
      );
      await applyToHost();
    } catch (cause) {
      setEditorError(String(cause));
    } finally {
      setSaveBusy(false);
    }
  };

  const remove = async () => {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    try {
      const result = await invoke<McpConfigDeleteResult>("mcp_config_delete", {
        cwd: projectCwd,
        scope: deleting.scope,
        name: deleting.name,
      });
      setDeleting(null);
      await load();
      onToast(
        result?.warning
          ? tr("ui.mcp_deleted_with_warning", { warning: result.warning })
          : tr("ui.mcp_deleted"),
        result?.warning ? "warn" : "ok",
      );
      await applyToHost();
    } catch (cause) {
      onToast(String(cause), "warn");
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="mcp-config-section">
      <div className="mcp-config-head">
        <div className="set-copy">
          <b>{tr("ui.mcp_config")}</b>
          <span>{tr("ui.mcp_config_desc")}</span>
        </div>
        <span className="grow" />
        <button className="btn ghost small" onClick={() => void load()} disabled={loading}>
          <Icon name="restore" />
          {tr("ui.mcp_reload_config")}
        </button>
        <button
          className="btn primary small"
          onClick={() => {
            setEditorError(null);
            setEditor(editorFor(null, projectCwd));
          }}
        >
          <Icon name="plus" />
          {tr("ui.mcp_add")}
        </button>
      </div>
      {error ? <p className="diag-error">{error}</p> : null}
      {loading && !servers.length ? (
        <p className="extension-empty">{tr("ui.mcp_loading")}</p>
      ) : null}
      {!loading && !error && !servers.length ? (
        <p className="extension-empty">{tr("ui.mcp_config_empty")}</p>
      ) : null}
      <div className="extension-list mcp-config-list">
        {servers.map((server) => {
          const live = liveByName.get(server.name);
          const summary = summaryFor(server.config);
          const envKeys = server.config.env ? Object.keys(server.config.env) : [];
          const headerKeys = server.config.headers
            ? Object.keys(server.config.headers)
            : [];
          return (
            <div
              className="extension-card mcp-config-card"
              key={`${server.scope}:${server.name}`}
              data-mcp-name={server.name}
              data-mcp-scope={server.scope}
            >
              <div className="extension-head mcp-config-row">
                <span
                  className={`mcp-dot${live ? ` ${live.status}` : ""}`}
                  title={nonLiveTitle(live)}
                />
                <span className="extension-name mono">{server.name}</span>
                <span className="extension-meta">{scopeLabel(server.scope)}</span>
                {server.scope === "project" ? (
                  <span
                    className={`extension-badge${server.approved ? "" : " warn"}`}
                  >
                    {server.approved
                      ? tr("ui.mcp_approved")
                      : tr("ui.mcp_pending_approval")}
                  </span>
                ) : null}
                {duplicates.get(server.name)! > 1 ? (
                  <span className="extension-badge">
                    {tr("ui.mcp_duplicate")}
                  </span>
                ) : null}
                {live ? (
                  <span className={`mcp-status ${live.status}`}>
                    {tr(`ui.mcp_status.${live.status}`)}
                  </span>
                ) : (
                  <span className="extension-badge">
                    {tr("ui.mcp_configured")}
                  </span>
                )}
                <span className="grow" />
                <span className="extension-actions">
                  <button
                    className="icon-btn"
                    aria-label={tr("ui.mcp_edit")}
                    title={tr("ui.mcp_edit")}
                    onClick={() => {
                      setEditorError(null);
                      setEditor(editorFor(server, projectCwd));
                    }}
                  >
                    <Icon name="edit" />
                  </button>
                  <button
                    className="icon-btn"
                    aria-label={tr("ui.mcp_delete")}
                    title={tr("ui.mcp_delete")}
                    onClick={() => setDeleting(server)}
                  >
                    <Icon name="trash" />
                  </button>
                </span>
              </div>
              <p className="mcp-config-summary" title={summary}>
                <code>{summary || tr("ui.mcp_no_endpoint")}</code>
                {envKeys.length ? (
                  <span>{tr("ui.mcp_env_keys", { count: envKeys.length })}</span>
                ) : null}
                {headerKeys.length ? (
                  <span>{tr("ui.mcp_header_keys", { count: headerKeys.length })}</span>
                ) : null}
                {server.config.alwaysLoad ? (
                  <span>{tr("ui.mcp_always_load")}</span>
                ) : null}
              </p>
              {live?.error ? <p className="extension-error">{live.error}</p> : null}
            </div>
          );
        })}
      </div>
      <p className="mcp-config-note">{tr("ui.mcp_apply_next_run")}</p>

      {editor ? (
        <Modal
          title={
            editor.mode === "edit" ? tr("ui.mcp_edit_title") : tr("ui.mcp_add_title")
          }
          subtitle={tr("ui.mcp_editor_desc")}
          confirmLabel={tr("ui.save")}
          confirmDisabled={saveBusy}
          onConfirm={() => void save()}
          onClose={() => {
            if (!saveBusy) setEditor(null);
          }}
        >
          {editorError ? <p className="diag-error">{editorError}</p> : null}
          <div className="mcp-editor">
            <div className="field">
              <label>{tr("ui.mcp_scope")}</label>
              <select
                aria-label={tr("ui.mcp_scope")}
                value={editor.scope}
                onChange={(event) =>
                  setEditor({
                    ...editor,
                    scope: event.target.value as McpScope,
                  })
                }
              >
                <option value="user">{tr("ui.mcp_scope_user")}</option>
                <option value="local" disabled={!projectCwd}>
                  {tr("ui.mcp_scope_local")}
                </option>
                <option value="project" disabled={!projectCwd}>
                  {tr("ui.mcp_scope_project")}
                </option>
              </select>
            </div>
            <div className="field">
              <label>{tr("ui.mcp_name")}</label>
              <input
                autoFocus
                aria-label={tr("ui.mcp_name")}
                value={editor.name}
                placeholder="my-server"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setEditor({ ...editor, name: event.target.value })}
              />
            </div>
            <div className="field">
              <label>{tr("ui.mcp_transport")}</label>
              <select
                aria-label={tr("ui.mcp_transport")}
                value={editor.transport}
                onChange={(event) =>
                  setEditor({
                    ...editor,
                    transport: event.target.value as EditorState["transport"],
                  })
                }
              >
                <option value="stdio">stdio</option>
                <option value="http">http</option>
                <option value="sse">sse</option>
              </select>
            </div>
            {editor.transport === "stdio" ? (
              <>
                <div className="field">
                  <label>{tr("ui.mcp_command")}</label>
                  <input
                    aria-label={tr("ui.mcp_command")}
                    value={editor.command}
                    placeholder="npx"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) =>
                      setEditor({ ...editor, command: event.target.value })
                    }
                  />
                </div>
                <div className="field">
                  <label>{tr("ui.mcp_args")}</label>
                  <textarea
                    aria-label={tr("ui.mcp_args")}
                    className="mcp-textarea"
                    value={editor.args}
                    placeholder={"-y\nmy-mcp-server"}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) =>
                      setEditor({ ...editor, args: event.target.value })
                    }
                  />
                </div>
                <div className="field">
                  <label>{tr("ui.mcp_env")}</label>
                  <textarea
                    aria-label={tr("ui.mcp_env")}
                    className="mcp-textarea"
                    value={editor.env}
                    placeholder={"TOKEN=..."}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) =>
                      setEditor({ ...editor, env: event.target.value })
                    }
                  />
                  <p className="mcp-secret-note">{tr("ui.mcp_env_hint")}</p>
                </div>
              </>
            ) : (
              <>
                <div className="field">
                  <label>{tr("ui.mcp_url")}</label>
                  <input
                    aria-label={tr("ui.mcp_url")}
                    value={editor.url}
                    placeholder="https://example.com/mcp"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) =>
                      setEditor({ ...editor, url: event.target.value })
                    }
                  />
                </div>
                <div className="field">
                  <label>{tr("ui.mcp_headers")}</label>
                  <textarea
                    aria-label={tr("ui.mcp_headers")}
                    className="mcp-textarea"
                    value={editor.headers}
                    placeholder={"Authorization: Bearer ..."}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) =>
                      setEditor({ ...editor, headers: event.target.value })
                    }
                  />
                  <p className="mcp-secret-note">{tr("ui.mcp_env_hint")}</p>
                </div>
              </>
            )}
            <div className="field-row mcp-editor-row">
              <div className="field">
                <label>{tr("ui.mcp_timeout")}</label>
                <input
                  aria-label={tr("ui.mcp_timeout")}
                  value={editor.timeout}
                  inputMode="numeric"
                  placeholder="30000"
                  onChange={(event) =>
                    setEditor({ ...editor, timeout: event.target.value })
                  }
                />
              </div>
              <label className="mcp-check">
                <input
                  type="checkbox"
                  checked={editor.alwaysLoad}
                  onChange={(event) =>
                    setEditor({ ...editor, alwaysLoad: event.target.checked })
                  }
                />
                {tr("ui.mcp_always_load")}
              </label>
            </div>
          </div>
        </Modal>
      ) : null}

      {deleting ? (
        <Modal
          title={tr("ui.mcp_delete_title")}
          subtitle={tr("ui.mcp_delete_confirm", {
            name: deleting.name,
            scope: scopeLabel(deleting.scope),
          })}
          confirmLabel={tr("ui.delete")}
          danger
          confirmDisabled={deleteBusy}
          onConfirm={() => void remove()}
          onClose={() => {
            if (!deleteBusy) setDeleting(null);
          }}
        >
          <div className="danger-note">
            <code>{deleting.path}</code>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function nonLiveTitle(live?: LiveMcpServer) {
  if (!live) return tr("ui.mcp_not_running");
  return tr(`ui.mcp_status.${live.status}`);
}
