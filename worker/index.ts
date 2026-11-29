import { createApp } from "./app";
import type { Env } from "./env";
import { sweep } from "./lib/jobs/sweep";

export { JobWorkflow } from "./workflow";

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(sweep(env));
  },
} satisfies ExportedHandler<Env>;
