import { SELF, createExecutionContext, env } from "cloudflare:test";
import { base64url } from "../../worker/lib/security/crypto";
import { createApp } from "../../worker/app";
import type { Env } from "../../worker/env";

let app: ReturnType<typeof createApp> | null = null;

export const ORIGIN = "http://localhost:5173";

/** Minimal browser: cookie jar + CSRF header + same-origin Origin. */
export class Browser {
  cookies = new Map<string, string>();
  csrf = "";
  private appEnv: Env | null = null;
  /**
   * optional client IP (sent as cf-connecting-ip, like Cloudflare does); optional extra vars run the
   * request through the app with those vars layered over the test bindings (e.g. tighter limits)
   */
  constructor(
    public ip?: string,
    public vars?: Record<string, string>,
  ) {}

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  absorb(res: Response) {
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const i = pair!.indexOf("=");
      const name = pair!.slice(0, i).trim();
      const value = pair!.slice(i + 1).trim();
      if (/max-age=0/i.test(sc) || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  async fetch(path: string, init: RequestInit & { json?: unknown; noCsrf?: boolean; origin?: string | null } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set("cookie", this.cookieHeader());
    if (this.ip) headers.set("cf-connecting-ip", this.ip);
    const method = (init.method ?? (init.json !== undefined ? "POST" : "GET")).toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      if (init.origin !== null) headers.set("origin", init.origin ?? ORIGIN);
      if (!init.noCsrf && this.csrf) headers.set("x-inkspool-csrf", this.csrf);
    }
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.json);
    }
    let res: Response;
    if (this.vars) {
      this.appEnv ??= { ...(env as unknown as Env), ...this.vars } as Env;
      res = await (app ??= createApp()).fetch(new Request(`${ORIGIN}${path}`, { ...init, method, headers, body, redirect: "manual" }), this.appEnv, createExecutionContext());
    } else res = await SELF.fetch(`${ORIGIN}${path}`, { ...init, method, headers, body, redirect: "manual" });
    this.absorb(res);
    return res;
  }

  async me() {
    const res = await this.fetch("/api/me");
    const body = (await res.json()) as { csrf: string; user: { id: string; email: string; walletBalanceMicros: number } | null; guest: { id: string } | null };
    this.csrf = body.csrf;
    return body;
  }

  async json<T = Record<string, unknown>>(path: string, init: Parameters<Browser["fetch"]>[1] = {}): Promise<{ status: number; body: T }> {
    const res = await this.fetch(path, init);
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
  }
}

export function wavBytes(seconds: number, rate = 8000): Uint8Array {
  const dataLen = Math.round(seconds * rate) * 2;
  const b = new Uint8Array(44 + dataLen);
  const v = new DataView(b.buffer);
  const s = (o: number, t: string) => [...t].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
  s(0, "RIFF");
  v.setUint32(4, 36 + dataLen, true);
  s(8, "WAVE");
  s(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  s(36, "data");
  v.setUint32(40, dataLen, true);
  return b;
}

export async function uploadFile(b: Browser, jobId: string, kind: string, filename: string, bytes: Uint8Array) {
  const create = await b.json<{ uploadId: string; parts: { n: number; url: string; size: number }[] }>(`/api/jobs/${jobId}/uploads`, {
    json: { kind, filename, size: bytes.length, head: base64url(bytes.subarray(0, 4096)) },
  });
  if (create.status !== 201) return { status: create.status, body: create.body };
  const etags: { n: number; etag: string }[] = [];
  let offset = 0;
  for (const p of create.body.parts) {
    const chunk = bytes.subarray(offset, offset + p.size);
    offset += p.size;
    const r = await b.json<{ etag: string }>(p.url, { method: "PUT", body: chunk, headers: { "content-length": String(chunk.length) } });
    if (r.status !== 200) return { status: r.status, body: r.body };
    etags.push({ n: p.n, etag: r.body.etag });
  }
  const done = await b.json(`/api/uploads/${create.body.uploadId}/complete`, { json: { parts: etags } });
  return { status: done.status, body: done.body, uploadId: create.body.uploadId };
}

export async function waitForJob(b: Browser, jobId: string, done = ["completed", "failed"], timeoutMs = 20_000) {
  const start = Date.now();
  for (;;) {
    const r = await b.json<{ status: string; recordId: string | null; errorMessage: string | null }>(`/api/jobs/${jobId}`);
    if (done.includes(r.body.status)) return r.body;
    if (Date.now() - start > timeoutMs) throw new Error(`job stuck in ${r.body.status}`);
    await new Promise((res) => setTimeout(res, 150));
  }
}

export { env, SELF };
