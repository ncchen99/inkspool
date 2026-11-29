import { randomId } from "../security/crypto";
import { auditStmt, now } from "../db";

export type LedgerType = "topup" | "hold" | "release" | "debit" | "refund" | "adjustment";

export interface WalletOp {
  userId: string;
  type: LedgerType;
  /** positive credits, negative debits (µ$) */
  amountMicros: number;
  description: string;
  jobId?: string | null;
  paymentId?: string | null;
  /** makes the operation idempotent (unique in wallet_ledger) */
  idempotencyKey?: string | null;
}

/**
 * Build the two guarded statements for one ledger operation. They run inside a D1 batch (a single
 * SQLite transaction):
 *   1. INSERT the ledger row only if the resulting balance stays ≥ 0 (and the idempotency key is new)
 *   2. UPDATE the balance only if that exact ledger row now exists
 * so the cached balance and the ledger can never diverge, and concurrent debits cannot overdraw.
 */
export function walletStatements(db: D1Database, op: WalletOp): { stmts: D1PreparedStatement[]; ledgerId: string } {
  const id = randomId("led");
  const t = now();
  const insert = db
    .prepare(
      `INSERT OR IGNORE INTO wallet_ledger (id, user_id, type, amount_micros, balance_after_micros, job_id, payment_id, description, idempotency_key, created_at)
       SELECT ?1, ?2, ?3, ?4, wallet_balance_micros + ?4, ?5, ?6, ?7, ?8, ?9 FROM users
        WHERE id = ?2 AND wallet_balance_micros + ?4 >= 0`,
    )
    .bind(id, op.userId, op.type, op.amountMicros, op.jobId ?? null, op.paymentId ?? null, op.description, op.idempotencyKey ?? null, t);
  const update = db
    .prepare("UPDATE users SET wallet_balance_micros = wallet_balance_micros + ?1, updated_at = ?2 WHERE id = ?3 AND EXISTS (SELECT 1 FROM wallet_ledger WHERE id = ?4)")
    .bind(op.amountMicros, t, op.userId, id);
  return { stmts: [insert, update], ledgerId: id };
}

export async function applyWalletOps(db: D1Database, ops: WalletOp[], extra: D1PreparedStatement[] = []): Promise<boolean[]> {
  const built = ops.map((op) => walletStatements(db, op));
  const results = await db.batch([...built.flatMap((b) => b.stmts), ...extra]);
  return built.map((_, i) => (results[i * 2]!.meta.changes ?? 0) === 1);
}

export async function credit(db: D1Database, op: Omit<WalletOp, "amountMicros"> & { amountMicros: number }): Promise<boolean> {
  if (op.amountMicros <= 0) throw new Error("credit must be positive");
  const [ok] = await applyWalletOps(db, [op], [auditStmt(db, { actorType: "system", action: `wallet.${op.type}`, targetType: "user", targetId: op.userId, meta: { amountMicros: op.amountMicros, jobId: op.jobId ?? null } })]);
  return ok!;
}

/** Debit (or hold): fails without side effects when the balance is insufficient. */
export async function debit(db: D1Database, op: Omit<WalletOp, "amountMicros"> & { amountMicros: number }): Promise<boolean> {
  if (op.amountMicros <= 0) throw new Error("debit amount must be positive");
  const [ok] = await applyWalletOps(db, [{ ...op, amountMicros: -op.amountMicros }]);
  return ok!;
}
