import { escapeHtml } from "../security/escape";
import { FONT_STYLESHEET, RECORD_BASE_CSS, moodCss } from "./recordCss";
import { cleanCss } from "./sanitize";

export interface StandaloneInput {
  title: string;
  description: string;
  lang: string;
  articleHtml: string;
  extraCss?: string;
  /** asset id → data URI */
  assets?: Record<string, string>;
  canonicalUrl?: string | null;
  ogImageUrl?: string | null;
  ogImageAlt?: string;
  publishedDate?: string | null;
  siteName?: string;
  faviconDataUri?: string | null;
  /** accent for the generated favicon (defaults to Inkspool vermilion) */
  faviconAccent?: string | null;
  /** used for article:published_time when publishedDate is missing (tests pass a fixed value) */
  generatedAt?: Date;
  colophon?: boolean;
  noindex?: boolean;
  /** table of contents for long records (default on; the editor turns it off) */
  toc?: boolean;
}

const TOC_MIN_CHAPTERS = 5;

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k[0] === "#") return String.fromCodePoint(k[1] === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[k]!;
  });
}

/**
 * Phase 12: long records (a 68-minute podcast had 11 chapters and no way to jump) get a generated
 * table of contents from h2[id] + the first timestamp after each heading. Collapsed <details> under
 * the meta line on phones, a sticky rail beside the column on wide screens (CSS in recordCss).
 */
export function buildToc(articleHtml: string): string {
  const items: { id: string; text: string; ts: string | null }[] = [];
  const re = /<h2\b[^>]*\bid="([^"]{1,80})"[^>]*>([\s\S]*?)<\/h2>/g;
  for (const m of articleHtml.matchAll(re)) {
    // decode entities before re-escaping, or "&amp;" in a heading shows as "&amp;amp;" (audit info)
    const text = decodeEntities(m[2]!.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    if (!text) continue;
    // time range: the kicker right above the h2 (Phase 15), else the first timestamp after it
    const before = articleHtml.slice(Math.max(0, m.index! - 300), m.index!);
    // (block ids are added to every <p> before rendering, so allow extra attributes)
    const kicker = /<p\b[^>]*\bclass="ink-kicker"[^>]*>\s*<span\b[^>]*\bclass="ts"[^>]*>\s*(\d{1,2}:\d{2}(?::\d{2})?)[^<]*<\/span>[\s\S]{0,80}?<\/p>\s*$/.exec(before)?.[1];
    const after = articleHtml.slice(m.index! + m[0].length, m.index! + m[0].length + 600);
    const ts = kicker ?? /<span class="ts">\s*(\d{1,2}:\d{2}(?::\d{2})?)/.exec(after)?.[1] ?? null;
    items.push({ id: m[1]!, text, ts });
  }
  if (items.length < TOC_MIN_CHAPTERS) return "";
  const e = escapeHtml;
  const lis = items
    .map((i) => `<li><a href="#${e(i.id)}">${i.ts ? `<span class="ts">${e(i.ts)}</span>` : ""}<span>${e(i.text)}</span></a></li>`)
    .join("");
  return `<nav class="ink-toc no-print" aria-label="章節"><details open><summary>章節（${items.length}）</summary><ol>${lis}</ol></details></nav>`;
}

const TOC_SCRIPT = `<script>(function(){var n=document.querySelector(".ink-toc");if(!n)return;var d=n.querySelector("details");if(matchMedia("(max-width:1279px)").matches)d.removeAttribute("open");var a=[].slice.call(n.querySelectorAll("a"));if(!("IntersectionObserver"in window))return;var io=new IntersectionObserver(function(es){es.forEach(function(x){if(x.isIntersecting)a.forEach(function(l){l.setAttribute("aria-current",l.getAttribute("href")==="#"+x.target.id?"true":"false")})})},{rootMargin:"-15% 0px -75% 0px"});a.forEach(function(l){var t=document.getElementById(l.getAttribute("href").slice(1));if(t)io.observe(t)})})();</script>`;

/** Put the TOC under the title block (after h1 and an immediately following .meta/.lede paragraph). */
export function insertToc(articleHtml: string, toc: string): string {
  if (!toc) return articleHtml;
  const h1 = /<\/h1>/.exec(articleHtml);
  if (!h1) return articleHtml.replace(/(<article\b[^>]*>)/, `$1${toc}`);
  let at = h1.index + h1[0].length;
  const next = /^\s*<p\b[^>]*class="[^"]*\b(?:meta|lede)\b[^"]*"[^>]*>[\s\S]*?<\/p>/.exec(articleHtml.slice(at));
  if (next) at += next[0].length;
  return articleHtml.slice(0, at) + toc + articleHtml.slice(at);
}

/** CSP for the downloaded file itself: no network except fonts, so an offline copy can't phone home. */
export const OFFLINE_META_CSP =
  "default-src 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src data: https://fonts.gstatic.com; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'";

const ASSET_PLACEHOLDER = /\{\{asset:([A-Za-z0-9_-]{1,40})\}\}/g;

/** Replace {{asset:id}} with data URIs; images whose asset is unknown are removed. */
export function inlineAssets(html: string, assets: Record<string, string>): string {
  return html
    .replace(/<img\b[^>]*\{\{asset:([A-Za-z0-9_-]{1,40})\}\}[^>]*>/g, (tag, id: string) => (assets[id] ? tag.replace(ASSET_PLACEHOLDER, assets[id]!) : ""))
    .replace(ASSET_PLACEHOLDER, (_, id: string) => assets[id] ?? "");
}

export function referencedAssets(html: string): string[] {
  return [...new Set([...html.matchAll(ASSET_PLACEHOLDER)].map((m) => m[1]!))];
}

/** Default share card (1200×630) used when a record has no rendered OG image of its own. */
export const DEFAULT_OG_IMAGE = "https://inkspool.app/og-default.png";

/**
 * Phase 15 §1: a bespoke inline SVG favicon for every record, so a downloaded .html or a /s/ page
 * shows a crisp mark in the browser tab. Inkspool's reel (ink disc, three spool holes) with a hub
 * in the record's accent colour. Data URI only: works offline and under the record CSP (img-src data:).
 */
export function recordFavicon(accent?: string | null): string {
  const a = accent && /^#[0-9a-f]{3,8}$/i.test(accent) ? accent : "#D94B2B";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#FAF7F2"/><circle cx="32" cy="32" r="22" fill="#171614"/><circle cx="32" cy="18.5" r="5" fill="#FAF7F2"/><circle cx="43.7" cy="38.8" r="5" fill="#FAF7F2"/><circle cx="20.3" cy="38.8" r="5" fill="#FAF7F2"/><circle cx="32" cy="32" r="5.5" fill="${a}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Accent colour declared in the record's own style (first --vermilion override), if any. */
export function accentFromStyle(css: string | undefined): string | null {
  return /--vermilion\s*:\s*(#[0-9a-fA-F]{3,8})/.exec(css ?? "")?.[1] ?? null;
}

function imageType(url: string): string {
  return /\.png(\?|$)/i.test(url) ? "image/png" : /\.webp(\?|$)/i.test(url) ? "image/webp" : "image/jpeg";
}

export function buildStandaloneHtml(input: StandaloneInput): string {
  const e = escapeHtml;
  const og: string[] = [];
  const title = e(input.title);
  const desc = e(input.description);
  og.push(`<meta property="og:type" content="article">`);
  og.push(`<meta property="og:locale" content="${input.lang.startsWith("en") ? "en_US" : "zh_TW"}">`);
  og.push(`<meta property="og:site_name" content="${e(input.siteName ?? "墨軸 Inkspool")}">`);
  og.push(`<meta property="og:title" content="${title}">`);
  og.push(`<meta property="og:description" content="${desc}">`);
  if (input.canonicalUrl) og.push(`<meta property="og:url" content="${e(input.canonicalUrl)}">`, `<link rel="canonical" href="${e(input.canonicalUrl)}">`);
  const ogImage = input.ogImageUrl || DEFAULT_OG_IMAGE;
  {
    og.push(
      `<meta property="og:image" content="${e(ogImage)}">`,
      `<meta property="og:image:type" content="${imageType(ogImage)}">`,
      `<meta property="og:image:width" content="1200">`,
      `<meta property="og:image:height" content="630">`,
      `<meta property="og:image:alt" content="${e(input.ogImageAlt ?? input.title)}">`,
      `<meta name="twitter:image" content="${e(ogImage)}">`,
    );
  }
  og.push(`<meta property="article:published_time" content="${e(input.publishedDate || (input.generatedAt ?? new Date()).toISOString().slice(0, 10))}">`);
  og.push(`<meta name="twitter:card" content="summary_large_image">`, `<meta name="twitter:title" content="${title}">`, `<meta name="twitter:description" content="${desc}">`);

  const toc = input.toc === false ? "" : buildToc(input.articleHtml);
  const article = insertToc(inlineAssets(input.articleHtml, input.assets ?? {}), toc);
  const colophon = input.colophon === false ? "" : `<footer class="ink-colophon">由 墨軸 Inkspool 排版。這份檔案可以離線保存與分享。</footer>`;
  return `<!doctype html>
<html lang="${e(input.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${OFFLINE_META_CSP}">
<title>${title}</title>
<meta name="description" content="${desc}">
${input.noindex ? '<meta name="robots" content="noindex, nofollow">\n' : ""}<meta name="theme-color" content="#FAF7F2" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#151412" media="(prefers-color-scheme: dark)">
<meta name="generator" content="Inkspool">
<link rel="icon" type="image/svg+xml" href="${e(input.faviconDataUri || recordFavicon(input.faviconAccent ?? accentFromStyle(input.extraCss)))}">
${og.join("\n")}
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONT_STYLESHEET}">
<style>${RECORD_BASE_CSS}
${moodCss(/<article\b[^>]*\bdata-mood="([a-z-]+)"/.exec(input.articleHtml)?.[1] ?? null)}</style>
${input.extraCss ? `<style>${cleanCss(input.extraCss)}</style>` : ""}
</head>
<body>
${article}
${colophon}
${toc ? TOC_SCRIPT : ""}
</body>
</html>
`;
}
