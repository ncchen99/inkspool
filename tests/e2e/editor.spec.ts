import { expect, test } from "@playwright/test";
import { createRecord } from "./helpers";

test("inline editing: typo fix, bold + highlight via bubble, persistence, AI revision, cost receipt, undo", async ({ page }) => {
  const recordPath = await createRecord(page, { title: "編輯器 E2E" });
  await page.getByTestId("mode-edit").click();
  const frame = page.frameLocator('[data-testid="editor-frame"]');
  const para = frame.locator("article.ink-record p[data-block-id]").first();
  await expect(para).toBeVisible();

  // 1) fix a "typo" directly: type at the end of the first paragraph
  await para.click();
  await page.keyboard.press("End");
  await page.keyboard.type("（已校對）");
  await expect(page.getByTestId("save-status")).toHaveText("已自動儲存", { timeout: 15_000 });

  // 2) select the inserted text and apply bold + highlight from the floating bubble
  await para.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Text | null = null;
    while (walker.nextNode()) if ((walker.currentNode.textContent ?? "").includes("已校對")) node = walker.currentNode as Text;
    const i = node!.textContent!.indexOf("已校對");
    const r = document.createRange();
    r.setStart(node!, i);
    r.setEnd(node!, i + 3);
    const s = document.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  });
  await expect(page.getByTestId("bubble")).toBeVisible();
  await page.getByTestId("bubble-bold").click();
  await page.getByTestId("bubble-color").click();
  await page.getByTestId("swatch-highlight").first().click();
  await expect(page.getByTestId("save-status")).toHaveText("已自動儲存", { timeout: 15_000 });

  // 3) reload → persisted (bold + highlight survive sanitisation)
  await page.goto(recordPath);
  await page.getByTestId("mode-edit").click();
  const after = page.frameLocator('[data-testid="editor-frame"]').locator("article.ink-record p[data-block-id]").first();
  await expect(after).toContainText("已校對");
  const html = await after.innerHTML();
  expect(html).toMatch(/<(b|strong)>[^<]*已校對|已校對[^<]*<\/(b|strong)>|<(b|strong)[^>]*>.*已校對/);
  expect(html).toMatch(/background-color/);

  // 4) select a paragraph → 請 AI 修改 → instruction → DOM updates, chat + cost receipt
  const target = page.frameLocator('[data-testid="editor-frame"]').locator("article.ink-record p[data-block-id]").nth(1);
  const before = await target.textContent();
  await target.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    const s = document.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  });
  await page.getByTestId("bubble-ai").click();
  await expect(page.getByTestId("ai-panel")).toBeVisible();
  await page.getByTestId("ai-input").fill("精簡這段文字");
  await page.getByTestId("ai-send").click();
  await expect(page.getByTestId("ai-cost").last()).toContainText("US$", { timeout: 30_000 });
  const revised = page.frameLocator('[data-testid="editor-frame"]').locator("article.ink-record").getByText("已依指示修改：精簡這段文字");
  await expect(revised).toBeVisible({ timeout: 15_000 });

  // 5) one-click undo restores the previous text
  await page.getByTestId("ai-undo").last().click();
  await expect(page.frameLocator('[data-testid="editor-frame"]').locator("article.ink-record").getByText("已依指示修改")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.frameLocator('[data-testid="editor-frame"]').locator("article.ink-record")).toContainText((before ?? "").slice(0, 8));

  // 6) version history lists AI + restore versions
  await page.getByTestId("history-btn").click();
  await expect(page.getByTestId("history-list")).toContainText("AI");
  await expect(page.getByTestId("history-list")).toContainText("還原");
});
