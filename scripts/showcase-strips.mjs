// Full-length document strips for the home page wall (Phase 20 §4): each published record in
// public/showcase/<slug>/index.html, rendered top to bottom at its desktop reading layout and cut into
// consecutive WebP tiles (WebP stops at 16,383 px; tiles also let the page load only what drifts by).
//   node scripts/showcase-strips.mjs   → public/showcase/<slug>/strip-NN.webp + src/content/showcaseStrips.json
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

const SLUGS = ["naval", "threshold-happiness", "inner-wealth", "ai-capital", "ryo-lu"];
const CSS_W = 820; // prose 760 + breathing room: the record's own desktop rhythm, no side TOC
const TILE_CSS = 1640; // an even number of output pixels per tile
const OUT_W = 576; // ≈ 1.7× a 346px desktop column, 3.4× a 170px phone column
const browser = await chromium.launch();
const out = {};
let bytes = 0;
for (const slug of SLUGS) {
  const p = await browser.newPage({ viewport: { width: CSS_W, height: TILE_CSS }, colorScheme: "light", deviceScaleFactor: 2, reducedMotion: "reduce" });
  await p.goto(`file://${path.resolve(`public/showcase/${slug}/index.html`)}`);
  await p.addStyleTag({ content: ".ink-showcase-bar,.ink-toc{display:none!important}html{scrollbar-width:none}" });
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(1200);
  const total = await p.evaluate(() => document.documentElement.scrollHeight);
  const tiles = [];
  for (let y = 0, i = 0; y < total; y += TILE_CSS, i++) {
    const h = Math.min(TILE_CSS, total - y);
    await p.evaluate((top) => scrollTo(0, top), y);
    const at = await p.evaluate(() => scrollY); // the last tile cannot scroll all the way
    const png = await p.screenshot({ clip: { x: 0, y: y - at, width: CSS_W, height: h } });
    const name = `strip-${String(i).padStart(2, "0")}`;
    const info = await sharp(png).resize({ width: OUT_W }).webp({ quality: 56, effort: 6 }).toFile(`public/showcase/${slug}/${name}.webp`);
    bytes += info.size;
    tiles.push(info.height);
  }
  out[slug] = { w: OUT_W, tiles };
  console.log(slug, `${total}px →`, tiles.length, "tiles,", tiles.reduce((a, b) => a + b, 0), "px tall");
  await p.close();
}
await browser.close();
console.log("total", (bytes / 1024).toFixed(0), "KB");
writeFileSync("src/content/showcaseStrips.json", `${JSON.stringify(out, null, 2)}\n`);
