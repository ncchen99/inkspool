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
 */

export const DEFAULT_BEDROCK_CLAUDE_MODEL = "anthropic.claude-opus-5-5";
/** Phase 25: section renders, repairs, clean single pass, blueprint fallback (verified live on bedrock-mantle us-east-1) */
export const DEFAULT_BEDROCK_SECTION_MODEL = "anthropic.claude-sonnet-5";
export const BEDROCK_SERVICE = "bedrock-mantle";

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

export function bedrockBaseUrl(region: string): string {
  if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw new Error(`invalid AWS region "${region}"`);
  return `https://bedrock-mantle.${region}.api.aws/anthropic`;
}

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sha256Hex(data: string | Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? enc.encode(data) : data));
}
async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}
/** RFC 3986 encoding as SigV4 wants it (encodeURIComponent leaves !'()* alone). */
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignInput {
  method: string;
  url: string;
  /** headers to send; every one listed here is signed (names are lower-cased) */
  headers: Record<string, string>;
  body: string | Uint8Array;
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
 */
export function bedrockFetch(cfg: BedrockConfig, base: FetchFn = (i, init) => fetch(i, init), now?: () => Date): FetchFn {
  return async (input, init = {}) => {
    const req = input instanceof Request ? input : null;
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    if (!url.host.endsWith(".api.aws")) throw new Error("bedrock fetch refused a non-AWS host");
    url.searchParams.delete("beta");
    const method = (init.method ?? req?.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers ?? req?.headers);
    headers.delete("x-api-key");
    headers.delete("authorization");
    headers.delete("anthropic-beta");
    let body: string | Uint8Array = "";
    if (typeof init.body === "string") body = init.body;
    else if (init.body instanceof Uint8Array) body = init.body;
    else if (init.body instanceof ArrayBuffer) body = new Uint8Array(init.body);
    else if (init.body != null) body = new Uint8Array(await new Response(init.body).arrayBuffer());
    else if (req && method !== "GET") body = new Uint8Array(await req.arrayBuffer());
    if (cfg.auth.kind === "bearer") {
      headers.set("authorization", `Bearer ${cfg.auth.token}`);
    } else {
      const toSign: Record<string, string> = {};
      headers.forEach((v, k) => {
        if (SIGNED.has(k)) toSign[k] = v;
      });
      const signed = await signV4({ method, url: url.toString(), headers: toSign, body, region: cfg.region, service: BEDROCK_SERVICE, credentials: cfg.auth.credentials, now: now?.() });
      for (const [k, v] of Object.entries(signed)) headers.set(k, v);
    }
    return base(url.toString(), { method, headers, body: method === "GET" || method === "HEAD" ? undefined : body, signal: init.signal ?? req?.signal });
  };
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
