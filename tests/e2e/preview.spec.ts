import { expect, test } from "@playwright/test";
import { wavFile } from "./helpers";

/** Phase 9B §3: generate first, pay after — truncated preview, gated actions, then unlock. */
test("preview: free truncated record → unlock bar → pay → full record", async ({ page, context }) => {
  // a fresh client IP, so the one-preview-per-IP-per-day guard does not carry over between runs
  const ip = `10.${(Date.now() >> 16) & 255}.${(Date.now() >> 8) & 255}.${Date.now() & 255}`;
  await context.setExtraHTTPHeaders({ "cf-connecting-ip": ip });
  await page.goto("/");
  await page.setInputFiles('[data-testid="file-input"]', wavFile(3));
  await expect(page.locator(".file-row.is-done")).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByTestId("pay-preview")).toBeVisible();
  await page.getByTestId("pay-preview").click();
  await page.getByTestId("start-job").click();
  await page.waitForURL(/\/jobs\//);
  await expect(page.getByTestId("open-record")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("open-record").click();
  await page.waitForURL(/\/records\//);

  await expect(page.getByTestId("preview-chip")).toBeVisible();
  await expect(page.getByTestId("unlock-bar")).toBeVisible();
  await expect(page.getByTestId("download-menu")).toHaveCount(0);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  expect((await page.request.get(`/api/records/${id}/download.html`)).status()).toBe(402);

  await page.getByTestId("unlock-btn").click();
  await page.waitForURL(/\/dev\/(checkout|newebpay)\//);
  await page.getByTestId("mock-pay").click();
  await page.waitForURL(/\/records\/.*unlocked=1/);
  await expect(page.getByTestId("unlock-bar")).toHaveCount(0);
  await expect(page.getByTestId("download-menu")).toBeVisible();
  expect((await page.request.get(`/api/records/${id}/download.html`)).status()).toBe(200);
});
