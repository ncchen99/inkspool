import { methodLabels } from "../lib/billing/newebpay";
import { checkEmailDomain, parseExtraDomains } from "../../shared/emailPolicy";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { config } from "../env";
import { ACTIVE_JOB_STATUSES, type ActiveJobDTO, type JobStatus, type MeDTO } from "../../shared/types";
import type { Env } from "../env";
import { all, auditStmt, first, now, parseJson } from "../lib/db";
import { HttpError, badRequest, readJson, tooMany, unavailable } from "../lib/http";
import { claimGuest, createSession, csrfToken, destroySession, ensureGuest, findOrCreateUser } from "../lib/auth/identity";
import { emailSender, magicLinkEmail } from "../lib/auth/email";
import { authorizeUrl, exchangeCode, newOAuthState, type OAuthState } from "../lib/auth/google";
import { clearCookie, readCookie, writeCookie } from "../lib/auth/cookies";
import { checkLimit, d1Limit } from "../lib/security/ratelimit";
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

/** Jobs still running for exactly this caller (their user, or their guest cookie), newest first. */
async function activeJobsFor(env: Env, owner: { type: "user" | "guest"; id: string } | null): Promise<ActiveJobDTO[]> {
  if (!owner) return [];
  const marks = ACTIVE_JOB_STATUSES.map(() => "?").join(",");
  const rows = await all<{ id: string; status: JobStatus; context_json: string; created_at: number }>(
    env.DB,
    `SELECT id, status, context_json, created_at FROM jobs WHERE owner_type = ? AND owner_id = ? AND status IN (${marks}) ORDER BY created_at DESC LIMIT 5`,
    owner.type,
    owner.id,
    ...ACTIVE_JOB_STATUSES,
  );
  return rows.map((r) => ({ id: r.id, status: r.status, createdAt: r.created_at, title: parseJson<{ title?: string }>(r.context_json, {}).title?.trim() || null }));
}

auth.get("/api/me", async (c) => {
  // Establish the guest identity here so the CSRF token returned stays valid for later requests.
  // Past the per-network guest ceiling (audit M2) the page still loads, anonymously.
  const id = await ensureGuest(c).catch((err: unknown) => {
    if (err instanceof HttpError && err.status === 429) return c.get("identity");
    throw err;
  });
  const cfg = config(c.env);
  const body: MeDTO = {
    user: id.user ? { id: id.user.id, email: id.user.email, displayName: id.user.display_name, walletBalanceMicros: id.user.wallet_balance_micros } : null,
    guest: id.guestId ? { id: id.guestId } : null,
    csrf: await csrfToken(c.env, id),
    mock: cfg.mock,
    features: { google: cfg.googleEnabled, stripe: cfg.stripeEnabled, secondary: cfg.secondary, paymentProvider: cfg.paymentProvider, payMethods: cfg.newebpay ? methodLabels(cfg.newebpay.methods) : [], ...(cfg.abuse.turnstile ? { turnstileSiteKey: cfg.abuse.turnstile.siteKey } : {}) },
    usdTwdRate: cfg.usdTwdRate,
    activeJobs: await activeJobsFor(c.env, id.user ? { type: "user", id: id.user.id } : id.guestId ? { type: "guest", id: id.guestId } : null),
  };
  c.header("Cache-Control", "no-store");
  return c.json(body);
});

async function completeLogin(c: Context<AppEnv>, userId: string, method: string, opts: { claim: boolean } = { claim: true }): Promise<void> {
  const identity = c.get("identity");
  await createSession(c, userId);
  if (opts.claim && identity.guestId) {
    const moved = await claimGuest(c.env, identity.guestId, userId, identity.ipHash);
    if (moved > 0) log("info", "guest.claimed", { userId, moved });
  }
  await auditStmt(c.env.DB, { actorType: "user", actorId: userId, action: "auth.login", meta: { method }, ipHash: identity.ipHash }).run();
}

const EmailStart = z.object({ email: z.string().trim().toLowerCase().email().max(200), redirect: z.string().max(300).optional() });

auth.post("/api/auth/email/start", async (c) => {
  const { email, redirect } = await readJson(c, EmailStart);
  // provider allowlist + disposable denylist, before any challenge row or email exists
  const policy = checkEmailDomain(email, parseExtraDomains(c.env.EMAIL_ALLOWLIST_EXTRA));
  if (!policy.ok) throw badRequest("目前僅支援常見信箱（如 Gmail、iCloud、Outlook、Yahoo、Proton 或學校 .edu 信箱），暫不支援免洗信箱", "email_not_allowed");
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
  const ch = await first<{ id: string; email: string; guest_id: string | null; redirect_to: string | null; expires_at: number; consumed_at: number | null }>(
    c.env.DB,
    "SELECT id, email, guest_id, redirect_to, expires_at, consumed_at FROM auth_challenges WHERE link_hash = ?",
    hash,
  );
  if (!ch || ch.consumed_at || ch.expires_at < now()) return c.redirect("/login?error=expired_link", 302);
  // Login CSRF guard: a link only signs in the browser that asked for it. Otherwise an attacker could
  // send their own link and absorb the victim's guest records into the attacker's account.
  if (!sameBrowser(ch.guest_id, c.get("identity").guestId)) return c.redirect("/login?error=other_browser", 302);
  const res = await c.env.DB.prepare("UPDATE auth_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL").bind(now(), ch.id).run();
  if ((res.meta.changes ?? 0) !== 1) return c.redirect("/login?error=expired_link", 302);
  const { user } = await findOrCreateUser(c.env, ch.email);
  await completeLogin(c, user.id, "magic_link");
  return c.redirect(safeRedirect(ch.redirect_to), 302);
});

/** Both sides must be the same guest (or both absent, e.g. cookies blocked when the link was requested). */
export function sameBrowser(requestedBy: string | null, current: string | null): boolean {
  return (requestedBy ?? null) === (current ?? null);
}

const OtpBody = z.object({ email: z.string().trim().toLowerCase().email().max(200), code: z.string().regex(/^\d{6}$/) });

/** Wrong codes allowed per email per 15 minutes, across all challenges and IPs. */
export const OTP_EMAIL_BUDGET = { limit: 10, windowMs: 15 * 60_000 };

auth.post("/api/auth/email/otp", async (c) => {
  const { email, code } = await readJson(c, OtpBody);
  if (!(await checkLimit(c, "auth", `otp:${c.get("identity").ipHash ?? "anon"}`))) throw tooMany();
  const emailKey = `otp-email:${await sha256Hex(email)}`;
  const ch = await first<{ id: string; otp_hash: string; redirect_to: string | null }>(
    c.env.DB,
    "SELECT id, otp_hash, redirect_to FROM auth_challenges WHERE email = ? AND consumed_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
    email,
    now(),
  );
  if (!ch) throw badRequest("驗證碼錯誤或已過期，請重新寄送", "bad_code");
  // Count the attempt before comparing, atomically, so parallel guesses can't all slip under the cap.
  const slot = await c.env.DB.prepare("UPDATE auth_challenges SET attempts = attempts + 1 WHERE id = ? AND attempts < 5 AND consumed_at IS NULL RETURNING attempts").bind(ch.id).first<{ attempts: number }>();
  if (!slot) throw badRequest("驗證碼錯誤或已過期，請重新寄送", "bad_code");
  const ok = timingSafeEqual(ch.otp_hash, await sha256Hex(`${email}:${code}`));
  if (!ok) {
    // per-email budget across challenges and IPs (IPv6 /64 rotation, distributed guessing)
    if (!(await d1Limit(c.env.DB, emailKey, OTP_EMAIL_BUDGET.limit, OTP_EMAIL_BUDGET.windowMs))) {
      await c.env.DB.prepare("UPDATE auth_challenges SET attempts = 5 WHERE email = ? AND consumed_at IS NULL").bind(email).run();
    }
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
