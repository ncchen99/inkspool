/**
 * Phase 23: redacted provider-failure diagnostics in audit_logs, so a production failure can be read
 * from D1 in a second: stage, provider, model, error name, HTTP status and a short scrubbed message.
 * Never transcript text, prompts or keys: messages are secret-scrubbed, URLs cut to their origin,
 * and capped at 200 characters.
 */
import { redactString } from "../security/redact";

export interface ProviderDiagnostic {
  stage: "secondary_stt" | "writer" | "design";
  provider: string;
  model: string | null;
  name: string;
  status: number | null;
  message: string;
}

export function providerDiagnostic(stage: ProviderDiagnostic["stage"], provider: string, err: unknown, model?: string | null): ProviderDiagnostic {
  const e = err as { name?: unknown; message?: unknown; status?: unknown; model?: unknown; causeName?: unknown } | null;
  const raw = typeof e?.message === "string" ? e.message : String(err);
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
  const name = typeof e?.causeName === "string" ? `${String(e?.name ?? "Error")}/${e.causeName}` : String(e?.name ?? "Error");
  return {
    stage,
    provider,
    model: (typeof e?.model === "string" ? e.model : null) ?? model ?? null,
    name: name.slice(0, 80),
    status: typeof e?.status === "number" ? e.status : null,
    message,
  };
}
