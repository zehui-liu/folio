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

import type { SessionView } from "./types";
import { tr } from "./i18n";

export const DEFAULT_THEME = "celadon";
export const DEFAULT_DARK_THEME = "graphite";

export const THEMES: Record<
  string,
  { kind: "dark" | "light"; sw: [string, string, string, string] }
> = {
  celadon: { kind: "light", sw: ["#fcfefd", "#eef5f1", "#e3ede7", "#397060"] },
  graphite: { kind: "dark", sw: ["#151513", "#1a1a17", "#201f1c", "#d97757"] },
  paper: { kind: "light", sw: ["#fefcf9", "#f7f3ed", "#f0ebe4", "#c2623f"] },
  slate: { kind: "dark", sw: ["#121820", "#161e27", "#1c2530", "#8fb0d4"] },
  mist: { kind: "light", sw: ["#fcfdfe", "#f0f4f8", "#e7edf2", "#3f6a96"] },
  moss: { kind: "dark", sw: ["#131813", "#181e18", "#1f261f", "#a3b08a"] },
  linen: { kind: "light", sw: ["#fdfcf7", "#f4f1e5", "#ebe7d8", "#5f7045"] },
  sakura: { kind: "light", sw: ["#fffbf9", "#f8edeb", "#f1dfdc", "#9e475b"] },
  midnight: { kind: "dark", sw: ["#101724", "#141c2b", "#1a2435", "#d6ab63"] },
  sand: { kind: "light", sw: ["#fefbf4", "#f6f0e2", "#ede4d2", "#85591a"] },
  plum: { kind: "dark", sw: ["#18111c", "#1e1623", "#271c2e", "#c98fa0"] },
  ember: { kind: "dark", sw: ["#17110c", "#1d1610", "#261d15", "#d98c4a"] },
};

export function normalizeTheme(mode: string): string {
  if (mode === "system") return "system";
  if (mode === "dark") return DEFAULT_DARK_THEME;
  if (mode === "light") return DEFAULT_THEME;
  return THEMES[mode] ? mode : DEFAULT_THEME;
}

export function resolvedTheme(mode: string): string {
  const id = normalizeTheme(mode);
  if (id !== "system") return id;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? DEFAULT_DARK_THEME
    : DEFAULT_THEME;
}

export function applyTheme(mode: string) {
  const id = resolvedTheme(mode);
  document.documentElement.dataset.theme = id;
  document.documentElement.dataset.kind = THEMES[id]?.kind ?? "light";
}

export function fmtCost(value?: number | null) {
  if (!value) return "$0";
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function fmtNum(value?: number | null) {
  const n = value || 0;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${(n / 1e3).toFixed(1)}K`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  return String(n);
}

export function fmtBytes(value?: number | null) {
  const n = value || 0;
  if (!n) return "0 B";
  const trim = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, "");
  if (n >= 1e9) return `${trim(n / 1e9)} GB`;
  if (n >= 1e6) return `${trim(n / 1e6)} MB`;
  return `${Math.round(n / 1e3)} KB`;
}

export function relTime(iso?: string | null) {
  if (!iso) return "—";
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return "—";
  const diff = (Date.now() - time) / 1000;
  if (diff < 90) return tr("ui.just_now");
  if (diff < 3600) {
    return tr("msg.time.minutes_ago", { count: Math.floor(diff / 60) });
  }
  if (diff < 86400) {
    return tr("msg.time.hours_ago", { count: Math.floor(diff / 3600) });
  }
  if (diff < 172800) return tr("ui.yesterday");
  if (diff < 86400 * 7) {
    return tr("msg.time.days_ago", { count: Math.floor(diff / 86400) });
  }
  if (diff < 86400 * 35) {
    return tr("msg.time.weeks_ago", { count: Math.floor(diff / 86400 / 7) });
  }
  return tr("msg.time.months_ago", { count: Math.floor(diff / 86400 / 30) });
}

export function relTimeMs(ms?: number | null) {
  if (!ms) return "—";
  return relTime(new Date(ms).toISOString());
}

export function absTime(iso?: string | null) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function minuteOf(iso?: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function shortId(id: string) {
  return id.slice(0, 8);
}

export function statusLabel(status: SessionView["status"]) {
  if (status === "busy") return tr("ui.running");
  if (status === "waiting") return tr("ui.waiting_for_permission");
  if (status === "idle") return tr("ui.idle_connected");
  return tr("ui.ended");
}

export function statusDot(status: SessionView["status"]) {
  if (status === "busy") return "busy";
  if (status === "waiting") return "waiting";
  if (status === "idle") return "idle";
  return "off";
}

export function projectTone(project: string) {
  let hash = 0;
  for (let index = 0; index < project.length; index += 1) {
    hash = (hash * 31 + project.charCodeAt(index)) >>> 0;
  }
  return hash % 10;
}

export function projectLetter(project: string) {
  return (project || "?").trim().slice(0, 1).toUpperCase() || "?";
}

export function tagTone(color?: string) {
  const match = /^t([0-5])$/.exec(color || "");
  return match ? Number(match[1]) : 0;
}

export function toolIcon(name: string) {
  return (
    {
      Bash: "terminal",
      Read: "file",
      Write: "edit",
      Edit: "edit",
      WebFetch: "globe",
      WebSearch: "globe",
      Agent: "fork",
      Task: "check",
      Grep: "search",
      Glob: "search",
      TodoWrite: "check",
    }[name] || "terminal"
  );
}
