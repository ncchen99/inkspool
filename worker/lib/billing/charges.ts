import { config, type Env } from "../../env";
import { checkoutRefundCents, formatUsd, microsToCentsCeil, type Quote, type Receipt } from "../../../shared/pricing";
import { all, auditStmt, first, now, parseJson } from "../db";
import { randomId } from "../security/crypto";
import { log } from "../security/redact";
import { applyWalletOps } from "./wallet";
import { twdToMicros } from "./newebpay";
import { MockStripeGateway, StripeGateway, type PaymentGateway } from "./stripe";
import { settleFreeReservation } from "../security/guards";

/** Can the active provider take a payment right now? */
export function paymentsAvailable(env: Env): boolean {
  const cfg = config(env);
  return cfg.paymentProvider === "newebpay" ? !!cfg.newebpay : !!paymentGateway(env);
}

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
  opts: { owner: { type: "user" | "guest"; id: string }; kind: "job" | "topup" | "tip"; jobId?: string; recordId?: string; amountCents: number; email?: string | null; productName: string; description: string; successPath: string; cancelPath: string },
): Promise<CheckoutStart> {
  if (config(env).paymentProvider === "newebpay") return startNewebpayCheckout(env, opts);
  const gw = paymentGateway(env);
  if (!gw) throw new Error("payments not configured");
  const cfg = config(env);
  const paymentId = randomId("pay");
  const t = now();
  await env.DB.prepare("INSERT INTO payments (id, owner_type, owner_id, kind, job_id, record_id, amount_cents, currency, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'usd', 'pending', ?, ?)")
    .bind(paymentId, opts.owner.type, opts.owner.id, opts.kind, opts.jobId ?? null, opts.recordId ?? null, opts.amountCents, t, t)
    .run();
  const session = await gw.createCheckout({
    paymentId,
    amountCents: opts.amountCents,
    productName: opts.productName,
    description: opts.description,
    successUrl: new URL(opts.successPath, cfg.appUrl).toString(),
    cancelUrl: new URL(opts.cancelPath, cfg.appUrl).toString(),
    customerEmail: opts.email ?? null,
    metadata: { paymentId, kind: opts.kind, ...(opts.jobId ? { jobId: opts.jobId } : {}), ...(opts.recordId ? { recordId: opts.recordId } : {}) },
  });
  await env.DB.prepare("UPDATE payments SET stripe_checkout_session_id = ?, updated_at = ? WHERE id = ?").bind(session.id, now(), paymentId).run();
  if (opts.kind === "job" && opts.jobId) await env.DB.prepare("UPDATE jobs SET payment_method = 'checkout', payment_status = 'pending', updated_at = ? WHERE id = ?").bind(now(), opts.jobId).run();
  return { paymentId, url: session.url };
}

/**
 * NewebPay: the payment row stores whole TWD (currency 'twd'); MerchantOrderNo is the payment id.
 * The browser is sent to our own page that auto-posts the signed MPG form to the gateway.
 * `amountCents` here means the provider's minor unit: whole New Taiwan dollars.
 */
async function startNewebpayCheckout(
  env: Env,
  opts: { owner: { type: "user" | "guest"; id: string }; kind: "job" | "topup" | "tip"; jobId?: string; recordId?: string; amountCents: number },
): Promise<CheckoutStart> {
  if (!config(env).newebpay) throw new Error("payments not configured");
  const paymentId = randomId("pay");
  const t = now();
  await env.DB.prepare(
    "INSERT INTO payments (id, owner_type, owner_id, kind, job_id, record_id, amount_cents, currency, provider, provider_order_no, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'twd', 'newebpay', ?, 'pending', ?, ?)",
  )
    .bind(paymentId, opts.owner.type, opts.owner.id, opts.kind, opts.jobId ?? null, opts.recordId ?? null, opts.amountCents, paymentId, t, t)
    .run();
  if (opts.kind === "job" && opts.jobId) await env.DB.prepare("UPDATE jobs SET payment_method = 'checkout', payment_status = 'pending', updated_at = ? WHERE id = ?").bind(now(), opts.jobId).run();
  return { paymentId, url: new URL(`/api/billing/newebpay/checkout/${paymentId}`, config(env).appUrl).toString() };
}

/** Total paid voluntary tips for a record or its job, in the active payment provider's currency. */
export async function tipsTotalFor(env: Env, ref: { recordId?: string | null; jobId?: string | null }): Promise<{ total: number; currency: "twd" | "usd" }> {
  const currency: "twd" | "usd" = config(env).paymentProvider === "newebpay" ? "twd" : "usd";
  const conds: string[] = [];
  const params: unknown[] = [currency];
  if (ref.recordId) {
    conds.push("record_id = ?");
    params.push(ref.recordId);
  }
  if (ref.jobId) {
    conds.push("job_id = ?");
    params.push(ref.jobId);
  }
  if (!conds.length) return { total: 0, currency };
  const row = await first<{ total: number | null }>(env.DB, `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM payments WHERE kind = 'tip' AND status = 'paid' AND currency = ? AND (${conds.join(" OR ")})`, ...params);
  return { total: row?.total ?? 0, currency };
}

/**
 * Give money back as Inkspool credit (NewebPay MPG has no partial refund): signed-in users get wallet
 * balance; guests get owner credit that moves into the wallet when they sign in.
 */
export async function creditBack(env: Env, owner: { type: "user" | "guest"; id: string }, micros: number, description: string, idempotencyKey: string, jobId: string, paymentId: string, extra: D1PreparedStatement[] = []): Promise<boolean> {
  if (micros <= 0) {
    if (extra.length) await env.DB.batch(extra);
    return true;
  }
  if (owner.type === "user") {
    const [ok] = await applyWalletOps(env.DB, [{ userId: owner.id, type: "refund", amountMicros: micros, description, jobId, paymentId, idempotencyKey }], extra);
    return !!ok;
  }
  // Same guarded pattern as the wallet (audit H2): the ledger row is unique per idempotency key, and
  // the balance moves only if this exact row was inserted, so a replayed notify can never credit twice.
  const ledgerId = randomId("gcl");
  const t = now();
  const results = await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO guest_credit_ledger (id, guest_id, amount_micros, idempotency_key, job_id, payment_id, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(
      ledgerId,
      owner.id,
      micros,
      idempotencyKey,
      jobId,
      paymentId,
      description,
      t,
    ),
    env.DB.prepare(
      `INSERT INTO owner_balances (owner_type, owner_id, owed_micros, credit_micros, updated_at)
         SELECT 'guest', ?1, 0, ?2, ?3 WHERE EXISTS (SELECT 1 FROM guest_credit_ledger WHERE id = ?4)
       ON CONFLICT(owner_type, owner_id) DO UPDATE SET credit_micros = credit_micros + excluded.credit_micros, updated_at = excluded.updated_at`,
    ).bind(owner.id, micros, t, ledgerId),
    ...extra,
  ]);
  return (results[0]!.meta.changes ?? 0) === 1;
}

/** Move a guest's credit into the user's wallet (called when the guest's work is claimed). */
export async function moveGuestCredit(env: Env, guestId: string, userId: string): Promise<number> {
  const row = await first<{ credit_micros: number }>(env.DB, "SELECT credit_micros FROM owner_balances WHERE owner_type = 'guest' AND owner_id = ?", guestId);
  const micros = row?.credit_micros ?? 0;
  if (micros <= 0) return 0;
  const [ok] = await applyWalletOps(
    env.DB,
    [{ userId, type: "refund", amountMicros: micros, description: "訪客時的付款餘額轉入錢包", idempotencyKey: `guest-credit:${guestId}:${userId}` }],
    [env.DB.prepare("UPDATE owner_balances SET credit_micros = 0, updated_at = ? WHERE owner_type = 'guest' AND owner_id = ? AND credit_micros = ?").bind(now(), guestId, micros)],
  );
  return ok ? micros : 0;
}

interface PaymentRow {
  id: string;
  owner_type: "user" | "guest";
  owner_id: string;
  kind: "job" | "topup" | "tip";
  job_id: string | null;
  record_id?: string | null;
  amount_cents: number;
  stripe_payment_intent_id: string | null;
  status: string;
  refunded_cents: number;
  provider: string;
  currency: string;
}

/**
 * Settle a completed job at its exact cost (never above the quote cap).
 * Free: record the actual cost for display and keep payment_status = 'waived'.
 * Wallet: release the hold and debit the exact amount (one transaction).
 * Checkout: refund what was paid above the exact cost (but not below Stripe's floor).
 */
export async function settleJob(env: Env, jobId: string, receipt: Receipt): Promise<void> {
  const job = await first<JobPayRow & { preview: number; final_cost_micros: number | null }>(env.DB, "SELECT id, owner_type, owner_id, quote_micros, payment_method, payment_status, preview, final_cost_micros FROM jobs WHERE id = ?", jobId);
  if (!job || job.payment_status === "settled") return;
  const total = receipt.totalMicros;
  if (job.payment_method === "free") {
    if (job.final_cost_micros != null && job.payment_status === "waived") return;
    // give back to the daily breaker whatever the cap over-reserved (audit C1)
    await settleFreeReservation(env, jobId, total).catch((err) => log("warn", "budget.settle_failed", { jobId, error: String(err) }));
    await env.DB.batch([
      env.DB.prepare("UPDATE jobs SET payment_status = 'waived', final_cost_micros = ?, updated_at = ? WHERE id = ?").bind(total, now(), jobId),
      auditStmt(env.DB, { actorType: "system", action: "job.free_settled", targetType: "job", targetId: jobId, meta: { total } }),
    ]);
    return;
  }
  if (job.preview) {
    // generate-then-pay: remember the exact cost; the record unlocks when it is paid
    await env.DB.batch([
      env.DB.prepare("UPDATE jobs SET final_cost_micros = ?, updated_at = ? WHERE id = ?").bind(total, now(), jobId),
      auditStmt(env.DB, { actorType: "system", action: "job.preview_ready", targetType: "job", targetId: jobId, meta: { total } }),
    ]);
    return;
  }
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
    if (pay?.provider === "newebpay") {
      // paid whole TWD; the difference above the exact cost comes back as credit
      const paidMicros = twdToMicros(pay.amount_cents - pay.refunded_cents, config(env).usdTwdRate);
      const back = Math.max(0, paidMicros - total);
      const backTwd = Math.floor((back / 1_000_000) * config(env).usdTwdRate);
      await creditBack(env, { type: job.owner_type, id: job.owner_id }, back, `記錄工作 ${jobId.slice(-6)} 多付的部分轉為錢包餘額`, `settle-credit:${jobId}`, jobId, pay.id, [
        env.DB.prepare("UPDATE jobs SET payment_status = 'settled', final_cost_micros = ?, updated_at = ? WHERE id = ?").bind(total, now(), jobId),
        ...(back > 0 ? [env.DB.prepare("UPDATE payments SET refunded_cents = refunded_cents + ?, status = 'partially_refunded', updated_at = ? WHERE id = ?").bind(backTwd, now(), pay.id)] : []),
        auditStmt(env.DB, { actorType: "system", action: "job.settled", targetType: "job", targetId: jobId, meta: { method: "newebpay", total, creditedMicros: back } }),
      ]);
      return;
    }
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
  if (job.payment_method === "free") {
    // nothing to refund; release the daily reservation except what the failed run already spent
    const spent = await first<{ micros: number }>(env.DB, "SELECT COALESCE(SUM(amount_micros), 0) AS micros FROM cost_events WHERE job_id = ?", jobId);
    await settleFreeReservation(env, jobId, spent?.micros ?? 0).catch((err) => log("warn", "budget.settle_failed", { jobId, error: String(err) }));
    return;
  }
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
    for (const pay of pays.filter((p) => p.provider === "newebpay")) {
      const remaining = pay.amount_cents - pay.refunded_cents;
      if (remaining <= 0) continue;
      await creditBack(env, { type: job.owner_type, id: job.owner_id }, twdToMicros(remaining, config(env).usdTwdRate), `記錄工作 ${jobId.slice(-6)} 沒有完成，付款轉為錢包餘額`, `fail-credit:${jobId}:${pay.id}`, jobId, pay.id, [
        env.DB.prepare("UPDATE payments SET refunded_cents = amount_cents, status = 'refunded', updated_at = ? WHERE id = ?").bind(now(), pay.id),
      ]);
    }
    for (const pay of pays.filter((p) => p.provider !== "newebpay")) {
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

/**
 * Unlock a generate-then-pay preview after its exact cost was paid (checkout) — atomically flips the
 * record to 'paid' and settles the job. Anything paid above the exact cost (whole-dollar rounding, Stripe's floor) comes back
 * as wallet credit. Returns false if there was nothing to unlock.
 */
export type UnlockResult = "unlocked" | "already_paid_credited" | "not_ready";

export async function unlockPreviewRecord(env: Env, jobId: string, pay: { id: string; amount_cents: number; currency: string }): Promise<UnlockResult> {
  const job = await first<{ id: string; owner_type: "user" | "guest"; owner_id: string; record_id: string | null; final_cost_micros: number | null; preview: number }>(
    env.DB,
    "SELECT id, owner_type, owner_id, record_id, final_cost_micros, preview FROM jobs WHERE id = ?",
    jobId,
  );
  if (!job?.preview || !job.record_id || job.final_cost_micros == null) return "not_ready";
  const total = job.final_cost_micros;
  const paidMicros = pay.currency === "twd" ? twdToMicros(pay.amount_cents, config(env).usdTwdRate) : pay.amount_cents * 10_000;
  const flip = await env.DB.prepare("UPDATE records SET payment_status = 'paid', unlocked_by_payment_id = ?, updated_at = ? WHERE id = ? AND payment_status = 'unpaid'").bind(pay.id, now(), job.record_id).run();
  if ((flip.meta.changes ?? 0) !== 1) {
    // re-entrant fulfil of the very payment that unlocked it (Notify and Return racing): nothing to do (audit H2)
    const rec = await first<{ unlocked_by_payment_id: string | null }>(env.DB, "SELECT unlocked_by_payment_id FROM records WHERE id = ?", job.record_id);
    if (rec?.unlocked_by_payment_id === pay.id) return "unlocked";
    // already unlocked (second tab, or wallet + card): this payment bought nothing, credit it back in
    // full — keyed per payment, so a retry of the same notify can never credit twice (audit M1)
    await creditBack(env, { type: job.owner_type, id: job.owner_id }, paidMicros, `紀錄 ${job.record_id.slice(-6)} 已解鎖，重複付款轉為錢包餘額`, `unlock-dup:${pay.id}`, jobId, pay.id, [
      auditStmt(env.DB, { actorType: "system", action: "record.unlock_duplicate", targetType: "payment", targetId: pay.id, meta: { jobId, paidMicros } }),
    ]);
    return "already_paid_credited";
  }
  await creditBack(env, { type: job.owner_type, id: job.owner_id }, Math.max(0, paidMicros - total), `紀錄 ${job.record_id.slice(-6)} 解鎖：多付的部分轉為錢包餘額`, `unlock-credit:${jobId}`, jobId, pay.id, [
    env.DB.prepare("UPDATE jobs SET payment_method = 'checkout', payment_status = 'settled', updated_at = ? WHERE id = ?").bind(now(), jobId),
    auditStmt(env.DB, { actorType: "system", action: "record.unlocked", targetType: "record", targetId: job.record_id, meta: { jobId, total, paidMicros } }),
  ]);
  return "unlocked";
}
