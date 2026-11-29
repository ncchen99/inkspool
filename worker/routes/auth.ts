import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { config } from "../env";
import type { MeDTO } from "../../shared/types";
import { auditStmt, first, now } from "../lib/db";
import { badRequest, readJson, tooMany, unavailable } from "../lib/http";
import { claimGuest, createSession, csrfToken, destroySession, ensureGuest, findOrCreateUser } from "../lib/auth/identity";
import { emailSender, magicLinkEmail } from "../lib/auth/email";
import { authorizeUrl, exchangeCode, newOAuthState, type OAuthState } from "../lib/auth/google";
import { clearCookie, readCookie, writeCookie } from "../lib/auth/cookies";
import { checkLimit } from "../lib/security/ratelimit";
import { randomDigits, randomId, randomToken, sha256Hex, signValue, timingSafeEqual, verifySignedValue } from "../lib/security/crypto";
import { log } from "../lib/security/redact";

export const auth = new Hono<AppEnv>();

const CHALLENGE_TTL = 15 * 60_000;

/** Only same-site relative paths are allowed as post-login redirects (no open redirect). */
export function safeRedirect(input: unknown): string {
  if (typeof input !== "string") return "/library";
  if (!/^\/(?!\/)[A-Za-z0-9/_\-.?=&%]*$/.test(input) || input.startsWith("/\\") || input.includes("//")) return "/library";
  return input.slice(0, 300);
}

auth.get("/api/me", async (c) => {
  // Establish the guest identity here so the CSRF token returned stays valid for later requests.
  const id = await ensureGuest(c);
  const cfg = config(c.env);
  const body: MeDTO = {
    user: id.user ? { id: id.user.id, email: id.user.email, displayName: id.user.display_name, walletBalanceMicros: id.user.wallet_balance_micros } : null,
    guest: id.guestId ? { id: id.guestId } : null,
    csrf: await csrfToken(c.env, id),
    mock: cfg.mock,
    features: { google: cfg.googleEnabled, stripe: cfg.stripeEnabled, secondary: cfg.secondary },
    usdTwdRate: cfg.usdTwdRate,
  };
  c.header("Cache-Control", "no-store");
  return c.json(body);
});

async function completeLogin(c: Context<AppEnv>, userId: string, method: string): Promise<void> {
  const identity = c.get("identity");
  await createSession(c, userId);
  if (identity.guestId) {
    const moved = await claimGuest(c.env, identity.guestId, userId, identity.ipHash);
    if (moved > 0) log("info", "guest.claimed", { userId, moved });
  }
  await auditStmt(c.env.DB, { actorType: "user", actorId: userId, action: "auth.login", meta: { method }, ipHash: identity.ipHash }).run();
}

const EmailStart = z.object({ email: z.string().trim().toLowerCase().email().max(200), redirect: z.string().max(300).optional() });

auth.post("/api/auth/email/start", async (c) => {
  const { email, redirect } = await readJson(c, EmailStart);
  const ipHash = c.get("identity").ipHash ?? "anon";
  if (!(await checkLimit(c, "auth", `ip:${ipHash}`)) || !(await checkLimit(c, "auth", `email:${await sha256Hex(email)}`))) throw tooMany("寄送太頻繁，請一分鐘後再試");
  const sender = emailSender(c.env);
  if (!sender) throw unavailable("電子郵件登入尚未設定", "email_unconfigured");
  const linkToken = randomToken(32);
  const otp = randomDigits(6);
  const t = now();
  await c.env.DB.prepare("INSERT INTO auth_challenges (id, email, link_hash, otp_hash, guest_id, redirect_to, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(randomId("ch"), email, await sha256Hex(linkToken), await sha256Hex(`${email}:${otp}`), c.get("identity").guestId, safeRedirect(redirect), t, t + CHALLENGE_TTL)
    .run();
  const link = new URL(`/api/auth/email/verify?token=${encodeURIComponent(linkToken)}`, config(c.env).appUrl).toString();
  try {
    await sender.send(magicLinkEmail(email, link, otp));
  } catch (err) {
    log("error", "email.send_failed", { error: String(err) });
    throw unavailable("登入信寄送失敗，請稍後再試", "email_failed");
  }
  // Same response whether or not the address has an account (no enumeration).
  return c.json({ ok: true, message: "如果這個信箱可以收信，登入連結和驗證碼已經寄出。" });
});

auth.get("/api/auth/email/verify", async (c) => {
  const token = c.req.query("token") ?? "";
  if (!/^[A-Za-z0-9_-]{30,80}$/.test(token)) return c.redirect("/login?error=invalid_link", 302);
  const hash = await sha256Hex(token);
  const ch = await first<{ id: string; email: string; redirect_to: string | null; expires_at: number; consumed_at: number | null }>(
    c.env.DB,
    "SELECT id, email, redirect_to, expires_at, consumed_at FROM auth_challenges WHERE link_hash = ?",
    hash,
  );
  if (!ch || ch.consumed_at || ch.expires_at < now()) return c.redirect("/login?error=expired_link", 302);
  const res = await c.env.DB.prepare("UPDATE auth_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL").bind(now(), ch.id).run();
  if ((res.meta.changes ?? 0) !== 1) return c.redirect("/login?error=expired_link", 302);
  const { user } = await findOrCreateUser(c.env, ch.email);
  await completeLogin(c, user.id, "magic_link");
  return c.redirect(safeRedirect(ch.redirect_to), 302);
});

const OtpBody = z.object({ email: z.string().trim().toLowerCase().email().max(200), code: z.string().regex(/^\d{6}$/) });

auth.post("/api/auth/email/otp", async (c) => {
  const { email, code } = await readJson(c, OtpBody);
  if (!(await checkLimit(c, "auth", `otp:${c.get("identity").ipHash ?? "anon"}`))) throw tooMany();
  const ch = await first<{ id: string; otp_hash: string; attempts: number; redirect_to: string | null }>(
    c.env.DB,
    "SELECT id, otp_hash, attempts, redirect_to FROM auth_challenges WHERE email = ? AND consumed_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
    email,
    now(),
  );
  if (!ch || ch.attempts >= 5) throw badRequest("驗證碼錯誤或已過期，請重新寄送", "bad_code");
  const ok = timingSafeEqual(ch.otp_hash, await sha256Hex(`${email}:${code}`));
  if (!ok) {
    await c.env.DB.prepare("UPDATE auth_challenges SET attempts = attempts + 1 WHERE id = ?").bind(ch.id).run();
    throw badRequest("驗證碼錯誤或已過期，請重新寄送", "bad_code");
  }
  const res = await c.env.DB.prepare("UPDATE auth_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL").bind(now(), ch.id).run();
  if ((res.meta.changes ?? 0) !== 1) throw badRequest("驗證碼已使用過", "bad_code");
  const { user } = await findOrCreateUser(c.env, email);
  await completeLogin(c, user.id, "otp");
  return c.json({ ok: true, redirect: safeRedirect(ch.redirect_to) });
});

function googleRedirectUri(c: Context<AppEnv>): string {
  return new URL("/api/auth/google/callback", config(c.env).appUrl).toString();
}

auth.get("/api/auth/google/start", async (c) => {
  const cfg = config(c.env);
  if (!cfg.googleEnabled) return c.redirect("/login?error=google_unavailable", 302);
  const s = await newOAuthState(safeRedirect(c.req.query("redirect")));
  writeCookie(c, "oauth", await signValue(cfg.sessionSecret, "oauth", btoa(JSON.stringify(s))), 600);
  return c.redirect(await authorizeUrl(c.env.GOOGLE_CLIENT_ID!, googleRedirectUri(c), s), 302);
});

auth.get("/api/auth/google/callback", async (c) => {
  const cfg = config(c.env);
  const raw = await verifySignedValue(cfg.sessionSecret, "oauth", readCookie(c, "oauth"));
  clearCookie(c, "oauth");
  if (!raw || !cfg.googleEnabled) return c.redirect("/login?error=google_state", 302);
  let s: OAuthState;
  try {
    s = JSON.parse(atob(raw)) as OAuthState;
  } catch {
    return c.redirect("/login?error=google_state", 302);
  }
  const state = c.req.query("state") ?? "";
  const code = c.req.query("code") ?? "";
  if (!timingSafeEqual(state, s.state) || s.exp < now() || !code) return c.redirect("/login?error=google_state", 302);
  try {
    const claims = await exchangeCode({ clientId: c.env.GOOGLE_CLIENT_ID!, clientSecret: c.env.GOOGLE_CLIENT_SECRET!, redirectUri: googleRedirectUri(c), code, verifier: s.verifier, nonce: s.nonce });
    const bySub = await first<{ id: string }>(c.env.DB, "SELECT id FROM users WHERE google_sub = ? AND deleted_at IS NULL", claims.sub);
    const userId = bySub?.id ?? (await findOrCreateUser(c.env, claims.email, { googleSub: claims.sub, displayName: claims.name ?? null })).user.id;
    await completeLogin(c, userId, "google");
    return c.redirect(safeRedirect(s.redirect), 302);
  } catch (err) {
    log("warn", "google.callback_failed", { error: String(err) });
    return c.redirect("/login?error=google_failed", 302);
  }
});

auth.post("/api/auth/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

/** Mock-mode only: read the latest magic-link email (E2E tests). */
auth.get("/api/dev/outbox", async (c) => {
  if (!config(c.env).mock) return c.json({ error: { code: "not_found", message: "Not found" } }, 404);
  const email = (c.req.query("email") ?? "").toLowerCase();
  const row = await first<{ subject: string; body_text: string; created_at: number }>(c.env.DB, "SELECT subject, body_text, created_at FROM dev_outbox WHERE to_email = ? ORDER BY created_at DESC LIMIT 1", email);
  return c.json({ mail: row });
});
