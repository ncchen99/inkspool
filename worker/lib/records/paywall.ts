import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../../app";
import type { Env } from "../../env";
import { first, now } from "../db";
import { ownerOf } from "../auth/identity";
import { d1Limit } from "../security/ratelimit";
import { escapeHtml } from "../security/escape";
import type { RecordRow } from "./store";

/**
 * Generate-then-pay preview (docs/PHASE9B_PAY_AFTER_PREVIEW_AND_UI_REFINEMENTS.md §3, §4.2).
 *
 * Eligibility for a free preview start: recording ≤ 30 min, not BYOAI, no unpaid record or running
 * preview job for this owner, and at most one preview start per IP per 24 h. Everything else pays
 * upfront (wallet hold or checkout), exactly as before.
 */
export const PREVIEW_MAX_AUDIO_MS = 30 * 60_000;
export const PREVIEW_IP_WINDOW_MS = 24 * 3600_000;

export type PreviewBlock = "too_long" | "byoai" | "has_unpaid" | "daily_limit" | "disabled";

export async function previewBlockedReason(env: Env, owner: { type: string; id: string }, opts: { durationMs: number; byoai: boolean; ipHash: string | null }): Promise<PreviewBlock | null> {
  if (opts.byoai) return "byoai";
  if (opts.durationMs > PREVIEW_MAX_AUDIO_MS) return "too_long";
  const unpaid = await first<{ n: number }>(
    env.DB,
    `SELECT (SELECT COUNT(*) FROM records WHERE owner_type = ?1 AND owner_id = ?2 AND payment_status = 'unpaid' AND deleted_at IS NULL)
          + (SELECT COUNT(*) FROM jobs WHERE owner_type = ?1 AND owner_id = ?2 AND preview = 1 AND status NOT IN ('completed','failed','cancelled','draft')) AS n`,
    owner.type,
    owner.id,
  );
  if ((unpaid?.n ?? 0) > 0) return "has_unpaid";
  if (opts.ipHash) {
    const row = await first<{ count: number; window_start: number }>(env.DB, "SELECT count, window_start FROM rate_limits WHERE key = ?", `preview-ip:${opts.ipHash}`);
    const windowStart = Math.floor(now() / PREVIEW_IP_WINDOW_MS) * PREVIEW_IP_WINDOW_MS;
    if (row && row.window_start === windowStart && row.count >= 1) return "daily_limit";
  }
  return null;
}

/** Consume the per-IP daily preview allowance (call only when a preview job actually starts). */
export async function consumePreviewAllowance(env: Env, ipHash: string | null): Promise<boolean> {
  if (!ipHash) return true;
  return d1Limit(env.DB, `preview-ip:${ipHash}`, 1, PREVIEW_IP_WINDOW_MS);
}

/** Record sub-paths that need a paid record: exports, sharing, AI and the editor. */
const GATED_API = /^\/api\/records\/(rec_[a-z2-9]{20})\/(download\.html|pack\.zip|prompt|report|transcript\.md|host|editor|content|checkpoint|assets|revisions(?:\/.*)?|chat(?:\/.*)?|republish)$/;
const GATED_PAGE = /^\/r\/(rec_[a-z2-9]{20})\/(edit|print)$/;

/**
 * 402 for the owner of an unpaid record on every gated path. Non-owners fall through to the route,
 * which answers 404, so record ids can't be probed through this gate.
 */
export const paywallMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const path = c.req.path;
  const m = GATED_API.exec(path) ?? GATED_PAGE.exec(path);
  if (!m) return next();
  if (m[2] === "host" && c.req.method === "DELETE") return next(); // unsharing is always allowed
  const owner = ownerOf(c.get("identity"));
  if (!owner) return next();
  // the whole row: the route reuses it instead of reading the record again (audit P7)
  const row = await first<RecordRow>(c.env.DB, "SELECT * FROM records WHERE id = ? AND deleted_at IS NULL", m[1]);
  if (row) c.set("recordRow", row);
  if (!row || row.owner_type !== owner.type || row.owner_id !== owner.id || row.payment_status === "paid") return next();
  if (path.startsWith("/r/")) {
    return new Response(`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>付款後解鎖・墨軸</title><body style="font:16px/1.7 -apple-system,'PingFang TC',sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#FAF7F2;color:#171614"><p>付款後就能下載與編輯這份紀錄。<a href="/records/${escapeHtml(m[1]!)}">回到紀錄</a></p></body></html>`, {
      status: 402,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'" },
    });
  }
  return c.json({ error: { code: "PAYMENT_REQUIRED", message: "付款後才能下載、分享或編輯這份紀錄" } }, 402, { "Cache-Control": "no-store" });
};

/** Share of the article (by characters) the preview may show, at most, before the fade. */
export const PREVIEW_SHARE = 0.35;

/**
 * Server-side truncated preview: the title, the 30-second summary and the opening of the first
 * chapter only. The rest of the article is never sent. Cuts are made before a top-level element
 * (`<h2`, `<section`, `<figure`, `<p`) so the kept markup stays well-formed.
 */
export function truncateArticle(article: string, share = PREVIEW_SHARE): string {
  const end = article.lastIndexOf("</article>");
  const body = end > 0 ? article.slice(0, end) : article;
  const budget = Math.max(600, Math.round(body.length * share));
  const h2s = [...body.matchAll(/<h2[\s>]/gi)].map((m) => m.index!);
  // keep through the first chapter's opening: stop at the 2nd <h2>, or the budget, whichever is first
  let cut = h2s.length >= 2 ? h2s[1]! : body.length;
  if (cut > budget) {
    const boundaries = [...body.matchAll(/<(?:h2|h3|section|figure|p|ul|ol|blockquote|details|table)[\s>]/gi)].map((m) => m.index!).filter((i) => i > 0 && i <= budget);
    // no block boundary inside the budget (one huge <svg>/<p>): never cut mid-tag; keep just the
    // title block, else nothing (audit info)
    const titleEnd = /<\/h1>/i.exec(body);
    cut = boundaries.length ? boundaries[boundaries.length - 1]! : titleEnd ? titleEnd.index + titleEnd[0].length : (/<article\b[^>]*>/i.exec(body)?.[0].length ?? 0);
  }
  return `${body.slice(0, cut)}</article>`;
}

/** Deterrents for the unpaid preview: no select / context menu / save / print shortcuts, nothing printed. */
export const PREVIEW_GUARD = `<style>
html,body{-webkit-user-select:none;user-select:none}
.ink-preview-fade{position:relative;height:220px;margin-top:-180px;background:linear-gradient(to bottom,rgba(250,247,242,0),rgba(250,247,242,.92) 55%,#FAF7F2);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);pointer-events:none}
@media (prefers-color-scheme: dark){.ink-preview-fade{background:linear-gradient(to bottom,rgba(23,22,20,0),rgba(23,22,20,.92) 55%,#171614)}}
.ink-preview-note{text-align:center;color:#5C574F;font:14px/1.6 -apple-system,"PingFang TC",sans-serif;padding:8px 0 120px}
@media print{body{display:none!important}}
</style>
<script>(function(){var b=function(e){e.preventDefault()};document.addEventListener("contextmenu",b);document.addEventListener("copy",b);document.addEventListener("cut",b);document.addEventListener("dragstart",b);document.addEventListener("keydown",function(e){var k=(e.key||"").toLowerCase();if((e.metaKey||e.ctrlKey)&&(k==="s"||k==="p"||k==="c"||k==="a"||k==="u"))e.preventDefault()});})();</script>`;

export function previewTail(lang: string): string {
  return `<div class="ink-preview-fade" aria-hidden="true"></div><p class="ink-preview-note">${lang === "en" ? "Preview. Pay to unlock the full record, downloads, editing and sharing." : "這是預覽。付款後解鎖完整內容、下載、編輯與分享。"}</p>`;
}
