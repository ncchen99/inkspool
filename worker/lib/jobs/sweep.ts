import type { Env } from "../../env";
import { all, auditStmt, now } from "../db";
import { log } from "../security/redact";
import { purgeUploads } from "../../routes/jobs";
import { transition } from "./state";

/**
 * Cron (every 15 min): belt-and-braces for the privacy promise and housekeeping.
 *  - abandoned drafts (> 24 h) and unpaid jobs (> 2 h): cancel + delete every upload
 *  - any tmp-audio object older than 6 h whose job isn't actively transcribing: delete
 *  - expired sessions / auth challenges / rate-limit windows / mock outbox
 */
export async function sweep(env: Env): Promise<Record<string, number>> {
  const t = now();
  const stats = { drafts: 0, unpaid: 0, strayAudio: 0, sessions: 0 };
  const stale = await all<{ id: string; status: "draft" | "awaiting_payment" }>(
    env.DB,
    "SELECT id, status FROM jobs WHERE (status = 'draft' AND updated_at < ?) OR (status = 'awaiting_payment' AND updated_at < ?) LIMIT 200",
    t - 24 * 3_600_000,
    t - 2 * 3_600_000,
  );
  for (const j of stale) {
    await transition(env.DB, j.id, j.status, "cancelled", "長時間沒有動作，已自動取消並刪除上傳的檔案").catch(() => false);
    await purgeUploads(env, j.id);
    if (j.status === "draft") stats.drafts++;
    else stats.unpaid++;
  }
  let cursor: string | undefined;
  do {
    const page = await env.STORAGE.list({ prefix: "tmp-audio/", cursor, limit: 500 });
    const old = page.objects.filter((o) => o.uploaded.getTime() <= t - 6 * 3_600_000);
    // one status lookup per page instead of one per object (audit P9); D1 caps bound parameters at 100
    const jobIds = [...new Set(old.map((o) => o.key.split("/")[1] ?? ""))];
    const statusOf = new Map<string, string>();
    for (let i = 0; i < jobIds.length; i += 90) {
      const ids = jobIds.slice(i, i + 90);
      for (const r of await all<{ id: string; status: string }>(env.DB, `SELECT id, status FROM jobs WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids)) statusOf.set(r.id, r.status);
    }
    for (const o of old) {
      const jobId = o.key.split("/")[1] ?? "";
      const status = statusOf.get(jobId);
      if (status === "transcribing" || status === "queued") continue;
      await env.STORAGE.delete(o.key);
      await env.DB.batch([
        env.DB.prepare("UPDATE uploads SET status = 'deleted', deleted_at = ? WHERE r2_key = ?").bind(t, o.key),
        auditStmt(env.DB, { actorType: "system", action: "audio.swept", targetType: "job", targetId: jobId, meta: { key: o.key } }),
      ]);
      stats.strayAudio++;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const res = await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(t),
    env.DB.prepare("DELETE FROM auth_challenges WHERE expires_at < ?").bind(t - 86_400_000),
    // only windows that have ended: 24-hour windows (preview / free-start allowances) stay until their
    // own expiry (audit M1); rows from before expires_at existed fall back to the old one-hour rule
    env.DB.prepare("DELETE FROM rate_limits WHERE COALESCE(expires_at, window_start + 3600000) < ?").bind(t),
    env.DB.prepare("DELETE FROM dev_outbox WHERE created_at < ?").bind(t - 86_400_000),
    // abandoned tip checkouts (audit M5); a late SUCCESS from NewebPay is still accepted on expired rows
    env.DB.prepare("UPDATE payments SET status = 'expired', updated_at = ? WHERE kind = 'tip' AND status = 'pending' AND created_at < ?").bind(t, t - 6 * 3_600_000),
    // guests older than 30 days that never owned anything (audit M2)
    env.DB.prepare(
      `DELETE FROM guests WHERE id IN (
         SELECT g.id FROM guests g WHERE g.created_at < ?1 AND g.claimed_by_user_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM jobs WHERE owner_type = 'guest' AND owner_id = g.id)
           AND NOT EXISTS (SELECT 1 FROM records WHERE owner_type = 'guest' AND owner_id = g.id)
           AND NOT EXISTS (SELECT 1 FROM payments WHERE owner_type = 'guest' AND owner_id = g.id)
           AND NOT EXISTS (SELECT 1 FROM folders WHERE owner_type = 'guest' AND owner_id = g.id)
           AND NOT EXISTS (SELECT 1 FROM short_links WHERE owner_type = 'guest' AND owner_id = g.id)
           AND NOT EXISTS (SELECT 1 FROM owner_balances WHERE owner_type = 'guest' AND owner_id = g.id)
           AND NOT EXISTS (SELECT 1 FROM guest_credit_ledger WHERE guest_id = g.id)
         LIMIT 1000)`,
    ).bind(t - 30 * 86_400_000),
    // finished UTC days of the free-work breaker
    env.DB.prepare("DELETE FROM daily_spend WHERE updated_at < ?").bind(t - 14 * 86_400_000),
  ]);
  stats.sessions = res[0]?.meta.changes ?? 0;
  Object.assign(stats, { tipsExpired: res[4]?.meta.changes ?? 0, guests: res[5]?.meta.changes ?? 0 });
  log("info", "sweep.done", stats);
  return stats;
}
