import { Hono, type Context } from "hono";
import type { AppEnv } from "../app";
import { config } from "../env";
import { first, now } from "../lib/db";
import { ownerOf } from "../lib/auth/identity";
import { buildRecordHtml, getRecordRow, loadSource } from "../lib/records/store";
import { PREVIEW_GUARD, previewTail, truncateArticle } from "../lib/records/paywall";
import { resolveSlug, kvKey } from "../lib/records/hosting";
import { userHtmlHeaders } from "../lib/security/csp";
import { withScrollReporter } from "../lib/editor/bridge";
import { escapeHtml } from "../lib/security/escape";
import { randomId, verifyUrlParams } from "../lib/security/crypto";
import { signStripePayload } from "../lib/billing/stripe";
import { handleStripeWebhook } from "./billing";
import { webhookSecret } from "../lib/billing/charges";

export const publicRoutes = new Hono<AppEnv>();

const BOT_UA = /bot|crawler|spider|facebookexternalhit|slackbot|twitterbot|linkedinbot|discordbot|telegrambot|whatsapp|line|embedly|preview/i;

function notFoundPage(message: string): Response {
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>找不到這頁・墨軸</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#FAF7F2;color:#171614;font:16px/1.7 -apple-system,"PingFang TC","Microsoft JhengHei",sans-serif}main{max-width:420px;padding:32px;text-align:center}h1{font:600 26px/1.3 Georgia,"Songti TC",serif;margin:0 0 8px}a{color:#2554C7}</style></head><body><main><h1>找不到這頁</h1><p>${escapeHtml(message)}</p><p><a href="/">回墨軸首頁</a></p></main></body></html>`;
  return new Response(html, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } });
}

/** Head tags worth copying from the hosted record into the wrapper (link previews, title). */
const HEAD_TAG = /<title>[\s\S]{0,400}?<\/title>|<meta\s+(?:name|property)="(?:description|og:[a-z:_]+|twitter:[a-z:_]+)"\s+content="[^"<>]{0,600}"\s*\/?>/gi;

export function wrapperHead(sourceHead: string): string {
  return (sourceHead.match(HEAD_TAG) ?? []).slice(0, 24).join("\n");
}

/**
 * The share page is a small trusted wrapper served by Inkspool; the user's HTML runs in a sandboxed
 * frame (`/s/:slug/content`) with no top navigation, no forms and no network. The wrapper's
 * `frame-src 'self'` also stops the frame from navigating itself to another site, so a hosted page
 * can't pose as Inkspool and send a typed sign-in code anywhere.
 */
export function shareWrapper(slug: string, head: string, label: string): string {
  const src = `/s/${encodeURIComponent(slug)}/content`;
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${head}
<link rel="icon" href="/favicon.svg">
<style>html,body{margin:0;height:100%;background:#FAF7F2}body{display:flex;flex-direction:column}
.bar{display:flex;align-items:center;gap:8px;padding:6px 14px;font:13px/1.4 -apple-system,"PingFang TC","Microsoft JhengHei",sans-serif;color:#5C574F;background:#F2ECE2;border-bottom:1px solid #D9D0C2}
.bar a{color:#B23A1E;text-decoration:none;font-weight:600}.bar img{width:18px;height:18px}
iframe{flex:1;width:100%;border:0;background:#FAF7F2}</style></head>
<body><div class="bar"><img src="/favicon.svg" alt=""><span>${escapeHtml(label)}</span><a href="/" target="_top">Inkspool 墨軸</a></div>
<iframe src="${src}" title="Shared record" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals" referrerpolicy="no-referrer"></iframe></body></html>`;
}

export const SHARE_WRAPPER_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-src 'self'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'";

publicRoutes.on(["GET", "HEAD"], "/s/:slug", async (c) => {
  const link = await resolveSlug(c.env, c.req.param("slug"));
  if (!link) return notFoundPage("這個短網址不存在，或作者已經取消分享。");
  // only the first 64 KB (the <head>) is needed for the wrapper's title and preview tags
  const obj = await c.env.STORAGE.get(`hosted/${link.slug}/index.html`, { range: { offset: 0, length: 64 * 1024 } });
  if (!obj) {
    await c.env.SHORTLINKS.delete(kvKey(link.slug));
    return notFoundPage("這個短網址不存在，或作者已經取消分享。");
  }
  if (c.req.method === "GET" && !BOT_UA.test(c.req.header("user-agent") ?? "")) {
    c.executionCtx.waitUntil(c.env.DB.prepare("UPDATE short_links SET hits = hits + 1 WHERE slug = ?").bind(link.slug).run());
  }
  const head = wrapperHead((await obj.text()).split(/<\/head>/i)[0] ?? "");
  const html = shareWrapper(link.slug, head, "由使用者分享・Shared on");
  return new Response(c.req.method === "HEAD" ? null : html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": SHARE_WRAPPER_CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "public, max-age=60",
      ...(link.visibility !== "public" ? { "X-Robots-Tag": "noindex, nofollow" } : {}),
    },
  });
});

/** The hosted record itself, only inside the wrapper's sandboxed frame. Conditional GET → 304. */
publicRoutes.on(["GET", "HEAD"], "/s/:slug/content", async (c) => {
  const slug = c.req.param("slug");
  // opened directly as a top-level page (not framed): send people to the wrapper instead
  const dest = c.req.header("sec-fetch-dest");
  if (dest && dest !== "iframe" && dest !== "frame") return new Response(null, { status: 302, headers: { Location: `/s/${encodeURIComponent(slug)}`, "Cache-Control": "no-store", Vary: "Sec-Fetch-Dest" } });
  const link = await resolveSlug(c.env, slug);
  if (!link) return notFoundPage("這個短網址不存在，或作者已經取消分享。");
  const obj = await c.env.STORAGE.get(`hosted/${link.slug}/index.html`, { onlyIf: c.req.raw.headers });
  if (!obj) return notFoundPage("這個短網址不存在，或作者已經取消分享。");
  // Vary: a cached framed copy must never be reused for a top-level visit (which must redirect)
  const headers = { ...userHtmlHeaders({ frameable: true, noindex: true }), "Cache-Control": "public, max-age=60", ETag: obj.httpEtag, Vary: "Sec-Fetch-Dest" };
  // R2 returns an object without a body when If-None-Match matched
  if (!("body" in obj) || !obj.body) return new Response(null, { status: 304, headers });
  return new Response(c.req.method === "HEAD" ? null : obj.body, { headers });
});

publicRoutes.get("/s/:slug/og.jpg", async (c) => {
  const link = await resolveSlug(c.env, c.req.param("slug"));
  const obj = link?.hasOg ? await c.env.STORAGE.get(`hosted/${link.slug}/og.jpg`) : null;
  if (!obj) return c.redirect("/og-default.png", 302);
  return new Response(obj.body, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" } });
});

async function ownedHtmlObject(c: Context<AppEnv>, id: string, loaded?: Awaited<ReturnType<typeof getRecordRow>>): Promise<R2ObjectBody | null> {
  const owner = ownerOf(c.get("identity"));
  const row = loaded !== undefined ? loaded : await getRecordRow(c.env, id);
  if (!owner || !row || row.owner_type !== owner.type || row.owner_id !== owner.id || !row.html_r2_key) return null;
  return c.env.STORAGE.get(row.html_r2_key);
}

async function ownedHtml(c: Context<AppEnv>, id: string): Promise<string | null> {
  const obj = await ownedHtmlObject(c, id);
  return obj ? obj.text() : null;
}

/** Owner preview, loaded inside <iframe sandbox="allow-scripts allow-popups"> by the app. Streamed. */
publicRoutes.get("/r/:id/view", async (c) => {
  const owner = ownerOf(c.get("identity"));
  const rec = await getRecordRow(c.env, c.req.param("id"));
  if (owner && rec && rec.owner_type === owner.type && rec.owner_id === owner.id && (rec as { payment_status?: string }).payment_status === "unpaid") {
    // Unpaid preview: only the truncated article is ever built and sent (Phase 9B §3)
    const source = await loadSource(c.env, rec.id);
    if (!source) return notFoundPage("找不到這份記錄，可能需要先登入。");
    const html = (await buildRecordHtml(c.env, { ...source, article: truncateArticle(source.article) }, { noindex: true }))
      .replace(/<\/head>/i, `${PREVIEW_GUARD}</head>`)
      .replace(/<\/body>/i, `${previewTail(source.lang)}</body>`);
    return new Response(html, { headers: { ...userHtmlHeaders({ frameable: true, noindex: true }), "Cache-Control": "private, no-store" } });
  }
  const obj = await ownedHtmlObject(c, c.req.param("id"), rec);
  if (!obj) return notFoundPage("找不到這份記錄，可能需要先登入。");
  const html = withScrollReporter(await obj.text(), new URL(c.req.url).origin);
  return new Response(html, { headers: { ...userHtmlHeaders({ frameable: true, noindex: true }), "Cache-Control": "private, no-store" } });
});

/** Print-to-PDF: same document plus the browser print dialog. */
publicRoutes.get("/r/:id/print", async (c) => {
  const html = await ownedHtml(c, c.req.param("id"));
  if (html == null) return notFoundPage("找不到這份記錄，可能需要先登入。");
  const withPrint = html.replace(/<\/body>/i, `<script>addEventListener("load",function(){document.fonts&&document.fonts.ready?document.fonts.ready.then(function(){setTimeout(print,300)}):setTimeout(print,600)});</script></body>`);
  return new Response(withPrint, { headers: { ...userHtmlHeaders({ frameable: false, noindex: true, modals: true }), "Cache-Control": "private, no-store" } });
});

/** Short-lived signed audio URL for STT providers (Soniox audio_url / Deepgram url). Range-aware. */
publicRoutes.get("/api/media/:uploadId", async (c) => {
  const id = c.req.param("uploadId");
  const ok = /^up_[a-z2-9]{20}$/.test(id) && (await verifyUrlParams(config(c.env).sessionSecret, `/api/media/${id}`, c.req.query("exp") ?? null, c.req.query("sig") ?? null));
  if (!ok) return c.json({ error: { code: "forbidden", message: "invalid signature" } }, 403);
  const up = await first<{ r2_key: string; detected_type: string; status: string; kind: string }>(c.env.DB, "SELECT r2_key, detected_type, status, kind FROM uploads WHERE id = ?", id);
  if (!up || up.kind !== "audio" || up.status !== "complete") return c.json({ error: { code: "not_found", message: "gone" } }, 404);
  const range = c.req.header("range");
  const m = range ? /^bytes=(\d+)-(\d*)$/.exec(range) : null;
  const obj = m ? await c.env.STORAGE.get(up.r2_key, { range: { offset: Number(m[1]), ...(m[2] ? { length: Number(m[2]) - Number(m[1]) + 1 } : {}) } }) : await c.env.STORAGE.get(up.r2_key);
  if (!obj) return c.json({ error: { code: "not_found", message: "gone" } }, 404);
  const headers: Record<string, string> = { "Content-Type": up.detected_type, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
  if (m && obj.range && "offset" in obj.range) {
    const start = obj.range.offset ?? 0;
    const len = obj.range.length ?? obj.size - start;
    headers["Content-Range"] = `bytes ${start}-${start + len - 1}/${obj.size}`;
    headers["Content-Length"] = String(len);
    return new Response(obj.body, { status: 206, headers });
  }
  headers["Content-Length"] = String(obj.size);
  return new Response(obj.body, { headers });
});

// ───────────────────────────── mock checkout (INKSPOOL_MOCK_EXTERNAL=1 only) ─────────────────────────────

publicRoutes.get("/dev/checkout/:session", async (c) => {
  if (!config(c.env).mock) return notFoundPage("Not found");
  const pay = await first<{ id: string; amount_cents: number; kind: string; status: string }>(c.env.DB, "SELECT id, amount_cents, kind, status FROM payments WHERE stripe_checkout_session_id = ?", c.req.param("session"));
  if (!pay) return notFoundPage("找不到這筆付款");
  const amount = `US$${(pay.amount_cents / 100).toFixed(2)}`;
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>測試付款・墨軸</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F2ECE2;color:#171614;font:16px/1.6 -apple-system,"PingFang TC",sans-serif}main{background:#FAF7F2;border:1px solid #D9D0C2;border-radius:14px;padding:32px;width:min(380px,90vw);box-shadow:0 12px 32px -14px rgba(23,22,20,.24)}h1{font:600 22px/1.3 Georgia,serif;margin:0 0 4px}.amt{font:600 34px/1.2 ui-monospace,Menlo,monospace;margin:16px 0 24px}button{width:100%;font:600 16px/1 inherit;padding:14px;border-radius:8px;border:0;cursor:pointer}.pay{background:#C4401F;color:#fff;margin-bottom:10px}.cancel{background:transparent;border:1px solid #BFB4A3;color:#171614}p.note{color:#5C574F;font-size:13px}</style></head>
<body><main><h1>測試付款</h1><p class="note">這是測試模式的付款頁，不會真的扣款。</p><div class="amt" data-testid="mock-amount">${amount}</div>
<form method="post" action="/dev/checkout/${escapeHtml(c.req.param("session"))}/pay"><button class="pay" type="submit" data-testid="mock-pay">付款 ${amount}</button></form>
<form method="post" action="/dev/checkout/${escapeHtml(c.req.param("session"))}/cancel"><button class="cancel" type="submit">取消</button></form></main></body></html>`;
  return c.html(html);
});

publicRoutes.post("/dev/checkout/:session/:action", async (c) => {
  const cfg = config(c.env);
  if (!cfg.mock) return notFoundPage("Not found");
  const session = c.req.param("session");
  const pay = await first<{ id: string; amount_cents: number; kind: string; job_id: string | null; record_id: string | null }>(c.env.DB, "SELECT id, amount_cents, kind, job_id, record_id FROM payments WHERE stripe_checkout_session_id = ?", session);
  if (!pay) return notFoundPage("找不到這筆付款");
  const paid = c.req.param("action") === "pay";
  const event = {
    id: `evt_mock_${randomId("", 16)}`,
    object: "event",
    type: paid ? "checkout.session.completed" : "checkout.session.expired",
    created: Math.floor(now() / 1000),
    data: { object: { id: session, object: "checkout.session", amount_total: pay.amount_cents, currency: "usd", payment_status: paid ? "paid" : "unpaid", payment_intent: paid ? `pi_mock_${randomId("", 16)}` : null, metadata: { paymentId: pay.id, kind: pay.kind, ...(pay.job_id ? { jobId: pay.job_id } : {}), ...(pay.record_id ? { recordId: pay.record_id } : {}) } } },
  };
  const raw = JSON.stringify(event);
  const sig = await signStripePayload(raw, webhookSecret(c.env)!);
  await handleStripeWebhook(c.env, c.executionCtx, raw, sig);
  let back: string;
  if (pay.kind === "tip") {
    const base = pay.record_id ? `/records/${pay.record_id}` : pay.job_id ? `/jobs/${pay.job_id}` : "/wallet";
    back = paid ? `${base}?tipped=${pay.amount_cents}` : base;
  } else {
    back = pay.job_id ? `/jobs/${pay.job_id}?${paid ? "paid=1" : "cancelled=1"}` : `/wallet?topup=${paid ? "success" : "cancelled"}`;
  }
  return c.redirect(back, 303);
});
