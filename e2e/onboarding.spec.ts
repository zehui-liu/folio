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
  // Use the English catalog and start from a clean first-run state.
  await page.addInitScript(() => {
    try {
      if (!sessionStorage.getItem("onboarding-test-ready")) {
        sessionStorage.setItem("onboarding-test-ready", "1");
        localStorage.removeItem("cs-desktop-onboarding-v1");
        localStorage.removeItem("cs-desktop-getting-started-v1");
        localStorage.removeItem("cs-desktop-whats-new-seen");
        localStorage.removeItem("cs-desktop-permission-tip-seen-v1");
        localStorage.setItem(
          "cs-desktop-prefs",
          JSON.stringify({ language: "en" }),
        );
      }
    } catch {
      // ignore storage restrictions in mock
    }
  });
  await page.goto("/");
});

test("first-run wizard steps through environment, modes and tour", async ({
  page,
}) => {
  const guide = page.locator(".onb-card");
  await expect(guide).toBeVisible();
  await expect(guide).toContainText("Your local Claude Code session workspace");
  await expect(guide).toContainText("Step 1 of 4");

  await guide.getByRole("button", { name: "Next" }).click();
  await expect(guide).toContainText("Check your environment");
  await expect(guide.locator(".onb-env-row.ok")).toHaveCount(4);
  await expect(guide).toContainText("Local sessions found");

  await guide.getByRole("button", { name: "Next" }).click();
  await expect(guide).toContainText("Choose how each session runs");
  await expect(guide.locator(".onb-mode-card")).toHaveCount(2);

  await guide.getByRole("button", { name: "Next" }).click();
  await expect(guide).toContainText("You're all set");
  await guide.getByRole("button", { name: /Take a quick tour/ }).click();

  await expect(page.locator(".onb-card")).toHaveCount(0);
  const tip = page.locator(".tour-tip");
  await expect(tip).toBeVisible();
  await expect(tip).toContainText("Sessions live here");
  await tip.getByRole("button", { name: "Next" }).click();
  await expect(tip).toContainText("Start something new");
  await tip.getByRole("button", { name: "Next" }).click();
  await expect(tip).toContainText("Search from the keyboard");
  await tip.getByRole("button", { name: "Next" }).click();
  await expect(tip).toContainText("Settings and help");
  await tip.getByRole("button", { name: "Done" }).click();
  await expect(tip).toHaveCount(0);

  const stored = await page.evaluate(() =>
    Boolean(localStorage.getItem("cs-desktop-onboarding-v1")),
  );
  expect(stored).toBe(true);
  const checklist = page.locator("[data-guide-card]");
  await expect(checklist).toBeVisible();
});

test("wizard can be skipped with Escape and replayed from settings", async ({
  page,
}) => {
  const guide = page.locator(".onb-card");
  await expect(guide).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(guide).toHaveCount(0);
  await expect(page.locator("[data-guide-card]")).toBeVisible();

  await page.reload();
  await expect(page.locator(".onb-card")).toHaveCount(0);
  await expect(page.locator("[data-guide-card]")).toBeVisible();

  await page.locator('.rail-btn[data-view="settings"]').click();
  await page.getByRole("button", { name: "Replay", exact: true }).click();
  await expect(page.locator(".onb-card")).toBeVisible();
});

test("getting-started checklist persists progress and can be dismissed", async ({
  page,
}) => {
  await page.keyboard.press("Escape");
  const checklist = page.locator("[data-guide-card]");
  await expect(checklist).toBeVisible();
  await expect(checklist).toContainText("Getting started");

  await page.locator('.gs-item[data-guide-item="search"]').click();
  await page.locator("#searchInput").fill("alpha");
  await expect(checklist.locator(".gs-item.done")).not.toHaveCount(0);
  const doneCount = await checklist.locator(".gs-item.done").count();
  expect(doneCount).toBeGreaterThanOrEqual(1);

  await checklist.locator(".gs-dismiss").click();
  await expect(checklist).toHaveCount(0);
  await page.reload();
  await expect(page.locator("[data-guide-card]")).toHaveCount(0);
});

test("mode help link opens the help center over the new-session dialog", async ({
  page,
}) => {
  await page.keyboard.press("Escape");
  await page.locator("#tabAdd").click();
  const dialog = page.locator(".modal").filter({ hasText: "New session" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: /Compare modes/ }).click();
  await expect(page.locator(".help-panel")).toBeVisible();
  await expect(page.locator(".help-panel")).toContainText("Session modes");
  await page.keyboard.press("Escape");
  await expect(page.locator(".help-panel")).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

test("mode guide opens above onboarding and returns to the wizard", async ({
  page,
}) => {
  const guide = page.locator(".onb-card");
  await guide.getByRole("button", { name: "Next" }).click();
  await guide.getByRole("button", { name: "Next" }).click();
  await expect(guide).toContainText("Choose how each session runs");
  await guide.getByRole("button", { name: "Open mode guide" }).click();
  await expect(page.locator(".help-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".help-panel")).toHaveCount(0);
  await expect(guide).toBeVisible();
  await expect(guide).toContainText("Choose how each session runs");
});

test("version notice appears once per app version", async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("whatsnew-test-ready")) {
      sessionStorage.setItem("whatsnew-test-ready", "1");
      localStorage.setItem(
        "cs-desktop-onboarding-v1",
        JSON.stringify({ version: "0.1.0", completedAt: 1 }),
      );
      localStorage.setItem("cs-desktop-whats-new-seen", "0.0.1");
    }
  });
  await page.reload();
  const notice = page.locator(".whatsnew-card");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("What's new in Folio");
  await notice.getByRole("button", { name: "Got it" }).click();
  await expect(notice).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      localStorage.getItem("cs-desktop-whats-new-seen"),
    ),
  ).toBe("0.1.0");
  await page.reload();
  await expect(page.locator(".whatsnew-card")).toHaveCount(0);
});
