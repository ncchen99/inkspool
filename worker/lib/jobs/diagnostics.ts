/**
 * Phase 23: redacted provider-failure diagnostics in audit_logs, so a production failure can be read
 * from D1 in a second: stage, provider, model, error name, HTTP status and a short scrubbed message.
 * Never transcript text, prompts or keys: messages are secret-scrubbed, URLs cut to their origin,
 * and capped at 200 characters.
 */
import { redactString } from "../security/redact";

export interface ProviderDiagnostic {
  stage: "secondary_stt" | "blueprint" | "writer" | "design" | "pipeline";
  provider: string;
  model: string | null;
  name: string;
  status: number | null;
  message: string;
}

const STEP_ERROR_RE = /^\[inkspool:([A-Za-z]+):([a-z0-9_-]+)\]\s*([\s\S]*)$/;

/**
 * Tag a typed Worker error into its message before it crosses a Cloudflare Workflow `step.do` boundary:
 * Workflows serialize step errors as plain Errors (dropping `instanceof` and custom properties like
 * `code` / `engine`), and overriding `NonRetryableError`'s `name` breaks non-retryable detection.
 */
export function encodeStepError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (STEP_ERROR_RE.test(raw)) return raw;
  const e = err as { name?: unknown; code?: unknown; engine?: unknown } | null;
  const name = typeof e?.name === "string" ? e.name : "";
  if (name === "GenerationError" && typeof e?.code === "string") return `[inkspool:GenerationError:${e.code}] ${raw}`;
  if (name === "ProviderError" && typeof e?.engine === "string") return `[inkspool:ProviderError:${e.engine}] ${raw}`;
  if (name === "PipelineError" && typeof e?.code === "string") return `[inkspool:PipelineError:${e.code}] ${raw}`;
  if (name === "ConfigError") return `[inkspool:ConfigError:config] ${raw}`;
  return raw;
}

export function decodeStepError(err: unknown): { kind: string; code: string; message: string } | null {
  const raw = err instanceof Error ? err.message : String(err);
  const m = STEP_ERROR_RE.exec(raw);
  if (!m) return null;
  return { kind: m[1]!, code: m[2]!, message: m[3]! };
}

export function isStepRetryable(err: unknown): boolean {
  const r = (err as { retryable?: unknown } | null)?.retryable;
  return r !== false;
}

/**
 * Normalize an error thrown inside a Cloudflare Workflow `step.do`:
 *  - non-retryable errors MUST throw `NonRetryableError` with its default `name` ("NonRetryableError")
 *    — overriding the 2nd `name` argument caused Cloudflare Workflows to retry 400s 3 times;
 *  - typed error kind/code are encoded into the message so `runPipeline`'s catch block can still map
 *    them to the right user-facing code after Workflow step serialization drops `instanceof`.
 */
export function wrapWorkflowStepError(err: unknown, makeNonRetryable: (message: string) => Error): Error {
  const encoded = encodeStepError(err);
  if (!isStepRetryable(err)) return makeNonRetryable(encoded);
  if (err instanceof Error && encoded !== err.message) {
    const wrapped = new Error(encoded);
    wrapped.name = err.name;
    return wrapped;
  }
  return err instanceof Error ? err : new Error(encoded);
}

/** Read a short, scrubbed API error message from a non-2xx JSON/text response (never throws). */
export async function apiErrorDetail(res: Response, maxChars = 240): Promise<string> {
  try {
    const text = (await res.text()).trim();
    if (!text) return "";
    try {
      const parsed = JSON.parse(text) as { error?: { message?: unknown; status?: unknown }; message?: unknown };
      const msg = typeof parsed?.error?.message === "string" ? parsed.error.message : typeof parsed?.message === "string" ? parsed.message : "";
      if (msg.trim()) return redactString(msg).replace(/\s+/g, " ").trim().slice(0, maxChars);
    } catch {
      /* non-JSON body */
    }
    return redactString(text).replace(/\s+/g, " ").trim().slice(0, maxChars);
  } catch {
    return "";
  }
}

export function providerDiagnostic(stage: ProviderDiagnostic["stage"], provider: string, err: unknown, model?: string | null): ProviderDiagnostic {
  const e = err as { name?: unknown; message?: unknown; status?: unknown; model?: unknown; causeName?: unknown } | null;
  const decoded = decodeStepError(err);
  const raw = decoded ? decoded.message : typeof e?.message === "string" ? e.message : String(err);
  const message = redactString(raw)
    .replace(/https?:\/\/[^\s"')]+/g, (u) => {
      try {
        return new URL(u).origin;
      } catch {
        return "[url]";
      }
    })
    .replace(/\s+/g, " ")
    .slice(0, 200);
  const baseName = decoded ? decoded.kind : String(e?.name ?? "Error");
  const name = typeof e?.causeName === "string" ? `${baseName}/${e.causeName}` : baseName;
  return {
    stage,
    provider,
    model: (typeof e?.model === "string" ? e.model : null) ?? model ?? null,
    name: name.slice(0, 80),
    status: typeof e?.status === "number" ? e.status : null,
    message,
  };
}
