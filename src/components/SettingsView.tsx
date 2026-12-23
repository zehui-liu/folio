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
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type {
  DiagnosticsInfo,
  PermissionAuditEntry,
  PermissionRule,
  Preferences,
  ProjectRunConfig,
  PromptTemplate,
  SessionView,
} from "../types";
import {
  THEMES,
  DEFAULT_THEME,
  fmtBytes,
  fmtCost,
  fmtNum,
  normalizeTheme,
} from "../lib";
import { tr } from "../i18n";
import { locales } from "../locales";
import { readSdkCache, updateSdkCache } from "../sdkCache";
import { Icon } from "./Icon";
import { McpConfigSection } from "./McpConfigSection";

const SECTIONS = [
  { id: "general", labelKey: "settings.nav.general", descKey: "settings.nav.general_desc", icon: "sliders" },
  { id: "appearance", labelKey: "settings.nav.appearance", descKey: "settings.nav.appearance_desc", icon: "sun" },
  { id: "permissions", labelKey: "settings.nav.permissions", descKey: "settings.nav.permissions_desc", icon: "lock" },
  { id: "terminal", labelKey: "settings.nav.terminal", descKey: "settings.nav.terminal_desc", icon: "terminal" },
  { id: "index", labelKey: "settings.nav.index", descKey: "settings.nav.index_desc", icon: "folder" },
  { id: "models", labelKey: "settings.nav.models", descKey: "settings.nav.models_desc", icon: "model" },
  { id: "projects", labelKey: "settings.nav.projects", descKey: "settings.nav.projects_desc", icon: "folder" },
  { id: "prompts", labelKey: "settings.nav.prompts", descKey: "settings.nav.prompts_desc", icon: "note" },
  { id: "keys", labelKey: "settings.nav.keys", descKey: "settings.nav.keys_desc", icon: "command" },
  { id: "extensions", labelKey: "settings.nav.extensions", descKey: "settings.nav.extensions_desc", icon: "globe" },
  { id: "diagnostics", labelKey: "settings.nav.diagnostics", descKey: "settings.nav.diagnostics_desc", icon: "alert" },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];



function mcpScopeLabel(value?: string) {
  if (!value) return "";
  const labels: Record<string, string> = {
    project: tr("ui.mcp_scope_project"),
    user: tr("ui.mcp_scope_user"),
    local: tr("ui.mcp_scope_local"),
    global: tr("ui.mcp_scope_global"),
  };
  return labels[value] || value;
}

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <button
      className="switch"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
    />
  );
}

function Select({
  value,
  options,
  onChange,
  label,
}: {
  value: string;
  options: [string, string][];
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <span className="set-select-wrap">
      <select
        className="set-select"
        value={value}
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map(([optionValue, optionLabel]) => (
          <option value={optionValue} key={optionValue}>
            {optionLabel}
          </option>
        ))}
      </select>
      <Icon name="down" />
    </span>
  );
}

function Seg({
  value,
  options,
  onChange,
  label,
}: {
  value: string;
  options: [string, string][];
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([optionValue, optionLabel]) => (
        <button
          key={optionValue}
          className={String(value) === optionValue ? "active" : ""}
          onClick={() => onChange(optionValue)}
        >
          {optionLabel}
        </button>
      ))}
    </div>
  );
}

function Row({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="set-row">
      <div className="set-copy">
        <b>{title}</b>
        {description ? <span>{description}</span> : null}
      </div>
      {children}
    </div>
  );
}

export function SettingsView({
  preferences,
  setPref,
  section,
  onSection,
  sessions,
  onReindex,
  onClearMessageIndex,
  onExport,
  onCopy,
  onBackup,
  onOpenLog,
  onOpenDataDir,
  onRescanProject,
  onRevealPath,
  ignoredProjects,
  onToggleIgnoredProject,
  permissionRules,
  permissionAudit,
  onDeletePermissionRule,
  onClearPermissionRules,
  onClearPermissionAudit,
  onRuntimeRestarted,
  runtimeBusy,
  runtimeSessionId,
  projectCwd,
  onToast,
  projectConfigs,
  onUpdateProjectConfig,
  promptTemplates,
  onSavePromptTemplate,
  onDeletePromptTemplate,
  onReplayOnboarding,
  onOpenHelp,
  onResetChecklist,
}: {
  preferences: Preferences;
  setPref: (key: keyof Preferences, value: string | boolean | number) => void;
  section: SectionId;
  onSection: (section: SectionId) => void;
  sessions: SessionView[];
  onReindex: () => void;
  onClearMessageIndex: () => void;
  onExport: () => void;
  onCopy: (value: string) => void;
  onBackup: () => void;
  onOpenLog: () => void;
  onOpenDataDir: () => void;
  onRescanProject: (project: string) => void;
  onRevealPath: (path: string) => void;
  ignoredProjects: Set<string>;
  onToggleIgnoredProject: (project: string) => void;
  permissionRules: PermissionRule[];
  permissionAudit: PermissionAuditEntry[];
  onDeletePermissionRule: (id: string) => void;
  onClearPermissionRules: () => void;
  onClearPermissionAudit: () => void;
  onRuntimeRestarted: () => void;
  runtimeBusy: boolean;
  runtimeSessionId: string | null;
  projectCwd: string | null;
  onToast: (message: string, type?: "ok" | "warn") => void;
  projectConfigs: Record<string, ProjectRunConfig>;
  onUpdateProjectConfig: (
    project: string,
    patch: Partial<ProjectRunConfig>,
  ) => void;
  promptTemplates: PromptTemplate[];
  onSavePromptTemplate: (draft: {
    id?: string;
    name: string;
    text: string;
  }) => void;
  onDeletePromptTemplate: (id: string) => void;
  onReplayOnboarding: () => void;
  onOpenHelp: () => void;
  onResetChecklist: () => void;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsInfo | null>(null);
  const [logTail, setLogTail] = useState("");
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [claudePathInput, setClaudePathInput] = useState("");
  const [nodePathInput, setNodePathInput] = useState("");
  const [pathBusy, setPathBusy] = useState(false);
  const [pathNotice, setPathNotice] = useState<string | null>(null);
  const [clearIndexArmed, setClearIndexArmed] = useState(false);
  const [mcpServers, setMcpServers] = useState<
    Array<{
      name: string;
      status: string;
      serverInfo?: { name?: string; version?: string };
      error?: string;
      tools?: Array<{ name: string; description?: string }>;
      scope?: string;
      source?: string;
    }>
  >([]);
  const [agents, setAgents] = useState<
    Array<{ name: string; description: string; model?: string }>
  >([]);
  const [skills, setSkills] = useState<
    Array<{
      name: string;
      description: string;
      argumentHint?: string;
      builtin?: boolean;
    }>
  >([]);
  const [extensionsAvailable, setExtensionsAvailable] = useState(false);
  const [extensionsStale, setExtensionsStale] = useState(false);
  const [extensionsBusy, setExtensionsBusy] = useState(false);
  const [extensionsError, setExtensionsError] = useState<string | null>(null);
  const [expandedMcp, setExpandedMcp] = useState<string | null>(null);
  const [templateDraft, setTemplateDraft] = useState<{
    id?: string;
    name: string;
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!clearIndexArmed) return;
    const timer = window.setTimeout(() => setClearIndexArmed(false), 4000);
    return () => window.clearTimeout(timer);
  }, [clearIndexArmed]);

  const loadDiagnostics = async () => {
    try {
      const [info, log] = await Promise.all([
        invoke<DiagnosticsInfo>("diagnostics_info"),
        invoke<string>("read_app_log", { maxBytes: 16_000 }),
      ]);
      setDiagnostics(info);
      setClaudePathInput(info.claudePath || "");
      setNodePathInput(info.nodePath || "");
      setLogTail(log || tr("ui.no_diagnostics_log"));
      setDiagnosticsError(null);
    } catch (cause) {
      setDiagnosticsError(String(cause));
    }
  };

  useEffect(() => {
    if (section !== "diagnostics") return;
    void loadDiagnostics();
  }, [section]);

  const loadExtensions = async () => {
    if (!runtimeSessionId) {
      setMcpServers([]);
      setAgents([]);
      setSkills([]);
      setExtensionsAvailable(false);
      setExtensionsStale(false);
      setExtensionsError(null);
      return;
    }
    const cached = readSdkCache(runtimeSessionId);
    setExtensionsBusy(true);
    try {
      const [mcp, agentResult, skillResult] = await Promise.all([
        invoke<{
          available?: boolean;
          servers?: typeof mcpServers;
        }>("sdk_mcp_status", { sessionId: runtimeSessionId }),
        invoke<{
          available?: boolean;
          agents?: typeof agents;
        }>("sdk_agents", { sessionId: runtimeSessionId }),
        invoke<{
          available?: boolean;
          skills?: typeof skills;
        }>("sdk_skills", { sessionId: runtimeSessionId }),
      ]);
      let stale = false;
      const liveServers = Array.isArray(mcp?.servers) ? mcp.servers : [];
      if (mcp?.available) {
        setMcpServers(liveServers);
        updateSdkCache(runtimeSessionId, {
          mcp: { available: true, servers: liveServers },
        });
      } else if (cached?.mcp?.servers?.length) {
        setMcpServers(cached.mcp.servers);
        stale = true;
      } else {
        setMcpServers([]);
      }
      const liveAgents = Array.isArray(agentResult?.agents)
        ? agentResult.agents
        : [];
      if (agentResult?.available) {
        setAgents(liveAgents);
        updateSdkCache(runtimeSessionId, { agents: liveAgents });
      } else if (cached?.agents?.length) {
        setAgents(cached.agents);
        stale = true;
      } else {
        setAgents([]);
      }
      const liveSkills = Array.isArray(skillResult?.skills)
        ? skillResult.skills
        : [];
      if (skillResult?.available) {
        setSkills(liveSkills);
        updateSdkCache(runtimeSessionId, { skills: liveSkills });
      } else if (cached?.skills?.length) {
        setSkills(cached.skills);
        stale = true;
      } else {
        setSkills([]);
      }
      setExtensionsAvailable(
        Boolean(
          mcp?.available ||
            agentResult?.available ||
            skillResult?.available ||
            cached,
        ),
      );
      setExtensionsStale(stale);
      setExtensionsError(null);
    } catch (cause) {
      setExtensionsError(String(cause));
      if (cached) {
        if (cached.mcp?.servers?.length) setMcpServers(cached.mcp.servers);
        if (cached.agents?.length) setAgents(cached.agents);
        if (cached.skills?.length) setSkills(cached.skills);
        setExtensionsAvailable(true);
        setExtensionsStale(true);
      }
    } finally {
      setExtensionsBusy(false);
    }
  };

  useEffect(() => {
    if (section !== "extensions") return;
    void loadExtensions();
  }, [runtimeSessionId, section]);

  const mcpAction = async (serverName: string, enabled?: boolean) => {
    if (!runtimeSessionId) return;
    setExtensionsBusy(true);
    try {
      if (enabled === undefined) {
        await invoke("sdk_mcp_reconnect", {
          sessionId: runtimeSessionId,
          serverName,
        });
      } else {
        await invoke("sdk_mcp_toggle", {
          sessionId: runtimeSessionId,
          serverName,
          enabled,
        });
      }
      await loadExtensions();
    } catch (cause) {
      setExtensionsError(String(cause));
    } finally {
      setExtensionsBusy(false);
    }
  };

  const pathRowsBusy = pathBusy || runtimeBusy;

  const pickRuntimePath = async (setter: (value: string) => void) => {
    try {
      const picked = await openDialog({
        directory: false,
        multiple: false,
        title: tr("ui.select_executable"),
      });
      if (typeof picked === "string") setter(picked);
    } catch (cause) {
      setDiagnosticsError(String(cause));
    }
  };

  const saveRuntimePaths = async (autoDetect = false) => {
    setPathBusy(true);
    setPathNotice(null);
    setDiagnosticsError(null);
    try {
      const resolve = async (value: string) => {
        const trimmed = value.trim();
        if (!trimmed) return null;
        const result = await invoke<{ path: string; version: string }>(
          "validate_tool_path",
          { path: trimmed },
        );
        return result.path;
      };
      let claudePath: string | null = null;
      let nodePath: string | null = null;
      if (!autoDetect) {
        claudePath = await resolve(claudePathInput);
        nodePath = await resolve(nodePathInput);
      }
      await invoke("set_runtime_paths", { claudePath, nodePath });
      // Suppress the intentional sidecar-exit recovery path before shutdown.
      onRuntimeRestarted();
      await invoke("restart_runtimes");
      onRuntimeRestarted();
      await loadDiagnostics();
      setPathNotice(
        autoDetect
          ? tr("msg.runtime_paths_auto")
          : tr("msg.runtime_paths_saved"),
      );
    } catch (cause) {
      setDiagnosticsError(String(cause));
    } finally {
      setPathBusy(false);
    }
  };

  const activeMeta = SECTIONS.find((item) => item.id === section) || SECTIONS[0];
  const active = {
    ...activeMeta,
    label: tr(activeMeta.labelKey),
    desc: tr(activeMeta.descKey),
  };
  const sections = SECTIONS.map((item) => ({
    ...item,
    label: tr(item.labelKey),
    desc: tr(item.descKey),
  }));
  const indexBytes = useMemo(
    () => sessions.reduce((total, session) => total + (session.fileSize || 0), 0),
    [sessions],
  );
  const models = useMemo(() => {
    const result = new Map<
      string,
      { sessions: number; tokens: number; cost: number }
    >();
    for (const session of sessions) {
      const name = session.model || "unknown";
      const entry = result.get(name) || { sessions: 0, tokens: 0, cost: 0 };
      entry.sessions += 1;
      entry.tokens +=
        session.inputTokens +
        session.outputTokens +
        session.cacheReadTokens +
        session.cacheCreationTokens;
      entry.cost += session.cost || 0;
      result.set(name, entry);
    }
    return result;
  }, [sessions]);

  let body: ReactNode = null;

  if (active.id === "general") {
    body = (
      <>
      <div className="set-group">
        <Row
          title={tr("ui.interface_language")}
          description={tr("ui.changes_apply_immediately")}
        >
          <Seg
            value={String(preferences.language)}
            options={Object.entries(locales).map(
              ([id, locale]) => [id, locale.label] as [string, string],
            )}
            onChange={(value) => setPref("language", value)}
            label={tr("ui.interface_language")}
          />
        </Row>
        <Row
          title={tr("ui.restore_last_session_on_launch")}
          description={tr("ui.return_to_the_previous_session_and_tabs_when_the_app_opens")}
        >
          <Switch
            checked={Boolean(preferences.restoreLast)}
            onChange={(value) => setPref("restoreLast", value)}
            label={tr("ui.restore_last_session_on_launch")}
          />
        </Row>
        <Row
          title={tr("ui.when_closing_the_window")}
          description={tr("ui.close_window_behavior_description")}
        >
          <Select
            value={String(preferences.closeBehavior)}
            options={[
              ["tray", tr("ui.hide_window")],
              ["quit", tr("ui.quit_app")],
            ]}
            onChange={(value) => setPref("closeBehavior", value)}
            label={tr("ui.when_closing_the_window")}
          />
        </Row>
        <Row
          title={tr("ui.notify_when_a_session_completes")}
          description={tr("ui.completion_notification_description")}
        >
          <Switch
            checked={Boolean(preferences.notifyDone)}
            onChange={(value) => setPref("notifyDone", value)}
            label={tr("ui.notify_when_a_session_completes")}
          />
        </Row>
        <Row
          title={tr("ui.notify_when_permission_is_needed")}
          description={tr("ui.permission_notification_description")}
        >
          <Switch
            checked={Boolean(preferences.notifyPermission)}
            onChange={(value) => setPref("notifyPermission", value)}
            label={tr("ui.notify_when_permission_is_needed")}
          />
        </Row>
        <Row
          title={tr("ui.notify_on_error")}
          description={tr("ui.notify_on_error_desc")}
        >
          <Switch
            checked={Boolean(preferences.notifyError)}
            onChange={(value) => setPref("notifyError", value)}
            label={tr("ui.notify_on_error")}
          />
        </Row>
        <Row
          title={tr("ui.notify_on_timeout")}
          description={tr("ui.notify_on_timeout_desc")}
        >
          <Switch
            checked={Boolean(preferences.notifyTimeout)}
            onChange={(value) => setPref("notifyTimeout", value)}
            label={tr("ui.notify_on_timeout")}
          />
        </Row>
        <Row
          title={tr("ui.notify_when_queue_finishes")}
          description={tr("ui.notify_when_queue_finishes_desc")}
        >
          <Switch
            checked={Boolean(preferences.notifyQueue)}
            onChange={(value) => setPref("notifyQueue", value)}
            label={tr("ui.notify_when_queue_finishes")}
          />
        </Row>
        <Row
          title={tr("ui.notify_when_waiting")}
          description={tr("ui.notify_when_waiting_desc")}
        >
          <Switch
            checked={Boolean(preferences.notifyWaiting)}
            onChange={(value) => setPref("notifyWaiting", value)}
            label={tr("ui.notify_when_waiting")}
          />
        </Row>
        <Row
          title={tr("ui.auto_recover_runs")}
          description={tr("ui.auto_recover_runs_desc")}
        >
          <Switch
            checked={Boolean(preferences.autoRecoverRuns)}
            onChange={(value) => setPref("autoRecoverRuns", value)}
            label={tr("ui.auto_recover_runs")}
          />
        </Row>
        <Row
          title={tr("ui.start_view")}
          description={tr("ui.the_first_screen_shown_when_the_app_opens")}
        >
          <Seg
            value={String(preferences.startView)}
            options={[
              ["sessions", tr("ui.sessions")],
              ["insights", tr("ui.insights")],
            ]}
            onChange={(value) => setPref("startView", value)}
            label={tr("ui.start_view")}
          />
        </Row>
      </div>
      <div className="set-group" style={{ marginTop: 16 }}>
        <div className="set-group-head">
          <b>{tr("ui.help_and_onboarding")}</b>
        </div>
        <Row
          title={tr("ui.replay_onboarding")}
          description={tr("ui.replay_onboarding_desc")}
        >
          <button className="btn ghost small" onClick={onReplayOnboarding}>
            {tr("ui.replay")}
          </button>
        </Row>
        <Row
          title={tr("ui.open_help_center")}
          description={tr("ui.open_help_center_desc")}
        >
          <button className="btn ghost small" onClick={onOpenHelp}>
            {tr("ui.open")}
          </button>
        </Row>
        <Row
          title={tr("ui.reset_checklist")}
          description={tr("ui.reset_checklist_desc")}
        >
          <button className="btn ghost small" onClick={onResetChecklist}>
            {tr("ui.reset")}
          </button>
        </Row>
      </div>
      </>
    );
  }

  if (active.id === "appearance") {
    const mode = normalizeTheme(String(preferences.themeMode));
    body = (
      <div className="set-group">
        <div className="set-row theme-row">
          <div className="set-copy">
            <b>{tr("ui.theme")}</b>
            <span>
              {tr("ui.system_mode_follows_the_macos_light_or_dark_appearance")}
            </span>
          </div>
          <div className="theme-picker">
            {Object.entries(THEMES).map(([id, theme]) => (
              <button
                className={`theme-card${mode === id ? " active" : ""}`}
                key={id}
                title={`${tr(`theme.${id}`)} · ${tr(`theme.tone.${theme.kind}`)}`}
                aria-pressed={mode === id}
                onClick={() => setPref("themeMode", id)}
              >
                <span
                  className="theme-swatch"
                  style={
                    {
                      "--sw-bg": theme.sw[0],
                      "--sw-panel": theme.sw[1],
                      "--sw-surface": theme.sw[2],
                      "--sw-accent": theme.sw[3],
                    } as CSSProperties
                  }
                >
                  <i />
                  <i />
                  <i />
                </span>
                <span className="theme-meta">
                  <b>{tr(`theme.${id}`)}</b>
                  <em>
                    {tr(`theme.tone.${theme.kind}`)}
                    {id === DEFAULT_THEME ? ` · ${tr("ui.default")}` : ""}
                  </em>
                </span>
              </button>
            ))}
            <button
              className={`theme-card${mode === "system" ? " active" : ""}`}
              title={tr("ui.follow_system")}
              aria-pressed={mode === "system"}
              onClick={() => setPref("themeMode", "system")}
            >
              <span className="theme-swatch theme-swatch-system">
                <i />
                <i />
                <i />
              </span>
              <span className="theme-meta">
                <b>{tr("ui.system")}</b>
                <em>{tr("ui.auto")}</em>
              </span>
            </button>
          </div>
        </div>
        <Row
          title={tr("ui.session_list_density")}
          description={tr("ui.compact_mode_reduces_row_height_in_the_session_list")}
        >
          <Seg
            value={String(preferences.density)}
            options={[
              ["standard", tr("ui.standard")],
              ["compact", tr("ui.compact")],
            ]}
            onChange={(value) => setPref("density", value)}
            label={tr("ui.session_list_density")}
          />
        </Row>
        <Row
          title={tr("ui.multi_row_tabs")}
          description={tr("ui.multi_row_tabs_desc")}
        >
          <Switch
            checked={Boolean(preferences.multiRowTabs)}
            onChange={(value) => setPref("multiRowTabs", value)}
            label={tr("ui.multi_row_tabs")}
          />
        </Row>
        <Row
          title={tr("ui.show_project_badges")}
          description={tr("ui.show_the_project_initial_before_each_session_title")}
        >
          <Switch
            checked={Boolean(preferences.showBadges)}
            onChange={(value) => setPref("showBadges", value)}
            label={tr("ui.show_project_badges")}
          />
        </Row>
        <Row
          title={tr("ui.show_tool_calls")}
          description={tr("ui.show_tool_call_summaries_in_the_transcript")}
        >
          <Switch
            checked={Boolean(preferences.showTools)}
            onChange={(value) => setPref("showTools", value)}
            label={tr("ui.show_tool_calls")}
          />
        </Row>
        <Row
          title={tr("ui.expand_thinking_by_default")}
          description={tr("ui.expand_thinking_description")}
        >
          <Switch
            checked={Boolean(preferences.expandThinking)}
            onChange={(value) => setPref("expandThinking", value)}
            label={tr("ui.expand_thinking_by_default")}
          />
        </Row>
        <Row
          title={tr("ui.expand_tool_details_by_default")}
          description={tr("ui.expand_tool_details_description")}
        >
          <Switch
            checked={Boolean(preferences.expandClaude)}
            onChange={(value) => setPref("expandClaude", value)}
            label={tr("ui.expand_tool_details_by_default")}
          />
        </Row>
        <Row
          title={tr("ui.show_cost_in_session_list")}
          description={tr("ui.you_can_still_see_total_cost_on_the_insights_page_when_disabled")}
        >
          <Switch
            checked={!preferences.hideCost}
            onChange={(value) => setPref("hideCost", !value)}
            label={tr("ui.show_cost_in_session_list")}
          />
        </Row>
        <Row
          title={tr("ui.reduce_motion")}
          description={tr("ui.disable_interface_transitions_and_loading_animations")}
        >
          <Switch
            checked={Boolean(preferences.reduceMotion)}
            onChange={(value) => setPref("reduceMotion", value)}
            label={tr("ui.reduce_motion")}
          />
        </Row>
      </div>
    );
  }

  if (active.id === "permissions") {
    const formatTime = (value: number) =>
      new Date(value).toLocaleString(undefined, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    body = (
      <>
        <div className="set-group">
          <Row
            title={tr("ui.permission_allow_rules")}
            description={tr("ui.permission_allow_rules_description")}
          >
            <div className="permission-rule-list">
              {permissionRules.length ? (
                <>
                  <button className="chip" onClick={onClearPermissionRules}>
                    {tr("ui.clear_permission_rules")}
                  </button>
                  {permissionRules.map((rule) => (
                    <div className="permission-rule-row" key={rule.id}>
                      <span>
                        <b>{rule.tool}</b>
                        {rule.value || rule.pattern ? (
                          <em>{rule.value || rule.pattern}</em>
                        ) : null}
                      </span>
                      <span className="permission-rule-scope">
                        {rule.scope === "project"
                          ? tr("ui.permission_scope_project_value", {
                              project: rule.project || "?",
                            })
                          : tr("ui.permission_scope_global")}
                      </span>
                      <button
                        className="icon-btn"
                        title={tr("ui.remove")}
                        onClick={() => onDeletePermissionRule(rule.id)}
                      >
                        <Icon name="x" />
                      </button>
                    </div>
                  ))}
                </>
              ) : (
                <span className="muted">{tr("ui.no_permission_rules")}</span>
              )}
            </div>
          </Row>
        </div>
        <div className="set-group">
          <Row
            title={tr("ui.permission_audit")}
            description={tr("ui.permission_audit_description")}
          >
            <div className="permission-audit-list">
              <button className="chip" onClick={onClearPermissionAudit}>
                {tr("ui.clear_audit_log")}
              </button>
              {permissionAudit.slice(0, 50).map((entry) => (
                <div className="permission-audit-row" key={entry.id}>
                  <span className={`audit-dot ${entry.decision}`} />
                  <div>
                    <b>{entry.tool}</b>
                    {entry.summary ? <span>{entry.summary}</span> : null}
                  </div>
                  <em>
                    {entry.decision === "allow"
                      ? tr("ui.allow_once")
                      : entry.decision === "remember"
                        ? tr("ui.always_allow")
                        : tr("ui.deny")}
                    {" · "}
                    {formatTime(entry.createdAt)}
                  </em>
                </div>
              ))}
              {!permissionAudit.length ? (
                <span className="muted">{tr("ui.no_permission_audit")}</span>
              ) : null}
            </div>
          </Row>
        </div>
      </>
    );
  }

  if (active.id === "terminal") {
    body = (
      <div className="set-group">
        <Row
          title={tr("ui.terminal_font_size")}
          description={tr("ui.terminal_font_size_desc")}
        >
          <Select
            value={String(preferences.termFontSize || 12)}
            label={tr("ui.terminal_font_size")}
            options={[
              ["10", "10"],
              ["11", "11"],
              ["12", "12"],
              ["13", "13"],
              ["14", "14"],
              ["16", "16"],
              ["18", "18"],
            ]}
            onChange={(value) => setPref("termFontSize", Number(value))}
          />
        </Row>
        <Row
          title={tr("ui.terminal_scrollback")}
          description={tr("ui.terminal_scrollback_desc")}
        >
          <Select
            value={String(preferences.termScrollback || 10000)}
            label={tr("ui.terminal_scrollback")}
            options={[
              ["2000", "2,000"],
              ["5000", "5,000"],
              ["10000", "10,000"],
              ["20000", "20,000"],
              ["50000", "50,000"],
            ]}
            onChange={(value) => setPref("termScrollback", Number(value))}
          />
        </Row>
        <Row
          title={tr("ui.terminal_theme")}
          description={tr("ui.terminal_theme_desc")}
        >
          <Seg
            value={preferences.termTheme || "auto"}
            label={tr("ui.terminal_theme")}
            options={[
              ["auto", tr("ui.terminal_theme_auto")],
              ["dark", tr("ui.terminal_theme_dark")],
              ["light", tr("ui.terminal_theme_light")],
            ]}
            onChange={(value) => setPref("termTheme", value)}
          />
        </Row>
        <Row
          title={tr("ui.terminal_cursor")}
          description={tr("ui.terminal_cursor_desc")}
        >
          <Seg
            value={preferences.termCursorStyle || "bar"}
            label={tr("ui.terminal_cursor")}
            options={[
              ["bar", tr("ui.terminal_cursor_bar")],
              ["block", tr("ui.terminal_cursor_block")],
              ["underline", tr("ui.terminal_cursor_underline")],
            ]}
            onChange={(value) => setPref("termCursorStyle", value)}
          />
        </Row>
        <Row
          title={tr("ui.terminal_cursor_blink")}
          description={tr("ui.terminal_cursor_blink_desc")}
        >
          <Switch
            checked={Boolean(preferences.termCursorBlink)}
            label={tr("ui.terminal_cursor_blink")}
            onChange={(value) => setPref("termCursorBlink", value)}
          />
        </Row>
        <Row
          title={tr("ui.terminal_native_limit")}
          description={tr("ui.terminal_native_limit_desc")}
        >
          <Select
            value={String(preferences.nativeTerminalLimit || 8)}
            label={tr("ui.terminal_native_limit")}
            options={[
              ["4", "4"],
              ["6", "6"],
              ["8", "8"],
              ["12", "12"],
              ["16", "16"],
            ]}
            onChange={(value) =>
              setPref("nativeTerminalLimit", Number(value))
            }
          />
        </Row>
        <Row
          title={tr("ui.terminal_idle_close")}
          description={tr("ui.terminal_idle_close_desc")}
        >
          <Select
            value={String(preferences.termIdleMinutes || 0)}
            label={tr("ui.terminal_idle_close")}
            options={[
              ["0", tr("ui.terminal_idle_never")],
              ["15", "15 min"],
              ["30", "30 min"],
              ["60", "60 min"],
            ]}
            onChange={(value) => setPref("termIdleMinutes", Number(value))}
          />
        </Row>
        <Row
          title={tr("ui.resume_command")}
          description={tr("ui.the_embedded_terminal_uses_this_to_resume_the_current_session")}
        >
          <span className="set-inline">
            <code className="set-code">claude -r &lt;session-id&gt;</code>
            <button
              className="icon-btn"
              title={tr("ui.copy_command")}
              onClick={() => onCopy("claude -r <session-id>")}
            >
              <Icon name="copy" />
            </button>
          </span>
        </Row>
      </div>
    );
  }

  if (active.id === "extensions") {
    body = (
      <>
        <div className="set-group">
          <Row
            title={tr("ui.mcp_servers")}
            description={
              extensionsAvailable
                ? tr("ui.mcp_servers_desc")
                : tr("ui.extensions_unavailable")
            }
          >
            <button
              className="btn ghost small"
              disabled={extensionsBusy || !runtimeSessionId}
              onClick={() => void loadExtensions()}
            >
              {tr("ui.reload")}
            </button>
          </Row>
          {extensionsStale ? (
            <p className="extension-empty">{tr("ui.extensions_cached")}</p>
          ) : null}
          {extensionsError ? (
            <p className="diag-error">{extensionsError}</p>
          ) : null}
          <div className="extension-list">
            {mcpServers.map((server) => (
              <div className="extension-card" key={server.name}>
                <div
                  className="extension-head"
                  onClick={() =>
                    setExpandedMcp((current) =>
                      current === server.name ? null : server.name,
                    )
                  }
                >
                  <i className={`mcp-dot ${server.status}`} />
                  <b className="extension-name mono">{server.name}</b>
                  <span className={`mcp-status ${server.status}`}>
                    {tr(`ui.mcp_status.${server.status}`)}
                  </span>
                  {server.scope || server.source ? (
                    <span className="extension-meta">
                      {mcpScopeLabel(server.scope || server.source)}
                    </span>
                  ) : null}
                  {server.serverInfo?.version ? (
                    <span className="extension-version">
                      v{server.serverInfo.version}
                    </span>
                  ) : null}
                  <span className="grow" />
                  <span className="extension-actions">
                    <button
                      className="btn ghost small"
                      disabled={extensionsBusy}
                      onClick={(event) => {
                        event.stopPropagation();
                        void mcpAction(server.name);
                      }}
                    >
                      {tr("ui.mcp_reconnect")}
                    </button>
                    <button
                      className="btn ghost small"
                      disabled={extensionsBusy}
                      onClick={(event) => {
                        event.stopPropagation();
                        void mcpAction(
                          server.name,
                          server.status === "disabled",
                        );
                      }}
                    >
                      {server.status === "disabled"
                        ? tr("ui.mcp_enable")
                        : tr("ui.mcp_disable")}
                    </button>
                  </span>
                </div>
                {server.error ? (
                  <p className="extension-error">{server.error}</p>
                ) : null}
                {expandedMcp === server.name && server.tools?.length ? (
                  <div className="extension-tools">
                    {server.tools.map((tool) => (
                      <div key={tool.name}>
                        <code>{tool.name}</code>
                        <span>{tool.description || ""}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
            {!mcpServers.length ? (
              <p className="extension-empty">
                {extensionsAvailable
                  ? tr("ui.no_mcp_servers")
                  : tr("ui.mcp_runtime_unavailable")}
              </p>
            ) : null}
          </div>
        </div>
        <McpConfigSection
          projectCwd={projectCwd}
          runtimeSessionId={runtimeSessionId}
          runtimeBusy={runtimeBusy}
          liveServers={mcpServers}
          onToast={onToast}
          onReloadLive={() => void loadExtensions()}
        />
        <div className="set-group" style={{ marginTop: 16 }}>
          <Row title={tr("ui.agents")} description={tr("ui.agents_desc")}>
            <span className="muted">{agents.length}</span>
          </Row>
          <div className="extension-list">
            {agents.map((agent) => (
              <div className="extension-row" key={agent.name}>
                <b className="extension-name">{agent.name}</b>
                <span className="extension-desc">{agent.description}</span>
                <span className="extension-row-meta">
                  {agent.model ? <code>{agent.model}</code> : null}
                </span>
              </div>
            ))}
            {!agents.length ? (
              <p className="extension-empty">{tr("ui.no_agents")}</p>
            ) : null}
          </div>
        </div>
        <div className="set-group" style={{ marginTop: 16 }}>
          <Row title={tr("ui.skills")} description={tr("ui.skills_desc")}>
            <span className="muted">{skills.length}</span>
          </Row>
          <div className="extension-list">
            {skills.map((skill) => (
              <div className="extension-row" key={skill.name}>
                <b className="extension-name mono">/{skill.name}</b>
                <span className="extension-desc">{skill.description}</span>
                <span className="extension-row-meta">
                  {skill.argumentHint ? (
                    <code>{skill.argumentHint}</code>
                  ) : null}
                  {skill.builtin ? (
                    <span className="extension-badge">
                      {tr("ui.builtin")}
                    </span>
                  ) : null}
                </span>
              </div>
            ))}
            {!skills.length ? (
              <p className="extension-empty">{tr("ui.no_skills")}</p>
            ) : null}
          </div>
        </div>
      </>
    );
  }

  if (active.id === "diagnostics") {
    const claudeMissing =
      !diagnostics || /not found/i.test(diagnostics.claudeVersion);
    const nodeMissing = !diagnostics || /not found/i.test(diagnostics.nodeVersion);
    body = (
      <>
        <div className="set-group">
          <Row
            title={tr("ui.diagnostics_runtime")}
            description={tr("ui.diagnostics_runtime_desc")}
          >
            <span
              className={`diag-status${diagnostics?.sidecarAlive ? " ok" : ""}`}
            >
              <i />
              {diagnostics?.sidecarAlive
                ? tr("ui.diagnostics_sidecar_running")
                : tr("ui.diagnostics_sidecar_idle")}
            </span>
          </Row>
          <Row title="Claude Code" description={diagnostics?.claudeVersion || "—"}>
            <span className="set-inline runtime-path">
              <input
                className="set-input path"
                value={claudePathInput}
                placeholder={tr("ui.auto_detect")}
                spellCheck={false}
                onChange={(event) => setClaudePathInput(event.target.value)}
              />
              <button
                className="icon-btn"
                title={tr("ui.select_executable")}
                disabled={pathRowsBusy}
                onClick={() => void pickRuntimePath(setClaudePathInput)}
              >
                <Icon name="folder" />
              </button>
              <button
                className="icon-btn"
                title={tr("ui.copy_path")}
                onClick={() => onCopy(claudePathInput)}
              >
                <Icon name="copy" />
              </button>
            </span>
          </Row>
          <Row title="Node.js" description={diagnostics?.nodeVersion || "—"}>
            <span className="set-inline runtime-path">
              <input
                className="set-input path"
                value={nodePathInput}
                placeholder={tr("ui.auto_detect")}
                spellCheck={false}
                onChange={(event) => setNodePathInput(event.target.value)}
              />
              <button
                className="icon-btn"
                title={tr("ui.select_executable")}
                disabled={pathRowsBusy}
                onClick={() => void pickRuntimePath(setNodePathInput)}
              >
                <Icon name="folder" />
              </button>
              <button
                className="icon-btn"
                title={tr("ui.copy_path")}
                onClick={() => onCopy(nodePathInput)}
              >
                <Icon name="copy" />
              </button>
            </span>
          </Row>
          <Row
            title={tr("ui.runtime_paths")}
            description={
              runtimeBusy
                ? tr("ui.runtime_paths_busy")
                : tr("ui.runtime_paths_hint")
            }
          >
            <span className="set-inline">
              <button
                className="btn ghost small"
                disabled={pathRowsBusy}
                onClick={() => void saveRuntimePaths(false)}
              >
                {pathBusy ? tr("ui.saving") : tr("ui.save_and_restart")}
              </button>
              <button
                className="btn ghost small"
                disabled={pathRowsBusy}
                onClick={() => void saveRuntimePaths(true)}
              >
                {tr("ui.auto_detect")}
              </button>
            </span>
          </Row>
          {pathNotice ? <p className="diag-ok">{pathNotice}</p> : null}
          <Row title={tr("ui.app_version")}>
            <code className="set-code">{diagnostics?.appVersion || "—"}</code>
          </Row>
          <Row title={tr("ui.data_directory")}>
            <span className="set-inline">
              <code className="set-code">{diagnostics?.dataDir || "—"}</code>
              <button
                className="icon-btn"
                title={tr("ui.open_data_folder")}
                onClick={onOpenDataDir}
              >
                <Icon name="folder" />
              </button>
            </span>
          </Row>
        </div>
        {claudeMissing || nodeMissing ? (
          <div className="diag-warning">
            <Icon name="alert" />
            <div>
              <b>{tr("ui.diagnostics_dependency_missing")}</b>
              <span>
                {claudeMissing
                  ? tr("ui.diagnostics_claude_missing")
                  : tr("ui.diagnostics_node_missing")}
              </span>
            </div>
          </div>
        ) : null}
        <div className="set-group" style={{ marginTop: 16 }}>
          <Row
            title={tr("ui.diagnostics_log")}
            description={tr("ui.diagnostics_log_desc")}
          >
            <span className="set-inline">
              <button
                className="btn ghost small"
                onClick={() => void loadDiagnostics()}
              >
                {tr("ui.reload")}
              </button>
              <button className="btn ghost small" onClick={onOpenLog}>
                {tr("ui.open_log")}
              </button>
              <button
                className="btn ghost small"
                onClick={() => {
                  void invoke("clear_app_log")
                    .then(loadDiagnostics)
                    .catch(() => undefined);
                }}
              >
                {tr("ui.clear_audit_log")}
              </button>
            </span>
          </Row>
          {diagnosticsError ? (
            <p className="diag-error">{diagnosticsError}</p>
          ) : (
            <pre className="diagnostics-log">{logTail}</pre>
          )}
        </div>
      </>
    );
  }

  if (active.id === "index") {
    body = (
      <>
        <div className="set-group">
          <Row
            title={tr("ui.index_path")}
            description={tr("ui.only_session_files_under_this_directory_are_read")}
          >
            <span className="set-inline">
              <code className="set-code">~/.claude</code>
              <button
                className="icon-btn"
                title={tr("ui.copy_path")}
                onClick={() => onCopy("~/.claude")}
              >
                <Icon name="copy" />
              </button>
            </span>
          </Row>
          <Row
            title={tr("ui.automatic_indexing")}
            description={tr("ui.refresh_incrementally_when_notify_reports_jsonl_changes")}
          >
            <Switch
              checked={Boolean(preferences.autoIndex)}
              onChange={(value) => setPref("autoIndex", value)}
              label={tr("ui.automatic_indexing")}
            />
          </Row>
        </div>
        <div className="set-stats">
          <div>
            <span>{tr("ui.indexed_sessions")}</span>
            <b>{sessions.length}</b>
          </div>
          <div>
            <span>{tr("ui.jsonl_size")}</span>
            <b>{fmtBytes(indexBytes)}</b>
          </div>
          <div>
            <span>{tr("ui.index_backend")}</span>
            <b>SQLite FTS5</b>
          </div>
          <div>
            <span>{tr("ui.message_search_index")}</span>
            <b>
              {sessions.filter((session) => (session.searchIndexedAt || 0) > 0).length}
              /{sessions.length}
            </b>
          </div>
        </div>
        <div className="set-group">
          <Row
            title={tr("ui.project_index")}
            description={tr("ui.project_index_description")}
          >
            <div className="project-rescan-list">
              {[...new Set(sessions.map((session) => session.project))]
                .sort((left, right) => left.localeCompare(right, "zh"))
                .map((project) => (
                  <button
                    className="chip"
                    key={project}
                    onClick={() => onRescanProject(project)}
                  >
                    {project}
                  </button>
                ))}
            </div>
          </Row>
        </div>
        <div className="set-group">
          <Row
            title={tr("ui.ignored_projects")}
            description={tr("ui.ignored_projects_description")}
          >
            <div className="project-rescan-list">
              {[...new Set(sessions.map((session) => session.project))]
                .sort((left, right) => left.localeCompare(right, "zh"))
                .map((project) => (
                  <button
                    className={`chip${ignoredProjects.has(project) ? " active" : ""}`}
                    key={project}
                    onClick={() => onToggleIgnoredProject(project)}
                  >
                    {project}
                    {ignoredProjects.has(project) ? " ✓" : ""}
                  </button>
                ))}
            </div>
          </Row>
        </div>
        {sessions.some((session) => session.invalidLines > 0) ? (
          <div className="set-group">
            <Row
              title={tr("ui.parse_errors")}
              description={tr("ui.parse_errors_description")}
            >
              <div className="parse-error-list">
                {sessions
                  .filter((session) => session.invalidLines > 0)
                  .map((session) => (
                    <div className="parse-error-row" key={session.id}>
                      <span>
                        <b>{session.title}</b>
                        <em>
                          {tr("msg.invalid_lines_count", {
                            count: session.invalidLines,
                          })}
                        </em>
                      </span>
                      <button
                        className="chip"
                        onClick={() => onRevealPath(session.path)}
                      >
                        {tr("ui.reveal_in_finder")}
                      </button>
                    </div>
                  ))}
              </div>
            </Row>
          </div>
        ) : null}
        <div className="set-group">
          <Row
            title={tr("ui.index_actions")}
            description={tr("ui.rebuilding_only_re_reads_jsonl_files_and_never_modifies_them")}
          >
            <div className="set-btn-row">
              <button className="btn small" onClick={onReindex}>
                {tr("ui.rebuild_index")}
              </button>
              <button
                className={`btn small ghost${clearIndexArmed ? " danger" : ""}`}
                onClick={() => {
                  if (!clearIndexArmed) {
                    setClearIndexArmed(true);
                    return;
                  }
                  setClearIndexArmed(false);
                  onClearMessageIndex();
                }}
              >
                {clearIndexArmed
                  ? tr("ui.click_again_to_confirm")
                  : tr("ui.clear_message_index")}
              </button>
              <button className="btn small ghost" onClick={onExport}>
                {tr("ui.export_json")}
              </button>
              <button className="btn small ghost" onClick={onBackup}>
                {tr("ui.backup_index")}
              </button>
              <button className="btn small ghost" onClick={onOpenDataDir}>
                {tr("ui.open_data_directory")}
              </button>
              <button className="btn small ghost" onClick={onOpenLog}>
                {tr("ui.open_app_log")}
              </button>
            </div>
          </Row>
        </div>
      </>
    );
  }

  if (active.id === "models") {
    body = (
      <>
      <div className="set-group">
        <Row
          title={tr("ui.default_model")}
          description={tr("ui.default_model_description")}
        >
          <Select
            value={String(preferences.defaultModel)}
            options={[
              ["", tr("ui.default_model_inherit_from_claude_settings")],
              ...[...models.keys()].map(
                (name) => [name, name] as [string, string],
              ),
            ]}
            onChange={(value) => setPref("defaultModel", value)}
            label={tr("ui.default_model")}
          />
        </Row>
      </div>
      <div className="set-block">
        <div className="set-block-head">
          <b>{tr("ui.local_model_usage")}</b>
          <span>{tr("ui.from_cost_state_message_usage")}</span>
        </div>
        <table className="price-table">
          <thead>
            <tr>
              <th>{tr("ui.model")}</th>
              <th>{tr("ui.sessions")}</th>
              <th>Token</th>
              <th>{tr("ui.cost")}</th>
            </tr>
          </thead>
          <tbody>
            {[...models.entries()].map(([name, entry]) => (
              <tr key={name} className={name === preferences.defaultModel ? "current" : ""}>
                <td>{name}</td>
                <td>{entry.sessions}</td>
                <td>{fmtNum(entry.tokens)}</td>
                <td>{fmtCost(entry.cost)}</td>
              </tr>
            ))}
            {!models.size ? (
              <tr>
                <td colSpan={4}>{tr("ui.no_model_data_indexed_yet")}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      </>
    );
  }

  if (active.id === "projects") {
    const projects = [...new Set(sessions.map((session) => session.project))]
      .filter(Boolean)
      .sort((left, right) => left.localeCompare(right, "zh"));
    const modelOptions = [
      ...new Set(
        [
          ...sessions.map((session) => session.model),
          ...Object.values(projectConfigs).map((config) => config.model),
        ].filter((value): value is string => Boolean(value)),
      ),
    ].sort();
    const permissionOptions: [string, string][] = [
      ["default", tr("ui.permission_mode_default")],
      ["auto", tr("ui.permission_mode_auto")],
      ["plan", tr("ui.permission_mode_plan")],
      ["acceptEdits", tr("ui.permission_mode_accept_edits")],
    ];
    const sessionModeOptions: [string, string][] = [
      ["", tr("ui.follow_last_choice")],
      ["structured", tr("ui.chat_mode")],
      ["native", tr("ui.terminal_mode")],
    ];
    const effortOptions: [string, string][] = [
      ["", tr("ui.default")],
      ...["low", "medium", "high", "xhigh", "max"].map(
        (value): [string, string] => [value, value],
      ),
    ];
    const thinkingOptions: [string, string][] = [
      ["", tr("ui.default")],
      ["0", tr("ui.off")],
      ["4096", "4k"],
      ["8192", "8k"],
      ["16384", "16k"],
      ["32768", "32k"],
    ];
    const sessionCounts = sessions.reduce<Record<string, number>>(
      (counts, session) => {
        counts[session.project] = (counts[session.project] || 0) + 1;
        return counts;
      },
      {},
    );
    body = projects.length ? (
      <div className="set-stack">
        {projects.map((project) => {
          const config = projectConfigs[project] || {};
          return (
            <div className="set-block project-config-card" key={project}>
              <div className="set-block-head">
                <b>{project}</b>
                <span>
                  {tr("msg.sessions_count", {
                    count: sessionCounts[project] || 0,
                  })}
                </span>
              </div>
              <Row
                title={tr("ui.default_model")}
                description={tr("ui.project_model_desc")}
              >
                <Select
                  value={config.model || ""}
                  label={tr("ui.default_model")}
                  options={[
                    [
                      "",
                      tr("ui.default_model_inherit_from_claude_settings"),
                    ],
                    ...modelOptions.map(
                      (model): [string, string] => [model, model],
                    ),
                  ]}
                  onChange={(value) =>
                    onUpdateProjectConfig(project, { model: value })
                  }
                />
              </Row>
              <Row
                title={tr("ui.permission_mode")}
                description={tr("ui.project_permission_desc")}
              >
                <Select
                  value={config.permissionMode || "auto"}
                  label={tr("ui.permission_mode")}
                  options={permissionOptions}
                  onChange={(value) =>
                    onUpdateProjectConfig(project, {
                      permissionMode: value,
                    })
                  }
                />
              </Row>
              <Row
                title={tr("ui.default_session_mode")}
                description={tr("ui.project_session_mode_desc")}
              >
                <Select
                  value={config.sessionMode || ""}
                  label={tr("ui.default_session_mode")}
                  options={sessionModeOptions}
                  onChange={(value) =>
                    onUpdateProjectConfig(project, {
                      sessionMode: value as ProjectRunConfig["sessionMode"],
                    })
                  }
                />
              </Row>
              <Row
                title={tr("ui.sdk_effort")}
                description={tr("ui.project_effort_desc")}
              >
                <Select
                  value={config.effort || ""}
                  label={tr("ui.sdk_effort")}
                  options={effortOptions}
                  onChange={(value) =>
                    onUpdateProjectConfig(project, { effort: value })
                  }
                />
              </Row>
              <Row
                title={tr("ui.sdk_thinking_budget")}
                description={tr("ui.project_thinking_desc")}
              >
                <Select
                  value={config.thinking || ""}
                  label={tr("ui.sdk_thinking_budget")}
                  options={thinkingOptions}
                  onChange={(value) =>
                    onUpdateProjectConfig(project, { thinking: value })
                  }
                />
              </Row>
            </div>
          );
        })}
      </div>
    ) : (
      <div className="set-group">
        <div className="muted" style={{ fontSize: 12 }}>
          {tr("ui.no_projects_yet")}
        </div>
      </div>
    );
  }

  if (active.id === "prompts") {
    const sortedTemplates = [...promptTemplates].sort(
      (left, right) => right.updatedAt - left.updatedAt,
    );
    body = (
      <div className="set-stack">
        <div className="prompt-library-head">
          <div className="set-copy">
            <b>{tr("ui.prompt_templates")}</b>
            <span>{tr("ui.prompt_library_desc")}</span>
          </div>
          <button
            className="btn primary small"
            onClick={() => {
              setTemplateDraft({ name: "", text: "" });
            }}
          >
            <Icon name="plus" />
            {tr("ui.new_prompt_template")}
          </button>
        </div>
        {templateDraft ? (
          <div className="set-block prompt-template-editor">
            <div className="set-block-head">
              <b>
                {templateDraft.id
                  ? tr("ui.edit_prompt_template")
                  : tr("ui.new_prompt_template")}
              </b>
              <button
                className="icon-btn"
                title={tr("ui.close")}
                aria-label={tr("ui.close")}
                onClick={() => setTemplateDraft(null)}
              >
                <Icon name="x" />
              </button>
            </div>
            <div className="prompt-template-form">
              <div className="field">
                <label>{tr("ui.template_name")}</label>
                <input
                  value={templateDraft.name}
                  maxLength={60}
                  placeholder={tr("ui.template_name_placeholder")}
                  onChange={(event) =>
                    setTemplateDraft((current) =>
                      current
                        ? { ...current, name: event.target.value }
                        : current,
                    )
                  }
                />
              </div>
              <div className="field">
                <label>{tr("ui.template_text")}</label>
                <textarea
                  className="mcp-textarea prompt-template-text"
                  rows={6}
                  value={templateDraft.text}
                  placeholder={tr("ui.template_text_placeholder")}
                  onChange={(event) =>
                    setTemplateDraft((current) =>
                      current
                        ? { ...current, text: event.target.value }
                        : current,
                    )
                  }
                />
              </div>
              <p className="prompt-template-hint">
                {tr("ui.template_variables_hint")}
              </p>
              <div className="prompt-template-actions">
                <button
                  className="btn primary small"
                  disabled={
                    !templateDraft.name.trim() || !templateDraft.text.trim()
                  }
                  onClick={() => {
                    onSavePromptTemplate(templateDraft);
                    setTemplateDraft(null);
                  }}
                >
                  {tr("ui.save_template")}
                </button>
                <button
                  className="btn ghost small"
                  onClick={() => setTemplateDraft(null)}
                >
                  {tr("ui.cancel")}
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {sortedTemplates.map((template) => (
          <div className="set-block prompt-template-item" key={template.id}>
            <div className="prompt-template-item-head">
              <div>
                <b>{template.name}</b>
                <span>
                  {template.text.trim().replace(/\s+/g, " ").slice(0, 180)}
                </span>
              </div>
              <div className="set-btn-row">
                <button
                  className="btn ghost small"
                  title={tr("ui.edit_prompt_template")}
                  onClick={() => {
                    setTemplateDraft({
                      id: template.id,
                      name: template.name,
                      text: template.text,
                    });
                  }}
                >
                  <Icon name="edit" />
                </button>
                <button
                  className="btn ghost small"
                  title={tr("ui.delete_template")}
                  onClick={() => onDeletePromptTemplate(template.id)}
                >
                  <Icon name="trash" />
                </button>
              </div>
            </div>
          </div>
        ))}
        {!sortedTemplates.length && !templateDraft ? (
          <div className="set-group">
            <div className="muted" style={{ fontSize: 12 }}>
              {tr("ui.no_prompt_templates")}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  if (active.id === "keys") {
    const rows: [string, string, string[]][] = [
      [
        tr("ui.command_palette"),
        tr("ui.search_sessions_and_actions"),
        ["⌘", "K"],
      ],
      [tr("ui.search_sessions"), tr("ui.focus_the_sidebar_search_field"), ["/"]],
      [
        tr("ui.search_in_session"),
        tr("help.shortcuts.search_transcript_desc"),
        ["⌘", "F"],
      ],
      [tr("ui.zen_mode"), tr("ui.hide_all_panels_and_keep_only_the_current_session"), ["Z"]],
      [tr("ui.open_settings"), tr("ui.open_this_page"), ["⌘", ","]],
      [
        tr("ui.previous_next_session"),
        tr("ui.switch_between_sessions"),
        ["⌘", "⌥", "↑/↓"],
      ],
      [
        tr("ui.toggle_theme"),
        tr("ui.switch_between_light_and_dark"),
        ["⌘", "⇧", "L"],
      ],
      [
        tr("ui.close_panel"),
        tr("ui.close_a_panel_dialog_or_zen_mode"),
        ["Esc"],
      ],
    ];
    body = (
      <div className="set-group">
        {rows.map(([title, description, keys]) => (
          <Row title={title} description={description} key={title}>
            <span className="keys">
              {keys.map((key) => (
                <kbd key={key}>{key}</kbd>
              ))}
            </span>
          </Row>
        ))}
      </div>
    );
  }

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [active.id]);

  return (
    <div className="settings">
      <div className="set-page-head">
        <h1>{tr("ui.settings")}</h1>
        <p>{tr("ui.local_preferences_and_index_configuration")}</p>
      </div>
      <div className="set-shell">
        <nav className="set-nav" aria-label={tr("ui.settings_sections")}>
          {sections.map((item) => (
            <button
              className={item.id === active.id ? "active" : ""}
              key={item.id}
              onClick={() => onSection(item.id)}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
            </button>
          ))}
          <div className="set-nav-foot">
            <span>Folio</span>
            <span className="mono">P2.10</span>
          </div>
        </nav>
        <div className="set-content">
          <div className="set-card-head set-sec-head">
            <h2>{active.label}</h2>
            <p>{active.desc}</p>
          </div>
          <div className="set-card-body" ref={contentRef}>
            <div className="set-stack">{body}</div>
            <p className="set-footnote">
              <Icon name="lock" />{" "}
              {tr("ui.settings_stay_on_this_device_and_are_never_uploaded_with_sessions")}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
