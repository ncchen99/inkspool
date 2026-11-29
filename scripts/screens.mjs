// Visual QA: drives the mock app and captures screenshots. Usage: node scripts/screens.mjs [outDir]
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
import path from "node:path";

const out = process.argv[2] ?? "/tmp/ink-shots";
const base = process.env.BASE_URL ?? "http://localhost:5173";
function wav(seconds, rate = 8000) {
  const dataLen = Math.round(seconds * rate) * 2;
  const b = Buffer.alloc(44 + dataLen);
  b.write("RIFF", 0); b.writeUInt32LE(36 + dataLen, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(dataLen, 40);
  return b;
}
const wavPath = path.join(out, "meeting.wav");
writeFileSync(wavPath, wav(3));

const browser = await chromium.launch();
const overflow = async (page, name) => {
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  console.log(`${name}: scrollWidth=${w[0]} innerWidth=${w[1]}${w[0] > w[1] ? "  ← OVERFLOW" : ""}`);
};
for (const [label, viewport] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 375, height: 812 }]]) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  await page.goto(base + "/");
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}/${label}-1-home.png`, fullPage: true });
  await overflow(page, `${label} home`);
  await page.setInputFiles('[data-testid="file-input"]', wavPath);
  await page.waitForSelector(".file-row.is-done", { timeout: 15000 });
  await page.getByText("更多選項").click();
  await page.getByText("活動資訊（選填，填了會更準）").click();
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${out}/${label}-2-workspace.png`, fullPage: true });
  await overflow(page, `${label} workspace`);
  await page.click('[data-testid="start-job"]');
  await page.waitForURL(/\/dev\/checkout\//);
  await page.screenshot({ path: `${out}/${label}-3-checkout.png` });
  await page.click('[data-testid="mock-pay"]');
  await page.waitForURL(/\/jobs\//);
  await page.waitForSelector('[data-testid="open-record"]', { timeout: 20000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/${label}-4-job.png`, fullPage: true });
  await overflow(page, `${label} job`);
  await page.click('[data-testid="open-record"]');
  await page.waitForSelector('[data-testid="record-frame"]');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}/${label}-5-record.png` });
  await overflow(page, `${label} record`);
  await page.click('[data-testid="share-btn"]');
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${out}/${label}-6-share.png` });
  await page.keyboard.press("Escape");
  await page.goto(base + "/library");
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}/${label}-7-library.png`, fullPage: true });
  await overflow(page, `${label} library`);
  await page.goto(base + "/login");
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/${label}-8-login.png` });
  await ctx.close();
}
await browser.close();
