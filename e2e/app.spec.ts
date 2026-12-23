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
import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  // The product defaults to English; these specs are written against the
  // Chinese catalog, so pin the test locale before the app boots.
  await page.addInitScript(() => {
    try {
      if (new URLSearchParams(location.search).has("default-locale")) return;
      const stored = JSON.parse(
        localStorage.getItem("cs-desktop-prefs") || "{}",
      );
      localStorage.setItem(
        "cs-desktop-prefs",
        JSON.stringify({ ...stored, language: "zh" }),
      );
      if (!localStorage.getItem("cs-desktop-onboarding-v1")) {
        localStorage.setItem(
          "cs-desktop-onboarding-v1",
          JSON.stringify({ version: "0.1.0", completedAt: 1 }),
        );
      }
      if (!localStorage.getItem("cs-desktop-whats-new-seen")) {
        localStorage.setItem("cs-desktop-whats-new-seen", "0.1.0");
      }
      if (!localStorage.getItem("cs-desktop-getting-started-v1")) {
        localStorage.setItem(
          "cs-desktop-getting-started-v1",
          JSON.stringify({ dismissed: true, collapsed: false, done: {} }),
        );
      }
      if (!localStorage.getItem("cs-desktop-permission-tip-seen-v1")) {
        localStorage.setItem("cs-desktop-permission-tip-seen-v1", "1");
      }
    } catch {
      // Ignore unavailable storage during the init phase.
    }
  });
  await page.goto("/");
  await expect(page.getByText("Alpha planning").first()).toBeVisible();
});

async function enableNativeMode(page: import("@playwright/test").Page) {
  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("mock_set_session_mode", {
      sessionId: "s1",
      mode: "native",
    });
    await window.__TAURI_INTERNALS__.invoke("mock_emit_tray", {
      event: "session-modes://changed",
    });
  });
  await expect(page.locator(".session-item.active .s-mode-ico.native")).toBeVisible();
  await expect(page.locator(".native-host.active .pty-panel")).toBeVisible();
}

async function openActiveSessionMenu(page: import("@playwright/test").Page) {
  await page.locator(".session-item.active").first().click({ button: "right" });
  const menu = page.locator(".context-menu");
  await expect(menu).toBeVisible();
  return menu;
}

async function clickSessionAction(
  page: import("@playwright/test").Page,
  label: string,
) {
  const menu = await openActiveSessionMenu(page);
  await menu.getByText(label, { exact: true }).click();
}

test("traffic lights show close, minimize and maximize glyphs", async ({ page }) => {
  await expect(page.locator(".t-r .ic")).toBeVisible();
  await expect(page.locator(".t-y .t-minus")).toBeVisible();
  await expect(page.locator(".t-g .ic")).toBeVisible();
});

test("green traffic light requests native fullscreen", async ({ page }) => {
  await page.locator(".t-g").click();
  const count = await page.evaluate(async () =>
    (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__.invoke("mock_last_fullscreen_toggle"),
  );
  expect(count).toBe(1);
});

test("loads sessions and highlights search results", async ({ page }) => {
  await expect(page.getByText("I will inspect the workspace first.")).toBeVisible();

  const search = page.getByPlaceholder("搜索标题、项目、提问、标签");
  await search.fill("alpha");

  await expect(page.locator(".s-title mark").first()).toHaveText(/alpha/i);
  await expect(page.getByText("Beta review")).toHaveCount(0);
});

test("searches message content and jumps to the hit", async ({ page }) => {
  const search = page.getByPlaceholder("搜索标题、项目、提问、标签");
  await search.fill("inspect the workspace");

  const hit = page.locator(".message-hit").first();
  await expect(hit).toBeVisible();
  await expect(hit).toContainText("Alpha planning");
  await hit.click();

  await expect(page.locator(".tab.active .tab-title")).toContainText("Alpha planning");
  await expect(page.locator(".virtual-message.target")).toBeVisible();
});

test("right-click menu supports tags and archive", async ({ page }) => {
  const alpha = page.locator(".session-item").filter({ hasText: "Alpha planning" }).first();
  await alpha.click({ button: "right" });

  const menu = page.locator(".context-menu");
  await expect(menu).toBeVisible();
  await expect(menu.locator(".context-head")).toHaveCount(0);
  await expect(menu.getByText("复制会话 ID")).toBeVisible();
  await expect(menu.getByText("分叉", { exact: true })).toBeVisible();

  await menu.getByText("添加标签…").click();
  await expect(page.getByRole("dialog")).toContainText("添加标签");
  await page.locator(".tag-picker-item").filter({ hasText: "review" }).click();
  await expect(page.getByText("已添加标签「review」")).toBeVisible();
  await page.getByRole("button", { name: "完成" }).click();

  await alpha.click({ button: "right" });
  await page.locator(".context-menu").getByText("归档", { exact: true }).click();
  await expect(page.locator(".session-item").filter({ hasText: "Alpha planning" })).toHaveCount(0);

  await page.locator(".filter-row .chip").filter({ hasText: "归档" }).click();
  await expect(page.locator(".session-item").filter({ hasText: "Alpha planning" })).toBeVisible();
});

test("session context menu exports JSON, Markdown and HTML", async ({ page }) => {
  const menu = await openActiveSessionMenu(page);
  await expect(menu).toContainText("导出 JSON");
  await expect(menu).toContainText("导出 Markdown");
  await expect(menu).toContainText("导出 HTML");

  await menu.getByText("导出 Markdown…", { exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.getByText("已导出 export.json.md")).toBeVisible();
});

test("restores interrupted runs and resumes a persisted queue", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "cs-desktop-active-runs",
      JSON.stringify([
        {
          runId: "run-interrupted",
          sessionId: "s4",
          userText: "Unfinished question",
          text: "Partial answer",
          thinking: "",
          status: "running",
          sawStream: true,
          tools: [],
          tasks: [],
          startedAt: Date.now() - 60_000,
        },
      ]),
    );
    localStorage.setItem(
      "cs-desktop-queue",
      JSON.stringify({ s1: ["Recovered queued prompt"] }),
    );
    localStorage.setItem("cs-desktop-last-session", "s4");
  });
  await page.reload();

  await expect(page.locator(".tab.active .tab-title")).toContainText("Scroll memory");
  await expect(
    page.getByText("应用退出导致运行中断；可以重新编辑并重试").first(),
  ).toBeVisible();

  await page.locator(".session-item").filter({ hasText: "Alpha planning" }).click();
  const queueChip = page.locator(".queue-chip");
  await expect(queueChip).toContainText("队列 1");
  await queueChip.click();

  await expect(page.getByText("Recovered queued prompt")).toBeVisible();
  await page
    .locator(".queue-panel button")
    .filter({ hasText: "继续" })
    .click();
  await expect(page.getByText("Mock response")).toBeVisible();
  await expect(page.locator(".queue-chip")).toHaveCount(0);
});

test("run center restores interrupted history and retries it", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "cs-desktop-run-history",
      JSON.stringify([
        {
          runId: "run-history-1",
          sessionId: "s1",
          userText: "Earlier question",
          status: "running",
          startedAt: Date.now() - 120_000,
        },
      ]),
    );
  });
  await page.reload();
  await expect(page.getByText("Alpha planning").first()).toBeVisible();

  await page.locator(".status-live").click();
  const dialog = page.getByRole("dialog", { name: "运行中心" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Earlier question");
  await expect(dialog).toContainText("已中断");

  await dialog.getByRole("button", { name: "重试" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".tab.active .tab-title")).toContainText("Alpha planning");
  await expect(page.getByText("Mock response")).toBeVisible();

  await page.locator(".status-live").click();
  const reopened = page.getByRole("dialog", { name: "运行中心" });
  await expect(reopened.getByText("Earlier question")).toHaveCount(2);
  await expect(reopened).toContainText("确认");

  await reopened.getByRole("button", { name: "清空历史" }).click();
  await expect(reopened.getByText("Earlier question")).toHaveCount(1);
  await expect(reopened).toContainText("运行中");
  await expect(reopened.locator(".run-row .run-state.interrupted")).toHaveCount(0);
  await reopened.locator(".modal-actions .btn.primary").click();
});

test("auto-recovers interrupted history on a cold start", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "cs-desktop-prefs",
      JSON.stringify({ autoRecoverRuns: true, language: "zh" }),
    );
    localStorage.setItem(
      "cs-desktop-run-history",
      JSON.stringify([
        {
          runId: "run-auto-recover",
          sessionId: "s1",
          userText: "Earlier question",
          status: "interrupted",
          startedAt: Date.now() - 60_000,
        },
      ]),
    );
  });
  await page.goto("/");

  await expect(
    page.getByText("已自动恢复 1 个中断的运行"),
  ).toBeVisible();
  await expect(page.getByText("Mock response")).toBeVisible();
  await expect(page.locator(".tab.active .tab-title")).toContainText("Alpha planning");
});

test("warns about pending permissions lost on restart", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "cs-desktop-active-runs",
      JSON.stringify([
        {
          runId: "run-lost-permission",
          sessionId: "s1",
          userText: "Needs approval",
          text: "",
          thinking: "",
          status: "running",
          sawStream: false,
          tools: [],
          tasks: [],
          pendingPermissions: [
            {
              requestId: "perm-lost",
              toolName: "Bash",
              createdAt: Date.now() - 10_000,
            },
          ],
          startedAt: Date.now() - 60_000,
        },
      ]),
    );
  });
  await page.goto("/");

  await expect(
    page.getByText("应用重启后，上次未处理的权限请求已失效；请重新运行"),
  ).toBeVisible();
});

test("continues an interrupted run from the run center", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "cs-desktop-run-history",
      JSON.stringify([
        {
          runId: "run-continue",
          sessionId: "s1",
          userText: "Interrupted work",
          status: "interrupted",
          startedAt: Date.now() - 60_000,
        },
      ]),
    );
    localStorage.setItem("cs-desktop-last-session", "s1");
  });
  await page.reload();
  await expect(page.getByText("Alpha planning").first()).toBeVisible();
  await page.locator(".status-live").click();
  const dialog = page.getByRole("dialog", { name: "运行中心" });
  await dialog.getByRole("button", { name: "继续" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByText("请从上一轮中断的位置继续，不要重复已经完成的工作。").first(),
  ).toBeVisible();
  await expect(page.getByText("Mock response")).toBeVisible();
});

test("filters slash command suggestions and inserts one", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("/");
  const menu = page.getByRole("listbox", { name: "斜杠命令" });
  await expect(menu).toBeVisible();
  await expect(menu).toContainText("/clear");
  await expect(menu).toContainText("/review");

  await composer.fill("/rev");
  await expect(menu.getByRole("option")).toHaveCount(1);
  await composer.press("Enter");
  await expect(composer).toHaveValue("/review ");
  await expect(menu).toHaveCount(0);
});

test("autocompletes @file mentions", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("@");
  const menu = page.getByRole("listbox", { name: "文件建议" });
  await expect(menu).toBeVisible();
  await composer.fill("@App");
  await expect(menu.getByRole("option")).toHaveCount(1);
  await composer.press("Enter");
  await expect(composer).toHaveValue("@src/App.tsx ");
});

test("pastes images and drops PDF attachments", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([new Uint8Array([137, 80, 78, 71])], "clipboard.png", {
        type: "image/png",
      }),
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(page.locator(".composer-attachment")).toContainText(
    "pasted-image.png",
  );
  await expect(page.locator(".composer-attachment em").first()).toHaveText(
    "IMG",
  );

  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("mock_emit_tray", {
      event: "tauri://drag-drop",
      payload: { paths: ["/tmp/report.pdf"] },
    });
  });
  await expect(
    page.locator(".composer-attachment").filter({ hasText: "report.pdf" }),
  ).toContainText("report.pdf");
  await expect(
    page.locator(".composer-attachment").filter({ hasText: "report.pdf" }).locator("em"),
  ).toHaveText("PDF");
});

test("attaches an image and renders it in the transcript", async ({ page }) => {
  await page.evaluate(() =>
    localStorage.setItem("cs-desktop-mock-dialog", "/tmp/photo.png"),
  );
  await page.getByTitle("附加图片或插入文件引用").click();
  await expect(page.locator(".composer-attachment")).toContainText("photo.png");

  const composer = page.locator("#composerInput");
  await composer.fill("What is in this image?");
  await composer.press("Enter");
  await expect(page.locator(".msg-attachments").last()).toContainText(
    "photo.png",
  );
  await expect(page.getByText("Mock response")).toBeVisible();
});

test("opens a subagent transcript from a restored live task", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "cs-desktop-active-runs",
      JSON.stringify([
        {
          runId: "run-subagent",
          sessionId: "s1",
          userText: "Subagent task",
          text: "",
          thinking: "",
          status: "running",
          sawStream: true,
          tools: [],
          tasks: [
            {
              id: "task-1",
              description: "Inspect files",
              status: "completed",
              subagent: "Explore",
              toolUseId: "tool-live-1",
            },
          ],
          startedAt: Date.now() - 10_000,
        },
      ]),
    );
    localStorage.setItem("cs-desktop-last-session", "s1");
  });
  await page.reload();
  await expect(page.getByText("Alpha planning").first()).toBeVisible();

  await page.locator(".live-task").first().click();
  await page.getByRole("button", { name: "查看子代理记录" }).click();
  const dialog = page.getByRole("dialog", { name: "子代理记录" });
  await expect(dialog).toContainText("Inspect files");
  await expect(dialog).toContainText("The workspace contains two files.");
  await dialog.locator(".subagent-drill").first().click();
  await expect(dialog.locator(".subagent-crumbs")).toContainText("Inspect files");
  await expect(dialog.locator(".subagent-back")).toBeVisible();
  await dialog.locator(".subagent-back").click();
  await expect(dialog.locator(".subagent-crumbs")).toHaveCount(0);
  await dialog.locator(".modal-actions .btn.primary").click();
  await expect(dialog).toHaveCount(0);
});

test("sends a prompt through the SDK stream and stops it", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("Hello from the app");
  await composer.press("Enter");

  await expect(page.getByText("Hello from the app")).toBeVisible();
  await expect(page.getByText("Mock response")).toBeVisible();
  const stop = page.getByTitle("停止");
  await expect(stop).toBeVisible();
  await stop.click();
  await expect(page.getByTitle("停止")).toHaveCount(0, { timeout: 3_000 });
});

test("keeps the streaming transcript pinned without scroll jitter", async ({
  page,
}) => {
  const composer = page.locator("#composerInput");
  await composer.fill("long stream");
  await composer.press("Enter");

  // Register after the run started so our ResizeObserver is created after the
  // transcript's follow observer. Observer callbacks then read the state after
  // the follow pin, in the same layout/paint cycle.
  await page.waitForTimeout(120);
  await page.evaluate(() => {
    const scroller = document.querySelector("#viewScroll") as HTMLElement;
    const content = document.querySelector("#transcript") as HTMLElement;
    const samples: Array<{ top: number; max: number }> = [];
    (window as unknown as { __scrollSamples: typeof samples }).__scrollSamples =
      samples;
    const observer = new ResizeObserver(() => {
      samples.push({
        top: scroller.scrollTop,
        max: scroller.scrollHeight - scroller.clientHeight,
      });
    });
    observer.observe(content);
    (window as unknown as { __scrollObserver: ResizeObserver }).__scrollObserver =
      observer;
  });

  await expect(page.getByText("Streaming paragraph 40.")).toBeVisible({
    timeout: 6_000,
  });
  await page.waitForTimeout(300);

  const samples = await page.evaluate(() => {
    (
      window as unknown as { __scrollObserver: ResizeObserver }
    ).__scrollObserver.disconnect();
    return (
      window as unknown as {
        __scrollSamples: Array<{ top: number; max: number }>;
      }
    ).__scrollSamples;
  });
  expect(samples.length).toBeGreaterThan(10);
  const maxDistance = Math.max(
    ...samples.map((sample) => sample.max - sample.top),
  );
  expect(maxDistance).toBeLessThan(20);
  const final = samples[samples.length - 1];
  expect(final.max - final.top).toBeLessThan(8);
});

test("appends externally written messages without reloading the tail", async ({ page }) => {
  await page
    .locator(".session-item")
    .filter({ hasText: "Alpha planning" })
    .first()
    .click();
  await expect(page.getByText("I will inspect the workspace first.")).toBeVisible();

  await page.evaluate(async () => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (
            command: string,
            args?: Record<string, unknown>,
          ) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    await internals.invoke("mock_append_session_message", {
      sessionId: "s1",
      text: "External update",
    });
    await internals.invoke("mock_emit_index_changed", {
      paths: ["/tmp/.claude/projects/alpha/s1.jsonl"],
    });
  });

  await expect(page.getByText("External update")).toBeVisible({
    timeout: 5_000,
  });
});

test("auto-recovers an interrupted run after sidecar exit", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "cs-desktop-prefs",
      JSON.stringify({ autoRecoverRuns: true, language: "zh" }),
    );
    localStorage.setItem("cs-desktop-last-session", "s1");
  });
  await page.reload();
  await expect(page.getByText("Alpha planning").first()).toBeVisible();

  const composer = page.locator("#composerInput");
  await composer.fill("use tool");
  await composer.press("Enter");
  await expect(page.getByText("Let me check.")).toBeVisible();

  await page.evaluate(async () => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (
            command: string,
            args?: Record<string, unknown>,
          ) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    await internals.invoke("mock_emit_sidecar_exit");
  });

  await expect(page.getByText("SDK 进程已退出").first()).toBeVisible();
  await expect(
    page.getByText("请从上一轮中断的位置继续，不要重复已经完成的工作。").last(),
  ).toBeVisible({ timeout: 8_000 });
  await expect(page.getByText("Mock response")).toBeVisible({ timeout: 8_000 });
});

test("renders live tool calls and task progress", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("use tool");
  await composer.press("Enter");

  await expect(page.getByText("Let me check.")).toBeVisible();
  await expect(page.locator(".tool").filter({ hasText: "ls" }).last()).toBeVisible();
  await expect(page.getByText("file-a")).toBeVisible();
  await expect(page.locator(".live-tasks")).toContainText("Inspect files");
  await expect(page.locator(".live-tasks")).toContainText("Inspection complete");
});

test("runs sessions independently and queues follow-up prompts", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("Alpha live");
  await composer.press("Enter");
  await expect(page.getByText("Alpha live")).toBeVisible();

  await page.locator(".session-item").filter({ hasText: "Beta review" }).click();
  await composer.fill("Beta live");
  await composer.press("Enter");
  await expect(page.getByText("Beta live")).toBeVisible();
  await expect(page.getByText("Mock response")).toBeVisible();

  await page.locator(".session-item").filter({ hasText: "Alpha planning" }).click();
  await expect(page.getByText("Alpha live").first()).toBeVisible();

  await composer.fill("Queued follow-up");
  await composer.press("Enter");
  await expect(page.locator(".queue-chip")).toContainText("队列 1");
  const queueChipGroup = page.locator(".queue-chip-group");
  await expect(queueChipGroup).toHaveCSS("animation-name", "queueChipIn");
  await queueChipGroup.locator(".queue-chip").click();
  await expect(page.locator(".queue-panel")).toHaveCSS(
    "animation-name",
    "queuePanelIn",
  );
  await expect(page.locator(".queue-panel-item").first()).toHaveCSS(
    "animation-name",
    "queueItemIn",
  );
  await page.getByTitle("停止").click();
  await expect(page.locator(".queue-chip")).toHaveCount(0, { timeout: 3_000 });
  await expect(page.getByText("Queued follow-up").first()).toBeVisible();
});

test("reorders queued messages and steers the current run", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("Active run");
  await composer.press("Enter");
  await expect(page.getByTitle("停止")).toBeVisible();

  await composer.fill("First queued");
  await composer.press("Enter");
  await composer.fill("Second queued");
  await composer.press("Enter");
  const chip = page.locator(".queue-chip");
  await expect(chip).toContainText("队列 2");
  await chip.click();

  const items = page.locator(".queue-panel-item");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText("First queued");
  await items.nth(0).getByTitle("下移").click();
  await expect(items.nth(0)).toContainText("Second queued");
  await expect(items.nth(1)).toContainText("First queued");

  await items.nth(1).getByTitle("立即发送").click();
  await expect(page.getByText("First queued").first()).toBeVisible();
  await expect(page.getByTitle("停止")).toBeVisible();
  await expect(page.locator(".queue-chip")).toContainText("队列 1");

  await composer.fill("Steer direct");
  await page.getByTitle("打断当前回合并发送").click();
  await expect(page.getByText("Steer direct").first()).toBeVisible();
  await expect(page.getByTitle("停止")).toBeVisible();
});

test("queues and steers prompts with attachments", async ({ page }) => {
  await page.evaluate(() =>
    localStorage.setItem("cs-desktop-mock-dialog", "/tmp/queue.png"),
  );
  const composer = page.locator("#composerInput");
  await composer.fill("Active run with attachment");
  await composer.press("Enter");
  await expect(page.getByTitle("停止")).toBeVisible();

  await page.getByTitle("附加图片或插入文件引用").click();
  await composer.fill("Queued with image");
  await composer.press("Enter");
  await expect(page.locator(".queue-chip")).toContainText("队列 1");
  await page.locator(".queue-chip").click();
  await expect(page.locator(".queue-panel-item")).toContainText("Queued with image");
  await expect(page.locator(".queue-attachments")).toContainText("1");

  await page.getByTitle("附加图片或插入文件引用").click();
  await composer.fill("Steer with image");
  await page.getByTitle("打断当前回合并发送").click();
  await expect(page.getByText("Steer with image").first()).toBeVisible();
  await expect(
    page.locator(".msg.user .msg-attachments").last(),
  ).toContainText("queue.png");
});

test("shows SDK context usage and applies model and effort", async ({ page }) => {
  await page.locator(".status-live").click();
  const dialog = page.getByRole("dialog", { name: "运行中心" });
  await expect(dialog).toContainText("SDK 运行控制");
  await expect(dialog).toContainText("42%");

  const modelInput = dialog.locator(".sdk-field input.set-input").first();
  await modelInput.fill("custom-model");
  await dialog.getByRole("button", { name: "应用" }).click();
  await expect(dialog).toContainText("已应用到当前 SDK 会话");

  await dialog.locator(".sdk-field select").first().selectOption("high");
  await expect(dialog).toContainText("已应用到当前 SDK 会话");
});

test("shows cached SDK context after the host goes cold", async ({ page }) => {
  await page.locator(".status-live").click();
  const dialog = page.getByRole("dialog", { name: "运行中心" });
  await expect(dialog).toContainText("42%");

  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("mock_set_sdk_host_cold", {
      cold: true,
    });
  });
  await dialog.getByTitle("重新加载").click();
  await expect(dialog).toContainText("42%");
  await expect(dialog).toContainText("显示上次运行缓存的状态");
});

test("shows cached extension state after the host goes cold", async ({ page }) => {
  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "扩展" }).click();
  await expect(page.getByText("mock-mcp").first()).toBeVisible();

  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("mock_set_sdk_host_cold", {
      cold: true,
    });
  });
  await page
    .locator(".set-row")
    .filter({ hasText: "MCP 服务器" })
    .getByRole("button", { name: "重新加载" })
    .click();
  await expect(page.getByText("mock-mcp").first()).toBeVisible();
  await expect(
    page.getByText("显示上次运行缓存的状态；启动一次会话后刷新"),
  ).toBeVisible();
});

test("run center filters and stops all active runs", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("Run A");
  await composer.press("Enter");
  await expect(page.getByTitle("停止")).toBeVisible();

  await page.locator(".session-item").filter({ hasText: "Beta review" }).click();
  await composer.fill("Run B");
  await composer.press("Enter");
  await expect(page.getByTitle("停止")).toBeVisible();

  await page.locator(".status-live").click();
  const dialog = page.getByRole("dialog", { name: "运行中心" });
  await expect(dialog.getByRole("button", { name: "全部停止" })).toBeVisible();
  await dialog.getByRole("button", { name: "全部停止" }).click();
  await expect(page.getByTitle("停止")).toHaveCount(0, { timeout: 5_000 });

  await dialog.getByRole("button", { name: "运行中" }).click();
  await expect(dialog).toContainText("当前筛选下没有运行记录");
  await dialog.getByRole("button", { name: "全部" }).click();
  await dialog.locator(".modal-actions .btn.primary").click();
});

test("retries an assistant response from an exclusive branch", async ({ page }) => {
  await page.locator(".session-item").filter({ hasText: "Branch retry" }).click();
  const answer = page.locator(".msg.assistant").filter({ hasText: "Second answer" });
  await expect(answer).toBeVisible();
  await answer.hover();
  await answer.getByRole("button", { name: "重新生成此回复" }).click();

  await expect(page.locator(".tab.active .tab-title")).toContainText("重试分支", {
    timeout: 5_000,
  });
  const fork = await page.evaluate(async () =>
    window.__TAURI_INTERNALS__.invoke("mock_last_fork"),
  );
  expect((fork as { sessionId?: string }).sessionId).toBe("s5");
  expect((fork as { upToMessageId?: string }).upToMessageId).toBe("a1");
  await expect(page.getByText("Mock response")).toBeVisible();

  await clickSessionAction(page, "分支树");
  const tree = page.getByRole("dialog", { name: "分支树" });
  await expect(tree).toBeVisible();
  await expect(tree.locator(".branch-node-card")).toHaveCount(2);
  await expect(tree.locator(".branch-node-card.current")).toContainText(
    "重试分支",
  );
  await expect(tree.locator(".branch-node-label em")).toHaveText("重试分支");
  await expect(tree.locator(".branch-node-label")).toContainText(
    "Second question",
  );
  await tree.getByTitle("关闭").click();
  await expect(tree).toHaveCount(0);
});

test("edits a user message and resends it on a new branch", async ({ page }) => {
  await page.locator(".session-item").filter({ hasText: "Branch retry" }).click();
  const question = page.locator(".msg.user").filter({ hasText: "Second question" });
  await question.hover();
  await question.getByRole("button", { name: "编辑并重发" }).click();

  const editor = page.getByRole("dialog");
  await editor.locator("textarea").fill("Edited question");
  await editor.getByRole("button", { name: "创建分支并发送" }).click();

  await expect(page.getByText("Edited question").first()).toBeVisible();
  const fork = await page.evaluate(async () =>
    window.__TAURI_INTERNALS__.invoke("mock_last_fork"),
  );
  expect((fork as { upToMessageId?: string }).upToMessageId).toBe("a1");
});

test("forks a session from the context menu", async ({ page }) => {
  await clickSessionAction(page, "分叉");
  await expect(page.getByText("已创建会话分叉")).toBeVisible();
  await expect(page.locator(".tab.active .tab-title")).toContainText("(fork)", {
    timeout: 5_000,
  });

  await clickSessionAction(page, "分支树");
  const tree = page.getByRole("dialog", { name: "分支树" });
  await expect(tree).toBeVisible();
  await expect(tree.locator(".branch-node-card")).toHaveCount(2);
  await expect(tree.locator(".branch-node-card.current")).toContainText(
    "(fork)",
  );
  await expect(tree.locator(".branch-node-card").first()).toContainText(
    "Alpha planning",
  );
  await expect(tree.locator(".branch-node-label em").first()).toHaveText(
    "完整分叉",
  );

  await tree.locator(".branch-node-card").first().click();
  await expect(tree).toHaveCount(0);
  await expect(page.locator(".tab.active .tab-title")).toContainText(
    "Alpha planning",
  );
});

test("branch tree infers historical forks from titles", async ({ page }) => {
  await clickSessionAction(page, "分叉");
  await expect(page.locator(".tab.active .tab-title")).toContainText("(fork)", {
    timeout: 5_000,
  });
  await page.evaluate(async () =>
    window.__TAURI_INTERNALS__.invoke("mock_clear_branch_links"),
  );

  await clickSessionAction(page, "分支树");
  const tree = page.getByRole("dialog", { name: "分支树" });
  await expect(tree.locator(".branch-node-card")).toHaveCount(2);
  await expect(tree.locator(".branch-node-label em.inferred")).toHaveText(
    "推断",
  );
  await expect(tree.locator(".branch-node-card.current")).toContainText(
    "(fork)",
  );
});

test("reviews a plan and starts execution", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("needs plan");
  await composer.press("Enter");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("计划待确认");
  await expect(dialog).toContainText("Inspect the repo");
  await dialog.getByRole("button", { name: "开始执行" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Permission granted")).toBeVisible();
});

test("sends plan feedback instead of executing", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("needs plan");
  await composer.press("Enter");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("计划待确认");
  await dialog
    .getByPlaceholder("给 Claude 的调整意见（可选）")
    .fill("Also update the README");
  await dialog.getByRole("button", { name: "继续规划" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Permission denied")).toBeVisible();
});

test("allows a file-scoped edit permission", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("needs edit");
  await composer.press("Enter");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("/tmp/example.ts");
  await dialog.getByRole("button", { name: "允许此文件" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Permission granted")).toBeVisible();
});

test("approves an SDK tool permission request", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("needs permission");
  await composer.press("Enter");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Claude 请求权限");
  await expect(dialog).toContainText("rm -rf");
  await expect(dialog).toHaveCSS("animation-name", "permissionIn");
  await dialog.getByRole("button", { name: "允许一次" }).click();

  await expect(page.getByText("Permission granted")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("shows a diff preview for edit permissions", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("needs edit");
  await composer.press("Enter");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("变更预览");
  await expect(dialog.locator(".diff-line.del")).toContainText("const answer = 1;");
  await expect(dialog.locator(".diff-line.add")).toContainText("const answer = 2;");
  await dialog.getByRole("button", { name: "拒绝" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("highlights completed code blocks", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("needs code");
  await composer.press("Enter");

  const block = page.locator(".code-block").first();
  await expect(block).toBeVisible();
  await expect(block.locator(".code-lang")).toHaveText("typescript");
  await expect(block.locator(".hljs-keyword").first()).toHaveText("const");
  await expect(block).toContainText("const answer = 42;");
});

test("defaults new runs to auto approvals and keeps an explicit choice", async ({
  page,
}) => {
  const select = page.locator('select[title="权限模式"]');
  await expect(select).toHaveValue("auto");

  await page.evaluate(() => {
    localStorage.setItem(
      "cs-desktop-run-settings",
      JSON.stringify({ permissionMode: "default" }),
    );
    localStorage.setItem("cs-desktop-permission-auto-default-v1", "1");
  });
  await page.reload();
  await expect(page.locator('select[title="权限模式"]')).toHaveValue("default");
});

test("approves selected MultiEdit hunks", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.fill("needs multiedit");
  await composer.press("Enter");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("变更预览");
  await expect(dialog.locator(".permission-hunk-head input")).toHaveCount(3);
  await expect(dialog.locator(".permission-hunk").first()).toHaveCSS(
    "transition-property",
    /opacity/,
  );

  await dialog.locator(".permission-hunk-head input").nth(0).uncheck();
  await dialog.getByRole("button", { name: /允许选中/ }).click();
  await expect(page.getByText("Permission granted")).toBeVisible();

  const response = await page.evaluate(async () =>
    (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__.invoke("mock_last_permission_response"),
  );
  expect((response as { updatedInput?: { edits?: unknown[] } }).updatedInput?.edits)
    .toHaveLength(2);
  expect(
    (
      response as {
        updatedInput?: { edits?: Array<{ old_string?: string }> };
      }
    ).updatedInput?.edits?.map((edit) => edit.old_string),
  ).toEqual(["const second = 3;", "const third = 5;"]);
});

test("opens the embedded terminal for a native-locked session", async ({ page }) => {
  await enableNativeMode(page);
  await expect(page.locator("[data-terminal-footer]")).toContainText(
    "终端进程运行中",
  );
  await expect(page.locator("#composerInput")).toHaveCount(0);
  await expect(page.locator(".session-item.active .s-mode-ico.native")).toBeVisible();
  await expect(page.locator(".mode-switch")).toHaveCount(0);

  const menu = await openActiveSessionMenu(page);
  await expect(menu.getByText("分支树", { exact: true })).toBeVisible();
  await menu.getByText("退出后台进程", { exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端" }).click();
  await expect(page.locator(".native-host.active .pty-panel")).toHaveCount(0);
  await expect(page.locator("[data-native-launcher]")).toBeVisible();
  await expect(page.locator("#composerInput")).toHaveCount(0);

  await page.locator(".session-item").filter({ hasText: "Beta review" }).click();
  await expect(page.locator("#composerInput")).toBeVisible();
  await expect(page.locator(".session-item.active .s-mode-ico.structured")).toBeVisible();
});

test("native and structured sessions use isolated interaction surfaces", async ({
  page,
}) => {
  // s1 is structured; beta (s2) is switched to native and reloaded.
  await expect(page.locator("#composerInput")).toBeVisible();
  await expect(page.locator(".session-item.active .s-mode-ico.structured")).toBeVisible();
  await expect(page.locator(".native-host.active")).toHaveCount(0);

  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("mock_set_session_mode", {
      sessionId: "s2",
      mode: "native",
    });
  });
  await page.reload();
  await expect(page.getByText("Alpha planning").first()).toBeVisible();
  await page.locator(".session-item").filter({ hasText: "Beta review" }).click();
  await expect(page.locator(".native-host.active .pty-panel")).toBeVisible();
  await expect(page.locator("#composerInput")).toHaveCount(0);
  await expect(page.locator(".session-item.active .s-mode-ico.native")).toBeVisible();
});

test("session mode is shown in the list and actions live in the context menu", async ({
  page,
}) => {
  await expect(page.locator(".session-item.active .s-mode-ico.structured")).toBeVisible();
  await expect(page.locator(".mode-switch")).toHaveCount(0);
  await expect(
    page
      .locator(".session-item")
      .filter({ hasText: "Alpha planning" })
      .locator(".s-mode-ico"),
  ).toHaveAttribute("title", "对话模式");
  const menu = await openActiveSessionMenu(page);
  await expect(menu.getByText("分叉", { exact: true })).toBeVisible();
  await expect(menu.getByText("会话详情", { exact: true })).toBeVisible();
  await expect(menu.getByText("退出后台进程", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("exit background process closes an idle SDK host", async ({ page }) => {
  await page.evaluate(async () => {
    const internals = window.__TAURI_INTERNALS__;
    await internals.invoke("mock_set_sdk_closeable", {
      sessionId: "s1",
      closeable: true,
    });
    await internals.invoke("mock_set_live_session", {
      sessionId: "s1",
      live: true,
      status: "idle",
    });
  });
  await page.waitForTimeout(1_200);
  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("mock_emit_tray", {
      event: "live://changed",
    });
  });
  const menu = await openActiveSessionMenu(page);
  await expect(menu.getByText("退出后台进程", { exact: true })).toBeVisible();
  await menu.getByText("退出后台进程", { exact: true }).click();
  await expect(page.getByText("后台进程已退出")).toBeVisible();
});

test("exit background process closes an active native terminal", async ({ page }) => {
  await enableNativeMode(page);
  await clickSessionAction(page, "退出后台进程");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("关闭终端");
  await page.waitForTimeout(250);
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    const center = box.y + box.height / 2;
    expect(Math.abs(center - 450)).toBeLessThan(40);
  }
  await dialog.getByRole("button", { name: "关闭终端" }).click();
  await expect(page.locator(".native-host.active .pty-panel")).toHaveCount(0);
  await expect(page.locator("[data-native-launcher]")).toBeVisible();
});

test("restores native terminals after a WebView reload", async ({ page }) => {
  await enableNativeMode(page);

  await page.reload();
  await expect(page.getByText("Alpha planning").first()).toBeVisible();
  await page
    .locator(".session-item")
    .filter({ hasText: "Alpha planning" })
    .click();
  await expect(page.locator(".native-host.active .pty-panel")).toBeVisible();

  await clickSessionAction(page, "退出后台进程");
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端" }).click();
  await expect(page.locator(".native-host.active .pty-panel")).toHaveCount(0);
  await expect(page.locator("[data-native-launcher]")).toBeVisible();
});

test("switching to paper terminal theme updates an open native terminal", async ({ page }) => {
  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "终端" }).click();
  await page
    .locator(".set-row")
    .filter({ hasText: "终端主题" })
    .getByRole("button", { name: "石墨" })
    .click();
  await page.locator('[data-view="sessions"]').click();

  await enableNativeMode(page);
  const panel = page.locator(".native-host.active .pty-panel");
  await expect(panel).toBeVisible();
  await expect
    .poll(() => panel.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe("rgb(21, 21, 19)");

  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "终端" }).click();
  await page
    .locator(".set-row")
    .filter({ hasText: "终端主题" })
    .getByRole("button", { name: "纸张" })
    .click();
  await page.locator('[data-view="sessions"]').click();

  await expect(panel).toBeVisible();
  await expect
    .poll(() => panel.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe("rgb(254, 252, 249)");
  await expect
    .poll(() =>
      page
        .locator(".native-host.active .term-head")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe("rgb(252, 254, 253)");
  await expect
    .poll(() =>
      page
        .locator(".native-host.active .xterm .composition-view")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe("rgb(254, 252, 249)");

  await clickSessionAction(page, "退出后台进程");
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端" }).click();
});

test("auto terminal theme follows the app surface", async ({ page }) => {
  await enableNativeMode(page);
  const panel = page.locator(".native-host.active .pty-panel");
  await expect(panel).toBeVisible();
  await expect
    .poll(() => panel.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe("rgb(252, 254, 253)");
  await expect
    .poll(() =>
      page
        .locator(".native-host.active .term-head")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe("rgb(252, 254, 253)");

  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "外观" }).click();
  await page.locator(".theme-card").filter({ hasText: "石墨" }).click();
  await page.locator('[data-view="sessions"]').click();

  await expect(panel).toBeVisible();
  await expect
    .poll(() => panel.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe("rgb(21, 21, 19)");
  await expect
    .poll(() =>
      page
        .locator(".native-host.active .term-head")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe("rgb(21, 21, 19)");

  await clickSessionAction(page, "退出后台进程");
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端" }).click();
});

test("native auto theme follows the titlebar theme toggle", async ({ page }) => {
  await enableNativeMode(page);
  const panel = page.locator(".native-host.active .pty-panel");
  await expect(panel).toBeVisible();
  await expect
    .poll(() => panel.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe("rgb(252, 254, 253)");

  await page.getByTitle("切换到石墨").click();
  await expect
    .poll(() => panel.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe("rgb(21, 21, 19)");
  await expect
    .poll(() =>
      page
        .locator(".native-host.active .term-head")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe("rgb(21, 21, 19)");

  await page.getByTitle("切换到青瓷").click();
  await expect
    .poll(() => panel.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe("rgb(252, 254, 253)");
  await expect
    .poll(() =>
      page
        .locator(".native-host.active .term-head")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe("rgb(252, 254, 253)");

  await clickSessionAction(page, "退出后台进程");
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端" }).click();
});

test("paper terminal theme has no dark chrome", async ({ page }) => {
  await page.evaluate(() => {
    const stored = JSON.parse(
      localStorage.getItem("cs-desktop-prefs") || "{}",
    );
    localStorage.setItem(
      "cs-desktop-prefs",
      JSON.stringify({ ...stored, termTheme: "light" }),
    );
  });
  await page.reload();
  await expect(page.getByText("Alpha planning").first()).toBeVisible();
  await enableNativeMode(page);

  const panel = page.locator(".native-host.active .pty-panel");
  await expect(panel).toBeVisible();
  await expect
    .poll(() => panel.evaluate((element) => getComputedStyle(element).backgroundColor))
    .toBe("rgb(254, 252, 249)");
  await expect
    .poll(() =>
      page
        .locator(".native-host.active .term-body")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe("rgb(254, 252, 249)");
  await expect
    .poll(() =>
      page
        .locator(".native-host.active .xterm-viewport")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe("rgb(254, 252, 249)");

  await clickSessionAction(page, "退出后台进程");
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端" }).click();
});

test("opens terminal search with Cmd+F", async ({ page }) => {
  await enableNativeMode(page);
  const terminal = page.locator(".native-host.active .pty-panel");
  await expect(terminal).toBeVisible();
  await terminal.locator(".term-body").click();
  await page.keyboard.press("Meta+f");
  const search = terminal.getByPlaceholder("在终端中查找");
  await expect(search).toBeFocused();
  await search.fill("hello");
  await search.press("Escape");
  await expect(search).toHaveCount(0);

  await clickSessionAction(page, "退出后台进程");
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端" }).click();
});

test("Cmd+K opens the command palette from a native terminal", async ({ page }) => {
  await enableNativeMode(page);
  await page.locator(".native-host.active .term-body").click();
  await page.keyboard.press("Meta+k");
  await expect(page.locator(".palette")).toBeVisible();
});

test("native terminal wheel browsing reaches an alternate-screen TUI", async ({
  page,
}) => {
  await enableNativeMode(page);
  await page.evaluate(() => {
    const runtime = window.__TAURI_INTERNALS__ as unknown as {
      invoke: (
        cmd: string,
        args?: Record<string, unknown>,
        options?: unknown,
      ) => Promise<unknown>;
    };
    const target = window as unknown as { __ptyWrites: string[] };
    target.__ptyWrites = [];
    const original = runtime.invoke.bind(runtime);
    runtime.invoke = (cmd, args, options) => {
      if (cmd === "write_pty") {
        target.__ptyWrites.push(String(args?.data ?? ""));
      }
      return original(cmd, args, options);
    };
  });
  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("mock_emit_tray", {
      event: "pty://data",
      payload: {
        id: "native-s1",
        encoding: "plain",
        data: "\u001b[?1049h\u001b[?1003h\u001b[?1006h",
      },
    });
  });
  const screen = page.locator(".native-host.active .xterm-screen");
  await expect(screen).toBeVisible();
  await expect(
    page.locator(
      ".native-host.active .xterm-scrollable-element > .scrollbar.vertical",
    ),
  ).toBeHidden();
  const box = await screen.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.wheel(0, -120);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __ptyWrites: string[] }).__ptyWrites.some(
          (data) => (data.match(/\u001b\[<64;/g)?.length ?? 0) >= 3,
        ),
      ),
    )
    .toBe(true);
  await page.mouse.wheel(0, 120);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __ptyWrites: string[] }).__ptyWrites.some(
          (data) => (data.match(/\u001b\[<65;/g)?.length ?? 0) >= 3,
        ),
      ),
    )
    .toBe(true);

  await clickSessionAction(page, "退出后台进程");
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端" }).click();
});

test("terminal context menu copies a selection and offers paste", async ({
  page,
}) => {
  await enableNativeMode(page);
  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("mock_emit_tray", {
      event: "pty://data",
      payload: {
        id: "native-s1",
        encoding: "plain",
        data: "copy me\r\nsecond line\r\n",
      },
    });
  });
  const body = page.locator(".native-host.active .term-body");
  await expect(body).toBeVisible();
  const box = await body.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2, {
    button: "right",
  });
  const menu = page.locator(".terminal-context-menu");
  await expect(menu).toBeVisible();
  const copy = menu.locator("button").first();
  await expect(copy).toBeDisabled();
  await menu.getByText(/全选|Select all/).click();
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2, {
    button: "right",
  });
  await expect(menu).toBeVisible();
  await expect(menu.locator("button").first()).toBeEnabled();
  await menu.locator("button").first().click();
  await expect(menu).toHaveCount(0);

  await clickSessionAction(page, "退出后台进程");
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端" }).click();
});

test("reattaches persistent native terminals after an app relaunch", async ({ page }) => {
  await enableNativeMode(page);

  await page.goto("/");
  await expect(page.getByText("Alpha planning").first()).toBeVisible();
  await expect(page.locator(".session-item.active .s-mode-ico.native")).toBeVisible();
  await expect(page.locator(".native-host.active .pty-panel")).toBeVisible();
  await expect(page.locator(".status-native-restore")).toHaveCount(0);

  await clickSessionAction(page, "退出后台进程");
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端" }).click();
});



test("zen mode keeps the composer available", async ({ page }) => {
  await page.keyboard.press("z");
  await expect(page.locator("#composerInput")).toBeVisible();
  await expect(page.locator(".titlebar")).toBeHidden();

  await page.locator("#composerInput").fill("Zen message");
  await page.locator("#composerInput").press("Enter");
  await expect(page.getByText("Mock response")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.locator(".titlebar")).toBeVisible();
});



test("remembers a permission rule for the current project", async ({ page }) => {
  await page.locator("#composerInput").fill("needs permission");
  await page.locator("#composerInput").press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Claude 请求权限");
  await dialog.getByRole("button", { name: "始终允许" }).click();
  await expect(dialog).toHaveCount(0);

  const storedRule = await page.evaluate(() =>
    JSON.parse(
      localStorage.getItem("cs-desktop-permission-rules") || "[]",
    )[0],
  );
  expect(storedRule).toMatchObject({
    tool: "Bash",
    match: "command",
    value: "rm -rf ./tmp",
    scope: "project",
    projectPath: "/tmp/alpha",
  });

  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "权限" }).click();
  const row = page.locator(".permission-rule-row").filter({ hasText: "Bash" });
  await expect(row).toContainText("项目：alpha");
  await expect(row).toContainText("rm -rf ./tmp");
});

test("migrates safe legacy permission rules and drops unscoped ones", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "cs-desktop-permission-rules",
      JSON.stringify([
        {
          id: "legacy-project",
          tool: "Bash",
          pattern: "npm test",
          scope: "project",
          project: "alpha",
          createdAt: 1,
        },
        {
          id: "legacy-global",
          tool: "Bash",
          pattern: "npm run build",
          scope: "global",
          createdAt: 2,
        },
        {
          id: "legacy-truncated",
          tool: "Bash",
          pattern: "npm run something…",
          scope: "global",
          createdAt: 3,
        },
      ]),
    );
  });
  await page.goto("/");
  await expect(page.getByText("Alpha planning").first()).toBeVisible();

  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "权限" }).click();
  const rules = page.locator(".permission-rule-row");
  await expect(rules).toHaveCount(1);
  await expect(rules.first()).toContainText("npm run build");
  await expect(rules.first()).toContainText("所有项目");

  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("cs-desktop-permission-rules") || "[]"),
  );
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    tool: "Bash",
    match: "command",
    value: "npm run build",
    scope: "global",
  });
});

test("records permission decisions in settings", async ({ page }) => {
  await page.locator("#composerInput").fill("needs permission");
  await page.locator("#composerInput").press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Claude 请求权限");
  await dialog.getByRole("button", { name: "拒绝" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "权限" }).click();
  await expect(page.locator(".permission-audit-list")).toContainText("Bash");
});

test("renames a session and batch archives sessions", async ({ page }) => {
  const alpha = page.locator(".session-item").filter({ hasText: "Alpha planning" }).first();
  await alpha.click({ button: "right" });
  await page.locator(".context-menu").getByText("重命名会话").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("Alpha custom");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(
    page.locator(".session-item").filter({ hasText: "Alpha custom" }),
  ).toBeVisible();

  await page.getByTitle("批量选择").click();
  await page.locator(".session-item").filter({ hasText: "Alpha custom" }).click();
  await page.locator(".session-item").filter({ hasText: "Beta review" }).click();
  await expect(page.locator(".batch-count")).toContainText("2");
  await page.locator(".batch-bar").getByRole("button", { name: "归档" }).click();
  await expect(
    page.locator(".session-item").filter({ hasText: "Alpha custom" }),
  ).toHaveCount(0);
  await expect(
    page.locator(".session-item").filter({ hasText: "Beta review" }),
  ).toHaveCount(0);

  await page.locator(".session-item").filter({ hasText: "Long transcript" }).click();
  await page.locator(".batch-bar").getByRole("button", { name: "标签" }).click();
  const tagDialog = page.getByRole("dialog");
  await tagDialog.locator("input").fill("batch-tag");
  await tagDialog.getByRole("button", { name: "添加" }).click();
  await expect(page.getByText(/已为 1 个会话添加标签/)).toBeVisible();
});

test("favorites cannot be archived and archived sessions support batch delete", async ({
  page,
}) => {
  const alpha = page
    .locator(".session-item")
    .filter({ hasText: "Alpha planning" })
    .first();
  const beta = page
    .locator(".session-item")
    .filter({ hasText: "Beta review" })
    .first();
  await alpha.hover();
  await alpha.locator('[data-star="s1"]').click();
  await expect(alpha.locator(".s-star")).toHaveClass(/on/);

  await alpha.click({ button: "right" });
  const menu = page.locator(".context-menu");
  await expect(menu.getByText("归档", { exact: true })).toBeDisabled();
  await page.locator(".context-backdrop").click();

  await page.getByTitle("批量选择").click();
  await alpha.click();
  await beta.click();
  await page.locator(".batch-bar").getByRole("button", { name: "归档" }).click();
  await expect(
    page.getByText(/已归档 1 个会话，跳过 1 个收藏会话/),
  ).toBeVisible();
  await expect(alpha).toBeVisible();
  await expect(beta).toHaveCount(0);

  await page.locator(".filter-row .chip").filter({ hasText: "归档" }).click();
  await expect(beta).toBeVisible();
  await beta.click();
  await page.locator(".batch-bar").getByRole("button", { name: "删除" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("删除选中的会话");
  await dialog.getByRole("button", { name: "永久删除" }).click();
  await expect(page.getByText(/已永久删除 1 个会话/)).toBeVisible();
  await expect(beta).toHaveCount(0);
});

test("recent transcript can load earlier messages", async ({ page }) => {
  await page.locator(".session-item").filter({ hasText: "Long transcript" }).click();
  const transcript = page.locator("#transcript");

  await expect(transcript.getByText("Paged message 4")).toBeVisible();
  await expect(transcript.getByText("Paged message 5")).toBeVisible();
  await expect(page.getByText(/已显示最近消息/)).toContainText("前面还有更早内容");

  await page.getByRole("button", { name: "加载更早" }).click();
  await expect(page.getByRole("button", { name: "加载更早" })).toHaveCount(0);

  await page.locator("#viewScroll").evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(transcript.getByText("Paged message 1")).toBeVisible();
});

test("previews and confirms a file rewind", async ({ page }) => {
  await page.locator(".session-item").filter({ hasText: "Alpha planning" }).click();
  await page.locator(".msg-rewind").first().click({ force: true });

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("回退文件检查点");
  await expect(dialog).toContainText("/tmp/example.ts");
  await expect(dialog).toContainText("+2 / -1");
  await dialog.getByRole("button", { name: "确认回退" }).click();
  await expect(page.getByText("已回退 1 个文件")).toBeVisible();
});

test("finds text in the session and copies a message", async ({ page }) => {
  await page.locator(".session-item").filter({ hasText: "Alpha planning" }).click();
  const input = page.locator("#transcriptSearchInput");
  await expect(input).toHaveCount(0);
  await page.locator("[data-chat-search]").click();
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  await input.fill("workspace");
  await expect(page.locator(".transcript-search-count")).toHaveText("1/1");
  await expect(page.locator(".virtual-message.target")).toBeVisible();
  await expect(page.locator(".virtual-message.match")).toHaveCount(1);

  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);

  await page.keyboard.press("Meta+f");
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);

  await page.locator(".msg-copy").first().click({ force: true });
  await expect(page.getByText("消息已复制")).toBeVisible();
});

test("jump to latest reaches the bottom of a virtual transcript", async ({ page }) => {
  await page.locator(".session-item").filter({ hasText: "Scroll memory" }).click();
  await expect(page.locator(".tab.active .tab-title")).toContainText("Scroll memory");
  const scroller = page.locator("#viewScroll");
  await expect(page.locator(".virtual-message").first()).toBeVisible();

  await expect
    .poll(() => scroller.evaluate((element) => element.scrollHeight - element.clientHeight))
    .toBeGreaterThan(500);
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });

  const jump = page.getByRole("button", { name: "最新消息" });
  await expect(jump).toBeVisible();
  await jump.click();

  await expect
    .poll(() =>
      scroller.evaluate(
        (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeLessThan(60);
});

test("keeps the latest transcript position after visiting insights", async ({ page }) => {
  await page.locator(".session-item").filter({ hasText: "Scroll memory" }).click();
  const scroller = page.locator("#viewScroll");

  await expect
    .poll(() => scroller.evaluate((element) => element.scrollHeight - element.clientHeight))
    .toBeGreaterThan(500);

  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.locator(".jump-latest-btn")).toHaveCount(0);

  await page.locator('[data-view="insights"]').click();
  await expect(page.locator(".insights")).toBeVisible();
  await page.locator('[data-view="sessions"]').click();
  await expect(page.locator(".tab.active .tab-title")).toContainText("Scroll memory");

  await expect
    .poll(
      () =>
        scroller.evaluate(
          (element) =>
            element.scrollHeight - element.scrollTop - element.clientHeight,
        ),
      { timeout: 10_000 },
    )
    .toBeLessThan(60);
});

test("combines tag, model and date filters", async ({ page }) => {
  await page.getByRole("button", { name: "筛选" }).click();
  const filters = page.locator(".filter-extra select");

  await filters.nth(0).selectOption("work");
  await expect(page.locator(".session-item").filter({ hasText: "Beta review" })).toHaveCount(0);

  await filters.nth(1).selectOption("claude-haiku-5-5");
  await expect(page.getByText("没有匹配的会话")).toBeVisible();

  await filters.nth(1).selectOption("claude-sonnet-5-5");
  await expect(
    page.locator(".session-item").filter({ hasText: "Alpha planning" }),
  ).toBeVisible();

  await filters.nth(2).selectOption("7d");
  await expect(
    page.locator(".session-item").filter({ hasText: "Alpha planning" }),
  ).toBeVisible();
});

test("rail icons show their names on hover", async ({ page }) => {
  const sessions = page.locator('[data-view="sessions"]');
  await sessions.hover();
  await expect
    .poll(() => sessions.evaluate((element) => getComputedStyle(element, "::after").opacity))
    .toBe("1");
  await expect
    .poll(() => sessions.evaluate((element) => getComputedStyle(element, "::after").content))
    .toContain("会话");

  const insights = page.locator('[data-view="insights"]');
  await insights.hover();
  await expect
    .poll(() => insights.evaluate((element) => getComputedStyle(element, "::after").content))
    .toContain("指标");
});

test("thinking and tool details follow their own default settings", async ({ page }) => {
  await expect(page.locator(".thinking-body")).toHaveCount(0);
  await expect(page.locator(".tool-body").first()).toBeVisible();

  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "外观" }).click();
  await page
    .locator(".set-row")
    .filter({ hasText: "默认展开思考过程" })
    .getByRole("switch")
    .click();
  await page
    .locator(".set-row")
    .filter({ hasText: "默认展开工具调用详情" })
    .getByRole("switch")
    .click();
  await page.locator('[data-view="sessions"]').click();

  await expect(page.locator(".thinking-body").first()).toBeVisible();
  await expect(page.locator(".tool-body").first()).toBeHidden();

  await page.locator(".tool-head").first().click();
  const toolBody = page.locator(".tool-body").first();
  await expect(toolBody).toBeVisible();
  await expect(toolBody).toHaveClass(/enter/);
  await expect(toolBody).toHaveCSS("animation-name", "toolBodyIn");
});

test("terminal appearance settings update and persist", async ({ page }) => {
  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "终端" }).click();

  const fontRow = page.locator(".set-row").filter({ hasText: "终端字号" });
  await fontRow.getByRole("combobox").selectOption("14");
  const themeRow = page.locator(".set-row").filter({ hasText: "终端主题" });
  await themeRow.getByRole("button", { name: "纸张" }).click();
  const cursorRow = page.locator(".set-row").filter({ hasText: "光标样式" });
  await cursorRow.getByRole("button", { name: "方块" }).click();
  const blinkRow = page.locator(".set-row").filter({ hasText: "光标闪烁" });
  await blinkRow.getByRole("switch").click();
  const limitRow = page.locator(".set-row").filter({ hasText: "终端会话上限" });
  await limitRow.getByRole("combobox").selectOption("12");

  await page.reload();
  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "终端" }).click();
  await expect(
    page.locator(".set-row").filter({ hasText: "终端字号" }).getByRole("combobox"),
  ).toHaveValue("14");
  await expect(
    page.locator(".set-row").filter({ hasText: "终端主题" }).getByRole("button", { name: "纸张" }),
  ).toHaveClass(/active/);
  await expect(
    page.locator(".set-row").filter({ hasText: "光标样式" }).getByRole("button", { name: "方块" }),
  ).toHaveClass(/active/);
  await expect(
    page.locator(".set-row").filter({ hasText: "光标闪烁" }).getByRole("switch"),
  ).toHaveAttribute("aria-checked", "true");
  await expect(
    page.locator(".set-row").filter({ hasText: "终端会话上限" }).getByRole("combobox"),
  ).toHaveValue("12");
});

test("native app menu events dispatch to app actions", async ({ page }) => {
  const emit = (action: string) =>
    page.evaluate(
      async (value) =>
        window.__TAURI_INTERNALS__.invoke("mock_emit_tray", {
          event: "menu://action",
          payload: { action: value },
        }),
      action,
    );

  await emit("settings");
  await expect(page.locator(".set-nav")).toBeVisible();
  await emit("view-sessions");
  await expect(page.locator("#composerInput")).toBeVisible();

  await page.locator(".session-item").filter({ hasText: "Beta review" }).click();
  await expect(page.locator('[data-tab="s2"]')).toBeVisible();
  await emit("close-tab");
  await expect(page.locator('[data-tab="s2"]')).toHaveCount(0, {
    timeout: 1_000,
  });
  await expect(page.locator(".tab.active .tab-title")).toContainText(
    "Alpha planning",
  );

  await emit("new-session");
  await expect(page.getByRole("dialog")).toContainText("新建会话");
  await page.keyboard.press("Escape");
});

test("tab context menu closes other and keeps active tabs", async ({ page }) => {
  const beta = page.locator(".session-item").filter({ hasText: "Beta review" });
  const long = page.locator(".session-item").filter({ hasText: "Long transcript" });
  const alpha = page.locator(".session-item").filter({ hasText: "Alpha planning" });

  let menu = page.locator(".tab-context-menu");
  await page.locator('[data-tab="s1"]').click({ button: "right" });
  await expect(menu).toBeVisible();
  await expect(menu).toContainText("Alpha planning");
  await expect(menu.locator('[data-tab-action="close-others"]')).toBeDisabled();
  await expect(menu.locator('[data-tab-action="close-ended"]')).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await beta.click();
  await long.click();
  await expect(page.locator(".tab")).toHaveCount(3);
  await page.locator('[data-tab="s2"]').click({ button: "right" });
  await expect(menu.locator('[data-tab-action="close-others"]')).toBeEnabled();
  await expect(menu.locator('[data-tab-action="close-ended"]')).toBeEnabled();
  await menu.locator('[data-tab-action="close-others"]').click();
  await expect(page.locator(".tab")).toHaveCount(1);
  await expect(page.locator('[data-tab="s2"]')).toBeVisible();
  await expect(page.locator(".tab.active .tab-title")).toContainText("Beta review");

  // Keep a native terminal tab while closing the other ended tab.
  await alpha.click();
  await enableNativeMode(page);
  await expect(page.locator(".native-host.active .pty-panel")).toBeVisible();
  await beta.click();
  await long.click();
  await expect(page.locator(".tab")).toHaveCount(3);
  await page.locator('[data-tab="s2"]').click({ button: "right" });
  await menu.locator('[data-tab-action="close-ended"]').click();
  await expect(page.locator(".tab")).toHaveCount(2);
  await expect(page.locator('[data-tab="s1"]')).toBeVisible();
  await expect(page.locator('[data-tab="s3"]')).toHaveCount(0);
  await expect(page.locator(".tab.active .tab-title")).toContainText("Beta review");
});

test("multi-row tabs setting wraps the tab bar", async ({ page }) => {
  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "外观" }).click();
  await page
    .locator(".set-row")
    .filter({ hasText: "多行标签页" })
    .getByRole("switch")
    .click();
  await page.locator('[data-view="sessions"]').click();
  await expect(page.locator(".tabs")).toHaveClass(/wrap/);
  await expect
    .poll(() =>
      page.locator(".tabs").evaluate((element) => getComputedStyle(element).flexWrap),
    )
    .toBe("wrap");
});

test("session details drawer opens at the default window width", async ({ page }) => {
  await page.setViewportSize({ width: 965, height: 784 });
  await page.locator("#inspectorToggle").click();
  const inspector = page.locator("#inspector");
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText("会话详情");
  await expect(inspector.locator(".kv")).toContainText("消息");
  const valueWidth = await inspector
    .locator(".kv dd")
    .first()
    .evaluate((element) => element.getBoundingClientRect().width);
  expect(valueWidth).toBeGreaterThan(40);
  const sectionTops = await inspector
    .locator(".insp-section")
    .evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().top),
    );
  expect(sectionTops[1]).toBeGreaterThan(sectionTops[0] + 80);
  await expect(page.locator(".inspector-backdrop")).toBeVisible();
});

test("motion feedback for session switches, tabs and the details drawer", async ({ page }) => {
  await page.setViewportSize({ width: 965, height: 784 });
  await page.locator("#inspectorToggle").click();
  const inspector = page.locator("#inspector");
  await expect(inspector).toHaveClass(/drawer-open/);
  await expect(inspector).toHaveCSS("animation-name", "drawerIn");
  await expect(page.locator(".inspector-backdrop")).toHaveCSS(
    "animation-name",
    "viewFadeIn",
  );
  await page.locator(".inspector-backdrop").click({ position: { x: 8, y: 8 } });
  await expect(inspector).toHaveClass(/drawer-closing/);
  await expect(inspector).toHaveCSS("animation-name", "drawerOut");
  await expect(inspector).not.toHaveClass(/drawer-open/);

  const betaTab = page.locator('[data-tab="s2"]');
  await page.locator(".session-item").filter({ hasText: "Beta review" }).click();
  await expect(page.locator(".main")).toHaveClass(/view-motion/);
  await expect(page.locator(".view-scroll")).toHaveCSS("animation-name", "viewFadeIn");
  await expect(betaTab).toHaveClass(/tab-enter/);
  await expect(betaTab).toHaveCSS("animation-name", "tabIn");

  await betaTab.locator(".tab-close").click();
  await expect(betaTab).toHaveClass(/tab-closing/);
  await expect(betaTab).toHaveCSS("animation-name", "tabOut");
  // Selecting another session while the close is animating must not be lost
  // when the delayed close timer fires.
  await page.locator(".session-item").filter({ hasText: "Long transcript" }).click();
  await expect(page.locator('[data-tab="s3"]')).toBeVisible();
  await expect(betaTab).toHaveCount(0, { timeout: 1_000 });
  await expect(page.locator(".tab.active .tab-title")).toContainText("Long transcript");
});

test("composer focus, send feedback and user message use P1 motion", async ({ page }) => {
  const composer = page.locator("#composerInput");
  await composer.focus();
  const box = page.locator(".composer");
  await expect(box).toHaveCSS("transition-property", /box-shadow/);
  await expect
    .poll(() => box.evaluate((element) => getComputedStyle(element).boxShadow))
    .toContain("3px");

  await composer.fill("motion send");
  await composer.press("Enter");

  const userMessage = page.locator(".msg.user.msg-enter").filter({
    hasText: "motion send",
  });
  await expect(userMessage).toBeVisible();
  await expect(userMessage.locator(".msg-body")).toHaveCSS(
    "animation-name",
    "userMsgIn",
  );

  const stop = page.locator(".send-btn.stop");
  await expect(stop).toBeVisible();
  await expect(stop).toHaveCSS("animation-name", "sendIn");
});

test("terminal cursor style applies to the open xterm", async ({ page }) => {
  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "终端" }).click();
  const cursorRow = page.locator(".set-row").filter({ hasText: "光标样式" });
  await cursorRow.getByRole("button", { name: "方块" }).click();
  await page.locator('[data-view="sessions"]').click();
  await enableNativeMode(page);
  const mount = page.locator(".native-host.active .term-body");
  await expect(mount).toHaveAttribute("data-cursor-style", "block");

  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "终端" }).click();
  await page
    .locator(".set-row")
    .filter({ hasText: "光标样式" })
    .getByRole("button", { name: "下划线" })
    .click();
  await page.locator('[data-view="sessions"]').click();
  await expect(mount).toHaveAttribute("data-cursor-style", "underline");

  await clickSessionAction(page, "退出后台进程");
  await page.getByRole("dialog").getByRole("button", { name: "关闭终端" }).click();
});

test("shows MCP servers, agents and skills", async ({ page }) => {
  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "扩展" }).click();

  await expect(page.getByText("mock-mcp").first()).toBeVisible();
  await expect(page.getByText("已连接").first()).toBeVisible();
  await expect(page.getByText("子代理", { exact: true })).toBeVisible();
  await expect(page.getByText("Explore")).toBeVisible();
  await expect(page.getByText("/clear")).toBeVisible();

  await page.getByRole("button", { name: "重连" }).click();
  await expect(page.getByText("mock-mcp").first()).toBeVisible();
});

test("adds, edits and deletes MCP configuration", async ({ page }) => {
  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "扩展" }).click();

  const section = page.locator(".mcp-config-section");
  await section.getByRole("button", { name: "添加 MCP" }).click();
  const editor = page.getByRole("dialog");
  await editor.getByLabel("名称").fill("e2e-mcp");
  await editor.getByLabel("命令").fill("npx");
  await editor.getByLabel("参数（每行一个）").fill("-y\nserver");
  await editor.getByLabel("环境变量").fill("TOKEN=hidden-value");
  await editor.getByRole("button", { name: "保存" }).click();

  const card = section.locator('[data-mcp-name="e2e-mcp"]');
  await expect(card).toBeVisible();
  await expect(card).not.toContainText("hidden-value");
  await expect(card).toContainText("1 个环境变量");

  await card.getByRole("button", { name: "编辑" }).click();
  const edit = page.getByRole("dialog");
  await edit.getByLabel("名称").fill("e2e-mcp-2");
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(section.locator('[data-mcp-name="e2e-mcp-2"]')).toBeVisible();

  await section
    .locator('[data-mcp-name="e2e-mcp-2"]')
    .getByRole("button", { name: "删除" })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "删除" }).click();
  await expect(section.locator('[data-mcp-name="e2e-mcp-2"]')).toHaveCount(0);
});

test("diagnostics can override Claude and Node paths", async ({ page }) => {
  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "诊断" }).click();
  await expect(page.getByText("可执行文件路径")).toBeVisible();

  const inputs = page.locator(".runtime-path .set-input.path");
  await inputs.nth(0).fill("/opt/mock/bin/claude");
  await inputs.nth(1).fill("/opt/mock/bin/node");
  await page.getByRole("button", { name: "保存并重启" }).click();
  await expect(
    page.getByText("路径已保存，sidecar 与终端已重启"),
  ).toBeVisible();
});

test("diagnostics shows runtime, dependencies and log", async ({ page }) => {
  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "诊断" }).click();
  await expect(page.getByText("Sidecar 运行中")).toBeVisible();
  await expect(page.getByText("2.1.319 (Claude Code)")).toBeVisible();
  await expect(page.getByText("v23.10.0")).toBeVisible();
  await expect(page.getByText("[mock] frontend diagnostics ready")).toBeVisible();
});

test("defaults to English on a fresh profile", async ({ page }) => {
  await page.evaluate(() => localStorage.removeItem("cs-desktop-prefs"));
  await page.goto("/?default-locale=1");
  await expect(page.locator(".sidebar-heading h2")).toHaveText("Sessions");
  await page.locator('[data-view="settings"]').click();
  await expect(page.locator(".set-page-head h1")).toHaveText("Settings");
});

test("settings switches the interface language", async ({ page }) => {
  await page.locator('[data-view="settings"]').click();
  const languageRow = page.locator(".set-row").filter({ hasText: "界面语言" });
  await languageRow.getByRole("button", { name: "English" }).click();

  await expect(page.locator(".set-page-head h1")).toHaveText("Settings");
  await expect(page.locator(".sidebar-heading h2")).toHaveText("Sessions");

  await page.locator('[data-view="settings"]').click();
  await page
    .locator(".set-row")
    .filter({ hasText: "Interface language" })
    .getByRole("button", { name: "中文" })
    .click();
  await expect(page.locator(".set-page-head h1")).toHaveText("设置");
});

test("legacy session requires a one-time locked interaction mode", async ({
  page,
}) => {
  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke("mock_clear_session_mode", {
      sessionId: "s1",
    });
  });
  await page.reload();
  await expect(page.getByText("Alpha planning").first()).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "选择会话类型" });
  await expect(dialog).toBeVisible();
  await expect(page.locator(".session-item.active .s-mode-ico")).toHaveCount(0);

  // Cancel must not trap the app on the untyped session.
  await page.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toHaveCount(0);
  await page
    .locator(".session-item")
    .filter({ hasText: "Alpha planning" })
    .first()
    .click();
  await expect(dialog).toBeVisible();

  await page.locator('[data-mode-choice="native"]').click();
  await page.getByRole("button", { name: "锁定模式" }).click();
  await expect(page.locator(".session-item.active .s-mode-ico.native")).toBeVisible();
  await expect(page.locator(".native-host.active .pty-panel")).toBeVisible();

  await page.reload();
  await expect(page.getByText("Alpha planning").first()).toBeVisible();
  await expect(page.locator(".session-item.active .s-mode-ico.native")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("creates a structured session without launching a terminal", async ({ page }) => {
  await page.locator(".sidebar-heading .icon-btn.accent").click();
  await expect(page.getByRole("dialog")).toContainText("新建会话");
  await page.getByPlaceholder("/Users/you/project").fill("/tmp/alpha");
  await page.getByPlaceholder("留空则由 Claude 自动生成").fill("Structured draft");
  await page.locator('[data-new-session-mode="structured"]').click();
  await page.getByRole("button", { name: "创建会话" }).click();

  await expect(page.locator(".tab.active .tab-title")).toContainText("Structured draft");
  await expect(page.locator(".session-item.active .s-mode-ico.structured")).toBeVisible();
  await expect(page.locator("#composerInput")).toBeVisible();
  await expect(page.locator(".native-host.active")).toHaveCount(0);

  const composer = page.locator("#composerInput");
  await composer.fill("First structured prompt");
  await composer.press("Enter");
  await expect(page.getByText("Mock response")).toBeVisible();
});

test("creates an embedded native session", async ({ page }) => {
  await page.locator(".sidebar-heading .icon-btn.accent").click();
  await page.getByPlaceholder("/Users/you/project").fill("/tmp/alpha");
  await page.getByPlaceholder("留空则由 Claude 自动生成").fill("Native draft");
  await page.locator('[data-new-session-mode="native"]').click();
  await page.getByRole("button", { name: "创建会话" }).click();

  await expect(page.locator(".tab.active .tab-title")).toContainText("Native draft");
  await expect(page.locator(".session-item.active .s-mode-ico.native")).toBeVisible();
  await expect(page.locator(".native-host.active .pty-panel")).toBeVisible();
  await expect(page.locator("#composerInput")).toHaveCount(0);
});


test("project run defaults feed the composer and new-session dialog", async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem(
      "cs-desktop-project-run-configs",
      JSON.stringify({
        alpha: {
          model: "claude-opus-5-5",
          permissionMode: "plan",
          sessionMode: "native",
          effort: "high",
          thinking: "8192",
        },
      }),
    );
  });
  await page.reload();
  await expect(page.getByText("Alpha planning").first()).toBeVisible();
  await expect(page.locator(".composer-select").first()).toHaveValue(
    "claude-opus-5-5",
  );
  await expect(page.locator(".composer-select").nth(1)).toHaveValue("plan");
  await expect(page.locator(".plan-mode-hint")).toBeVisible();
  await page.locator(".sidebar-heading-actions .icon-btn.accent").click();
  await expect(page.locator('[data-new-session-mode="native"]')).toHaveClass(
    /active/,
  );
  await expect(page.locator(".modal select").last()).toHaveValue(
    "claude-opus-5-5",
  );
});

test("prompt templates can be managed and inserted with variables", async ({ page }) => {
  await page.locator('[data-view="settings"]').click();
  await page.locator(".set-nav button").filter({ hasText: "提示词库" }).click();
  await page.getByRole("button", { name: "新建模板" }).click();
  await page.locator(".prompt-template-form input").fill("代码审查");
  await page
    .locator(".prompt-template-form textarea")
    .fill("请审查 {{project}} 的当前改动。");
  await page.getByRole("button", { name: "保存模板" }).click();
  await expect(page.locator(".prompt-template-item")).toContainText("代码审查");

  await page.locator('[data-view="sessions"]').click();
  await page.locator('.composer-right button[title="使用模板"]').click();
  await page.locator(".prompt-picker-item").filter({ hasText: "代码审查" }).click();
  await expect(page.locator("#composerInput")).toHaveValue(
    "请审查 alpha 的当前改动。",
  );
});

test("compares two selected branch nodes", async ({ page }) => {
  await clickSessionAction(page, "分叉");
  await clickSessionAction(page, "分支树");
  const toggles = page.locator(".branch-compare-toggle");
  await expect(toggles).toHaveCount(2);
  await toggles.nth(0).click();
  await toggles.nth(1).click();
  await page.getByRole("button", { name: "对比", exact: true }).click();
  await expect(page.locator(".compare-grid")).toBeVisible();
  await expect(page.locator(".compare-pane")).toHaveCount(2);
  await expect(page.locator(".branch-compare-meta")).toContainText("共同前缀");
});
