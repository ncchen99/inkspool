const SENSITIVE = /key|secret|token|authorization|cookie|password|signature|otp/i;
const SECRET_SHAPES = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /(sk|rk|pk)_(live|test)_[A-Za-z0-9]{8,}/g, // Stripe secret / restricted / publishable
  /whsec_[A-Za-z0-9]{8,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g, // Google / Gemini
  /re_[A-Za-z0-9]{16,}/g, // Resend
  /Bearer\s+[A-Za-z0-9._-]{8,}/g,
  /Token\s+[A-Za-z0-9._-]{16,}/g, // Deepgram "Authorization: Token …"
  /(api_key|apikey|access_key_id|secret_access_key)=([A-Za-z0-9._%-]{12,})/gi, // query strings (Soniox, R2/S3)
];

export function redactString(s: string): string {
  let out = s;
  for (const re of SECRET_SHAPES) out = out.replace(re, "[redacted]");
  return out;
}

/** Deep-copy with sensitive keys masked and secret-shaped strings scrubbed. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[depth]";
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE.test(k) ? "[redacted]" : redact(v, depth + 1);
    return out;
  }
  return value;
}

export function log(level: "info" | "warn" | "error", event: string, data: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ level, event, ...(redact(data) as Record<string, unknown>), at: new Date().toISOString() });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}
