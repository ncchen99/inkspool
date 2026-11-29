import type { Env } from "../env";
import { randomId } from "./security/crypto";
import { redact } from "./security/redact";

export const now = () => Date.now();

export async function first<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
}

export async function all<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...params).all<T>()).results ?? [];
}

export async function run(db: D1Database, sql: string, ...params: unknown[]): Promise<D1Result> {
  return db.prepare(sql).bind(...params).run();
}

export interface AuditEntry {
  actorType: "user" | "guest" | "system" | "stripe";
  actorId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  meta?: Record<string, unknown>;
  ipHash?: string | null;
}

export function auditStmt(db: D1Database, e: AuditEntry): D1PreparedStatement {
  return db
    .prepare("INSERT INTO audit_logs (id, actor_type, actor_id, action, target_type, target_id, meta_json, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(randomId("aud"), e.actorType, e.actorId ?? null, e.action, e.targetType ?? null, e.targetId ?? null, JSON.stringify(redact(e.meta ?? {})), e.ipHash ?? null, now());
}

export async function audit(env: Env, e: AuditEntry): Promise<void> {
  await auditStmt(env.DB, e).run();
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
