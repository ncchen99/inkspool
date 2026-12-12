import type { Context, MiddlewareHandler } from "hono";
import type { AppEnv } from "../../app";
import { config, type Env } from "../../env";
import type { OwnerType } from "../../../shared/types";
import { all, auditStmt, first, now } from "../db";
import { tooMany, unauthorized } from "../http";
import { d1Limit } from "../security/ratelimit";
import { hashIp, hmacB64, randomId, randomToken, sha256Hex, signValue, timingSafeEqual, verifySignedValue } from "../security/crypto";
import { clearCookie, readCookie, writeCookie } from "./cookies";
import { mergeOwedStatements } from "../editor/billing";
import { moveGuestCredit } from "../billing/charges";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GUEST_TTL_S = 400 * 24 * 60 * 60;

export interface UserRow {
  id: string;
  email: string;
  display_name: string | null;
  google_sub: string | null;
  wallet_balance_micros: number;
}

export interface Identity {
  user: UserRow | null;
  guestId: string | null;
  sessionId: string | null;
  ipHash: string | null;
}

export interface Owner {
  type: OwnerType;
  id: string;
}

export function ownerOf(id: Identity): Owner | null {
  if (id.user) return { type: "user", id: id.user.id };
  if (id.guestId) return { type: "guest", id: id.guestId };
  return null;
}

/** Resolve session + guest cookies on every request. Never creates rows. */
export const identityMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const cfg = config(c.env);
  const identity: Identity = { user: null, guestId: null, sessionId: null, ipHash: await hashIp(cfg.sessionSecret, c.req.header("cf-connecting-ip")) };
  // public share pages and signed media URLs never look at who is asking (only the IP, for limits):
  // skip the session lookup there (audit P10)
  const path = c.req.path;
  if (path.startsWith("/s/") || path.startsWith("/api/media/")) {
    c.set("identity", identity);
    return next();
  }
  const token = readCookie(c, "session");
  if (token && /^[A-Za-z0-9_-]{30,80}$/.test(token)) {
    const sid = await sha256Hex(token);
    const row = await first<UserRow & { expires_at: number; last_seen_at: number }>(
      c.env.DB,
      `SELECT u.id, u.email, u.display_name, u.google_sub, u.wallet_balance_micros, s.expires_at, s.last_seen_at
         FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND u.deleted_at IS NULL`,
      sid,
    );
    if (row && row.expires_at > now()) {
      identity.user = { id: row.id, email: row.email, display_name: row.display_name, google_sub: row.google_sub, wallet_balance_micros: row.wallet_balance_micros };
      identity.sessionId = sid;
      // sliding expiry, at most once an hour
      if (now() - row.last_seen_at > 3_600_000) {
        c.executionCtx.waitUntil(c.env.DB.prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?").bind(now(), now() + SESSION_TTL_MS, sid).run());
      }
    } else if (row || token) {
      clearCookie(c, "session");
    }
  }
  const guestToken = readCookie(c, "guest");
  const guestId = await verifySignedValue(cfg.sessionSecret, "guest", guestToken);
  if (guestId && /^g_[a-z2-9]{20}$/.test(guestId)) identity.guestId = guestId;
  c.set("identity", identity);
  await next();
};

/** Ensure a guest exists for anonymous callers (used on first state-changing request). */
export async function ensureGuest(c: Context<AppEnv>): Promise<Identity> {
  const identity = c.get("identity");
  if (identity.user || identity.guestId) return identity;
  // one network may mint only so many guests an hour (audit M2): stops scripted identity churn
  const perIp = config(c.env).abuse.guestsPerIpHourly;
  if (identity.ipHash && perIp > 0 && !(await d1Limit(c.env.DB, `guest-ip:${identity.ipHash}`, perIp, 3600_000))) throw tooMany("操作太頻繁，請稍後再試");
  const id = randomId("g");
  await c.env.DB.prepare("INSERT INTO guests (id, created_at, last_seen_at) VALUES (?, ?, ?)").bind(id, now(), now()).run();
  writeCookie(c, "guest", await signValue(config(c.env).sessionSecret, "guest", id), GUEST_TTL_S);
  identity.guestId = id;
  return identity;
}

export function requireOwner(c: Context<AppEnv>): Owner {
  const o = ownerOf(c.get("identity"));
  if (!o) throw unauthorized("請重新整理頁面後再試", "no_identity");
  return o;
}

export function requireUser(c: Context<AppEnv>): UserRow {
  const u = c.get("identity").user;
  if (!u) throw unauthorized();
  return u;
}

/** Stateless CSRF token bound to the current identity (synchroniser pattern, no extra cookie). */
export async function csrfToken(env: Env, identity: Identity): Promise<string> {
  const subject = identity.user ? `u:${identity.user.id}` : identity.guestId ? `g:${identity.guestId}` : "anon";
  return hmacB64(config(env).sessionSecret, `csrf:${subject}`);
}

export async function verifyCsrf(env: Env, identity: Identity, header: string | undefined): Promise<boolean> {
  if (!header) return false;
  return timingSafeEqual(await csrfToken(env, identity), header);
}

export async function createSession(c: Context<AppEnv>, userId: string): Promise<void> {
  const token = randomToken(32);
  const sid = await sha256Hex(token);
  const t = now();
  await c.env.DB.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen_at, user_agent, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(sid, userId, t, t + SESSION_TTL_MS, t, (c.req.header("user-agent") ?? "").slice(0, 200), c.get("identity").ipHash)
    .run();
  writeCookie(c, "session", token, SESSION_TTL_MS / 1000);
}

export async function destroySession(c: Context<AppEnv>): Promise<void> {
  const id = c.get("identity");
  if (id.sessionId) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id.sessionId).run();
  clearCookie(c, "session");
}

const OWNED_TABLES = ["jobs", "records", "folders", "short_links", "payments"] as const;

/**
 * Move every guest-owned row to the user in one transaction. Safe to call repeatedly; a guest can be
 * claimed by one user only.
 */
export async function claimGuest(env: Env, guestId: string, userId: string, ipHash: string | null): Promise<number> {
  let guest = await first<{ claimed_by_user_id: string | null }>(env.DB, "SELECT claimed_by_user_id FROM guests WHERE id = ?", guestId);
  if (!guest) {
    // the sweep removes long-idle empty guests; the signed cookie still proves this one is the caller's
    await env.DB.prepare("INSERT OR IGNORE INTO guests (id, created_at, last_seen_at) VALUES (?, ?, ?)").bind(guestId, now(), now()).run();
    guest = await first<{ claimed_by_user_id: string | null }>(env.DB, "SELECT claimed_by_user_id FROM guests WHERE id = ?", guestId);
  }
  if (!guest || (guest.claimed_by_user_id && guest.claimed_by_user_id !== userId)) return 0;
  const t = now();
  const stmts = OWNED_TABLES.map((table) => env.DB.prepare(`UPDATE ${table} SET owner_type = 'user', owner_id = ? WHERE owner_type = 'guest' AND owner_id = ?`).bind(userId, guestId));
  stmts.push(...mergeOwedStatements(env.DB, guestId, userId));
  stmts.push(env.DB.prepare("UPDATE guests SET claimed_by_user_id = ?, claimed_at = ? WHERE id = ?").bind(userId, t, guestId));
  stmts.push(auditStmt(env.DB, { actorType: "user", actorId: userId, action: "guest.claimed", targetType: "guest", targetId: guestId, ipHash }));
  const results = await env.DB.batch(stmts);
  // NewebPay overpayments / failed-job payments held as guest credit become wallet balance
  await moveGuestCredit(env, guestId, userId);
  return results.slice(0, OWNED_TABLES.length).reduce((a, r) => a + (r.meta.changes ?? 0), 0);
}

export async function findOrCreateUser(env: Env, email: string, opts: { googleSub?: string; displayName?: string | null } = {}): Promise<{ user: UserRow; created: boolean }> {
  const normalized = email.trim().toLowerCase();
  let user = await first<UserRow>(env.DB, "SELECT id, email, display_name, google_sub, wallet_balance_micros FROM users WHERE email = ? AND deleted_at IS NULL", normalized);
  if (user) {
    if (opts.googleSub && !user.google_sub) {
      await env.DB.prepare("UPDATE users SET google_sub = ?, updated_at = ? WHERE id = ?").bind(opts.googleSub, now(), user.id).run();
      user.google_sub = opts.googleSub;
    }
    return { user, created: false };
  }
  const id = randomId("u");
  const t = now();
  await env.DB.prepare("INSERT INTO users (id, email, display_name, google_sub, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, normalized, opts.displayName ?? null, opts.googleSub ?? null, t, t)
    .run();
  user = { id, email: normalized, display_name: opts.displayName ?? null, google_sub: opts.googleSub ?? null, wallet_balance_micros: 0 };
  return { user, created: true };
}

export async function listSessions(env: Env, userId: string) {
  return all<{ id: string; created_at: number; user_agent: string | null }>(env.DB, "SELECT id, created_at, user_agent FROM sessions WHERE user_id = ? ORDER BY created_at DESC", userId);
}
