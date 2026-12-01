// Captures the README screenshots into docs/screenshots/ against a mock-mode dev server.
// Usage: INKSPOOL_MOCK_EXTERNAL=1 npx vite dev --port 5173 &  node scripts/readme-shots.mjs
// Each PNG is converted to WebP (1600 px wide, quality 82) and the PNG removed.
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import sharp from "sharp";

const base = process.env.BASE ?? "http://localhost:5173";
const out = "docs/screenshots";
const FX = "tests/fixtures/pm";
mkdirSync(out, { recursive: true });

function wav(seconds = 4, rate = 16000) {
  const n = seconds * rate * 2;
  const b = Buffer.alloc(44 + n);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n, 40);
  for (let i = 0; i < n / 2; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / rate) * 900 + (Math.random() - 0.5) * 60), 44 + i * 2);
  return { name: "book-club.wav", mimeType: "audio/wav", buffer: b };
}

const browser = await chromium.launch();
const shoot = async (p, name, opts = {}) => {
  await p.waitForTimeout(opts.wait ?? 600);
  await p.screenshot({ path: `${out}/${name}.png`, ...opts.shot });
  console.log("✓", name);
};

// desktop, zh-TW: home → workspace → job → record → editor + AI drawer → library
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-TW", deviceScaleFactor: 2, extraHTTPHeaders: { "cf-connecting-ip": `10.8.${Date.now() % 250}.${Math.floor(Math.random() * 250)}` } });
  const p = await ctx.newPage();
  await p.goto(base + "/");
  await shoot(p, "home-zh", { wait: 3800 });
  await p.setInputFiles('[data-testid="file-input"]', [wav(), ...[["book-club-deck.pdf", "application/pdf"], ["book-club-notes.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"], ["photo-1.jpg", "image/jpeg"]].map(([name, mimeType]) => ({ name, mimeType, buffer: readFileSync(`${FX}/${name}`) }))]);
  await p.locator(".file-row.is-done").nth(3).waitFor({ timeout: 90_000 });
  await p.getByText("已附上 3 頁").waitFor({ timeout: 60_000 });
  await shoot(p, "studio-zh", { wait: 1200 });
  if (await p.getByTestId("pay-checkout").count()) await p.getByTestId("pay-checkout").click();
  await p.getByTestId("start-job").click();
  await p.waitForURL(/dev\/(checkout|newebpay)\//);
  await p.getByTestId("mock-pay").click();
  await p.getByTestId("open-record").waitFor({ timeout: 90_000 });
  await shoot(p, "job-zh", { wait: 1200 });
  await p.getByTestId("open-record").click();
  await p.waitForSelector('[data-testid="record-frame"]');
  await shoot(p, "record-zh", { wait: 1800 });
  await p.getByTestId("mode-edit").click();
  await p.getByTestId("ai-toggle").click();
  await shoot(p, "editor-ai-zh", { wait: 1800 });
  await p.goto(base + "/library");
  await shoot(p, "library-zh", { wait: 1200 });
  await ctx.close();
}

// desktop, zh-TW: generate-then-pay preview (fresh client IP so the daily preview guard allows it)
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-TW", deviceScaleFactor: 2, extraHTTPHeaders: { "cf-connecting-ip": `10.9.${Date.now() % 250}.${Math.floor(Math.random() * 250)}` } });
  const p = await ctx.newPage();
  await p.goto(base + "/");
  await p.setInputFiles('[data-testid="file-input"]', wav());
  await p.locator(".file-row.is-done").first().waitFor({ timeout: 90_000 });
  await p.getByTestId("pay-preview").click();
  await p.getByTestId("start-job").click();
  await p.getByTestId("open-record").waitFor({ timeout: 90_000 });
  await p.getByTestId("open-record").click();
  await p.waitForSelector('[data-testid="unlock-bar"]');
  await shoot(p, "record-preview-zh", { wait: 2200 });
  await ctx.close();
}

// desktop, zh-TW: public pricing page with the global footer (NewebPay review disclosures)
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-TW", deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await p.goto(base + "/pricing");
  await shoot(p, "pricing-zh", { wait: 1500, shot: { fullPage: true } });
  await ctx.close();
}

// desktop, English + dark
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await p.goto(base + "/");
  await shoot(p, "home-en", { wait: 3800 });
  await ctx.close();
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-TW", colorScheme: "dark", deviceScaleFactor: 2 });
  const d = await dark.newPage();
  await d.goto(base + "/");
  await shoot(d, "home-dark", { wait: 3800 });
  await dark.close();
}

// mobile, zh-TW
{
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: "zh-TW", deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  await p.goto(base + "/");
  await shoot(p, "mobile-home-zh", { wait: 2000 });
  await ctx.close();
}
// Phase 17 showcase records (static, sandboxed): first screen on desktop, and the 3D gallery mid-flip
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-TW", deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  for (const slug of ["naval", "ai-capital", "inner-wealth", "threshold-happiness"]) {
    await p.goto(`${base}/showcase/${slug}/`);
    await shoot(p, `showcase-${slug}`, { wait: 1800 });
  }
  await p.goto(base + "/");
  await p.locator(".gallery-dots button").nth(3).click();
  await shoot(p, "home-gallery-zh", { wait: 1400 });
  await ctx.close();
}
await browser.close();

for (const f of readdirSync(out).filter((f) => f.endsWith(".png"))) {
  await sharp(`${out}/${f}`).resize({ width: 1600, withoutEnlargement: true }).webp({ quality: 82 }).toFile(`${out}/${f.replace(/\.png$/, ".webp")}`);
  unlinkSync(`${out}/${f}`);
}
console.log("converted to WebP");
