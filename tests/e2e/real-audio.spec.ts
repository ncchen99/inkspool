import { expect, test } from "@playwright/test";
import { existsSync } from "node:fs";
import { choosePayNow } from "./helpers";

/**
 * Real phone recording through the browser pipeline: Web Audio decode → shared DSP in a Web Worker
 * (diagnostics, hum removal, noise-floor attenuation, leveler, −16 dBFS normalisation, 16 kHz mono)
 * → streamed multipart upload → server re-sniff + duration parse → mock transcription → record.
 * Set INKSPOOL_REAL_AUDIO to override the default path; skipped when the file is absent (CI).
 */
const REAL = process.env.INKSPOOL_REAL_AUDIO ?? "/Users/ncchen/Downloads/10月16日 下午1-25.m4a";

test.skip(!existsSync(REAL), `real recording not found at ${REAL}`);

test("real m4a: audio conditioning → upload → full flow", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/");
  await page.setInputFiles('[data-testid="file-input"]', REAL);
  const health = page.getByTestId("audio-health");
  await expect(health).toBeVisible({ timeout: 120_000 });
  const healthText = (await health.textContent()) ?? "";
  console.log(`Audio Health badge: ${healthText}`);
  await expect(page.locator(".file-row.is-done")).toHaveCount(1, { timeout: 240_000 });
  const row = page.locator(".file-row.is-done");
  const name = (await row.locator(".file-name").textContent()) ?? "";
  console.log(`Uploaded as: ${name}`);
  // server-parsed duration ≈ 19:04 whether the enhanced WAV or the original was uploaded
  await expect(row.locator(".file-meta")).toContainText(/19:0[3-5]/);
  if (/人聲增強/.test(name)) expect(healthText).not.toMatch(/無法解碼|原檔/);

  await expect(page.getByTestId("start-job")).toBeEnabled({ timeout: 30_000 });
  await choosePayNow(page);
  await page.getByTestId("start-job").click();
  await page.waitForURL(/\/dev\/(checkout|newebpay)\//);
  await page.getByTestId("mock-pay").click();
  await page.waitForURL(/\/jobs\//);
  await expect(page.getByTestId("open-record")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("stage-delete")).toHaveClass(/is-done/);
  await page.getByTestId("open-record").click();
  await expect(page.frameLocator('[data-testid="record-frame"]').locator("article.ink-record h1")).toBeVisible();
});
