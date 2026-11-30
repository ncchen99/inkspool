import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../../app";
import { config } from "../../env";
import { verifyCsrf } from "../auth/identity";
import { errorJson } from "../http";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence for state-changing /api routes:
 *  1. Origin (or Sec-Fetch-Site) must be same-origin with APP_URL;
 *  2. X-Inkspool-CSRF must equal the identity-bound token from GET /api/me.
 * Upload part PUTs carry a signed per-part token instead (checked in the route) but still need (1).
 * The Stripe webhook is exempt (signature-verified).
 */
export const csrfMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (SAFE.has(c.req.method)) return next();
  const path = c.req.path;
  if (path === "/api/webhooks/stripe") return next();
  // NewebPay posts these cross-site (server to server, and the payer's browser); both are verified by TradeSha
  if (path === "/api/webhooks/newebpay" || path === "/api/billing/newebpay/return") return next();
  const cfg = config(c.env);
  // mock stand-in for the external NewebPay gateway: receives the cross-site MPG form post (TradeSha-verified)
  if (path === "/dev/newebpay/mpg" && cfg.mock) return next();
  const origin = c.req.header("origin");
  const site = c.req.header("sec-fetch-site");
  const sameOrigin = origin ? origin === cfg.appUrl.origin || origin === new URL(c.req.url).origin : site === "same-origin";
  if (!sameOrigin) return errorJson(c, 403, "bad_origin", "請求來源不正確");
  if (/^\/api\/uploads\/[^/]+\/parts\/\d+$/.test(path) && c.req.method === "PUT") return next();
  if (path.startsWith("/dev/") && cfg.mock) return next();
  if (!(await verifyCsrf(c.env, c.get("identity"), c.req.header("x-inkspool-csrf")))) {
    return errorJson(c, 403, "bad_csrf", "安全驗證失敗，請重新整理頁面後再試");
  }
  return next();
};
