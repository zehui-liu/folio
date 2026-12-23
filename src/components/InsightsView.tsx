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

import { useMemo, useState } from "react";
import type { SessionView } from "../types";
import { fmtCost, fmtNum } from "../lib";
import { Icon } from "./Icon";
import { tr } from "../i18n";

type Range = "7d" | "30d" | "all" | "custom";

function dayKey(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function startOfMonday(date: Date) {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  const day = value.getDay();
  value.setDate(value.getDate() - ((day + 6) % 7));
  return value;
}

export function InsightsView({
  sessions,
  onOpenSession,
}: {
  sessions: SessionView[];
  onOpenSession: (id: string) => void;
}) {
  const [range, setRange] = useState<Range>("all");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");

  const filtered = useMemo(() => {
    if (range === "all") return sessions;
    if (range === "custom") {
      const start = customStart
        ? new Date(`${customStart}T00:00:00`).getTime()
        : 0;
      const end = customEnd
        ? new Date(`${customEnd}T23:59:59`).getTime()
        : Number.MAX_SAFE_INTEGER;
      return sessions.filter((session) => {
        const time = session.modifiedAtMs || 0;
        return time >= start && time <= end;
      });
    }
    const days = range === "7d" ? 7 : 30;
    const cutoff = Date.now() - days * 86400000;
    return sessions.filter((session) => (session.modifiedAtMs || 0) >= cutoff);
  }, [customEnd, customStart, sessions, range]);

  const totals = useMemo(() => {
    const cost = filtered.reduce((total, session) => total + (session.cost || 0), 0);
    const messages = filtered.reduce((total, session) => total + session.messageCount, 0);
    const tokens = filtered.reduce(
      (total, session) =>
        total +
        session.inputTokens +
        session.outputTokens +
        session.cacheReadTokens +
        session.cacheCreationTokens,
      0,
    );
    const tools = filtered.reduce((total, session) => total + session.toolCalls, 0);
    const projects = new Set(filtered.map((session) => session.project)).size;
    const knownCostCount = filtered.filter((session) => session.hasCost).length;
    return {
      cost,
      messages,
      tokens,
      tools,
      projects,
      knownCostCount,
      unknownCostCount: filtered.length - knownCostCount,
    };
  }, [filtered]);

  const projectCosts = useMemo(() => {
    const map = new Map<string, { name: string; cost: number; sessions: number }>();
    for (const session of filtered) {
      const entry = map.get(session.project) || {
        name: session.project,
        cost: 0,
        sessions: 0,
      };
      entry.cost += session.cost || 0;
      entry.sessions += 1;
      map.set(session.project, entry);
    }
    return [...map.values()].sort((left, right) => right.cost - left.cost);
  }, [filtered]);
  const maxCost = Math.max(1, ...projectCosts.map((project) => project.cost));

  const { tools, toolTotal } = useMemo(() => {
    const map = new Map<string, number>();
    for (const session of filtered) {
      for (const tool of session.tools) {
        map.set(tool.name, (map.get(tool.name) || 0) + tool.count);
      }
    }
    const entries = [...map.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((left, right) => right.count - left.count);
    return {
      tools: entries.slice(0, 9),
      toolTotal: entries.reduce((total, tool) => total + tool.count, 0),
    };
  }, [filtered]);
  const maxTool = Math.max(1, ...tools.map((tool) => tool.count));

  const activity = useMemo(() => {
    const today = startOfMonday(new Date());
    const start = new Date(today);
    start.setDate(start.getDate() - 11 * 7);
    const counts = new Map<string, number>();
    for (const session of filtered) {
      if (!session.modifiedAtMs) continue;
      const key = dayKey(new Date(session.modifiedAtMs));
      counts.set(key, (counts.get(key) || 0) + 1);
    }

    const days = Array.from({ length: 84 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return { date, value: counts.get(dayKey(date)) || 0 };
    });
    const total = days.reduce((sum, day) => sum + day.value, 0);
    const activeDays = days.filter((day) => day.value > 0).length;
    const peak = Math.max(0, ...days.map((day) => day.value));
    const weekdays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
    const byWeekday = weekdays.map(() => 0);
    days.forEach((day, index) => {
      byWeekday[index % 7] += day.value;
    });
    const peakWeekdayIndex = byWeekday.indexOf(Math.max(...byWeekday));
    const last7 = days.slice(-7).reduce((sum, day) => sum + day.value, 0);
    const prev7 = days.slice(-14, -7).reduce((sum, day) => sum + day.value, 0);
    let longest = 0;
    let run = 0;
    for (const day of days) {
      run = day.value > 0 ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    return {
      days,
      total,
      activeDays,
      peak,
      weekdays,
      byWeekday,
      peakWeekday: weekdays[peakWeekdayIndex],
      peakWeekdayCount: byWeekday[peakWeekdayIndex],
      last7,
      prev7,
      longest,
    };
  }, [filtered]);

  const topSessions = useMemo(
    () => [...filtered].sort((left, right) => (right.cost || 0) - (left.cost || 0)).slice(0, 5),
    [filtered],
  );
  const maxSessionCost = Math.max(1, ...topSessions.map((session) => session.cost || 0));

  const modelCosts = useMemo(() => {
    const map = new Map<
      string,
      { model: string; cost: number; tokens: number; sessions: number }
    >();
    for (const session of filtered) {
      const model = session.model || "unknown";
      const entry = map.get(model) || {
        model,
        cost: 0,
        tokens: 0,
        sessions: 0,
      };
      entry.cost += session.cost || 0;
      entry.tokens +=
        session.inputTokens +
        session.outputTokens +
        session.cacheReadTokens +
        session.cacheCreationTokens;
      entry.sessions += 1;
      map.set(model, entry);
    }
    return [...map.values()].sort((left, right) => right.cost - left.cost);
  }, [filtered]);
  const maxModelCost = Math.max(1, ...modelCosts.map((model) => model.cost));

  const dailyCosts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const session of filtered) {
      if (!session.modifiedAtMs) continue;
      const key = dayKey(new Date(session.modifiedAtMs));
      counts.set(key, (counts.get(key) || 0) + (session.cost || 0));
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Array.from({ length: 14 }, (_, index) => {
      const date = new Date(today);
      date.setDate(today.getDate() - (13 - index));
      return {
        date,
        cost: counts.get(dayKey(date)) || 0,
      };
    });
  }, [filtered]);
  const maxDailyCost = Math.max(1, ...dailyCosts.map((day) => day.cost));
  const { cacheHit, last7Cost, prev7Cost } = useMemo(() => {
    const now = Date.now();
    const cacheHit = totals.tokens
      ? (filtered.reduce(
          (total, session) => total + session.cacheReadTokens,
          0,
        ) /
          totals.tokens) *
        100
      : 0;
    const last7Cost = filtered
      .filter((session) => (session.modifiedAtMs || 0) >= now - 7 * 86400000)
      .reduce((total, session) => total + (session.cost || 0), 0);
    const prev7Cost = filtered
      .filter((session) => {
        const time = session.modifiedAtMs || 0;
        return time >= now - 14 * 86400000 && time < now - 7 * 86400000;
      })
      .reduce((total, session) => total + (session.cost || 0), 0);
    return { cacheHit, last7Cost, prev7Cost };
  }, [filtered, totals.tokens]);
  const delta = prev7Cost > 0 ? Math.round(((last7Cost - prev7Cost) / prev7Cost) * 100) : null;

  return (
    <div className="insights">
      <div className="ins-head">
        <div>
          <h1>{tr("ui.insights")}</h1>
          <p className="ins-sub">{tr("ui.from_the_local_sqlite_fts5_index_of_claude")}</p>
        </div>
        <div className="range-tabs">
          {(
            [
              ["7d", tr("ui.7_days")],
              ["30d", tr("ui.30_days")],
              ["all", tr("ui.all")],
              ["custom", tr("ui.custom_range")],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              data-range={value}
              className={range === value ? "active" : ""}
              onClick={() => setRange(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {range === "custom" ? (
        <div className="custom-range">
          <label>
            <span>{tr("ui.start_date")}</span>
            <input
              type="date"
              value={customStart}
              onChange={(event) => setCustomStart(event.target.value)}
            />
          </label>
          <label>
            <span>{tr("ui.end_date")}</span>
            <input
              type="date"
              value={customEnd}
              onChange={(event) => setCustomEnd(event.target.value)}
            />
          </label>
        </div>
      ) : null}

      <div className="card insights-summary">
        <div className="hero">
          <div>
            <div className="hero-label">
              {totals.unknownCostCount ? tr("ui.known") : ""}
              {range === "all"
                ? tr("ui.total_cost")
                : range === "7d"
                  ? tr("ui.cost_over_7_days")
                  : tr("ui.cost_over_30_days")}
            </div>
            <div className="hero-value">{fmtCost(totals.cost)}</div>
          </div>
          <div className="hero-delta">
            {delta === null || Math.abs(delta) > 999 ? (
              <>
                {tr("msg.insights.last_7_days_cost", { cost: fmtCost(last7Cost) })}
                <span className="vs">
                  {tr("msg.insights.prior_7_days_cost", { cost: fmtCost(prev7Cost) })}
                </span>
              </>
            ) : (
              <>
                {delta >= 0 ? "↑" : "↓"} {Math.abs(delta)}%
                <span className="vs">{tr("ui.last_7_days_vs_prior_7_days")}</span>
              </>
            )}
          </div>
        </div>
        {totals.unknownCostCount ? (
          <div className="ins-sub" style={{ marginTop: -18, marginBottom: 20 }}>
            {tr("msg.insights.unknown_cost_note", { count: totals.unknownCostCount })}
          </div>
        ) : null}

        <div className="kpis">
          <div className="kpi">
            <div className="kpi-label">{tr("ui.sessions")}</div>
            <div className="kpi-value">{filtered.length}</div>
            <div className="kpi-sub">
              {tr("msg.projects_count", { count: totals.projects })}
              {totals.unknownCostCount
                ? tr("msg.insights.unknown_cost_suffix", { count: totals.unknownCostCount })
                : ""}
            </div>
          </div>
          <div className="kpi">
            <div className="kpi-label">{tr("ui.messages")}</div>
            <div className="kpi-value">{fmtNum(totals.messages)}</div>
            <div className="kpi-sub">
              {tr("msg.insights.average_messages", {
                average: filtered.length
                  ? Math.round(totals.messages / filtered.length)
                  : 0,
              })}
            </div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Token</div>
            <div className="kpi-value">{fmtNum(totals.tokens)}</div>
            <div className="kpi-sub">
              {tr("ui.includes_cache_reads_and_writes")} ·{" "}
              {tr("msg.cache_hit_rate", { percent: cacheHit.toFixed(1) })}
            </div>
          </div>
          <div className="kpi">
            <div className="kpi-label">{tr("ui.tool_calls")}</div>
            <div className="kpi-value">{fmtNum(totals.tools)}</div>
            <div className="kpi-sub">{tr("ui.from_the_jsonl_head")}</div>
          </div>
        </div>
      </div>

      <div className="card activity">
        <div className="activity-head">
          <div>
            <h3>{tr("ui.activity")}</h3>
            <div className="sub">{tr("ui.last_12_weeks_active_sessions_per_day")}</div>
          </div>
          <div className="activity-total">
            <b>{activity.total}</b>
            <span>{tr("ui.session_days")}</span>
          </div>
        </div>
        <div className="activity-body">
          <div className="hm-panel">
            <div className="hm-wrap">
              <div className="hm-days">
                {activity.weekdays.map((day) => (
                  <span key={day}>{tr(`weekday.narrow.${day}`)}</span>
                ))}
              </div>
              <div className="hm-grid" style={{ gridAutoFlow: "column" }}>
                {activity.days.map(({ date, value }) => (
                  <div
                    className="hm-cell"
                    data-v={Math.min(5, value)}
                    key={date.toISOString()}
                    title={tr("msg.insights.activity_day_title", {
                      date: `${date.getMonth() + 1}/${date.getDate()}`,
                      count: value,
                    })}
                    role="img"
                    aria-label={tr("msg.insights.activity_day_aria", {
                      date: `${date.getMonth() + 1}/${date.getDate()}`,
                      count: value,
                    })}
                  />
                ))}
              </div>
            </div>
            <div className="hm-foot">
              <span>{tr("ui.less")}</span>
              <span className="hm-scale">
                <i style={{ background: "var(--viz-empty)" }} />
                <i style={{ background: "var(--viz-1)" }} />
                <i style={{ background: "var(--viz-2)" }} />
                <i style={{ background: "var(--viz-3)" }} />
                <i style={{ background: "var(--viz-4)" }} />
              </span>
              <span>{tr("ui.more")}</span>
            </div>
          </div>
          <div className="activity-stats">
            <div className="stat">
              <span>{tr("ui.last_7_days_2")}</span>
              <b>{activity.last7}</b>
              <i>
                {activity.last7 > activity.prev7
                  ? tr("msg.insights.activity_delta_up", {
                      delta: activity.last7 - activity.prev7,
                    })
                  : activity.last7 < activity.prev7
                    ? tr("msg.insights.activity_delta_down", {
                        delta: activity.last7 - activity.prev7,
                      })
                    : tr("ui.same_as_prior_7_days")}
              </i>
            </div>
            <div className="stat">
              <span>{tr("ui.active_days")}</span>
              <b>{activity.activeDays}</b>
              <i>{tr("ui.of_84_days")}</i>
            </div>
            <div className="stat">
              <span>{tr("ui.most_active")}</span>
              <b>{tr(`weekday.short.${activity.peakWeekday}`)}</b>
              <i>{tr("msg.session_days_count", { count: activity.peakWeekdayCount })}</i>
            </div>
            <div className="stat">
              <span>{tr("ui.longest_streak")}</span>
              <b>{tr("msg.days_count", { count: activity.longest })}</b>
              <i>{tr("msg.insights.peak_sessions_per_day", { count: activity.peak })}</i>
            </div>
          </div>
        </div>
      </div>

      <div className="viz-grid">
        <div className="card">
          <h3>{tr("ui.cost_by_project")}</h3>
          <div className="sub">
            {tr("msg.insights.project_cost_summary", {
              count: projectCosts.length,
              cost: fmtCost(totals.cost),
            })}
          </div>
          {projectCosts.map((project, index) => (
            <div
              className={`bar-row${index === 0 ? " top" : ""}`}
              key={project.name}
              title={tr("msg.insights.project_cost_title", {
                project: project.name,
                count: project.sessions,
                cost: fmtCost(project.cost),
              })}
            >
              <div className="bar-label">{project.name}</div>
              <div className="bar-track">
                <div
                  className="bar-fill"
                  style={{ width: `${Math.max(1.5, (project.cost / maxCost) * 100)}%` }}
                />
              </div>
              <div className="bar-value">{fmtCost(project.cost)}</div>
            </div>
          ))}
          {!projectCosts.length ? <div className="sub">{tr("ui.no_sessions_in_this_range")}</div> : null}
        </div>
        <div className="card tool-bars">
          <h3>{tr("ui.tool_calls")}</h3>
          <div className="sub">
            {tr("msg.insights.tool_summary", {
              count: tools.length,
              calls: fmtNum(toolTotal),
            })}
          </div>
          {tools.map((tool, index) => (
            <div
              className={`bar-row${index === 0 ? " top" : ""}`}
              key={tool.name}
              title={tr("msg.insights.tool_call_title", {
                tool: tool.name,
                count: tool.count.toLocaleString(),
              })}
            >
              <div className="bar-label mono">{tool.name}</div>
              <div className="bar-track">
                <div
                  className="bar-fill"
                  style={{ width: `${Math.max(1.5, (tool.count / maxTool) * 100)}%` }}
                />
              </div>
              <div className="bar-value">{fmtNum(tool.count)}</div>
            </div>
          ))}
          {!tools.length ? <div className="sub">{tr("ui.no_tool_calls_in_this_range")}</div> : null}
        </div>
      </div>

      <div className="viz-grid">
        <div className="card">
          <h3>{tr("ui.cost_by_model")}</h3>
          <div className="sub">
            {tr("msg.model_summary", {
              count: modelCosts.length,
              cost: fmtCost(totals.cost),
            })}
          </div>
          {modelCosts.map((model) => (
            <div className="bar-row" key={model.model}>
              <div className="bar-label mono">{model.model}</div>
              <div className="bar-track">
                <div
                  className="bar-fill"
                  style={{
                    width: `${Math.max(1.5, (model.cost / maxModelCost) * 100)}%`,
                  }}
                />
              </div>
              <div className="bar-value">{fmtCost(model.cost)}</div>
            </div>
          ))}
          {!modelCosts.length ? (
            <div className="sub">{tr("ui.no_sessions_in_this_range")}</div>
          ) : null}
        </div>
        <div className="card">
          <h3>{tr("ui.daily_cost")}</h3>
          <div className="sub">{tr("ui.last_14_days")}</div>
          <div className="trend-bars">
            {dailyCosts.map((day) => (
              <div
                className="trend-bar"
                key={day.date.toISOString()}
                title={tr("msg.daily_cost_value", {
                  date: `${day.date.getMonth() + 1}/${day.date.getDate()}`,
                  cost: fmtCost(day.cost),
                })}
              >
                <i
                  style={{
                    height: `${Math.max(2, (day.cost / maxDailyCost) * 100)}%`,
                  }}
                />
              </div>
            ))}
          </div>
          <div className="trend-foot">
            {dailyCosts.map((day, index) =>
              index % 3 === 0 ? (
                <span key={day.date.toISOString()}>
                  {day.date.getMonth() + 1}/{day.date.getDate()}
                </span>
              ) : null,
            )}
          </div>
        </div>
      </div>

      <div className="card full">
        <h3>{tr("ui.most_expensive_sessions")}</h3>
        <div className="sub">{tr("ui.top_5_by_cost_click_to_open")}</div>
        <div className="exp-list">
          {topSessions.map((session, index) => (
            <div
              className="exp-row"
              key={session.id}
              data-insight-session={session.id}
              title={tr("ui.open_session")}
              onClick={() => onOpenSession(session.id)}
            >
              <span className="exp-rank">{String(index + 1).padStart(2, "0")}</span>
              <span className="exp-title">{session.title}</span>
              <span className="exp-proj">{session.project}</span>
              <span className="exp-bar">
                <i
                  style={{
                    width: `${Math.max(2, ((session.cost || 0) / maxSessionCost) * 100)}%`,
                  }}
                />
              </span>
              <span className="exp-cost">{fmtCost(session.cost)}</span>
            </div>
          ))}
          {!topSessions.length ? <div className="sub">{tr("ui.no_sessions_in_this_range")}</div> : null}
        </div>
      </div>
      <div className="sub" style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 6 }}>
        <Icon name="lock" className="ic tiny" />
        {tr("ui.insights_are_computed_locally_and_never_written_to_session_files")}
      </div>
    </div>
  );
}
