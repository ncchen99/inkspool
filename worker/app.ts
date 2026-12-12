import { Hono } from "hono";
import type { Env } from "./env";
import { config, ConfigError } from "./env";
import { HttpError } from "./lib/http";
import { identityMiddleware, type Identity } from "./lib/auth/identity";
import { csrfMiddleware } from "./lib/security/csrf";
import { rateLimit, shareLimit } from "./lib/security/ratelimit";
import { paywallMiddleware } from "./lib/records/paywall";
import type { RecordRow } from "./lib/records/store";
import { appCsp, SECURITY_HEADERS } from "./lib/security/csp";
import { log } from "./lib/security/redact";
import { auth } from "./routes/auth";
import { jobs } from "./routes/jobs";
import { records } from "./routes/records";
import { billing } from "./routes/billing";
import { newebpay } from "./routes/newebpay";
import { publicRoutes } from "./routes/public";
import { editor } from "./routes/editor";

export type AppEnv = { Bindings: Env; Variables: { identity: Identity; recordRow?: RecordRow } };

export function createApp() {
  const app = new Hono<AppEnv>();

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: { code: err.code, message: err.message } }, err.status);
    if (err instanceof ConfigError) {
      log("error", "config", { message: err.message });
      return c.json({ error: { code: "config", message: "服務設定不完整，請聯絡管理員" } }, 503);
    }
    log("error", "unhandled", { path: c.req.path, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
    return c.json({ error: { code: "internal", message: "伺服器發生錯誤，請稍後再試" } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: "not_found", message: "Not found" } }, 404));

  // Security headers for API responses (user-HTML routes set their own sandbox CSP).
  app.use("*", async (c, next) => {
    await next();
    const p = c.req.path;
    if (p.startsWith("/s/") || p.startsWith("/r/") || p.startsWith("/dev/")) return;
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!c.res.headers.has(k)) c.res.headers.set(k, v);
    if (!c.res.headers.has("Content-Security-Policy")) c.res.headers.set("Content-Security-Policy", appCsp({ dev: config(c.env).insecureLocal, stripe: false }));
  });

  app.get("/healthz", (c) => c.json({ ok: true, service: "inkspool", mock: config(c.env).mock }));

  app.use("*", identityMiddleware);
  app.use("/api/*", rateLimit("api"));
  app.use("/s/*", shareLimit());
  app.use("/api/slugs/check", shareLimit());
  app.use("/api/*", csrfMiddleware);
  app.use("/dev/*", csrfMiddleware);
  // unpaid preview records: exports, sharing and the editor answer 402 (Phase 9B §3)
  app.use("*", paywallMiddleware);

  app.route("/", auth);
  app.route("/", jobs);
  app.route("/", records);
  app.route("/", editor);
  app.route("/", billing);
  app.route("/", newebpay);
  app.route("/", publicRoutes);
  return app;
}
