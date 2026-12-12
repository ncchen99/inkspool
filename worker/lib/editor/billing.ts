import type { Env } from "../../env";
import { first, now } from "../db";
import { applyWalletOps } from "../billing/wallet";

/**
 * AI revisions are free in voluntary-tipping mode: costs are still tracked in cost_events and
 * returned to the UI for transparency, without blocking on wallet balance or accruing debt.
 */
export interface Funding {
  mode: "free" | "wallet" | "owe";
  /** owe mode: estimate already added to owed_micros at preflight (atomic, so parallel turns can't pass the cap) */
  reservedMicros?: number;
}

export async function owedMicros(env: Env, owner: { type: "user" | "guest"; id: string }): Promise<number> {
  const row = await first<{ owed_micros: number }>(env.DB, "SELECT owed_micros FROM owner_balances WHERE owner_type = ? AND owner_id = ?", owner.type, owner.id);
  return row?.owed_micros ?? 0;
}

export async function preflight(_env: Env, _owner: { type: "user" | "guest"; id: string }, _capMicros: number, _estimateMicros = _capMicros): Promise<Funding> {
  return { mode: "free" };
}

export async function chargeRevision(env: Env, owner: { type: "user" | "guest"; id: string }, funding: Funding, amountMicros: number, recordId: string, messageId: string): Promise<"wallet" | "owe" | "free"> {
  if (funding.mode === "free") return "free";
  const reserved = funding.reservedMicros ?? 0;
  if (amountMicros <= 0) {
    if (reserved) await releaseReservation(env, owner, funding);
    return "free";
  }
  if (funding.mode === "wallet" && owner.type === "user") {
    const [ok] = await applyWalletOps(env.DB, [
      { userId: owner.id, type: "debit", amountMicros: -amountMicros, description: `AI 修改：記錄 ${recordId.slice(-6)}`, idempotencyKey: `revision:${messageId}` },
    ]);
    if (ok) return "wallet";
  }
  if (reserved) {
    // the row exists (created by the reservation): swap the estimate for the exact cost
    await env.DB.prepare("UPDATE owner_balances SET owed_micros = MAX(0, owed_micros + ?), updated_at = ? WHERE owner_type = ? AND owner_id = ?").bind(amountMicros - reserved, now(), owner.type, owner.id).run();
    funding.reservedMicros = 0;
    return "owe";
  }
  await env.DB.prepare(
    `INSERT INTO owner_balances (owner_type, owner_id, owed_micros, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(owner_type, owner_id) DO UPDATE SET owed_micros = owed_micros + excluded.owed_micros, updated_at = excluded.updated_at`,
  )
    .bind(owner.type, owner.id, amountMicros, now())
    .run();
  return "owe";
}

/** A failed turn is never charged: give back the estimate reserved at preflight. */
export async function releaseReservation(env: Env, owner: { type: "user" | "guest"; id: string }, funding: Funding): Promise<void> {
  if (!funding.reservedMicros) return;
  await env.DB.prepare("UPDATE owner_balances SET owed_micros = MAX(0, owed_micros - ?), updated_at = ? WHERE owner_type = ? AND owner_id = ?").bind(funding.reservedMicros, now(), owner.type, owner.id).run();
  funding.reservedMicros = 0;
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
