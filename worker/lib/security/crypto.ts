const enc = new TextEncoder();
const B32 = "abcdefghijkmnpqrstuvwxyz23456789"; // no l/o/0/1 — unambiguous when read aloud

/** Random id with ~5 bits/char. 20 chars ≈ 100 bits. Optional prefix for readability in logs. */
export function randomId(prefix = "", length = 20): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = "";
  for (const b of bytes) out += B32[b & 31];
  return prefix ? `${prefix}_${out}` : out;
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function randomDigits(n: number): string {
  const out: string[] = [];
  while (out.length < n) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0]!;
    if (b < 250) out.push(String(b % 10)); // reject 250–255 to avoid modulo bias
  }
  return out.join("");
}

export function base64url(bytes: Uint8Array | ArrayBuffer): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === "string" ? enc.encode(input) : input;
  return toHex(await crypto.subtle.digest("SHA-256", data));
}

const keyCache = new Map<string, Promise<CryptoKey>>();
function hmacKey(secret: string): Promise<CryptoKey> {
  let k = keyCache.get(secret);
  if (!k) {
    k = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    keyCache.set(secret, k);
  }
  return k;
}

export async function hmacSha256(secret: string, message: string): Promise<Uint8Array> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(message));
  return new Uint8Array(sig);
}

export async function hmacHex(secret: string, message: string): Promise<string> {
  return toHex(await hmacSha256(secret, message));
}

export async function hmacB64(secret: string, message: string): Promise<string> {
  return base64url(await hmacSha256(secret, message));
}

/** Constant-time string comparison (length is not secret). */
export function timingSafeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

/** `<value>.<sig>` tokens bound to a purpose so a guest token can never be replayed as a CSRF token. */
export async function signValue(secret: string, purpose: string, value: string): Promise<string> {
  return `${value}.${await hmacB64(secret, `${purpose}:${value}`)}`;
}

export async function verifySignedValue(secret: string, purpose: string, token: string | undefined | null): Promise<string | null> {
  if (!token) return null;
  const i = token.lastIndexOf(".");
  if (i <= 0) return null;
  const value = token.slice(0, i);
  const expected = await hmacB64(secret, `${purpose}:${value}`);
  return timingSafeEqual(expected, token.slice(i + 1)) ? value : null;
}

/** Time-limited signed URL query (`exp`, `sig`) for media fetches by STT providers. */
export async function signUrlParams(secret: string, path: string, ttlSeconds: number, now = Date.now()): Promise<{ exp: string; sig: string }> {
  const exp = String(Math.floor(now / 1000) + ttlSeconds);
  return { exp, sig: await hmacB64(secret, `url:${path}:${exp}`) };
}

export async function verifyUrlParams(secret: string, path: string, exp: string | null, sig: string | null, now = Date.now()): Promise<boolean> {
  if (!exp || !sig || !/^\d{9,11}$/.test(exp)) return false;
  if (Number(exp) * 1000 < now) return false;
  return timingSafeEqual(await hmacB64(secret, `url:${path}:${exp}`), sig);
}

/**
 * IPv6 clients usually control a whole /64, so rate limits keyed on the full address are trivially
 * bypassed by rotating the interface id. Key IPv6 by its /64 prefix; IPv4 stays per address.
 */
export function ipSubject(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = ip.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return `${full.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "") || "0").join(":")}::/64`;
}

export async function hashIp(secret: string, ip: string | null | undefined): Promise<string | null> {
  if (!ip) return null;
  return (await hmacHex(secret, `ip:${ipSubject(ip)}`)).slice(0, 24);
}
