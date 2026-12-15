import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import type { Env } from "./env";
import { wrapWorkflowStepError } from "./lib/jobs/diagnostics";
import { runPipeline, type StepRunner } from "./lib/jobs/pipeline";

export interface JobParams {
  jobId: string;
}

/**
 * Durable job runner. Each pipeline step is a Workflow step (persisted result, automatic retries with
 * exponential backoff); provider polling uses step.sleep so a 4-hour recording never holds a request.
 * Errors flagged `retryable: false` (bad audio, refusal, invalid key) stop retries immediately.
 */
export class JobWorkflow extends WorkflowEntrypoint<Env, JobParams> {
  override async run(event: Readonly<WorkflowEvent<JobParams>>, step: WorkflowStep): Promise<void> {
    const runner: StepRunner = {
      do: <T,>(name: string, fn: () => Promise<T>) =>
        step.do(name, { retries: { limit: 3, delay: "15 seconds", backoff: "exponential" }, timeout: "30 minutes" }, async () => {
          try {
            return (await fn()) as never;
          } catch (err) {
            throw wrapWorkflowStepError(err, (message) => new NonRetryableError(message));
          }
        }) as Promise<T>,
      sleep: (name, ms) => step.sleep(name, Math.max(1000, ms)),
    };
    await runPipeline(this.env, event.payload.jobId, runner);
  }
}
