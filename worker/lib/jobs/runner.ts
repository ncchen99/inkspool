import { config, type Env } from "../../env";
import { log } from "../security/redact";
import { runPipeline, type StepRunner } from "./pipeline";

/** Same step semantics without durability (mock mode, local dev without a Workflow binding). */
export function inlineRunner(): StepRunner {
  return {
    do: async (_name, fn) => {
      let last: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await fn();
        } catch (err) {
          last = err;
          if ((err as { retryable?: boolean }).retryable === false) throw err;
          await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
        }
      }
      throw last;
    },
    sleep: (_name, ms) => new Promise((r) => setTimeout(r, Math.min(ms, 15_000))),
  };
}

/** Dispatch a queued job: durable Workflow in production, inline (waitUntil) in mock/dev. */
export interface WaitUntil {
  waitUntil(p: Promise<unknown>): void;
}

export async function dispatchJob(env: Env, ctx: WaitUntil | null, jobId: string): Promise<string> {
  const cfg = config(env);
  if (env.JOB_WORKFLOW && !cfg.mock) {
    const instance = await env.JOB_WORKFLOW.create({ id: `job-${jobId}`, params: { jobId } });
    await env.DB.prepare("UPDATE jobs SET workflow_instance_id = ? WHERE id = ?").bind(instance.id, jobId).run();
    return instance.id;
  }
  const p = runPipeline(env, jobId, inlineRunner()).catch((err) => log("error", "inline.pipeline", { jobId, error: String(err) }));
  if (ctx) ctx.waitUntil(p);
  else await p;
  return `inline-${jobId}`;
}
