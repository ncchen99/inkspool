// Rebuild a rendered record's standalone HTML from its saved raw.json (Claude's raw output) with the
// current sanitizer / CSS / standalone code — no model calls. Used after renderer fixes.
//   npx esbuild scripts/rebuild-record.ts --bundle --platform=node --format=esm --outfile=/tmp/rebuild-record.mjs
//   node /tmp/rebuild-record.mjs --dir benchmarks/x [--photos <dir>]
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sanitizeHtml } from "../worker/lib/generation/sanitize";
import { appendToArticle, transcriptDetails } from "../worker/lib/generation/transcriptHtml";
import { buildStandaloneHtml } from "../worker/lib/generation/standalone";
import { assignBlockIds } from "../worker/lib/editor/blocks";
import type { Transcript } from "../worker/lib/stt/types";
import type { DiscrepancyReport } from "../worker/lib/crossref/reconcile";

const args = process.argv.slice(2);
const arg = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);
const dir = arg("dir")!;
const raw = JSON.parse(readFileSync(path.join(dir, "raw.json"), "utf8")) as { meta: { title: string; summary: string; ogDescription?: string }; style: string; article: string };
const t = JSON.parse(readFileSync(path.join(dir, "transcript.json"), "utf8")) as { primary: Transcript };
const report = JSON.parse(readFileSync(path.join(dir, "report.json"), "utf8")) as DiscrepancyReport;
const assets: Record<string, string> = {};
const photoDir = arg("photos");
if (photoDir) {
  readdirSync(photoDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort().forEach((f, i) => {
    const mime = /\.png$/i.test(f) ? "image/png" : /\.webp$/i.test(f) ? "image/webp" : "image/jpeg";
    assets[`photo${i + 1}`] = `data:${mime};base64,${readFileSync(path.join(photoDir, f)).toString("base64")}`;
  });
}
let article = sanitizeHtml(raw.article);
article = appendToArticle(article, transcriptDetails(t.primary.segments, new Map(), report, "zh-Hant"));
article = assignBlockIds(article);
const date = /<meta property="article:published_time" content="([^"]+)">/.exec(readFileSync(path.join(dir, "record.html"), "utf8"))?.[1] ?? null;
writeFileSync(path.join(dir, "record.html"), buildStandaloneHtml({ title: raw.meta.title, description: raw.meta.ogDescription || raw.meta.summary, lang: "zh-Hant", articleHtml: article, extraCss: raw.style, assets, publishedDate: date }));
console.log(`rebuilt ${dir}/record.html`);
