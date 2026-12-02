// Section thumbnails for the home page wall (Phase 19 §2): crops of the four published records in
// public/showcase/<slug>/, captured at phone reading width so text stays legible in a narrow column.
//   node scripts/showcase-slices.mjs      → public/showcase/<slug>/<name>.webp + src/content/showcaseSlices.json
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

// [name, selector, index]; "cover" is the first screen
const SLICES = {
  naval: [["cover"], ["chart", ".ink-record figure.chart", 0], ["photo", ".ink-record figure.wide", 0], ["quote", ".ink-record blockquote.pull", 0], ["chart2", ".ink-record figure.chart.wide", 0]],
  "threshold-happiness": [["cover"], ["quote", ".ink-record blockquote.cut-quote", 0], ["photo", ".ink-record figure.studio", 0], ["chart", ".ink-record figure.cut-fig", 0], ["tldr", ".ink-record .tldr", 0]],
  "inner-wealth": [["cover"], ["chart", ".ink-record figure.alloc", 0], ["photo", ".ink-record figure.ep-cover", 0], ["chart2", ".ink-record figure.chart", 0], ["quote", ".ink-record blockquote", 13]],
  "ai-capital": [["cover"], ["chart", ".ink-record figure.chart", 0], ["map", ".ink-record figure.wide:not(:has(img))", 0], ["quote", ".ink-record blockquote.pull", 0], ["photo", ".ink-record figure.bleed", 0]],
};
const W = 560;
const PAD = 28;
const MAX_H = 780;
const browser = await chromium.launch();
const out = {};
for (const [slug, slices] of Object.entries(SLICES)) {
  const p = await browser.newPage({ viewport: { width: W, height: 747 }, colorScheme: "light", deviceScaleFactor: 2, reducedMotion: "reduce" });
  await p.goto(`file://${path.resolve(`public/showcase/${slug}/index.html`)}`);
  await p.addStyleTag({ content: ".ink-showcase-bar,.ink-toc{display:none!important}" });
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(1000);
  out[slug] = [];
  for (const [name, sel, nth] of slices) {
    let clip = { x: 0, y: 0, width: W, height: 747 };
    if (sel) {
      const el = p.locator(sel).nth(nth);
      await el.scrollIntoViewIfNeeded();
      const b = await el.evaluate((e) => ({ top: e.getBoundingClientRect().top + scrollY, height: e.getBoundingClientRect().height }));
      clip = { x: 0, y: Math.max(0, b.top - PAD), width: W, height: Math.min(MAX_H, b.height + PAD * 2) };
    }
    const png = await p.screenshot({ fullPage: true, clip });
    const info = await sharp(png).resize({ width: 720 }).webp({ quality: 80 }).toFile(`public/showcase/${slug}/${name}.webp`);
    out[slug].push({ name, w: info.width, h: info.height });
    console.log(slug, name, `${info.width}×${info.height}`, `${(info.size / 1024).toFixed(0)} KB`);
  }
  await p.close();
}
await browser.close();
writeFileSync("src/content/showcaseSlices.json", `${JSON.stringify(out, null, 2)}\n`);
