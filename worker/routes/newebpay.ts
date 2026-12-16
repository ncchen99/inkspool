import { Hono } from "hono";
import type { AppEnv } from "../app";
import { config, type Env } from "../env";
import { auditStmt, first, now } from "../lib/db";
import { HttpError, notFound } from "../lib/http";
import { ownerOf } from "../lib/auth/identity";
import { buildMpgForm, signNotify, verifyNotify, decryptTradeInfo, tradeSha, type NotifyCheck } from "../lib/billing/newebpay";
import { transition } from "../lib/jobs/state";
import type { WaitUntil } from "../lib/jobs/runner";
import { escapeHtml } from "../lib/security/escape";
import { randomId, timingSafeEqual } from "../lib/security/crypto";
import { log } from "../lib/security/redact";
import { claimFulfilment, fulfillPayment, paidButUnfulfilled } from "./billing";

/**
 * NewebPay（藍新金流）MPG 2.0 routes (docs/PHASE9_UI_DISTILL_AND_HYBRID_WRITER_SPEC.md §8):
 *   GET  /api/billing/newebpay/checkout/:paymentId   our page that auto-posts the signed MPG form
 *   POST /api/webhooks/newebpay                     NotifyURL (server to server): verify → fulfil
 *   POST /api/billing/newebpay/return               ReturnURL (browser POST): verify → fulfil → redirect
 *   /dev/newebpay/*                                 local mock gateway (INKSPOOL_MOCK_EXTERNAL=1)
 */
export const newebpay = new Hono<AppEnv>();

interface PayRow {
  id: string;
  owner_type: "user" | "guest";
  owner_id: string;
  kind: "job" | "topup" | "tip";
  job_id: string | null;
  record_id: string | null;
  amount_cents: number;
  currency: string;
  status: string;
  provider: string;
  stripe_checkout_session_id: string | null;
  created_at: number;
}

const ID = /^pay_[a-z2-9]{20}$/;

/** Where the payer lands after success: back to the record for a tip, the unlocked record for a preview, the job, or the wallet. */
async function successPath(env: Env, pay: PayRow): Promise<string> {
  if (pay.kind === "tip") {
    let recordId = pay.record_id;
    if (!recordId && pay.job_id) {
      const job = await first<{ record_id: string | null }>(env.DB, "SELECT record_id FROM jobs WHERE id = ?", pay.job_id);
      recordId = job?.record_id ?? null;
    }
    if (recordId) return `/records/${recordId}?tipped=${pay.amount_cents}`;
    if (pay.job_id) return `/jobs/${pay.job_id}?tipped=${pay.amount_cents}`;
    // A tip tied to no record or job comes from the usage page.
    return `/wallet?tipped=${pay.amount_cents}`;
  }
  if (pay.kind !== "job" || !pay.job_id) return "/wallet?topup=success";
  const job = await first<{ preview: number; record_id: string | null }>(env.DB, "SELECT preview, record_id FROM jobs WHERE id = ?", pay.job_id);
  return job?.preview && job.record_id ? `/records/${job.record_id}?unlocked=1` : `/jobs/${pay.job_id}?paid=1`;
}
function cancelPath(pay: PayRow): string {
  if (pay.kind === "tip") {
    if (pay.record_id) return `/records/${pay.record_id}`;
    if (pay.job_id) return `/jobs/${pay.job_id}`;
    return "/wallet";
  }
  return pay.kind === "job" && pay.job_id ? `/jobs/${pay.job_id}?cancelled=1` : "/wallet?topup=cancelled";
}

/**
 * Verified, idempotent notify handling shared by NotifyURL, ReturnURL and the mock gateway.
 * Order: TradeSha (constant time) → decrypt → MerchantID → our payment row by MerchantOrderNo →
 * Status → exact whole-TWD amount → pending→paid exactly once → fulfil.
 */
export async function handleNewebpayNotify(env: Env, ctx: WaitUntil | null, form: { MerchantID?: string | null; TradeInfo?: string | null; TradeSha?: string | null }): Promise<{ status: number; result: string; pay: PayRow | null }> {
  const cfg = config(env).newebpay;
  if (!cfg) return { status: 503, result: "not configured", pay: null };
  const check: NotifyCheck = await verifyNotify(form, cfg.keys);
  if (!check.ok) {
    log("warn", "newebpay.rejected", { reason: check.reason });
    return { status: 400, result: check.reason, pay: null };
  }
  const r = check.result;
  if (!ID.test(r.MerchantOrderNo)) return { status: 400, result: "bad order", pay: null };
  const pay = await first<PayRow>(env.DB, "SELECT * FROM payments WHERE provider = 'newebpay' AND provider_order_no = ?", r.MerchantOrderNo);
  if (!pay) return { status: 200, result: "ignored: unknown order", pay: null };
  const audit = (result: string) => auditStmt(env.DB, { actorType: "system", action: "newebpay.notify", targetType: "payment", targetId: pay.id, meta: { result, status: check.status, tradeNo: r.TradeNo, paymentType: r.PaymentType ?? null } });
  if (check.status !== "SUCCESS") {
    if (pay.status === "pending") {
      await env.DB.batch([env.DB.prepare("UPDATE payments SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'pending'").bind(now(), pay.id), audit("failed")]);
      if (pay.kind === "job" && pay.job_id) await transition(env.DB, pay.job_id, "awaiting_payment", "draft", "付款沒有完成，可以重新付款").catch(() => false);
    }
    return { status: 200, result: "payment failed", pay };
  }
  // amounts come from our own row: exact integer TWD, nothing else
  if (pay.currency !== "twd" || !Number.isInteger(r.Amt) || r.Amt !== pay.amount_cents) {
    log("error", "newebpay.amount_mismatch", { paymentId: pay.id, expected: pay.amount_cents, got: r.Amt });
    if (pay.status === "pending") await env.DB.batch([env.DB.prepare("UPDATE payments SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'pending'").bind(now(), pay.id), audit("amount mismatch")]);
    return { status: 400, result: "amount mismatch", pay };
  }
  // a late SUCCESS after we expired the payment (ATM paid days later) or after a failed notify is
  // still money received: accept it (audit M2); fulfilPayment refunds if the job moved on
  const marked = await env.DB.prepare("UPDATE payments SET status = 'paid', provider_trade_no = ?, updated_at = ? WHERE id = ? AND status IN ('pending','expired','failed')").bind(r.TradeNo.slice(0, 40), now(), pay.id).run();
  if ((marked.meta.changes ?? 0) !== 1) {
    // already paid: if the first attempt crashed before fulfilment, finish it now (audit M3)
    // claimFulfilment: Notify and Return arrive together, so only one of them may fulfil (audit H2)
    const cur = await first<PayRow>(env.DB, "SELECT * FROM payments WHERE id = ?", pay.id);
    if (cur?.status === "paid" && (await paidButUnfulfilled(env, cur)) && (await claimFulfilment(env, cur.id))) {
      const result = await fulfillPayment(env, ctx, cur);
      await audit(`refulfilled: ${result}`).run();
      return { status: 200, result, pay: cur };
    }
    return { status: 200, result: "duplicate", pay };
  }
  if (!(await claimFulfilment(env, pay.id))) return { status: 200, result: "duplicate", pay };
  const result = await fulfillPayment(env, ctx, { ...pay, stripe_checkout_session_id: pay.stripe_checkout_session_id });
  await audit(result).run();
  return { status: 200, result, pay };
}

const FORM_MAX_BYTES = 128 * 1024;
/** The only fields a NewebPay notify carries that we read. */
const FORM_FIELDS = ["MerchantID", "TradeInfo", "TradeSha", "Status", "Version"] as const;

/** Body as text, capped by actual bytes read (Content-Length can be absent with chunked encoding). */
async function readCappedText(req: Request): Promise<string> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > FORM_MAX_BYTES) throw new HttpError(413, "too_large", "payload too large");
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > FORM_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, "too_large", "payload too large");
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let o = 0;
  for (const ch of chunks) {
    buf.set(ch, o);
    o += ch.byteLength;
  }
  return new TextDecoder().decode(buf);
}

/** Null-prototype record of the known string fields only (no __proto__ games, no non-string values; audit L2). */
export async function readForm(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get("content-type") ?? "";
  const out = Object.create(null) as Record<string, string>;
  const take = (k: string, v: unknown) => {
    if (typeof v === "string" && (FORM_FIELDS as readonly string[]).includes(k)) out[k] = v;
  };
  if (ct.includes("application/x-www-form-urlencoded")) {
    for (const [k, v] of new URLSearchParams(await readCappedText(req))) take(k, v);
  } else if (ct.includes("multipart/form-data")) {
    const fd = await new Response(await readCappedText(req), { headers: { "content-type": ct } }).formData();
    for (const [k, v] of fd) take(k, v);
  } else if (ct.includes("application/json")) {
    const text = await readCappedText(req);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) for (const k of FORM_FIELDS) if (Object.prototype.hasOwnProperty.call(parsed, k)) take(k, (parsed as Record<string, unknown>)[k]);
  }
  return out;
}

const PAGE_STYLE = `body{margin:0;min-height:100vh;display:grid;place-items:center;background:#FAF7F2;color:#171614;font:16px/1.6 -apple-system,"PingFang TC","Microsoft JhengHei",sans-serif}main{max-width:380px;padding:32px;text-align:center}button{font:600 16px/1 inherit;padding:14px 22px;border-radius:8px;border:0;background:#C4401F;color:#fff;cursor:pointer}p{color:#5C574F}`;

/** Our checkout page: posts the signed MPG form to the gateway (auto-submit via /pay-submit.js). */
newebpay.get("/api/billing/newebpay/checkout/:paymentId", async (c) => {
  const cfg = config(c.env);
  if (!cfg.newebpay) throw new HttpError(503, "payments_unconfigured", "付款服務尚未設定");
  const id = c.req.param("paymentId");
  const owner = ownerOf(c.get("identity"));
  const pay = ID.test(id) ? await first<PayRow>(c.env.DB, "SELECT * FROM payments WHERE id = ? AND provider = 'newebpay'", id) : null;
  if (!pay || !owner || pay.owner_type !== owner.type || pay.owner_id !== owner.id) throw notFound("找不到這筆付款");
  if (pay.status !== "pending") return c.redirect(pay.status === "paid" ? await successPath(c.env, pay) : cancelPath(pay), 303);
  const app = cfg.appUrl;
  const form = await buildMpgForm(
    {
      merchantOrderNo: pay.id,
      amountTwd: pay.amount_cents,
      itemDesc: pay.kind === "tip" ? `墨軸 Inkspool 隨喜打賞 NT$${pay.amount_cents}` : pay.kind === "topup" ? `墨軸錢包儲值 NT$${pay.amount_cents}` : "墨軸 Inkspool 紀錄整理",
      email: c.get("identity").user?.email ?? null,
      notifyUrl: new URL("/api/webhooks/newebpay", app).toString(),
      returnUrl: new URL("/api/billing/newebpay/return", app).toString(),
      clientBackUrl: new URL(cancelPath(pay), app).toString(),
      // ATM (VACC) needs at least NT$300 on MPG; below that it is left out
      methods: { ...cfg.newebpay.methods, atm: cfg.newebpay.methods.atm && pay.amount_cents >= 300 },
    },
    cfg.newebpay.keys,
    cfg.newebpay.gatewayUrl,
  );
  const fields = Object.entries(form.fields).map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeHtml(v)}">`).join("");
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>前往付款・墨軸</title><style>${PAGE_STYLE}</style></head>
<body><main><p>正在前往藍新金流付款頁…</p><form id="mpg" method="post" action="${escapeHtml(form.action)}">${fields}<button type="submit" data-testid="newebpay-continue">前往付款 NT$${pay.amount_cents}</button></form></main><script src="/pay-submit.js"></script></body></html>`;
  const gatewayOrigin = new URL(form.action).origin;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; form-action ${gatewayOrigin}; base-uri 'none'; frame-ancestors 'none'`,
      "Referrer-Policy": "no-referrer",
    },
  });
});

/** NotifyURL: NewebPay → us, server to server. */
newebpay.post("/api/webhooks/newebpay", async (c) => {
  const form = await readForm(c.req.raw);
  try {
    const r = await handleNewebpayNotify(c.env, c.executionCtx, form);
    return c.text(r.status === 200 ? "SUCCESS" : r.result, r.status as 200);
  } catch (err) {
    log("error", "newebpay.notify_failed", { error: String(err) });
    return c.text("processing failed", 500); // NewebPay retries
  }
});

/** ReturnURL: the payer's browser POSTs back here; fulfil idempotently, then send them on. */
newebpay.post("/api/billing/newebpay/return", async (c) => {
  const form = await readForm(c.req.raw);
  const r = await handleNewebpayNotify(c.env, c.executionCtx, form).catch((err) => {
    log("error", "newebpay.return_failed", { error: String(err) });
    return { status: 500, result: "error", pay: null };
  });
  if (!r.pay) return c.redirect("/library", 303);
  const paid = (await first<{ status: string }>(c.env.DB, "SELECT status FROM payments WHERE id = ?", r.pay.id))?.status;
  return c.redirect(paid === "paid" || paid === "partially_refunded" || paid === "refunded" ? await successPath(c.env, r.pay) : cancelPath(r.pay), 303);
});

// ───────────────────────────── mock gateway (INKSPOOL_MOCK_EXTERNAL=1 only) ─────────────────────────────

/** Mock MPG gateway: receives the real signed form, verifies TradeSha, shows a local pay page. */
newebpay.post("/dev/newebpay/mpg", async (c) => {
  const cfg = config(c.env);
  if (!cfg.mock || !cfg.newebpay) return c.text("Not found", 404);
  const form = await readForm(c.req.raw);
  const keys = cfg.newebpay.keys;
  if (!form.TradeInfo || !timingSafeEqual((form.TradeSha ?? "").toUpperCase(), await tradeSha(form.TradeInfo, keys))) return c.text("bad TradeSha", 400);
  const params = new URLSearchParams(await decryptTradeInfo(form.TradeInfo, keys));
  const order = params.get("MerchantOrderNo") ?? "";
  if (!ID.test(order)) return c.text("bad order", 400);
  return c.redirect(`/dev/newebpay/${order}`, 303);
});

newebpay.get("/dev/newebpay/:paymentId", async (c) => {
  if (!config(c.env).mock) return c.text("Not found", 404);
  const id = c.req.param("paymentId");
  const pay = ID.test(id) ? await first<PayRow>(c.env.DB, "SELECT * FROM payments WHERE id = ? AND provider = 'newebpay'", id) : null;
  if (!pay) return c.text("Not found", 404);
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>測試付款（藍新）・墨軸</title><style>${PAGE_STYLE}</style></head>
<body><main><h1 style="font-size:22px;margin:0">測試付款（藍新金流 MPG）</h1><p>測試模式，不會真的扣款。信用卡、Apple Pay、Google Pay、台灣 Pay。</p><p data-testid="mock-amount" style="font:600 30px ui-monospace,monospace;color:#171614">NT$${pay.amount_cents}</p>
<form method="post" action="/dev/newebpay/${escapeHtml(id)}/pay"><button type="submit" data-testid="mock-pay">付款 NT$${pay.amount_cents}</button></form>
<form method="post" action="/dev/newebpay/${escapeHtml(id)}/cancel" style="margin-top:10px"><button type="submit" style="background:transparent;color:#171614;border:1px solid #BFB4A3">取消</button></form></main></body></html>`;
  return c.html(html);
});

/** Mock pay: sign a real notify with the mock keys and run it through the verified handler. */
newebpay.post("/dev/newebpay/:paymentId/:action", async (c) => {
  const cfg = config(c.env);
  if (!cfg.mock || !cfg.newebpay) return c.text("Not found", 404);
  const id = c.req.param("paymentId");
  const pay = ID.test(id) ? await first<PayRow>(c.env.DB, "SELECT * FROM payments WHERE id = ? AND provider = 'newebpay'", id) : null;
  if (!pay) return c.text("Not found", 404);
  const ok = c.req.param("action") === "pay";
  const signed = await signNotify(
    { Status: ok ? "SUCCESS" : "MPG03008", Message: ok ? "授權成功" : "已取消", Result: { MerchantID: cfg.newebpay.keys.merchantId, Amt: pay.amount_cents, TradeNo: `MOCK${randomId("", 12).toUpperCase()}`, MerchantOrderNo: pay.id, PaymentType: "CREDIT" } },
    cfg.newebpay.keys,
  );
  await handleNewebpayNotify(c.env, c.executionCtx, signed);
  return c.redirect(ok ? await successPath(c.env, pay) : cancelPath(pay), 303);
});
