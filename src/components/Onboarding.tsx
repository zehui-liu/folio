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
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type {
  DependencyStatus,
  DiagnosticsInfo,
  EnvironmentInfo,
} from "../types";
import { Icon } from "./Icon";
import { tr } from "../i18n";

export type OnboardingAction =
  | "new-session"
  | "help"
  | "tour"
  | "diagnostics";

export type ChecklistItemId =
  | "open-session"
  | "search"
  | "new-session"
  | "settings"
  | "permission";

export interface ChecklistState {
  done: Record<ChecklistItemId, boolean>;
  collapsed: boolean;
  dismissed: boolean;
}

export function createChecklistState(): ChecklistState {
  return {
    done: {
      "open-session": false,
      search: false,
      "new-session": false,
      settings: false,
      permission: false,
    },
    collapsed: false,
    dismissed: false,
  };
}

export interface OnboardingEnvironment {
  env: EnvironmentInfo | null;
  diagnostics: DiagnosticsInfo | null;
  status: DependencyStatus | null;
  sessionCount: number;
  loading?: boolean;
}

type CheckState = "ok" | "missing" | "checking";

function stateOf(
  value: boolean | null,
  checking: boolean,
): CheckState {
  if (checking || value === null) return "checking";
  return value ? "ok" : "missing";
}

function checkStateLabel(state: CheckState) {
  if (state === "checking") return tr("onboarding.env_checking");
  if (state === "ok") return tr("onboarding.env_ready");
  return tr("onboarding.env_missing");
}

function EnvRow({
  label,
  description,
  value,
  state,
  hint,
}: {
  label: string;
  description: string;
  value?: string;
  state: CheckState;
  hint?: string;
}) {
  return (
    <div className={`onb-env-row ${state}`} data-env-check={label}>
      <span className="onb-env-ico" aria-hidden="true">
        {state === "checking" ? (
          <span className="spinner onb-spinner" />
        ) : (
          <Icon name={state === "ok" ? "check" : "alert"} />
        )}
      </span>
      <div className="onb-env-copy">
        <div className="onb-env-line">
          <b>{label}</b>
          <span className="onb-env-value">{value || "—"}</span>
        </div>
        <span className="onb-env-desc">{description}</span>
        {state === "missing" && hint ? (
          <span className="onb-env-hint">{hint}</span>
        ) : null}
      </div>
      <span className={`onb-env-pill ${state}`}>{checkStateLabel(state)}</span>
    </div>
  );
}

export function EnvironmentCheckList({
  environment,
}: {
  environment: OnboardingEnvironment;
}) {
  const { env, diagnostics, status, sessionCount } = environment;
  const checking =
    Boolean(environment.loading) || (!env && !diagnostics && !status);
  const nodeVersion = diagnostics?.nodeVersion?.trim() || "";
  const claudeVersion = diagnostics?.claudeVersion?.trim() || "";
  const envNode = env?.node?.trim() || "";
  const nodeFound =
    status?.nodeFound ??
    (envNode ? !/not found/i.test(envNode) : null);
  const claudeFound = status ? status.claudeFound : null;
  const screenFound = status ? status.screenFound !== false : null;
  const projectsFound =
    status?.projectsDirExists ?? (env ? env.projectsDirExists : null);

  const nodeValue =
    nodeVersion && !/not found/i.test(nodeVersion)
      ? nodeVersion
      : envNode && !/not found/i.test(envNode)
        ? envNode
        : "";
  const claudeValue =
    claudeVersion && !/not found/i.test(claudeVersion) ? claudeVersion : "";

  return (
    <div className="onb-env-list">
      <EnvRow
        label={tr("onboarding.env_node")}
        description={tr("onboarding.env_node_desc")}
        value={nodeValue}
        state={stateOf(nodeFound, checking)}
        hint={tr("onboarding.env_node_missing_hint")}
      />
      <EnvRow
        label={tr("onboarding.env_claude")}
        description={tr("onboarding.env_claude_desc")}
        value={claudeValue}
        state={stateOf(claudeFound, checking)}
        hint={tr("onboarding.env_claude_missing_hint")}
      />
      <EnvRow
        label={tr("onboarding.env_screen")}
        description={tr("onboarding.env_screen_desc")}
        value={screenFound ? "/usr/bin/screen" : ""}
        state={stateOf(screenFound, checking)}
        hint={tr("onboarding.env_screen_missing_hint")}
      />
      <EnvRow
        label={tr("onboarding.env_projects")}
        description={tr("onboarding.env_projects_desc")}
        value={env?.projectsDir || "~/.claude/projects"}
        state={stateOf(projectsFound, checking)}
        hint={tr("onboarding.env_projects_missing_hint")}
      />
      <div className="onb-env-summary">
        <Icon name="sessions" />
        <span>
          {sessionCount > 0
            ? tr("onboarding.env_sessions", { count: sessionCount })
            : tr("onboarding.env_sessions_none")}
        </span>
      </div>
    </div>
  );
}

const WIZARD_STEPS = 4;

export function OnboardingWizard({
  environment,
  onRefreshEnvironment,
  onFinish,
  onOpenHelp,
}: {
  environment: OnboardingEnvironment;
  onRefreshEnvironment: () => void;
  onFinish: (action?: OnboardingAction) => void;
  onOpenHelp: (topic: "modes") => void;
}) {
  const [step, setStep] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const depsMissing = Boolean(
    environment.status &&
      (!environment.status.claudeFound || !environment.status.nodeFound),
  );

  return (
    <div
      className="overlay onb-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onFinish();
      }}
    >
      <div
        className="onb-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onb-title"
        tabIndex={-1}
        ref={dialogRef}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="onb-head">
          <span className="onb-mark" aria-hidden="true">
            <Icon name="terminal" />
          </span>
          <span className="onb-step-label">
            {tr("onboarding.step_of", {
              current: step + 1,
              total: WIZARD_STEPS,
            })}
          </span>
          <span className="grow" />
          <button
            className="icon-btn onb-close"
            title={tr("onboarding.close")}
            aria-label={tr("onboarding.close")}
            onClick={() => onFinish()}
          >
            <Icon name="x" />
          </button>
        </div>
        <div className="onb-progress" aria-hidden="true">
          <i
            className="onb-progress-fill"
            style={{ width: `${((step + 1) / WIZARD_STEPS) * 100}%` }}
          />
        </div>

        <div className="onb-body">
          {step === 0 ? (
            <div className="onb-step onb-welcome">
              <span className="onb-hero-mark" aria-hidden="true">
                <Icon name="terminal" />
              </span>
              <h2 id="onb-title">{tr("onboarding.welcome_title")}</h2>
              <p className="onb-lead">{tr("onboarding.welcome_body")}</p>
              <ul className="onb-points">
                <li>
                  <span className="onb-point-ico" aria-hidden="true">
                    <Icon name="lock" />
                  </span>
                  <span>{tr("onboarding.welcome_point_local")}</span>
                </li>
                <li>
                  <span className="onb-point-ico" aria-hidden="true">
                    <Icon name="panel" />
                  </span>
                  <span>{tr("onboarding.welcome_point_modes")}</span>
                </li>
                <li>
                  <span className="onb-point-ico" aria-hidden="true">
                    <Icon name="sliders" />
                  </span>
                  <span>{tr("onboarding.welcome_point_control")}</span>
                </li>
              </ul>
              <p className="onb-note">{tr("onboarding.welcome_note")}</p>
            </div>
          ) : null}

          {step === 1 ? (
            <div className="onb-step">
              <h2 id="onb-title">{tr("onboarding.env_title")}</h2>
              <p className="onb-lead">{tr("onboarding.env_body")}</p>
              <EnvironmentCheckList environment={environment} />
              <div className="onb-step-actions">
                <button
                  className="btn small ghost"
                  onClick={onRefreshEnvironment}
                >
                  <Icon name="restore" />
                  {tr("onboarding.env_refresh")}
                </button>
                <button
                  className="btn small ghost"
                  onClick={() => onFinish("diagnostics")}
                >
                  <Icon name="sliders" />
                  {tr("onboarding.env_open_diagnostics")}
                </button>
              </div>
            </div>
          ) : null}

          {step === 2 ? (
            <div className="onb-step">
              <h2 id="onb-title">{tr("onboarding.modes_title")}</h2>
              <p className="onb-lead">{tr("onboarding.modes_body")}</p>
              <div className="onb-mode-grid">
                <div className="onb-mode-card chat">
                  <span className="onb-mode-ico" aria-hidden="true">
                    <Icon name="panel" />
                  </span>
                  <b>{tr("onboarding.modes_chat_title")}</b>
                  <p>{tr("onboarding.modes_chat_desc")}</p>
                  <span className="onb-mode-best">
                    {tr("onboarding.modes_chat_best")}
                  </span>
                </div>
                <div className="onb-mode-card native">
                  <span className="onb-mode-ico" aria-hidden="true">
                    <Icon name="terminal" />
                  </span>
                  <b>{tr("onboarding.modes_native_title")}</b>
                  <p>{tr("onboarding.modes_native_desc")}</p>
                  <span className="onb-mode-best">
                    {tr("onboarding.modes_native_best")}
                  </span>
                </div>
              </div>
              <p className="onb-lock-note">
                <Icon name="lock" />
                <span>{tr("onboarding.modes_lock")}</span>
              </p>
              <div className="onb-step-actions">
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => onOpenHelp("modes")}
                >
                  {tr("onboarding.modes_learn_more")}
                </button>
              </div>
            </div>
          ) : null}

          {step === 3 ? (
            <div className="onb-step">
              <h2 id="onb-title">{tr("onboarding.start_title")}</h2>
              <p className="onb-lead">{tr("onboarding.start_body")}</p>
              {depsMissing ? (
                <p className="onb-warning">
                  <Icon name="alert" />
                  <span>{tr("onboarding.start_missing_warning")}</span>
                </p>
              ) : null}
              <div className="onb-start-grid">
                <button
                  type="button"
                  className="onb-start-card primary"
                  onClick={() => onFinish("new-session")}
                >
                  <span className="onb-start-ico" aria-hidden="true">
                    <Icon name="plus" />
                  </span>
                  <span className="onb-start-copy">
                    <b>{tr("onboarding.start_new")}</b>
                    <em>{tr("onboarding.start_new_hint")}</em>
                  </span>
                  <Icon name="chevron" className="ic onb-start-chev" />
                </button>
                <button
                  type="button"
                  className="onb-start-card"
                  onClick={() => onFinish("tour")}
                >
                  <span className="onb-start-ico" aria-hidden="true">
                    <Icon name="play" />
                  </span>
                  <span className="onb-start-copy">
                    <b>{tr("onboarding.start_tour")}</b>
                    <em>{tr("onboarding.start_tour_hint")}</em>
                  </span>
                  <Icon name="chevron" className="ic onb-start-chev" />
                </button>
                <button
                  type="button"
                  className="onb-start-card"
                  onClick={() => onFinish("help")}
                >
                  <span className="onb-start-ico" aria-hidden="true">
                    <Icon name="help" />
                  </span>
                  <span className="onb-start-copy">
                    <b>{tr("onboarding.start_help")}</b>
                    <em>{tr("onboarding.start_help_hint")}</em>
                  </span>
                  <Icon name="chevron" className="ic onb-start-chev" />
                </button>
              </div>
              <p className="onb-note">
                {tr("onboarding.start_checklist_note")}
              </p>
            </div>
          ) : null}
        </div>

        <div className="onb-foot">
          <button
            type="button"
            className="btn ghost"
            onClick={() => onFinish()}
          >
            {tr("onboarding.skip")}
          </button>
          <span className="grow" />
          {step > 0 ? (
            <button
              type="button"
              className="btn ghost"
              onClick={() => setStep((current) => Math.max(0, current - 1))}
            >
              {tr("onboarding.back")}
            </button>
          ) : null}
          {step < WIZARD_STEPS - 1 ? (
            <button
              type="button"
              className="btn primary"
              onClick={() =>
                setStep((current) => Math.min(WIZARD_STEPS - 1, current + 1))
              }
            >
              {tr("onboarding.next")}
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              onClick={() => onFinish()}
            >
              {tr("onboarding.finish")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function GettingStartedCard({
  state,
  onToggleCollapse,
  onDismiss,
  onOpenSession,
  onFocusSearch,
  onNewSession,
  onOpenSettings,
  onOpenPermissions,
}: {
  state: ChecklistState;
  onToggleCollapse: () => void;
  onDismiss: () => void;
  onOpenSession: () => void;
  onFocusSearch: () => void;
  onNewSession: () => void;
  onOpenSettings: () => void;
  onOpenPermissions: () => void;
}) {
  const items: Array<{
    id: ChecklistItemId;
    title: string;
    hint: string;
    icon: string;
    action: () => void;
  }> = [
    {
      id: "open-session",
      title: tr("onboarding.checklist_item_open"),
      hint: tr("onboarding.checklist_item_open_hint"),
      icon: "sessions",
      action: onOpenSession,
    },
    {
      id: "search",
      title: tr("onboarding.checklist_item_search"),
      hint: tr("onboarding.checklist_item_search_hint"),
      icon: "search",
      action: onFocusSearch,
    },
    {
      id: "new-session",
      title: tr("onboarding.checklist_item_new"),
      hint: tr("onboarding.checklist_item_new_hint"),
      icon: "plus",
      action: onNewSession,
    },
    {
      id: "settings",
      title: tr("onboarding.checklist_item_settings"),
      hint: tr("onboarding.checklist_item_settings_hint"),
      icon: "sliders",
      action: onOpenSettings,
    },
    {
      id: "permission",
      title: tr("onboarding.checklist_item_permission"),
      hint: tr("onboarding.checklist_item_permission_hint"),
      icon: "lock",
      action: onOpenPermissions,
    },
  ];
  const doneCount = items.filter((item) => state.done[item.id]).length;
  const total = items.length;
  const allDone = doneCount === total;

  return (
    <section
      className={`gs-card${state.collapsed ? " collapsed" : ""}${
        allDone ? " complete" : ""
      }`}
      aria-label={tr("onboarding.checklist_title")}
      data-guide-card
    >
      <div className="gs-head">
        <button
          type="button"
          className="gs-toggle"
          aria-expanded={!state.collapsed}
          title={
            state.collapsed
              ? tr("onboarding.checklist_expand")
              : tr("onboarding.checklist_collapse")
          }
          onClick={onToggleCollapse}
        >
          <span className="gs-title">{tr("onboarding.checklist_title")}</span>
          <span className="gs-count">
            {doneCount}/{total}
          </span>
          <Icon
            name="chevron"
            className={`ic gs-chev${state.collapsed ? "" : " open"}`}
          />
        </button>
        <button
          type="button"
          className="icon-btn gs-dismiss"
          title={tr("onboarding.checklist_dismiss")}
          aria-label={tr("onboarding.checklist_dismiss")}
          onClick={onDismiss}
        >
          <Icon name="x" />
        </button>
      </div>
      <div className="gs-progress" aria-hidden="true">
        <i style={{ width: `${(doneCount / total) * 100}%` }} />
      </div>
      {!state.collapsed ? (
        <div className="gs-items">
          {allDone ? (
            <p className="gs-all-done">
              <Icon name="check" />
              {tr("onboarding.checklist_all_done")}
            </p>
          ) : null}
          {items.map((item) => {
            const done = state.done[item.id];
            return (
              <button
                type="button"
                className={`gs-item${done ? " done" : ""}`}
                key={item.id}
                data-guide-item={item.id}
                onClick={item.action}
              >
                <span className="gs-check" aria-hidden="true">
                  {done ? <Icon name="check" /> : <Icon name={item.icon} />}
                </span>
                <span className="gs-item-copy">
                  <b>{item.title}</b>
                  <em>{item.hint}</em>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

export function EmptySessionsState({
  onNewSession,
  onOpenHelp,
  onOpenDiagnostics,
}: {
  onNewSession: () => void;
  onOpenHelp: () => void;
  onOpenDiagnostics: () => void;
}) {
  return (
    <div className="transcript onb-empty">
      <div className="onb-empty-card">
        <span className="onb-empty-ico" aria-hidden="true">
          <Icon name="sessions" />
        </span>
        <h2>{tr("onboarding.empty_title")}</h2>
        <p>{tr("onboarding.empty_body")}</p>
        <div className="onb-empty-actions">
          <button className="btn primary" onClick={onNewSession}>
            <Icon name="plus" />
            {tr("onboarding.empty_new")}
          </button>
          <button className="btn" onClick={onOpenHelp}>
            <Icon name="help" />
            {tr("onboarding.empty_help")}
          </button>
          <button className="btn ghost" onClick={onOpenDiagnostics}>
            {tr("onboarding.empty_diagnostics")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DependencyBanner({
  status,
  onDetails,
  onRecheck,
  onDismiss,
}: {
  status: DependencyStatus | null;
  onDetails: () => void;
  onRecheck: () => void;
  onDismiss: () => void;
}) {
  if (!status) return null;
  const missing = [
    !status.claudeFound ? "Claude Code" : "",
    !status.nodeFound ? "Node.js" : "",
    status.screenFound === false ? "screen" : "",
  ].filter(Boolean);
  if (!missing.length) return null;
  return (
    <div className="onb-dep-banner" role="status" data-onboarding-banner>
      <span className="onb-dep-ico" aria-hidden="true">
        <Icon name="alert" />
      </span>
      <div className="onb-dep-copy">
        <b>{tr("onboarding.dependency_banner_title")}</b>
        <span>
          {tr("onboarding.dependency_banner_body")}{" "}
          <code>{missing.join(" · ")}</code>
        </span>
      </div>
      <button className="btn small" onClick={onDetails}>
        {tr("onboarding.dependency_banner_details")}
      </button>
      <button className="btn small ghost" onClick={onRecheck}>
        {tr("onboarding.dependency_banner_recheck")}
      </button>
      <button
        className="icon-btn"
        title={tr("onboarding.dependency_banner_dismiss")}
        aria-label={tr("onboarding.dependency_banner_dismiss")}
        onClick={onDismiss}
      >
        <Icon name="x" />
      </button>
    </div>
  );
}

const TOUR_TARGETS = [
  '[data-tour="sidebar"]',
  '[data-tour="new-session"]',
  '[data-tour="search"]',
  '[data-tour="help"]',
];

export function TourOverlay({ onClose }: { onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);
  const selector = TOUR_TARGETS[index] || TOUR_TARGETS[0];
  const total = TOUR_TARGETS.length;
  const last = index >= total - 1;

  useLayoutEffect(() => {
    let frame = 0;
    const measure = () => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) {
        setRect(null);
        return;
      }
      const box = element.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) {
        setRect(null);
        return;
      }
      setRect({
        top: Math.max(4, box.top - 4),
        left: Math.max(4, box.left - 4),
        width: box.width + 8,
        height: box.height + 8,
      });
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [selector]);

  const width = 328;
  const left = rect
    ? Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))
    : Math.max(12, (window.innerWidth - width) / 2);
  const spaceBelow = rect
    ? window.innerHeight - (rect.top + rect.height)
    : window.innerHeight;
  const placeBelow = !rect || spaceBelow >= 180 || rect.top < 190;
  const tipStyle: CSSProperties = rect
    ? placeBelow
      ? {
          width,
          left,
          top: Math.min(
            window.innerHeight - 96,
            rect.top + rect.height + 14,
          ),
        }
      : {
          width,
          left,
          bottom: Math.max(12, window.innerHeight - rect.top + 14),
        }
    : {
        width,
        left,
        top: "50%",
        transform: "translateY(-50%)",
      };

  return (
    <div className="tour-layer" aria-live="polite">
      {rect ? (
        <div
          className="tour-spotlight"
          style={{
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
          }}
          aria-hidden="true"
        />
      ) : (
        <div className="tour-shade" aria-hidden="true" />
      )}
      <div
        className="tour-tip"
        role="dialog"
        aria-modal="false"
        aria-label={tr("tour.step_of", { current: index + 1, total })}
        style={tipStyle}
      >
        <div className="tour-tip-head">
          <span className="tour-step">
            {tr("tour.step_of", { current: index + 1, total })}
          </span>
          <button
            type="button"
            className="icon-btn"
            title={tr("tour.close")}
            aria-label={tr("tour.close")}
            onClick={onClose}
          >
            <Icon name="x" />
          </button>
        </div>
        <h3>{tr(`tour.step${index + 1}_title`)}</h3>
        <p>{tr(`tour.step${index + 1}_body`)}</p>
        <div className="tour-tip-foot">
          <button type="button" className="btn ghost small" onClick={onClose}>
            {tr("tour.skip")}
          </button>
          <span className="tour-dots" aria-hidden="true">
            {TOUR_TARGETS.map((_, dot) => (
              <i key={dot} className={dot === index ? "active" : ""} />
            ))}
          </span>
          <button
            type="button"
            className="btn primary small"
            onClick={() => {
              if (last) onClose();
              else setIndex((current) => current + 1);
            }}
          >
            {last ? tr("tour.done") : tr("tour.next")}
          </button>
        </div>
      </div>
    </div>
  );
}

const WHATS_NEW_FEATURES = [
  "whatsnew.feature_onboarding",
  "whatsnew.feature_modes",
  "whatsnew.feature_index",
  "whatsnew.feature_backup",
];

export function WhatsNewDialog({
  version,
  onClose,
}: {
  version: string;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);
  return (
    <div
      className="overlay whatsnew-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="whatsnew-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="whatsnew-title"
        tabIndex={-1}
        ref={dialogRef}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="whatsnew-head">
          <span className="onb-mark" aria-hidden="true">
            <Icon name="star" />
          </span>
          <div>
            <h2 id="whatsnew-title">{tr("whatsnew.title")}</h2>
            <p>{tr("whatsnew.version", { version })}</p>
          </div>
          <button
            className="icon-btn"
            title={tr("onboarding.close")}
            aria-label={tr("onboarding.close")}
            onClick={onClose}
          >
            <Icon name="x" />
          </button>
        </div>
        <ul className="whatsnew-list">
          {WHATS_NEW_FEATURES.map((key) => (
            <li key={key}>
              <span className="whatsnew-check" aria-hidden="true">
                <Icon name="check" />
              </span>
              <span>{tr(key)}</span>
            </li>
          ))}
        </ul>
        <p className="whatsnew-foot">{tr("whatsnew.footer")}</p>
        <div className="modal-actions">
          <button className="btn primary" onClick={onClose}>
            {tr("whatsnew.got_it")}
          </button>
        </div>
      </div>
    </div>
  );
}
