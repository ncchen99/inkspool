import type { Env } from "../../env";
import { config } from "../../env";
import { now } from "../db";
import { log } from "./redact";

/**
 * Site-wide daily circuit breaker for free work (audit C1 / H1).
 *
 * Every free generation reserves its quote cap, and every AI revision its worst-case cost, against
 * one row per UTC day. The reservation is a single conditional upsert, so parallel requests can
 * never push the day over the ceiling. Finished work gives back what it did not spend.
 */
export function utcDay(t = now()): string {
  return new Date(t).toISOString().slice(0, 10);
}

const UNLIMITED = Number.MAX_SAFE_INTEGER;

export interface Reservation {
  day: string;
  micros: number;
}

/** Reserve `micros` (and one job or one edit) for today; null when the breaker is open. */
export async function reserveDailyBudget(env: Env, kind: "job" | "edit", micros: number, t = now()): Promise<Reservation | null> {
  const limits = config(env).abuse;
  const day = utcDay(t);
  const amount = Math.max(0, Math.ceil(micros));
  const budget = limits.dailyBudgetMicros > 0 ? limits.dailyBudgetMicros : UNLIMITED;
  const maxJobs = kind === "job" && limits.dailyFreeJobs > 0 ? limits.dailyFreeJobs : UNLIMITED;
  const jobs = kind === "job" ? 1 : 0;
  const edits = kind === "edit" ? 1 : 0;
  const row = await env.DB.prepare(
    `INSERT INTO daily_spend (day, micros, jobs, edits, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5 WHERE ?2 <= ?6 AND ?3 <= ?7
     ON CONFLICT(day) DO UPDATE SET micros = daily_spend.micros + excluded.micros, jobs = daily_spend.jobs + excluded.jobs,
                                    edits = daily_spend.edits + excluded.edits, updated_at = excluded.updated_at
       WHERE daily_spend.micros + excluded.micros <= ?6 AND daily_spend.jobs + excluded.jobs <= ?7
     RETURNING micros`,
  )
    .bind(day, amount, jobs, edits, t, budget, maxJobs)
    .first<{ micros: number }>();
  if (!row) {
    log("warn", "budget.breaker_open", { kind, day, micros: amount });
    return null;
  }
  return { day, micros: amount };
}

/** Give back part (or all) of a reservation; never below zero. */
export function releaseDailyBudgetStmt(env: Env, r: Reservation, micros: number): D1PreparedStatement {
  return env.DB.prepare("UPDATE daily_spend SET micros = MAX(0, micros - ?), updated_at = ? WHERE day = ?").bind(Math.max(0, Math.round(Math.min(micros, r.micros))), now(), r.day);
}

export async function releaseDailyBudget(env: Env, r: Reservation, micros: number): Promise<void> {
  if (micros <= 0) return;
  await releaseDailyBudgetStmt(env, r, micros).run();
}

/**
 * Free job finished (settled or failed): give back the part of its reservation it did not spend.
 * Idempotent: the job's reservation is zeroed in the same transaction, and only a still-reserved job
 * releases anything.
 */
export async function settleFreeReservation(env: Env, jobId: string, spentMicros: number): Promise<void> {
  const job = await env.DB.prepare("SELECT free_reserved_micros, free_reserved_day FROM jobs WHERE id = ?").bind(jobId).first<{ free_reserved_micros: number; free_reserved_day: string | null }>();
  if (!job || !job.free_reserved_day || job.free_reserved_micros <= 0) return;
  const back = Math.max(0, job.free_reserved_micros - Math.max(0, Math.round(spentMicros)));
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE daily_spend SET micros = MAX(0, micros - ?1), updated_at = ?2 WHERE day = ?3 AND EXISTS (SELECT 1 FROM jobs WHERE id = ?4 AND free_reserved_micros = ?5)",
    ).bind(back, now(), job.free_reserved_day, jobId, job.free_reserved_micros),
    env.DB.prepare("UPDATE jobs SET free_reserved_micros = 0 WHERE id = ? AND free_reserved_micros = ?").bind(jobId, job.free_reserved_micros),
  ]);
}

/** Cloudflare Turnstile server-side check. Only called when both keys are configured (never in mock mode). */
export async function verifyTurnstile(
  secret: string,
  token: string | undefined | null,
  ip: string | undefined | null,
  fetchImpl: typeof fetch = fetch,
  expected?: { action: string; hostname: string },
): Promise<boolean> {
  if (!token || token.length > 2048) {
    log("warn", "turnstile.missing_token", { reason: !token ? "missing" : "too_long", length: token?.length ?? 0 });
    return false;
  }
  const body = new FormData();
  body.append("secret", secret);
  body.append("response", token);
  if (ip) body.append("remoteip", ip);
  try {
    const res = await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      log("warn", "turnstile.siteverify_http", { status: res.status });
      return false;
    }
    const data = (await res.json()) as { success?: boolean; action?: string; hostname?: string; "error-codes"?: string[] };
    if (data.success !== true) {
      log("warn", "turnstile.rejected", { errorCodes: Array.isArray(data["error-codes"]) ? data["error-codes"] : [] });
      return false;
    }
    // a token minted for another action or on another site (same widget) is not accepted here
    if (expected && (data.action !== expected.action || data.hostname !== expected.hostname)) {
      log("warn", "turnstile.mismatch", { action: data.action, hostname: data.hostname });
      return false;
    }
    return true;
  } catch (err) {
    log("warn", "turnstile.verify_failed", { error: String(err) });
    return false;
  }
}
