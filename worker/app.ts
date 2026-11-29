import { Hono } from "hono";
import type { Env } from "./env";

export type AppEnv = { Bindings: Env };

export function createApp() {
  const app = new Hono<AppEnv>();
  app.get("/healthz", (c) => c.json({ ok: true, service: "inkspool" }));
  return app;
}
