import type { Context, MiddlewareHandler } from "hono";
import type { AppEnv } from "../../app";
import { tooMany } from "../http";

export type Bucket = "api" | "auth" | "upload";
const FALLBACK: Record<Bucket, { limit: number; windowMs: number }> = {
  api: { limit: 240, windowMs: 60_000 },
  auth: { limit: 8, windowMs: 60_000 },
  upload: { limit: 600, windowMs: 60_000 },
};

/** D1 fixed-window counter used when the Workers Rate Limiting binding is unavailable. */
export async function d1Limit(db: D1Database, key: string, limit: number, windowMs: number, t = Date.now()): Promise<boolean> {
  const windowStart = Math.floor(t / windowMs) * windowMs;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(key) DO UPDATE SET count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
                                      window_start = excluded.window_start
       RETURNING count`,
    )
    .bind(key, windowStart)
    .first<{ count: number }>();
  return (row?.count ?? 0) <= limit;
}

export async function checkLimit(c: Context<AppEnv>, bucket: Bucket, subject: string): Promise<boolean> {
  const binding = bucket === "auth" ? c.env.RL_AUTH : bucket === "upload" ? c.env.RL_UPLOAD : c.env.RL_API;
  const key = `${bucket}:${subject}`;
  if (binding) {
    try {
      return (await binding.limit({ key })).success;
    } catch {
      /* fall through to D1 */
    }
  }
  const f = FALLBACK[bucket];
  return d1Limit(c.env.DB, key, f.limit, f.windowMs);
}

export function rateLimit(bucket: Bucket): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const id = c.get("identity");
    const subject = id.user?.id ?? id.ipHash ?? id.guestId ?? "anon";
    if (!(await checkLimit(c, bucket, subject))) throw tooMany();
    await next();
  };
}
