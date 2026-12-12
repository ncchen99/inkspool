import { expect, test } from "@playwright/test";
import { wavFile } from "./helpers";

/** Free generation + voluntary tipping: full unlocked record immediately, one-click tip via NewebPay. */
test("free generation → full record unlocked → one-click voluntary tip → thank-you state", async ({ page }) => {
  await page.goto("/");
  await page.setInputFiles('[data-testid="file-input"]', wavFile(3));
  await expect(page.locator(".file-row.is-done")).toHaveCount(1, { timeout: 60_000 });
  await page.getByTestId("start-job").click();
  await page.waitForURL(/\/jobs\//);
  await expect(page.getByTestId("open-record")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("tip-strip")).toBeVisible();
  await expect(page.getByTestId("tip-cost")).toContainText("NT$");
  await page.getByTestId("open-record").click();
  await page.waitForURL(/\/records\//);

  // full record is unlocked right away: download works, no paywall
  await expect(page.getByTestId("download-menu")).toBeVisible();
  const id = new URL(page.url()).pathname.split("/").pop()!;
  expect((await page.request.get(`/api/records/${id}/download.html`)).status()).toBe(200);

  // subtle tip bar shows actual cost and one-click NT$20 checkout
  await expect(page.getByTestId("tip-strip")).toBeVisible();
  await page.getByTestId("tip-cost").click();
  await expect(page.locator(".receipt")).toContainText("這份紀錄免費生成");
  await page.keyboard.press("Escape");

  await page.getByTestId("tip-20").click();
  await page.waitForURL(/\/dev\/(checkout|newebpay)\//);
  await expect(page.getByTestId("mock-amount")).toContainText("20");
  await page.getByTestId("mock-pay").click();
  await page.waitForURL(new RegExp(`/records/${id}`));
  await expect(page.getByTestId("tip-thanks")).toContainText("NT$20");

  // custom tip amount accumulates on top of existing tips
  await page.getByTestId("tip-again").click();
  await page.getByTestId("tip-custom-open").click();
  await page.getByTestId("tip-custom-input").fill("35");
  await page.getByTestId("tip-custom-submit").click();
  await page.waitForURL(/\/dev\/(checkout|newebpay)\//);
  await expect(page.getByTestId("mock-amount")).toContainText("35");
  await page.getByTestId("mock-pay").click();
  await page.waitForURL(new RegExp(`/records/${id}`));
  await expect(page.getByTestId("tip-thanks")).toContainText("NT$55");
});
