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
    for (const o of page.objects) {
      if (o.uploaded.getTime() > t - 6 * 3_600_000) continue;
      const jobId = o.key.split("/")[1] ?? "";
      const job = await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(jobId).first<{ status: string }>();
      if (job && (job.status === "transcribing" || job.status === "queued")) continue;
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
    env.DB.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(t - 3_600_000),
    env.DB.prepare("DELETE FROM dev_outbox WHERE created_at < ?").bind(t - 86_400_000),
  ]);
  stats.sessions = res[0]?.meta.changes ?? 0;
  log("info", "sweep.done", stats);
  return stats;
}
