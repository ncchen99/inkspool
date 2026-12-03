import { expect, type Page } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";

export function wavFile(seconds = 3, rate = 16000): string {
  const dataLen = Math.round(seconds * rate) * 2;
  const b = Buffer.alloc(44 + dataLen);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + dataLen, 4);
  b.write("WAVE", 8);
  b.write("fmt ", 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(dataLen, 40);
  // quiet 220 Hz tone with a little noise so it is "speech-like" enough for diagnostics
  for (let i = 0; i < dataLen / 2; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / rate) * 900 + (Math.random() - 0.5) * 60), 44 + i * 2);
  const dir = path.join(os.tmpdir(), "inkspool-e2e");
  mkdirSync(dir, { recursive: true });
  const p = path.join(dir, `meeting-${seconds}s.wav`);
  writeFileSync(p, b);
  return p;
}

/** Pick "pay now" explicitly: the free preview is the default while this browser/IP is eligible. */
export async function choosePayNow(page: Page): Promise<void> {
  const radio = page.getByTestId("pay-checkout");
  if (await radio.count()) await radio.click();
}

/** Guest flow: upload → pay (mock checkout) → wait for the record. Returns the record URL path. */
export async function createRecord(page: Page, opts: { title?: string; file?: string } = {}): Promise<string> {
  await page.goto("/");
  await page.setInputFiles('[data-testid="file-input"]', opts.file ?? wavFile(3));
  await expect(page.locator(".file-row.is-done")).toHaveCount(1, { timeout: 60_000 });
  if (opts.title) {
    // Phase 17: no event form — the one optional instruction line carries names and focus
    await page.getByTestId("studio-note").fill(opts.title);
  }
  await expect(page.getByTestId("start-job")).toBeEnabled({ timeout: 30_000 });
  await choosePayNow(page);
  await page.getByTestId("start-job").click();
  await page.waitForURL(/\/dev\/(checkout|newebpay)\//);
  await page.getByTestId("mock-pay").click();
  await page.waitForURL(/\/jobs\//);
  await expect(page.getByTestId("open-record")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("stage-delete")).toHaveClass(/is-done/);
  await page.getByTestId("open-record").click();
  await page.waitForURL(/\/records\//);
  return new URL(page.url()).pathname;
}

export async function noHorizontalOverflow(page: Page) {
  const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(sw, "page must not scroll horizontally").toBeLessThanOrEqual(iw);
}
