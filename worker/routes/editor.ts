import { Hono } from "hono";
import type { AppEnv } from "../app";

/** Inline editor & AI revision routes (Phase 4.5). */
export const editor = new Hono<AppEnv>();
