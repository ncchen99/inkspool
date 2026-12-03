import { expect, test } from "@playwright/test";
import { createRecord, noHorizontalOverflow } from "./helpers";

test("375 px: every screen fits without horizontal scrolling", async ({ page }) => {
  await page.goto("/");
  const cols = await page.locator(".wall-col").evaluateAll((els) => els.map((c) => [...new Set([...c.querySelectorAll<HTMLElement>(".wall-doc")].map((d) => d.dataset.slug))]));
  expect(cols).toEqual(page.viewportSize()!.width < 900 ? [["naval", "inner-wealth"], ["ai-capital", "threshold-happiness"]] : [["naval"], ["ai-capital", "inner-wealth"], ["threshold-happiness"]]);
  await noHorizontalOverflow(page);
  for (const slug of ["naval", "threshold-happiness", "inner-wealth", "ai-capital"]) {
    await page.goto(`/showcase/${slug}/`);
    await expect(page.locator("article.ink-record h1")).toBeVisible();
    await noHorizontalOverflow(page);
  }
  await page.goto("/");
  const recordPath = await createRecord(page, { title: "手機版測試：一個相當長的標題確認會正確換行而不會撐破版面" });
  await noHorizontalOverflow(page);
  await page.goto(recordPath);
  await expect(page.getByTestId("mode-edit")).toBeVisible();
  await noHorizontalOverflow(page);
  await page.getByTestId("ai-toggle").click();
  await expect(page.getByTestId("ai-panel")).toBeVisible();
  await noHorizontalOverflow(page);
  for (const path of ["/library", "/login", "/wallet", "/no-such-page"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await noHorizontalOverflow(page);
  }
});
