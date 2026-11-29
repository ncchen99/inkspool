import { sanitizeHtml } from "../generation/sanitize";
import { assignBlockIds } from "./blocks";

export const MAX_ARTICLE_BYTES = 6 * 1024 * 1024;

export class ContentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContentError";
  }
}

/** Attributes the editor bridge adds at runtime; they never belong in stored content. */
const EDITOR_ATTRS = /\s(?:contenteditable|spellcheck|data-ink-[a-z-]+|draggable)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/gi;

/**
 * Normalise HTML coming back from the inline editor:
 *  1. strip editor-only attributes,
 *  2. turn inlined assets back into {{asset:id}} placeholders (data URIs never get duplicated into
 *     the source; the standalone build re-inlines them),
 *  3. sanitise (same rules as generated HTML: inline SVG + inline scripts kept, handlers/remote loads dropped),
 *  4. require exactly one <article class="ink-record"> root and re-assign missing block ids.
 */
export function normaliseEditedArticle(input: string, knownAssets: Set<string>): string {
  if (new TextEncoder().encode(input).length > MAX_ARTICLE_BYTES) throw new ContentError("內容太大（上限 6 MB），請移除一些圖片");
  let html = input.replace(/<[A-Za-z][^>]*>/g, (tag) => tag.replace(EDITOR_ATTRS, ""));
  html = html.replace(/<img\b([^>]*?)\sdata-asset-id="([A-Za-z0-9_-]{1,40})"([^>]*)>/g, (tag, before: string, id: string, after: string) => {
    if (!knownAssets.has(id)) return tag.replace(/\sdata-asset-id="[^"]*"/, "");
    const attrs = `${before} ${after}`.replace(/\ssrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, "");
    return `<img src="{{asset:${id}}}"${attrs.replace(/\s+/g, " ").replace(/\s$/, "")}>`;
  });
  html = sanitizeHtml(html);
  const opens = html.match(/<article\b[^>]*class="[^"]*ink-record/gi) ?? [];
  if (opens.length !== 1) throw new ContentError("內容格式不正確（找不到記錄本文）");
  const start = html.search(/<article\b[^>]*class="[^"]*ink-record/i);
  const end = html.lastIndexOf("</article>");
  if (end < start) throw new ContentError("內容格式不正確（本文沒有結束）");
  return assignBlockIds(html.slice(start, end + "</article>".length));
}

/** For the editor document: inline assets as data URIs but keep their ids so saves can restore placeholders. */
export function inlineAssetsForEdit(article: string, assets: Record<string, string>): string {
  return article.replace(/<img\b([^>]*?)src="\{\{asset:([A-Za-z0-9_-]{1,40})\}\}"([^>]*)>/g, (tag, before: string, id: string, after: string) =>
    assets[id] ? `<img${before}src="${assets[id]}" data-asset-id="${id}"${after}>` : "",
  );
}

/** Visible text of an article (for change summaries and search). */
export function articleText(article: string): string {
  return article
    .replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
