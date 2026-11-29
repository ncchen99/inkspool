// Renders brand rasters (icons + default OG card) from design/*.svg|html with headless Chromium.
// Usage: node scripts/render-brand-assets.mjs
import { chromium } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

const icon = await readFile(path.join(root, "design/icon-master.svg"), "utf8");
for (const [name, size] of [["icon-512.png", 512], ["icon-192.png", 192], ["apple-touch-icon.png", 180], ["icon-32.png", 32]]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${icon}`);
  await page.screenshot({ path: path.join(root, "public", name), omitBackground: false });
}

await page.setViewportSize({ width: 1200, height: 630 });
await page.goto(pathToFileURL(path.join(root, "design/og-default.html")).href);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(root, "public/og-default.png") });
await browser.close();
await writeFile(path.join(root, "public/.brand-rendered"), new Date().toISOString() + "\n");
console.log("brand assets rendered");
