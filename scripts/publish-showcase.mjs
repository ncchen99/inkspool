// Publish rendered showcase records (Phase 17 §2.2) into public/showcase/<slug>/:
//   node scripts/publish-showcase.mjs <slug> [<slug> …]
// Reads benchmarks/showcase/<slug>/record.html (gitignored render output), then:
//  - fills in the source's real date where the record says "未提供"
//  - re-encodes inlined photos as WebP (sharp) to keep each page light
//  - adds a quiet floating bar (back to Inkspool · make your own · source video)
//  - writes index.html + cover.webp (the record's own first screen, 600×800)
// No audio or video is ever read or written here; sources stay in /tmp.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import sharp from "sharp";

const META = {
  naval: { date: "2026-07-03", source: "https://youtu.be/6m-ZZBCiiEE" },
  "threshold-happiness": { date: "2025-09-27", source: "https://www.youtube.com/watch?v=islq4j6ijeo" },
  "inner-wealth": { date: "2024-01-27", source: "https://www.youtube.com/watch?v=I0yK93XlfVU" },
  "ai-capital": { date: "2026-07-01", source: "https://youtu.be/OcKl98ZQbMQ" },
  // uploaded 2026-12-06 20:45 PT; the episode never states when it was recorded
  "ryo-lu": { date: "2026-12-07", source: "https://www.youtube.com/watch?v=L-bVNuS1x2k" },
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "showcase-"));
async function toWebp(mime, b64) {
  const w = await sharp(Buffer.from(b64, "base64")).resize({ width: 1280, withoutEnlargement: true }).webp({ quality: 72 }).toBuffer();
  return w.length < b64.length * 0.75 ? `data:image/webp;base64,${w.toString("base64")}` : `data:${mime};base64,${b64}`;
}

const bar = (source) => `<style>.ink-showcase-bar{position:fixed;left:50%;bottom:max(16px,env(safe-area-inset-bottom));transform:translateX(-50%);z-index:50;display:flex;align-items:center;gap:4px;padding:5px;border-radius:999px;background:color-mix(in srgb,var(--paper) 88%,transparent);border:1px solid color-mix(in srgb,var(--ink) 12%,transparent);box-shadow:0 12px 32px -14px rgb(0 0 0/.35);-webkit-backdrop-filter:saturate(1.2) blur(10px);backdrop-filter:saturate(1.2) blur(10px);font:500 13px/1 "Inter","Noto Sans TC",system-ui,sans-serif;white-space:nowrap}.ink-showcase-bar a{display:inline-flex;align-items:center;min-height:34px;padding:0 14px;border-radius:999px;color:var(--ink);text-decoration:none}.ink-showcase-bar a:hover{background:color-mix(in srgb,var(--ink) 7%,transparent)}.ink-showcase-bar a.make{background:var(--ink);color:var(--paper)}.ink-showcase-bar a.make:hover{background:var(--ink);opacity:.9}@media (max-width:420px){.ink-showcase-bar .src{display:none}}@media print{.ink-showcase-bar{display:none}}</style>
<nav class="ink-showcase-bar no-print" aria-label="墨軸範例"><a href="/">← 墨軸</a><a class="src" href="${source}" target="_blank" rel="noopener">原始影片</a><a class="make" href="/">做一份自己的 →</a></nav>`;

const browser = await chromium.launch();
for (const slug of process.argv.slice(2)) {
  const meta = META[slug];
  if (!meta) throw new Error(`unknown slug ${slug}`);
  let html = readFileSync(`benchmarks/showcase/${slug}/record.html`, "utf8");
  html = html
    .replace(/日期：（?未提供）?/g, `日期：${meta.date}`)
    .replace(/錄製日期未載明/g, `上架日期 ${meta.date}`)
    .replace(/(<meta property="article:published_time" content=")[^"]*/, `$1${meta.date}`)
    .replace("</body>", `${bar(meta.source)}\n</body>`);
  const imgs = [...html.matchAll(/data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)/g)];
  for (const m of imgs) html = html.replace(m[0], await toWebp(m[1], m[2]));
  const dir = `public/showcase/${slug}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/index.html`, html);
  const page = await browser.newPage({ viewport: { width: 900, height: 1200 }, colorScheme: "light", deviceScaleFactor: 1 });
  await page.goto(`file://${path.resolve(dir, "index.html")}`);
  await page.addStyleTag({ content: ".ink-showcase-bar,.ink-toc{display:none!important}" });
  await page.waitForTimeout(1200);
  const png = path.join(tmp, `${slug}.png`);
  await page.screenshot({ path: png });
  await page.close();
  await sharp(png).resize(600, 800).webp({ quality: 80 }).toFile(`${dir}/cover.webp`);
  console.log(`${slug}: ${(html.length / 1024).toFixed(0)} KB html, cover ${(readFileSync(`${dir}/cover.webp`).length / 1024).toFixed(0)} KB`);
}
await browser.close();
