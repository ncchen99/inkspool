import type { Env } from "../../env";
import { config } from "../../env";
import { formatUsd } from "../../../shared/pricing";
import { first, now } from "../db";
import { HttpError } from "../http";
import { applyWalletOps } from "../billing/wallet";

/**
 * AI revisions are billed at exact pass-through Claude cost (no tip). Funding order:
 *  1. wallet balance (signed-in users) — debited after the turn with the exact amount;
 *  2. otherwise the charge accrues on the owner (owner_balances), capped at Stripe's $0.50 floor,
 *     and is deducted automatically from the next wallet top-up.
 */
export interface Funding {
  mode: "wallet" | "owe";
}

export async function owedMicros(env: Env, owner: { type: "user" | "guest"; id: string }): Promise<number> {
  const row = await first<{ owed_micros: number }>(env.DB, "SELECT owed_micros FROM owner_balances WHERE owner_type = ? AND owner_id = ?", owner.type, owner.id);
  return row?.owed_micros ?? 0;
}

/**
 * Wallet funding needs the full cap available. Accrual is gated on the estimate: a single turn can
 * overshoot by at most its max_tokens bound, after which further accrual is refused until settled.
 */
export async function preflight(env: Env, owner: { type: "user" | "guest"; id: string }, capMicros: number, estimateMicros = capMicros): Promise<Funding> {
  if (owner.type === "user") {
    const u = await first<{ wallet_balance_micros: number }>(env.DB, "SELECT wallet_balance_micros FROM users WHERE id = ?", owner.id);
    if ((u?.wallet_balance_micros ?? 0) >= capMicros) return { mode: "wallet" };
  }
  const owed = await owedMicros(env, owner);
  const floor = config(env).rates.stripeFloor;
  if (owed + estimateMicros <= floor) return { mode: "owe" };
  throw new HttpError(
    402,
    owner.type === "user" ? "topup_required" : "login_required",
    owner.type === "user"
      ? `這次修改最多 ${formatUsd(capMicros)}，錢包餘額不夠。儲值後未付的 ${formatUsd(owed)} 會自動扣除。`
      : `AI 修改累積的費用已接近 ${formatUsd(floor)}，請登入並儲值錢包後繼續（手動編輯一直免費）。`,
  );
}

export async function chargeRevision(env: Env, owner: { type: "user" | "guest"; id: string }, funding: Funding, amountMicros: number, recordId: string, messageId: string): Promise<"wallet" | "owe" | "free"> {
  if (amountMicros <= 0) return "free";
  if (funding.mode === "wallet" && owner.type === "user") {
    const [ok] = await applyWalletOps(env.DB, [
      { userId: owner.id, type: "debit", amountMicros: -amountMicros, description: `AI 修改：記錄 ${recordId.slice(-6)}`, idempotencyKey: `revision:${messageId}` },
    ]);
    if (ok) return "wallet";
  }
  await env.DB.prepare(
    `INSERT INTO owner_balances (owner_type, owner_id, owed_micros, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(owner_type, owner_id) DO UPDATE SET owed_micros = owed_micros + excluded.owed_micros, updated_at = excluded.updated_at`,
  )
    .bind(owner.type, owner.id, amountMicros, now())
    .run();
  return "owe";
}

/** After a top-up: pay off accrued revision charges from the wallet. */
export async function settleOwed(env: Env, userId: string): Promise<number> {
  const owed = await owedMicros(env, { type: "user", id: userId });
  if (owed <= 0) return 0;
  const u = await first<{ wallet_balance_micros: number }>(env.DB, "SELECT wallet_balance_micros FROM users WHERE id = ?", userId);
  const pay = Math.min(owed, u?.wallet_balance_micros ?? 0);
  if (pay <= 0) return 0;
  const [ok] = await applyWalletOps(
    env.DB,
    [{ userId, type: "debit", amountMicros: -pay, description: "AI 修改累積費用", idempotencyKey: `owed:${userId}:${now()}` }],
    [env.DB.prepare("UPDATE owner_balances SET owed_micros = owed_micros - ?, updated_at = ? WHERE owner_type = 'user' AND owner_id = ? AND owed_micros >= ?").bind(pay, now(), userId, pay)],
  );
  return ok ? pay : 0;
}

/** Guest → user claim: merge any accrued balance into the user's row, then clear the guest's row. */
export function mergeOwedStatements(db: D1Database, guestId: string, userId: string): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `INSERT INTO owner_balances (owner_type, owner_id, owed_micros, updated_at)
         SELECT 'user', ?, owed_micros, ? FROM owner_balances WHERE owner_type = 'guest' AND owner_id = ? AND owed_micros > 0
         ON CONFLICT(owner_type, owner_id) DO UPDATE SET owed_micros = owed_micros + excluded.owed_micros, updated_at = excluded.updated_at`,
      )
      .bind(userId, now(), guestId),
    db.prepare("UPDATE owner_balances SET owed_micros = 0, updated_at = ? WHERE owner_type = 'guest' AND owner_id = ?").bind(now(), guestId),
  ];
}
