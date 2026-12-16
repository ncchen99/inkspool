import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { config, type Env } from "../env";
import { NEWEBPAY_PRICING, TIP_MAX_TWD, TIP_MAX_USD_CENTS, TIP_MIN_TWD, TIP_MIN_USD_CENTS, TOPUP_OPTIONS_CENTS } from "../../shared/pricing";
import { twdToMicros } from "../lib/billing/newebpay";
import type { LedgerEntryDTO } from "../../shared/types";
import { all, auditStmt, first, now } from "../lib/db";
import { HttpError, badRequest, readJson, unavailable } from "../lib/http";
import { ensureGuest, requireOwner, requireUser } from "../lib/auth/identity";
import { checkLimit, d1Limit } from "../lib/security/ratelimit";
import { ownedRecord } from "../lib/records/store";
import { ownedJob } from "./jobs";
import { verifyStripeSignature } from "../lib/billing/stripe";
import { paymentsAvailable, refundJob, startCheckout, unlockPreviewRecord, webhookSecret } from "../lib/billing/charges";
import { credit } from "../lib/billing/wallet";
import { settleOwed } from "../lib/editor/billing";
import { transition } from "../lib/jobs/state";
import { dispatchJob, type WaitUntil } from "../lib/jobs/runner";
import { log } from "../lib/security/redact";

export const billing = new Hono<AppEnv>();

billing.get("/api/wallet", async (c) => {
  const user = requireUser(c);
  const rows = await all<{ id: string; type: LedgerEntryDTO["type"]; amount_micros: number; balance_after_micros: number; description: string; job_id: string | null; created_at: number }>(
    c.env.DB,
    "SELECT id, type, amount_micros, balance_after_micros, description, job_id, created_at FROM wallet_ledger WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 200",
    user.id,
  );
  const fresh = await first<{ wallet_balance_micros: number }>(c.env.DB, "SELECT wallet_balance_micros FROM users WHERE id = ?", user.id);
  const [usage, tips] = await Promise.all([usageFor(c.env, user.id), userTipsTotal(c.env, user.id)]);
  return c.json({
    balanceMicros: fresh?.wallet_balance_micros ?? 0,
    usage,
    tips,
    ...topupOptions(c.env),
    ledger: rows.map((r): LedgerEntryDTO => ({ id: r.id, type: r.type, amountMicros: r.amount_micros, balanceAfterMicros: r.balance_after_micros, description: r.description, jobId: r.job_id, createdAt: r.created_at })),
  });
});

/**
 * What this account's free use has cost in AI APIs so far: every generation's settled cost
 * (jobs.final_cost_micros, the same total its receipt shows) plus every AI revision turn.
 * Shown on the wallet page next to the voluntary tip, instead of a top-up prompt.
 */
export async function usageFor(env: Env, userId: string): Promise<{ costMicros: number; jobs: number; revisionMicros: number }> {
  const [jobs, revisions] = await Promise.all([
    first<{ micros: number | null; n: number }>(
      env.DB,
      "SELECT COALESCE(SUM(final_cost_micros), 0) AS micros, COUNT(*) AS n FROM jobs WHERE owner_type = 'user' AND owner_id = ? AND final_cost_micros > 0",
      userId,
    ),
    first<{ micros: number | null }>(
      env.DB,
      `SELECT COALESCE(SUM(ce.amount_micros), 0) AS micros FROM cost_events ce JOIN records r ON r.id = ce.record_id
        WHERE ce.item = 'claude_revision' AND r.owner_type = 'user' AND r.owner_id = ?`,
      userId,
    ),
  ]);
  const revisionMicros = revisions?.micros ?? 0;
  return { costMicros: (jobs?.micros ?? 0) + revisionMicros, jobs: jobs?.n ?? 0, revisionMicros };
}

/** Paid tips from this account, in the active provider's currency (whole TWD or USD cents). */
export async function userTipsTotal(env: Env, userId: string): Promise<{ total: number; currency: "twd" | "usd" }> {
  const currency: "twd" | "usd" = config(env).paymentProvider === "newebpay" ? "twd" : "usd";
  const row = await first<{ total: number | null }>(
    env.DB,
    "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM payments WHERE owner_type = 'user' AND owner_id = ? AND kind = 'tip' AND status = 'paid' AND currency = ?",
    userId,
    currency,
  );
  return { total: row?.total ?? 0, currency };
}

/** Top-up tiers in the active provider's currency: NT$100 / 300 / 500 (NewebPay) or US$3 / 5 / 10 (Stripe). */
export function topupOptions(env: Env): { topupCurrency: "twd" | "usd"; topupOptionsCents: number[] } {
  return config(env).paymentProvider === "newebpay"
    ? { topupCurrency: "twd", topupOptionsCents: [...NEWEBPAY_PRICING.topupOptionsTwd] }
    : { topupCurrency: "usd", topupOptionsCents: [...TOPUP_OPTIONS_CENTS] };
}

/** CSV cell: quote everything and neutralise spreadsheet formula injection. */
export function csvCell(v: unknown): string {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

billing.get("/api/wallet/ledger.csv", async (c) => {
  const user = requireUser(c);
  const rows = await all<{ created_at: number; type: string; amount_micros: number; balance_after_micros: number; description: string; job_id: string | null }>(
    c.env.DB,
    "SELECT created_at, type, amount_micros, balance_after_micros, description, job_id FROM wallet_ledger WHERE user_id = ? ORDER BY created_at, rowid",
    user.id,
  );
  const lines = [["時間 (UTC)", "類型", "金額 USD", "餘額 USD", "說明", "工作"].map(csvCell).join(",")];
  for (const r of rows) lines.push([new Date(r.created_at).toISOString(), r.type, (r.amount_micros / 1e6).toFixed(6), (r.balance_after_micros / 1e6).toFixed(6), r.description, r.job_id ?? ""].map(csvCell).join(","));
  return new Response("\uFEFF" + lines.join("\r\n") + "\r\n", { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="inkspool-ledger.csv"`, "Cache-Control": "private, no-store" } });
});

const TopupBody = z.object({ cents: z.number().int(), returnTo: z.string().max(200).optional() });

billing.post("/api/wallet/topup", async (c) => {
  const user = requireUser(c);
  const { cents, returnTo } = await readJson(c, TopupBody);
  const tiers = topupOptions(c.env);
  if (!tiers.topupOptionsCents.includes(cents)) throw badRequest(tiers.topupCurrency === "twd" ? "儲值金額只能是 NT$100、NT$300 或 NT$500" : "儲值金額只能是 US$3、US$5 或 US$10", "bad_amount");
  if (!paymentsAvailable(c.env)) throw unavailable("付款服務尚未設定", "payments_unconfigured");
  const back = returnTo && /^\/(?!\/)[A-Za-z0-9/_\-?=&]*$/.test(returnTo) ? returnTo : "/wallet";
  const sep = back.includes("?") ? "&" : "?";
  const checkout = await startCheckout(c.env, {
    owner: { type: "user", id: user.id },
    kind: "topup",
    amountCents: cents,
    email: user.email,
    productName: tiers.topupCurrency === "twd" ? `墨軸錢包儲值 NT$${cents}` : `墨軸錢包儲值 US$${(cents / 100).toFixed(0)}`,
    description: "永不過期、不自動續費，每次只扣實際金額",
    successPath: `${back}${sep}topup=success`,
    cancelPath: `${back}${sep}topup=cancelled`,
  });
  return c.json({ checkoutUrl: checkout.url });
});

const TipBody = z.object({
  amount: z.number().int().positive(),
  recordId: z.string().regex(/^rec_[a-z2-9]{20}$/).optional(),
  jobId: z.string().regex(/^job_[a-z2-9]{20}$/).optional(),
  /** a general tip from the wallet page comes back there (no other return path is accepted) */
  returnTo: z.literal("/wallet").optional(),
});

/** Voluntary tip (自由打賞): one click straight into NewebPay (or Stripe), works for guests and users alike. */
billing.post("/api/tips", async (c) => {
  // per-network ceiling first: a fresh guest per request must not mint unlimited pending payments (audit M5)
  const ipHash = c.get("identity").ipHash;
  const perIp = config(c.env).abuse.tipsPerIpHourly;
  if (ipHash && perIp > 0 && !(await d1Limit(c.env.DB, `tip-ip:${ipHash}`, perIp, 3600_000))) throw new HttpError(429, "rate_limited", "操作太頻繁，請稍後再試");
  await ensureGuest(c);
  const owner = requireOwner(c);
  if (!(await checkLimit(c, "auth", `tip:${owner.id}`))) throw new HttpError(429, "rate_limited", "操作太頻繁，請稍後再試");
  const { amount, recordId: rawRecordId, jobId: rawJobId, returnTo } = await readJson(c, TipBody);
  const cfg = config(c.env);
  const twd = cfg.paymentProvider === "newebpay";
  const min = twd ? TIP_MIN_TWD : TIP_MIN_USD_CENTS;
  const max = twd ? TIP_MAX_TWD : TIP_MAX_USD_CENTS;
  if (amount < min || amount > max) {
    throw badRequest(twd ? `打賞金額需介於 NT$${min} 到 NT$${max.toLocaleString("en-US")} 之間` : `Tip must be between US$${(min / 100).toFixed(2)} and US$${(max / 100).toFixed(0)}`, "bad_amount");
  }
  if (!paymentsAvailable(c.env)) throw unavailable("付款服務尚未設定", "payments_unconfigured");
  let recordId = rawRecordId;
  let jobId = rawJobId;
  if (recordId) {
    const rec = await ownedRecord(c.env, recordId, owner);
    jobId = rec.job_id ?? jobId;
  } else if (jobId) {
    const job = await ownedJob(c.env, jobId, owner);
    if (job.record_id) recordId = job.record_id;
  }
  const basePath = recordId ? `/records/${recordId}` : jobId ? `/jobs/${jobId}` : (returnTo ?? "/wallet");
  const checkout = await startCheckout(c.env, {
    owner,
    kind: "tip",
    recordId,
    jobId,
    amountCents: amount,
    email: c.get("identity").user?.email ?? null,
    productName: twd ? `墨軸 Inkspool 隨喜打賞 NT$${amount}` : `Inkspool Tip US$${(amount / 100).toFixed(2)}`,
    description: "感謝支持墨軸 Inkspool",
    successPath: `${basePath}?tipped=${amount}`,
    cancelPath: basePath,
  });
  return c.json({ checkoutUrl: checkout.url, paymentId: checkout.paymentId });
});

interface StripeSession {
  id: string;
  object: string;
  amount_total: number | null;
  currency: string | null;
  payment_status: string;
  payment_intent: string | null;
  metadata?: Record<string, string>;
}

interface PaymentRow {
  id: string;
  owner_type: "user" | "guest";
  owner_id: string;
  kind: "job" | "topup" | "tip";
  job_id: string | null;
  record_id?: string | null;
  amount_cents: number;
  status: string;
  stripe_checkout_session_id: string | null;
}

async function onCheckoutPaid(env: Env, ctx: WaitUntil | null, s: StripeSession): Promise<string> {
  const paymentId = s.metadata?.paymentId;
  if (!paymentId) return "ignored: no payment id";
  const pay = await first<PaymentRow>(env.DB, "SELECT * FROM payments WHERE id = ?", paymentId);
  if (!pay || pay.stripe_checkout_session_id !== s.id) return "ignored: unknown session";
  // crashed after marking (audit M3): finish it, but only one request may (audit H2)
  if (pay.status === "paid" && (await paidButUnfulfilled(env, pay))) return (await claimFulfilment(env, pay.id)) ? fulfillPayment(env, ctx, { ...pay, currency: "usd" }) : "duplicate";
  if (pay.status !== "pending") return "duplicate";
  // Never trust amounts from anywhere but our own record.
  if (s.amount_total !== pay.amount_cents || (s.currency ?? "").toLowerCase() !== "usd") {
    log("error", "stripe.amount_mismatch", { paymentId, expected: pay.amount_cents, got: s.amount_total });
    await env.DB.prepare("UPDATE payments SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'pending'").bind(now(), pay.id).run();
    return "amount mismatch";
  }
  const marked = await env.DB.prepare("UPDATE payments SET status = 'paid', stripe_payment_intent_id = ?, updated_at = ? WHERE id = ? AND status = 'pending'").bind(s.payment_intent, now(), pay.id).run();
  if ((marked.meta.changes ?? 0) !== 1) return "duplicate";
  if (!(await claimFulfilment(env, pay.id))) return "duplicate";
  return fulfillPayment(env, ctx, { ...pay, currency: "usd" });
}

/**
 * After a payment row moved pending → paid (exactly once): credit a top-up or start the paid job.
 * Shared by Stripe and NewebPay. Amounts come from our own payment row, never from the provider.
 */
/**
 * A payment already marked paid whose fulfilment never landed (the worker crashed after marking it):
 * safe to fulfil again only where fulfilment is idempotent or provably not done (audit M3).
 */
/** A fulfilment claim older than this is treated as a crashed attempt and may be taken over. */
export const FULFIL_LEASE_MS = 2 * 60_000;

/**
 * Compare-and-set lock on payments.fulfilled_at (audit H2): NewebPay sends NotifyURL and ReturnURL at
 * nearly the same moment, and a payer can replay their signed Return form. Exactly one request wins
 * the right to fulfil; a stale claim (the winner crashed) can be taken over after FULFIL_LEASE_MS.
 */
export async function claimFulfilment(env: Env, paymentId: string, t = now()): Promise<boolean> {
  const r = await env.DB.prepare("UPDATE payments SET fulfilled_at = ?1 WHERE id = ?2 AND (fulfilled_at IS NULL OR fulfilled_at < ?3)").bind(t, paymentId, t - FULFIL_LEASE_MS).run();
  return (r.meta.changes ?? 0) === 1;
}

export async function paidButUnfulfilled(env: Env, pay: PaymentRow): Promise<boolean> {
  if (pay.kind === "tip") return false;
  if (pay.kind === "topup") return true; // credit() is idempotent on topup:<id>
  if (!pay.job_id) return false;
  const job = await first<{ status: string; preview: number; record_id: string | null }>(env.DB, "SELECT status, preview, record_id FROM jobs WHERE id = ?", pay.job_id);
  if (!job) return false;
  if (job.status === "awaiting_payment") return true;
  if (job.preview && job.status === "completed" && job.record_id) {
    const rec = await first<{ payment_status: string }>(env.DB, "SELECT payment_status FROM records WHERE id = ?", job.record_id);
    return rec?.payment_status === "unpaid";
  }
  return false;
}

export async function fulfillPayment(env: Env, ctx: WaitUntil | null, pay: PaymentRow & { currency: string }): Promise<string> {
  if (pay.kind === "tip") return "tip received";
  if (pay.kind === "topup") {
    if (pay.owner_type !== "user") return "ignored: guest topup";
    const twd = pay.currency === "twd";
    const micros = twd ? twdToMicros(pay.amount_cents, config(env).usdTwdRate) : pay.amount_cents * 10_000;
    await credit(env.DB, { userId: pay.owner_id, type: "topup", amountMicros: micros, description: twd ? `儲值 NT$${pay.amount_cents}` : `儲值 US$${(pay.amount_cents / 100).toFixed(2)}`, paymentId: pay.id, idempotencyKey: `topup:${pay.id}` });
    await settleOwed(env, pay.owner_id);
    return "wallet credited";
  }
  if (pay.job_id) {
    const job = await first<{ status: string; preview: number }>(env.DB, "SELECT status, preview FROM jobs WHERE id = ?", pay.job_id);
    if (job?.preview && job.status === "completed") {
      const u = await unlockPreviewRecord(env, pay.job_id, pay);
      return u === "unlocked" ? "record unlocked" : u === "already_paid_credited" ? "refunded duplicate unlock to wallet" : "unlock not ready";
    }
    if (job?.status === "awaiting_payment") {
      await env.DB.prepare("UPDATE jobs SET payment_status = 'paid', updated_at = ? WHERE id = ?").bind(now(), pay.job_id).run();
      await transition(env.DB, pay.job_id, "awaiting_payment", "queued", "付款完成，開始處理");
      await dispatchJob(env, ctx, pay.job_id);
      return "job queued";
    }
    // Paid for a cancelled/expired job: give the money back automatically.
    await env.DB.prepare("UPDATE jobs SET payment_method = 'checkout', payment_status = 'paid' WHERE id = ?").bind(pay.job_id).run();
    await refundJob(env, pay.job_id, "paid_after_cancel");
    return "refunded late payment";
  }
  return "ignored";
}

/**
 * Verified, idempotent Stripe webhook handling. Shared by the real webhook route and the mock
 * checkout page (which signs its event with the same secret), so verification is always exercised.
 */
export async function handleStripeWebhook(env: Env, ctx: WaitUntil | null, raw: string, signature: string | null | undefined): Promise<{ status: number; body: Record<string, unknown> }> {
  const secret = webhookSecret(env);
  if (!secret) return { status: 503, body: { error: "webhook not configured" } };
  const check = await verifyStripeSignature(raw, signature, secret);
  if (!check.ok) return { status: 400, body: { error: check.reason } };
  let event: { id: string; type: string; data: { object: StripeSession & { payment_intent?: string; amount_refunded?: number } } };
  try {
    event = JSON.parse(raw);
  } catch {
    return { status: 400, body: { error: "bad json" } };
  }
  if (!/^evt_[A-Za-z0-9_]+$/.test(event.id ?? "")) return { status: 400, body: { error: "bad event id" } };
  const ins = await env.DB.prepare("INSERT OR IGNORE INTO stripe_events (id, type, received_at) VALUES (?, ?, ?)").bind(event.id, event.type, now()).run();
  if ((ins.meta.changes ?? 0) === 0) {
    const prev = await first<{ status: string }>(env.DB, "SELECT status FROM stripe_events WHERE id = ?", event.id);
    if (prev?.status === "processed" || prev?.status === "ignored") return { status: 200, body: { received: true, duplicate: true } };
  }
  try {
    let result = "ignored";
    const obj = event.data?.object;
    if ((event.type === "checkout.session.completed" && obj?.payment_status === "paid") || event.type === "checkout.session.async_payment_succeeded") {
      result = await onCheckoutPaid(env, ctx, obj);
    } else if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
      const pay = await first<PaymentRow>(env.DB, "SELECT * FROM payments WHERE stripe_checkout_session_id = ?", obj.id);
      if (pay && pay.status === "pending") {
        await env.DB.prepare("UPDATE payments SET status = 'expired', updated_at = ? WHERE id = ?").bind(now(), pay.id).run();
        if (pay.kind === "job" && pay.job_id) await transition(env.DB, pay.job_id, "awaiting_payment", "draft", "付款未完成，可以重新選擇付款方式").catch(() => false);
        result = "expired";
      }
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE stripe_events SET status = ?, processed_at = ? WHERE id = ?").bind(result.startsWith("ignored") ? "ignored" : "processed", now(), event.id),
      auditStmt(env.DB, { actorType: "stripe", action: `stripe.${event.type}`, targetType: "stripe_event", targetId: event.id, meta: { result } }),
    ]);
    return { status: 200, body: { received: true, result } };
  } catch (err) {
    log("error", "stripe.webhook_failed", { eventId: event.id, error: String(err) });
    await env.DB.prepare("UPDATE stripe_events SET status = 'failed', error = ? WHERE id = ?").bind(String(err).slice(0, 300), event.id).run();
    // 500 → Stripe retries; the event row lets the retry proceed.
    return { status: 500, body: { error: "processing failed" } };
  }
}

billing.post("/api/webhooks/stripe", async (c) => {
  const len = Number(c.req.header("content-length") ?? "0");
  if (len > 512 * 1024) throw new HttpError(413, "too_large", "payload too large");
  const raw = await c.req.text();
  const r = await handleStripeWebhook(c.env, c.executionCtx, raw, c.req.header("stripe-signature"));
  return c.json(r.body, r.status as 200);
});

