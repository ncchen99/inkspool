import type { Context, MiddlewareHandler } from "hono";
import type { AppEnv } from "../../app";
import { tooMany } from "../http";

export type Bucket = "api" | "ip" | "auth" | "upload" | "share";
const FALLBACK: Record<Bucket, { limit: number; windowMs: number }> = {
  api: { limit: 240, windowMs: 60_000 },
  ip: { limit: 1200, windowMs: 60_000 },
  auth: { limit: 8, windowMs: 60_000 },
  upload: { limit: 600, windowMs: 60_000 },
  share: { limit: 60, windowMs: 60_000 },
};

/** D1 fixed-window counter used when the Workers Rate Limiting binding is unavailable. */
export async function d1Limit(db: D1Database, key: string, limit: number, windowMs: number, t = Date.now()): Promise<boolean> {
  const windowStart = Math.floor(t / windowMs) * windowMs;
  // expires_at lets the sweep keep long (24 h) windows alive while it clears the short ones (audit M1)
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count, expires_at) VALUES (?, ?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
                                      window_start = excluded.window_start,
                                      expires_at = excluded.expires_at
       RETURNING count`,
    )
    .bind(key, windowStart, windowStart + windowMs)
    .first<{ count: number }>();
  return (row?.count ?? 0) <= limit;
}

export async function checkLimit(c: Context<AppEnv>, bucket: Bucket, subject: string): Promise<boolean> {
  const binding = bucket === "auth" ? c.env.RL_AUTH : bucket === "upload" ? c.env.RL_UPLOAD : bucket === "ip" ? c.env.RL_IP : bucket === "share" ? c.env.RL_SHARE : c.env.RL_API;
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

/**
 * Two layers: a per-identity budget (signed-in user or signed guest cookie), so people sharing one
 * office/campus IP don't throttle each other, plus a looser per-IP ceiling that stops a single
 * machine from minting guests to get around the identity limit.
 */
export function rateLimit(bucket: Bucket): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const id = c.get("identity");
    const identity = id.user?.id ?? id.guestId;
    if (identity && !(await checkLimit(c, bucket, identity))) throw tooMany();
    if (id.ipHash && !(await checkLimit(c, "ip", id.ipHash))) throw tooMany();
    if (!identity && !id.ipHash && !(await checkLimit(c, bucket, "anon"))) throw tooMany();
    await next();
  };
}

/** Per-IP limit for share-link lookups (`/s/*`, slug checks): stops slug enumeration. */
export function shareLimit(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const ip = c.get("identity").ipHash ?? "anon";
    if (!(await checkLimit(c, "share", ip))) return c.text("Too many requests", 429, { "Retry-After": "60", "Cache-Control": "no-store" });
    await next();
  };
}

/** Read-only look at a D1 window: how many hits the current window already has (0 when none). */
export async function d1Count(db: D1Database, key: string, windowMs: number, t = Date.now()): Promise<number> {
  const windowStart = Math.floor(t / windowMs) * windowMs;
  const row = await db.prepare("SELECT count, window_start FROM rate_limits WHERE key = ?").bind(key).first<{ count: number; window_start: number }>();
  return row && row.window_start === windowStart ? row.count : 0;
}
