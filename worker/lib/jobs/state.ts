import type { JobStatus } from "../../../shared/types";
import { randomId } from "../security/crypto";
import { now } from "../db";

/**
 * Allowed transitions. Audio is deleted right after transcription (privacy promise), so
 * deleting_audio sits between transcribing and cross_checking. Every non-terminal state can fail.
 */
export const TRANSITIONS: Record<JobStatus, JobStatus[]> = {
  draft: ["awaiting_payment", "queued", "cancelled"],
  awaiting_payment: ["queued", "draft", "cancelled", "failed"],
  queued: ["transcribing", "failed"],
  transcribing: ["deleting_audio", "failed"],
  deleting_audio: ["cross_checking", "failed"],
  cross_checking: ["generating", "failed"],
  generating: ["completed", "failed"],
  completed: [],
  failed: [],
  cancelled: [],
};

export const TERMINAL: JobStatus[] = ["completed", "failed", "cancelled"];

export const STAGE_PROGRESS: Record<JobStatus, number> = {
  draft: 0,
  awaiting_payment: 2,
  queued: 5,
  transcribing: 15,
  deleting_audio: 45,
  cross_checking: 55,
  generating: 65,
  completed: 100,
  failed: 100,
  cancelled: 0,
};

export const STAGE_LABEL: Record<JobStatus, string> = {
  draft: "準備中",
  awaiting_payment: "等待付款",
  queued: "上傳完成，排隊中",
  transcribing: "雙引擎轉錄中",
  deleting_audio: "刪除原始音檔",
  cross_checking: "交叉比對",
  generating: "Claude 排版繪圖",
  completed: "完成",
  failed: "沒有完成",
  cancelled: "已取消",
};

export function canTransition(from: JobStatus, to: JobStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * Compare-and-set transition: only applies if the job is still in `from`, so a retried Workflow
 * step can never move a job backwards. Returns true if this call performed the transition.
 */
export async function transition(db: D1Database, jobId: string, from: JobStatus, to: JobStatus, message?: string, extra: Record<string, unknown> = {}): Promise<boolean> {
  if (!canTransition(from, to)) throw new Error(`illegal job transition ${from} → ${to}`);
  const t = now();
  const sets = ["status = ?", "updated_at = ?", "progress = ?", "stage_detail = ?"];
  const vals: unknown[] = [to, t, STAGE_PROGRESS[to], message ?? STAGE_LABEL[to]];
  for (const [k, v] of Object.entries(extra)) {
    if (!/^[a-z_]+$/.test(k)) throw new Error("bad column");
    sets.push(`${k} = ?`);
    vals.push(v);
  }
  const [res] = await db.batch([
    db.prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE id = ? AND status = ?`).bind(...vals, jobId, from),
    db
      .prepare("INSERT INTO job_events (id, job_id, stage, message, created_at) SELECT ?, ?, ?, ?, ? WHERE changes() = 1")
      .bind(randomId("ev"), jobId, to, message ?? STAGE_LABEL[to], t),
  ]);
  return (res!.meta.changes ?? 0) === 1;
}

export async function progress(db: D1Database, jobId: string, pct: number, detail: string): Promise<void> {
  await db.prepare("UPDATE jobs SET progress = MAX(progress, ?), stage_detail = ?, updated_at = ? WHERE id = ?").bind(Math.min(99, Math.round(pct)), detail, now(), jobId).run();
}

export async function jobEvent(db: D1Database, jobId: string, stage: string, message: string): Promise<void> {
  await db.prepare("INSERT INTO job_events (id, job_id, stage, message, created_at) VALUES (?, ?, ?, ?, ?)").bind(randomId("ev"), jobId, stage, message, now()).run();
}
