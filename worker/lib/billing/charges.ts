import { config, type Env } from "../../env";
import { checkoutRefundCents, formatUsd, microsToCentsCeil, type Quote, type Receipt } from "../../../shared/pricing";
import { all, auditStmt, first, now, parseJson } from "../db";
import { randomId } from "../security/crypto";
import { log } from "../security/redact";
import { applyWalletOps } from "./wallet";
import { MockStripeGateway, StripeGateway, type PaymentGateway } from "./stripe";

export function paymentGateway(env: Env): PaymentGateway | null {
  const cfg = config(env);
  if (cfg.mock) return new MockStripeGateway(cfg.appUrl);
  if (env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET) return new StripeGateway(env.STRIPE_SECRET_KEY);
  return null;
}

/** Webhook secret; mock mode uses a fixed local secret so the signed mock webhook verifies. */
export function webhookSecret(env: Env): string | null {
  if (env.STRIPE_WEBHOOK_SECRET) return env.STRIPE_WEBHOOK_SECRET;
  return config(env).mock ? "whsec_inkspool_local_mock_only" : null;
}

interface JobPayRow {
  id: string;
  owner_type: "user" | "guest";
  owner_id: string;
  quote_micros: number;
  payment_method: string | null;
  payment_status: string;
}

/** Hold the quote cap from the wallet (atomic). */
export async function holdFromWallet(env: Env, job: JobPayRow, userId: string): Promise<boolean> {
  const [ok] = await applyWalletOps(env.DB, [
    { userId, type: "hold", amountMicros: -job.quote_micros, description: `預留：記錄工作 ${job.id.slice(-6)}（上限 ${formatUsd(job.quote_micros)}）`, jobId: job.id, idempotencyKey: `hold:${job.id}` },
  ]);
  if (ok) {
    await env.DB.batch([
      env.DB.prepare("UPDATE jobs SET payment_method = 'wallet', payment_status = 'held', updated_at = ? WHERE id = ?").bind(now(), job.id),
      auditStmt(env.DB, { actorType: "user", actorId: userId, action: "job.wallet_hold", targetType: "job", targetId: job.id, meta: { micros: job.quote_micros } }),
    ]);
  }
  return ok!;
}

export interface CheckoutStart {
  paymentId: string;
  url: string;
}

export async function startCheckout(
  env: Env,
  opts: { owner: { type: "user" | "guest"; id: string }; kind: "job" | "topup"; jobId?: string; amountCents: number; email?: string | null; productName: string; description: string; successPath: string; cancelPath: string },
): Promise<CheckoutStart> {
  const gw = paymentGateway(env);
  if (!gw) throw new Error("payments not configured");
  const cfg = config(env);
  const paymentId = randomId("pay");
  const t = now();
  await env.DB.prepare("INSERT INTO payments (id, owner_type, owner_id, kind, job_id, amount_cents, currency, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'usd', 'pending', ?, ?)")
    .bind(paymentId, opts.owner.type, opts.owner.id, opts.kind, opts.jobId ?? null, opts.amountCents, t, t)
    .run();
  const session = await gw.createCheckout({
    paymentId,
    amountCents: opts.amountCents,
    productName: opts.productName,
    description: opts.description,
    successUrl: new URL(opts.successPath, cfg.appUrl).toString(),
    cancelUrl: new URL(opts.cancelPath, cfg.appUrl).toString(),
    customerEmail: opts.email ?? null,
    metadata: { paymentId, kind: opts.kind, ...(opts.jobId ? { jobId: opts.jobId } : {}) },
  });
  await env.DB.prepare("UPDATE payments SET stripe_checkout_session_id = ?, updated_at = ? WHERE id = ?").bind(session.id, now(), paymentId).run();
  if (opts.jobId) await env.DB.prepare("UPDATE jobs SET payment_method = 'checkout', payment_status = 'pending', updated_at = ? WHERE id = ?").bind(now(), opts.jobId).run();
  return { paymentId, url: session.url };
}

interface PaymentRow {
  id: string;
  owner_type: "user" | "guest";
  owner_id: string;
  kind: "job" | "topup";
  job_id: string | null;
  amount_cents: number;
  stripe_payment_intent_id: string | null;
  status: string;
  refunded_cents: number;
}

/**
 * Settle a completed job at its exact cost (never above the quote cap).
 * Wallet: release the hold and debit the exact amount (one transaction).
 * Checkout: refund what was paid above the exact cost (but not below Stripe's floor).
 */
export async function settleJob(env: Env, jobId: string, receipt: Receipt): Promise<void> {
  const job = await first<JobPayRow>(env.DB, "SELECT id, owner_type, owner_id, quote_micros, payment_method, payment_status FROM jobs WHERE id = ?", jobId);
  if (!job || job.payment_status === "settled") return;
  const total = receipt.totalMicros;
  if (job.payment_method === "wallet" && job.payment_status === "held" && job.owner_type === "user") {
    await applyWalletOps(
      env.DB,
      [
        { userId: job.owner_id, type: "release", amountMicros: job.quote_micros, description: `釋放預留：記錄工作 ${jobId.slice(-6)}`, jobId, idempotencyKey: `release:${jobId}` },
        { userId: job.owner_id, type: "debit", amountMicros: -total, description: `記錄工作 ${jobId.slice(-6)} 實際費用`, jobId, idempotencyKey: `debit:${jobId}` },
      ],
      [
        env.DB.prepare("UPDATE jobs SET payment_status = 'settled', final_cost_micros = ?, updated_at = ? WHERE id = ?").bind(total, now(), jobId),
        auditStmt(env.DB, { actorType: "system", action: "job.settled", targetType: "job", targetId: jobId, meta: { method: "wallet", total, cap: job.quote_micros } }),
      ],
    );
    return;
  }
  if (job.payment_method === "checkout") {
    const pay = await first<PaymentRow>(env.DB, "SELECT * FROM payments WHERE job_id = ? AND kind = 'job' AND status IN ('paid','partially_refunded') ORDER BY created_at DESC LIMIT 1", jobId);
    let refundCents = 0;
    if (pay?.stripe_payment_intent_id) {
      refundCents = checkoutRefundCents(pay.amount_cents - pay.refunded_cents, total, config(env).rates);
      if (refundCents > 0) {
        try {
          await paymentGateway(env)!.refund(pay.stripe_payment_intent_id, refundCents, `settle:${jobId}`);
        } catch (err) {
          log("error", "refund.failed", { jobId, error: String(err) });
          refundCents = 0;
        }
      }
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE jobs SET payment_status = 'settled', final_cost_micros = ?, updated_at = ? WHERE id = ?").bind(total, now(), jobId),
      ...(pay && refundCents > 0
        ? [env.DB.prepare("UPDATE payments SET refunded_cents = refunded_cents + ?, status = 'partially_refunded', updated_at = ? WHERE id = ?").bind(refundCents, now(), pay.id)]
        : []),
      auditStmt(env.DB, { actorType: "system", action: "job.settled", targetType: "job", targetId: jobId, meta: { method: "checkout", total, refundCents } }),
    ]);
    return;
  }
  await env.DB.prepare("UPDATE jobs SET payment_status = 'settled', final_cost_micros = ?, updated_at = ? WHERE id = ?").bind(total, now(), jobId).run();
}

/** Failed jobs are never charged: release the whole hold or refund the whole payment. */
export async function refundJob(env: Env, jobId: string, reason: string): Promise<void> {
  const job = await first<JobPayRow>(env.DB, "SELECT id, owner_type, owner_id, quote_micros, payment_method, payment_status FROM jobs WHERE id = ?", jobId);
  if (!job || job.payment_status === "refunded" || job.payment_status === "settled") return;
  if (job.payment_method === "wallet" && job.payment_status === "held" && job.owner_type === "user") {
    await applyWalletOps(
      env.DB,
      [{ userId: job.owner_id, type: "refund", amountMicros: job.quote_micros, description: `退回：記錄工作 ${jobId.slice(-6)} 沒有完成`, jobId, idempotencyKey: `refund:${jobId}` }],
      [
        env.DB.prepare("UPDATE jobs SET payment_status = 'refunded', final_cost_micros = 0, updated_at = ? WHERE id = ?").bind(now(), jobId),
        auditStmt(env.DB, { actorType: "system", action: "job.refunded", targetType: "job", targetId: jobId, meta: { method: "wallet", reason } }),
      ],
    );
    return;
  }
  if (job.payment_method === "checkout") {
    const pays = await all<PaymentRow>(env.DB, "SELECT * FROM payments WHERE job_id = ? AND kind = 'job' AND status IN ('paid','partially_refunded')", jobId);
    for (const pay of pays) {
      const remaining = pay.amount_cents - pay.refunded_cents;
      if (remaining <= 0 || !pay.stripe_payment_intent_id) continue;
      await paymentGateway(env)!.refund(pay.stripe_payment_intent_id, remaining, `fail:${jobId}:${pay.id}`);
      await env.DB.prepare("UPDATE payments SET refunded_cents = amount_cents, status = 'refunded', updated_at = ? WHERE id = ?").bind(now(), pay.id).run();
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE jobs SET payment_status = 'refunded', final_cost_micros = 0, updated_at = ? WHERE id = ?").bind(now(), jobId),
      auditStmt(env.DB, { actorType: "system", action: "job.refunded", targetType: "job", targetId: jobId, meta: { method: "checkout", reason } }),
    ]);
  }
}

export function quoteOf(raw: string | null): Quote | null {
  return parseJson<Quote | null>(raw, null);
}

export function checkoutCentsForQuote(q: Quote): number {
  return Math.max(microsToCentsCeil(q.capMicros), q.stripe.floorCents);
}
