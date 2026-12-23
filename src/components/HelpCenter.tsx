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
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "./Icon";
import { tr } from "../i18n";
import {
  EnvironmentCheckList,
  type OnboardingEnvironment,
} from "./Onboarding";

export type HelpTopic =
  | "quickstart"
  | "modes"
  | "search"
  | "permissions"
  | "data"
  | "shortcuts"
  | "diagnostics"
  | "whatsnew";

export type HelpNavigateTarget =
  | "diagnostics"
  | "index"
  | "permissions"
  | "data"
  | "settings"
  | "new-session"
  | "search";

const TOPICS: Array<{ id: HelpTopic; labelKey: string; icon: string }> = [
  { id: "quickstart", labelKey: "help.topic.quickstart", icon: "play" },
  { id: "modes", labelKey: "help.topic.modes", icon: "panel" },
  { id: "search", labelKey: "help.topic.search", icon: "search" },
  { id: "permissions", labelKey: "help.topic.permissions", icon: "lock" },
  { id: "data", labelKey: "help.topic.data", icon: "folder" },
  { id: "shortcuts", labelKey: "help.topic.shortcuts", icon: "command" },
  { id: "diagnostics", labelKey: "help.topic.diagnostics", icon: "alert" },
  { id: "whatsnew", labelKey: "help.topic.whatsnew", icon: "star" },
];

const WHATS_NEW_FEATURES = [
  "whatsnew.feature_onboarding",
  "whatsnew.feature_modes",
  "whatsnew.feature_index",
  "whatsnew.feature_backup",
];

function KbdRow({
  title,
  description,
  keys,
}: {
  title: string;
  description: string;
  keys: string[];
}) {
  return (
    <div className="help-shortcut">
      <span className="keys">
        {keys.map((key) => (
          <kbd key={key}>{key}</kbd>
        ))}
      </span>
      <div>
        <b>{title}</b>
        <span>{description}</span>
      </div>
    </div>
  );
}

function HelpBlock({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="help-block">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export function HelpCenter({
  initialTopic = "quickstart",
  environment,
  onClose,
  onStartTour,
  onReplayOnboarding,
  onNavigate,
  onRefreshEnvironment,
  onCopy,
}: {
  initialTopic?: HelpTopic;
  environment: OnboardingEnvironment;
  onClose: () => void;
  onStartTour: () => void;
  onReplayOnboarding: () => void;
  onNavigate: (target: HelpNavigateTarget) => void;
  onRefreshEnvironment: () => void;
  onCopy: (value: string, message?: string) => void;
}) {
  const [topic, setTopic] = useState<HelpTopic>(initialTopic);
  const panelRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [topic]);

  const { env, diagnostics, status } = environment;
  const version = diagnostics?.appVersion || env?.claudeVersion || "0.1.0";

  const copyDiagnostics = () => {
    const line = (label: string, value: string) => `${label}: ${value || "—"}`;
    onCopy(
      [
        line("Folio", version),
        line(
          "Node.js",
          `${diagnostics?.nodeVersion || env?.node || "not found"} (${
            diagnostics?.nodePath || "auto"
          })`,
        ),
        line(
          "Claude Code",
          `${diagnostics?.claudeVersion || "not found"} (${
            diagnostics?.claudePath || "auto"
          })`,
        ),
        line(
          tr("onboarding.env_screen"),
          status?.screenFound === false ? "not found" : "/usr/bin/screen",
        ),
        line(
          tr("onboarding.env_projects"),
          `${env?.projectsDir || "~/.claude/projects"} (${
            environment.env?.projectsDirExists ? "found" : "not found"
          })`,
        ),
        line(
          tr("help.diag.sidecar"),
          diagnostics?.sidecarAlive
            ? tr("help.diag.sidecar_running")
            : tr("help.diag.sidecar_idle"),
        ),
        line(tr("help.diag.data_dir"), diagnostics?.dataDir || "—"),
        line(tr("help.diag.log_path"), diagnostics?.logPath || "—"),
      ].join("\n"),
      tr("help.diag.copied"),
    );
  };

  let body: ReactNode = null;

  if (topic === "quickstart") {
    body = (
      <>
        <div className="help-hero">
          <h2>{tr("help.quick.start_title")}</h2>
          <p>{tr("onboarding.welcome_body")}</p>
        </div>
        <ol className="help-steps">
          {[1, 2, 3, 4].map((step) => (
            <li key={step}>
              <span className="help-step-num">{String(step).padStart(2, "0")}</span>
              <div>
                <b>{tr(`help.quick.step${step}_title`)}</b>
                <p>{tr(`help.quick.step${step}_body`)}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="help-actions">
          <button
            className="btn primary small"
            onClick={() => onNavigate("new-session")}
          >
            <Icon name="plus" />
            {tr("help.quick.new_session")}
          </button>
          <button
            className="btn small"
            onClick={() => onNavigate("search")}
          >
            <Icon name="search" />
            {tr("help.quick.search")}
          </button>
          <button
            className="btn small ghost"
            onClick={() => onNavigate("settings")}
          >
            {tr("help.quick.settings")}
          </button>
        </div>
      </>
    );
  }

  if (topic === "modes") {
    body = (
      <>
        <div className="help-hero">
          <h2>{tr("onboarding.modes_title")}</h2>
          <p>{tr("onboarding.modes_body")}</p>
        </div>
        <div className="onb-mode-grid">
          <div className="onb-mode-card chat">
            <span className="onb-mode-ico" aria-hidden="true">
              <Icon name="panel" />
            </span>
            <b>{tr("help.modes.chat_title")}</b>
            <p>{tr("help.modes.chat_body")}</p>
          </div>
          <div className="onb-mode-card native">
            <span className="onb-mode-ico" aria-hidden="true">
              <Icon name="terminal" />
            </span>
            <b>{tr("help.modes.native_title")}</b>
            <p>{tr("help.modes.native_body")}</p>
          </div>
        </div>
        <div className="help-note">
          <Icon name="lock" />
          <div>
            <b>{tr("help.modes.lock_title")}</b>
            <p>{tr("help.modes.lock_body")}</p>
          </div>
        </div>
        <div className="help-actions">
          <button
            className="btn primary small"
            onClick={() => onNavigate("new-session")}
          >
            <Icon name="plus" />
            {tr("onboarding.start_new")}
          </button>
        </div>
      </>
    );
  }

  if (topic === "search") {
    body = (
      <>
        <div className="help-hero">
          <h2>{tr("help.search.title")}</h2>
          <p>{tr("help.search.body")}</p>
        </div>
        <HelpBlock title={tr("help.search.tips_title")}>
          <ul className="help-bullets">
            <li>{tr("help.search.tip1")}</li>
            <li>{tr("help.search.tip2")}</li>
            <li>{tr("help.search.tip3")}</li>
          </ul>
        </HelpBlock>
        <div className="help-actions">
          <button
            className="btn small"
            onClick={() => onNavigate("index")}
          >
            <Icon name="folder" />
            {tr("help.search.open_index")}
          </button>
        </div>
      </>
    );
  }

  if (topic === "permissions") {
    body = (
      <>
        <div className="help-hero">
          <h2>{tr("help.permissions.title")}</h2>
          <p>{tr("help.permissions.body")}</p>
        </div>
        <HelpBlock title={tr("help.permissions.rules_title")}>
          <p>{tr("help.permissions.rules_body")}</p>
        </HelpBlock>
        <HelpBlock title={tr("help.permissions.modes_title")}>
          <p>{tr("help.permissions.modes_body")}</p>
        </HelpBlock>
        <div className="help-actions">
          <button
            className="btn small"
            onClick={() => onNavigate("permissions")}
          >
            <Icon name="lock" />
            {tr("help.permissions.open")}
          </button>
        </div>
      </>
    );
  }

  if (topic === "data") {
    body = (
      <>
        <div className="help-hero">
          <h2>{tr("help.data.title")}</h2>
          <p>{tr("help.data.body")}</p>
        </div>
        <HelpBlock title={tr("help.data.index_title")}>
          <p>{tr("help.data.index_body")}</p>
        </HelpBlock>
        <div className="help-actions">
          <button
            className="btn small"
            onClick={() => onNavigate("data")}
          >
            <Icon name="folder" />
            {tr("help.data.open_settings")}
          </button>
        </div>
      </>
    );
  }

  if (topic === "shortcuts") {
    body = (
      <>
        <div className="help-hero">
          <h2>{tr("help.shortcuts.title")}</h2>
          <p>{tr("onboarding.welcome_point_control")}</p>
        </div>
        <div className="help-shortcuts">
          <KbdRow
            title={tr("ui.command_palette")}
            description={tr("ui.search_sessions_and_actions")}
            keys={["⌘", "K"]}
          />
          <KbdRow
            title={tr("ui.search_sessions")}
            description={tr("ui.focus_the_sidebar_search_field")}
            keys={["/"]}
          />
          <KbdRow
            title={tr("ui.search_in_session")}
            description={tr("help.shortcuts.search_transcript_desc")}
            keys={["⌘", "F"]}
          />
          <KbdRow
            title={tr("ui.zen_mode")}
            description={tr("ui.hide_all_panels_and_keep_only_the_current_session")}
            keys={["Z"]}
          />
          <KbdRow
            title={tr("ui.open_settings")}
            description={tr("ui.open_this_page")}
            keys={["⌘", ","]}
          />
          <KbdRow
            title={tr("ui.previous_next_session")}
            description={tr("ui.switch_between_sessions")}
            keys={["⌘", "⌥", "↑/↓"]}
          />
          <KbdRow
            title={tr("ui.toggle_theme")}
            description={tr("ui.switch_between_light_and_dark")}
            keys={["⌘", "⇧", "L"]}
          />
          <KbdRow
            title={tr("ui.close_panel")}
            description={tr("ui.close_a_panel_dialog_or_zen_mode")}
            keys={["Esc"]}
          />
        </div>
      </>
    );
  }

  if (topic === "diagnostics") {
    body = (
      <>
        <div className="help-hero">
          <h2>{tr("help.diag.title")}</h2>
          <p>{tr("help.diag.body")}</p>
        </div>
        <EnvironmentCheckList environment={environment} />
        <div className="help-kv">
          <div>
            <span>{tr("help.diag.version")}</span>
            <code>{version}</code>
          </div>
          <div>
            <span>{tr("help.diag.sidecar")}</span>
            <code>
              {diagnostics?.sidecarAlive
                ? tr("help.diag.sidecar_running")
                : tr("help.diag.sidecar_idle")}
            </code>
          </div>
          <div>
            <span>{tr("help.diag.data_dir")}</span>
            <code>{diagnostics?.dataDir || "—"}</code>
          </div>
          <div>
            <span>{tr("help.diag.log_path")}</span>
            <code>{diagnostics?.logPath || "—"}</code>
          </div>
        </div>
        <div className="help-actions">
          <button
            className="btn small"
            onClick={onRefreshEnvironment}
          >
            <Icon name="restore" />
            {tr("help.diag.refresh")}
          </button>
          <button
            className="btn small"
            onClick={() => onNavigate("diagnostics")}
          >
            {tr("help.diag.open")}
          </button>
          <button
            className="btn small ghost"
            onClick={copyDiagnostics}
          >
            <Icon name="copy" />
            {tr("help.diag.copy")}
          </button>
        </div>
      </>
    );
  }

  if (topic === "whatsnew") {
    body = (
      <>
        <div className="help-hero">
          <h2>{tr("whatsnew.title")}</h2>
          <p>{tr("whatsnew.version", { version })}</p>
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
        <p className="help-muted">{tr("whatsnew.footer")}</p>
      </>
    );
  }

  return (
    <div
      className="overlay help-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="help-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-title"
        tabIndex={-1}
        ref={panelRef}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="help-head">
          <span className="help-mark" aria-hidden="true">
            <Icon name="help" />
          </span>
          <div className="help-head-copy">
            <h2 id="help-title">{tr("help.title")}</h2>
            <p>{tr("help.subtitle")}</p>
          </div>
          <div className="help-head-actions">
            <button className="btn small" onClick={onStartTour}>
              <Icon name="play" />
              {tr("help.tour")}
            </button>
            <button className="btn small ghost" onClick={onReplayOnboarding}>
              {tr("help.replay")}
            </button>
            <button
              className="icon-btn"
              title={tr("help.close")}
              aria-label={tr("help.close")}
              onClick={onClose}
            >
              <Icon name="x" />
            </button>
          </div>
        </div>
        <div className="help-body">
          <nav className="help-nav" aria-label={tr("help.title")}>
            {TOPICS.map((item) => (
              <button
                key={item.id}
                className={item.id === topic ? "active" : ""}
                data-help-topic={item.id}
                onClick={() => setTopic(item.id)}
              >
                <Icon name={item.icon} />
                <span>{tr(item.labelKey)}</span>
              </button>
            ))}
          </nav>
          <div className="help-content" ref={contentRef}>
            {body}
          </div>
        </div>
      </div>
    </div>
  );
}
