/**
 * Phase 18 §3: Claude on Amazon Bedrock, Cloudflare-Workers-native.
 *
 * Bedrock's `bedrock-mantle` endpoint serves the Anthropic Messages API unchanged
 * (`https://bedrock-mantle.{region}.api.aws/anthropic/v1/messages`, standard SSE streaming, prompt
 * caching and adaptive thinking supported; server-side `fallbacks` are not). So the existing,
 * lazily-loaded Anthropic SDK does the streaming and parsing; this module only supplies the base URL
 * and a `fetch` that authenticates each request, with no AWS SDK and no Node-only code:
 *  - Bedrock API key (`AWS_BEARER_TOKEN_BEDROCK`) → `Authorization: Bearer …`
 *  - otherwise AWS SigV4 (service `bedrock-mantle`) signed with Web Crypto from
 *    `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` (+ optional `AWS_SESSION_TOKEN`)
 * The SDK's `x-api-key` is always removed, so the Anthropic key never leaves for AWS and vice versa.
 *
 * Phase 25B: cross-region inference profiles (`global.anthropic.claude-sonnet-5-5`, `us.…`, ARNs) are
 * served by Bedrock Runtime, not mantle. bedrockFetch reroutes those requests to
 * `bedrock-runtime.{region}.amazonaws.com/model/{id}/invoke[-with-response-stream]`, reshapes the body
 * (no `model` / `stream`, `anthropic_version: bedrock-2023-05-31`), signs for service `bedrock`, and
 * decodes the binary AWS EventStream response back into Anthropic SSE, so claude.ts and the SDK see
 * exactly what mantle (or the Claude API) would have sent.
 */

export const DEFAULT_BEDROCK_CLAUDE_MODEL = "anthropic.claude-opus-5-5";
/** Phase 25: section renders, repairs, clean single pass, blueprint fallback (verified live on bedrock-mantle us-east-1) */
/** Phase 25B: Sonnet 5.5 via the global cross-region inference profile on Bedrock Runtime (verified live us-east-1) */
export const DEFAULT_BEDROCK_SECTION_MODEL = "global.anthropic.claude-sonnet-5-5";
export const BEDROCK_SERVICE = "bedrock-mantle";
export const BEDROCK_RUNTIME_SERVICE = "bedrock";
export const BEDROCK_RUNTIME_ANTHROPIC_VERSION = "bedrock-2023-05-31";

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}
export type BedrockAuth = { kind: "bearer"; token: string } | { kind: "sigv4"; credentials: AwsCredentials };
export interface BedrockConfig {
  region: string;
  auth: BedrockAuth;
}

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
function checkRegion(region: string): string {
  if (!REGION_RE.test(region)) throw new Error(`invalid AWS region "${region}"`);
  return region;
}

export function bedrockBaseUrl(region: string): string {
  return `https://bedrock-mantle.${checkRegion(region)}.api.aws/anthropic`;
}

/**
 * Phase 25B: model ids Bedrock Runtime serves and mantle does not — cross-region inference profiles
 * (`global.` / `us.` / `eu.` / `apac.` / `ap.` / `jp.` / `au.` / `us-gov.` prefixes) and ARNs. Plain
 * `anthropic.*` ids stay on mantle.
 */
export function isBedrockRuntimeModel(model: unknown): model is string {
  return typeof model === "string" && (/^(global|us|eu|apac|ap|jp|au|ca|us-gov)\.anthropic\./.test(model) || /^arn:aws[a-z-]*:bedrock:/.test(model));
}

export function bedrockRuntimeUrl(region: string, model: string, stream: boolean): string {
  return `https://bedrock-runtime.${checkRegion(region)}.amazonaws.com/model/${encodeURIComponent(model)}/${stream ? "invoke-with-response-stream" : "invoke"}`;
}

const isAwsHost = (host: string) => host.endsWith(".api.aws") || host.endsWith(".amazonaws.com");

/** request bytes backed by a plain ArrayBuffer (what Web Crypto and fetch accept under every lib) */
type Bytes = Uint8Array<ArrayBuffer>;
const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sha256Hex(data: string | Bytes): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? enc.encode(data) : data));
}
async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key instanceof ArrayBuffer ? key : new Uint8Array(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}
/** RFC 3986 encoding as SigV4 wants it (encodeURIComponent leaves !'()* alone). */
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignInput {
  method: string;
  url: string;
  /** headers to send; every one listed here is signed (names are lower-cased) */
  headers: Record<string, string>;
  body: string | Bytes;
  region: string;
  service: string;
  credentials: AwsCredentials;
  /** fixed clock for tests */
  now?: Date;
  /** add x-amz-content-sha256 (default true; the AWS test suite vectors leave it out) */
  contentSha256Header?: boolean;
}

/**
 * AWS Signature Version 4. Returns the headers to send (input headers + x-amz-date,
 * x-amz-content-sha256, x-amz-security-token when present, and Authorization).
 */
export async function signV4(i: SignInput): Promise<Record<string, string>> {
  const url = new URL(i.url);
  const now = i.now ?? new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const date = amzDate.slice(0, 8);
  const payloadHash = await sha256Hex(i.body);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(i.headers)) headers[k.toLowerCase()] = v;
  headers.host = url.host;
  headers["x-amz-date"] = amzDate;
  if (i.contentSha256Header !== false) headers["x-amz-content-sha256"] = payloadHash;
  if (i.credentials.sessionToken) headers["x-amz-security-token"] = i.credentials.sessionToken;

  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]!.trim().replace(/\s+/g, " ")}\n`).join("");
  const signedHeaders = names.join(";");
  // non-S3 services: each path segment URI-encoded twice (the URL parser already encoded once)
  const canonicalUri = url.pathname.split("/").map((seg) => rfc3986(seg)).join("/") || "/";
  const canonicalQuery = [...url.searchParams.entries()]
    .map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonicalRequest = [i.method.toUpperCase(), canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${date}/${i.region}/${i.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  let key: ArrayBuffer = await hmac(enc.encode(`AWS4${i.credentials.secretAccessKey}`), date);
  for (const part of [i.region, i.service, "aws4_request"]) key = await hmac(key, part);
  const signature = hex(await hmac(key, stringToSign));
  const out = { ...headers };
  delete out.host; // fetch sets it
  out.authorization = `AWS4-HMAC-SHA256 Credential=${i.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return out;
}

/** Headers we sign; the SDK's telemetry headers ride along unsigned (SigV4 allows that). */
const SIGNED = new Set(["content-type", "anthropic-version", "accept"]);

/**
 * fetch for the Anthropic SDK pointed at bedrock-mantle: drops `?beta=true` (the beta Messages path
 * the SDK uses is the same endpoint here), removes the Anthropic key, and authenticates for AWS.
 * Requests for a Bedrock Runtime model (see isBedrockRuntimeModel) are rerouted to Bedrock Runtime and
 * their EventStream responses translated to Anthropic SSE.
 */
export function bedrockFetch(cfg: BedrockConfig, base: FetchFn = (i, init) => fetch(i, init), now?: () => Date): FetchFn {
  return async (input, init = {}) => {
    const req = input instanceof Request ? input : null;
    let url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    if (!url.host.endsWith(".api.aws")) throw new Error("bedrock fetch refused a non-AWS host");
    url.searchParams.delete("beta");
    const method = (init.method ?? req?.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers ?? req?.headers);
    headers.delete("x-api-key");
    headers.delete("authorization");
    headers.delete("anthropic-beta");
    let body: string | Bytes = "";
    if (typeof init.body === "string") body = init.body;
    else if (init.body instanceof Uint8Array) body = new Uint8Array(init.body);
    else if (init.body instanceof ArrayBuffer) body = new Uint8Array(init.body);
    else if (init.body != null) body = new Uint8Array(await new Response(init.body).arrayBuffer());
    else if (req && method !== "GET") body = new Uint8Array(await req.arrayBuffer());

    let service = BEDROCK_SERVICE;
    let runtime: { stream: boolean } | null = null;
    if (method === "POST" && url.pathname.endsWith("/v1/messages")) {
      const parsed = parseJsonBody(body);
      if (parsed && isBedrockRuntimeModel(parsed.model)) {
        const { model, stream, ...rest } = parsed;
        runtime = { stream: stream === true };
        url = new URL(bedrockRuntimeUrl(cfg.region, model as string, runtime.stream));
        body = JSON.stringify({ anthropic_version: BEDROCK_RUNTIME_ANTHROPIC_VERSION, ...rest });
        service = BEDROCK_RUNTIME_SERVICE;
        headers.delete("anthropic-version"); // lives in the body on Bedrock Runtime
        headers.set("content-type", "application/json");
        headers.set("accept", runtime.stream ? "application/vnd.amazon.eventstream" : "application/json");
      }
    }
    if (!isAwsHost(url.host)) throw new Error("bedrock fetch refused a non-AWS host");

    if (cfg.auth.kind === "bearer") {
      headers.set("authorization", `Bearer ${cfg.auth.token}`);
    } else {
      const toSign: Record<string, string> = {};
      headers.forEach((v, k) => {
        if (SIGNED.has(k)) toSign[k] = v;
      });
      const signed = await signV4({ method, url: url.toString(), headers: toSign, body, region: cfg.region, service, credentials: cfg.auth.credentials, now: now?.() });
      for (const [k, v] of Object.entries(signed)) headers.set(k, v);
    }
    const res = await base(url.toString(), { method, headers, body: method === "GET" || method === "HEAD" ? undefined : body, signal: init.signal ?? req?.signal });
    return runtime ? runtimeResponse(res, runtime.stream) : res;
  };
}

function parseJsonBody(body: string | Bytes): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ───────────────────────── Bedrock Runtime → Anthropic wire format ─────────────────────────

/** Bedrock exception names → Anthropic error types (the SDK maps by HTTP status; this keeps messages honest). */
function anthropicErrorType(awsType: string, status: number): string {
  const t = awsType.split(":")[0]!.replace(/Exception$/, "");
  if (t === "Throttling" || t === "ServiceQuotaExceeded" || status === 429) return "rate_limit_error";
  if (t === "AccessDenied" || status === 403) return "permission_error";
  if (t === "UnrecognizedClient" || status === 401) return "authentication_error";
  if (t === "ResourceNotFound" || status === 404) return "not_found_error";
  if (t === "ModelNotReady" || t === "ServiceUnavailable" || status === 503) return "overloaded_error";
  if (t === "Validation" || status === 400) return "invalid_request_error";
  return "api_error";
}

/** status a mid-stream exception frame would have carried as an HTTP response */
const EXCEPTION_STATUS: Record<string, number> = {
  throttlingException: 429,
  serviceUnavailableException: 503,
  modelNotReadyException: 503,
  validationException: 400,
  modelStreamErrorException: 500,
  modelTimeoutException: 408,
  internalServerException: 500,
};

function errorJson(awsType: string, status: number, message: string): string {
  return JSON.stringify({ type: "error", error: { type: anthropicErrorType(awsType.charAt(0).toUpperCase() + awsType.slice(1), status), message: `Bedrock ${awsType || status}: ${message}` } });
}

function copyRequestId(from: Headers, to: Headers) {
  const id = from.get("x-amzn-requestid");
  if (id) to.set("request-id", id);
}

async function runtimeResponse(res: Response, stream: boolean): Promise<Response> {
  const headers = new Headers();
  copyRequestId(res.headers, headers);
  if (!res.ok) {
    const text = await res.text();
    let message = text.slice(0, 1000);
    try {
      const j = JSON.parse(text) as { message?: string; Message?: string };
      message = j.message ?? j.Message ?? message;
    } catch {
      /* non-JSON error body */
    }
    headers.set("content-type", "application/json");
    const awsType = (res.headers.get("x-amzn-errortype") ?? "").split(":")[0]!;
    return new Response(errorJson(awsType, res.status, message), { status: res.status, statusText: res.statusText, headers });
  }
  if (!stream || !res.body) {
    headers.set("content-type", res.headers.get("content-type") ?? "application/json");
    return new Response(res.body, { status: res.status, headers });
  }
  headers.set("content-type", "text/event-stream");
  return new Response(res.body.pipeThrough(eventStreamToSse()), { status: res.status, headers });
}

// CRC32 (IEEE), as the EventStream prelude and message trailers use it
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface EventStreamMessage {
  headers: Record<string, string | number | boolean | Uint8Array>;
  payload: Uint8Array;
}

const dec = new TextDecoder();

/** One `application/vnd.amazon.eventstream` frame (prelude CRC and message CRC both checked). */
export function decodeEventStreamFrame(frame: Uint8Array): EventStreamMessage {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const total = view.getUint32(0);
  const headersLen = view.getUint32(4);
  if (total !== frame.length || total < 16 || headersLen > total - 16) throw new Error("eventstream: bad frame length");
  if (crc32(frame.subarray(0, 8)) !== view.getUint32(8)) throw new Error("eventstream: prelude CRC mismatch");
  if (crc32(frame.subarray(0, total - 4)) !== view.getUint32(total - 4)) throw new Error("eventstream: message CRC mismatch");
  const headers: EventStreamMessage["headers"] = {};
  let p = 12;
  const end = 12 + headersLen;
  while (p < end) {
    const nameLen = view.getUint8(p++);
    const name = dec.decode(frame.subarray(p, p + nameLen));
    p += nameLen;
    const type = view.getUint8(p++);
    switch (type) {
      case 0: headers[name] = true; break;
      case 1: headers[name] = false; break;
      case 2: headers[name] = view.getInt8(p); p += 1; break;
      case 3: headers[name] = view.getInt16(p); p += 2; break;
      case 4: headers[name] = view.getInt32(p); p += 4; break;
      case 5: case 8: headers[name] = Number(view.getBigInt64(p)); p += 8; break;
      case 6: case 7: {
        const len = view.getUint16(p);
        p += 2;
        const v = frame.subarray(p, p + len);
        headers[name] = type === 7 ? dec.decode(v) : v;
        p += len;
        break;
      }
      case 9: headers[name] = frame.subarray(p, p + 16); p += 16; break;
      default: throw new Error(`eventstream: unknown header type ${type}`);
    }
  }
  return { headers, payload: frame.subarray(end, total - 4) };
}

function base64ToString(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return dec.decode(bytes);
}

/** Anthropic SSE text for one decoded frame (chunk → its event; exception → `event: error`). */
export function frameToSse(msg: EventStreamMessage): string {
  const messageType = msg.headers[":message-type"];
  const payload = dec.decode(msg.payload);
  if (messageType === "event") {
    if (msg.headers[":event-type"] !== "chunk") return "";
    const { bytes } = JSON.parse(payload) as { bytes?: string };
    if (!bytes) return "";
    const json = base64ToString(bytes);
    const type = (JSON.parse(json) as { type?: string }).type ?? "message";
    return `event: ${type}\ndata: ${json}\n\n`;
  }
  const awsType = String(msg.headers[":exception-type"] ?? msg.headers[":error-code"] ?? "internalServerException");
  let message = payload || String(msg.headers[":error-message"] ?? "stream error");
  try {
    const j = JSON.parse(payload) as { message?: string; Message?: string };
    message = j.message ?? j.Message ?? message;
  } catch {
    /* plain-text payload */
  }
  return `event: error\ndata: ${errorJson(awsType, EXCEPTION_STATUS[awsType] ?? 500, message)}\n\n`;
}

/**
 * TransformStream: AWS EventStream bytes in (frames may split or coalesce across chunks), Anthropic SSE
 * bytes out. A corrupt frame or a truncated tail becomes an SSE `error` event, never a silent stop.
 */
export function eventStreamToSse(): TransformStream<Uint8Array, Uint8Array> {
  let buf = new Uint8Array(0);
  const out = new TextEncoder();
  const fail = (c: TransformStreamDefaultController<Uint8Array>, message: string) => c.enqueue(out.encode(`event: error\ndata: ${errorJson("modelStreamErrorException", 500, message)}\n\n`));
  return new TransformStream({
    transform(chunk, c) {
      const next = new Uint8Array(buf.length + chunk.length);
      next.set(buf);
      next.set(chunk, buf.length);
      buf = next;
      while (buf.length >= 12) {
        const total = new DataView(buf.buffer, buf.byteOffset, 4).getUint32(0);
        if (total < 16) {
          fail(c, "eventstream: bad frame length");
          buf = new Uint8Array(0);
          c.terminate();
          return;
        }
        if (buf.length < total) break;
        try {
          const sse = frameToSse(decodeEventStreamFrame(buf.subarray(0, total)));
          if (sse) c.enqueue(out.encode(sse));
        } catch (e) {
          fail(c, (e as Error).message);
          buf = new Uint8Array(0);
          c.terminate();
          return;
        }
        buf = buf.slice(total);
      }
    },
    flush(c) {
      if (buf.length) fail(c, "eventstream: truncated frame at end of stream");
    },
  });
}

/** Claude client options for the Anthropic SDK: direct API, or Bedrock (base URL + signing fetch). */
export interface ClaudeClientOptions {
  provider: "anthropic" | "bedrock";
  apiKey: string;
  baseURL?: string;
  fetch?: FetchFn;
}

export function anthropicClientOptions(apiKey: string, fetchImpl?: FetchFn): ClaudeClientOptions {
  return { provider: "anthropic", apiKey, ...(fetchImpl ? { fetch: fetchImpl } : {}) };
}

export function bedrockClientOptions(cfg: BedrockConfig, base?: FetchFn): ClaudeClientOptions {
  // the SDK insists on an apiKey; bedrockFetch strips it before anything leaves the Worker
  return { provider: "bedrock", apiKey: "bedrock", baseURL: bedrockBaseUrl(cfg.region), fetch: bedrockFetch(cfg, base) };
}
