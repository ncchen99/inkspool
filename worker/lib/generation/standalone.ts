import { escapeHtml } from "../security/escape";
import { FONT_STYLESHEET, RECORD_BASE_CSS } from "./recordCss";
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
  colophon?: boolean;
  noindex?: boolean;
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
  if (input.ogImageUrl) {
    og.push(
      `<meta property="og:image" content="${e(input.ogImageUrl)}">`,
      `<meta property="og:image:type" content="image/jpeg">`,
      `<meta property="og:image:width" content="1200">`,
      `<meta property="og:image:height" content="630">`,
      `<meta property="og:image:alt" content="${e(input.ogImageAlt ?? input.title)}">`,
      `<meta name="twitter:image" content="${e(input.ogImageUrl)}">`,
    );
  }
  if (input.publishedDate) og.push(`<meta property="article:published_time" content="${e(input.publishedDate)}">`);
  og.push(`<meta name="twitter:card" content="${input.ogImageUrl ? "summary_large_image" : "summary"}">`, `<meta name="twitter:title" content="${title}">`, `<meta name="twitter:description" content="${desc}">`);

  const article = inlineAssets(input.articleHtml, input.assets ?? {});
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
${input.faviconDataUri ? `<link rel="icon" href="${e(input.faviconDataUri)}">\n` : ""}${og.join("\n")}
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONT_STYLESHEET}">
<style>${RECORD_BASE_CSS}</style>
${input.extraCss ? `<style>${cleanCss(input.extraCss)}</style>` : ""}
</head>
<body>
${article}
${colophon}
</body>
</html>
`;
}
