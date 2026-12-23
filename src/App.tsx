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
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ClipboardEvent as ReactClipboardEvent,
  CSSProperties,
  MouseEvent as ReactMouseEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  availableMonitors,
  getCurrentWindow,
  LogicalPosition,
  LogicalSize,
} from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  isPermissionGranted,
  onAction,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import type {
  ComposerAttachment,
  DependencyStatus,
  DiagnosticsInfo,
  EnvironmentInfo,
  QueuedPrompt,
  LiveSession,
  MessageDto,
  MessageSearchHit,
  Preferences,
  PermissionAuditEntry,
  PermissionRequest,
  PermissionRule,
  PermissionRuleMatch,
  PersistentPtyInfo,
  ProjectRunConfig,
  PromptTemplate,
  RunHistoryEntry,
  SdkEventPayload,
  SessionBranchLink,
  SlashCommandInfo,
  SubagentTranscriptInfo,
  SessionSummary,
  SearchIndexStatus,
  InteractionMode,
  ToolCall,
  SessionView,
  TagSummary,
  TranscriptDelta,
  TranscriptPage,
} from "./types";
import {
  THEMES,
  DEFAULT_THEME,
  DEFAULT_DARK_THEME,
  fmtBytes,
  fmtNum,
  normalizeTheme,
  projectTone,
  tagTone,
  relTimeMs,
  resolvedTheme,
  applyTheme,
} from "./lib";
import { readSdkCache, updateSdkCache } from "./sdkCache";
import {
  permissionDiffHunks,
  permissionUpdatedInput,
} from "./permissionDiff";
import { Icon } from "./components/Icon";
import {
  type TerminalProcessStatus,
} from "./components/SessionStatus";
import { TerminalFooter } from "./components/TerminalFooter";
import { SessionShell } from "./components/SessionShell";
import {
  Sidebar,
  type DateFilter,
  type SessionFilter,
  type SessionSort,
} from "./components/Sidebar";
import { Transcript } from "./components/Transcript";
import { ComposerInput, type ComposerHandle } from "./components/ComposerInput";
import { Inspector } from "./components/Inspector";
import { BranchTree } from "./components/BranchTree";
import { Palette, type PaletteAction } from "./components/Palette";
import { Modal } from "./components/Modal";
import { Markdown } from "./components/Markdown";
import {
  DependencyBanner,
  EmptySessionsState,
  OnboardingWizard,
  TourOverlay,
  WhatsNewDialog,
  createChecklistState,
  type ChecklistItemId,
  type ChecklistState,
  type OnboardingEnvironment,
} from "./components/Onboarding";
import {
  HelpCenter,
  type HelpNavigateTarget,
  type HelpTopic,
} from "./components/HelpCenter";
import type { SectionId } from "./components/SettingsView";

const TerminalPanel = lazy(() =>
  import("./components/TerminalPanel").then((module) => ({
    default: module.TerminalPanel,
  })),
);

function preloadTerminalPanel() {
  void import("./components/TerminalPanel");
}
const InsightsView = lazy(() =>
  import("./components/InsightsView").then((module) => ({
    default: module.InsightsView,
  })),
);
const TagsView = lazy(() =>
  import("./components/TagsView").then((module) => ({
    default: module.TagsView,
  })),
);
const SettingsView = lazy(() =>
  import("./components/SettingsView").then((module) => ({
    default: module.SettingsView,
  })),
);
const SubagentView = lazy(() =>
  import("./components/SubagentView").then((module) => ({
    default: module.SubagentView,
  })),
);
import { resolveLanguage, setLanguage, tr } from "./i18n";
import { sessionToHtml, sessionToMarkdown } from "./export";
import {
  appendLiveText,
  clearLiveText,
  getLiveText,
  pruneLiveText,
  setLiveText,
} from "./liveText";

function branchLabel(text: string) {
  return text.replace(/\s+/g, " ").trim().slice(0, 120);
}

type View = "sessions" | "insights" | "tags" | "settings";
type Toast = { id: number; message: string; type: "ok" | "warn" };
type TagModalType = "create" | "rename" | "delete" | "merge";
type TagModal = { type: TagModalType; tag?: TagSummary } | null;
type SessionMenu = { id: string; x: number; y: number } | null;
type WindowResizeEdge = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";
type TabMenu = { sessionId: string; x: number; y: number } | null;
type SubagentViewData = {
  title: string;
  agentType?: string;
  path: string;
  toolUseId: string;
  messages: MessageDto[];
};
type SessionClaim = {
  mode: "sdk" | "native" | "external";
  runId?: string;
};
type ExternalSessionClaim = { cwd: string; startedAt: number };
type LiveTask = {
  id: string;
  description: string;
  status: string;
  summary?: string;
  lastTool?: string;
  tokens?: number;
  durationMs?: number;
  isBackground?: boolean;
  subagent?: string;
  error?: string;
  toolUseId?: string;
};

type SdkModelInfo = {
  value: string;
  displayName: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
};

type SdkContextUsage = {
  available: boolean;
  error?: string;
  usage?: {
    percentage?: number;
    totalTokens?: number;
    maxTokens?: number;
    autoCompactThreshold?: number;
    isAutoCompactEnabled?: boolean;
    model?: string;
  };
};

type LiveRun = {
  runId: string;
  sessionId: string;
  userText: string;
  text: string;
  thinking: string;
  status: "running" | "stopping" | "error" | "done";
  error?: string;
  sawStream?: boolean;
  tools: ToolCall[];
  tasks: LiveTask[];
  attachments?: string[];
  pendingPermissions?: Array<{
    requestId: string;
    toolName: string;
    title?: string;
    createdAt: number;
  }>;
  activity?: string;
  startedAt: number;
  ackAt?: number;
  firstTokenAt?: number;
};

const PREFS_KEY = "cs-desktop-prefs";
const STARRED_KEY = "cs-desktop-starred";
const ARCHIVED_KEY = "cs-desktop-archived";
const LAST_KEY = "cs-desktop-last-session";
const TABS_KEY = "cs-desktop-tabs";
const ALIASES_KEY = "cs-desktop-aliases";
const FILTERS_KEY = "cs-desktop-filters";
const WINDOW_KEY = "cs-desktop-window";
const IGNORED_PROJECTS_KEY = "cs-desktop-ignored-projects";
const DRAFTS_KEY = "cs-desktop-drafts";
const QUEUE_KEY = "cs-desktop-queue";
const ACTIVE_RUNS_KEY = "cs-desktop-active-runs";
const RUN_SETTINGS_KEY = "cs-desktop-run-settings";
const PERMISSION_AUTO_DEFAULT_KEY = "cs-desktop-permission-auto-default-v1";
const PROJECT_RUN_CONFIGS_KEY = "cs-desktop-project-run-configs";
const PROMPT_TEMPLATES_KEY = "cs-desktop-prompt-templates";
const PERMISSION_RULES_KEY = "cs-desktop-permission-rules";

function setStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Preferences and drafts are best-effort; quota errors must not break
    // the app or a run.
  }
}

const PERMISSION_AUDIT_KEY = "cs-desktop-permission-audit";
const RUN_HISTORY_KEY = "cs-desktop-run-history";
const NATIVE_SESSIONS_KEY = "cs-desktop-native-sessions";
const LAST_NATIVE_SESSIONS_KEY = "cs-desktop-last-native-sessions";
const NEW_SESSION_MODE_KEY = "cs-desktop-new-session-mode";
const SIDEBAR_COLLAPSED_KEY = "cs-desktop-sidebar-collapsed";
const SIDEBAR_WIDTH_KEY = "cs-desktop-sidebar-width";
const ONBOARDING_KEY = "cs-desktop-onboarding-v1";
const CHECKLIST_KEY = "cs-desktop-getting-started-v1";
const PERMISSION_TIP_KEY = "cs-desktop-permission-tip-seen-v1";
const WHATS_NEW_KEY = "cs-desktop-whats-new-seen";

function hasStored(key: string) {
  try {
    return Boolean(localStorage.getItem(key));
  } catch {
    return false;
  }
}

function loadChecklistState(): ChecklistState {
  const base = createChecklistState();
  try {
    const stored = JSON.parse(
      localStorage.getItem(CHECKLIST_KEY) || "null",
    ) as Partial<ChecklistState> | null;
    if (stored && typeof stored === "object") {
      return {
        ...base,
        collapsed: Boolean(stored.collapsed),
        dismissed: Boolean(stored.dismissed),
        done: { ...base.done, ...(stored.done || {}) },
      };
    }
  } catch {
    // Fall back to a fresh checklist when storage is unavailable or corrupt.
  }
  return base;
}
const PERMISSION_TIMEOUT_MS = 5 * 60 * 1000;
const TAG_COLORS = ["t0", "t1", "t2", "t3", "t4", "t5"] as const;

const DEFAULT_PREFS: Preferences = {
  themeMode: DEFAULT_THEME,
  showInspector: true,
  hideCost: false,
  showBadges: true,
  compact: false,
  showTools: true,
  expandClaude: true,
  expandThinking: false,
  language: "en",
  reduceMotion: false,
  autoIndex: true,
  restoreLast: true,
  startView: "sessions",
  density: "standard",
  defaultModel: "",
  closeBehavior: "tray",
  notifyDone: true,
  notifyPermission: true,
  notifyError: true,
  notifyTimeout: true,
  notifyQueue: true,
  notifyWaiting: false,
  autoRecoverRuns: false,
  termFontSize: 12,
  termScrollback: 10000,
  termTheme: "auto",
  termCursorStyle: "bar",
  termCursorBlink: false,
  termIdleMinutes: 0,
  nativeTerminalLimit: 8,
  multiRowTabs: false,
};

function loadPreferences(): Preferences {
  try {
    const stored = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
    return { ...DEFAULT_PREFS, ...stored };
  } catch {
    return DEFAULT_PREFS;
  }
}

function loadFilters(): Record<string, string> {
  try {
    const stored = JSON.parse(localStorage.getItem(FILTERS_KEY) || "{}");
    return stored && typeof stored === "object" ? (stored as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function loadAliases(): Record<string, string> {
  try {
    const stored = JSON.parse(localStorage.getItem(ALIASES_KEY) || "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored)
      ? (stored as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

function loadJsonArray<T>(key: string): T[] {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(stored) ? (stored as T[]) : [];
  } catch {
    return [];
  }
}

function loadStringMap(key: string): Record<string, string> {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored)
      ? (stored as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

function loadProjectRunConfigs(): Record<string, ProjectRunConfig> {
  try {
    const stored = JSON.parse(localStorage.getItem(PROJECT_RUN_CONFIGS_KEY) || "{}");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
    const next: Record<string, ProjectRunConfig> = {};
    for (const [project, config] of Object.entries(stored)) {
      if (!config || typeof config !== "object" || Array.isArray(config)) continue;
      next[project] = config as ProjectRunConfig;
    }
    return next;
  } catch {
    return {};
  }
}

function templateVariables(
  session: SessionView | null,
  fallbackCwd: string,
) {
  return {
    project: session?.project || "",
    cwd: session?.cwd || fallbackCwd,
    branch: session?.branch || "main",
    date: new Date().toLocaleDateString(),
  };
}

function fillTemplate(text: string, vars: Record<string, string>) {
  return text.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    name in vars ? vars[name] : match,
  );
}

function newPromptTemplateId() {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `prompt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function loadStringList(key: string) {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(stored)
      ? stored.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

function loadIdSet(key: string) {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "[]");
    return new Set<string>(Array.isArray(stored) ? stored : []);
  } catch {
    return new Set<string>();
  }
}

function newQueueId() {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `queue-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function loadQueuedPrompts(): Record<string, QueuedPrompt[]> {
  try {
    const stored = JSON.parse(localStorage.getItem(QUEUE_KEY) || "{}");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
    const next: Record<string, QueuedPrompt[]> = {};
    for (const [sessionId, prompts] of Object.entries(stored)) {
      if (!Array.isArray(prompts)) continue;
      const clean: QueuedPrompt[] = [];
      for (const prompt of prompts) {
        if (typeof prompt === "string") {
          if (prompt.trim()) {
            clean.push({ id: newQueueId(), text: prompt, attachments: [] });
          }
          continue;
        }
        if (!prompt || typeof prompt !== "object") continue;
        const value = prompt as Record<string, unknown>;
        const text = typeof value.text === "string" ? value.text : "";
        if (!text.trim()) continue;
        const attachments = Array.isArray(value.attachments)
          ? value.attachments
              .filter(
                (item): item is Record<string, unknown> =>
                  Boolean(item) && typeof item === "object",
              )
              .map((item) => ({
                id:
                  typeof item.id === "string" ? item.id : newQueueId(),
                name: typeof item.name === "string" ? item.name : "",
                path: typeof item.path === "string" ? item.path : "",
                mediaType:
                  typeof item.mediaType === "string" ? item.mediaType : "",
              }))
              .filter((item) => item.path && item.name)
          : [];
        clean.push({
          id: typeof value.id === "string" ? value.id : newQueueId(),
          text,
          attachments,
        });
      }
      if (clean.length) next[sessionId] = clean;
    }
    return next;
  } catch {
    return {};
  }
}

function persistActiveRuns(runs: Record<string, LiveRun>) {
  const active = Object.values(runs)
    .filter((run) => run.status === "running" || run.status === "stopping")
    .slice(-20)
    .map((run) => {
      const live = getLiveText(run.runId);
      return {
        ...run,
        text: (live.text || run.text).slice(-32_000),
        thinking: (live.thinking || run.thinking).slice(-16_000),
        tools: run.tools.slice(-20).map((tool) => ({
          ...tool,
          output: tool.output ? tool.output.slice(-8_000) : tool.output,
        })),
        tasks: run.tasks.slice(-20),
      };
    });
  try {
    setStored(ACTIVE_RUNS_KEY, JSON.stringify(active));
  } catch {
    // Persistence is best-effort; a full quota must not break the run.
  }
}

function loadInterruptedRuns(): Record<string, LiveRun> {
  const stored = loadJsonArray<LiveRun>(ACTIVE_RUNS_KEY);
  const next: Record<string, LiveRun> = {};
  for (const run of stored.slice(-20)) {
    if (!run || typeof run.runId !== "string" || typeof run.sessionId !== "string") {
      continue;
    }
    const text = typeof run.text === "string" ? run.text : "";
    const thinking = typeof run.thinking === "string" ? run.thinking : "";
    if (text || thinking) setLiveText(run.runId, text, thinking);
    next[run.runId] = {
      runId: run.runId,
      sessionId: run.sessionId,
      userText: typeof run.userText === "string" ? run.userText : "",
      text,
      thinking,
      status: "error",
      error: tr("ui.run_interrupted"),
      sawStream: true,
      tools: Array.isArray(run.tools) ? run.tools : [],
      tasks: Array.isArray(run.tasks) ? run.tasks : [],
      attachments: Array.isArray(run.attachments) ? run.attachments : undefined,
      pendingPermissions: Array.isArray(run.pendingPermissions)
        ? run.pendingPermissions.filter(
            (item): item is NonNullable<LiveRun["pendingPermissions"]>[number] =>
              Boolean(
                item &&
                  typeof item === "object" &&
                  typeof (item as { requestId?: unknown }).requestId === "string" &&
                  typeof (item as { toolName?: unknown }).toolName === "string",
              ),
          )
        : undefined,
      activity: run.activity,
      startedAt: Number(run.startedAt) || Date.now(),
      ackAt: Number(run.ackAt) || undefined,
      firstTokenAt: Number(run.firstTokenAt) || undefined,
    };
  }
  return next;
}

const ATTACHMENT_MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  json: "application/json",
  csv: "text/csv",
  log: "text/plain",
  yml: "text/yaml",
  yaml: "text/yaml",
  xml: "text/xml",
};

function attachmentMediaType(path: string) {
  const extension = path.split(".").pop()?.toLowerCase() || "";
  return ATTACHMENT_MEDIA_TYPES[extension] || null;
}

function makeAttachment(path: string, mediaType: string): ComposerAttachment {
  return {
    id:
      typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `attachment-${Date.now()}`,
    name: fileBaseName(path),
    path,
    mediaType,
  };
}

let notificationPermission: "granted" | "denied" | "unknown" = "unknown";
let notificationPermissionCheckedAt = 0;

async function ensureNotificationPermission() {
  if (notificationPermission === "granted") return true;
  if (
    notificationPermission === "denied" &&
    Date.now() - notificationPermissionCheckedAt < 60_000
  ) {
    return false;
  }
  let granted = await isPermissionGranted();
  if (!granted) {
    granted = (await requestPermission()) === "granted";
  }
  notificationPermission = granted ? "granted" : "denied";
  notificationPermissionCheckedAt = Date.now();
  return granted;
}

async function notifyUser(
  title: string,
  body: string,
  extra?: Record<string, unknown>,
) {
  try {
    if (!(await ensureNotificationPermission())) return;
    sendNotification({ title, body, extra });
  } catch {
    // Notifications are best-effort and must never break a run.
  }
}

function fileBaseName(path: string) {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

// Native sessions are restored only across a WebView reload. A cold app
// launch instead offers the last set in the status bar, so we never silently
// spawn several Claude TUIs.
function loadNativeSessions(): Record<string, string> {
  try {
    const navigation = performance.getEntriesByType(
      "navigation",
    )[0] as PerformanceNavigationTiming | undefined;
    if (navigation && navigation.type === "navigate") {
      // Do not spawn Claude TUIs just because the app was launched again.
      sessionStorage.removeItem(NATIVE_SESSIONS_KEY);
      return {};
    }
    const stored = JSON.parse(sessionStorage.getItem(NATIVE_SESSIONS_KEY) || "{}");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
    const sessions: Record<string, string> = {};
    for (const [sessionId, cwd] of Object.entries(stored)) {
      if (typeof sessionId === "string" && typeof cwd === "string" && cwd) {
        sessions[sessionId] = cwd;
      }
    }
    return sessions;
  } catch {
    return {};
  }
}

function nativePtyId(sessionId: string) {
  return `native-${sessionId}`;
}

function isReloadNavigation() {
  try {
    const navigation = performance.getEntriesByType(
      "navigation",
    )[0] as PerformanceNavigationTiming | undefined;
    return navigation?.type === "reload";
  } catch {
    return false;
  }
}

function loadLastNativeSessions(): Record<string, string> {
  try {
    const stored = JSON.parse(
      localStorage.getItem(LAST_NATIVE_SESSIONS_KEY) || "{}",
    );
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
      return {};
    }
    const sessions: Record<string, string> = {};
    for (const [sessionId, cwd] of Object.entries(stored)) {
      if (typeof sessionId === "string" && typeof cwd === "string" && cwd) {
        sessions[sessionId] = cwd;
      }
    }
    return sessions;
  } catch {
    return {};
  }
}

function persistLastNativeSessions(sessions: Record<string, string>) {
  try {
    setStored(
      LAST_NATIVE_SESSIONS_KEY,
      JSON.stringify(sessions),
    );
  } catch {
    // Best-effort; a full quota must not break terminal handling.
  }
}

const RUN_HISTORY_STATUSES: RunHistoryEntry["status"][] = [
  "running",
  "stopping",
  "done",
  "error",
  "stopped",
  "interrupted",
];

function loadRunHistory(): RunHistoryEntry[] {
  const stored = loadJsonArray<RunHistoryEntry>(RUN_HISTORY_KEY);
  const entries: RunHistoryEntry[] = [];
  for (const entry of stored.slice(0, 80)) {
    if (!entry || typeof entry.runId !== "string" || typeof entry.sessionId !== "string") {
      continue;
    }
    const status = RUN_HISTORY_STATUSES.includes(entry.status)
      ? entry.status
      : "interrupted";
    entries.push({
      runId: entry.runId,
      sessionId: entry.sessionId,
      userText: typeof entry.userText === "string" ? entry.userText : "",
      status:
        status === "running" || status === "stopping" ? "interrupted" : status,
      startedAt: Number(entry.startedAt) || Date.now(),
      endedAt: Number(entry.endedAt) || undefined,
      error: typeof entry.error === "string" ? entry.error : undefined,
      attachments: Array.isArray(entry.attachments)
        ? entry.attachments.filter(
            (path): path is string => typeof path === "string",
          )
        : undefined,
      ackAt: Number(entry.ackAt) || undefined,
      firstTokenAt: Number(entry.firstTokenAt) || undefined,
      autoRecoveredAt: Number(entry.autoRecoveredAt) || undefined,
    });
  }
  return entries;
}

function runStatusLabel(status: RunHistoryEntry["status"]) {
  return tr(`ui.run_status.${status}`);
}


function glideToBottom(element: HTMLDivElement, maxFrames = 14) {
  let frame = 0;
  const step = () => {
    const target = element.scrollHeight - element.clientHeight;
    const distance = target - element.scrollTop;
    if (distance <= 1 || frame >= maxFrames) return;
    const reduceMotion = document.documentElement.classList.contains(
      "reduce-motion",
    );
    element.scrollTop = reduceMotion
      ? target
      : Math.min(
          target,
          element.scrollTop + Math.min(48, Math.max(1.5, distance * 0.35)),
        );
    frame += 1;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function liveToolSummary(input?: Record<string, unknown>) {
  if (!input) return "";
  for (const key of [
    "command",
    "description",
    "file_path",
    "path",
    "pattern",
    "query",
    "url",
    "prompt",
  ]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) {
      return value.length > 120 ? `${value.slice(0, 119)}…` : value;
    }
  }
  try {
    const text = JSON.stringify(input);
    return text.length > 120 ? `${text.slice(0, 119)}…` : text;
  } catch {
    return "";
  }
}

const PERMISSION_PATH_TOOLS = new Set([
  "Read",
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
]);

function stablePermissionJson(value: unknown): string {
  const visit = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === "object") {
      const source = item as Record<string, unknown>;
      const result: Record<string, unknown> = {};
      for (const key of Object.keys(source).sort()) {
        result[key] = visit(source[key]);
      }
      return result;
    }
    return item;
  };
  try {
    return JSON.stringify(visit(value ?? {}));
  } catch {
    return "";
  }
}

/**
 * Build an anchored permission rule from the tool's actual input. We never
 * use display summaries for security decisions: a Bash rule matches the whole
 * command, a file rule matches one resolved path, and unknown tools match the
 * exact serialized input.
 */
function permissionRuleTarget(
  tool: string,
  input: unknown,
  pathOverride?: string,
): { match: PermissionRuleMatch; value: string } | null {
  if (pathOverride && pathOverride.trim()) {
    return { match: "path", value: pathOverride.trim() };
  }
  const data =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  if (tool === "Bash") {
    const command = typeof data.command === "string" ? data.command.trim() : "";
    return command ? { match: "command", value: command } : null;
  }
  if (PERMISSION_PATH_TOOLS.has(tool)) {
    const path = permissionFilePath(input);
    return path ? { match: "path", value: path } : null;
  }
  if (tool === "WebFetch") {
    try {
      const url = new URL(String(data.url ?? ""));
      if (url.protocol === "http:" || url.protocol === "https:") {
        return { match: "origin", value: url.origin };
      }
    } catch {
      return null;
    }
  }
  const serialized = stablePermissionJson(input);
  if (!serialized || serialized === "{}" || serialized.length > 4000) {
    return null;
  }
  return { match: "input", value: serialized };
}

/**
 * Older builds stored the truncated display summary as `pattern`. Migrate only
 * the cases that can be made anchored; drop unsafe/truncated rules rather than
 * silently granting broader access after an update.
 */
function normalizeStoredPermissionRule(
  rule: PermissionRule,
): PermissionRule | null {
  if (rule.match && rule.value?.trim()) {
    if (rule.scope === "project" && !rule.projectPath) return null;
    return rule;
  }
  const legacy = rule.pattern?.trim();
  if (!legacy || legacy.endsWith("…") || legacy.endsWith("...")) return null;
  if (rule.scope === "project" && !rule.projectPath) return null;
  let match: PermissionRuleMatch | null = null;
  let value = legacy;
  if (rule.tool === "Bash") {
    match = "command";
  } else if (
    PERMISSION_PATH_TOOLS.has(rule.tool) &&
    /^(?:~\/|\.{0,2}\/|\/)/.test(legacy)
  ) {
    match = "path";
  } else if (rule.tool === "WebFetch") {
    try {
      const url = new URL(legacy);
      if (url.protocol === "http:" || url.protocol === "https:") {
        match = "origin";
        value = url.origin;
      }
    } catch {
      match = null;
    }
  }
  if (!match) return null;
  return {
    ...rule,
    match,
    value,
    pattern: undefined,
    projectPath: rule.projectPath ?? null,
  };
}

function permissionFilePath(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const value = input as Record<string, unknown>;
  for (const key of ["file_path", "path", "notebook_path"]) {
    if (typeof value[key] === "string" && value[key]) {
      return value[key] as string;
    }
  }
  return null;
}

function liveToolOutput(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === "string") return block;
        if (block && typeof block === "object") {
          const value = block as Record<string, unknown>;
          if (typeof value.text === "string") return value.text;
          if (typeof value.content === "string") return value.content;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (content == null) return "";
  try {
    return JSON.stringify(content, null, 2);
  } catch {
    return String(content);
  }
}

function draftSessionSummary(
  id: string,
  cwd: string,
  title: string,
  model: string,
): SessionSummary {
  const now = new Date();
  const project = cwd.split(/[\\/]/).filter(Boolean).pop() || "session";
  return {
    id,
    title: title || project,
    project,
    cwd,
    branch: "main",
    model: model || null,
    updatedAt: now.toISOString(),
    createdAt: now.toISOString(),
    modifiedAtMs: now.getTime(),
    messageCount: 0,
    fileSize: 0,
    invalidLines: 0,
    firstPrompt: null,
    lastPrompt: null,
    path: "",
    cost: 0,
    hasCost: false,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    toolCalls: 0,
    tools: [],
    tags: [],
  };
}

export default function App() {
  const [preferences, setPreferences] = useState<Preferences>(loadPreferences);
  setLanguage(resolveLanguage(String(preferences.language)));
  // Native terminals are full screen servers plus Claude processes; the cap is
  // configurable because the right balance depends on the machine and workload.
  const nativeTerminalLimit = Math.min(
    32,
    Math.max(1, Number(preferences.nativeTerminalLimit) || 8),
  );
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false,
  );
  const [view, setView] = useState<View>(() => {
    const stored = preferences.startView;
    if (stored === "insights" || stored === "tags" || stored === "settings") return stored;
    return "sessions";
  });
  const [allSessions, setAllSessions] = useState<SessionSummary[]>([]);
  const [searchResults, setSearchResults] = useState<SessionSummary[]>([]);
  const [messageHits, setMessageHits] = useState<MessageSearchHit[]>([]);
  const [searchIndexStatus, setSearchIndexStatus] = useState<SearchIndexStatus | null>(
    null,
  );
  const [searchIndexFailed, setSearchIndexFailed] = useState(false);
  const [searchTarget, setSearchTarget] = useState<{
    sessionId: string;
    messageId: string;
  } | null>(null);
  const [liveSessions, setLiveSessions] = useState<LiveSession[]>([]);
  const [tags, setTags] = useState<TagSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openedTabs, setOpenedTabs] = useState<string[]>(() =>
    preferences.restoreLast ? loadStringList(TABS_KEY) : [],
  );
  const [viewMotion, setViewMotion] = useState(false);
  const [recentTabId, setRecentTabId] = useState<string | null>(null);
  const [closingTabId, setClosingTabId] = useState<string | null>(null);
  const previousTabsRef = useRef<string[]>(openedTabs);
  const openedTabsRef = useRef<string[]>(openedTabs);
  const selectedIdRef = useRef<string | null>(selectedId);
  const recentTabTimerRef = useRef<number | null>(null);
  const closeTabTimerRef = useRef<number | null>(null);
  const closingTabRef = useRef<string | null>(null);
  openedTabsRef.current = openedTabs;
  selectedIdRef.current = selectedId;
  const [aliases, setAliases] = useState<Record<string, string>>(loadAliases);
  const [ignoredProjects, setIgnoredProjects] = useState<Set<string>>(
    () => new Set(loadStringList(IGNORED_PROJECTS_KEY)),
  );
  const [renameSessionId, setRenameSessionId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameWriteback, setRenameWriteback] = useState(true);
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelected, setBatchSelected] = useState<Set<string>>(() => new Set());
  const [batchTagOpen, setBatchTagOpen] = useState(false);
  const [batchTagValue, setBatchTagValue] = useState("");
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const messagesRef = useRef<MessageDto[]>([]);
  const [messageEdit, setMessageEdit] = useState<MessageDto | null>(null);
  const [messageEditDraft, setMessageEditDraft] = useState("");
  const [messageEditBusy, setMessageEditBusy] = useState(false);
  const [messageState, setMessageState] = useState<"idle" | "loading" | "ready" | "error">(
    "idle",
  );
  const [messageError, setMessageError] = useState<string | null>(null);
  const [loadedSessionId, setLoadedSessionId] = useState<string | null>(null);
  const [recentMode, setRecentMode] = useState(false);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [transcriptEof, setTranscriptEof] = useState(true);
  const [invalidLines, setInvalidLines] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [earlierOffset, setEarlierOffset] = useState<number | null>(null);
  const [hasEarlier, setHasEarlier] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [transcriptBottomSignal, setTranscriptBottomSignal] = useState(0);
  const [initialComposerDrafts] = useState<Record<string, string>>(() =>
    loadStringMap(DRAFTS_KEY),
  );
  const composerDraftsRef = useRef(initialComposerDrafts);
  const draftPersistTimerRef = useRef<number | null>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const setComposerDraft = useCallback(
    (sessionId: string, value: string) => {
      const next = { ...composerDraftsRef.current };
      if (value) next[sessionId] = value;
      else delete next[sessionId];
      composerDraftsRef.current = next;
      if (draftPersistTimerRef.current !== null) {
        window.clearTimeout(draftPersistTimerRef.current);
      }
      draftPersistTimerRef.current = window.setTimeout(() => {
        draftPersistTimerRef.current = null;
        setStored(DRAFTS_KEY, JSON.stringify(composerDraftsRef.current));
      }, 250);
    },
    [],
  );
  const [composerAttachments, setComposerAttachments] = useState<
    Record<string, ComposerAttachment[]>
  >({});
  const [queuedPrompts, setQueuedPrompts] = useState<
    Record<string, QueuedPrompt[]>
  >(loadQueuedPrompts);
  const [queuePaused, setQueuePaused] = useState(() =>
    Object.values(queuedPrompts).some((prompts) => prompts.length > 0),
  );
  const [queuePanelOpen, setQueuePanelOpen] = useState(false);
  const [queueChipExit, setQueueChipExit] = useState<{
    sessionId: string;
    count: number;
  } | null>(null);
  const queueChipExitTimerRef = useRef<number | null>(null);
  const queueCountRef = useRef<{ sessionId: string | null; count: number }>({
    sessionId: null,
    count: 0,
  });
  const [queueDragIndex, setQueueDragIndex] = useState<number | null>(null);
  const pendingSteersRef = useRef<Record<string, QueuedPrompt[]>>({});
  const sdkEventHandlerRef = useRef<(payload: SdkEventPayload) => void>(
    () => undefined,
  );
  const [runModel, setRunModel] = useState(
    () => loadStringMap(RUN_SETTINGS_KEY).model || "",
  );
  const [runPermissionMode, setRunPermissionMode] = useState(() => {
    // One-time migration: the app used to default to "default" approval,
    // which prompts for nearly every Bash command. Move users who never
    // explicitly changed the mode to Claude Code's classifier-backed "auto"
    // mode. The version marker keeps an explicit later choice intact.
    const stored = loadStringMap(RUN_SETTINGS_KEY);
    try {
      if (!localStorage.getItem(PERMISSION_AUTO_DEFAULT_KEY)) {
        localStorage.setItem(PERMISSION_AUTO_DEFAULT_KEY, "1");
        if (!stored.permissionMode || stored.permissionMode === "default") {
          localStorage.setItem(
            RUN_SETTINGS_KEY,
            JSON.stringify({ ...stored, permissionMode: "auto" }),
          );
          return "auto";
        }
      }
    } catch {
      // localStorage may be unavailable; use the stored value as-is.
    }
    return stored.permissionMode || "auto";
  });
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [slashQueryActive, setSlashQueryActive] = useState(false);
  const slashCommandCacheRef = useRef<Record<string, SlashCommandInfo[]>>({});
  const slashCommandFetchRef = useRef<string | null>(null);
  const [nativeSessions, setNativeSessions] = useState<Record<string, string>>(
    loadNativeSessions,
  );
  const [nativeStatuses, setNativeStatuses] = useState<
    Record<string, TerminalProcessStatus>
  >({});
  const [externalSessions, setExternalSessions] = useState<
    Record<string, ExternalSessionClaim>
  >({});
  const externalSeenRef = useRef<
    Record<string, { seenLive: boolean; lastSeenAt: number }>
  >({});
  const [pendingNativeClose, setPendingNativeClose] = useState<string | null>(
    null,
  );
  const [nativeRestoreCandidates, setNativeRestoreCandidates] = useState<
    Record<string, string>
  >(() => (isReloadNavigation() ? {} : loadLastNativeSessions()));
  const nativeSessionsRef = useRef<Record<string, string>>(nativeSessions);
  const nativeActivityRef = useRef<Record<string, number>>({});
  const nativeSubmitAtRef = useRef<Record<string, number>>({});
  const [sessionModes, setSessionModes] = useState<
    Record<string, InteractionMode>
  >({});
  const sessionModesRef = useRef(sessionModes);
  sessionModesRef.current = sessionModes;
  const [sessionModesLoaded, setSessionModesLoaded] = useState(false);
  const [draftSessions, setDraftSessions] = useState<SessionSummary[]>([]);
  const draftSessionsRef = useRef(draftSessions);
  draftSessionsRef.current = draftSessions;
  const [newSessionMode, setNewSessionMode] = useState<InteractionMode>(() => {
    const stored = localStorage.getItem(NEW_SESSION_MODE_KEY);
    return stored === "native" ? "native" : "structured";
  });
  const [modeChoiceSessionId, setModeChoiceSessionId] = useState<string | null>(
    null,
  );
  const [modeChoiceDraft, setModeChoiceDraft] =
    useState<InteractionMode>("structured");
  const [modeChoiceDismissedFor, setModeChoiceDismissedFor] = useState<
    string | null
  >(null);
  const [modeChoiceBusy, setModeChoiceBusy] = useState(false);
  const nativeAutoOpenBlockedRef = useRef<Set<string>>(new Set());
  const nativeAutoAttemptedRef = useRef<Set<string>>(new Set());
  const [modeEntering, setModeEntering] = useState(false);
  const nativeStopPromisesRef = useRef<Record<string, Promise<void>>>({});
  const modeEnterTimerRef = useRef<number | null>(null);
  const beginModeEnter = useCallback(() => {
    if (preferences.reduceMotion) return;
    if (modeEnterTimerRef.current) {
      window.clearTimeout(modeEnterTimerRef.current);
    }
    setModeEntering(true);
    modeEnterTimerRef.current = window.setTimeout(() => {
      modeEnterTimerRef.current = null;
      setModeEntering(false);
    }, 220);
  }, [preferences.reduceMotion]);
  const nativeRestoreCandidatesRef = useRef<Record<string, string>>(
    nativeRestoreCandidates,
  );
  nativeRestoreCandidatesRef.current = nativeRestoreCandidates;
  const persistentRestoreAttemptedRef = useRef(false);
  const [expandedTasks, setExpandedTasks] = useState<Set<string>>(() => new Set());
  const [permissionRules, setPermissionRules] = useState<PermissionRule[]>(() =>
    loadJsonArray<PermissionRule>(PERMISSION_RULES_KEY)
      .map(normalizeStoredPermissionRule)
      .filter((rule): rule is PermissionRule => rule !== null),
  );
  const [permissionAudit, setPermissionAudit] = useState<PermissionAuditEntry[]>(
    () => loadJsonArray<PermissionAuditEntry>(PERMISSION_AUDIT_KEY),
  );
  const [liveRuns, setLiveRuns] = useState<Record<string, LiveRun>>(
    loadInterruptedRuns,
  );
  const [runHistory, setRunHistory] = useState<RunHistoryEntry[]>(loadRunHistory);
  const liveRunsRef = useRef<Record<string, LiveRun>>(liveRuns);
  const runHistoryRef = useRef<RunHistoryEntry[]>(runHistory);
  // Local writer lease for a session. It covers the grey area between "UI
  // decided to start" and "sidecar/PTY actually started"; the backend still
  // has its own protection against two concurrent SDK hosts.
  const sessionClaimsRef = useRef<Map<string, SessionClaim>>(new Map());
  const allViewsRef = useRef<SessionView[]>([]);
  const liveRunActivityRef = useRef<Record<string, number>>({});
  const [permissionQueue, setPermissionQueue] = useState<PermissionRequest[]>([]);
  const permissionQueueRef = useRef<PermissionRequest[]>([]);
  const autoRecoverAttemptsRef = useRef<Record<string, number>>({});
  const startupRecoveryDoneRef = useRef(false);
  const startupPermissionNoticeRef = useRef(false);
  const suppressSidecarExitRef = useRef(false);
  const queuedPromptsRef = useRef<Record<string, QueuedPrompt[]>>({});
  const queueActivityRef = useRef<Set<string>>(new Set());
  const notifiedWaitingRef = useRef<Set<string>>(new Set());
  const menuActionRef = useRef<(action: string) => void>(() => undefined);
  const [permissionBusy, setPermissionBusy] = useState(false);
  const [permissionScope, setPermissionScope] = useState<"project" | "global">(
    "project",
  );
  const [planFeedback, setPlanFeedback] = useState("");
  const [selectedPermissionHunks, setSelectedPermissionHunks] = useState<
    Set<number> | null
  >(null);
  const [permissionSecondsLeft, setPermissionSecondsLeft] = useState(0);
  const permissionDialogRef = useRef<HTMLDivElement>(null);
  const permissionTimeoutRef = useRef<string | null>(null);
  const [indexState, setIndexState] = useState<"idle" | "loading" | "ready" | "error">(
    "idle",
  );
  const [indexProgress, setIndexProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [query, setQuery] = useState("");
  const [searchNonce, setSearchNonce] = useState(0);
  const [storedFilters] = useState(loadFilters);
  const [filter, setFilter] = useState<SessionFilter>(
    () => (storedFilters.filter as SessionFilter) || "all",
  );
  const [sort, setSort] = useState<SessionSort>(
    () => (storedFilters.sort as SessionSort) || "recent",
  );
  const [tagFilter, setTagFilter] = useState(() => storedFilters.tagFilter || "");
  const [modelFilter, setModelFilter] = useState(
    () => storedFilters.modelFilter || "",
  );
  const [dateFilter, setDateFilter] = useState<DateFilter>(
    () => (storedFilters.dateFilter as DateFilter) || "all",
  );
  const [starred, setStarred] = useState<Set<string>>(() => loadIdSet(STARRED_KEY));
  const [archived, setArchived] = useState<Set<string>>(() => loadIdSet(ARCHIVED_KEY));
  const [projectConfigs, setProjectConfigs] = useState<
    Record<string, ProjectRunConfig>
  >(loadProjectRunConfigs);
  const projectConfigsRef = useRef(projectConfigs);
  projectConfigsRef.current = projectConfigs;
  const [promptTemplates, setPromptTemplates] = useState<PromptTemplate[]>(() =>
    loadJsonArray<PromptTemplate>(PROMPT_TEMPLATES_KEY),
  );
  const [promptPickerOpen, setPromptPickerOpen] = useState(false);
  const [promptPickerQuery, setPromptPickerQuery] = useState("");
  const [tagSelected, setTagSelected] = useState<string | null>(null);
  const [settingsSection, setSettingsSection] = useState<SectionId>("general");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [branchTreeOpen, setBranchTreeOpen] = useState(false);
  const [branchLinks, setBranchLinks] = useState<SessionBranchLink[]>([]);
  const [zen, setZen] = useState(false);
  const [modal, setModal] = useState<TagModal>(null);
  const [modalValue, setModalValue] = useState("");
  const [modalColor, setModalColor] = useState<string>("t0");
  const [mergeTargetId, setMergeTargetId] = useState("");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [env, setEnv] = useState<EnvironmentInfo | null>(null);
  const [dependencyStatus, setDependencyStatus] =
    useState<DependencyStatus | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsInfo | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(
    () => !hasStored(ONBOARDING_KEY),
  );
  const onboardingWasSeenRef = useRef(!onboardingOpen);
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpTopic, setHelpTopic] = useState<HelpTopic>("quickstart");
  const [tourOpen, setTourOpen] = useState(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [checklist, setChecklist] = useState<ChecklistState>(loadChecklistState);
  const [permissionTipSeen, setPermissionTipSeen] = useState(() =>
    hasStored(PERMISSION_TIP_KEY),
  );
  const [depBannerDismissed, setDepBannerDismissed] = useState(false);
  const [sessionMenu, setSessionMenu] = useState<SessionMenu>(null);
  const [tabMenu, setTabMenu] = useState<TabMenu>(null);
  const [pendingDeleteSession, setPendingDeleteSession] = useState<string | null>(null);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchDeleteBusy, setBatchDeleteBusy] = useState(false);
  const [rewindPreview, setRewindPreview] = useState<{
    messageId: string;
    filesChanged: string[];
    insertions: number;
    deletions: number;
  } | null>(null);
  const [rewindBusy, setRewindBusy] = useState(false);
  const [deletingSession, setDeletingSession] = useState(false);
  const [tagPickerSession, setTagPickerSession] = useState<string | null>(null);
  const [tagPickerValue, setTagPickerValue] = useState("");
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [compactSidebarOpen, setCompactSidebarOpen] = useState(false);
  const [compactInspectorOpen, setCompactInspectorOpen] = useState(false);
  const [compactInspectorClosing, setCompactInspectorClosing] = useState(false);
  const inspectorCloseTimerRef = useRef<number | null>(null);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [runCenterOpen, setRunCenterOpen] = useState(false);
  const [runFilter, setRunFilter] = useState<
    "all" | "active" | "error" | "interrupted"
  >("all");
  const [sdkUsage, setSdkUsage] = useState<SdkContextUsage | null>(null);
  const [sdkModels, setSdkModels] = useState<SdkModelInfo[]>([]);
  const [sdkModelDraft, setSdkModelDraft] = useState("");
  const [sdkEffort, setSdkEffort] = useState("");
  const [sdkThinking, setSdkThinking] = useState("");
  const [sdkControlBusy, setSdkControlBusy] = useState(false);
  const [sdkControlNotice, setSdkControlNotice] = useState<string | null>(null);
  const [sdkControlNonce, setSdkControlNonce] = useState(0);
  const [sdkStateStale, setSdkStateStale] = useState(false);
  const [sdkCachedAt, setSdkCachedAt] = useState<number | null>(null);
  const [transcriptSearchOpen, setTranscriptSearchOpen] = useState(false);
  const [transcriptSearchQuery, setTranscriptSearchQuery] = useState("");
  const [transcriptSearchIndex, setTranscriptSearchIndex] = useState(0);
  const [transcriptFocus, setTranscriptFocus] = useState<{
    messageId: string;
    nonce: number;
  } | null>(null);
  const transcriptFocusNonceRef = useRef(0);
  const [runCenterNow, setRunCenterNow] = useState(() => Date.now());
  const [subagentView, setSubagentView] = useState<SubagentViewData | null>(
    null,
  );
  const [subagentHistory, setSubagentHistory] = useState<SubagentViewData[]>(
    [],
  );
  const [newSessionDir, setNewSessionDir] = useState("");
  const [newSessionTitle, setNewSessionTitle] = useState("");
  const [newSessionModel, setNewSessionModel] = useState("");
  const [newSessionBusy, setNewSessionBusy] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1",
  );
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const stored = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    return Number.isFinite(stored) && stored >= 220 ? stored : 280;
  });

  const bootedRef = useRef(false);
  const messageRequest = useRef(0);
  const toastId = useRef(0);
  // Geometry to restore when a zoomed (double-click maximized) window is
  // unzoomed. We manage this ourselves instead of using the native zoom state:
  // borderless windows report an unreliable zoom state after leaving
  // fullscreen, which could otherwise leave the window stuck at screen size.
  const windowZoomRef = useRef<{
    width: number;
    height: number;
    x: number;
    y: number;
  } | null>(null);
  // Timestamp of the last click that restored a zoomed window, so the second
  // click of that same double-click does not immediately maximize it again.
  const windowZoomRestoredAtRef = useRef(0);
  const viewScrollRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<SessionView | null>(null);
  const viewRef = useRef<View>(view);
  const previousViewRef = useRef<View>(view);
  const sessionScrollRef = useRef<{
    sessionId: string | null;
    top: number;
    atBottom: boolean;
  } | null>(null);
  const recentModeRef = useRef(false);
  const loadMessagesRef = useRef<
    (sessionId: string, recent: boolean, background?: boolean) => void
  >(() => undefined);
  const loadTailUpdateRef = useRef<(sessionId: string) => void>(() => undefined);
  const tailOffsetRef = useRef<number | null>(null);
  const tailUpdateInFlightRef = useRef(false);
  const lastIndexRefreshAtRef = useRef(0);
  const indexRefreshPromiseRef = useRef<Promise<SessionSummary[] | null> | null>(null);
  const indexRefreshQueuedRef = useRef(false);
  const refreshIndexRef = useRef<
    ((quiet?: boolean) => Promise<SessionSummary[] | null>) | null
  >(null);
  const searchIndexRunRef = useRef<Promise<unknown> | null>(null);
  const searchIndexFailedRef = useRef(false);
  const searchIndexRefreshTimerRef = useRef<number | null>(null);
  const nativeIndexRefreshTimerRef = useRef<number | null>(null);
  const lastLiveRefreshAtRef = useRef(0);
  const messageJumpAttempt = useRef<string | null>(null);

  const isNarrow = viewportWidth <= 920;
  const isCompactInspector = viewportWidth <= 1299;
  const inspectorOpen = isCompactInspector ? compactInspectorOpen : preferences.showInspector;
  const sidebarVisible = isNarrow ? compactSidebarOpen : !sidebarCollapsed;
  const loadedVersion = diagnostics?.appVersion || env?.claudeVersion || "";
  const appVersion = loadedVersion || "0.1.0";

  const updateScrollState = useCallback(() => {
    const container = viewScrollRef.current;
    if (!container) {
      setAtBottom(true);
      return;
    }
    const atBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight < 40;
    setAtBottom(atBottom);
    if (
      container.classList.contains("sessions-scroll") &&
      previousViewRef.current === "sessions"
    ) {
      sessionScrollRef.current = {
        sessionId: selectedRef.current?.id ?? null,
        top: container.scrollTop,
        atBottom,
      };
    }
  }, []);

  const updateChecklist = useCallback(
    (updater: (current: ChecklistState) => ChecklistState) => {
      setChecklist((current) => {
        const next = updater(current);
        return next === current ? current : next;
      });
    },
    [],
  );

  const markChecklist = useCallback(
    (id: ChecklistItemId) => {
      updateChecklist((current) =>
        current.done[id]
          ? current
          : { ...current, done: { ...current.done, [id]: true } },
      );
    },
    [updateChecklist],
  );

  const dismissPermissionTip = useCallback(() => {
    setPermissionTipSeen(true);
    setStored(PERMISSION_TIP_KEY, "1");
  }, []);

  const markOnboardingComplete = useCallback(() => {
    if (!hasStored(ONBOARDING_KEY)) {
      setStored(
        ONBOARDING_KEY,
        JSON.stringify({ version: appVersion, completedAt: Date.now() }),
      );
    }
    setStored(WHATS_NEW_KEY, appVersion);
    setOnboardingOpen(false);
  }, [appVersion]);

  const closeWhatsNew = useCallback(() => {
    if (loadedVersion) setStored(WHATS_NEW_KEY, loadedVersion);
    setWhatsNewOpen(false);
  }, [loadedVersion]);

  const openHelp = useCallback((topic: HelpTopic = "quickstart") => {
    setHelpTopic(topic);
    setHelpOpen(true);
  }, []);

  const startTour = useCallback(() => {
    setHelpOpen(false);
    setOnboardingOpen(false);
    setView("sessions");
    if (isNarrow) setCompactSidebarOpen(true);
    else setSidebarCollapsed(false);
    setTourOpen(true);
  }, [isNarrow]);

  const replayOnboarding = useCallback(() => {
    setHelpOpen(false);
    setTourOpen(false);
    setWhatsNewOpen(false);
    setOnboardingOpen(true);
  }, []);

  const resetChecklist = useCallback(() => {
    setChecklist(createChecklistState());
  }, []);

  const focusSessionSearch = useCallback(() => {
    setView("sessions");
    if (isNarrow) setCompactSidebarOpen(true);
    else setSidebarCollapsed(false);
    window.setTimeout(() => document.getElementById("searchInput")?.focus(), 20);
  }, [isNarrow]);

  const refreshEnvironment = useCallback(async () => {
    const results = await Promise.allSettled([
      invoke<EnvironmentInfo>("environment_info"),
      invoke<DependencyStatus>("dependency_status"),
      invoke<DiagnosticsInfo>("diagnostics_info"),
    ]);
    if (results[0].status === "fulfilled") setEnv(results[0].value);
    if (results[1].status === "fulfilled") {
      setDependencyStatus(results[1].value);
      setDepBannerDismissed(false);
    }
    if (results[2].status === "fulfilled") setDiagnostics(results[2].value);
  }, []);

  const onboardingEnvironment: OnboardingEnvironment = useMemo(
    () => ({
      env,
      diagnostics,
      status: dependencyStatus,
      sessionCount: allSessions.length,
      loading: !env && !diagnostics && !dependencyStatus,
    }),
    [allSessions.length, dependencyStatus, diagnostics, env],
  );

  useEffect(() => {
    setStored(CHECKLIST_KEY, JSON.stringify(checklist));
  }, [checklist]);

  useEffect(() => {
    setStored(NEW_SESSION_MODE_KEY, newSessionMode);
  }, [newSessionMode]);

  useEffect(() => {
    if (!newSessionOpen) return;
    const project = newSessionDir
      .split("/")
      .filter(Boolean)
      .pop();
    if (!project) return;
    const config = projectConfigs[project];
    if (!config) return;
    if (config.sessionMode) setNewSessionMode(config.sessionMode);
    setNewSessionModel(config.model || "");
  }, [newSessionDir, newSessionOpen, projectConfigs]);

  const reloadSessionModes = useCallback(() => {
    void invoke<Record<string, string>>("get_session_modes")
      .then((modes) => {
        if (!modes) return;
        const valid: Record<string, InteractionMode> = {};
        for (const [sessionId, mode] of Object.entries(modes)) {
          if (mode === "structured" || mode === "native") {
            valid[sessionId] = mode;
          }
        }
        setSessionModes((current) => {
          const next = { ...current, ...valid };
          sessionModesRef.current = next;
          return next;
        });
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen("session-modes://changed", () => reloadSessionModes())
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [reloadSessionModes]);

  useEffect(() => {
    let cancelled = false;
    void invoke<Record<string, string>>("get_session_modes")
      .then((modes) => {
        if (cancelled || !modes) return;
        const valid: Record<string, InteractionMode> = {};
        for (const [sessionId, mode] of Object.entries(modes)) {
          if (mode === "structured" || mode === "native") {
            valid[sessionId] = mode;
          }
        }
        setSessionModes((current) => {
          const next = { ...current, ...valid };
          sessionModesRef.current = next;
          return next;
        });
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setSessionModesLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const persistSessionMode = useCallback(
    async (sessionId: string, mode: InteractionMode) => {
      await invoke("set_session_mode", { sessionId, mode });
      const next = { ...sessionModesRef.current, [sessionId]: mode };
      sessionModesRef.current = next;
      setSessionModes(next);
    },
    [],
  );

  const addToast = useCallback((message: string, type: "ok" | "warn" = "ok") => {
    const id = ++toastId.current;
    setToasts((current) => [...current, { id, message, type }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, 3200);
  }, []);

  const setPref = useCallback((key: keyof Preferences, value: string | boolean | number) => {
    setPreferences((current) => ({ ...current, [key]: value }));
  }, []);

  // The secondary views are route-split. Warm their chunks while the app is
  // idle (and on rail hover/focus) so the first switch does not pay dynamic
  // import + parse time.
  const preloadView = useCallback((target: View) => {
    if (target === "insights") void import("./components/InsightsView");
    else if (target === "tags") void import("./components/TagsView");
    else if (target === "settings") void import("./components/SettingsView");
  }, []);

  const toggleWindowSize = useCallback(() => {
    if (performance.now() - windowZoomRestoredAtRef.current < 400) {
      windowZoomRestoredAtRef.current = 0;
      return;
    }
    const win = getCurrentWindow();
    const saved = windowZoomRef.current;
    if (saved) {
      windowZoomRef.current = null;
      void win
        .setSize(new LogicalSize(saved.width, saved.height))
        .then(() => win.setPosition(new LogicalPosition(saved.x, saved.y)))
        .catch(() => undefined);
      return;
    }
    void (async () => {
      const scale = await win.scaleFactor();
      const size = (await win.innerSize()).toLogical(scale);
      const position = (await win.outerPosition()).toLogical(scale);
      // Tauri's monitor work area on macOS includes the Dock, so use the
      // WebView's screen metrics, which exclude both the menu bar and Dock.
      const screenInfo = window.screen as Screen & {
        availLeft?: number;
        availTop?: number;
      };
      const area = {
        x: screenInfo.availLeft ?? 0,
        y: screenInfo.availTop ?? 0,
        width: window.screen.availWidth,
        height: window.screen.availHeight,
      };
      if (!area.width || !area.height) return;
      windowZoomRef.current = {
        width: size.width,
        height: size.height,
        x: position.x,
        y: position.y,
      };
      await win.setSize(new LogicalSize(area.width, area.height));
      await win.setPosition(new LogicalPosition(area.x, area.y));
    })().catch(() => {
      windowZoomRef.current = null;
    });
  }, []);

  const beginWindowDrag = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement;
      if (
        target.closest(
          "button, input, textarea, select, a, [role='button'], .palette-trigger",
        )
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.detail === 2) {
        toggleWindowSize();
        return;
      }
      // Do not depend on Tauri's injected drag-region listener: CSP and
      // WebView initialization differences can leave it inactive.
      const win = getCurrentWindow();
      const zoomed = windowZoomRef.current;
      if (zoomed) {
        // Restoring a zoomed window on a plain click would be surprising, so
        // wait until the pointer actually starts moving. The next press then
        // drags the restored window normally.
        const startX = event.clientX;
        const startY = event.clientY;
        const cleanup = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          window.removeEventListener("blur", onUp);
        };
        const onUp = () => cleanup();
        const onMove = (move: MouseEvent) => {
          if (
            Math.abs(move.clientX - startX) < 6 &&
            Math.abs(move.clientY - startY) < 6
          ) {
            return;
          }
          cleanup();
          windowZoomRef.current = null;
          windowZoomRestoredAtRef.current = performance.now();
          void win
            .setSize(new LogicalSize(zoomed.width, zoomed.height))
            .then(() => win.setPosition(new LogicalPosition(zoomed.x, zoomed.y)))
            .catch(() => undefined);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        window.addEventListener("blur", onUp);
        return;
      }
      void win.startDragging().catch(() => undefined);
    },
    [toggleWindowSize],
  );

  const beginWindowResize = useCallback(
    (edge: WindowResizeEdge, event: ReactMouseEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const win = getCurrentWindow();
      const startX = event.screenX;
      const startY = event.screenY;
      let latestX = startX;
      let latestY = startY;
      let frame = 0;
      let disposed = false;
      let geometry: {
        width: number;
        height: number;
        x: number;
        y: number;
      } | null = null;

      const apply = () => {
        frame = 0;
        if (disposed || !geometry) return;
        const dx = latestX - startX;
        const dy = latestY - startY;
        let width = geometry.width;
        let height = geometry.height;
        let x = geometry.x;
        let y = geometry.y;
        if (edge.includes("e")) width += dx;
        if (edge.includes("s")) height += dy;
        if (edge.includes("w")) {
          width -= dx;
          x += dx;
        }
        if (edge.includes("n")) {
          height -= dy;
          y += dy;
        }
        const nextWidth = Math.max(720, width);
        const nextHeight = Math.max(560, height);
        if (edge.includes("w")) x += width - nextWidth;
        if (edge.includes("n")) y += height - nextHeight;
        void win.setSize(new LogicalSize(nextWidth, nextHeight));
        void win.setPosition(new LogicalPosition(x, y));
      };

      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(apply);
      };
      const onMove = (move: MouseEvent) => {
        latestX = move.screenX;
        latestY = move.screenY;
        schedule();
      };
      const cleanup = () => {
        disposed = true;
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", onUp);
        if (frame) cancelAnimationFrame(frame);
      };
      const onUp = () => {
        if (!disposed) apply();
        cleanup();
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("blur", onUp);
      void Promise.all([win.scaleFactor(), win.innerSize(), win.outerPosition()])
        .then(([scale, size, position]) => {
          if (disposed) return;
          const logicalSize = size.toLogical(scale);
          const logicalPosition = position.toLogical(scale);
          geometry = {
            width: logicalSize.width,
            height: logicalSize.height,
            x: logicalPosition.x,
            y: logicalPosition.y,
          };
          schedule();
        })
        .catch(() => cleanup());
    },
    [],
  );

  const toggleAppFullscreen = useCallback(() => {
    void invoke<boolean>("toggle_fullscreen").catch((cause) => {
      addToast(String(cause), "warn");
    });
  }, [addToast]);

  const cancelInspectorClose = useCallback(() => {
    if (inspectorCloseTimerRef.current) {
      window.clearTimeout(inspectorCloseTimerRef.current);
      inspectorCloseTimerRef.current = null;
    }
    setCompactInspectorClosing(false);
  }, []);

  const closeCompactInspector = useCallback(() => {
    if (!compactInspectorOpen) return;
    if (preferences.reduceMotion) {
      setCompactInspectorOpen(false);
      setCompactInspectorClosing(false);
      return;
    }
    if (compactInspectorClosing) return;
    setCompactInspectorClosing(true);
    if (inspectorCloseTimerRef.current) {
      window.clearTimeout(inspectorCloseTimerRef.current);
    }
    inspectorCloseTimerRef.current = window.setTimeout(() => {
      inspectorCloseTimerRef.current = null;
      setCompactInspectorOpen(false);
      setCompactInspectorClosing(false);
    }, 180);
  }, [compactInspectorClosing, compactInspectorOpen, preferences.reduceMotion]);

  const toggleInspector = useCallback(() => {
    if (isCompactInspector) {
      setCompactSidebarOpen(false);
      if (compactInspectorClosing) {
        cancelInspectorClose();
        setCompactInspectorOpen(true);
      } else if (compactInspectorOpen) {
        closeCompactInspector();
      } else {
        setCompactInspectorOpen(true);
      }
    } else {
      setPref("showInspector", !preferences.showInspector);
    }
  }, [
    cancelInspectorClose,
    closeCompactInspector,
    compactInspectorClosing,
    compactInspectorOpen,
    isCompactInspector,
    preferences.showInspector,
    setPref,
  ]);

  const toggleSidebar = useCallback(() => {
    if (isNarrow) {
      if (compactInspectorOpen) closeCompactInspector();
      setCompactSidebarOpen((value) => !value);
    } else {
      setSidebarCollapsed((value) => !value);
    }
  }, [closeCompactInspector, compactInspectorOpen, isNarrow]);

  useEffect(() => {
    // Native zoom fires resize continuously. Only re-render when the
    // sidebar/inspector breakpoint actually changes; otherwise every frame
    // would reconcile the whole app during maximize/restore.
    const bucket = (width: number) =>
      width <= 920 ? 0 : width <= 1200 ? 1 : 2;
    let frame = 0;
    const update = () => {
      frame = 0;
      const width = window.innerWidth;
      setViewportWidth((previous) =>
        bucket(previous) === bucket(width) ? previous : width,
      );
    };
    const onResize = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    const container = document.querySelector<HTMLElement>(".tabs");
    const active = container?.querySelector<HTMLElement>(".tab.active");
    if (!container || !active) return;
    const left = active.offsetLeft;
    const right = left + active.offsetWidth;
    if (
      left < container.scrollLeft ||
      right > container.scrollLeft + container.clientWidth
    ) {
      container.scrollTo({
        left: Math.max(0, left - 8),
        behavior: preferences.reduceMotion ? "auto" : "smooth",
      });
    }
  }, [
    openedTabs.length,
    preferences.multiRowTabs,
    preferences.reduceMotion,
    selectedId,
  ]);

  useEffect(() => {
    if (!isNarrow) setCompactSidebarOpen(false);
    if (!isCompactInspector) {
      cancelInspectorClose();
      setCompactInspectorOpen(false);
    }
  }, [cancelInspectorClose, isCompactInspector, isNarrow]);

  useEffect(() => {
    cancelInspectorClose();
    setCompactSidebarOpen(false);
    setCompactInspectorOpen(false);
    setBranchTreeOpen(false);
    setTabMenu(null);
  }, [cancelInspectorClose, view]);

  useEffect(() => {
    return () => {
      if (inspectorCloseTimerRef.current) {
        window.clearTimeout(inspectorCloseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (isNarrow) setCompactSidebarOpen(false);
  }, [isNarrow, selectedId]);

  const copyText = useCallback(
    async (value: string, message = tr("ui.copied_to_clipboard")) => {
      try {
        await navigator.clipboard.writeText(value);
        addToast(message);
      } catch (cause) {
        addToast(String(cause), "warn");
      }
    },
    [addToast],
  );

  const applySessionList = useCallback(
    (list: SessionSummary[]) => {
      const indexed = new Set(list.map((session) => session.id));
      const drafts = draftSessionsRef.current.filter(
        (session) => !indexed.has(session.id),
      );
      draftSessionsRef.current = drafts;
      setDraftSessions(drafts);
      // Drafts stay visible until their first JSONL entry is indexed.
      const merged = [...drafts, ...list];
      setAllSessions(merged);
      const validIds = new Set(merged.map((session) => session.id));
      setSelectedId((previous) => {
        if (previous && validIds.has(previous)) return previous;
        if (preferences.restoreLast) {
          const stored = localStorage.getItem(LAST_KEY);
          if (stored && validIds.has(stored)) return stored;
        }
        return merged[0]?.id ?? null;
      });
      setOpenedTabs((previous) => {
        const valid = previous.filter((id) => validIds.has(id));
        if (valid.length) return valid;
        const stored = preferences.restoreLast ? localStorage.getItem(LAST_KEY) : null;
        const first =
          (stored && merged.find((session) => session.id === stored)?.id) ||
          merged[0]?.id;
        return first ? [first] : [];
      });
    },
    [preferences.restoreLast],
  );

  const refreshIndex = useCallback(
    (quiet = false): Promise<SessionSummary[] | null> => {
      // A scan can take several seconds on a multi-hundred-MB active JSONL.
      // File-watcher events kept starting a new refresh every few seconds,
      // stacking scans that all waited on the same index writer mutex; after
      // a long streaming session the backlog alone could pin a core and make
      // every UI command block. Share the in-flight scan instead, then run at
      // most one trailing scan if changes arrived while it was running.
      const inFlight = indexRefreshPromiseRef.current;
      if (inFlight) {
        indexRefreshQueuedRef.current = true;
        return inFlight;
      }
      const startedAt = performance.now();
      const promise = (async (): Promise<SessionSummary[] | null> => {
        if (!quiet) setIndexState("loading");
        try {
          const list = await invoke<SessionSummary[]>("refresh_index");
          applySessionList(list);
          setIndexState("ready");
          setIndexProgress(null);
          setSearchNonce((value) => value + 1);
          invoke("ui_ready", { sessionCount: list.length, source: "sqlite-fts5" }).catch(
            () => undefined,
          );
          return list;
        } catch (cause) {
          const message = String(cause);
          setIndexProgress(null);
          if (message.includes("index cancelled")) {
            setIndexState("idle");
            addToast(tr("ui.index_cancelled"));
            return null;
          }
          setIndexState("error");
          addToast(`${tr("ui.index_failed")}: ${message}`, "warn");
          return null;
        } finally {
          const elapsed = performance.now() - startedAt;
          indexRefreshPromiseRef.current = null;
          if (indexRefreshQueuedRef.current) {
            indexRefreshQueuedRef.current = false;
            // Give writes a chance to settle so the trailing scan indexes a
            // quiet file rather than starting another long tail read.
            const delay = Math.min(15_000, Math.max(2_000, elapsed));
            window.setTimeout(() => {
              void refreshIndexRef.current?.(true);
            }, delay);
          }
        }
      })();
      indexRefreshPromiseRef.current = promise;
      return promise;
    },
    [addToast, applySessionList],
  );
  refreshIndexRef.current = refreshIndex;

  const rebuildIndex = useCallback(async () => {
    setIndexState("loading");
    setIndexProgress(null);
    try {
      const list = await invoke<SessionSummary[]>("rebuild_index");
      applySessionList(list);
      setIndexState("ready");
      setSearchNonce((value) => value + 1);
      addToast(tr("ui.index_rebuilt"));
    } catch (cause) {
      setIndexState("error");
      addToast(`${tr("ui.failed_to_rebuild_index")}: ${String(cause)}`, "warn");
    }
  }, [addToast, applySessionList]);

  const clearMessageSearchIndex = useCallback(async () => {
    try {
      const status = await invoke<SearchIndexStatus>("clear_search_index");
      setSearchIndexStatus(status);
      // Do not immediately rebuild everything for the query that happened to
      // be open; the next query change starts a fresh lazy batch.
      setSearchIndexFailed(true);
      searchIndexFailedRef.current = true;
      setMessageHits([]);
      addToast(tr("ui.message_index_cleared"));
      await refreshIndex(true);
    } catch (cause) {
      addToast(`${tr("ui.message_index_failed")}: ${String(cause)}`, "warn");
    }
  }, [addToast, refreshIndex]);

  const refreshBranchLinks = useCallback(async () => {
    try {
      const links = await invoke<SessionBranchLink[]>("list_session_branches");
      setBranchLinks(links);
    } catch {
      // Older app builds or a deleted index may not have branch metadata yet.
    }
  }, []);

  const openBranchTree = useCallback(() => {
    setBranchTreeOpen(true);
    void refreshBranchLinks();
  }, [refreshBranchLinks]);

  const recordSessionBranch = useCallback(
    async (
      sessionId: string,
      parentId: string,
      sourceMessageId: string | null,
      kind: string,
      label: string | null,
    ) => {
      try {
        await invoke("record_session_branch", {
          sessionId,
          parentId,
          sourceMessageId,
          kind,
          label,
        });
        await refreshBranchLinks();
      } catch {
        // The fork itself is still usable even if local branch metadata fails.
      }
    },
    [refreshBranchLinks],
  );

  const backupIndex = async () => {
    try {
      const picked = await saveDialog({
        title: tr("ui.backup_index"),
        defaultPath: "claude-sessions-index.sqlite3",
        filters: [{ name: "SQLite", extensions: ["sqlite3", "sqlite", "db"] }],
      });
      if (typeof picked !== "string" || !picked.trim()) return;
      await invoke("backup_index", { target: picked });
      addToast(tr("ui.index_backed_up"));
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  const openAppLog = () => {
    void invoke("open_app_log").catch((cause) => addToast(String(cause), "warn"));
  };

  const openDataDir = () => {
    void invoke("open_app_data_dir").catch((cause) =>
      addToast(String(cause), "warn"),
    );
  };

  const toggleIgnoredProject = (project: string) => {
    setIgnoredProjects((current) => {
      const next = new Set(current);
      if (next.has(project)) {
        next.delete(project);
        addToast(tr("msg.project_visible_again", { project }));
      } else {
        next.add(project);
        addToast(tr("msg.project_ignored", { project }));
      }
      return next;
    });
  };

  const rescanProject = async (project: string) => {
    setIndexState("loading");
    setIndexProgress(null);
    try {
      const list = await invoke<SessionSummary[]>("rescan_project_index", {
        project,
      });
      applySessionList(list);
      setIndexState("ready");
      setSearchNonce((value) => value + 1);
      addToast(tr("msg.project_rescanned", { project }));
    } catch (cause) {
      setIndexState("error");
      addToast(String(cause), "warn");
    }
  };

  const reloadTagData = useCallback(async () => {
    try {
      const [nextTags, list] = await Promise.all([
        invoke<TagSummary[]>("list_tags"),
        invoke<SessionSummary[]>("list_sessions", { query: null }),
      ]);
      setTags(nextTags);
      applySessionList(list);
      setTagSelected((current) => {
        if (current && nextTags.some((tag) => tag.name === current)) return current;
        return nextTags[0]?.name ?? null;
      });
      setSearchNonce((value) => value + 1);
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  }, [addToast, applySessionList]);

  const liveMap = useMemo(
    () => new Map(liveSessions.map((session) => [session.sessionId, session])),
    [liveSessions],
  );

  const decorate = useCallback(
    (session: SessionSummary): SessionView => {
      const live = liveMap.get(session.id);
      const external = Boolean(externalSessions[session.id]);
      let status: SessionView["status"] = "ended";
      if (external) {
        status = "busy";
      } else if (live) {
        status =
          live.status === "busy" || live.status === "idle" || live.status === "waiting"
            ? live.status
            : "busy";
      }
      return {
        ...session,
        title: aliases[session.id]?.trim() || session.title,
        live,
        status,
        external,
        mode: sessionModes[session.id],
      };
    },
    [aliases, externalSessions, liveMap, sessionModes],
  );

  const allViewsUnfiltered = useMemo(
    () => allSessions.map(decorate),
    [allSessions, decorate],
  );
  const allViews = useMemo(
    () =>
      allViewsUnfiltered.filter(
        (session) => !ignoredProjects.has(session.project),
      ),
    [allViewsUnfiltered, ignoredProjects],
  );
  const updateLiveRun = useCallback(
    (runId: string, updater: (run: LiveRun) => LiveRun) => {
      setLiveRuns((current) => {
        const run = current[runId];
        if (!run) return current;
        const next = updater(run);
        return next === run ? current : { ...current, [runId]: next };
      });
    },
    [],
  );

  const releaseRunClaim = useCallback((runId: string) => {
    for (const [sessionId, claim] of sessionClaimsRef.current) {
      if (claim.runId === runId) {
        sessionClaimsRef.current.delete(sessionId);
      }
    }
  }, []);

  const claimExternalSession = useCallback((sessionId: string, cwd: string) => {
    sessionClaimsRef.current.set(sessionId, { mode: "external" });
    externalSeenRef.current[sessionId] = {
      seenLive: false,
      lastSeenAt: 0,
    };
    setExternalSessions((current) => ({
      ...current,
      [sessionId]: { cwd, startedAt: Date.now() },
    }));
  }, []);

  const releaseExternalSession = useCallback((sessionId: string) => {
    if (sessionClaimsRef.current.get(sessionId)?.mode === "external") {
      sessionClaimsRef.current.delete(sessionId);
    }
    delete externalSeenRef.current[sessionId];
    setExternalSessions((current) => {
      if (!(sessionId in current)) return current;
      const next = { ...current };
      delete next[sessionId];
      return next;
    });
  }, []);

  const updateRunHistory = useCallback(
    (runId: string, updater: (entry: RunHistoryEntry) => RunHistoryEntry) => {
      setRunHistory((current) => {
        let changed = false;
        const next = current.map((entry) => {
          if (entry.runId !== runId) return entry;
          const updated = updater(entry);
          if (updated !== entry) changed = true;
          return updated;
        });
        return changed ? next : current;
      });
    },
    [],
  );

  // Deltas are coalesced per run and written to a tiny external store. Keeping
  // streaming text out of React state avoids reconciling the whole app shell
  // at streaming rate; only the live assistant body and the scroll follower
  // subscribe. Flushing on animation frames keeps text arrival aligned with
  // painting instead of landing in off-frame 33ms bursts.
  const liveDeltaBufferRef = useRef<
    Record<string, { text: string; thinking: string }>
  >({});
  const liveDeltaFrameRef = useRef<number | null>(null);
  const liveDeltaTimeoutRef = useRef<number | null>(null);
  const livePersistTimerRef = useRef<number | null>(null);
  const firstTokenRunsRef = useRef<Set<string>>(new Set());
  const liveStreamedRunsRef = useRef<Set<string>>(new Set());

  const scheduleLivePersist = useCallback(() => {
    if (livePersistTimerRef.current !== null) return;
    livePersistTimerRef.current = window.setTimeout(() => {
      livePersistTimerRef.current = null;
      persistActiveRuns(liveRunsRef.current);
    }, 1500);
  }, []);

  const flushLiveDeltas = useCallback(() => {
    if (liveDeltaFrameRef.current !== null) {
      window.cancelAnimationFrame(liveDeltaFrameRef.current);
      liveDeltaFrameRef.current = null;
    }
    if (liveDeltaTimeoutRef.current !== null) {
      window.clearTimeout(liveDeltaTimeoutRef.current);
      liveDeltaTimeoutRef.current = null;
    }
    const buffered = liveDeltaBufferRef.current;
    liveDeltaBufferRef.current = {};
    for (const [runId, delta] of Object.entries(buffered)) {
      appendLiveText(runId, delta.text, delta.thinking);
    }
    if (Object.keys(buffered).length) scheduleLivePersist();
  }, [scheduleLivePersist]);

  const queueLiveDelta = useCallback(
    (runId: string, text: string, thinking: string) => {
      if (!text && !thinking) return;
      liveStreamedRunsRef.current.add(runId);
      const buffered = liveDeltaBufferRef.current[runId] || {
        text: "",
        thinking: "",
      };
      buffered.text += text;
      buffered.thinking += thinking;
      liveDeltaBufferRef.current[runId] = buffered;
      if (
        liveDeltaFrameRef.current === null &&
        liveDeltaTimeoutRef.current === null
      ) {
        if (document.visibilityState === "hidden") {
          // rAF is paused for hidden windows; keep recovery data flowing.
          liveDeltaTimeoutRef.current = window.setTimeout(() => {
            liveDeltaTimeoutRef.current = null;
            flushLiveDeltas();
          }, 100);
        } else {
          liveDeltaFrameRef.current = window.requestAnimationFrame(() => {
            liveDeltaFrameRef.current = null;
            flushLiveDeltas();
          });
        }
      }
    },
    [flushLiveDeltas],
  );

  const markFirstToken = useCallback(
    (runId: string) => {
      if (firstTokenRunsRef.current.has(runId)) return;
      firstTokenRunsRef.current.add(runId);
      const at = Date.now();
      updateLiveRun(runId, (run) =>
        run.firstTokenAt ? run : { ...run, firstTokenAt: at },
      );
      updateRunHistory(runId, (entry) =>
        entry.firstTokenAt ? entry : { ...entry, firstTokenAt: at },
      );
    },
    [updateLiveRun, updateRunHistory],
  );

  useEffect(() => {
    return () => {
      if (liveDeltaFrameRef.current !== null) {
        window.cancelAnimationFrame(liveDeltaFrameRef.current);
        liveDeltaFrameRef.current = null;
      }
      if (liveDeltaTimeoutRef.current !== null) {
        window.clearTimeout(liveDeltaTimeoutRef.current);
        liveDeltaTimeoutRef.current = null;
      }
      if (livePersistTimerRef.current !== null) {
        window.clearTimeout(livePersistTimerRef.current);
        livePersistTimerRef.current = null;
      }
    };
  }, []);

  const selectedLiveRun = useMemo(() => {
    return (
      Object.values(liveRuns)
        .filter((run) => run.sessionId === selectedId)
        .sort((left, right) => right.startedAt - left.startedAt)[0] || null
    );
  }, [liveRuns, selectedId]);

  const activeRunForSelected = useMemo(
    () =>
      Object.values(liveRuns).find(
        (run) =>
          run.sessionId === selectedId &&
          (run.status === "running" || run.status === "stopping"),
      ) || null,
    [liveRuns, selectedId],
  );
  const selectedQueue = selectedId ? queuedPrompts[selectedId] || [] : [];

  useLayoutEffect(() => {
    const previous = queueCountRef.current;
    queueCountRef.current = { sessionId: selectedId, count: selectedQueue.length };
    if (queueChipExitTimerRef.current) {
      window.clearTimeout(queueChipExitTimerRef.current);
      queueChipExitTimerRef.current = null;
    }
    if (
      selectedId &&
      previous.sessionId === selectedId &&
      previous.count > 0 &&
      selectedQueue.length === 0 &&
      !preferences.reduceMotion
    ) {
      setQueueChipExit({ sessionId: selectedId, count: previous.count });
      queueChipExitTimerRef.current = window.setTimeout(() => {
        queueChipExitTimerRef.current = null;
        setQueueChipExit(null);
      }, 160);
    } else if (selectedQueue.length > 0) {
      setQueueChipExit(null);
    } else if (previous.sessionId !== selectedId) {
      setQueueChipExit(null);
    }
  }, [preferences.reduceMotion, selectedId, selectedQueue.length]);

  useEffect(() => {
    return () => {
      if (queueChipExitTimerRef.current) {
        window.clearTimeout(queueChipExitTimerRef.current);
      }
    };
  }, []);

  const selectedAttachments = selectedId
    ? composerAttachments[selectedId] || []
    : [];
  const addComposerAttachment = (attachment: ComposerAttachment) => {
    if (!selectedId) return;
    setComposerAttachments((current) => {
      const existing = current[selectedId] || [];
      if (existing.some((item) => item.path === attachment.path)) return current;
      return { ...current, [selectedId]: [...existing, attachment] };
    });
  };
  const removeComposerAttachment = (id: string) => {
    if (!selectedId) return;
    setComposerAttachments((current) => ({
      ...current,
      [selectedId]: (current[selectedId] || []).filter((item) => item.id !== id),
    }));
  };

  const displayMessageHits = useMemo(
    () =>
      messageHits
        .filter((hit) => !ignoredProjects.has(hit.project))
        .map((hit) => ({
          ...hit,
          sessionTitle: aliases[hit.sessionId]?.trim() || hit.sessionTitle,
        })),
    [aliases, ignoredProjects, messageHits],
  );
  const sidebarSessions = useMemo(() => {
    const search = query.trim().toLowerCase();
    const visible = (session: SessionSummary) =>
      !ignoredProjects.has(session.project);
    if (!search) return allSessions.filter(visible).map(decorate);
    const merged = new Map(
      searchResults
        .filter(visible)
        .map((session) => [session.id, session]),
    );
    for (const session of allSessions) {
      if (!visible(session)) continue;
      const alias = aliases[session.id];
      if (alias && alias.toLowerCase().includes(search)) {
        merged.set(session.id, session);
      }
    }
    return [...merged.values()].map(decorate);
  }, [aliases, allSessions, decorate, ignoredProjects, query, searchResults]);
  const selected = useMemo(
    () =>
      allViews.find((session) => session.id === selectedId) ||
      sidebarSessions.find((session) => session.id === selectedId) ||
      null,
    [allViews, selectedId, sidebarSessions],
  );
  const selectedMode = selected ? sessionModes[selected.id] : undefined;
  const selectedIsDraft = Boolean(
    selected && draftSessions.some((session) => session.id === selected.id),
  );
  const nativeActiveForSelected = Boolean(
    selectedId &&
      view === "sessions" &&
      sessionModes[selectedId] === "native",
  );
  const selectedProjectConfig = selected
    ? projectConfigs[selected.project]
    : undefined;
  const composerModelValue = selectedProjectConfig
    ? selectedProjectConfig.model || ""
    : runModel;
  const composerPermissionValue = selectedProjectConfig
    ? selectedProjectConfig.permissionMode || "auto"
    : runPermissionMode;
  const filteredPromptTemplates = useMemo(() => {
    const query = promptPickerQuery.trim().toLowerCase();
    return [...promptTemplates]
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .filter(
        (template) =>
          !query ||
          template.name.toLowerCase().includes(query) ||
          template.text.toLowerCase().includes(query),
      );
  }, [promptPickerQuery, promptTemplates]);

  // Index refreshes and deletes can briefly leave selectedId pointing at a
  // session that is no longer in the list. Keep a valid selection instead of
  // flashing the "select a session" empty state.
  useEffect(() => {
    if (selected || !allSessions.length) return;
    const candidates = allSessions.filter(
      (session) => !ignoredProjects.has(session.project),
    );
    if (!candidates.length) return;
    const stored = preferences.restoreLast
      ? localStorage.getItem(LAST_KEY)
      : null;
    const next =
      (stored && candidates.find((session) => session.id === stored)?.id) ||
      candidates[0]?.id;
    if (next && next !== selectedId) setSelectedId(next);
  }, [
    allSessions,
    ignoredProjects,
    preferences.restoreLast,
    selected,
    selectedId,
  ]);

  const transcriptPlaceholder =
    !selected &&
    (allSessions.length === 0
      ? indexState === "idle" || indexState === "loading"
      : allViews.length > 0);

  const tabs = useMemo(
    () =>
      openedTabs
        .map((id) => allViews.find((session) => session.id === id))
        .filter((session): session is SessionView => Boolean(session)),
    [allViews, openedTabs],
  );

  useLayoutEffect(() => {
    if (preferences.reduceMotion) {
      setViewMotion(false);
      return;
    }
    setViewMotion(true);
    // The animation itself is 180ms; keep the marker long enough that
    // transient renders (drawers, streaming, async transcript loads) cannot
    // swallow it before the class reaches the header.
    const timer = window.setTimeout(() => setViewMotion(false), 900);
    return () => window.clearTimeout(timer);
  }, [preferences.reduceMotion, selectedId, view]);

  useEffect(() => {
    if (
      tabMenu &&
      !tabs.some((session) => session.id === tabMenu.sessionId)
    ) {
      setTabMenu(null);
    }
  }, [tabMenu, tabs]);

  useEffect(() => {
    const previous = new Set(previousTabsRef.current);
    previousTabsRef.current = openedTabs;
    const added = openedTabs.find((id) => !previous.has(id));
    if (!added) return;
    setRecentTabId(added);
    if (recentTabTimerRef.current) {
      window.clearTimeout(recentTabTimerRef.current);
    }
    recentTabTimerRef.current = window.setTimeout(() => {
      recentTabTimerRef.current = null;
      setRecentTabId(null);
    }, 900);
  }, [openedTabs]);

  useEffect(() => {
    return () => {
      if (recentTabTimerRef.current) window.clearTimeout(recentTabTimerRef.current);
      if (closeTabTimerRef.current) window.clearTimeout(closeTabTimerRef.current);
      if (modeEnterTimerRef.current) window.clearTimeout(modeEnterTimerRef.current);
    };
  }, []);

  const runningCount = useMemo(
    () => allViews.filter((session) => session.status === "busy").length,
    [allViews],
  );
  useEffect(() => {
    void invoke("set_app_menu", {
      labels: {
        file: tr("menu.file"),
        edit: tr("menu.edit"),
        undo: tr("menu.undo"),
        redo: tr("menu.redo"),
        cut: tr("menu.cut"),
        copy: tr("menu.copy"),
        paste: tr("menu.paste"),
        selectAll: tr("menu.select_all"),
        view: tr("menu.view"),
        session: tr("menu.session"),
        window: tr("menu.window"),
        help: tr("menu.help"),
        settings: tr("ui.settings"),
        newSession: tr("ui.new_session"),
        closeTab: tr("ui.close_tab"),
        export: tr("ui.export"),
        exportJson: tr("ui.export_json"),
        exportMarkdown: tr("ui.export_markdown"),
        exportHtml: tr("ui.export_html"),
        sessions: tr("ui.sessions"),
        insights: tr("ui.insights"),
        tags: tr("ui.tags"),
        toggleInspector: tr("ui.toggle_inspector"),
        toggleTheme: tr("ui.toggle_theme"),
        zen: tr("ui.zen_mode"),
        systemTerminal: tr("ui.open_in_system_terminal"),
        fork: tr("ui.fork"),
        branchTree: tr("ui.branch_tree"),
        sessionDetails: tr("ui.session_details"),
        openLog: tr("ui.open_log"),
        openData: tr("ui.open_data_folder"),
        about: tr("menu.about"),
        services: tr("menu.services"),
        hide: tr("menu.hide"),
        hideOthers: tr("menu.hide_others"),
        showAll: tr("menu.show_all"),
        quit: tr("menu.quit"),
        minimize: tr("menu.minimize"),
        zoom: tr("menu.zoom"),
        fullscreen: tr("menu.fullscreen"),
        bringAllToFront: tr("menu.bring_all_to_front"),
      },
    }).catch(() => undefined);
  }, [preferences.language]);

  useEffect(() => {
    void invoke("set_close_behavior", {
      hideWindow: preferences.closeBehavior !== "quit",
    }).catch(() => undefined);
  }, [preferences.closeBehavior]);

  const visibleRunHistory = useMemo(() => {
    return runHistory.filter((entry) => {
      if (runFilter === "active") {
        return entry.status === "running" || entry.status === "stopping";
      }
      if (runFilter === "error") return entry.status === "error";
      if (runFilter === "interrupted") return entry.status === "interrupted";
      return true;
    });
  }, [runFilter, runHistory]);
  const totalIndexBytes = useMemo(
    () =>
      allSessions.reduce(
        (total, session) => total + (session.fileSize || 0),
        0,
      ),
    [allSessions],
  );

  useEffect(() => {
    if (!selectedId) return;
    const session = allSessions.find((item) => item.id === selectedId);
    if (session && ignoredProjects.has(session.project)) {
      setSelectedId(null);
    }
  }, [allSessions, ignoredProjects, selectedId]);

  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  useEffect(() => {
    permissionQueueRef.current = permissionQueue;
  }, [permissionQueue]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    runHistoryRef.current = runHistory;
  }, [runHistory]);

  useEffect(() => {
    queuedPromptsRef.current = queuedPrompts;
  }, [queuedPrompts]);

  useEffect(() => {
    setPlanFeedback("");
    setSelectedPermissionHunks(null);
  }, [permissionQueue[0]?.requestId]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<{ paths?: string[] }>("tauri://drag-drop", (event) => {
      if (viewRef.current !== "sessions") return;
      const sessionId = selectedRef.current?.id;
      if (!sessionId) return;
      const additions = (event.payload?.paths || []).flatMap((path) => {
        const mediaType = attachmentMediaType(path);
        return mediaType ? [makeAttachment(path, mediaType)] : [];
      });
      if (!additions.length) return;
      setComposerAttachments((current) => {
        const existing = current[sessionId] || [];
        const known = new Set(existing.map((attachment) => attachment.path));
        const next = [
          ...existing,
          ...additions.filter((attachment) => !known.has(attachment.path)),
        ];
        return next.length === existing.length
          ? current
          : { ...current, [sessionId]: next };
      });
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!slashQueryActive) return;
    const cwd = selected?.cwd;
    if (!cwd) {
      setSlashCommands([]);
      return;
    }
    const cached = slashCommandCacheRef.current[cwd];
    if (cached) {
      setSlashCommands(cached);
      return;
    }
    if (slashCommandFetchRef.current === cwd) return;
    slashCommandFetchRef.current = cwd;
    setSlashCommands([]);
    let cancelled = false;
    void invoke<{ commands?: SlashCommandInfo[] }>("sdk_list_commands", {
      cwd,
    })
      .then((result) => {
        const commands = Array.isArray(result?.commands) ? result.commands : [];
        slashCommandCacheRef.current[cwd] = commands;
        if (!cancelled) setSlashCommands(commands);
      })
      .catch(() => {
        if (!cancelled) setSlashCommands([]);
      })
      .finally(() => {
        if (slashCommandFetchRef.current === cwd) {
          slashCommandFetchRef.current = null;
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selected?.cwd, slashQueryActive]);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    liveRunsRef.current = liveRuns;
  }, [liveRuns]);

  useEffect(() => {
    nativeSessionsRef.current = nativeSessions;
  }, [nativeSessions]);

  // Drop PTY statuses when a terminal is closed or replaced. The header and
  // footer read from this map so both always describe the same process.
  useEffect(() => {
    const active = new Set(Object.keys(nativeSessions));
    setNativeStatuses((current) => {
      let changed = false;
      const next = { ...current };
      for (const id of Object.keys(next)) {
        if (!active.has(id)) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [nativeSessions]);

  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([
      invoke<EnvironmentInfo>("environment_info"),
      invoke<DependencyStatus>("dependency_status"),
      invoke<DiagnosticsInfo>("diagnostics_info"),
    ]).then(([environment, dependencies, diag]) => {
      if (cancelled) return;
      if (environment.status === "fulfilled") setEnv(environment.value);
      if (diag.status === "fulfilled") setDiagnostics(diag.value);
      if (dependencies.status === "fulfilled") {
        setDependencyStatus(dependencies.value);
        if (
          !dependencies.value.claudeFound ||
          !dependencies.value.nodeFound
        ) {
          addToast(tr("msg.diagnostics_dependency_hint"), "warn");
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [addToast]);

  useEffect(() => {
    if (query.trim()) markChecklist("search");
  }, [markChecklist, query]);

  useEffect(() => {
    if (view === "settings") markChecklist("settings");
  }, [markChecklist, view]);

  useEffect(() => {
    if (!selectedId) return;
    if (messageState === "ready" || nativeSessions[selectedId]) {
      markChecklist("open-session");
    }
  }, [markChecklist, messageState, nativeSessions, selectedId]);

  useEffect(() => {
    if (!loadedVersion || onboardingOpen || whatsNewOpen) return;
    if (!onboardingWasSeenRef.current) return;
    let seen = "";
    try {
      seen = localStorage.getItem(WHATS_NEW_KEY) || "";
    } catch {
      return;
    }
    if (seen !== loadedVersion) setWhatsNewOpen(true);
  }, [loadedVersion, onboardingOpen, whatsNewOpen]);

  useEffect(() => {
    if (!loadedVersion || onboardingOpen || onboardingWasSeenRef.current) return;
    if (hasStored(ONBOARDING_KEY)) setStored(WHATS_NEW_KEY, loadedVersion);
  }, [loadedVersion, onboardingOpen]);

  useEffect(() => {
    if (!runCenterOpen) return;
    setRunCenterNow(Date.now());
    const timer = window.setInterval(() => setRunCenterNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [runCenterOpen]);

  useEffect(() => {
    if (!runCenterOpen || !selectedId) return;
    let cancelled = false;
    const sessionId = selectedId;
    const cached = readSdkCache(sessionId);
    setSdkControlNotice(null);
    setSdkCachedAt(cached?.updatedAt ?? null);
    setSdkStateStale(false);
    void Promise.allSettled([
      invoke<SdkContextUsage>("sdk_context_usage", {
        sessionId,
        runId: selectedLiveRun?.runId || null,
      }),
      invoke<{ models?: SdkModelInfo[] }>("sdk_supported_models", {
        sessionId,
        runId: selectedLiveRun?.runId || null,
      }),
    ]).then(([usageResult, modelsResult]) => {
      if (cancelled) return;
      let stale = false;
      if (usageResult.status === "fulfilled" && usageResult.value?.available) {
        setSdkUsage(usageResult.value);
        updateSdkCache(sessionId, { usage: usageResult.value });
      } else if (cached?.usage) {
        setSdkUsage(cached.usage);
        stale = true;
      } else {
        setSdkUsage({ available: false });
      }
      const models =
        modelsResult.status === "fulfilled" &&
        Array.isArray(modelsResult.value?.models)
          ? modelsResult.value.models
          : [];
      if (models.length) {
        setSdkModels(models);
        updateSdkCache(sessionId, { models });
      } else if (cached?.models?.length) {
        setSdkModels(cached.models);
        stale = true;
      } else {
        setSdkModels([]);
      }
      setSdkStateStale(stale);
    });
    return () => {
      cancelled = true;
    };
  }, [runCenterOpen, sdkControlNonce, selectedId, selectedLiveRun?.runId]);

  useEffect(() => {
    if (!runCenterOpen) return;
    const cached = readSdkCache(selectedId);
    setSdkModelDraft(runModel || cached?.model || "");
    setSdkEffort(cached?.effort || "");
    setSdkThinking(cached?.thinking || "");
  }, [runCenterOpen, sdkControlNonce, selectedId, runModel]);

  useEffect(() => {
    sessionStorage.setItem(
      NATIVE_SESSIONS_KEY,
      JSON.stringify(nativeSessions),
    );
  }, [nativeSessions]);

  useEffect(() => {
    for (const sessionId of Object.keys(nativeSessions)) {
      if (!sessionClaimsRef.current.has(sessionId)) {
        sessionClaimsRef.current.set(sessionId, { mode: "native" });
      }
    }
  }, [nativeSessions]);

  useEffect(() => {
    if (!allSessions.length) return;
    const liveIds = new Set(allSessions.map((session) => session.id));
    const current = nativeSessionsRef.current;
    const stale = Object.keys(current).filter((id) => !liveIds.has(id));
    if (!stale.length) return;
    for (const id of stale) {
      void invoke("stop_pty", { id: nativePtyId(id) }).catch(() => undefined);
      if (sessionClaimsRef.current.get(id)?.mode === "native") {
        sessionClaimsRef.current.delete(id);
      }
    }
    const next = { ...current };
    for (const id of stale) delete next[id];
    nativeSessionsRef.current = next;
    persistLastNativeSessions(next);
    setNativeSessions(next);
  }, [allSessions]);

  useEffect(() => {
    if (!allSessions.length) return;
    setNativeRestoreCandidates((current) => {
      if (!Object.keys(current).length) return current;
      const known = new Set(allSessions.map((session) => session.id));
      let changed = false;
      const next: Record<string, string> = {};
      for (const [id, cwd] of Object.entries(current)) {
        if (known.has(id) && !nativeSessionsRef.current[id]) {
          next[id] = cwd;
        } else {
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [allSessions]);

  useEffect(() => {
    allViewsRef.current = allViews;
  }, [allViews]);

  useEffect(() => {
    recentModeRef.current = recentMode;
  }, [recentMode]);

  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    // Warm the secondary view chunks after first paint so the first switch to
    // Tags/Settings does not suspend (or flash a loading surface).
    const preload = () => {
      void import("./components/SettingsView");
      void import("./components/TagsView");
      void import("./components/InsightsView");
      preloadTerminalPanel();
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (
        callback: () => void,
        options?: { timeout: number },
      ) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const idleId = idleWindow.requestIdleCallback
      ? idleWindow.requestIdleCallback(preload, { timeout: 2500 })
      : window.setTimeout(preload, 1200);
    // Show the cached SQLite rows immediately; a cold scan of large JSONL
    // files must not leave the sidebar empty for minutes.
    invoke<SessionSummary[]>("list_sessions", { query: null })
      .then((list) => {
        if (list?.length) applySessionList(list);
      })
      .catch(() => undefined);
    // Start the cold index scan only after the first interactive frame. The
    // cached rows are already visible, and the scan remains cancellable from
    // the status bar while it runs on the blocking pool.
    const indexIdleId = idleWindow.requestIdleCallback
      ? idleWindow.requestIdleCallback(() => void refreshIndex(), {
          timeout: 2500,
        })
      : window.setTimeout(() => void refreshIndex(), 1500);
    invoke<TagSummary[]>("list_tags")
      .then((nextTags) => {
        setTags(nextTags);
        setTagSelected((current) => current || nextTags[0]?.name || null);
      })
      .catch((cause) => addToast(String(cause), "warn"));
    return () => {
      if (idleWindow.cancelIdleCallback) {
        idleWindow.cancelIdleCallback(idleId);
        idleWindow.cancelIdleCallback(indexIdleId);
      } else {
        window.clearTimeout(idleId);
        window.clearTimeout(indexIdleId);
      }
    };
  }, [
    addToast,
    applySessionList,
    preferences.notifyDone,
    preferences.notifyPermission,
    refreshIndex,
  ]);

  const refreshLive = useCallback(async () => {
    const now = Date.now();
    if (now - lastLiveRefreshAtRef.current < 1000) return;
    lastLiveRefreshAtRef.current = now;
    try {
      const sessions = await invoke<LiveSession[]>("live_sessions");
      const waitingIds = new Set(
        sessions
          .filter((session) => session.status === "waiting")
          .map((session) => session.sessionId),
      );
      for (const sessionId of [...notifiedWaitingRef.current]) {
        if (!waitingIds.has(sessionId)) {
          notifiedWaitingRef.current.delete(sessionId);
        }
      }
      if (preferences.notifyWaiting) {
        for (const session of sessions) {
          if (
            session.status !== "waiting" ||
            notifiedWaitingRef.current.has(session.sessionId) ||
            (!document.hidden &&
              selectedRef.current?.id === session.sessionId)
          ) {
            continue;
          }
          notifiedWaitingRef.current.add(session.sessionId);
          void notifyUser(tr("ui.notification_waiting"), session.name, {
            sessionId: session.sessionId,
            kind: "waiting",
          });
        }
      }
      setLiveSessions((previous) => {
        const unchanged =
          previous.length === sessions.length &&
          sessions.every((session, index) => {
            const before = previous[index];
            return (
              before.sessionId === session.sessionId &&
              before.pid === session.pid &&
              before.status === session.status &&
              // updatedAt changes on every registry poll but is never shown.
              // Ignoring it prevents an App-wide re-render and full session
              // re-decoration every 8 seconds while a run is active.
              before.waitingFor === session.waitingFor &&
              before.name === session.name &&
              before.cwd === session.cwd
            );
          });
        return unchanged ? previous : sessions;
      });
    } catch {
      // Live state is best-effort; keep the last known values.
    }
  }, [preferences.notifyWaiting]);

  const handleRuntimeRestarted = useCallback(() => {
    suppressSidecarExitRef.current = true;
    window.setTimeout(() => {
      suppressSidecarExitRef.current = false;
    }, 2500);
    for (const [sessionId, claim] of [...sessionClaimsRef.current]) {
      if (claim.mode !== "external") {
        sessionClaimsRef.current.delete(sessionId);
      }
    }
    nativeSessionsRef.current = {};
    setNativeSessions({});
    persistLastNativeSessions({});
    setNativeRestoreCandidates({});
    const now = Date.now();
    setRunHistory((current) =>
      current.map((entry) =>
        entry.status === "running" || entry.status === "stopping"
          ? {
              ...entry,
              status: "interrupted" as const,
              error: tr("ui.runtime_restarted"),
              endedAt: now,
            }
          : entry,
      ),
    );
    setLiveRuns({});
    setPermissionQueue([]);
    setQueuePaused(true);
    refreshLive();
  }, [refreshLive]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    refreshLive();
    const timer = window.setInterval(refreshLive, 8000);
    listen("live://changed", () => {
      void refreshLive();
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      unlisten?.();
    };
  }, [refreshLive]);

  // Release external-terminal claims once Claude's live registry stops
  // reporting the process. Waiting for one seen-live poll avoids racing the
  // Terminal startup; launches that never appear in the registry expire
  // quickly so a failed Terminal launch cannot block the session for minutes.
  useEffect(() => {
    const liveIds = new Set(liveSessions.map((session) => session.sessionId));
    const now = Date.now();
    for (const sessionId of Object.keys(externalSeenRef.current)) {
      const state = externalSeenRef.current[sessionId];
      if (liveIds.has(sessionId)) {
        state.seenLive = true;
        state.lastSeenAt = now;
        continue;
      }
      const claim = externalSessions[sessionId];
      const startedAt = claim?.startedAt ?? now;
      const missingFor = state.seenLive
        ? now - state.lastSeenAt
        : now - startedAt;
      if (
        (state.seenLive && missingFor > 4000) ||
        (!state.seenLive && missingFor > 30_000)
      ) {
        releaseExternalSession(sessionId);
      }
    }
  }, [externalSessions, liveSessions, releaseExternalSession]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<{ done: number; total: number }>("index://progress", (event) => {
      setIndexProgress(event.payload);
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let refreshTimer = 0;
    listen<SearchIndexStatus>("search-index://progress", (event) => {
      setSearchIndexStatus(event.payload);
      // Let each indexed session show up in an open search without issuing a
      // query per progress tick.
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        setSearchNonce((value) => value + 1);
      }, 250);
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
      window.clearTimeout(refreshTimer);
    };
  }, []);

  useEffect(() => {
    sdkEventHandlerRef.current = (payload) => {
      if (payload.event === "sdk.sidecar_exit") {
        if (suppressSidecarExitRef.current) return;
        flushLiveDeltas();
        const interrupted = Object.values(liveRunsRef.current).filter(
          (run) => run.status === "running" || run.status === "stopping",
        );
        for (const [sessionId, claim] of sessionClaimsRef.current) {
          if (claim.mode === "sdk") sessionClaimsRef.current.delete(sessionId);
        }
        setLiveRuns((current) => {
          let changed = false;
          const next: Record<string, LiveRun> = {};
          for (const [runId, run] of Object.entries(current)) {
            if (run.status === "running" || run.status === "stopping") {
              changed = true;
              next[runId] = {
                ...run,
                status: "error",
                error: tr("ui.sidecar_exited"),
                pendingPermissions: undefined,
              };
            } else {
              next[runId] = run;
            }
          }
          return changed ? next : current;
        });
        setRunHistory((current) => {
          let changed = false;
          const next = current.map((entry) => {
            if (entry.status !== "running" && entry.status !== "stopping") {
              return entry;
            }
            changed = true;
            return {
              ...entry,
              status: "interrupted" as const,
              error: tr("ui.sidecar_exited"),
              endedAt: Date.now(),
            };
          });
          return changed ? next : current;
        });
        const permissionsLost = permissionQueueRef.current.length > 0;
        setPermissionQueue([]);
        const autoRecover = Boolean(preferences.autoRecoverRuns);
        const recovered: Array<{
          sessionId: string;
          prompt: QueuedPrompt;
        }> = [];
        let exhausted = false;
        if (autoRecover) {
          for (const run of interrupted) {
            const attempts = autoRecoverAttemptsRef.current[run.sessionId] || 0;
            if (attempts >= 1) {
              exhausted = true;
              continue;
            }
            const session = allViewsRef.current.find(
              (item) => item.id === run.sessionId,
            );
            if (
              !session ||
              nativeSessionsRef.current[session.id] ||
              sessionClaimsRef.current.get(session.id)?.mode === "external"
            ) {
              continue;
            }
            autoRecoverAttemptsRef.current[run.sessionId] = attempts + 1;
            recovered.push({
              sessionId: run.sessionId,
              prompt: {
                id: newQueueId(),
                text: tr("msg.continue_after_interrupt"),
                attachments: [],
              },
            });
          }
          if (recovered.length) {
            setQueuedPrompts((current) => {
              const next = { ...current };
              for (const item of recovered) {
                const existing = next[item.sessionId] || [];
                next[item.sessionId] = existing.some(
                  (prompt) => prompt.text === item.prompt.text,
                )
                  ? existing
                  : [item.prompt, ...existing];
                queueActivityRef.current.add(item.sessionId);
              }
              return next;
            });
          }
        }
        setQueuePaused(!autoRecover);
        if (permissionsLost) {
          addToast(tr("ui.sidecar_permission_lost"), "warn");
        }
        addToast(
          exhausted && !recovered.length
            ? tr("ui.auto_recover_paused")
            : tr("ui.sidecar_exited_retry"),
          "warn",
        );
        return;
      }

      const run = liveRunsRef.current[payload.runId];
      if (!run) return;
      liveRunActivityRef.current[run.runId] = Date.now();

      if (payload.event === "sdk.delta") {
        if (payload.text || payload.thinking) {
          markFirstToken(run.runId);
          queueLiveDelta(
            run.runId,
            payload.text || "",
            payload.thinking || "",
          );
        }
        return;
      }

      if (payload.event === "sdk.message") {
        const message = payload.message;
        if (!message) return;
        if (message.type !== "stream_event") flushLiveDeltas();

        if (message.type === "stream_event") {
          const stream = message.event;
          if (stream?.type === "content_block_delta") {
            const delta = stream.delta;
            if (delta?.type === "text_delta" && delta.text) {
              markFirstToken(run.runId);
              queueLiveDelta(run.runId, delta.text, "");
            } else if (delta?.type === "thinking_delta" && delta.thinking) {
              markFirstToken(run.runId);
              queueLiveDelta(run.runId, "", delta.thinking);
            }
          }
          return;
        }

        if (message.parent_tool_use_id) {
          return;
        }

        if (message.type === "assistant" && message.message?.content) {
          const blocks = Array.isArray(message.message.content)
            ? message.message.content
            : [];
          const text = blocks
            .filter((block) => block.type === "text" && block.text)
            .map((block) => block.text)
            .join("");
          const thinking = blocks
            .filter((block) => block.type === "thinking" && block.thinking)
            .map((block) => block.thinking)
            .join("");
          const toolUses = blocks.filter(
            (block) => block.type === "tool_use" && block.id && block.name,
          );
          // Keep store updates out of the state updater: React may invoke
          // updaters twice in development to surface impure side effects.
          if (!liveStreamedRunsRef.current.has(run.runId)) {
            const live = getLiveText(run.runId);
            if (text) {
              appendLiveText(
                run.runId,
                live.text ? `\n\n${text}` : text,
                "",
              );
            }
            if (thinking) {
              appendLiveText(
                run.runId,
                "",
                live.thinking ? `\n\n${thinking}` : thinking,
              );
            }
          }
          updateLiveRun(run.runId, (current) => {
            if (!current || current.runId !== run.runId) return current;
            const tools = [...current.tools];
            for (const block of toolUses) {
              if (!block.id || !block.name) continue;
              if (tools.some((tool) => tool.id === block.id)) continue;
              tools.push({
                id: block.id,
                name: block.name,
                summary: liveToolSummary(block.input),
                input: block.input,
                output: null,
                isError: false,
                running: true,
              });
            }
            return {
              ...current,
              tools,
              activity: toolUses.length
                ? tr("msg.tool_running", {
                    tool: toolUses[toolUses.length - 1].name || "",
                  })
                : current.activity,
            };
          });
          return;
        }

        if (message.type === "user" && message.message?.content) {
          const blocks = Array.isArray(message.message.content)
            ? message.message.content
            : [];
          const results = blocks.filter(
            (block) =>
              block.type === "tool_result" &&
              typeof block.tool_use_id === "string",
          );
          if (results.length) {
            updateLiveRun(run.runId, (current) => {
              if (!current || current.runId !== run.runId) return current;
              let tools = current.tools;
              for (const result of results) {
                const output = liveToolOutput(result.content);
                tools = tools.map((tool) =>
                  tool.id === result.tool_use_id
                    ? {
                        ...tool,
                        output,
                        isError: Boolean(result.is_error),
                        running: false,
                      }
                    : tool,
                );
              }
              return { ...current, tools };
            });
          }
          return;
        }

        if (message.type === "tool_progress" && message.tool_name) {
          updateLiveRun(run.runId, (current) =>
            current && current.runId === run.runId
              ? {
                  ...current,
                  activity: tr("msg.tool_running_progress", {
                    tool: message.tool_name || "",
                    seconds: Math.round(message.elapsed_time_seconds || 0),
                  }),
                }
              : current,
          );
          return;
        }

        if (message.type === "tool_use_summary" && message.summary) {
          updateLiveRun(run.runId, (current) =>
            current && current.runId === run.runId
              ? { ...current, activity: message.summary || "" }
              : current,
          );
          return;
        }

        if (message.type === "system") {
          const subtype = message.subtype;
          if (subtype === "init" && Array.isArray(message.slash_commands)) {
            const names = message.slash_commands.filter(
              (name): name is string => typeof name === "string",
            );
            setSlashCommands((current) => {
              const known = new Map(
                current.map((command) => [command.name, command]),
              );
              return names.map(
                (name) => known.get(name) || { name, description: "" },
              );
            });
            return;
          }
          if (
            subtype === "task_started" ||
            subtype === "task_progress" ||
            subtype === "task_updated" ||
            subtype === "task_notification"
          ) {
            updateLiveRun(run.runId, (current) => {
              if (!current || current.runId !== run.runId) return current;
              const taskId = message.task_id || "";
              if (!taskId) return current;
              const existing = current.tasks.find((task) => task.id === taskId);
              let task: LiveTask = existing || {
                id: taskId,
                description: message.description || taskId,
                status: "running",
              };
              if (subtype === "task_started") {
                task = {
                  ...task,
                  description: message.description || task.description,
                  status: "running",
                  isBackground: message.is_backgrounded,
                  subagent: message.subagent_type || task.subagent,
                  toolUseId:
                    typeof message.tool_use_id === "string"
                      ? message.tool_use_id
                      : task.toolUseId,
                };
              } else if (subtype === "task_progress") {
                task = {
                  ...task,
                  description: message.description || task.description,
                  summary: message.summary || task.summary,
                  lastTool: message.last_tool_name || task.lastTool,
                  tokens: message.usage?.total_tokens ?? task.tokens,
                  durationMs: message.usage?.duration_ms ?? task.durationMs,
                  status: "running",
                };
              } else if (subtype === "task_updated") {
                task = {
                  ...task,
                  status: message.patch?.status || task.status,
                  description:
                    message.patch?.description || task.description,
                  error: message.patch?.error || task.error,
                  isBackground:
                    message.patch?.is_backgrounded ?? task.isBackground,
                };
              } else {
                task = {
                  ...task,
                  status: message.status || "completed",
                  summary: message.summary || task.summary,
                  tokens: message.usage?.total_tokens ?? task.tokens,
                  durationMs: message.usage?.duration_ms ?? task.durationMs,
                };
              }
              const tasks = existing
                ? current.tasks.map((item) => (item.id === taskId ? task : item))
                : [...current.tasks, task];
              return { ...current, tasks };
            });
          }
          return;
        }
        return;
      }

      if (payload.event === "sdk.permission") {
        if (!payload.requestId) return;
        const request: PermissionRequest = {
          requestId: payload.requestId,
          runId: payload.runId,
          sessionId: payload.sessionId,
          toolName: payload.toolName || "Tool",
          toolUseId: payload.toolUseId,
          input: payload.input,
          title: payload.title,
          displayName: payload.displayName,
          description: payload.description,
          decisionReason: payload.decisionReason,
          blockedPath: payload.blockedPath,
          defaultToNo: payload.defaultToNo,
          canRemember: payload.canRemember,
          createdAt: Date.now(),
        };
        setPermissionQueue((current) =>
          current.some((item) => item.requestId === request.requestId)
            ? current
            : [...current, request],
        );
        updateLiveRun(payload.runId, (current) => ({
          ...current,
          pendingPermissions: [
            ...(current.pendingPermissions || []).filter(
              (item) => item.requestId !== request.requestId,
            ),
            {
              requestId: request.requestId,
              toolName: request.toolName,
              title: request.title,
              createdAt: request.createdAt,
            },
          ],
        }));
        addToast(tr("ui.permission_requested"), "warn");
        if (preferences.notifyPermission) {
          void notifyUser(
            tr("ui.permission_required"),
            tr("msg.permission_notification", {
              tool: payload.toolName || "Tool",
            }),
            {
              sessionId: payload.sessionId || run.sessionId,
              kind: "permission",
            },
          );
        }
        return;
      }

      if (payload.event === "sdk.error") {
        flushLiveDeltas();
        liveStreamedRunsRef.current.delete(run.runId);
        releaseRunClaim(run.runId);
        if (run.status === "stopping") {
          updateRunHistory(run.runId, (entry) => ({
            ...entry,
            status: "stopped",
            endedAt: Date.now(),
          }));
          updateLiveRun(run.runId, (current) =>
            current && current.runId === run.runId
              ? { ...current, status: "done", pendingPermissions: undefined }
              : current,
          );
          return;
        }
        setPermissionQueue((current) =>
          current.filter((item) => item.runId !== run.runId),
        );
        const raw = payload.error?.message || "SDK query failed";
        const message = raw.includes("already running in another terminal")
          ? tr("ui.external_terminal_running")
          : raw;
        updateRunHistory(run.runId, (entry) => ({
          ...entry,
          status: "error",
          error: message,
          endedAt: Date.now(),
        }));
        updateLiveRun(run.runId, (current) =>
          current && current.runId === run.runId
            ? {
                ...current,
                status: "error",
                error: message,
                pendingPermissions: undefined,
              }
            : current,
        );
        addToast(message, "warn");
        if (
          preferences.notifyError &&
          (document.hidden || selectedRef.current?.id !== run.sessionId)
        ) {
          void notifyUser(
            tr("ui.notification_run_failed"),
            message.slice(0, 240),
            { sessionId: run.sessionId, kind: "error" },
          );
        }
        return;
      }

      if (payload.event === "sdk.done") {
        flushLiveDeltas();
        setPermissionQueue((current) =>
          current.filter((item) => item.runId !== run.runId),
        );
        updateRunHistory(run.runId, (entry) => ({
          ...entry,
          status:
            entry.status === "error"
              ? "error"
              : entry.status === "stopping"
                ? "stopped"
                : "done",
          endedAt: Date.now(),
        }));
        firstTokenRunsRef.current.delete(run.runId);
        liveStreamedRunsRef.current.delete(run.runId);
        delete autoRecoverAttemptsRef.current[run.sessionId];
        releaseRunClaim(run.runId);
        updateLiveRun(run.runId, (current) => {
          if (!current || current.runId !== run.runId) return current;
          if (current.status === "error") return current;
          return { ...current, status: "done", pendingPermissions: undefined };
        });
        if (
          preferences.notifyDone &&
          (document.hidden || selectedRef.current?.id !== run.sessionId)
        ) {
          void notifyUser(
            tr("ui.response_complete"),
            tr("msg.completion_notification", {
              session:
                allViewsRef.current.find((item) => item.id === run.sessionId)
                  ?.title || run.sessionId.slice(0, 8),
            }),
            { sessionId: run.sessionId, kind: "done" },
          );
        }
        const remainingQueued =
          queuedPromptsRef.current[run.sessionId]?.length || 0;
        if (remainingQueued === 0 && queueActivityRef.current.has(run.sessionId)) {
          queueActivityRef.current.delete(run.sessionId);
          if (
            preferences.notifyQueue &&
            (document.hidden || selectedRef.current?.id !== run.sessionId)
          ) {
            void notifyUser(
              tr("ui.notification_queue_done"),
              tr("msg.queue_done_notification", {
                session:
                  allViewsRef.current.find(
                    (item) => item.id === run.sessionId,
                  )?.title || run.sessionId.slice(0, 8),
              }),
              { sessionId: run.sessionId, kind: "queue" },
            );
          }
        }
        if (selectedRef.current?.id === run.sessionId) {
          loadMessagesRef.current(run.sessionId, true, true);
        }
        void refreshIndex(true);
        // Wait for the final assistant message to materialize on disk before
        // dropping the live overlay. A fixed delay can flash stale transcript
        // content when the JSONL write is slower than 700ms.
        const cleanupRun = () => {
          setLiveRuns((current) => {
            const target = current[run.runId];
            if (!target || target.status === "error") return current;
            const next = { ...current };
            delete next[run.runId];
            return next;
          });
        };
        if (selectedRef.current?.id === run.sessionId) {
          const deadline = Date.now() + 4000;
          const waitForMaterialized = () => {
            const liveText = getLiveText(run.runId).text.trim();
            const materialized =
              !liveText ||
              messagesRef.current.some(
                (message) =>
                  message.role === "assistant" &&
                  message.text.trim() === liveText,
              );
            if (!materialized && Date.now() < deadline) {
              window.setTimeout(waitForMaterialized, 250);
              return;
            }
            cleanupRun();
          };
          window.setTimeout(waitForMaterialized, 700);
        } else {
          window.setTimeout(cleanupRun, 700);
        }
      }
    };
  }, [
    addToast,
    flushLiveDeltas,
    markFirstToken,
    preferences.autoRecoverRuns,
    preferences.notifyDone,
    preferences.notifyError,
    preferences.notifyPermission,
    preferences.notifyQueue,
    queueLiveDelta,
    refreshIndex,
    releaseRunClaim,
    updateRunHistory,
  ]);

  // Register the SDK event listener exactly once. Preference changes reassign
  // the handler ref above; rebuilding the Tauri listener created a gap where
  // permission/done events were dropped and a run could stay parked forever.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<SdkEventPayload>("sdk://event", (event) => {
      sdkEventHandlerRef.current(event.payload);
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!preferences.autoIndex) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    let indexTimer = 0;
    listen<{ paths?: string[] }>("index://changed", (event) => {
      const paths = event.payload?.paths ?? [];
      const current = selectedRef.current;
      const touched = current ? paths.includes(current.path) : false;
      // Re-indexing a multi-MB JSONL every 1.5s while it is being streamed is
      // pure background load; sdk.done already triggers a refresh. Other
      // sessions may still change while a run is active, so only skip an
      // event that exclusively touches streaming files.
      const streamingPaths = new Set(
        Object.values(liveRunsRef.current)
          .filter(
            (item) => item.status === "running" || item.status === "stopping",
          )
          .map(
            (item) =>
              allViewsRef.current.find(
                (session) => session.id === item.sessionId,
              )?.path,
          )
          .filter((path): path is string => Boolean(path)),
      );
      const now = Date.now();
      const hotNativePaths = new Set<string>();
      for (const nativeId of Object.keys(nativeSessionsRef.current)) {
        if (now - (nativeActivityRef.current[nativeId] || 0) < 5000) {
          const path = allViewsRef.current.find(
            (session) => session.id === nativeId,
          )?.path;
          if (path) hotNativePaths.add(path);
        }
      }
      for (const path of hotNativePaths) streamingPaths.add(path);
      const onlyStreamingPaths =
        streamingPaths.size > 0 &&
        (paths.length === 0 ||
          paths.every((path) => streamingPaths.has(path)));
      if (onlyStreamingPaths) {
        if (hotNativePaths.size > 0) {
          if (nativeIndexRefreshTimerRef.current !== null) {
            window.clearTimeout(nativeIndexRefreshTimerRef.current);
          }
          const scheduleNativeRefresh = () => {
            nativeIndexRefreshTimerRef.current = window.setTimeout(() => {
              nativeIndexRefreshTimerRef.current = null;
              const lastActivity = Math.max(
                0,
                ...Object.values(nativeActivityRef.current),
              );
              if (Date.now() - lastActivity < 5000) {
                scheduleNativeRefresh();
                return;
              }
              void refreshIndex(true);
            }, 7000);
          };
          scheduleNativeRefresh();
        }
        return;
      }
      if (
        touched &&
        current &&
        !streamingPaths.has(current.path) &&
        selectedRef.current?.id === current.id
      ) {
        const container = viewScrollRef.current;
        const nearBottom = container
          ? container.scrollHeight - container.scrollTop - container.clientHeight < 96
          : false;
        if (viewRef.current === "sessions" && recentModeRef.current && nearBottom) {
          if (tailOffsetRef.current === null) {
            loadMessagesRef.current(current.id, true, true);
          } else {
            loadTailUpdateRef.current(current.id);
          }
        } else {
          setHasNewMessages(true);
        }
      }
      window.clearTimeout(indexTimer);
      // A 100MB+ JSONL that is still being appended parses the same 4MB head
      // and tail on every tick. Wait for it to go quiet instead; the open
      // transcript keeps updating through the direct file-tail reader, and a
      // final index scan runs once the writer stops.
      const largePaths = new Set(
        allViewsRef.current
          .filter((session) => session.fileSize >= 16 * 1024 * 1024)
          .map((session) => session.path),
      );
      const onlyLargePaths =
        paths.length > 0 && paths.every((path) => largePaths.has(path));
      const indexDelay = Math.max(
        1500,
        5000 - (Date.now() - lastIndexRefreshAtRef.current),
        onlyLargePaths ? 12_000 : 0,
      );
      indexTimer = window.setTimeout(() => {
        lastIndexRefreshAtRef.current = Date.now();
        void refreshIndex(true);
      }, indexDelay);
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      window.clearTimeout(indexTimer);
      if (nativeIndexRefreshTimerRef.current !== null) {
        window.clearTimeout(nativeIndexRefreshTimerRef.current);
        nativeIndexRefreshTimerRef.current = null;
      }
      unlisten?.();
    };
  }, [preferences.autoIndex, refreshIndex]);

  useEffect(() => {
    searchIndexFailedRef.current = false;
    setSearchIndexFailed(false);
  }, [query]);

  useEffect(() => {
    const search = query.trim();
    if (!search) {
      setSearchResults([]);
      setMessageHits([]);
      // Message indexing is only useful while the user is searching.
      void invoke("cancel_search_index").catch(() => undefined);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      invoke<SessionSummary[]>("list_sessions", { query: search })
        .then((list) => {
          if (!cancelled) setSearchResults(list);
        })
        .catch((cause) => {
          if (!cancelled) addToast(String(cause), "warn");
        });
      invoke<MessageSearchHit[]>("search_messages", { query: search, limit: 30 })
        .then((hits) => {
          if (!cancelled) setMessageHits(hits);
        })
        .catch(() => {
          if (!cancelled) setMessageHits([]);
        });
      invoke<SearchIndexStatus>("search_index_status")
        .then((status) => {
          if (cancelled) return;
          setSearchIndexStatus(status);
          if (
            status.pending > 0 &&
            !searchIndexRunRef.current &&
            !searchIndexFailedRef.current
          ) {
            setSearchIndexFailed(false);
            const run = invoke<SearchIndexStatus>("ensure_search_index")
              .then((final) => {
                setSearchIndexStatus(final);
              })
              .catch((cause) => {
                searchIndexFailedRef.current = true;
                setSearchIndexFailed(true);
                setSearchIndexStatus(status);
                addToast(`${tr("ui.message_index_failed")}: ${String(cause)}`, "warn");
              })
              .finally(() => {
                searchIndexRunRef.current = null;
                setSearchNonce((value) => value + 1);
              });
            searchIndexRunRef.current = run;
          }
        })
        .catch(() => undefined);
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [addToast, query, searchNonce]);

  const loadMessages = useCallback(
    async (sessionId: string, recent: boolean, background = false) => {
      if (
        draftSessionsRef.current.some(
          (session) => session.id === sessionId,
        )
      ) {
        if (!background) {
          setHasNewMessages(false);
          setMessages([]);
          setRecentMode(true);
          setNextOffset(null);
          setTranscriptEof(true);
          setEarlierOffset(null);
          setHasEarlier(false);
          setInvalidLines(0);
          setLoadedSessionId(sessionId);
          setMessageState("ready");
        }
        return;
      }
      const request = ++messageRequest.current;
      if (!background) {
        setHasNewMessages(false);
        setMessageState("loading");
        setMessageError(null);
        setLoadedSessionId(null);
        tailOffsetRef.current = null;
        setMessages([]);
      }
      try {
        if (recent) {
          const page = await invoke<TranscriptPage>("get_session_messages_tail", {
            sessionId,
          });
          if (messageRequest.current !== request) return;
          tailOffsetRef.current = page.nextOffset;
          setMessages(page.messages);
          setRecentMode(true);
          setNextOffset(null);
          setTranscriptEof(true);
          setEarlierOffset(page.startOffset);
          setHasEarlier(page.hasEarlier);
          setInvalidLines(page.invalidLines);
          setLoadedSessionId(sessionId);
          setMessageState("ready");
          if (background) {
            requestAnimationFrame(() => {
              const container = viewScrollRef.current;
              if (container) container.scrollTo({ top: container.scrollHeight });
            });
          }
        } else {
          const page = await invoke<TranscriptPage>("get_session_messages_page", {
            sessionId,
            offset: 0,
            maxBytes: 16 * 1024 * 1024,
            limit: 1200,
          });
          if (messageRequest.current !== request) return;
          tailOffsetRef.current = null;
          setMessages(page.messages);
          setRecentMode(false);
          setNextOffset(page.nextOffset);
          setTranscriptEof(page.eof);
          setEarlierOffset(null);
          setHasEarlier(false);
          setInvalidLines(page.invalidLines);
          setLoadedSessionId(sessionId);
          setMessageState("ready");
        }
      } catch (cause) {
        if (messageRequest.current !== request) return;
        tailOffsetRef.current = null;
        setMessageError(String(cause));
        setLoadedSessionId(null);
        setMessageState("error");
      }
    },
    [],
  );

  // Append only the bytes written since the last read. Reloading the full
  // 4MB tail on every file-watcher tick made an actively written session
  // stutter continuously.
  const loadTailUpdate = useCallback(
    async (sessionId: string) => {
      const offset = tailOffsetRef.current;
      if (offset === null || tailUpdateInFlightRef.current) return;
      if (selectedRef.current?.id !== sessionId) return;
      const request = messageRequest.current;
      tailUpdateInFlightRef.current = true;
      try {
        const delta = await invoke<TranscriptDelta>(
          "get_session_messages_after",
          { sessionId, offset },
        );
        if (
          messageRequest.current !== request ||
          selectedRef.current?.id !== sessionId
        ) {
          return;
        }
        if (delta.restarted) {
          await loadMessages(sessionId, true, true);
          return;
        }
        tailOffsetRef.current = delta.nextOffset;
        if (!delta.messages.length && !delta.toolUpdates.length) return;
        const container = viewScrollRef.current;
        const nearBottom = container
          ? container.scrollHeight - container.scrollTop - container.clientHeight < 96
          : false;
        const updates = new Map(
          delta.toolUpdates.map((update) => [update.id, update]),
        );
        setMessages((current) => {
          let changed = false;
          const merged = updates.size
            ? current.map((message) => {
                let messageChanged = false;
                const tools = message.tools.map((tool) => {
                  const update = updates.get(tool.id);
                  if (!update) return tool;
                  messageChanged = true;
                  changed = true;
                  return {
                    ...tool,
                    output: update.output ?? tool.output,
                    isError: update.isError,
                  };
                });
                return messageChanged ? { ...message, tools } : message;
              })
            : current;
          const seen = new Set(merged.map((message) => message.id));
          const appended = delta.messages.filter(
            (message) => !seen.has(message.id),
          );
          if (!appended.length) return changed ? merged : current;
          return [...merged, ...appended];
        });
        if (delta.invalidLines) {
          setInvalidLines((current) => current + delta.invalidLines);
        }
        if (delta.messages.length) {
          if (
            viewRef.current === "sessions" &&
            selectedRef.current?.id === sessionId &&
            recentModeRef.current &&
            nearBottom
          ) {
            requestAnimationFrame(() => {
              const element = viewScrollRef.current;
              if (element) glideToBottom(element);
            });
          } else {
            setHasNewMessages(true);
          }
        }
      } catch {
        // Best-effort; the next watcher event retries.
      } finally {
        tailUpdateInFlightRef.current = false;
      }
    },
    [loadMessages],
  );

  useEffect(() => {
    loadMessagesRef.current = loadMessages;
    loadTailUpdateRef.current = (sessionId) => {
      void loadTailUpdate(sessionId);
    };
  }, [loadMessages, loadTailUpdate]);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      setRecentMode(false);
      setHasNewMessages(false);
      setMessageState("idle");
      return;
    }
    loadMessages(selectedId, true);
  }, [loadMessages, selectedId]);

  const loadRecentMessages = useCallback(() => {
    if (selectedId) loadMessages(selectedId, true);
  }, [loadMessages, selectedId]);

  const loadMoreMessages = useCallback(async () => {
    if (!selectedId || nextOffset === null || transcriptEof || loadingMore) return;
    const sessionId = selectedId;
    setLoadingMore(true);
    try {
      const page = await invoke<TranscriptPage>("get_session_messages_page", {
        sessionId,
        offset: nextOffset,
        maxBytes: 8 * 1024 * 1024,
        limit: 1200,
      });
      if (selectedRef.current?.id !== sessionId) return;
      setMessages((current) => {
        const updates = new Map(
          page.toolUpdates.map((update) => [update.id, update]),
        );
        const merged = current.map((message) => {
          let changed = false;
          const tools = message.tools.map((tool) => {
            const update = updates.get(tool.id);
            if (!update) return tool;
            changed = true;
            return {
              ...tool,
              output: update.output ?? tool.output,
              isError: update.isError,
            };
          });
          return changed ? { ...message, tools } : message;
        });
        const seen = new Set(merged.map((message) => message.id));
        return [
          ...merged,
          ...page.messages.filter((message) => !seen.has(message.id)),
        ];
      });
      setNextOffset(page.nextOffset);
      setTranscriptEof(page.eof);
      setInvalidLines((current) => current + page.invalidLines);
    } catch (cause) {
      addToast(String(cause), "warn");
    } finally {
      setLoadingMore(false);
    }
  }, [addToast, loadingMore, nextOffset, selectedId, transcriptEof]);

  const loadEarlierMessages = useCallback(async () => {
    if (
      !selectedId ||
      earlierOffset === null ||
      !hasEarlier ||
      loadingEarlier
    ) {
      return;
    }
    const sessionId = selectedId;
    const container = viewScrollRef.current;
    const previousHeight = container?.scrollHeight ?? 0;
    const previousTop = container?.scrollTop ?? 0;
    setLoadingEarlier(true);
    try {
      const page = await invoke<TranscriptPage>("get_session_messages_before", {
        sessionId,
        before: earlierOffset,
        maxBytes: 4 * 1024 * 1024,
      });
      if (selectedRef.current?.id !== sessionId) return;
      setMessages((current) => {
        const seen = new Set(current.map((message) => message.id));
        return [
          ...page.messages.filter((message) => !seen.has(message.id)),
          ...current,
        ];
      });
      setEarlierOffset(page.startOffset);
      setHasEarlier(page.hasEarlier);
      setInvalidLines((current) => current + page.invalidLines);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!container) return;
          const added = container.scrollHeight - previousHeight;
          if (added > 0) container.scrollTop = previousTop + added;
        });
      });
    } catch (cause) {
      addToast(String(cause), "warn");
    } finally {
      setLoadingEarlier(false);
    }
  }, [addToast, earlierOffset, hasEarlier, loadingEarlier, selectedId]);

  const jumpToLatest = useCallback(() => {
    if (!selected) return;
    if (!recentMode && !transcriptEof) {
      void loadMessages(selected.id, true);
      return;
    }
    setTranscriptBottomSignal((value) => value + 1);
  }, [loadMessages, recentMode, selected, transcriptEof]);

  useEffect(() => {
    if (!selectedId) return;
    setStored(LAST_KEY, selectedId);
    setOpenedTabs((current) =>
      current.includes(selectedId) ? current : [...current, selectedId],
    );
  }, [selectedId]);

  useEffect(() => {
    setPromptPickerOpen(false);
    setPromptPickerQuery("");
  }, [selectedId, view]);

  useEffect(() => {
    setStored(TABS_KEY, JSON.stringify(openedTabs));
  }, [openedTabs]);

  useEffect(() => {
    setStored(ALIASES_KEY, JSON.stringify(aliases));
  }, [aliases]);

  useEffect(() => {
    setStored(
      IGNORED_PROJECTS_KEY,
      JSON.stringify([...ignoredProjects]),
    );
  }, [ignoredProjects]);

  useEffect(() => {
    setStored(
      FILTERS_KEY,
      JSON.stringify({ filter, sort, tagFilter, modelFilter, dateFilter }),
    );
  }, [dateFilter, filter, modelFilter, sort, tagFilter]);  useEffect(() => {
    setStored(
      PROJECT_RUN_CONFIGS_KEY,
      JSON.stringify(projectConfigs),
    );
  }, [projectConfigs]);

  useEffect(() => {
    setStored(
      PROMPT_TEMPLATES_KEY,
      JSON.stringify(promptTemplates),
    );
  }, [promptTemplates]);

  useEffect(() => {
    setStored(QUEUE_KEY, JSON.stringify(queuedPrompts));
  }, [queuedPrompts]);

  useEffect(() => {
    if (livePersistTimerRef.current !== null) {
      window.clearTimeout(livePersistTimerRef.current);
      livePersistTimerRef.current = null;
    }
    const timer = window.setTimeout(() => persistActiveRuns(liveRuns), 400);
    return () => window.clearTimeout(timer);
  }, [liveRuns]);

  useEffect(() => {
    pruneLiveText(new Set(Object.keys(liveRuns)));
  }, [liveRuns]);

  useEffect(() => {
    const save = () => {
      persistActiveRuns(liveRunsRef.current);
      setStored(
        DRAFTS_KEY,
        JSON.stringify(composerDraftsRef.current),
      );
      setStored(
        QUEUE_KEY,
        JSON.stringify(queuedPromptsRef.current),
      );
    };
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, []);

  useEffect(() => {
    setStored(
      RUN_SETTINGS_KEY,
      JSON.stringify({ model: runModel, permissionMode: runPermissionMode }),
    );
  }, [runModel, runPermissionMode]);

  useEffect(() => {
    setStored(PERMISSION_RULES_KEY, JSON.stringify(permissionRules));
    // Keep warm SDK hosts in sync so deleting/clearing a rule revokes it
    // immediately instead of waiting for the host to be recreated.
    void invoke("sync_sdk_permission_rules", { rules: permissionRules }).catch(
      () => undefined,
    );
  }, [permissionRules]);

  useEffect(() => {
    setStored(PERMISSION_AUDIT_KEY, JSON.stringify(permissionAudit));
  }, [permissionAudit]);

  useEffect(() => {
    const preload = () => {
      preloadView("insights");
      preloadView("tags");
      preloadView("settings");
    };
    const idle = window as unknown as {
      requestIdleCallback?: (
        callback: () => void,
        options?: { timeout: number },
      ) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (idle.requestIdleCallback) {
      const id = idle.requestIdleCallback(preload, { timeout: 3000 });
      return () => idle.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(preload, 1200);
    return () => window.clearTimeout(timer);
  }, [preloadView]);

  useEffect(() => {
    setStored(RUN_HISTORY_KEY, JSON.stringify(runHistory.slice(0, 80)));
  }, [runHistory]);

  useLayoutEffect(() => {
    applyTheme(preferences.themeMode);
  }, [preferences.themeMode, systemDark]);

  useEffect(() => {
    setStored(PREFS_KEY, JSON.stringify(preferences));
  }, [preferences, systemDark]);

  useEffect(() => {
    if (import.meta.env.VITE_TAURI_MOCK === "1") return;
    const win = getCurrentWindow();
    try {
      const saved = JSON.parse(localStorage.getItem(WINDOW_KEY) || "null");
      if (
        saved &&
        Number.isFinite(saved.width) &&
        Number.isFinite(saved.height) &&
        Number.isFinite(saved.x) &&
        Number.isFinite(saved.y)
      ) {
        void (async () => {
          let width = saved.width;
          let height = saved.height;
          let x = saved.x;
          let y = saved.y;
          let resetToDefault = false;
          // Tauri's monitor work area includes the macOS Dock, so also compare
          // against the WebView screen metrics. A saved frame that fills the
          // screen is a transient maximize/fullscreen frame from an older
          // build; restoring it looks like a window stuck at screen size.
          if (
            width >= window.screen.availWidth - 8 &&
            height >= window.screen.availHeight - 8
          ) {
            width = 965;
            height = 784;
            resetToDefault = true;
          }
          const monitors = await availableMonitors().catch(() => []);
          if (monitors.length) {
            const areas = monitors.map((monitor) => {
              const scale = monitor.scaleFactor;
              return {
                x: monitor.workArea.position.x / scale,
                y: monitor.workArea.position.y / scale,
                width: monitor.workArea.size.width / scale,
                height: monitor.workArea.size.height / scale,
              };
            });
            const current = areas.find(
              (area) =>
                saved.x + 80 > area.x &&
                saved.x < area.x + area.width - 80 &&
                saved.y + 40 > area.y &&
                saved.y < area.y + area.height - 40,
            );
            const target = current || areas[0];
            // A saved frame that fills the work area is a transient zoom /
            // fullscreen frame from an older build. Fall back to the default
            // layout instead of restoring what looks like a stuck window.
            if (width >= target.width - 8 && height >= target.height - 8) {
              width = 965;
              height = 784;
              resetToDefault = true;
            }
            width = Math.max(720, Math.min(width, target.width));
            height = Math.max(560, Math.min(height, target.height));
            if (current && !resetToDefault) {
              x = Math.min(
                Math.max(x, target.x),
                target.x + target.width - width,
              );
              y = Math.min(
                Math.max(y, target.y),
                target.y + target.height - height,
              );
            } else {
              x = Math.round(
                target.x + Math.max(0, (target.width - width) / 2),
              );
              y = Math.round(
                target.y + Math.max(0, (target.height - height) / 2),
              );
            }
          }
          await win.setSize(new LogicalSize(width, height));
          await win.setPosition(new LogicalPosition(x, y));
        })().catch(() => undefined);
      }
    } catch {
      // Ignore invalid geometry.
    }
    let disposed = false;
    let timer = 0;
    let unlisten: Array<() => void> = [];
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (disposed) return;
        void (async () => {
          try {
            // Never persist transient zoom/fullscreen frames: restoring a
            // screen-sized window on the next launch looks like a stuck window.
            if (windowZoomRef.current) return;
            if (await win.isFullscreen().catch(() => false)) return;
            const scale = await win.scaleFactor();
            const size = (await win.innerSize()).toLogical(scale);
            const position = (await win.outerPosition()).toLogical(scale);
            setStored(
              WINDOW_KEY,
              JSON.stringify({
                width: Math.round(size.width),
                height: Math.round(size.height),
                x: Math.round(position.x),
                y: Math.round(position.y),
              }),
            );
          } catch {
            // Geometry persistence is best-effort.
          }
        })();
      }, 220);
    };
    Promise.all([win.onResized(schedule), win.onMoved(schedule)])
      .then((stops) => {
        if (disposed) stops.forEach((stop) => stop());
        else unlisten = stops;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      unlisten.forEach((stop) => stop());
    };
  }, []);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    setStored(STARRED_KEY, JSON.stringify([...starred]));
  }, [starred]);

  useEffect(() => {
    setStored(ARCHIVED_KEY, JSON.stringify([...archived]));
  }, [archived]);

  useEffect(() => {
    setStored(SIDEBAR_COLLAPSED_KEY, sidebarCollapsed ? "1" : "0");
  }, [sidebarCollapsed]);

  useEffect(() => {
    setStored(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
  }, [sidebarWidth]);

  const startSidebarResize = (event: ReactMouseEvent) => {
    if (isNarrow) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    const maxWidth = Math.min(560, window.innerWidth * 0.46);
    const onMove = (moveEvent: MouseEvent) => {
      setSidebarWidth(Math.max(220, Math.min(maxWidth, startWidth + moveEvent.clientX - startX)));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      document.body.classList.remove("is-resizing");
    };
    document.body.classList.add("is-resizing");
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp, { once: true });
  };

  useEffect(() => {
    document.body.classList.toggle("zen", zen);
    document.documentElement.classList.toggle("reduce-motion", Boolean(preferences.reduceMotion));
    return () => {
      document.body.classList.remove("zen");
    };
  }, [preferences.reduceMotion, zen]);

  useEffect(() => {
    const previous = previousViewRef.current;
    previousViewRef.current = view;
    if (view !== "sessions" || previous === "sessions") return;
    const sessionId = selectedRef.current?.id;
    if (!sessionId) return;
    // Returning to sessions always resumes at the newest message. Re-read the
    // tail so messages that arrived while another view was open are included.
    setHasNewMessages(false);
    setTranscriptBottomSignal((value) => value + 1);
    loadMessagesRef.current(sessionId, true, true);
  }, [view]);

  useEffect(() => {
    if (view !== "sessions") return;
    const container = viewScrollRef.current;
    if (!container) return;
    const frame = requestAnimationFrame(() => {
      container.scrollTo({
        top: recentMode ? container.scrollHeight : 0,
        behavior: "auto",
      });
      updateScrollState();
    });
    return () => cancelAnimationFrame(frame);
  }, [messageState, recentMode, selectedId, updateScrollState]);

  const selectSession = useCallback((id: string) => {
    setCompactSidebarOpen(false);
    setSelectedId(id);
    setView("sessions");
    setOpenedTabs((current) => (current.includes(id) ? current : [...current, id]));
  }, []);

  const closeNativeMode = useCallback(async (id: string) => {
    // Remove the terminal surface immediately; stopping screen takes long
    // enough to be visible, and users should not stare at a frozen TUI while
    // the process shuts down.
    beginModeEnter();
    delete nativeActivityRef.current[id];
    delete nativeSubmitAtRef.current[id];
    if (id in nativeSessionsRef.current) {
      const next = { ...nativeSessionsRef.current };
      delete next[id];
      nativeSessionsRef.current = next;
      setNativeSessions(next);
      persistLastNativeSessions(next);
    }
    // Keep the session claim until screen is gone so the structured composer
    // cannot race a TUI that is still shutting down. Do not hold the mode
    // switch / main UI hostage while stop waits behind an in-flight start.
    const stopping = (async () => {
      await invoke("stop_pty", { id: nativePtyId(id) }).catch(
        () => undefined,
      );
      if (sessionClaimsRef.current.get(id)?.mode === "native") {
        sessionClaimsRef.current.delete(id);
      }
    })();
    nativeStopPromisesRef.current[id] = stopping;
    void stopping.finally(() => {
      if (nativeStopPromisesRef.current[id] === stopping) {
        delete nativeStopPromisesRef.current[id];
      }
    });
    // start_pty may still be in flight when the user quickly switches back to
    // structured mode. If it creates a screen after stop_pty has already run,
    // clean that orphan up -- unless the user reopened the same terminal.
    window.setTimeout(() => {
      if (nativeSessionsRef.current[id]) return;
      void invoke("stop_pty", { id: nativePtyId(id) }).catch(
        () => undefined,
      );
    }, 4_000);
  }, [beginModeEnter]);

  useEffect(() => {
    const minutes = Number(preferences.termIdleMinutes) || 0;
    if (minutes <= 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      for (const id of Object.keys(nativeSessionsRef.current)) {
        const visible =
          viewRef.current === "sessions" && selectedRef.current?.id === id;
        if (visible) continue;
        const last = nativeActivityRef.current[id] || 0;
        if (last && now - last >= minutes * 60_000) {
          void closeNativeMode(id);
        }
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [closeNativeMode, preferences.termIdleMinutes]);

  const requestCloseNativeMode = useCallback((id: string) => {
    if (!nativeSessionsRef.current[id]) return;
    nativeAutoOpenBlockedRef.current.add(id);
    setPendingNativeClose(id);
  }, []);

  const dismissNativeRestore = useCallback(() => {
    setNativeRestoreCandidates({});
    // Keep the currently attached terminals discoverable on the next launch.
    persistLastNativeSessions(nativeSessionsRef.current);
  }, []);

  const restoreLastNativeSessions = useCallback(() => {
    const next = { ...nativeSessionsRef.current };
    const restored: string[] = [];
    for (const [id, cwd] of Object.entries(nativeRestoreCandidates)) {
      if (
        next[id] ||
        sessionClaimsRef.current.has(id) ||
        !allViews.some((session) => session.id === id && !session.live)
      ) {
        continue;
      }
      sessionClaimsRef.current.set(id, { mode: "native" });
      next[id] = cwd;
      restored.push(id);
    }
    setNativeRestoreCandidates({});
    if (!restored.length) {
      persistLastNativeSessions({});
      addToast(tr("ui.run_session_missing"), "warn");
      return;
    }
    nativeSessionsRef.current = next;
    const now = Date.now();
    for (const id of restored) nativeActivityRef.current[id] = now;
    setNativeSessions(next);
    persistLastNativeSessions(next);
    selectSession(restored[0]);
  }, [
    addToast,
    allViews,
    nativeRestoreCandidates,
    selectSession,
  ]);

  useEffect(() => {
    if (persistentRestoreAttemptedRef.current || !allViews.length) return;
    const candidates = Object.entries(nativeRestoreCandidates).filter(
      ([id]) => allViews.some((session) => session.id === id),
    );
    if (!candidates.length) return;
    persistentRestoreAttemptedRef.current = true;
    void (async () => {
      let info: PersistentPtyInfo;
      try {
        info = await invoke<PersistentPtyInfo>("persistent_pty_info");
      } catch {
        return;
      }
      if (!info?.supported || !info.ids?.length) return;
      const available = new Set(info.ids);
      const next = { ...nativeSessionsRef.current };
      const restored: string[] = [];
      for (const [id, cwd] of candidates) {
        if (Object.keys(next).length >= nativeTerminalLimit) break;
        if (!(id in nativeRestoreCandidatesRef.current)) continue;
        if (next[id] || !available.has(id)) continue;
        if (sessionClaimsRef.current.has(id)) continue;
        sessionClaimsRef.current.set(id, { mode: "native" });
        nativeActivityRef.current[id] = Date.now();
        next[id] = cwd;
        restored.push(id);
      }
      if (!restored.length) return;
      nativeSessionsRef.current = next;
      setNativeSessions(next);
      // Keep missing candidates discoverable if the app exits before the
      // user decides whether to relaunch them.
      persistLastNativeSessions({ ...nativeRestoreCandidatesRef.current, ...next });
      setNativeRestoreCandidates((current) => {
        const remaining = { ...current };
        for (const id of restored) delete remaining[id];
        return remaining;
      });
      addToast(
        tr("msg.native_terminals_reattached", { count: restored.length }),
      );
      selectSession(restored[0]);
    })();
  }, [
    addToast,
    allViews,
    nativeRestoreCandidates,
    nativeTerminalLimit,
    selectSession,
  ]);

  const tabHasActiveWork = useCallback(
    (id: string) => {
      if (nativeSessionsRef.current[id]) return true;
      if (
        Object.values(liveRunsRef.current).some(
          (run) =>
            run.sessionId === id &&
            (run.status === "running" || run.status === "stopping"),
        )
      ) {
        return true;
      }
      if ((queuedPromptsRef.current[id] || []).length) return true;
      if (permissionQueueRef.current.some((item) => item.sessionId === id)) {
        return true;
      }
      const session = allViews.find((item) => item.id === id);
      return session?.status === "busy" || session?.status === "waiting";
    },
    [allViews],
  );

  const openSessionMenu = useCallback(
    (id: string, x: number, y: number) => setSessionMenu({ id, x, y }),
    [],
  );

  const openNativeMode = useCallback(
    async (session: SessionView, allowQueue = false) => {
      if (sessionModesRef.current[session.id] !== "native") {
        addToast(tr("ui.mode_locked_structured"), "warn");
        return;
      }
      if (!session.cwd) {
        addToast(tr("ui.working_directory_unavailable"), "warn");
        return;
      }
      if (nativeSessionsRef.current[session.id]) {
        selectSession(session.id);
        return;
      }
      if (sessionClaimsRef.current.get(session.id)?.mode === "external") {
        addToast(tr("ui.external_terminal_running"), "warn");
        return;
      }
      // A previous native terminal may still be shutting down in the
      // background. Finish it before starting another screen for the same
      // session, otherwise the two screen operations fight over one name.
      const pendingStop = nativeStopPromisesRef.current[session.id];
      if (pendingStop) await pendingStop;
      if (Object.keys(nativeSessionsRef.current).length >= nativeTerminalLimit) {
        addToast(tr("ui.native_limit", { count: nativeTerminalLimit }), "warn");
        return;
      }
      const active = Object.values(liveRunsRef.current).some(
        (run) =>
          run.sessionId === session.id &&
          (run.status === "running" || run.status === "stopping"),
      );
      if (active) {
        addToast(tr("ui.native_stop_first"), "warn");
        return;
      }
      if (!allowQueue && (queuedPromptsRef.current[session.id] || []).length) {
        addToast(tr("ui.native_queue_first"), "warn");
        return;
      }
      if (sessionClaimsRef.current.has(session.id)) {
        addToast(tr("ui.session_already_running"), "warn");
        return;
      }
      sessionClaimsRef.current.set(session.id, { mode: "native" });
      // A persistent SDK host can keep the session's live marker around after
      // its turn finished. Close our own idle host before treating live as an
      // external-terminal conflict.
      const closeOwnSdkHost = async () => {
        try {
          const closed = await invoke<{ closed?: boolean }>(
            "sdk_close_session",
            { sessionId: session.id },
          );
          return Boolean(closed?.closed);
        } catch {
          return false;
        }
      };
      let live = Boolean(session.live);
      if (live && (await closeOwnSdkHost())) live = false;
      if (!live) {
        // The backend ignores Claude processes owned by this app's screen
        // sessions, so this only reports a real external terminal.
        live = await invoke<boolean>("is_session_live", {
          sessionId: session.id,
        }).catch(() => false);
      }
      if (live) {
        // A process that was just closed can remain in Claude's live registry
        // for a moment. Poll briefly before surfacing a conflict.
        let external = true;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const stillLive = await invoke<boolean>("is_session_live", {
            sessionId: session.id,
          }).catch(() => false);
          if (!stillLive) {
            external = false;
            break;
          }
          await new Promise((resolve) =>
            window.setTimeout(resolve, 150),
          );
        }
        if (external) {
          sessionClaimsRef.current.delete(session.id);
          addToast(tr("ui.native_external_conflict"), "warn");
          return;
        }
      }
      beginModeEnter();
      const nextNative = {
        ...nativeSessionsRef.current,
        [session.id]: session.cwd,
      };
      nativeSessionsRef.current = nextNative;
      nativeActivityRef.current[session.id] = Date.now();
      setNativeSessions(nextNative);
      persistLastNativeSessions(nextNative);
      setNativeRestoreCandidates((current) => {
        if (!(session.id in current)) return current;
        const remaining = { ...current };
        delete remaining[session.id];
        return remaining;
      });
      if (selectedRef.current?.id === session.id) {
        selectSession(session.id);
      }
    },
    [addToast, beginModeEnter, nativeTerminalLimit, selectSession],
  );

  const nativeSessionIsBusy = useCallback(
    (id: string) => {
      const session = allViews.find((item) => item.id === id);
      // The live registry is authoritative for the TUI's turn state. Do not
      // infer busyness from prompt redraws/output: an idle Claude prompt can
      // repaint at any time. Use the live registry plus the Enter-submission
      // grace window below instead.
      if (
        session?.live &&
        (session.live.status === "busy" ||
          session.live.status === "waiting")
      ) {
        return true;
      }
      // A freshly submitted prompt may not have reached the registry yet.
      // Track Enter explicitly instead of treating arbitrary redraws as work.
      const submittedAt = nativeSubmitAtRef.current[id] || 0;
      return Date.now() - submittedAt < 900;
    },
    [allViews],
  );

  const structuredSessionIsBusy = useCallback((id: string) => {
    if (
      Object.values(liveRunsRef.current).some(
        (run) =>
          run.sessionId === id &&
          (run.status === "running" || run.status === "stopping"),
      )
    ) {
      return true;
    }
    return permissionQueueRef.current.some((item) => item.sessionId === id);
  }, []);


  const chooseSessionMode = useCallback(async () => {
    const sessionId = modeChoiceSessionId;
    const session =
      allViews.find((item) => item.id === sessionId) ||
      sidebarSessions.find((item) => item.id === sessionId) ||
      null;
    if (!session || !sessionId || modeChoiceBusy) return;
    const mode = modeChoiceDraft;
    if (
      mode === "native" &&
      structuredSessionIsBusy(sessionId)
    ) {
      addToast(tr("ui.mode_choose_stop_first"), "warn");
      return;
    }
    if (
      mode === "structured" &&
      nativeSessionsRef.current[sessionId] &&
      nativeSessionIsBusy(sessionId)
    ) {
      addToast(tr("ui.mode_choose_stop_native_first"), "warn");
      return;
    }
    setModeChoiceBusy(true);
    try {
      await persistSessionMode(sessionId, mode);
      if (mode === "structured" && nativeSessionsRef.current[sessionId]) {
        await closeNativeMode(sessionId);
      }
      nativeAutoOpenBlockedRef.current.delete(sessionId);
      nativeAutoAttemptedRef.current.delete(sessionId);
      if (mode === "native") {
        await openNativeMode(session, true);
        if (!nativeSessionsRef.current[sessionId]) {
          nativeAutoOpenBlockedRef.current.add(sessionId);
        }
      }
      setModeChoiceSessionId(null);
      addToast(
        mode === "native"
          ? tr("ui.mode_locked_native")
          : tr("ui.mode_locked_structured"),
      );
    } catch (cause) {
      addToast(String(cause), "warn");
    } finally {
      setModeChoiceBusy(false);
    }
  }, [
    addToast,
    allViews,
    closeNativeMode,
    modeChoiceBusy,
    modeChoiceDraft,
    modeChoiceSessionId,
    nativeSessionIsBusy,
    openNativeMode,
    persistSessionMode,
    sidebarSessions,
    structuredSessionIsBusy,
  ]);

  const dismissModeChoice = useCallback(() => {
    const untyped = modeChoiceSessionId;
    if (!untyped || modeChoiceBusy) return;
    setModeChoiceSessionId(null);
    setModeChoiceDraft("structured");
    setModeChoiceDismissedFor(untyped);
    const fallback =
      openedTabs.find(
        (id) =>
          id !== untyped &&
          sessionModesRef.current[id] &&
          allViews.some((session) => session.id === id),
      ) ||
      allViews.find(
        (session) => session.id !== untyped && sessionModesRef.current[session.id],
      )?.id ||
      null;
    setSelectedId(fallback);
  }, [allViews, modeChoiceBusy, modeChoiceSessionId, openedTabs]);

  useEffect(() => {
    setModeChoiceDismissedFor(null);
  }, [selectedId]);

  useEffect(() => {
    if (!sessionModesLoaded || !selected || view !== "sessions") return;
    if (selectedIsDraft) return;
    if (modeChoiceDismissedFor === selected.id) return;
    if (sessionModesRef.current[selected.id]) {
      if (modeChoiceSessionId === selected.id) setModeChoiceSessionId(null);
      return;
    }
    if (modeChoiceSessionId === selected.id) return;
    setModeChoiceDraft(
      nativeSessionsRef.current[selected.id] ||
        selected.external ||
        Boolean(nativeRestoreCandidatesRef.current[selected.id])
        ? "native"
        : "structured",
    );
    setModeChoiceSessionId(selected.id);
  }, [
    modeChoiceDismissedFor,
    modeChoiceSessionId,
    selected,
    selectedIsDraft,
    sessionModesLoaded,
    view,
  ]);

  const retryNativeLaunch = useCallback(() => {
    const session = selectedRef.current;
    if (!session) return;
    nativeAutoOpenBlockedRef.current.delete(session.id);
    nativeAutoAttemptedRef.current.delete(session.id);
    void openNativeMode(session, true);
  }, [openNativeMode]);

  useEffect(() => {
    if (!sessionModesLoaded || view !== "sessions" || !selected) return;
    if (selectedMode !== "native") return;
    if (nativeAutoOpenBlockedRef.current.has(selected.id)) return;
    if (nativeAutoAttemptedRef.current.has(selected.id)) return;
    if (nativeSessionsRef.current[selected.id]) return;
    nativeAutoAttemptedRef.current.add(selected.id);
    void openNativeMode(selected, true);
  }, [openNativeMode, selected, selectedMode, sessionModesLoaded, view]);

  const exitBackgroundProcess = useCallback(async (targetId?: string) => {
    const session = targetId
      ? allViewsRef.current.find((item) => item.id === targetId) ?? null
      : selectedRef.current;
    if (!session) return;
    if (nativeSessionsRef.current[session.id]) {
      requestCloseNativeMode(session.id);
      return;
    }
    if (!session.live) {
      addToast(tr("ui.no_background_process"), "warn");
      return;
    }
    if (externalSessions[session.id]) {
      addToast(tr("ui.external_terminal_exit_hint"), "warn");
      return;
    }
    if (structuredSessionIsBusy(session.id)) {
      addToast(tr("ui.stop_before_exit_process"), "warn");
      return;
    }
    try {
      const closed = await invoke<{ closed?: boolean }>("sdk_close_session", {
        sessionId: session.id,
      });
      if (closed?.closed) {
        addToast(tr("ui.background_process_exited"));
        void refreshLive();
      } else {
        addToast(tr("ui.external_terminal_exit_hint"), "warn");
      }
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  }, [
    addToast,
    externalSessions,
    refreshLive,
    requestCloseNativeMode,
    structuredSessionIsBusy,
  ]);

  useEffect(() => {
    let disposed = false;
    let listener: { unregister: () => Promise<void> } | undefined;
    void onAction((event) => {
      const sessionId = event.notification?.extra?.sessionId;
      if (typeof sessionId !== "string") return;
      selectSession(sessionId);
      const window = getCurrentWindow();
      void window.show().catch(() => undefined);
      void window.unminimize().catch(() => undefined);
      void window.setFocus().catch(() => undefined);
    })
      .then((registered) => {
        if (disposed) void registered.unregister();
        else listener = registered;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      void listener?.unregister();
    };
  }, [selectSession]);

  const openMessageHit = useCallback(
    (sessionId: string, messageId: string) => {
      messageJumpAttempt.current = null;
      setSearchTarget({ sessionId, messageId });
      selectSession(sessionId);
    },
    [selectSession],
  );

  useEffect(() => {
    if (searchTarget && selectedId && selectedId !== searchTarget.sessionId) {
      setSearchTarget(null);
    }
  }, [searchTarget, selectedId]);

  useEffect(() => {
    if (!searchTarget || selectedId !== searchTarget.sessionId) return;
    if (loadedSessionId !== searchTarget.sessionId) return;
    if (messages.some((message) => message.id === searchTarget.messageId)) return;
    const key = `${searchTarget.sessionId}:${searchTarget.messageId}`;
    if (messageJumpAttempt.current === key) return;
    messageJumpAttempt.current = key;
    const request = ++messageRequest.current;
    invoke<MessageDto[]>("get_session_messages_full", {
      sessionId: searchTarget.sessionId,
    })
      .then((list) => {
        if (
          messageRequest.current !== request ||
          selectedRef.current?.id !== searchTarget.sessionId
        ) {
          return;
        }
        const index = list.findIndex(
          (message) => message.id === searchTarget.messageId,
        );
        if (index >= 0) {
          // Show a window around the hit instead of either the capped head
          // (which hid the newest messages) or a potentially huge full list.
          const start = Math.max(0, index - 300);
          const end = Math.min(list.length, index + 300);
          setMessages(list.slice(start, end));
          setRecentMode(false);
          setNextOffset(null);
          // Keep "jump to latest" able to reload the tail.
          setTranscriptEof(false);
          setEarlierOffset(null);
          setHasEarlier(false);
          setInvalidLines(0);
          setLoadedSessionId(searchTarget.sessionId);
          setMessageState("ready");
        } else {
          addToast(tr("ui.target_message_not_found"), "warn");
        }
      })
      .catch((cause) => addToast(String(cause), "warn"));
  }, [addToast, loadedSessionId, messages, searchTarget, selectedId]);

  useEffect(() => {
    if (
      !searchTarget ||
      selectedId !== searchTarget.sessionId ||
      !messages.some((message) => message.id === searchTarget.messageId)
    ) {
      return;
    }
    const timer = window.setTimeout(() => setSearchTarget(null), 2600);
    return () => window.clearTimeout(timer);
  }, [messages, searchTarget, selectedId]);

  const closeTabNow = useCallback(
    (id: string) => {
      // A delayed close can fire after another tab was opened or selected.
      // Read the latest values from refs so the timer never clobbers them.
      let next = openedTabsRef.current.filter((value) => value !== id);
      if (selectedIdRef.current === id) {
        const fallback =
          next[next.length - 1] || allSessions.find((session) => session.id !== id)?.id || null;
        if (fallback && !next.includes(fallback)) next = [...next, fallback];
        selectedIdRef.current = fallback;
        setSelectedId(fallback);
      }
      openedTabsRef.current = next;
      setOpenedTabs(next);
    },
    [allSessions],
  );

  const closeTabsNow = useCallback(
    (ids: string[], fallbackId?: string | null) => {
      const targets = new Set(ids);
      if (!targets.size) return;
      let next = openedTabsRef.current.filter((id) => !targets.has(id));
      if (selectedIdRef.current && targets.has(selectedIdRef.current)) {
        const fallback =
          fallbackId && !targets.has(fallbackId)
            ? fallbackId
            : next[next.length - 1] ||
              allSessions.find((session) => !targets.has(session.id))?.id ||
              null;
        if (fallback && !next.includes(fallback)) next = [...next, fallback];
        selectedIdRef.current = fallback;
        setSelectedId(fallback);
      }
      openedTabsRef.current = next;
      setOpenedTabs(next);
    },
    [allSessions],
  );

  const closeTab = useCallback(
    (id: string) => {
      if (preferences.reduceMotion) {
        closeTabNow(id);
        return;
      }
      if (closeTabTimerRef.current) {
        window.clearTimeout(closeTabTimerRef.current);
        // Only one close animation runs at a time. Commit the previous one
        // immediately instead of silently cancelling it.
        const pending = closingTabRef.current;
        if (pending && pending !== id) closeTabNow(pending);
      }
      closingTabRef.current = id;
      setClosingTabId(id);
      closeTabTimerRef.current = window.setTimeout(() => {
        closeTabTimerRef.current = null;
        closingTabRef.current = null;
        setClosingTabId(null);
        closeTabNow(id);
      }, 400);
    },
    [closeTabNow, preferences.reduceMotion],
  );

  const toggleStar = useCallback(
    (id: string) => {
      const wasStarred = starred.has(id);
      setStarred((current) => {
        const next = new Set(current);
        if (wasStarred) next.delete(id);
        else next.add(id);
        return next;
      });
      addToast(
        wasStarred
          ? tr("ui.removed_from_favorites")
          : tr("ui.added_to_favorites"),
      );
    },
    [addToast, starred],
  );

  const updateProjectConfig = useCallback(
    (project: string, patch: Partial<ProjectRunConfig>) => {
      setProjectConfigs((current) => ({
        ...current,
        [project]: { ...(current[project] || {}), ...patch },
      }));
    },
    [],
  );

  const savePromptTemplate = useCallback(
    (draft: { id?: string; name: string; text: string }) => {
      const name = draft.name.trim();
      const text = draft.text.trim();
      if (!name || !text) return;
      const now = Date.now();
      setPromptTemplates((current) => {
        if (draft.id) {
          return current.map((template) =>
            template.id === draft.id
              ? { ...template, name, text, updatedAt: now }
              : template,
          );
        }
        return [
          {
            id: newPromptTemplateId(),
            name,
            text,
            createdAt: now,
            updatedAt: now,
          },
          ...current,
        ];
      });
      addToast(tr("ui.template_saved"));
    },
    [addToast],
  );

  const insertPromptTemplate = useCallback(
    (template: PromptTemplate) => {
      const text = fillTemplate(
        template.text,
        templateVariables(selectedRef.current, env?.home || ""),
      );
      composerRef.current?.insertBlock(text);
      setPromptPickerOpen(false);
      setPromptPickerQuery("");
    },
    [env?.home],
  );

  const changeComposerModel = useCallback((value: string) => {
    const session = selectedRef.current;
    const project = session?.project;
    if (project && projectConfigsRef.current[project]) {
      updateProjectConfig(project, { model: value });
    } else {
      setRunModel(value);
    }
  }, [updateProjectConfig]);

  const changeComposerPermission = useCallback(
    (value: string) => {
      const session = selectedRef.current;
      const project = session?.project;
      if (project && projectConfigsRef.current[project]) {
        updateProjectConfig(project, { permissionMode: value });
      } else {
        setRunPermissionMode(value);
      }
    },
    [updateProjectConfig],
  );

  const deletePromptTemplate = useCallback(
    (id: string) => {
      setPromptTemplates((current) =>
        current.filter((template) => template.id !== id),
      );
      addToast(tr("ui.template_deleted"));
    },
    [addToast],
  );

  const archiveSession = useCallback(
    (id: string, restore = false) => {
      if (!restore && starred.has(id)) {
        addToast(tr("ui.starred_cannot_archive"), "warn");
        return;
      }
      if (!restore && sessionClaimsRef.current.has(id)) {
        addToast(tr("ui.session_already_running"), "warn");
        return;
      }
      setArchived((current) => {
        const next = new Set(current);
        if (restore) next.delete(id);
        else next.add(id);
        return next;
      });
      setFilter(restore ? "all" : filter);
      addToast(
        restore
          ? tr("ui.restored_to_session_list")
          : tr("ui.archived_jsonl_files_were_not_modified"),
      );
    },
    [addToast, filter, starred],
  );

  const restoreArchivedSession = useCallback(
    (id: string) => archiveSession(id, true),
    [archiveSession],
  );

  const toggleBatchMode = useCallback(() => {
    setBatchMode((value) => {
      if (value) setBatchSelected(new Set());
      return !value;
    });
  }, []);

  const toggleBatchSelect = useCallback((id: string) => {
    setBatchSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const exportJson = useCallback(async (filename: string, data: unknown) => {
    try {
      const picked = await saveDialog({
        title: tr("ui.export_json"),
        defaultPath: filename,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof picked !== "string" || !picked.trim()) return;
      const target = picked.endsWith(".json") ? picked : `${picked}.json`;
      await invoke("write_export_file", {
        path: target,
        contents: JSON.stringify(data, null, 2),
      });
      addToast(
        tr("msg.exported_file", { file: target.split("/").pop() ?? "" }),
      );
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  }, [addToast]);

  const batchArchive = useCallback(() => {
    if (!batchSelected.size) return;
    const starredSkipped = [...batchSelected].filter((id) =>
      starred.has(id),
    ).length;
    const runningSkipped = [...batchSelected].filter(
      (id) => sessionClaimsRef.current.has(id),
    ).length;
    const allowed = new Set(
      [...batchSelected].filter(
        (id) =>
          !starred.has(id) && !sessionClaimsRef.current.has(id),
      ),
    );
    if (!allowed.size) {
      addToast(
        starredSkipped
          ? tr("ui.starred_cannot_archive")
          : tr("ui.session_already_running"),
        "warn",
      );
      return;
    }
    setArchived((current) => {
      const next = new Set(current);
      for (const id of allowed) next.add(id);
      return next;
    });
    addToast(
      starredSkipped
        ? tr("msg.batch_archived_skipped_starred", {
            count: allowed.size,
            skipped: starredSkipped,
          })
        : tr("msg.batch_archived", { count: allowed.size }),
    );
    if (runningSkipped) {
      addToast(tr("ui.session_already_running"), "warn");
    }
    setBatchSelected(new Set());
  }, [addToast, batchSelected, starred]);

  const batchAddTag = async () => {
    const value = batchTagValue.trim();
    if (!value || !batchSelected.size) return;
    try {
      let tag = tags.find((item) => item.name.toLowerCase() === value.toLowerCase());
      if (!tag) {
        tag = await invoke<TagSummary>("create_tag", { name: value, color: null });
      }
      for (const sessionId of batchSelected) {
        await invoke("set_session_tag", {
          sessionId,
          tagId: tag.id,
          enabled: true,
        });
      }
      await reloadTagData();
      addToast(
        tr("msg.batch_tagged", { count: batchSelected.size, name: tag.name }),
      );
      setBatchTagOpen(false);
      setBatchTagValue("");
      setBatchSelected(new Set());
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  const batchExport = useCallback(async () => {
    if (!batchSelected.size) return;
    try {
      const items = [];
      for (const id of batchSelected) {
        const session = allViews.find((item) => item.id === id);
        if (!session) continue;
        const sessionMessages = await invoke<MessageDto[]>(
          "get_session_messages_full",
          { sessionId: id },
        );
        items.push({ ...session, messages: sessionMessages });
      }
      await exportJson(`claude-sessions-${items.length}.json`, items);
      setBatchSelected(new Set());
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  }, [addToast, allViews, batchSelected, exportJson]);

  const batchDeleteIds = useMemo(
    () => [...batchSelected].filter((id) => archived.has(id)),
    [archived, batchSelected],
  );

  const requestBatchDelete = useCallback(() => {
    if (!batchSelected.size) return;
    if (!batchDeleteIds.length) {
      addToast(tr("ui.batch_delete_only_archived"), "warn");
      return;
    }
    setBatchDeleteOpen(true);
  }, [addToast, batchDeleteIds.length, batchSelected.size]);

  const confirmBatchDelete = async () => {
    if (batchDeleteBusy || !batchDeleteIds.length) return;
    setBatchDeleteBusy(true);
    const deleted: string[] = [];
    const skipped: string[] = [];
    try {
      for (const sessionId of batchDeleteIds) {
        if (sessionClaimsRef.current.has(sessionId)) {
          skipped.push(sessionId);
          continue;
        }
        try {
          await invoke("delete_session", { sessionId });
          deleted.push(sessionId);
        } catch {
          skipped.push(sessionId);
        }
      }
      if (deleted.length) {
        const deletedSet = new Set(deleted);
        setArchived((current) => {
          const next = new Set(current);
          for (const id of deleted) next.delete(id);
          return next;
        });
        setStarred((current) => {
          const next = new Set(current);
          for (const id of deleted) next.delete(id);
          return next;
        });
        setOpenedTabs((current) =>
          current.filter((id) => !deletedSet.has(id)),
        );
        setSelectedId((current) =>
          current && deletedSet.has(current) ? null : current,
        );
        setBatchSelected((current) => {
          const next = new Set(current);
          for (const id of deleted) next.delete(id);
          return next;
        });
        addToast(tr("msg.batch_deleted", { count: deleted.length }));
        await refreshIndex(true);
      }
      if (skipped.length) {
        addToast(
          tr("msg.batch_delete_skipped", { count: skipped.length }),
          "warn",
        );
      }
      setBatchDeleteOpen(false);
    } finally {
      setBatchDeleteBusy(false);
    }
  };

  const handleBatchAction = useCallback(
    (action: "tag" | "archive" | "export" | "delete") => {
      if (action === "tag") setBatchTagOpen(true);
      else if (action === "archive") batchArchive();
      else if (action === "delete") requestBatchDelete();
      else void batchExport();
    },
    [batchArchive, batchExport, requestBatchDelete],
  );

  const deleteSessionPermanently = async () => {
    if (!pendingDeleteSession) return;
    if (sessionClaimsRef.current.has(pendingDeleteSession)) {
      addToast(tr("ui.session_already_running"), "warn");
      return;
    }
    setDeletingSession(true);
    try {
      await invoke("delete_session", { sessionId: pendingDeleteSession });
      const deletedId = pendingDeleteSession;
      setArchived((current) => {
        const next = new Set(current);
        next.delete(deletedId);
        return next;
      });
      setStarred((current) => {
        const next = new Set(current);
        next.delete(deletedId);
        return next;
      });
      setOpenedTabs((current) => current.filter((id) => id !== deletedId));
      setSelectedId((current) => (current === deletedId ? null : current));
      setPendingDeleteSession(null);
      addToast(tr("ui.session_permanently_deleted"));
      await refreshIndex(true);
    } catch (cause) {
      addToast(String(cause), "warn");
    } finally {
      setDeletingSession(false);
    }
  };

  const toggleTheme = useCallback(() => {
    const id = resolvedTheme(preferences.themeMode);
    setPref(
      "themeMode",
      THEMES[id]?.kind === "dark" ? DEFAULT_THEME : DEFAULT_DARK_THEME,
    );
  }, [preferences.themeMode, setPref]);

  const openTagModal = (type: TagModalType, tag?: TagSummary) => {
    setModalValue(tag?.name || "");
    setModalColor(tag?.color || `t${tags.length % TAG_COLORS.length}`);
    setMergeTargetId(tags.find((item) => item.id !== tag?.id)?.id || "");
    setModal({ type, tag });
  };

  const confirmModal = async () => {
    if (!modal) return;
    try {
      if (modal.type === "create") {
        const created = await invoke<TagSummary>("create_tag", {
          name: modalValue,
          color: modalColor,
        });
        setTagSelected(created.name);
        addToast(
          tr("msg.created_tag", { name: created.name }),
        );
      } else if (modal.type === "rename" && modal.tag) {
        await invoke("rename_tag", { id: modal.tag.id, name: modalValue });
        if (modalColor !== modal.tag.color) {
          await invoke("set_tag_color", { id: modal.tag.id, color: modalColor });
        }
        setTagSelected(modalValue.trim());
        addToast(tr("ui.tag_saved"));
      } else if (modal.type === "delete" && modal.tag) {
        await invoke("delete_tag", { id: modal.tag.id });
        if (tagSelected === modal.tag.name) setTagSelected(null);
        addToast(tr("msg.deleted_tag", { name: modal.tag.name }));
      } else if (modal.type === "merge" && modal.tag) {
        const target = tags.find((item) => item.id === mergeTargetId);
        if (!target) {
          throw new Error(tr("ui.choose_a_target_tag_to_merge_into"));
        }
        await invoke("merge_tags", {
          targetId: target.id,
          sourceId: modal.tag.id,
        });
        setTagSelected(target.name);
        addToast(
          tr("msg.merged_tags", {
            source: modal.tag.name,
            target: target.name,
          }),
        );
      }
      setModal(null);
      await reloadTagData();
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  const addTagToSession = async (sessionId: string, name: string) => {
    const value = name.trim();
    if (!value) return;
    try {
      let tag = tags.find(
        (item) => item.name.toLowerCase() === value.toLowerCase(),
      );
      if (!tag) {
        tag = await invoke<TagSummary>("create_tag", { name: value, color: null });
      }
      await invoke("set_session_tag", {
        sessionId,
        tagId: tag.id,
        enabled: true,
      });
      await reloadTagData();
      addToast(tr("msg.added_tag", { name: tag.name }));
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  const assignTag = async (name: string) => {
    if (selected) await addTagToSession(selected.id, name);
  };

  const removeTag = async (sessionId: string, name: string) => {
    const tag = tags.find((item) => item.name === name);
    if (!tag) return;
    try {
      await invoke("set_session_tag", { sessionId, tagId: tag.id, enabled: false });
      await reloadTagData();
      addToast(tr("msg.removed_tag", { name }));
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  const exportSessionById = async (
    sessionId: string,
    format: "json" | "markdown" | "html" = "json",
  ) => {
    const session = allViews.find((item) => item.id === sessionId);
    if (!session) return;
    let sessionMessages: MessageDto[] = [];
    try {
      // Export is expected to be complete, including for the selected
      // session whose in-memory preview may be a recent-message window.
      sessionMessages = await invoke<MessageDto[]>(
        "get_session_messages_full",
        { sessionId },
      );
    } catch {
      // Export the session summary even if transcript preview is unavailable.
    }
    const safeTitle =
      session.title
        .replace(/[\\/:*?"<>|]/g, "_")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80) || `claude-session-${session.id.slice(0, 8)}`;
    if (format === "json") {
      await exportJson(`${safeTitle}.json`, {
        session,
        messages: sessionMessages,
      });
      return;
    }
    const markdown = format === "markdown";
    const contents = markdown
      ? sessionToMarkdown(session, sessionMessages)
      : sessionToHtml(session, sessionMessages);
    try {
      const picked = await saveDialog({
        title: markdown
          ? tr("ui.export_markdown")
          : tr("ui.export_html"),
        defaultPath: `${safeTitle}.${markdown ? "md" : "html"}`,
        filters: [
          {
            name: markdown ? "Markdown" : "HTML",
            extensions: [markdown ? "md" : "html"],
          },
        ],
      });
      if (typeof picked !== "string" || !picked.trim()) return;
      const extension = markdown ? "md" : "html";
      const target = picked.endsWith(`.${extension}`)
        ? picked
        : `${picked}.${extension}`;
      await invoke("write_export_file", { path: target, contents });
      addToast(
        tr("msg.exported_file", { file: target.split("/").pop() ?? "" }),
      );
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  const openRename = (session: SessionView) => {
    setRenameValue(aliases[session.id] || session.title);
    setRenameSessionId(session.id);
  };

  const confirmRename = async () => {
    if (!renameSessionId) return;
    if (sessionClaimsRef.current.has(renameSessionId)) {
      addToast(tr("ui.session_already_running"), "warn");
      return;
    }
    const sessionId = renameSessionId;
    const value = renameValue.trim();
    const setLocalAlias = () => {
      setAliases((current) => {
        const next = { ...current };
        if (value) next[sessionId] = value;
        else delete next[sessionId];
        return next;
      });
      addToast(
        value
          ? tr("msg.session_renamed", { name: value })
          : tr("ui.session_name_reset"),
      );
      setRenameSessionId(null);
    };
    if (!value || !renameWriteback) {
      setLocalAlias();
      return;
    }
    try {
      await invoke("sdk_rename_session", {
        sessionId,
        title: value,
      });
      setAliases((current) => {
        const next = { ...current };
        delete next[sessionId];
        return next;
      });
      setRenameSessionId(null);
      addToast(tr("msg.session_renamed_synced", { name: value }));
      await refreshIndex(true);
    } catch (cause) {
      addToast(String(cause), "warn");
      setLocalAlias();
    }
  };

  const forkSessionById = async (
    sessionId: string,
    upToMessageId?: string,
  ) => {
    if (sessionClaimsRef.current.has(sessionId)) {
      addToast(tr("ui.session_already_running"), "warn");
      return;
    }
    const sourceMode = sessionModesRef.current[sessionId];
    if (!sourceMode) {
      addToast(tr("ui.mode_unselected_hint"), "warn");
      return;
    }
    try {
      const result = await invoke<{ sessionId: string }>("sdk_fork_session", {
        sessionId,
        upToMessageId: upToMessageId || null,
        title: upToMessageId
          ? tr("ui.fork_from_here")
          : `${allViews.find((session) => session.id === sessionId)?.title || ""} (fork)`,
      });
      addToast(tr("msg.session_forked"));
      if (result?.sessionId) {
        // A fork inherits the source mode. Mode is immutable per session.
        await persistSessionMode(result.sessionId, sourceMode);
      }
      const sourceCache = readSdkCache(sessionId);
      if (result?.sessionId && sourceCache) {
        updateSdkCache(result.sessionId, {
          effort: sourceCache.effort,
          thinking: sourceCache.thinking,
          model: sourceCache.model,
        });
      }
      if (result?.sessionId) {
        const sourceMessage = upToMessageId
          ? messagesRef.current.find((message) => message.id === upToMessageId)
          : null;
        await recordSessionBranch(
          result.sessionId,
          sessionId,
          upToMessageId || null,
          upToMessageId ? "message" : "fork",
          sourceMessage?.text ? branchLabel(sourceMessage.text) : null,
        );
      }
      await refreshIndex(true);
      if (result?.sessionId) {
        selectSession(result.sessionId);
        void waitForSession(result.sessionId);
      }
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  const createFork = async (
    sessionId: string,
    upToMessageId: string,
    title: string,
    kind = "fork",
    label = "",
  ): Promise<SessionSummary | null> => {
    if (sessionModesRef.current[sessionId] !== "structured") {
      addToast(tr("ui.mode_locked_native_send"), "warn");
      return null;
    }
    const result = await invoke<{ sessionId: string }>("sdk_fork_session", {
      sessionId,
      upToMessageId,
      title,
    });
    if (!result?.sessionId) return null;
    await persistSessionMode(result.sessionId, "structured");
    const sourceCache = readSdkCache(sessionId);
    if (sourceCache) {
      updateSdkCache(result.sessionId, {
        effort: sourceCache.effort,
        thinking: sourceCache.thinking,
        model: sourceCache.model,
      });
    }
    await recordSessionBranch(
      result.sessionId,
      sessionId,
      upToMessageId || null,
      kind,
      label ? branchLabel(label) : null,
    );
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const list = await refreshIndex(true);
      const found = list?.find((session) => session.id === result.sessionId);
      if (found) return found;
      await new Promise((resolve) => window.setTimeout(resolve, 120));
    }
    return null;
  };

  const attachmentsForMessage = (
    sessionId: string,
    text: string,
  ): ComposerAttachment[] => {
    const entry = runHistoryRef.current.find(
      (item) =>
        item.sessionId === sessionId &&
        item.userText === text &&
        item.attachments?.length,
    );
    return (entry?.attachments || []).flatMap((path, index) => {
      const mediaType = attachmentMediaType(path);
      if (!mediaType) return [];
      return [
        {
          ...makeAttachment(path, mediaType),
          id: `retry-${entry?.runId || "message"}-${index}`,
        },
      ];
    });
  };

  const branchAndSend = async (
    source: SessionView,
    upToMessageId: string,
    prompt: string,
    attachments: ComposerAttachment[] = [],
    kind = "retry",
  ) => {
    if (sessionClaimsRef.current.has(source.id)) {
      addToast(tr("ui.session_already_running"), "warn");
      return false;
    }
    if (nativeSessionsRef.current[source.id]) {
      addToast(tr("ui.native_stop_first"), "warn");
      return false;
    }
    if (source.external) {
      addToast(tr("ui.external_terminal_running"), "warn");
      return false;
    }
    try {
      const forked = await createFork(
        source.id,
        upToMessageId,
        `${source.title} (${tr("ui.retry_branch")})`,
        kind,
        prompt,
      );
      if (!forked) {
        addToast(tr("ui.session_started_not_indexed"), "warn");
        return false;
      }
      selectSession(forked.id);
      setView("sessions");
      const runId = startRunForSession(
        { ...forked, status: "ended" },
        prompt,
        attachments,
      );
      if (!runId) return false;
      return true;
    } catch (cause) {
      addToast(String(cause), "warn");
      return false;
    }
  };

  const retryMessage = (message: MessageDto) => {
    const session = selectedRef.current;
    if (!session) return;
    if (sessionClaimsRef.current.has(session.id)) {
      addToast(tr("ui.session_already_running"), "warn");
      return;
    }
    if (message.role === "user") {
      if (!message.parentUuid) {
        addToast(tr("msg.no_earlier_branch_point"), "warn");
        return;
      }
      void branchAndSend(
        session,
        message.parentUuid,
        message.text,
        attachmentsForMessage(session.id, message.text),
      );
      return;
    }
    const all = messagesRef.current;
    const index = all.findIndex((item) => item.id === message.id);
    let userMessage: MessageDto | null = null;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const candidate = all[cursor];
      if (candidate.role === "user" && candidate.text.trim()) {
        userMessage = candidate;
        break;
      }
    }
    if (!userMessage) {
      addToast(tr("msg.retry_prompt_missing"), "warn");
      return;
    }
    const attachments = attachmentsForMessage(session.id, userMessage.text);
    if (userMessage.parentUuid) {
      void branchAndSend(
        session,
        userMessage.parentUuid,
        userMessage.text,
        attachments,
      );
    } else {
      void branchAndSend(
        session,
        userMessage.id,
        tr("msg.retry_previous_response"),
        attachments,
      );
    }
  };

  const openMessageEdit = (message: MessageDto) => {
    if (
      message.role !== "user" ||
      message.liveRunId ||
      message.id.startsWith("live-")
    )
      return;
    if (!message.parentUuid) {
      addToast(tr("msg.no_earlier_branch_point"), "warn");
      return;
    }
    setMessageEdit(message);
    setMessageEditDraft(message.text);
  };

  const confirmMessageEdit = async () => {
    if (!selected || !messageEdit || messageEditBusy) return;
    const text = messageEditDraft.trim();
    if (!text) return;
    setMessageEditBusy(true);
    const ok = await branchAndSend(
      selected,
      messageEdit.parentUuid || messageEdit.id,
      text,
      attachmentsForMessage(selected.id, messageEdit.text),
      "edit",
    );
    setMessageEditBusy(false);
    if (ok) setMessageEdit(null);
  };

  const resumeSession = (session: SessionView) => {
    if (sessionModesRef.current[session.id] !== "native") {
      addToast(tr("ui.system_terminal_native_only"), "warn");
      return;
    }
    const existingClaim = sessionClaimsRef.current.get(session.id);
    if (existingClaim) {
      addToast(
        existingClaim.mode === "external"
          ? tr("ui.external_terminal_running")
          : tr("ui.session_already_running"),
        "warn",
      );
      return;
    }
    const cwd = session.cwd || env?.home;
    if (!cwd) {
      copyText(
        `claude -r ${session.id}`,
        tr("ui.open_terminal_failed_resume_copied"),
      );
      return;
    }
    void (async () => {
      if (session.live) {
        // A persistent idle SDK host is safe to close; a live external
        // process returns closed=false and must not be opened twice.
        const closed = await invoke<{ closed?: boolean }>("sdk_close_session", {
          sessionId: session.id,
        }).catch(() => null);
        if (!closed?.closed) {
          addToast(tr("ui.external_terminal_running"), "warn");
          return;
        }
      }
      claimExternalSession(session.id, cwd);
      try {
        await invoke("resume_claude_session", {
          sessionId: session.id,
          cwd,
        });
        addToast(tr("ui.resumed_in_terminal"));
      } catch (cause) {
        releaseExternalSession(session.id);
        addToast(String(cause), "warn");
        copyText(
          `claude -r ${session.id}`,
          tr("ui.open_terminal_failed_resume_copied"),
        );
      }
    })();
  };

  const resumeSelected = () => {
    if (selected) resumeSession(selected);
  };

  const startRunForSession = useCallback(
    (
      session: SessionView,
      text: string,
      attachments: ComposerAttachment[] = [],
    ) => {
      const interactionMode = sessionModesRef.current[session.id];
      if (!interactionMode) {
        addToast(tr("ui.mode_unselected_hint"), "warn");
        return null;
      }
      if (interactionMode === "native") {
        addToast(tr("ui.mode_locked_native_send"), "warn");
        return null;
      }
      if (nativeSessionsRef.current[session.id]) {
        addToast(tr("ui.native_stop_first"), "warn");
        return null;
      }
      if (sessionClaimsRef.current.get(session.id)?.mode === "external") {
        addToast(tr("ui.external_terminal_running"), "warn");
        return null;
      }
      if (sessionClaimsRef.current.has(session.id)) {
        addToast(tr("ui.session_already_running"), "warn");
        return null;
      }
      const cwd = session.cwd || env?.home;
      if (!cwd) {
        addToast(tr("ui.working_directory_unavailable"), "warn");
        return null;
      }
      const runId =
        typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `run-${Date.now()}`;
      clearLiveText(runId);
      liveStreamedRunsRef.current.delete(runId);
      sessionClaimsRef.current.set(session.id, { mode: "sdk", runId });
      const run: LiveRun = {
        runId,
        sessionId: session.id,
        userText: text,
        text: "",
        thinking: "",
        status: "running",
        sawStream: false,
        tools: [],
        tasks: [],
        attachments: attachments.length
          ? attachments.map((item) => item.name)
          : undefined,
        startedAt: Date.now(),
      };
      setHasNewMessages(false);
      liveRunActivityRef.current[runId] = Date.now();
      setLiveRuns((current) => {
        const next: Record<string, LiveRun> = {};
        for (const [id, existing] of Object.entries(current)) {
          if (
            existing.sessionId === session.id &&
            existing.status === "error"
          ) {
            continue;
          }
          next[id] = existing;
        }
        next[runId] = run;
        return next;
      });
      setTranscriptBottomSignal((value) => value + 1);
      setRunHistory((current) => [
        {
          runId,
          sessionId: session.id,
          userText: text,
          status: "running" as const,
          startedAt: run.startedAt,
          attachments: attachments.length
            ? attachments.map((item) => item.path)
            : undefined,
        },
        ...current,
      ].slice(0, 80));
      const applicableRules = permissionRules.filter(
        (rule) =>
          !rule.scope ||
          rule.scope === "global" ||
          (rule.projectPath && rule.projectPath === session.cwd),
      );
      const sdkCache = readSdkCache(session.id);
      const projectConfig = projectConfigsRef.current[session.project];
      // Keep model precedence consistent with effort/thinking: an explicit
      // per-session value (Run Center Apply) wins over the project default.
      const effectiveModel =
        sdkCache?.model || projectConfig?.model || runModel || null;
      const effectivePermissionMode = projectConfig
        ? projectConfig.permissionMode || "auto"
        : runPermissionMode;
      const projectEffort = projectConfig?.effort || null;
      const projectThinking = projectConfig?.thinking || null;
      void invoke("start_sdk_query", {
        runId,
        sessionId: session.id,
        newSession: draftSessionsRef.current.some(
          (draft) => draft.id === session.id,
        ),
        cwd,
        prompt: text,
        model: effectiveModel,
        permissionMode: effectivePermissionMode,
        permissionRules: applicableRules,
        attachments: attachments.map((item) => ({
          path: item.path,
          name: item.name,
          mediaType: item.mediaType,
        })),
        effort: sdkCache?.effort ?? projectEffort,
        thinkingTokens: sdkCache?.thinking
          ? Number(sdkCache.thinking)
          : projectThinking
            ? Number(projectThinking)
            : null,
      }).then(() => {
        const at = Date.now();
        updateLiveRun(runId, (current) =>
          current.ackAt ? current : { ...current, ackAt: at },
        );
        updateRunHistory(runId, (entry) =>
          entry.ackAt ? entry : { ...entry, ackAt: at },
        );
      }).catch((cause) => {
        const raw = String(cause);
        const message = raw.includes("already running in another terminal")
          ? tr("ui.external_terminal_running")
          : raw;
        if (sessionClaimsRef.current.get(session.id)?.runId === runId) {
          sessionClaimsRef.current.delete(session.id);
        }
        updateRunHistory(runId, (entry) => ({
          ...entry,
          status: "error",
          error: message,
          endedAt: Date.now(),
        }));
        updateLiveRun(runId, (current) => ({
          ...current,
          status: "error",
          error: message,
        }));
        addToast(message, "warn");
      });
      return runId;
    },
    [
      addToast,
      env?.home,
      permissionRules,
      runModel,
      runPermissionMode,
      updateLiveRun,
      updateRunHistory,
    ],
  );

  const pickMentionFile = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        directory: false,
        title: tr("ui.attach_file"),
      });
      if (typeof picked !== "string" || !picked.trim()) return;
      const mediaType = attachmentMediaType(picked);
      if (mediaType) {
        addComposerAttachment(makeAttachment(picked, mediaType));
        return;
      }
      composerRef.current?.insertMention(picked);
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  const handleComposerPaste = async (
    event: ReactClipboardEvent<HTMLTextAreaElement>,
  ) => {
    if (!selectedId) return;
    const items = Array.from(event.clipboardData?.items || []);
    const imageItem = items.find(
      (item) =>
        item.kind === "file" &&
        ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(
          item.type,
        ),
    );
    if (!imageItem) return;
    const file = imageItem.getAsFile();
    if (!file) return;
    event.preventDefault();
    if (file.size > 20 * 1024 * 1024) {
      addToast(tr("ui.attachment_too_large"), "warn");
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      const chunk = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        binary += String.fromCharCode(
          ...bytes.subarray(offset, offset + chunk),
        );
      }
      const path = await invoke<string>("save_pasted_image", {
        data: btoa(binary),
        mediaType: file.type,
        name: file.name || null,
      });
      addComposerAttachment(makeAttachment(path, file.type));
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  const sendMessage = (text: string, steer = false): boolean => {
    const trimmed = text.trim();
    if (!selected || !trimmed) return false;
    if (activeRunForSelected) {
      const item: QueuedPrompt = {
        id: newQueueId(),
        text: trimmed,
        attachments: selectedAttachments,
      };
      if (steer) {
        pendingSteersRef.current[selected.id] = [
          ...(pendingSteersRef.current[selected.id] || []),
          item,
        ];
        setComposerAttachments((current) => ({
          ...current,
          [selected.id]: [],
        }));
        addToast(tr("ui.steer_queued"));
        stopRunById(activeRunForSelected.runId);
        return true;
      }
      setQueuedPrompts((current) => ({
        ...current,
        [selected.id]: [...(current[selected.id] || []), item],
      }));
      queueActivityRef.current.add(selected.id);
      setComposerAttachments((current) => ({
        ...current,
        [selected.id]: [],
      }));
      addToast(tr("ui.message_queued"));
      return true;
    }
    const attachments = selectedAttachments;
    setComposerAttachments((current) => ({ ...current, [selected.id]: [] }));
    const runId = startRunForSession(selected, trimmed, attachments);
    if (!runId) {
      setComposerAttachments((current) => ({
        ...current,
        [selected.id]: attachments,
      }));
      return false;
    }
    return true;
  };

  const stopRunById = (runId: string) => {
    updateLiveRun(runId, (run) => ({ ...run, status: "stopping" }));
    updateRunHistory(runId, (entry) => ({ ...entry, status: "stopping" }));
    void invoke("stop_sdk_query", { runId }).catch((cause) => {
      addToast(String(cause), "warn");
      releaseRunClaim(runId);
      updateRunHistory(runId, (entry) => ({
        ...entry,
        status: "error",
        error: String(cause),
        endedAt: Date.now(),
      }));
      updateLiveRun(runId, (run) => ({
        ...run,
        status: "error",
        error: String(cause),
      }));
    });
  };

  const stopAllRuns = () => {
    for (const run of Object.values(liveRunsRef.current)) {
      if (run.status === "running" || run.status === "stopping") {
        stopRunById(run.runId);
      }
    }
  };

  const stopMessage = () => {
    if (!selectedLiveRun) return;
    if (
      selectedLiveRun.status !== "running" &&
      selectedLiveRun.status !== "stopping"
    ) {
      return;
    }
    stopRunById(selectedLiveRun.runId);
  };

  const applySdkModel = async () => {
    if (!selectedId || sdkControlBusy) return;
    setSdkControlBusy(true);
    const model = sdkModelDraft.trim();
    try {
      const result = await invoke<{ ok?: boolean }>("set_sdk_model", {
        sessionId: selectedId,
        runId: selectedLiveRun?.runId || null,
        model: model || null,
      });
      setRunModel(model);
      updateSdkCache(selectedId, { model });
      setSdkControlNotice(
        result?.ok === false
          ? tr("ui.sdk_control_saved_next")
          : tr("ui.sdk_control_applied"),
      );
    } catch (cause) {
      addToast(String(cause), "warn");
    } finally {
      setSdkControlBusy(false);
    }
  };

  const applySdkEffort = async (value: string) => {
    if (!selectedId || sdkControlBusy) return;
    setSdkEffort(value);
    updateSdkCache(selectedId, { effort: value });
    setSdkControlBusy(true);
    try {
      const result = await invoke<{ ok?: boolean }>("set_sdk_effort", {
        sessionId: selectedId,
        runId: selectedLiveRun?.runId || null,
        effort: value || null,
      });
      setSdkControlNotice(
        result?.ok === false
          ? tr("ui.sdk_control_no_host")
          : tr("ui.sdk_control_applied"),
      );
    } catch (cause) {
      addToast(String(cause), "warn");
    } finally {
      setSdkControlBusy(false);
    }
  };

  const applySdkThinking = async (value: string) => {
    if (!selectedId || sdkControlBusy) return;
    setSdkThinking(value);
    updateSdkCache(selectedId, { thinking: value });
    setSdkControlBusy(true);
    try {
      const result = await invoke<{ ok?: boolean }>(
        "set_sdk_thinking_tokens",
        {
          sessionId: selectedId,
          runId: selectedLiveRun?.runId || null,
          tokens: value === "" ? null : Number(value),
        },
      );
      setSdkControlNotice(
        result?.ok === false
          ? tr("ui.sdk_control_no_host")
          : tr("ui.sdk_control_applied"),
      );
    } catch (cause) {
      addToast(String(cause), "warn");
    } finally {
      setSdkControlBusy(false);
    }
  };

  const stopSdkTask = async (taskId: string) => {
    if (!selectedLiveRun) return;
    const runId = selectedLiveRun.runId;
    try {
      await invoke("stop_sdk_task", { runId, taskId });
      updateLiveRun(runId, (run) =>
        run.runId === runId
          ? {
              ...run,
              tasks: run.tasks.map((task) =>
                task.id === taskId ? { ...task, status: "stopped" } : task,
              ),
            }
          : run,
      );
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  const backgroundSdkTask = async (toolUseId?: string) => {
    if (!selectedLiveRun) return;
    try {
      await invoke("background_sdk_task", {
        runId: selectedLiveRun.runId,
        toolUseId: toolUseId || null,
      });
      addToast(tr("ui.sdk_task_backgrounded"));
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  useEffect(() => {
    let disposed = false;
    const stops: Array<() => void> = [];
    const register = (promise: Promise<() => void>) => {
      promise
        .then((stop) => {
          if (disposed) stop();
          else stops.push(stop);
        })
        .catch(() => undefined);
    };
    register(
      listen<{ action?: string }>("menu://action", (event) => {
        const action = event.payload?.action;
        if (action) menuActionRef.current(action);
      }),
    );
    return () => {
      disposed = true;
      for (const stop of stops) stop();
    };
  }, [selectSession]);

  const moveQueuedPrompt = (index: number, delta: number) => {
    if (!selected) return;
    setQueuedPrompts((current) => {
      const prompts = [...(current[selected.id] || [])];
      const target = index + delta;
      if (target < 0 || target >= prompts.length) return current;
      [prompts[index], prompts[target]] = [prompts[target], prompts[index]];
      return { ...current, [selected.id]: prompts };
    });
  };

  const reorderQueuedPrompt = (from: number, to: number) => {
    if (!selected || from === to) return;
    setQueuedPrompts((current) => {
      const prompts = [...(current[selected.id] || [])];
      if (from < 0 || from >= prompts.length || to < 0 || to >= prompts.length) {
        return current;
      }
      const [moved] = prompts.splice(from, 1);
      prompts.splice(to, 0, moved);
      return { ...current, [selected.id]: prompts };
    });
  };

  const removeQueuedPrompt = (index: number) => {
    if (!selected) return;
    setQueuedPrompts((current) => ({
      ...current,
      [selected.id]: (current[selected.id] || []).filter(
        (_, itemIndex) => itemIndex !== index,
      ),
    }));
  };

  const editQueuedPrompt = (index: number) => {
    if (!selected) return;
    const item = (queuedPrompts[selected.id] || [])[index];
    if (!item) return;
    composerRef.current?.setText(item.text);
    if (item.attachments.length) {
      setComposerAttachments((current) => {
        const existing = current[selected.id] || [];
        const known = new Set(existing.map((attachment) => attachment.path));
        return {
          ...current,
          [selected.id]: [
            ...existing,
            ...item.attachments.filter(
              (attachment) => !known.has(attachment.path),
            ),
          ],
        };
      });
    }
    removeQueuedPrompt(index);
  };

  const sendQueuedNow = (index: number) => {
    if (!selected) return;
    const item = (queuedPrompts[selected.id] || [])[index];
    if (!item) return;
    removeQueuedPrompt(index);
    if (activeRunForSelected) {
      pendingSteersRef.current[selected.id] = [
        ...(pendingSteersRef.current[selected.id] || []),
        item,
      ];
      addToast(tr("ui.steer_queued"));
      stopRunById(activeRunForSelected.runId);
      return;
    }
    if (!startRunForSession(selected, item.text, item.attachments)) {
      setQueuedPrompts((current) => ({
        ...current,
        [selected.id]: [item, ...(current[selected.id] || [])],
      }));
    }
  };

  const retryRun = (entry: RunHistoryEntry) => {
    const session = allViews.find((item) => item.id === entry.sessionId);
    if (!session) {
      addToast(tr("ui.run_session_missing"), "warn");
      return;
    }
    const active = Object.values(liveRunsRef.current).some(
      (run) =>
        run.sessionId === entry.sessionId &&
        (run.status === "running" || run.status === "stopping"),
    );
    if (active) {
      addToast(tr("ui.session_already_running"), "warn");
      return;
    }
    const attachments: ComposerAttachment[] = (entry.attachments || []).flatMap(
      (path, index) => {
        const mediaType = attachmentMediaType(path);
        if (!mediaType) return [];
        return [
          {
            ...makeAttachment(path, mediaType),
            id: `retry-${entry.runId}-${index}`,
          },
        ];
      },
    );
    setRunCenterOpen(false);
    selectSession(entry.sessionId);
    startRunForSession(session, entry.userText, attachments);
  };

  const openHistorySession = (entry: RunHistoryEntry) => {
    const session = allViews.find((item) => item.id === entry.sessionId);
    if (!session) {
      addToast(tr("ui.run_session_missing"), "warn");
      return;
    }
    setRunCenterOpen(false);
    selectSession(entry.sessionId);
  };

  const continueInterruptedRun = (entry: RunHistoryEntry) => {
    const session = allViews.find((item) => item.id === entry.sessionId);
    if (!session) {
      addToast(tr("ui.run_session_missing"), "warn");
      return;
    }
    setRunCenterOpen(false);
    selectSession(entry.sessionId);
    startRunForSession(session, tr("msg.continue_after_interrupt"));
  };

  const loadSubagentTranscript = async (
    sessionPath: string,
    toolUseId: string,
    fallbackTitle: string,
  ): Promise<SubagentViewData | null> => {
    try {
      const found = await invoke<SubagentTranscriptInfo[]>(
        "find_subagent_transcripts",
        {
          sessionPath,
          toolUseId,
        },
      );
      if (!found.length) {
        addToast(tr("ui.subagent_transcript_missing"), "warn");
        return null;
      }
      const target = found[0];
      const messages = await invoke<MessageDto[]>("read_subagent_messages", {
        path: target.path,
      });
      return {
        title: target.description || fallbackTitle,
        agentType: target.agentType || undefined,
        path: target.path,
        toolUseId,
        messages: Array.isArray(messages) ? messages : [],
      };
    } catch (cause) {
      addToast(String(cause), "warn");
      return null;
    }
  };

  const requestRewind = async (messageId: string) => {
    if (!selected || rewindBusy) return;
    if (
      Object.values(liveRunsRef.current).some(
        (run) =>
          run.sessionId === selected.id &&
          (run.status === "running" || run.status === "stopping"),
      )
    ) {
      addToast(tr("ui.rewind_stop_first"), "warn");
      return;
    }
    setRewindBusy(true);
    try {
      const result = await invoke<{
        ok?: boolean;
        canRewind?: boolean;
        error?: string;
        filesChanged?: string[];
        insertions?: number;
        deletions?: number;
      }>("rewind_sdk_files", {
        sessionId: selected.id,
        cwd: selected.cwd || null,
        userMessageId: messageId,
        dryRun: true,
      });
      if (!result?.ok || result.canRewind === false) {
        addToast(
          result?.error || tr("ui.rewind_unavailable"),
          "warn",
        );
        return;
      }
      setRewindPreview({
        messageId,
        filesChanged: Array.isArray(result.filesChanged)
          ? result.filesChanged
          : [],
        insertions: Number(result.insertions) || 0,
        deletions: Number(result.deletions) || 0,
      });
    } catch (cause) {
      addToast(String(cause), "warn");
    } finally {
      setRewindBusy(false);
    }
  };

  const confirmRewind = async () => {
    if (!selected || !rewindPreview || rewindBusy) return;
    setRewindBusy(true);
    try {
      const result = await invoke<{
        ok?: boolean;
        canRewind?: boolean;
        error?: string;
        filesChanged?: string[];
      }>("rewind_sdk_files", {
        sessionId: selected.id,
        cwd: selected.cwd || null,
        userMessageId: rewindPreview.messageId,
        dryRun: false,
      });
      if (!result?.ok || result.canRewind === false) {
        addToast(result?.error || tr("ui.rewind_unavailable"), "warn");
        return;
      }
      addToast(
        tr("msg.rewind_done", {
          count: result.filesChanged?.length || 0,
        }),
      );
      setRewindPreview(null);
      await refreshIndex(true);
    } catch (cause) {
      addToast(String(cause), "warn");
    } finally {
      setRewindBusy(false);
    }
  };

  const openSubagentTranscript = async (
    toolUseId: string,
    fallbackTitle: string,
  ) => {
    if (!selected) return;
    const next = await loadSubagentTranscript(
      selected.path,
      toolUseId,
      fallbackTitle,
    );
    if (!next) return;
    setSubagentHistory([]);
    setSubagentView(next);
  };

  const openNestedSubagent = async (
    toolUseId: string,
    fallbackTitle: string,
  ) => {
    if (!subagentView) return;
    const parent = subagentView;
    const next = await loadSubagentTranscript(
      parent.path,
      toolUseId,
      fallbackTitle,
    );
    if (!next) return;
    setSubagentHistory((current) => [...current, parent]);
    setSubagentView(next);
  };

  const navigateSubagentHistory = (index: number) => {
    const target = subagentHistory[index];
    if (!target) return;
    setSubagentHistory(subagentHistory.slice(0, index));
    setSubagentView(target);
  };

  const closeSubagentView = () => {
    setSubagentView(null);
    setSubagentHistory([]);
  };

  const refreshSubagentView = useCallback(async (path: string) => {
    try {
      const messages = await invoke<MessageDto[]>("read_subagent_messages", {
        path,
      });
      setSubagentView((current) =>
        current && current.path === path
          ? { ...current, messages: Array.isArray(messages) ? messages : [] }
          : current,
      );
    } catch {
      // The transcript may still be mid-write; the next poll retries.
    }
  }, []);

  useEffect(() => {
    if (!subagentView) return;
    const path = subagentView.path;
    const timer = window.setInterval(() => {
      void refreshSubagentView(path);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [refreshSubagentView, subagentView?.path]);

  useEffect(() => {
    if (queuePaused) return;
    for (const [sessionId, prompts] of Object.entries(queuedPrompts)) {
      if (!prompts.length) continue;
      if (nativeSessions[sessionId]) continue;
      // A locked terminal session can never consume the SDK queue. Skip it
      // without pausing the whole queue or surfacing a send error.
      if (sessionModesRef.current[sessionId] === "native") continue;
      if ((pendingSteersRef.current[sessionId]?.length || 0) > 0) continue;
      const active = Object.values(liveRuns).some(
        (run) =>
          run.sessionId === sessionId &&
          (run.status === "running" || run.status === "stopping"),
      );
      if (active) continue;
      const session = allViews.find((item) => item.id === sessionId);
      if (!session) continue;
      const [next, ...rest] = prompts;
      setQueuedPrompts((current) => ({ ...current, [sessionId]: rest }));
      if (!startRunForSession(session, next.text, next.attachments)) {
        setQueuedPrompts((current) => ({
          ...current,
          [sessionId]: [next, ...(current[sessionId] || [])],
        }));
        setQueuePaused(true);
      }
      break;
    }
  }, [
    allViews,
    liveRuns,
    nativeSessions,
    queuePaused,
    queuedPrompts,
    startRunForSession,
  ]);

  // A steering message waits for the interrupted turn to settle. This effect
  // runs after the normal queue effect so a queued prompt cannot race it.
  useEffect(() => {
    for (const [sessionId, queue] of Object.entries(
      pendingSteersRef.current,
    )) {
      if (!queue.length) {
        delete pendingSteersRef.current[sessionId];
        continue;
      }
      const busy = Object.values(liveRuns).some(
        (run) =>
          run.sessionId === sessionId &&
          (run.status === "running" || run.status === "stopping"),
      );
      if (busy) continue;
      const session = allViews.find((item) => item.id === sessionId);
      if (!session) {
        delete pendingSteersRef.current[sessionId];
        continue;
      }
      const pending = queue[0];
      if (queue.length > 1) pendingSteersRef.current[sessionId] = queue.slice(1);
      else delete pendingSteersRef.current[sessionId];
      const runId = startRunForSession(
        session,
        pending.text,
        pending.attachments,
      );
      if (!runId) {
        setQueuedPrompts((current) => ({
          ...current,
          [sessionId]: [pending, ...(current[sessionId] || [])],
        }));
        setQueuePaused(true);
      }
    }
  }, [allViews, liveRuns, startRunForSession]);

  // A crash/quit can leave a persisted pending-permission marker. The SDK
  // request itself is gone, so tell the user once instead of showing a stale
  // approval dialog after restart.
  useEffect(() => {
    if (startupPermissionNoticeRef.current || indexState !== "ready") return;
    startupPermissionNoticeRef.current = true;
    const lost = Object.values(liveRuns).some(
      (run) => (run.pendingPermissions?.length || 0) > 0,
    );
    if (lost) {
      addToast(tr("ui.restart_permission_lost"), "warn");
      // The sidecar survives a WebView reload; release the orphaned requests
      // so the affected runs can settle instead of blocking the session.
      void invoke("cancel_sdk_pending_permissions").catch(() => undefined);
    }
  }, [addToast, indexState, liveRuns]);

  // One-shot cold-start continuation. Persisting autoRecoveredAt prevents the
  // same interrupted entry from being retried on every launch.
  useEffect(() => {
    if (startupRecoveryDoneRef.current) return;
    if (indexState !== "ready" || !allSessions.length) return;
    startupRecoveryDoneRef.current = true;
    if (!preferences.autoRecoverRuns || isReloadNavigation()) return;
    const seen = new Set<string>();
    const candidates = runHistory
      .filter((entry) => {
        if (entry.status !== "interrupted" || entry.autoRecoveredAt) return false;
        if (seen.has(entry.sessionId)) return false;
        seen.add(entry.sessionId);
        return true;
      })
      .slice(0, 3);
    const recoverable = candidates.flatMap((entry) => {
      const session = allViews.find((item) => item.id === entry.sessionId);
      if (
        !session ||
        session.external ||
        nativeSessionsRef.current[session.id] ||
        sessionClaimsRef.current.has(session.id) ||
        Object.values(liveRunsRef.current).some(
          (run) =>
            run.sessionId === session.id &&
            (run.status === "running" || run.status === "stopping"),
        )
      ) {
        return [];
      }
      return [{ entry, session }];
    });
    if (!recoverable.length) return;
    const recoveredAt = Date.now();
    setRunHistory((current) =>
      current.map((entry) =>
        recoverable.some((candidate) => candidate.entry.runId === entry.runId)
          ? { ...entry, autoRecoveredAt: recoveredAt }
          : entry,
      ),
    );
    let started = 0;
    for (const { session } of recoverable) {
      if (startRunForSession(session, tr("msg.continue_after_interrupt"))) {
        started += 1;
      }
    }
    if (started) {
      addToast(tr("ui.auto_recovered_runs", { count: started }));
    }
  }, [
    addToast,
    allSessions.length,
    allViews,
    indexState,
    preferences.autoRecoverRuns,
    runHistory,
    startRunForSession,
  ]);

  useEffect(() => {
    const request = permissionQueue[0];
    if (!request) return;
    const session = allViews.find((item) => item.id === request.sessionId);
    setPermissionScope(session?.project ? "project" : "global");
  }, [allViews, permissionQueue]);

  useEffect(() => {
    const request = permissionQueue[0];
    const dialog = permissionDialogRef.current;
    if (!request || !dialog) return;
    const selector = request.defaultToNo
      ? "[data-perm-deny]"
      : "[data-perm-allow]";
    const target = dialog.querySelector<HTMLElement>(selector);
    target?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener("keydown", onKeyDown);
    return () => dialog.removeEventListener("keydown", onKeyDown);
  }, [permissionQueue]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      const timedOutRuns = Object.values(liveRunsRef.current).filter((run) => {
        const last = liveRunActivityRef.current[run.runId] || run.startedAt;
        return (
          (run.status === "running" || run.status === "stopping") &&
          now - last > 5 * 60 * 1000
        );
      });
      const timedOut = new Set(timedOutRuns.map((run) => run.runId));
      if (!timedOut.size) return;
      for (const runId of timedOut) {
        releaseRunClaim(runId);
        void invoke("stop_sdk_query", { runId }).catch(() => undefined);
      }
      if (preferences.notifyTimeout) {
        for (const run of timedOutRuns) {
          if (
            document.hidden ||
            selectedRef.current?.id !== run.sessionId
          ) {
            void notifyUser(
              tr("ui.notification_run_timeout"),
              allViewsRef.current.find(
                (item) => item.id === run.sessionId,
              )?.title || run.sessionId.slice(0, 8),
              { sessionId: run.sessionId, kind: "timeout" },
            );
          }
        }
      }
      setLiveRuns((current) => {
        let changed = false;
        const next: Record<string, LiveRun> = {};
        for (const [runId, run] of Object.entries(current)) {
          if (timedOut.has(runId)) {
            changed = true;
            next[runId] = {
              ...run,
              status: "error",
              error: tr("ui.run_timed_out"),
            };
          } else {
            next[runId] = run;
          }
        }
        return changed ? next : current;
      });
      setRunHistory((current) => {
        let changed = false;
        const next = current.map((entry) => {
          if (
            !timedOut.has(entry.runId) ||
            (entry.status !== "running" && entry.status !== "stopping")
          ) {
            return entry;
          }
          changed = true;
          return {
            ...entry,
            status: "error" as const,
            error: tr("ui.run_timed_out"),
            endedAt: Date.now(),
          };
        });
        return changed ? next : current;
      });
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [preferences.notifyTimeout, releaseRunClaim]);

  const respondPermission = async (
    behavior: "allow" | "deny",
    remember = false,
    messageOverride?: string | null,
    rememberPath?: string,
    updatedInput?: Record<string, unknown>,
  ) => {
    const request = permissionQueue[0];
    if (!request || permissionBusy) return;
    markChecklist("permission");
    if (!permissionTipSeen) dismissPermissionTip();
    setPermissionBusy(true);
    const summary = liveToolSummary(
      request.input && typeof request.input === "object"
        ? (request.input as Record<string, unknown>)
        : undefined,
    ).slice(0, 160);
    const selectedHunkCount =
      updatedInput && Array.isArray(updatedInput.edits)
        ? updatedInput.edits.length
        : 0;
    const auditEntry: PermissionAuditEntry = {
      id:
        typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `audit-${Date.now()}`,
      tool: request.toolName,
      decision: remember ? "remember" : behavior,
      summary: selectedHunkCount
        ? `${summary} (${selectedHunkCount} edits)`
        : summary,
      createdAt: Date.now(),
    };
    setPermissionAudit((current) => [auditEntry, ...current].slice(0, 200));
    let nextRules = permissionRules;
    if (remember) {
      const session = allViews.find((item) => item.id === request.sessionId);
      const target = permissionRuleTarget(
        request.toolName,
        request.input,
        rememberPath,
      );
      // A project-scoped rule is only meaningful with an absolute cwd.
      const projectPath =
        permissionScope === "project" ? session?.cwd ?? null : null;
      if (target && (permissionScope === "global" || projectPath)) {
        const rule: PermissionRule = {
          id:
            typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `rule-${Date.now()}`,
          tool: request.toolName,
          match: target.match,
          value: target.value,
          scope: permissionScope,
          project:
            permissionScope === "project" ? session?.project ?? null : null,
          projectPath,
          createdAt: Date.now(),
        };
        nextRules = [rule, ...permissionRules];
        setPermissionRules(nextRules);
      }
    }
    try {
      await invoke("respond_sdk_permission", {
        requestId: request.requestId,
        behavior,
        remember,
        message:
          behavior === "deny"
            ? messageOverride || tr("ui.permission_denied_by_user")
            : null,
        updatedInput: updatedInput ?? null,
        // The sidecar applies this immediately so the current run uses the
        // same app-owned rule set that Settings can later revoke.
        permissionRules: nextRules,
      });
    } catch (cause) {
      addToast(String(cause), "warn");
    } finally {
      setPermissionBusy(false);
      setPermissionQueue((current) =>
        current.filter((item) => item.requestId !== request.requestId),
      );
      updateLiveRun(request.runId, (current) => ({
        ...current,
        pendingPermissions: current.pendingPermissions?.filter(
          (item) => item.requestId !== request.requestId,
        ),
      }));
    }
  };

  useEffect(() => {
    const request = permissionQueue[0];
    if (!request) {
      setPermissionSecondsLeft(0);
      return;
    }
    const tick = () => {
      const left = Math.max(
        0,
        Math.ceil(
          (request.createdAt + PERMISSION_TIMEOUT_MS - Date.now()) / 1000,
        ),
      );
      setPermissionSecondsLeft(left);
      if (
        left <= 0 &&
        !permissionBusy &&
        permissionTimeoutRef.current !== request.requestId
      ) {
        permissionTimeoutRef.current = request.requestId;
        void respondPermission("deny");
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [permissionBusy, permissionQueue]);

  // Transcript is memoized, so its callbacks must stay referentially stable.
  // The handlers below close over the latest implementation through refs to
  // avoid re-rendering every virtual row on unrelated App state changes.
  const forkSessionByIdRef = useRef(forkSessionById);
  forkSessionByIdRef.current = forkSessionById;
  const retryMessageRef = useRef(retryMessage);
  retryMessageRef.current = retryMessage;
  const openMessageEditRef = useRef(openMessageEdit);
  openMessageEditRef.current = openMessageEdit;
  const requestRewindRef = useRef(requestRewind);
  requestRewindRef.current = requestRewind;
  const openSubagentTranscriptRef = useRef(openSubagentTranscript);
  openSubagentTranscriptRef.current = openSubagentTranscript;
  const assignTagRef = useRef(assignTag);
  assignTagRef.current = assignTag;
  const removeTagRef = useRef(removeTag);
  removeTagRef.current = removeTag;

  const inspectorAssignTag = useCallback((name: string) => {
    void assignTagRef.current(name);
  }, []);
  const inspectorRemoveTag = useCallback((name: string) => {
    const session = selectedRef.current;
    if (session) void removeTagRef.current(session.id, name);
  }, []);
  const inspectorCopyId = useCallback(() => {
    const session = selectedRef.current;
    if (session) void copyText(session.id, tr("ui.session_id_copied"));
  }, [copyText]);
  const inspectorTagClick = useCallback((name: string) => {
    setTagSelected(name);
    setView("tags");
  }, []);

  const transcriptForkFromMessage = useCallback((messageId: string) => {
    const session = selectedRef.current;
    if (session) void forkSessionByIdRef.current(session.id, messageId);
  }, []);
  const transcriptCopyMessage = useCallback(
    (text: string) => {
      void copyText(text, tr("ui.message_copied"));
    },
    [copyText],
  );
  const transcriptRetryMessage = useCallback((message: MessageDto) => {
    retryMessageRef.current(message);
  }, []);
  const transcriptEditMessage = useCallback((message: MessageDto) => {
    openMessageEditRef.current(message);
  }, []);
  const transcriptRewindMessage = useCallback((messageId: string) => {
    void requestRewindRef.current(messageId);
  }, []);
  const transcriptOpenSubagent = useCallback((toolUseId: string) => {
    void openSubagentTranscriptRef.current(
      toolUseId,
      tr("ui.subagent_transcript"),
    );
  }, []);

  const renderedMessages = useMemo(() => {
    if (!selectedLiveRun || selectedLiveRun.sessionId !== selectedId) return messages;
    const live = getLiveText(selectedLiveRun.runId);
    const running =
      selectedLiveRun.status === "running" ||
      selectedLiveRun.status === "stopping";
    const assistantText = running
      ? ""
      : live.text ||
        (selectedLiveRun.status === "error"
          ? selectedLiveRun.error || tr("ui.response_failed")
          : "");
    const hasUser = messages.some(
      (message) => message.role === "user" && message.text === selectedLiveRun.userText,
    );
    const hasAssistant =
      assistantText &&
      messages.some(
        (message) =>
          message.role === "assistant" && message.text === assistantText,
      );
    const extra: MessageDto[] = [];
    if (!hasUser) {
      extra.push({
        id: `live-user-${selectedLiveRun.runId}`,
        role: "user",
        text: selectedLiveRun.userText,
        thinking: null,
        timestamp: null,
        tools: [],
        attachments: selectedLiveRun.attachments,
      });
    }
    // While streaming, the body subscribes to the live-text store directly so
    // this message object stays stable and App does not render per delta.
    if (running) {
      extra.push({
        id: `live-assistant-${selectedLiveRun.runId}`,
        role: "assistant",
        text: "",
        thinking: null,
        timestamp: null,
        tools: selectedLiveRun.tools,
        liveRunId: selectedLiveRun.runId,
      });
    } else if (assistantText && !hasAssistant) {
      extra.push({
        id: `live-assistant-${selectedLiveRun.runId}`,
        role: "assistant",
        text: assistantText,
        thinking: live.thinking || null,
        timestamp: null,
        tools: selectedLiveRun.tools,
      });
    }
    return [...messages, ...extra];
  }, [selectedLiveRun, messages, selectedId]);

  const transcriptSearchMatches = useMemo(() => {
    const query = transcriptSearchQuery.trim().toLowerCase();
    if (!query) return [] as string[];
    return renderedMessages
      .filter((message) => {
        if (message.text.toLowerCase().includes(query)) return true;
        return message.tools.some((tool) =>
          `${tool.name} ${tool.summary} ${tool.output || ""}`
            .toLowerCase()
            .includes(query),
        );
      })
      .map((message) => message.id);
  }, [renderedMessages, transcriptSearchQuery]);

  const transcriptSearchMatchSet = useMemo(
    () => new Set(transcriptSearchMatches),
    [transcriptSearchMatches],
  );
  const transcriptActiveHit = transcriptSearchMatches.length
    ? transcriptSearchMatches[
        Math.min(transcriptSearchIndex, transcriptSearchMatches.length - 1)
      ]
    : null;

  useEffect(() => {
    if (!transcriptSearchOpen || !transcriptActiveHit) return;
    transcriptFocusNonceRef.current += 1;
    setTranscriptFocus({
      messageId: transcriptActiveHit,
      nonce: transcriptFocusNonceRef.current,
    });
  }, [transcriptActiveHit, transcriptSearchOpen]);

  useEffect(() => {
    setTranscriptSearchOpen(false);
    setTranscriptSearchQuery("");
    setTranscriptSearchIndex(0);
    setTranscriptFocus(null);
  }, [selectedId]);

  const moveTranscriptHit = (delta: number) => {
    if (!transcriptSearchMatches.length) return;
    setTranscriptSearchIndex(
      (current) =>
        (current + delta + transcriptSearchMatches.length) %
        transcriptSearchMatches.length,
    );
  };

  const closeTranscriptSearch = () => {
    setTranscriptSearchOpen(false);
    setTranscriptSearchQuery("");
    setTranscriptSearchIndex(0);
    setTranscriptFocus(null);
    document.getElementById("composerInput")?.focus();
  };

  const openTranscriptSearch = useCallback(() => {
    setTranscriptSearchOpen(true);
    setTranscriptSearchIndex(0);
    requestAnimationFrame(() => {
      document.getElementById("transcriptSearchInput")?.focus();
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;
      const meta = event.metaKey || event.ctrlKey;

      if (
        meta &&
        !event.shiftKey &&
        event.key.toLowerCase() === "f" &&
        view === "sessions" &&
        !(selectedId && nativeSessions[selectedId])
      ) {
        event.preventDefault();
        openTranscriptSearch();
        return;
      }
      if (meta && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((value) => !value);
        return;
      }
      if (event.key === "Escape") {
        if (tourOpen) {
          event.preventDefault();
          setTourOpen(false);
          return;
        }
        if (helpOpen) {
          event.preventDefault();
          setHelpOpen(false);
          return;
        }
        if (whatsNewOpen) {
          event.preventDefault();
          closeWhatsNew();
          return;
        }
        if (onboardingOpen) {
          event.preventDefault();
          markOnboardingComplete();
          return;
        }
        if (modeChoiceSessionId) {
          event.preventDefault();
          dismissModeChoice();
          return;
        }
        if (transcriptSearchOpen) {
          event.preventDefault();
          closeTranscriptSearch();
          return;
        }
        if (messageEdit && !messageEditBusy) {
          event.preventDefault();
          setMessageEdit(null);
          return;
        }
        if (paletteOpen) setPaletteOpen(false);
        else if (branchTreeOpen) setBranchTreeOpen(false);
        else if (tabMenu) setTabMenu(null);
        else if (sessionMenu) setSessionMenu(null);
        else if (modal) setModal(null);
        else if (newSessionOpen && !newSessionBusy) setNewSessionOpen(false);
        else if (tagPickerSession) setTagPickerSession(null);
        else if (pendingDeleteSession) setPendingDeleteSession(null);
        else if (compactSidebarOpen) setCompactSidebarOpen(false);
        else if (compactInspectorOpen) closeCompactInspector();
        else if (zen) setZen(false);
        return;
      }
      if (typing) return;
      if (event.key === "/") {
        event.preventDefault();
        focusSessionSearch();
        return;
      }
      if (event.key.toLowerCase() === "z") {
        event.preventDefault();
        setView("sessions");
        setZen((value) => !value);
        return;
      }
      if (meta && event.key === ",") {
        event.preventDefault();
        setView("settings");
        return;
      }
      if (meta && event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        event.preventDefault();
        const list = allViews;
        if (!list.length) return;
        const current = list.findIndex((session) => session.id === selectedId);
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const next =
          current < 0 ? 0 : (current + delta + list.length) % list.length;
        selectSession(list[next].id);
        return;
      }
      if (meta && event.shiftKey && event.key.toLowerCase() === "l") {
        event.preventDefault();
        toggleTheme();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    allViews,
    branchTreeOpen,
    closeCompactInspector,
    closeWhatsNew,
    compactInspectorOpen,
    dismissModeChoice,
    focusSessionSearch,
    helpOpen,
    markOnboardingComplete,
    messageEdit,
    messageEditBusy,
    modal,
    modeChoiceSessionId,
    nativeSessions,
    newSessionBusy,
    newSessionOpen,
    onboardingOpen,
    openTranscriptSearch,
    paletteOpen,
    pendingDeleteSession,
    selectedId,
    selectSession,
    sessionMenu,
    tabMenu,
    tagPickerSession,
    toggleTheme,
    tourOpen,
    transcriptSearchOpen,
    view,
    whatsNewOpen,
    zen,
  ]);

  const openNewSession = useCallback(() => {
    setNewSessionDir(selected?.cwd || allSessions[0]?.cwd || env?.home || "");
    setNewSessionTitle("");
    setNewSessionModel(String(preferences.defaultModel || selected?.model || ""));
    setNewSessionOpen(true);
  }, [allSessions, env?.home, preferences.defaultModel, selected]);

  const guideProps = useMemo(
    () =>
      !onboardingOpen && !checklist.dismissed
        ? {
            state: checklist,
            onToggleCollapse: () =>
              updateChecklist((current) => ({
                ...current,
                collapsed: !current.collapsed,
              })),
            onDismiss: () =>
              updateChecklist((current) => ({
                ...current,
                dismissed: true,
              })),
            onOpenSession: () => {
              const target =
                selectedIdRef.current ||
                allViews.find((session) => !archived.has(session.id))?.id ||
                allViews[0]?.id;
              if (target) selectSession(target);
              else openNewSession();
            },
            onFocusSearch: focusSessionSearch,
            onNewSession: openNewSession,
            onOpenSettings: () => setView("settings"),
            onOpenPermissions: () => {
              setView("settings");
              setSettingsSection("permissions");
            },
          }
        : null,
    [
      allViews,
      archived,
      checklist,
      focusSessionSearch,
      onboardingOpen,
      openNewSession,
      selectSession,
      updateChecklist,
    ],
  );

  const pickDirectory = async () => {
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title: tr("ui.choose_working_directory"),
      });
      if (typeof picked === "string") setNewSessionDir(picked);
    } catch (cause) {
      addToast(String(cause), "warn");
    }
  };

  const waitForSession = useCallback(
    async (sessionId: string) => {
      for (let attempt = 0; attempt < 12; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 650));
        const list = await refreshIndex(true);
        if (list?.some((session) => session.id === sessionId)) {
          selectSession(sessionId);
          setView("sessions");
          addToast(tr("ui.new_session_added_to_the_list"));
          return;
        }
      }
      addToast(
        tr("ui.session_started_not_indexed"),
        "warn",
      );
    },
    [addToast, refreshIndex, selectSession],
  );

  const startNewSession = async () => {
    if (!newSessionDir.trim()) {
      addToast(tr("ui.choose_a_working_directory"), "warn");
      return;
    }
    setNewSessionBusy(true);
    try {
      const cwd = newSessionDir.trim();
      const mode = newSessionMode;
      const sessionId =
        typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `session-${Date.now()}`;
      await persistSessionMode(sessionId, mode);
      const title = newSessionTitle.trim();
      const draft = draftSessionSummary(
        sessionId,
        cwd,
        title,
        newSessionModel.trim(),
      );
      draftSessionsRef.current = [
        draft,
        ...draftSessionsRef.current.filter(
          (session) => session.id !== sessionId,
        ),
      ];
      setDraftSessions(draftSessionsRef.current);
      setAllSessions((current) => [
        draft,
        ...current.filter((session) => session.id !== sessionId),
      ]);
      if (title) {
        setAliases((current) => ({ ...current, [sessionId]: title }));
      }
      setOpenedTabs((current) =>
        current.includes(sessionId) ? current : [...current, sessionId],
      );
      setSelectedId(sessionId);
      setView("sessions");
      if (mode === "native") {
        nativeAutoOpenBlockedRef.current.delete(sessionId);
        nativeAutoAttemptedRef.current.delete(sessionId);
        const nextNative = {
          ...nativeSessionsRef.current,
          [sessionId]: cwd,
        };
        nativeSessionsRef.current = nextNative;
        setNativeSessions(nextNative);
        persistLastNativeSessions(nextNative);
      }
      setNewSessionOpen(false);
      markChecklist("new-session");
      addToast(
        mode === "native"
          ? tr("ui.native_session_created")
          : tr("ui.structured_session_created"),
      );
    } catch (cause) {
      addToast(String(cause), "warn");
    } finally {
      setNewSessionBusy(false);
    }
  };

  const paletteActions: PaletteAction[] = [
    {
      id: "view-sessions",
      label: tr("ui.open_session"),
      hint: tr("ui.browse_local_claude_code_sessions"),
      icon: "sessions",
      run: () => setView("sessions"),
    },
    {
      id: "view-insights",
      label: tr("ui.open_insights"),
      hint: tr("ui.cost_tokens_tool_calls_and_activity"),
      icon: "insights",
      run: () => setView("insights"),
    },
    {
      id: "view-tags",
      label: tr("ui.open_tags"),
      hint: tr("ui.manage_local_session_tags"),
      icon: "tags",
      run: () => setView("tags"),
    },
    {
      id: "view-settings",
      label: tr("ui.open_settings"),
      hint: tr("ui.theme_index_and_preferences"),
      icon: "settings",
      keys: "⌘,",
      run: () => setView("settings"),
    },
    {
      id: "open-help",
      label: tr("ui.open_help_center"),
      hint: tr("ui.open_help_center_desc"),
      icon: "help",
      run: () => openHelp("quickstart"),
    },
    {
      id: "toggle-inspector",
      label: tr("ui.toggle_inspector"),
      hint: tr("ui.show_or_hide_the_session_inspector"),
      icon: "panel",
      run: toggleInspector,
    },
    {
      id: "toggle-theme",
      label: tr("ui.toggle_theme"),
      hint: tr("ui.switch_between_light_and_dark"),
      icon: "sun",
      keys: "⌘⇧L",
      run: toggleTheme,
    },
    {
      id: "reindex",
      label: tr("ui.rebuild_index"),
      hint: tr("ui.rescan_claude_projects"),
      icon: "folder",
      run: () => rebuildIndex(),
    },
    {
      id: "new-session",
      label: tr("ui.new_session"),
      hint: tr("ui.choose_directory_title_model"),
      icon: "plus",
      run: openNewSession,
    },
    ...(selected
      ? [
          {
            id: "branch-tree",
            label: tr("ui.branch_tree"),
            hint: selected.title,
            icon: "branch",
            run: openBranchTree,
          },
        ]
      : []),
  ];

  const home = env?.home || "";
  const selectedCwd = (selected?.cwd || env?.projectsDir || "~/.claude");
  const selectedCwdDisplay = home ? selectedCwd.replace(home, "~") : selectedCwd;
  const themeId =
    normalizeTheme(preferences.themeMode) === "system"
      ? systemDark
        ? DEFAULT_DARK_THEME
        : DEFAULT_THEME
      : resolvedTheme(preferences.themeMode);
  const themeMeta = THEMES[themeId] || THEMES[DEFAULT_THEME];
  const terminalPreviewBackground =
    preferences.termTheme === "dark"
      ? "#151513"
      : preferences.termTheme === "light"
        ? "#fefcf9"
        : themeMeta.sw[0];
  const hasMore = !recentMode && nextOffset !== null && !transcriptEof;
  const recentDirs = useMemo(
    () =>
      Array.from(
        new Set(
          allViews
            .map((session) => session.cwd)
            .filter((cwd): cwd is string => Boolean(cwd)),
        ),
      ),
    [allViews],
  );
  const modelOptions = useMemo(
    () =>
      Array.from(
        new Set(
          allViews
            .map((session) => session.model)
            .filter((model): model is string => Boolean(model)),
        ),
      ).sort(),
    [allViews],
  );
  const workspaceClasses = [
    "workspace",
    sidebarVisible ? "" : "no-sidebar",
    inspectorOpen ? "" : "no-inspector",
    view === "insights" ? "insights-mode" : "",
    view === "tags" ? "tags-mode" : "",
    view === "settings" ? "settings-mode" : "",
    preferences.hideCost ? "hide-cost" : "",
    preferences.showBadges ? "" : "no-badges",
    preferences.density === "compact" ? "density-compact" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const modalContent =
    modal?.type === "delete" ? (
      <div className="danger-note">
        {tr("msg.delete_tag_note", { name: modal.tag?.name ?? "" })}
      </div>
    ) : modal?.type === "merge" ? (
      <>
        <div className="field">
          <label>{tr("ui.merge_into")}</label>
          <select
            autoFocus
            value={mergeTargetId}
            onChange={(event) => setMergeTargetId(event.target.value)}
          >
            {tags
              .filter((tag) => tag.id !== modal.tag?.id)
              .map((tag) => (
                <option value={tag.id} key={tag.id}>
                  {tr("msg.tag_with_count", { name: tag.name, count: tag.count })}
                </option>
              ))}
          </select>
        </div>
        <div className="session-size-note">
          {tr("msg.merge_tag_note", { name: modal.tag?.name ?? "" })}
        </div>
      </>
    ) : modal ? (
      <>
        <div className="field">
          <label>
            {modal.type === "create"
              ? tr("ui.tag_name")
              : tr("ui.new_tag_name")}
          </label>
          <input
            autoFocus
            maxLength={24}
            value={modalValue}
            placeholder={tr("ui.e_g_work_follow_up")}
            onChange={(event) => setModalValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") confirmModal();
            }}
          />
        </div>
        <div className="tone-field">
          <span className="tone-label">{tr("ui.color")}</span>
          <div className="tone-picker">
            {TAG_COLORS.map((color) => (
              <button
                key={color}
                className={`tone-pick ${color}${modalColor === color ? " active" : ""}`}
                title={color}
                aria-label={tr("msg.tag_color", { color })}
                onClick={() => setModalColor(color)}
              />
            ))}
          </div>
        </div>
      </>
    ) : null;

  menuActionRef.current = (action) => {
    const session = selectedRef.current;
    switch (action) {
      case "settings":
        setView("settings");
        break;
      case "new-session":
        openNewSession();
        break;
      case "close-tab":
        if (session) closeTab(session.id);
        break;
      case "export-json":
        if (session) void exportSessionById(session.id);
        break;
      case "export-markdown":
        if (session) void exportSessionById(session.id, "markdown");
        break;
      case "export-html":
        if (session) void exportSessionById(session.id, "html");
        break;
      case "view-sessions":
        setView("sessions");
        break;
      case "view-insights":
        setView("insights");
        break;
      case "view-tags":
        setView("tags");
        break;
      case "toggle-inspector":
        toggleInspector();
        break;
      case "toggle-theme":
        toggleTheme();
        break;
      case "zen":
        setZen((value) => !value);
        break;
      case "system-terminal":
        if (session) resumeSelected();
        break;
      case "fork":
        if (session) void forkSessionById(session.id);
        break;
      case "branch-tree":
        if (session) openBranchTree();
        break;
      case "session-details":
        toggleInspector();
        break;
      case "open-log":
        openAppLog();
        break;
      case "open-data":
        openDataDir();
        break;
      default:
        break;
    }
  };

  return (
    <>
      <div className="window" id="app">
        <div className="titlebar" onMouseDown={beginWindowDrag}>
          <div className="traffic">
            <button
              className="t t-r"
              title={tr("ui.close")}
              onClick={() => void getCurrentWindow().close()}
            >
              <Icon name="x" />
            </button>
            <button
              className="t t-y"
              title={tr("ui.minimize")}
              onClick={() => void getCurrentWindow().minimize()}
            >
              <span className="t-minus" />
            </button>
            <button
              className="t t-g"
              title={tr("ui.toggle_fullscreen")}
              onClick={toggleAppFullscreen}
            >
              <Icon name="maximize" />
            </button>
          </div>
          <div className="titlebar-title">
            <span className="app-mark">
              <Icon name="terminal" />
            </span>
            Folio <span className="proto">P2.10</span>
          </div>
          <div className="titlebar-actions">
            <button
              className="icon-btn"
              title={tr("ui.toggle_fullscreen")}
              onClick={toggleAppFullscreen}
            >
              <Icon name="maximize" />
            </button>
            <button
              className={`icon-btn sidebar-toggle${compactSidebarOpen ? " active" : ""}`}
              title={tr("ui.show_hide_sidebar")}
              onClick={toggleSidebar}
            >
              <Icon name="sidebar" />
            </button>
            <button
              className="icon-btn"
              title={tr("ui.zen_mode_z")}
              onClick={() => setZen((value) => !value)}
            >
              <Icon name="focus" />
            </button>
            <button
              className="icon-btn"
              title={tr("msg.switch_to_theme", {
                theme: tr(
                  `theme.${
                    themeMeta.kind === "dark"
                      ? DEFAULT_THEME
                      : DEFAULT_DARK_THEME
                  }`,
                ),
              })}
              onClick={toggleTheme}
            >
              <Icon name={themeMeta.kind === "dark" ? "sun" : "moon"} />
            </button>
            <button className="palette-trigger" onClick={() => setPaletteOpen(true)}>
              <Icon name="search" />
              <span>{tr("ui.search_sessions_or_actions")}</span>
              <kbd>⌘K</kbd>
            </button>
          </div>
        </div>

        <div
          className={workspaceClasses}
          id="workspace"
          style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}
        >
          <nav className="rail">
            <div className="rail-logo" title="Folio">
              <Icon name="terminal" />
            </div>
            <div className="rail-nav">
              <button
                className={`rail-btn${view === "sessions" ? " active" : ""}`}
                data-view="sessions"
                data-tip={tr("ui.sessions")}
                aria-label={tr("ui.sessions")}
                onClick={() => {
                  if (view === "sessions") toggleSidebar();
                  else setView("sessions");
                }}
              >
                <Icon name="sessions" />
              </button>
              <button
                className={`rail-btn${view === "insights" ? " active" : ""}`}
                data-view="insights"
                data-tip={tr("ui.insights")}
                aria-label={tr("ui.insights")}
                onPointerEnter={() => preloadView("insights")}
                onFocus={() => preloadView("insights")}
                onClick={() => setView("insights")}
              >
                <Icon name="insights" />
              </button>
              <button
                className={`rail-btn${view === "tags" ? " active" : ""}`}
                data-view="tags"
                data-tip={tr("ui.tags")}
                aria-label={tr("ui.tags")}
                onPointerEnter={() => preloadView("tags")}
                onFocus={() => preloadView("tags")}
                onClick={() => setView("tags")}
              >
                <Icon name="tags" />
              </button>
              <button
                className={`rail-btn${view === "settings" ? " active" : ""}`}
                data-view="settings"
                data-tip={tr("ui.settings")}
                aria-label={tr("ui.settings")}
                onPointerEnter={() => preloadView("settings")}
                onFocus={() => preloadView("settings")}
                onClick={() => setView("settings")}
              >
                <Icon name="settings" />
              </button>
            </div>
            <div className="rail-foot">
              <button
                className="rail-btn"
                data-tour="help"
                data-tip={tr("ui.help_center")}
                aria-label={tr("ui.help_center")}
                onClick={() => openHelp("quickstart")}
              >
                <Icon name="help" />
              </button>
              <button
                className={`rail-btn${inspectorOpen ? " active" : ""}`}
                id="inspectorToggle"
                data-tip={tr("ui.details")}
                aria-label={tr("ui.show_or_hide_the_details_panel")}
                onClick={toggleInspector}
              >
                <Icon name="panel" />
              </button>
              <div className="avatar" title={home.split("/").pop() || "local"}>
                {(home.split("/").pop() || "L").slice(0, 1).toUpperCase()}
              </div>
            </div>
          </nav>

          {isNarrow && compactSidebarOpen ? (
            <button
              className="drawer-backdrop sidebar-backdrop"
              aria-label={tr("ui.close_sidebar")}
              onClick={() => setCompactSidebarOpen(false)}
            />
          ) : null}

          <Sidebar
            sessions={sidebarSessions}
            selectedId={selectedId}
            language={String(preferences.language || "en")}
            query={query}
            messageHits={displayMessageHits}
            searchIndexStatus={searchIndexStatus}
            searchIndexFailed={searchIndexFailed}
            onOpenMessage={openMessageHit}
            onQuery={setQuery}
            filter={filter}
            onFilter={setFilter}
            sort={sort}
            onSort={setSort}
            starred={starred}
            archived={archived}
            onSelect={selectSession}
            onStar={toggleStar}
            onRestore={restoreArchivedSession}
            onNewSession={openNewSession}
            onContextMenu={openSessionMenu}
            batchMode={batchMode}
            batchSelected={batchSelected}
            onToggleBatchMode={toggleBatchMode}
            onToggleBatchSelect={toggleBatchSelect}
            onBatchAction={handleBatchAction}
            tags={tags}
            models={modelOptions}
            tagFilter={tagFilter}
            modelFilter={modelFilter}
            dateFilter={dateFilter}
            onTagFilter={setTagFilter}
            onModelFilter={setModelFilter}
            onDateFilter={setDateFilter}
            guide={guideProps}
          />

          {!isNarrow && sidebarVisible && view === "sessions" ? (
            <div
              className="sidebar-resizer"
              role="separator"
              aria-orientation="vertical"
              title={tr("ui.drag_to_resize_the_session_sidebar")}
              onMouseDown={startSidebarResize}
              onDoubleClick={() => setSidebarWidth(280)}
            />
          ) : null}

          <main
            className={`main${viewMotion ? " view-motion" : ""}${
              modeEntering ? " mode-entering" : ""
            }`}
          >
            {zen ? (
              <div
                className="zen-drag-strip"
                aria-hidden="true"
                onMouseDown={beginWindowDrag}
              />
            ) : null}
            <div
              className={`tabs${preferences.multiRowTabs ? " wrap" : ""}`}
              hidden={
                view === "tags" || view === "settings" || view === "insights"
              }
            >
              {tabs.map((session) => (
                <div
                  className={`tab${session.id === selectedId ? " active" : ""}${
                    recentTabId === session.id ? " tab-enter" : ""
                  }${closingTabId === session.id ? " tab-closing" : ""}`}
                  key={session.id}
                  data-tab={session.id}
                  onClick={() => selectSession(session.id)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setTabMenu({
                      sessionId: session.id,
                      x: event.clientX,
                      y: event.clientY,
                    });
                  }}
                >
                  <i
                    className={`tab-dot tone-${projectTone(session.project)}`}
                    style={{ background: "currentColor" }}
                  />
                  {session.mode === "native" ? (
                    <span className="tab-native" title={tr("ui.terminal_mode")}>
                      <Icon name="terminal" />
                    </span>
                  ) : null}
                  <span className="tab-title">{session.title}</span>
                  <button
                    className="tab-close"
                    title={tr("ui.close_tab")}
                    onClick={(event) => {
                      event.stopPropagation();
                      closeTab(session.id);
                    }}
                  >
                    <Icon name="x" />
                  </button>
                </div>
              ))}
              <button
                className="tab-add"
                id="tabAdd"
                title={tr("ui.new_session")}
                onClick={openNewSession}
              >
                <Icon name="plus" />
              </button>
            </div>

            {view === "sessions" && !onboardingOpen && !depBannerDismissed ? (
              <DependencyBanner
                status={dependencyStatus}
                onDetails={() => {
                  setView("settings");
                  setSettingsSection("diagnostics");
                }}
                onRecheck={() => void refreshEnvironment()}
                onDismiss={() => setDepBannerDismissed(true)}
              />
            ) : null}


            <SessionShell
              footer={
                view === "sessions" &&
                selected &&
                selectedMode === "native" &&
                nativeSessions[selected.id] ? (
                  <TerminalFooter status={nativeStatuses[selected.id]} />
                ) : null
              }
            >
            {Object.entries(nativeSessions)
              .filter(([nativeId]) =>
                allSessions.some((item) => item.id === nativeId),
              )
              .map(([nativeId, cwd]) => {
                const isActive =
                  view === "sessions" && selectedId === nativeId;
                return (
                  <div
                    className={`native-host${isActive ? " active" : ""}`}
                    key={nativeId}
                    aria-hidden={!isActive}
                  >
                    <Suspense
                      fallback={
                        <div
                          className="pty-loading"
                          style={{ background: terminalPreviewBackground }}
                        >
                          {tr("ui.loading")}
                        </div>
                      }
                    >
                      <TerminalPanel
                        ptyId={nativePtyId(nativeId)}
                        cwd={cwd}
                        sessionId={nativeId}
                        newSessionId={
                          draftSessions.some(
                            (session) => session.id === nativeId,
                          )
                            ? nativeId
                            : null
                        }
                        active={isActive}
                        fontSize={
                          Number(preferences.termFontSize) || 12
                        }
                        scrollback={
                          Number(preferences.termScrollback) || 10000
                        }
                        theme={
                          preferences.termTheme === "auto"
                            ? "auto"
                            : preferences.termTheme === "light"
                              ? "light"
                              : "dark"
                        }
                        cursorStyle={preferences.termCursorStyle || "bar"}
                        cursorBlink={Boolean(preferences.termCursorBlink)}
                        appThemeId={themeId}
                        onActivity={() => {
                          nativeActivityRef.current[nativeId] = Date.now();
                        }}
                        onInput={(data) => {
                          if (/[\r\n]/.test(data)) {
                            nativeSubmitAtRef.current[nativeId] = Date.now();
                          }
                        }}
                        onStatusChange={(status) =>
                          setNativeStatuses((current) =>
                            current[nativeId] === status
                              ? current
                              : { ...current, [nativeId]: status },
                          )
                        }
                        onExit={() => void refreshIndex(true)}
                      />
                    </Suspense>
                  </div>
                );
              })}

            {view === "sessions" &&
            selected &&
            selectedMode === "native" &&
            !nativeSessions[selected.id] ? (
              selected.external ? (
                <div
                  className="native-host active native-launcher"
                  data-native-external
                >
                  <div className="native-launcher-card">
                    <span className="native-launcher-icon">
                      <Icon name="external" />
                    </span>
                    <h3>{tr("ui.system_terminal")}</h3>
                    <p>{tr("ui.external_terminal_exit_hint")}</p>
                  </div>
                </div>
              ) : (
                <div className="native-host active native-launcher" data-native-launcher>
                  <div className="native-launcher-card">
                    <span className="native-launcher-icon">
                      <Icon name="terminal" />
                    </span>
                    <h3>{tr("ui.native_terminal_not_running")}</h3>
                    <p>{tr("ui.native_launcher_hint")}</p>
                    <button
                      className="btn primary"
                      onClick={retryNativeLaunch}
                    >
                      <Icon name="play" />
                      {tr("ui.start_native_terminal")}
                    </button>
                  </div>
                </div>
              )
            ) : null}

            {view === "sessions" && selected && !nativeActiveForSelected ? (
              <div
                className="chat-head"
                role="toolbar"
                aria-label={tr("ui.search_in_session")}
              >
                {recentMode ? (
                  <span>
                    {tr("ui.showing_recent_messages")}
                    {hasEarlier ? tr("ui.earlier_messages_are_available") : ""}
                  </span>
                ) : hasMore ? (
                  <span>
                    {tr("msg.loaded_messages_more", { count: messages.length })}
                  </span>
                ) : null}
                {loadingMore || loadingEarlier ? (
                  <span className="muted">{tr("ui.loading")}</span>
                ) : null}
                {invalidLines ? (
                  <span className="warn">
                    {tr("msg.invalid_jsonl_lines", { count: invalidLines })}
                  </span>
                ) : null}
                {messageState === "error" && messageError && messages.length > 0 ? (
                  <span className="danger">{messageError}</span>
                ) : null}
                <span className="grow" />
                {recentMode && hasEarlier ? (
                  <button
                    className="btn small"
                    disabled={loadingEarlier}
                    onClick={loadEarlierMessages}
                  >
                    {tr("ui.load_earlier")}
                  </button>
                ) : null}
                {hasMore ? (
                  <button className="btn small" onClick={loadMoreMessages}>
                    {tr("ui.load_more")}
                  </button>
                ) : null}
                {!recentMode && hasMore ? (
                  <button className="btn small ghost" onClick={loadRecentMessages}>
                    {tr("ui.view_recent")}
                  </button>
                ) : null}
                <button
                  className="icon-btn chat-search-btn"
                  data-chat-search
                  title={tr("ui.search_in_session")}
                  aria-label={tr("ui.search_in_session")}
                  onClick={openTranscriptSearch}
                >
                  <Icon name="search" />
                </button>
              </div>
            ) : null}

            {view === "sessions" &&
            selected &&
            transcriptSearchOpen &&
            !nativeActiveForSelected ? (
              <div className="transcript-search">
                <Icon name="search" />
                <input
                  id="transcriptSearchInput"
                  value={transcriptSearchQuery}
                  placeholder={tr("ui.search_in_session")}
                  spellCheck={false}
                  onChange={(event) => {
                    setTranscriptSearchQuery(event.target.value);
                    setTranscriptSearchIndex(0);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      moveTranscriptHit(event.shiftKey ? -1 : 1);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      closeTranscriptSearch();
                    }
                  }}
                />
                <span className="transcript-search-count">
                  {transcriptSearchMatches.length
                    ? `${Math.min(transcriptSearchIndex, transcriptSearchMatches.length - 1) + 1}/${transcriptSearchMatches.length}`
                    : "0/0"}
                </span>
                <button
                  title={tr("ui.search_previous")}
                  disabled={!transcriptSearchMatches.length}
                  onClick={() => moveTranscriptHit(-1)}
                >
                  <Icon name="chevron" className="ic rotate-up" />
                </button>
                <button
                  title={tr("ui.search_next")}
                  disabled={!transcriptSearchMatches.length}
                  onClick={() => moveTranscriptHit(1)}
                >
                  <Icon name="chevron" className="ic rotate-down" />
                </button>
                <button title={tr("ui.close")} onClick={closeTranscriptSearch}>
                  <Icon name="x" />
                </button>
              </div>
            ) : null}

            <div
              className={`view-scroll${view === "sessions" ? " sessions-scroll" : ""}${
                view === "tags" ? " no-scroll" : ""
              }${nativeActiveForSelected ? " native-hidden" : ""}`}
              id="viewScroll"
              ref={viewScrollRef}
              onScroll={updateScrollState}
            >
              {view === "sessions" ? (
                !selected &&
                allSessions.length === 0 &&
                indexState !== "idle" &&
                indexState !== "loading" ? (
                  <EmptySessionsState
                    onNewSession={openNewSession}
                    onOpenHelp={() => openHelp("quickstart")}
                    onOpenDiagnostics={() => {
                      setView("settings");
                      setSettingsSection("diagnostics");
                    }}
                  />
                ) : transcriptPlaceholder ? (
                  <div className="transcript">
                    <div className="empty-list">
                      {allSessions.length
                        ? tr("ui.opening_session")
                        : tr("ui.loading_sessions")}
                    </div>
                  </div>
                ) : (
                <Transcript
                  session={selected}
                  language={String(preferences.language || "en")}
                  messages={renderedMessages}
                  loading={messageState === "loading"}
                  error={messageError}
                  showTools={Boolean(preferences.showTools)}
                  expandClaude={Boolean(preferences.expandClaude)}
                  expandThinking={Boolean(preferences.expandThinking)}
                  scrollRef={viewScrollRef}
                  recentMode={recentMode}
                  bottomSignal={transcriptBottomSignal}
                  targetMessageId={
                    searchTarget?.sessionId === selectedId
                      ? searchTarget.messageId
                      : null
                  }
                  focusTarget={transcriptFocus}
                  searchMatchIds={transcriptSearchMatchSet}
                  followLatest={Boolean(
                    selectedLiveRun &&
                      selectedLiveRun.sessionId === selectedId &&
                      (selectedLiveRun.status === "running" ||
                        selectedLiveRun.status === "stopping"),
                  )}
                  onForkFromMessage={transcriptForkFromMessage}
                  onCopyMessage={transcriptCopyMessage}
                  onRetryMessage={transcriptRetryMessage}
                  onEditMessage={transcriptEditMessage}
                  onRewindMessage={transcriptRewindMessage}
                  onOpenSubagent={transcriptOpenSubagent}
                />
                )
              ) : null}

              {view === "insights" ? (
                <Suspense fallback={<div className="view-loading">{tr("ui.loading")}</div>}>
                  <InsightsView sessions={allViews} onOpenSession={selectSession} />
                </Suspense>
              ) : null}

              {view === "tags" ? (
                <Suspense fallback={<div className="view-loading">{tr("ui.loading")}</div>}>
                <TagsView
                  tags={tags}
                  sessions={allViews}
                  selectedTag={tagSelected}
                  onSelectTag={setTagSelected}
                  onCreate={() => openTagModal("create")}
                  onRename={(tag) => openTagModal("rename", tag)}
                  onDelete={(tag) => openTagModal("delete", tag)}
                  onMerge={(tag) => openTagModal("merge", tag)}
                  onOpenSession={selectSession}
                  onRemoveFromSession={removeTag}
                />
                </Suspense>
              ) : null}

              {view === "settings" ? (
                <Suspense fallback={<div className="view-loading">{tr("ui.loading")}</div>}>
                <SettingsView
                  preferences={preferences}
                  setPref={setPref}
                  section={settingsSection}
                  onSection={setSettingsSection}
                  sessions={allViewsUnfiltered}
                  ignoredProjects={ignoredProjects}
                  onToggleIgnoredProject={toggleIgnoredProject}
                  onReindex={() => rebuildIndex()}
                  onClearMessageIndex={() => void clearMessageSearchIndex()}
                  onExport={() =>
                    void exportJson("claude-sessions-index.json", { sessions: allViews })
                  }
                  onCopy={copyText}
                  onBackup={() => void backupIndex()}
                  onOpenLog={openAppLog}
                  onOpenDataDir={openDataDir}
                  onRescanProject={(project) => void rescanProject(project)}
                  permissionRules={permissionRules}
                  permissionAudit={permissionAudit}
                  onDeletePermissionRule={(id) =>
                    setPermissionRules((current) =>
                      current.filter((item) => item.id !== id),
                    )
                  }
                  onClearPermissionRules={() => setPermissionRules([])}
                  onClearPermissionAudit={() => setPermissionAudit([])}
                  onRuntimeRestarted={handleRuntimeRestarted}
                  runtimeSessionId={selectedId}
                  projectCwd={selected?.cwd || null}
                  onToast={addToast}
                  runtimeBusy={
                    Object.values(liveRuns).some(
                      (run) =>
                        run.status === "running" ||
                        run.status === "stopping",
                    ) || Object.keys(nativeSessions).length > 0
                  }
                  onRevealPath={(path) =>
                    void invoke("reveal_path", { path }).catch((cause) =>
                      addToast(String(cause), "warn"),
                    )
                  }
                  projectConfigs={projectConfigs}
                  onUpdateProjectConfig={updateProjectConfig}
                  promptTemplates={promptTemplates}
                  onSavePromptTemplate={savePromptTemplate}
                  onDeletePromptTemplate={deletePromptTemplate}
                  onReplayOnboarding={replayOnboarding}
                  onOpenHelp={() => openHelp("quickstart")}
                  onResetChecklist={resetChecklist}
                />
                </Suspense>
              ) : null}
            </div>

            {view === "sessions" &&
            selected &&
            !nativeActiveForSelected &&
            !hasNewMessages &&
            !atBottom &&
            !promptPickerOpen ? (
              <button
                className="jump-latest-btn"
                title={tr("ui.jump_to_latest_message")}
                onClick={jumpToLatest}
              >
                <Icon name="down" />
                {tr("ui.latest")}
              </button>
            ) : null}

            {view === "sessions" &&
            !nativeActiveForSelected &&
            hasNewMessages &&
            !promptPickerOpen ? (
              <button
                className="btn primary new-messages-btn"
                onClick={() => {
                  setHasNewMessages(false);
                  if (selectedId) loadMessages(selectedId, true);
                }}
              >
                {tr("ui.new_messages_view_latest")}
              </button>
            ) : null}

            {view === "sessions" &&
            !nativeActiveForSelected &&
            selectedLiveRun &&
            selectedLiveRun.sessionId === selectedId &&
            selectedLiveRun.tasks.length ? (
              <div className="live-tasks">
                <div className="live-tasks-head">
                  <Icon name="fork" />
                  <b>{tr("ui.background_tasks")}</b>
                  <span>{selectedLiveRun.tasks.length}</span>
                </div>
                <div className="live-task-scroll">
                  {selectedLiveRun.tasks.map((task) => (
                    <div
                      className={`live-task ${task.status}${
                        expandedTasks.has(task.id) ? " expanded" : ""
                      }`}
                      key={task.id}
                      onClick={() =>
                        setExpandedTasks((current) => {
                          const next = new Set(current);
                          if (next.has(task.id)) next.delete(task.id);
                          else next.add(task.id);
                          return next;
                        })
                      }
                    >
                      <i
                        className={`dot ${
                          task.status === "running"
                            ? "busy"
                            : task.status === "failed" || task.status === "killed"
                              ? "off"
                              : "idle"
                        }`}
                      />
                      <div className="lt-main">
                        <span>{task.description}</span>
                        {task.summary || task.lastTool ? (
                          <em>{task.summary || task.lastTool}</em>
                        ) : null}
                        {expandedTasks.has(task.id) ? (
                          <div className="lt-detail">
                            <span>id: {task.id}</span>
                            {task.subagent ? (
                              <span>{tr("ui.subagent")}: {task.subagent}</span>
                            ) : null}
                            <span>
                              {task.isBackground
                                ? tr("ui.background_run")
                                : tr("ui.foreground_run")}
                            </span>
                            {task.lastTool ? (
                              <span>{tr("ui.last_tool")}: {task.lastTool}</span>
                            ) : null}
                            {task.error ? (
                              <span className="danger">{task.error}</span>
                            ) : null}
                            {task.toolUseId ? (
                              <button
                                className="btn ghost small"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void openSubagentTranscript(
                                    task.toolUseId!,
                                    task.description,
                                  );
                                }}
                              >
                                {tr("ui.view_subagent_transcript")}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                      <div className="lt-meta">
                        <span>{tr(`ui.task_status.${task.status}`)}</span>
                        {task.tokens ? <span>{fmtNum(task.tokens)} tok</span> : null}
                        {task.durationMs ? (
                          <span>{Math.round(task.durationMs / 1000)}s</span>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {view === "sessions" &&
            selected &&
            !nativeActiveForSelected &&
            queuePanelOpen &&
            selectedQueue.length ? (
              <div className="queue-panel">
                <div className="queue-panel-head">
                  <Icon name="send" />
                  <b>{tr("ui.queue")}</b>
                  <span>{selectedQueue.length}</span>
                  {queuePaused ? (
                    <em>{tr("ui.queue_paused")}</em>
                  ) : null}
                  <span className="grow" />
                  <button
                    className="btn ghost small"
                    onClick={() => setQueuePaused((value) => !value)}
                  >
                    {queuePaused ? tr("ui.queue_resume") : tr("ui.queue_pause")}
                  </button>
                  <button
                    className="btn ghost small"
                    onClick={() => {
                      queueActivityRef.current.delete(selected.id);
                      setQueuedPrompts((current) => ({
                        ...current,
                        [selected.id]: [],
                      }));
                    }}
                  >
                    {tr("ui.clear_queue")}
                  </button>
                  <button
                    className="icon-btn"
                    title={tr("ui.close")}
                    onClick={() => setQueuePanelOpen(false)}
                  >
                    <Icon name="x" />
                  </button>
                </div>
                <div className="queue-panel-list">
                  {selectedQueue.map((item, index) => (
                    <div
                      className={`queue-panel-item${queueDragIndex === index ? " dragging" : ""}`}
                      key={item.id}
                      draggable
                      onDragStart={(event) => {
                        event.dataTransfer.setData("text/plain", String(index));
                        event.dataTransfer.effectAllowed = "move";
                        setQueueDragIndex(index);
                      }}
                      onDragEnd={() => setQueueDragIndex(null)}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (queueDragIndex !== null) {
                          reorderQueuedPrompt(queueDragIndex, index);
                        }
                        setQueueDragIndex(null);
                      }}
                    >
                      <span className="queue-panel-text" title={item.text}>
                        {item.text}
                      </span>
                      {item.attachments.length ? (
                        <span
                          className="queue-attachments"
                          title={item.attachments
                            .map((attachment) => attachment.name)
                            .join(", ")}
                        >
                          <Icon name="paperclip" />
                          {item.attachments.length}
                        </span>
                      ) : null}
                      <div className="queue-panel-actions">
                        <button
                          title={tr("ui.queue_move_up")}
                          disabled={index === 0}
                          onClick={() => moveQueuedPrompt(index, -1)}
                        >
                          <Icon name="chevron" className="ic rotate-up" />
                        </button>
                        <button
                          title={tr("ui.queue_move_down")}
                          disabled={index === selectedQueue.length - 1}
                          onClick={() => moveQueuedPrompt(index, 1)}
                        >
                          <Icon name="chevron" className="ic rotate-down" />
                        </button>
                        <button
                          title={tr("ui.queue_edit")}
                          onClick={() => editQueuedPrompt(index)}
                        >
                          <Icon name="edit" />
                        </button>
                        <button
                          title={tr("ui.queue_send_now")}
                          onClick={() => sendQueuedNow(index)}
                        >
                          <Icon name="send" />
                        </button>
                        <button
                          title={tr("ui.remove")}
                          onClick={() => removeQueuedPrompt(index)}
                        >
                          <Icon name="x" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {view === "sessions" &&
            selected &&
            !nativeActiveForSelected &&
            !archived.has(selected.id) ? (
              <div className="composer-zone" id="composerZone">
                {composerPermissionValue === "plan" ? (
                  <div className="plan-mode-hint">
                    <Icon name="lock" />
                    {tr("ui.plan_mode_hint")}
                  </div>
                ) : null}
                <div className="composer" id="composer">
                  {promptPickerOpen ? (
                    <div
                      className="prompt-picker"
                      role="dialog"
                      aria-label={tr("ui.use_prompt_template")}
                    >
                      <div className="prompt-picker-head">
                        <Icon name="note" />
                        <input
                          autoFocus
                          value={promptPickerQuery}
                          placeholder={tr("ui.search_prompt_templates")}
                          spellCheck={false}
                          onChange={(event) =>
                            setPromptPickerQuery(event.target.value)
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.preventDefault();
                              setPromptPickerOpen(false);
                            }
                          }}
                        />
                        <button
                          title={tr("ui.close")}
                          aria-label={tr("ui.close")}
                          onClick={() => setPromptPickerOpen(false)}
                        >
                          <Icon name="x" />
                        </button>
                      </div>
                      <div className="prompt-picker-list">
                        {filteredPromptTemplates.length ? (
                          filteredPromptTemplates.map((template) => (
                            <button
                              type="button"
                              className="prompt-picker-item"
                              key={template.id}
                              onClick={() => insertPromptTemplate(template)}
                            >
                              <b>{template.name}</b>
                              <span>
                                {template.text
                                  .trim()
                                  .replace(/\s+/g, " ")
                                  .slice(0, 140)}
                              </span>
                            </button>
                          ))
                        ) : (
                          <div className="prompt-picker-empty">
                            <b>
                              {promptTemplates.length
                                ? tr("ui.no_prompt_templates_match")
                                : tr("ui.no_prompt_templates")}
                            </b>
                            {!promptTemplates.length ? (
                              <span>{tr("ui.prompt_templates_empty_hint")}</span>
                            ) : null}
                          </div>
                        )}
                      </div>
                      <div className="prompt-picker-foot">
                        <button
                          type="button"
                          className="btn ghost small"
                          onClick={() => {
                            setPromptPickerOpen(false);
                            setView("settings");
                            setSettingsSection("prompts");
                          }}
                        >
                          <Icon name="settings" />
                          {tr("ui.manage_prompt_templates")}
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {selectedAttachments.length ? (
                    <div className="composer-attachments">
                      {selectedAttachments.map((attachment) => (
                        <span
                          className="composer-attachment"
                          key={attachment.id}
                          title={attachment.path}
                        >
                          <Icon
                            name={
                              attachment.mediaType.startsWith("image/")
                                ? "paperclip"
                                : "file"
                            }
                          />
                          <span>{attachment.name}</span>
                          <em>
                            {attachment.mediaType === "application/pdf"
                              ? "PDF"
                              : attachment.mediaType.startsWith("image/")
                                ? "IMG"
                                : "TXT"}
                          </em>
                          <button
                            title={tr("ui.remove")}
                            onClick={() =>
                              removeComposerAttachment(attachment.id)
                            }
                          >
                            <Icon name="x" />
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <ComposerInput
                    ref={composerRef}
                    key={selected.id}
                    sessionId={selected.id}
                    cwd={selected.cwd}
                    initialText={composerDraftsRef.current[selected.id] || ""}
                    slashCommands={slashCommands}
                    running={Boolean(
                      selectedLiveRun &&
                        (selectedLiveRun.status === "running" ||
                          selectedLiveRun.status === "stopping"),
                    )}
                    stopping={selectedLiveRun?.status === "stopping"}
                    retryText={
                      selectedLiveRun?.status === "error"
                        ? selectedLiveRun.userText
                        : null
                    }
                    promptPickerOpen={promptPickerOpen}
                    reduceMotion={preferences.reduceMotion}
                    onSend={sendMessage}
                    onStop={stopMessage}
                    onDraftChange={setComposerDraft}
                    onPaste={(event) => void handleComposerPaste(event)}
                    onAttach={() => void pickMentionFile()}
                    onTogglePromptPicker={() => {
                      setPromptPickerOpen((value) => !value);
                      setPromptPickerQuery("");
                    }}
                    onSlashQueryActive={setSlashQueryActive}
                    left={
                      <div className="composer-left">
                      <select
                        className="mini-select composer-select"
                        title={tr("ui.model")}
                        value={composerModelValue}
                        onChange={(event) =>
                          changeComposerModel(event.target.value)
                        }
                      >
                        <option value="">
                          {tr("ui.default_model_inherit_from_claude_settings")}
                        </option>
                        {modelOptions.map((model) => (
                          <option value={model} key={model}>
                            {model}
                          </option>
                        ))}
                        {composerModelValue &&
                        !modelOptions.includes(composerModelValue) ? (
                          <option value={composerModelValue}>
                            {composerModelValue}
                          </option>
                        ) : null}
                      </select>
                      <select
                        className="mini-select composer-select"
                        title={tr("ui.permission_mode")}
                        value={composerPermissionValue}
                        onChange={(event) =>
                          changeComposerPermission(event.target.value)
                        }
                      >
                        <option value="default">{tr("ui.permission_mode_default")}</option>
                        <option value="auto">{tr("ui.permission_mode_auto")}</option>
                        <option value="plan">{tr("ui.permission_mode_plan")}</option>
                        <option value="acceptEdits">
                          {tr("ui.permission_mode_accept_edits")}
                        </option>
                      </select>
                      <span className="composer-hint">
                        {selectedLiveRun && selectedLiveRun.sessionId === selectedId
                          ? selectedLiveRun.status === "running"
                            ? permissionQueue.some(
                                (item) => item.runId === selectedLiveRun.runId,
                              )
                              ? tr("ui.waiting_for_permission")
                              : selectedLiveRun.activity || tr("ui.claude_responding")
                            : selectedLiveRun.status === "stopping"
                              ? tr("ui.stopping")
                              : selectedLiveRun.status === "error"
                                ? selectedLiveRun.error || tr("ui.response_failed")
                                : tr("ui.response_complete")
                          : selected.external
                            ? tr("ui.external_session_warning")
                            : tr("ui.enter_to_send")}
                      </span>
                      {selectedQueue.length ||
                      queueChipExit?.sessionId === selectedId ? (
                        <span
                          className={`queue-chip-group${
                            selectedQueue.length ? "" : " closing"
                          }`}
                        >
                          <button
                            className={`queue-chip${queuePanelOpen ? " open" : ""}`}
                            title={tr("ui.open_queue")}
                            disabled={!selectedQueue.length}
                            onClick={() => setQueuePanelOpen((value) => !value)}
                          >
                            {queuePaused ? <Icon name="restore" /> : null}
                            {tr("msg.queued_count", {
                              count:
                                selectedQueue.length ||
                                queueChipExit?.count ||
                                0,
                            })}
                            <Icon name="down" />
                          </button>
                          {queuePaused && selectedQueue.length ? (
                            <button
                              className="queue-clear"
                              title={tr("ui.clear_queue")}
                              onClick={() =>
                                setQueuedPrompts((current) => ({
                                  ...current,
                                  [selected.id]: [],
                                }))
                              }
                            >
                              <Icon name="x" />
                            </button>
                          ) : null}
                        </span>
                      ) : null}
                      </div>
                    }
                  />
                </div>
                <div className="composer-foot">
                  {tr("ui.sdk_stream_footer")}
                </div>
              </div>
            ) : null}
            </SessionShell>
          </main>

          {isCompactInspector && inspectorOpen ? (
            <button
              className={`drawer-backdrop inspector-backdrop${
                compactInspectorClosing ? " closing" : ""
              }`}
              aria-label={tr("ui.close_details_panel")}
              onClick={closeCompactInspector}
            />
          ) : null}

          {view === "sessions" || view === "insights" ? (
            <Inspector
              drawerOpen={
                isCompactInspector && inspectorOpen && !compactInspectorClosing
              }
              drawerClosing={isCompactInspector && compactInspectorClosing}
              session={inspectorOpen ? selected : null}
              mode={selectedMode}
              terminalStatus={
                selectedMode === "native"
                  ? selected && (nativeStatuses[selected.id] ??
                      (nativeSessions[selected.id] ? "running" : null))
                  : null
              }
              tags={tags}
              onClose={toggleInspector}
              onAssignTag={inspectorAssignTag}
              onRemoveTag={inspectorRemoveTag}
              onCopyId={inspectorCopyId}
              onTagClick={inspectorTagClick}
            />
          ) : null}
        </div>

        <div className="statusbar">
          <div className="status-left">
            <button
              className="status-live"
              title={tr("ui.open_run_center")}
              onClick={() => setRunCenterOpen(true)}
            >
              <i className={`dot ${runningCount ? "busy" : "off"}`} />
              <b>{runningCount}</b>{" "}
              {tr("ui.sessions_running")}
            </button>
            {Object.keys(nativeRestoreCandidates).length ? (
              <>
                <span className="status-sep" />
                <span className="status-native-restore">
                  <button
                    onClick={restoreLastNativeSessions}
                    title={tr("msg.restore_native_count", {
                      count: Object.keys(nativeRestoreCandidates).length,
                    })}
                  >
                    <Icon name="terminal" />
                    {tr("msg.restore_native_count", {
                      count: Object.keys(nativeRestoreCandidates).length,
                    })}
                  </button>
                  <button
                    className="status-dismiss"
                    title={tr("ui.dismiss")}
                    onClick={dismissNativeRestore}
                  >
                    <Icon name="x" />
                  </button>
                </span>
              </>
            ) : null}
            <span className="status-sep" />
            <span>{selectedCwdDisplay}</span>
          </div>
          <div className="status-right">
            {Object.keys(nativeSessions).length ? (
              <>
                <span
                  className="status-native"
                  title={tr("msg.native_memory_hint", {
                    count: Object.keys(nativeSessions).length,
                  })}
                >
                  <Icon name="terminal" />
                  {Object.keys(nativeSessions).length}
                </span>
                <span className="status-sep" />
              </>
            ) : null}
            <span>
              {indexState === "loading"
                ? indexProgress
                  ? tr("msg.index_progress", indexProgress)
                  : tr("ui.indexing")
                : indexState === "error"
                  ? tr("ui.index_failed")
                  : "SQLite FTS5"}
            </span>
            {indexState === "loading" ? (
              <button
                className="status-cancel"
                onClick={() => void invoke("cancel_index")}
              >
                {tr("ui.cancel_index")}
              </button>
            ) : null}
            <span className="status-sep" />
            <span>
              {tr("msg.index_status", {
                size: fmtBytes(totalIndexBytes),
                count: allSessions.length,
              })}
            </span>
          </div>
        </div>

        {zen ? (
          <>
            <div className="zen-progress" aria-hidden="true" />
            <button
              className="zen-exit"
              title={tr("ui.exit_zen_mode")}
              onClick={() => setZen(false)}
            >
              <Icon name="focus" />
              <span>{tr("ui.exit_zen_mode")}</span>
              <kbd>esc</kbd>
            </button>
          </>
        ) : null}

        {(["n", "s", "e", "w", "nw", "ne", "sw", "se"] as const).map(
          (edge) => (
            <div
              key={edge}
              className={`resize-handle rh-${edge}`}
              onMouseDown={(event) => beginWindowResize(edge, event)}
            />
          ),
        )}
      </div>

      <Palette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        sessions={allViews}
        actions={paletteActions}
        onOpenSession={selectSession}
      />

      {branchTreeOpen && selected ? (
        <BranchTree
          sessions={allViews}
          links={branchLinks}
          currentId={selected.id}
          onOpenSession={(id) => {
            selectSession(id);
            setBranchTreeOpen(false);
          }}
          onClose={() => setBranchTreeOpen(false)}
        />
      ) : null}

      {tabMenu ? (() => {
        const tabIndex = tabs.findIndex(
          (session) => session.id === tabMenu.sessionId,
        );
        if (tabIndex < 0) return null;
        const tabSession = tabs[tabIndex];
        const tabIds = tabs.map((session) => session.id);
        const closeMenu = () => setTabMenu(null);
        return (
          <>
            <button
              className="context-backdrop"
              aria-label={tr("ui.close_menu")}
              onClick={closeMenu}
            />
            <div
              className="context-menu tab-context-menu"
              role="menu"
              aria-label={tr("ui.tab_actions")}
              style={{
                left: Math.min(tabMenu.x, window.innerWidth - 230),
                top: Math.max(
                  8,
                  Math.min(tabMenu.y, window.innerHeight - 220),
                ),
              }}
            >
              <div className="context-head">{tabSession.title}</div>
              <button
                role="menuitem"
                data-tab-action="close"
                onClick={() => {
                  closeMenu();
                  closeTab(tabSession.id);
                }}
              >
                <Icon name="x" />
                {tr("ui.close_tab")}
              </button>
              <div className="context-sep" />
              <button
                role="menuitem"
                data-tab-action="close-others"
                disabled={tabIds.length <= 1}
                onClick={() => {
                  closeMenu();
                  closeTabsNow(
                    tabIds.filter((id) => id !== tabSession.id),
                    tabSession.id,
                  );
                }}
              >
                <Icon name="x" />
                {tr("ui.close_other_tabs")}
              </button>
              <button
                role="menuitem"
                data-tab-action="close-ended"
                disabled={
                  !tabIds.some(
                    (id) => id !== tabSession.id && !tabHasActiveWork(id),
                  )
                }
                onClick={() => {
                  closeMenu();
                  closeTabsNow(
                    tabIds.filter(
                      (id) => id !== tabSession.id && !tabHasActiveWork(id),
                    ),
                    tabSession.id,
                  );
                }}
              >
                <Icon name="x" />
                {tr("ui.close_other_ended_tabs")}
              </button>
            </div>
          </>
        );
      })() : null}

      {sessionMenu ? (() => {
        const isArchived = archived.has(sessionMenu.id);
        const menuSession = allViews.find((session) => session.id === sessionMenu.id);
        return (
          <>
            <button
              className="context-backdrop"
              aria-label={tr("ui.close_menu")}
              onClick={() => setSessionMenu(null)}
            />
            <div
              className="context-menu"
              style={{
                left: Math.min(sessionMenu.x, window.innerWidth - 210),
                top: Math.max(
                  8,
                  Math.min(sessionMenu.y, window.innerHeight - 420),
                ),
              }}
            >
              {menuSession ? (
                <button
                  onClick={() => {
                    openRename(menuSession);
                    setSessionMenu(null);
                  }}
                >
                  <Icon name="edit" />
                  {tr("ui.rename_session")}
                </button>
              ) : null}
              {menuSession &&
              sessionModes[menuSession.id] === "native" &&
              !nativeSessions[menuSession.id] ? (
                <button
                  onClick={() => {
                    resumeSession(menuSession);
                    setSessionMenu(null);
                  }}
                >
                  <Icon name="play" />
                  {tr("ui.resume_in_terminal")}
                </button>
              ) : null}
              {menuSession && externalSessions[menuSession.id] ? (
                <button
                  onClick={() => {
                    releaseExternalSession(menuSession.id);
                    addToast(tr("ui.external_claim_released"));
                    setSessionMenu(null);
                  }}
                >
                  <Icon name="x" />
                  {tr("ui.release_external_claim")}
                </button>
              ) : null}
              {menuSession &&
              (nativeSessions[menuSession.id] ||
                menuSession.live ||
                externalSessions[menuSession.id]) ? (
                <button
                  onClick={() => {
                    void exitBackgroundProcess(menuSession.id);
                    setSessionMenu(null);
                  }}
                >
                  <Icon name="stop" />
                  {tr("ui.exit_background_process")}
                </button>
              ) : null}
              {menuSession ? (
                <button
                  onClick={() => {
                    void forkSessionById(menuSession.id);
                    setSessionMenu(null);
                  }}
                >
                  <Icon name="fork" />
                  {tr("ui.fork")}
                </button>
              ) : null}
              {menuSession ? (
                <button
                  onClick={() => {
                    void invoke("reveal_path", { path: menuSession.path }).catch((cause) =>
                      addToast(String(cause), "warn"),
                    );
                    setSessionMenu(null);
                  }}
                >
                  <Icon name="folder" />
                  {tr("ui.reveal_in_finder")}
                </button>
              ) : null}
              <button
                onClick={() => {
                  setTagPickerSession(sessionMenu.id);
                  setTagPickerValue("");
                  setSessionMenu(null);
                }}
              >
                <Icon name="tags" />
                {tr("ui.add_tag_2")}
              </button>
              <button
                onClick={() => {
                  void exportSessionById(sessionMenu.id);
                  setSessionMenu(null);
                }}
              >
                <Icon name="download" />
                {tr("ui.export_json")}
              </button>
              <button
                onClick={() => {
                  void exportSessionById(sessionMenu.id, "markdown");
                  setSessionMenu(null);
                }}
              >
                <Icon name="download" />
                {tr("ui.export_markdown")}
              </button>
              <button
                onClick={() => {
                  void exportSessionById(sessionMenu.id, "html");
                  setSessionMenu(null);
                }}
              >
                <Icon name="download" />
                {tr("ui.export_html")}
              </button>
              <button
                onClick={() => {
                  selectSession(sessionMenu.id);
                  setSessionMenu(null);
                  openBranchTree();
                }}
              >
                <Icon name="branch" />
                {tr("ui.branch_tree")}
              </button>
              <button
                onClick={() => {
                  selectSession(sessionMenu.id);
                  setSessionMenu(null);
                  setCompactSidebarOpen(false);
                  cancelInspectorClose();
                  if (isCompactInspector) setCompactInspectorOpen(true);
                  else setPref("showInspector", true);
                }}
              >
                <Icon name="panel" />
                {tr("ui.session_details")}
              </button>
              <button
                onClick={() => {
                  void copyText(
                    sessionMenu.id,
                    tr("ui.session_id_copied"),
                  );
                  setSessionMenu(null);
                }}
              >
                <Icon name="copy" />
                {tr("ui.copy_session_id")}
              </button>
              <button
                disabled={!isArchived && starred.has(sessionMenu.id)}
                title={
                  !isArchived && starred.has(sessionMenu.id)
                    ? tr("ui.starred_cannot_archive")
                    : undefined
                }
                onClick={() => {
                  archiveSession(sessionMenu.id, isArchived);
                  setSessionMenu(null);
                }}
              >
                <Icon name={isArchived ? "restore" : "archive"} />
                {isArchived
                  ? tr("ui.restore_to_session_list")
                  : tr("ui.archive")}
              </button>
              {isArchived ? (
                <button
                  className="danger"
                  onClick={() => {
                    setPendingDeleteSession(sessionMenu.id);
                    setSessionMenu(null);
                  }}
                >
                  <Icon name="trash" />
                  {tr("ui.delete_permanently_2")}
                </button>
              ) : null}
            </div>
          </>
        );
      })() : null}

      {tagPickerSession ? (() => {
        const pickerSession = allViews.find((session) => session.id === tagPickerSession);
        if (!pickerSession) return null;
        return (
          <Modal
            title={tr("ui.add_tag")}
            subtitle={pickerSession.title}
            confirmLabel={tr("ui.done")}
            onConfirm={() => setTagPickerSession(null)}
            onClose={() => setTagPickerSession(null)}
          >
            <div className="tag-picker-list">
              {tags.map((tag) => {
                const assigned = pickerSession.tags.includes(tag.name);
                return (
                  <button
                    key={tag.id}
                    className={`tag-picker-item${assigned ? " assigned" : ""}`}
                    disabled={assigned}
                    onClick={() => void addTagToSession(pickerSession.id, tag.name)}
                  >
                    <i className={`tag-dot t${tagTone(tag.color)}`} />
                    <span className="tag-picker-name">{tag.name}</span>
                    <span className="tag-picker-count">
                      {assigned
                        ? tr("ui.added")
                        : tr("msg.session_count", { count: tag.count })}
                    </span>
                  </button>
                );
              })}
              {!tags.length ? (
                <div className="session-size-note">
                  {tr("ui.no_tags_yet_create_one_below")}
                </div>
              ) : null}
            </div>
            <div className="field" style={{ marginTop: 14 }}>
              <label>{tr("ui.new_tag")}</label>
              <div className="field-row">
                <input
                  value={tagPickerValue}
                  maxLength={24}
                  placeholder={tr("ui.type_a_tag_name_and_press_enter")}
                  onChange={(event) => setTagPickerValue(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void addTagToSession(pickerSession.id, tagPickerValue).then(() =>
                        setTagPickerValue(""),
                      );
                    }
                  }}
                />
                <button
                  className="btn small"
                  onClick={() =>
                    void addTagToSession(pickerSession.id, tagPickerValue).then(() =>
                      setTagPickerValue(""),
                    )
                  }
                >
                  {tr("ui.add")}
                </button>
              </div>
            </div>
          </Modal>
        );
      })() : null}

      {renameSessionId ? (
        <Modal
          title={tr("ui.rename_session")}
          confirmLabel={tr("ui.save")}
          onConfirm={() => void confirmRename()}
          onClose={() => setRenameSessionId(null)}
        >
          <div className="field">
            <label>{tr("ui.session_name")}</label>
            <input
              autoFocus
              maxLength={80}
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void confirmRename();
              }}
            />
          </div>
          <label className="rename-writeback">
            <input
              type="checkbox"
              checked={renameWriteback}
              onChange={(event) => setRenameWriteback(event.target.checked)}
            />
            {tr("ui.rename_writeback")}
          </label>
        </Modal>
      ) : null}

      {batchTagOpen ? (
        <Modal
          title={tr("ui.batch_add_tag")}
          subtitle={tr("msg.selected_count", { count: batchSelected.size })}
          confirmLabel={tr("ui.add")}
          confirmDisabled={!batchTagValue.trim()}
          onConfirm={() => void batchAddTag()}
          onClose={() => setBatchTagOpen(false)}
        >
          <div className="field">
            <label>{tr("ui.tag")}</label>
            <input
              autoFocus
              list="batch-tag-options"
              maxLength={24}
              value={batchTagValue}
              placeholder={tr("ui.type_a_tag_name_and_press_enter")}
              onChange={(event) => setBatchTagValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void batchAddTag();
              }}
            />
            <datalist id="batch-tag-options">
              {tags.map((tag) => (
                <option value={tag.name} key={tag.id} />
              ))}
            </datalist>
          </div>
        </Modal>
      ) : null}

      {messageEdit ? (
        <Modal
          title={tr("ui.edit_and_resend_title")}
          subtitle={tr("ui.edit_and_resend_desc")}
          confirmLabel={
            messageEditBusy
              ? tr("ui.loading")
              : tr("ui.edit_and_send")
          }
          confirmDisabled={messageEditBusy || !messageEditDraft.trim()}
          onConfirm={() => void confirmMessageEdit()}
          onClose={() => {
            if (!messageEditBusy) setMessageEdit(null);
          }}
        >
          <div className="field">
            <label>{tr("ui.message")}</label>
            <textarea
              autoFocus
              className="message-edit-input"
              value={messageEditDraft}
              spellCheck={false}
              onChange={(event) => setMessageEditDraft(event.target.value)}
            />
          </div>
          <p className="mcp-secret-note">
            {selected &&
            runHistory.some(
              (entry) =>
                entry.sessionId === selected.id &&
                entry.userText === messageEdit.text &&
                entry.attachments?.length,
            )
              ? tr("ui.edit_preserves_attachments")
              : tr("ui.edit_attachments_unavailable")}
          </p>
        </Modal>
      ) : null}

      {rewindPreview ? (
        <Modal
          title={tr("ui.rewind_files")}
          subtitle={tr("ui.rewind_subtitle")}
          confirmLabel={
            rewindBusy ? tr("ui.loading") : tr("ui.rewind_confirm")
          }
          confirmDisabled={rewindBusy}
          danger
          onConfirm={() => void confirmRewind()}
          onClose={() => {
            if (!rewindBusy) setRewindPreview(null);
          }}
        >
          <p className="danger-note">{tr("ui.rewind_warning")}</p>
          <div className="rewind-files">
            {rewindPreview.filesChanged.slice(0, 20).map((file) => (
              <code key={file}>{file}</code>
            ))}
            {rewindPreview.filesChanged.length > 20 ? (
              <span>
                {tr("msg.more_files", {
                  count: rewindPreview.filesChanged.length - 20,
                })}
              </span>
            ) : null}
            <p>
              {tr("msg.rewind_stats", {
                count: rewindPreview.filesChanged.length,
                insertions: rewindPreview.insertions,
                deletions: rewindPreview.deletions,
              })}
            </p>
          </div>
        </Modal>
      ) : null}

      {batchDeleteOpen ? (
        <Modal
          title={tr("ui.batch_delete_title")}
          subtitle={tr("msg.selected_count", {
            count: batchDeleteIds.length,
          })}
          confirmLabel={
            batchDeleteBusy
              ? tr("ui.deleting")
              : tr("ui.delete_permanently")
          }
          danger
          confirmDisabled={batchDeleteBusy}
          onConfirm={() => void confirmBatchDelete()}
          onClose={() => {
            if (!batchDeleteBusy) setBatchDeleteOpen(false);
          }}
        >
          <div className="danger-note">
            {tr("ui.batch_delete_body", {
              count: batchDeleteIds.length,
            })}
            <div className="batch-delete-list">
              {batchDeleteIds.slice(0, 6).map((id) => (
                <code key={id}>
                  {allViews.find((session) => session.id === id)?.title ||
                    id}
                </code>
              ))}
              {batchDeleteIds.length > 6 ? (
                <span>
                  {tr("msg.more_sessions", {
                    count: batchDeleteIds.length - 6,
                  })}
                </span>
              ) : null}
            </div>
            {tr("ui.delete_also_subagents")}
          </div>
        </Modal>
      ) : null}

      {pendingDeleteSession ? (
        <Modal
          title={tr("ui.delete_session_permanently")}
          subtitle={tr("ui.delete_session_subtitle")}
          confirmLabel={
            deletingSession ? tr("ui.deleting") : tr("ui.delete_permanently")
          }
          danger
          confirmDisabled={deletingSession}
          onConfirm={deleteSessionPermanently}
          onClose={() => {
            if (!deletingSession) setPendingDeleteSession(null);
          }}
        >
          <div className="danger-note">
            {tr("ui.this_will_delete")}
            <br />
            <code>
              {allViews.find((session) => session.id === pendingDeleteSession)?.path ||
                pendingDeleteSession}
            </code>
            <br />
            {tr("ui.delete_also_subagents")}
          </div>
        </Modal>
      ) : null}

      {modeChoiceSessionId ? (() => {
        const choiceSession =
          allViews.find((session) => session.id === modeChoiceSessionId) ||
          null;
        return (
          <div
            className="overlay"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !modeChoiceBusy) {
                dismissModeChoice();
              }
            }}
          >
            <div
              className="modal mode-choice-modal"
              role="dialog"
              aria-modal="true"
              aria-label={tr("ui.mode_choose_title")}
            >
              <h3>{tr("ui.mode_choose_title")}</h3>
              <p className="m-sub">
                {tr("ui.mode_choose_subtitle", {
                  name: choiceSession?.title || modeChoiceSessionId,
                })}
              </p>
              <div className="mode-choice-grid">
                <button
                  type="button"
                  className={`mode-choice-card${
                    modeChoiceDraft === "structured" ? " selected" : ""
                  }`}
                  data-mode-choice="structured"
                  onClick={() => setModeChoiceDraft("structured")}
                >
                  <Icon name="panel" />
                  <b>{tr("ui.chat_mode")}</b>
                  <span>{tr("ui.mode_choose_structured_desc")}</span>
                </button>
                <button
                  type="button"
                  className={`mode-choice-card${
                    modeChoiceDraft === "native" ? " selected" : ""
                  }`}
                  data-mode-choice="native"
                  onClick={() => setModeChoiceDraft("native")}
                >
                  <Icon name="terminal" />
                  <b>{tr("ui.terminal_mode")}</b>
                  <span>{tr("ui.mode_choose_native_desc")}</span>
                </button>
              </div>
              <p className="mode-choice-lock">
                <Icon name="lock" />
                {tr("ui.mode_choose_lock_note")}
              </p>
              <button
                type="button"
                className="mode-compare-link"
                onClick={() => openHelp("modes")}
              >
                <Icon name="help" />
                {tr("onboarding.mode_compare")}
              </button>
              <div className="modal-actions">
                <button
                  className="btn ghost"
                  disabled={modeChoiceBusy}
                  onClick={dismissModeChoice}
                >
                  {tr("ui.cancel")}
                </button>
                <button
                  className="btn primary"
                  disabled={modeChoiceBusy}
                  onClick={() => void chooseSessionMode()}
                >
                  {modeChoiceBusy
                    ? tr("ui.saving")
                    : tr("ui.mode_choose_confirm")}
                </button>
              </div>
            </div>
          </div>
        );
      })() : null}

      {newSessionOpen ? (
        <Modal
          title={tr("ui.new_session")}
          subtitle={tr("ui.new_session_subtitle")}
          confirmLabel={
            newSessionBusy ? tr("ui.creating") : tr("ui.create_session")
          }
          confirmDisabled={newSessionBusy}
          onConfirm={startNewSession}
          onClose={() => {
            if (!newSessionBusy) setNewSessionOpen(false);
          }}
        >
          <div className="field">
            <label>{tr("ui.interaction_mode")}</label>
            <div className="new-session-modes">
              <button
                type="button"
                className={`new-session-mode${
                  newSessionMode === "structured" ? " active" : ""
                }`}
                data-new-session-mode="structured"
                onClick={() => setNewSessionMode("structured")}
              >
                <Icon name="panel" />
                <b>{tr("ui.chat_mode")}</b>
                <span>{tr("ui.new_session_structured_hint")}</span>
              </button>
              <button
                type="button"
                className={`new-session-mode${
                  newSessionMode === "native" ? " active" : ""
                }`}
                data-new-session-mode="native"
                onClick={() => setNewSessionMode("native")}
              >
                <Icon name="terminal" />
                <b>{tr("ui.terminal_mode")}</b>
                <span>{tr("ui.new_session_native_hint")}</span>
              </button>
            </div>
            <button
              type="button"
              className="mode-compare-link"
              onClick={() => openHelp("modes")}
            >
              <Icon name="help" />
              {tr("onboarding.new_session_mode_help")}
            </button>
          </div>
          <div className="field">
            <label>{tr("ui.working_directory")}</label>
            <div className="field-row">
              <input
                value={newSessionDir}
                placeholder="/Users/you/project"
                onChange={(event) => setNewSessionDir(event.target.value)}
              />
              <button className="btn small" onClick={pickDirectory}>
                {tr("ui.choose")}
              </button>
            </div>
            {recentDirs.length ? (
              <div className="recent-dirs">
                {recentDirs.slice(0, 6).map((cwd) => (
                  <button
                    className="chip"
                    key={cwd}
                    title={cwd}
                    onClick={() => setNewSessionDir(cwd)}
                  >
                    {cwd.split("/").filter(Boolean).pop() || cwd}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <div className="field">
            <label>{tr("ui.session_title_optional")}</label>
            <input
              value={newSessionTitle}
              maxLength={60}
              placeholder={tr("ui.leave_blank_and_claude_will_generate_one")}
              onChange={(event) => setNewSessionTitle(event.target.value)}
            />
          </div>
          <div className="field">
            <label>{tr("ui.model")}</label>
            <select
              value={newSessionModel}
              onChange={(event) => setNewSessionModel(event.target.value)}
            >
              <option value="">
                {tr("ui.default_model_inherit_from_claude_settings")}
              </option>
              {modelOptions.map((model) => (
                <option value={model} key={model}>
                  {model}
                </option>
              ))}
            </select>
          </div>
          <div className="session-size-note">
            {tr("ui.new_session_note")}
          </div>
        </Modal>
      ) : null}

      {modal ? (
        <Modal
          title={
            modal.type === "create"
              ? tr("ui.new_tag")
              : modal.type === "rename"
                ? tr("ui.rename_tag")
                : modal.type === "merge"
                  ? tr("ui.merge_tags")
                  : tr("ui.delete_tag")
          }
          subtitle={
            modal.type === "create"
              ? tr("ui.tags_local_only")
              : modal.type === "rename"
                ? tr("ui.rename_updates_all")
                : modal.type === "merge"
                  ? tr("ui.merge_moves_sessions")
                  : undefined
          }
          confirmLabel={
            modal.type === "delete"
              ? tr("ui.delete")
              : modal.type === "merge"
                ? tr("ui.merge")
                : tr("ui.save")
          }
          danger={modal.type === "delete"}
          onConfirm={confirmModal}
          onClose={() => setModal(null)}
        >
          {modalContent}
        </Modal>
      ) : null}

      {pendingNativeClose ? (() => {
        const nativeSession = allViews.find(
          (item) => item.id === pendingNativeClose,
        );
        return (
          <Modal
            title={tr("ui.close_native_title")}
            subtitle={nativeSession?.title}
            confirmLabel={tr("ui.close_native_confirm")}
            danger
            onConfirm={() => {
              closeNativeMode(pendingNativeClose);
              setPendingNativeClose(null);
            }}
            onClose={() => setPendingNativeClose(null)}
          >
            <p className="danger-note">{tr("ui.close_native_body")}</p>
          </Modal>
        );
      })() : null}

      {subagentView ? (
        <div className="overlay" onMouseDown={closeSubagentView}>
          <div
            className="modal subagent-modal"
            role="dialog"
            aria-modal="true"
            aria-label={tr("ui.subagent_transcript")}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="run-center-head">
              <div>
                {subagentHistory.length ? (
                  <button
                    className="subagent-back"
                    title={tr("ui.subagent_back")}
                    onClick={() =>
                      navigateSubagentHistory(subagentHistory.length - 1)
                    }
                  >
                    <Icon name="chevron" />
                  </button>
                ) : null}
                <h3>{subagentView.title}</h3>
                <p className="m-sub">
                  {subagentView.agentType
                    ? `${tr("ui.subagent")} · ${subagentView.agentType}`
                    : tr("ui.subagent_transcript")}
                </p>
                {subagentHistory.length ? (
                  <div className="subagent-crumbs">
                    {subagentHistory.map((entry, index) => (
                      <span key={`${entry.path}-${index}`}>
                        <button onClick={() => navigateSubagentHistory(index)}>
                          {entry.title}
                        </button>
                        <i>/</i>
                      </span>
                    ))}
                    <span className="current">{subagentView.title}</span>
                  </div>
                ) : null}
              </div>
              <button
                className="icon-btn"
                title={tr("ui.reload")}
                onClick={() => void refreshSubagentView(subagentView.path)}
              >
                <Icon name="restore" />
              </button>
              <button
                className="icon-btn"
                title={tr("ui.close")}
                onClick={closeSubagentView}
              >
                <Icon name="x" />
              </button>
            </div>
            <div className="subagent-scroll">
              <Suspense fallback={<div className="view-loading">{tr("ui.loading")}</div>}>
                <SubagentView
                  messages={subagentView.messages}
                  onOpenSubagent={(toolUseId, fallbackTitle) =>
                    void openNestedSubagent(toolUseId, fallbackTitle)
                  }
                />
              </Suspense>
            </div>
            <div className="modal-actions">
              <button className="btn primary" onClick={closeSubagentView}>
                {tr("ui.close")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {runCenterOpen ? (
        <div className="overlay" onMouseDown={() => setRunCenterOpen(false)}>
          <div
            className="modal run-center"
            role="dialog"
            aria-modal="true"
            aria-label={tr("ui.run_center")}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="run-center-head">
              <div>
                <h3>{tr("ui.run_center")}</h3>
                <p className="m-sub">{tr("ui.run_center_desc")}</p>
              </div>
              <button
                className="icon-btn"
                title={tr("ui.close")}
                onClick={() => setRunCenterOpen(false)}
              >
                <Icon name="x" />
              </button>
            </div>
            <div className="sdk-control">
              <div className="sdk-control-head">
                <div>
                  <b>{tr("ui.sdk_controls")}</b>
                  <span>
                    {selected?.title || tr("ui.sdk_controls_desc")}
                  </span>
                </div>
                <button
                  className="icon-btn"
                  title={tr("ui.reload")}
                  onClick={() => setSdkControlNonce((value) => value + 1)}
                >
                  <Icon name="restore" />
                </button>
              </div>
              {sdkUsage?.available && sdkUsage.usage ? (
                <div className="sdk-context">
                  <div className="sdk-context-line">
                    <span>{tr("ui.sdk_context")}</span>
                    <b>
                      {fmtNum(sdkUsage.usage.totalTokens || 0)} /{" "}
                      {fmtNum(sdkUsage.usage.maxTokens || 0)} ·{" "}
                      {Math.round(sdkUsage.usage.percentage || 0)}%
                    </b>
                  </div>
                  <div className="sdk-context-bar">
                    <i
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(0, sdkUsage.usage.percentage || 0),
                        )}%`,
                      }}
                    />
                  </div>
                  <span className="sdk-context-note">
                    {sdkUsage.usage.isAutoCompactEnabled
                      ? tr("ui.sdk_auto_compact", {
                          threshold: fmtNum(
                            sdkUsage.usage.autoCompactThreshold || 0,
                          ),
                        })
                      : tr("ui.sdk_auto_compact_off")}
                  </span>
                </div>
              ) : (
                <p className="sdk-context-note">
                  {tr("ui.sdk_context_unavailable")}
                </p>
              )}
              <div className="sdk-control-grid">
                <label className="sdk-field">
                  <span>{tr("ui.model")}</span>
                  <input
                    className="set-input"
                    list="sdk-model-options"
                    value={sdkModelDraft}
                    placeholder={tr("ui.sdk_custom_model")}
                    spellCheck={false}
                    onChange={(event) =>
                      setSdkModelDraft(event.target.value)
                    }
                  />
                  <datalist id="sdk-model-options">
                    {sdkModels.map((model) => (
                      <option key={model.value} value={model.value}>
                        {model.displayName}
                      </option>
                    ))}
                  </datalist>
                  <button
                    className="btn ghost small"
                    disabled={sdkControlBusy}
                    onClick={() => void applySdkModel()}
                  >
                    {tr("ui.apply")}
                  </button>
                </label>
                <label className="sdk-field">
                  <span>{tr("ui.sdk_effort")}</span>
                  <select
                    className="mini-select"
                    value={sdkEffort}
                    disabled={sdkControlBusy}
                    onChange={(event) =>
                      void applySdkEffort(event.target.value)
                    }
                  >
                    <option value="">{tr("ui.default")}</option>
                    {["low", "medium", "high", "xhigh", "max"].map(
                      (value) => (
                        <option value={value} key={value}>
                          {value}
                        </option>
                      ),
                    )}
                  </select>
                </label>
                <label className="sdk-field">
                  <span>{tr("ui.sdk_thinking_budget")}</span>
                  <select
                    className="mini-select"
                    value={sdkThinking}
                    disabled={sdkControlBusy}
                    onChange={(event) =>
                      void applySdkThinking(event.target.value)
                    }
                  >
                    <option value="">{tr("ui.default")}</option>
                    <option value="0">{tr("ui.off")}</option>
                    <option value="4096">4k</option>
                    <option value="8192">8k</option>
                    <option value="16384">16k</option>
                    <option value="32768">32k</option>
                  </select>
                </label>
              </div>
              {sdkStateStale ? (
                <p className="sdk-control-notice sdk-control-stale">
                  {sdkCachedAt
                    ? tr("ui.sdk_state_cached_at", {
                        time: relTimeMs(sdkCachedAt),
                      })
                    : tr("ui.sdk_state_cached")}
                </p>
              ) : null}
              {sdkControlNotice ? (
                <p className="sdk-control-notice">{sdkControlNotice}</p>
              ) : null}
              {selectedLiveRun?.tasks.length ? (
                <div className="sdk-task-list">
                  <span className="sdk-task-title">
                    {tr("ui.background_tasks")}
                  </span>
                  {selectedLiveRun.tasks.map((task) => (
                    <div className="sdk-task-row" key={task.id}>
                      <span className={`sdk-task-state ${task.status}`} />
                      <span className="sdk-task-desc">
                        {task.description || task.id}
                      </span>
                      <span className="sdk-task-status">
                        {tr(`ui.task_status.${task.status}`)}
                      </span>
                      {!task.isBackground && task.toolUseId ? (
                        <button
                          className="btn ghost small"
                          onClick={() =>
                            void backgroundSdkTask(task.toolUseId)
                          }
                        >
                          {tr("ui.background_task")}
                        </button>
                      ) : null}
                      {task.status === "running" ||
                      task.status === "pending" ? (
                        <button
                          className="btn ghost small danger"
                          onClick={() => void stopSdkTask(task.id)}
                        >
                          {tr("ui.stop")}
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="run-filter-row">
              {(
                [
                  ["all", tr("ui.filter_all")],
                  ["active", tr("ui.filter_running")],
                  ["error", tr("ui.filter_failed")],
                  ["interrupted", tr("ui.filter_interrupted")],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  className={runFilter === value ? "active" : ""}
                  onClick={() => setRunFilter(value)}
                >
                  {label}
                </button>
              ))}
              <span className="grow" />
              {Object.values(liveRuns).some(
                (run) =>
                  run.status === "running" || run.status === "stopping",
              ) ? (
                <button className="btn ghost small" onClick={stopAllRuns}>
                  {tr("ui.stop_all_runs")}
                </button>
              ) : null}
            </div>
            {visibleRunHistory.length ? (
              <div className="run-list">
                {visibleRunHistory.map((entry) => {
                  const session = allViews.find(
                    (item) => item.id === entry.sessionId,
                  );
                  const live = liveRuns[entry.runId];
                  const active = Boolean(
                    live &&
                      (live.status === "running" ||
                        live.status === "stopping"),
                  );
                  const status = active && live ? live.status : entry.status;
                  return (
                    <div className={`run-row ${status}`} key={entry.runId}>
                      <div className="run-row-main">
                        <div className="run-row-title">
                          <b>
                            {session?.title || entry.sessionId.slice(0, 8)}
                          </b>
                          <span className={`run-state ${status}`}>
                            {runStatusLabel(status)}
                          </span>
                          <span className="run-time">
                            {relTimeMs(entry.startedAt)}
                          </span>
                        </div>
                        <p className="run-prompt">
                          {entry.userText || tr("ui.no_prompt")}
                        </p>
                        {entry.attachments?.length ? (
                          <p className="run-attachments">
                            <Icon name="paperclip" />
                            {tr("msg.attachment_count", {
                              count: entry.attachments.length,
                            })}
                          </p>
                        ) : null}
                        {entry.ackAt || entry.firstTokenAt ? (
                          <p className="run-timing">
                            {tr("msg.run_timing", {
                              ack: entry.ackAt
                                ? `${entry.ackAt - entry.startedAt}ms`
                                : "—",
                              first: entry.firstTokenAt
                                ? `${entry.firstTokenAt - entry.startedAt}ms`
                                : "—",
                              total: (() => {
                                const end = entry.endedAt || (active ? runCenterNow : 0);
                                return end
                                  ? `${((end - entry.startedAt) / 1000).toFixed(1)}s`
                                  : "—";
                              })(),
                            })}
                          </p>
                        ) : null}
                        {queuedPrompts[entry.sessionId]?.length ? (
                          <p className="run-attachments">
                            <Icon name="send" />
                            {tr("msg.queued_count", {
                              count: queuedPrompts[entry.sessionId].length,
                            })}
                          </p>
                        ) : null}
                        {entry.error ? (
                          <p className="run-error">{entry.error}</p>
                        ) : null}
                      </div>
                      <div className="run-row-actions">
                        {active ? (
                          <button
                            className="btn ghost"
                            onClick={() => stopRunById(entry.runId)}
                          >
                            {tr("ui.stop")}
                          </button>
                        ) : null}
                        {!active && entry.status === "interrupted" ? (
                          <button
                            className="btn ghost"
                            onClick={() => continueInterruptedRun(entry)}
                          >
                            {tr("ui.continue_run")}
                          </button>
                        ) : null}
                        {!active && session ? (
                          <button
                            className="btn ghost"
                            onClick={() => openHistorySession(entry)}
                          >
                            {tr("ui.open_session")}
                          </button>
                        ) : null}
                        {!active &&
                        entry.status !== "running" &&
                        entry.status !== "stopping" &&
                        entry.userText.trim() ? (
                          <button
                            className="btn ghost"
                            onClick={() => retryRun(entry)}
                          >
                            {tr("ui.retry")}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="run-center-empty">
                {runHistory.length
                  ? tr("ui.no_matching_runs")
                  : tr("ui.no_runs_yet")}
              </p>
            )}
            <div className="modal-actions">
              {runHistory.length ? (
                <button
                  className="btn ghost"
                  onClick={() =>
                    setRunHistory((current) =>
                      current.filter(
                        (entry) =>
                          entry.status === "running" ||
                          entry.status === "stopping",
                      ),
                    )
                  }
                >
                  {tr("ui.clear_run_history")}
                </button>
              ) : null}
              <span className="grow" />
              <button
                className="btn primary"
                onClick={() => setRunCenterOpen(false)}
              >
                {tr("ui.close")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {permissionQueue.length ? (() => {
        const request = permissionQueue[0];
        let inputText = "";
        try {
          inputText = JSON.stringify(request.input ?? {}, null, 2);
        } catch {
          inputText = String(request.input ?? "");
        }
        const diffPreview = permissionDiffHunks(request);
        const diffHunks = diffPreview?.hunks ?? null;
        const selectedHunkIds =
          selectedPermissionHunks ??
          new Set(diffHunks?.map((hunk) => hunk.index) ?? []);
        const selectedHunkCount = diffHunks
          ? diffHunks.filter((hunk) => selectedHunkIds.has(hunk.index)).length
          : 0;
        const partialHunkSelection = Boolean(
          diffPreview?.selectable &&
            selectedPermissionHunks &&
            diffHunks &&
            selectedHunkCount < diffHunks.length,
        );
        const isPlanRequest = request.toolName === "ExitPlanMode";
        const planInput =
          request.input && typeof request.input === "object"
            ? (request.input as Record<string, unknown>).plan
            : null;
        const planText = isPlanRequest
          ? typeof planInput === "string" && planInput.trim()
            ? planInput
            : getLiveText(request.runId).text.trim() ||
              request.description ||
              request.title ||
              ""
          : "";
        const filePath = permissionFilePath(request.input);
        const isEditTool = [
          "Edit",
          "Write",
          "MultiEdit",
          "NotebookEdit",
        ].includes(request.toolName);
        return (
          <div className="overlay permission-overlay">
            <div
              className="permission-dialog"
              role="dialog"
              aria-modal="true"
              tabIndex={-1}
              ref={permissionDialogRef}
            >
              <div className="permission-head">
                <span className="permission-mark">
                  <Icon name="lock" />
                </span>
                <div>
                  <b>{tr("ui.permission_required")}</b>
                  <span>
                    {request.displayName || request.toolName}
                    {permissionQueue.length > 1
                      ? tr("msg.permission_queue", {
                          count: permissionQueue.length,
                        })
                      : ""}
                  </span>
                </div>
              </div>
              {permissionSecondsLeft > 0 ? (
                <p className="permission-timeout">
                  {tr("msg.permission_timeout", {
                    seconds: permissionSecondsLeft,
                  })}
                </p>
              ) : null}
              {isPlanRequest ? (
                <div className="plan-review">
                  <div className="plan-review-head">
                    <Icon name="file" />
                    <b>{tr("ui.plan_review")}</b>
                  </div>
                  <div className="plan-review-body">
                    <Markdown text={planText || tr("ui.plan_empty")} />
                  </div>
                  <textarea
                    className="set-input plan-feedback"
                    value={planFeedback}
                    placeholder={tr("ui.plan_feedback_placeholder")}
                    onChange={(event) => setPlanFeedback(event.target.value)}
                  />
                </div>
              ) : (
                <>
                  <p className="permission-title">
                    {request.title ||
                      request.description ||
                      tr("msg.permission_prompt", { tool: request.toolName })}
                  </p>
                  {request.decisionReason ? (
                    <p className="permission-reason">{request.decisionReason}</p>
                  ) : null}
                  {request.blockedPath ? (
                    <p className="permission-path">
                      <code>{request.blockedPath}</code>
                    </p>
                  ) : null}
                  {isEditTool && filePath ? (
                    <p className="permission-path">
                      <code>{filePath}</code>
                    </p>
                  ) : null}
                  {diffPreview && diffHunks ? (
                    <div className="permission-diff">
                      <div className="permission-diff-head">
                        <span>{tr("ui.diff_preview")}</span>
                        {diffPreview.selectable ? (
                          <button
                            className="permission-hunk-all"
                            onClick={() =>
                              setSelectedPermissionHunks(
                                selectedHunkCount === diffHunks.length
                                  ? new Set()
                                  : null,
                              )
                            }
                          >
                            {selectedHunkCount === diffHunks.length
                              ? tr("ui.clear_all")
                              : tr("ui.select_all")}
                          </button>
                        ) : null}
                      </div>
                      {diffHunks.map((hunk) => {
                        const checked = selectedHunkIds.has(hunk.index);
                        return (
                          <div
                            className={`permission-hunk${checked ? "" : " unselected"}`}
                            key={hunk.index}
                          >
                            {diffPreview.selectable ? (
                              <label className="permission-hunk-head">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  data-hunk-index={hunk.index}
                                  onChange={() => {
                                    setSelectedPermissionHunks((current) => {
                                      const all = new Set(
                                        diffHunks.map((item) => item.index),
                                      );
                                      const next = new Set(current ?? all);
                                      if (next.has(hunk.index)) {
                                        next.delete(hunk.index);
                                      } else {
                                        next.add(hunk.index);
                                      }
                                      return next;
                                    });
                                  }}
                                />
                                <span>
                                  {tr("ui.hunk_n", { index: hunk.index + 1 })}
                                </span>
                              </label>
                            ) : null}
                            <pre>
                              {hunk.lines.map((line, index) => (
                                <div
                                  className={`diff-line ${line.kind}`}
                                  key={index}
                                >
                                  <i>{line.kind === "add" ? "+" : "-"}</i>
                                  {line.text || " "}
                                </div>
                              ))}
                            </pre>
                          </div>
                        );
                      })}
                      {diffPreview.truncated ? (
                        <p className="permission-diff-note">
                          {tr("ui.diff_too_large")}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="permission-input">
                    <span>{tr("ui.tool_input")}</span>
                    <pre>{inputText.slice(0, 6000)}</pre>
                  </div>
                </>
              )}
              {!permissionTipSeen && !isPlanRequest ? (
                <div className="permission-first-tip">
                  <span className="permission-first-ico" aria-hidden="true">
                    <Icon name="help" />
                  </span>
                  <div>
                    <b>{tr("onboarding.permission_tip_title")}</b>
                    <span>{tr("onboarding.permission_tip_body")}</span>
                  </div>
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={dismissPermissionTip}
                  >
                    {tr("onboarding.permission_tip_dismiss")}
                  </button>
                </div>
              ) : null}
              <div className="permission-actions">
                <button
                  className="btn ghost danger permission-stop"
                  onClick={() => stopRunById(request.runId)}
                >
                  {tr("ui.stop_run")}
                </button>
                <span className="grow" />
                {isPlanRequest ? (
                  <>
                    <button
                      className="btn ghost"
                      data-perm-deny
                      disabled={permissionBusy}
                      onClick={() =>
                        void respondPermission(
                          "deny",
                          false,
                          planFeedback.trim() || tr("ui.plan_continue_default"),
                        )
                      }
                    >
                      {tr("ui.plan_continue")}
                    </button>
                    <button
                      className="btn primary"
                      data-perm-allow
                      disabled={permissionBusy}
                      onClick={() => {
                        setRunPermissionMode("auto");
                        void respondPermission("allow").then(() => {
                          void invoke("set_sdk_permission_mode", {
                            runId: request.runId,
                            mode: "auto",
                          }).catch(() => undefined);
                        });
                      }}
                    >
                      {tr("ui.plan_start")}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="btn ghost"
                      data-perm-deny
                      disabled={permissionBusy}
                      onClick={() => void respondPermission("deny")}
                    >
                      {tr("ui.deny")}
                    </button>
                    {isEditTool && filePath && !partialHunkSelection ? (
                      <button
                        className="btn"
                        data-perm-file
                        disabled={permissionBusy}
                        onClick={() =>
                          void respondPermission(
                            "allow",
                            true,
                            null,
                            filePath,
                          )
                        }
                      >
                        {tr("ui.allow_this_file")}
                      </button>
                    ) : null}
                    {request.canRemember && !partialHunkSelection ? (
                      <span className="permission-remember">
                        <select
                          className="mini-select"
                          value={permissionScope}
                          title={tr("ui.permission_rule_scope")}
                          onChange={(event) =>
                            setPermissionScope(
                              event.target.value === "global"
                                ? "global"
                                : "project",
                            )
                          }
                        >
                          <option value="project">
                            {tr("ui.permission_scope_project")}
                          </option>
                          <option value="global">
                            {tr("ui.permission_scope_global")}
                          </option>
                        </select>
                        <button
                          className="btn"
                          disabled={permissionBusy}
                          onClick={() => void respondPermission("allow", true)}
                        >
                          {tr("ui.always_allow")}
                        </button>
                      </span>
                    ) : null}
                    <button
                      className="btn primary"
                      data-perm-allow
                      disabled={
                        permissionBusy ||
                        Boolean(diffPreview?.selectable && selectedHunkCount === 0)
                      }
                      onClick={() => {
                        const updatedInput = partialHunkSelection
                          ? permissionUpdatedInput(
                              request,
                              diffHunks ?? [],
                              selectedPermissionHunks,
                            )
                          : undefined;
                        void respondPermission(
                          "allow",
                          false,
                          null,
                          undefined,
                          updatedInput,
                        );
                      }}
                    >
                      {diffPreview?.selectable
                        ? tr("ui.allow_selected_hunks", {
                            count: selectedHunkCount,
                            total: diffHunks?.length ?? 0,
                          })
                        : tr("ui.allow_once")}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })() : null}

      {onboardingOpen ? (
        <OnboardingWizard
          environment={onboardingEnvironment}
          onRefreshEnvironment={() => void refreshEnvironment()}
          onOpenHelp={(topic) => openHelp(topic)}
          onFinish={(action) => {
            markOnboardingComplete();
            if (action === "new-session") openNewSession();
            else if (action === "tour") startTour();
            else if (action === "help") openHelp("quickstart");
            else if (action === "diagnostics") {
              setView("settings");
              setSettingsSection("diagnostics");
            }
          }}
        />
      ) : null}

      {helpOpen ? (
        <HelpCenter
          key={helpTopic}
          initialTopic={helpTopic}
          environment={onboardingEnvironment}
          onClose={() => setHelpOpen(false)}
          onStartTour={startTour}
          onReplayOnboarding={replayOnboarding}
          onRefreshEnvironment={() => void refreshEnvironment()}
          onCopy={copyText}
          onNavigate={(target: HelpNavigateTarget) => {
            setHelpOpen(false);
            if (target === "new-session") {
              openNewSession();
              return;
            }
            if (target === "search") {
              focusSessionSearch();
              return;
            }
            setView("settings");
            if (target === "diagnostics") setSettingsSection("diagnostics");
            else if (target === "index" || target === "data")
              setSettingsSection("index");
            else if (target === "permissions")
              setSettingsSection("permissions");
            else setSettingsSection("general");
          }}
        />
      ) : null}

      {whatsNewOpen ? (
        <WhatsNewDialog version={appVersion} onClose={closeWhatsNew} />
      ) : null}

      {tourOpen ? <TourOverlay onClose={() => setTourOpen(false)} /> : null}

      <div className="toasts">
        {toasts.map((toast) => (
          <div className={`toast${toast.type === "warn" ? " warn" : ""}`} key={toast.id}>
            <Icon name={toast.type === "warn" ? "alert" : "check"} />
            <span>{toast.message}</span>
          </div>
        ))}
      </div>
    </>
  );
}
