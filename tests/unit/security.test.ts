import { describe, expect, it } from "vitest";
import { randomId, randomDigits, signValue, verifySignedValue, signUrlParams, verifyUrlParams, timingSafeEqual, sha256Hex, base64url, base64urlDecode } from "../../worker/lib/security/crypto";
import { escapeHtml, cleanText, jsonForScript } from "../../worker/lib/security/escape";
import { userHtmlCsp, appCsp, userHtmlHeaders } from "../../worker/lib/security/csp";
import { redact } from "../../worker/lib/security/redact";

const SECRET = "test-secret-0123456789abcdef0123456789";

describe("crypto", () => {
  it("generates unambiguous random ids and digits", () => {
    const id = randomId("job");
    expect(id).toMatch(/^job_[a-km-np-z2-9]{20}$/);
    expect(new Set(Array.from({ length: 200 }, () => randomId())).size).toBe(200);
    expect(randomDigits(6)).toMatch(/^\d{6}$/);
  });
  it("signs values bound to a purpose", async () => {
    const t = await signValue(SECRET, "guest", "g_abc");
    expect(await verifySignedValue(SECRET, "guest", t)).toBe("g_abc");
    expect(await verifySignedValue(SECRET, "csrf", t)).toBeNull();
    expect(await verifySignedValue("other-secret-xxxxxxxxxxxxxxxxxxxx", "guest", t)).toBeNull();
    expect(await verifySignedValue(SECRET, "guest", t.replace("g_abc", "g_abd"))).toBeNull();
    expect(await verifySignedValue(SECRET, "guest", "nodot")).toBeNull();
  });
  it("signs expiring URLs", async () => {
    const now = Date.UTC(2026, 10, 29);
    const { exp, sig } = await signUrlParams(SECRET, "/api/media/u1", 600, now);
    expect(await verifyUrlParams(SECRET, "/api/media/u1", exp, sig, now + 1000)).toBe(true);
    expect(await verifyUrlParams(SECRET, "/api/media/u2", exp, sig, now)).toBe(false);
    expect(await verifyUrlParams(SECRET, "/api/media/u1", exp, sig, now + 601_000)).toBe(false);
    expect(await verifyUrlParams(SECRET, "/api/media/u1", null, sig, now)).toBe(false);
  });
  it("compares in constant time and hashes", async () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(base64urlDecode(base64url(new Uint8Array([250, 251, 252])))).toEqual(new Uint8Array([250, 251, 252]));
  });
});

describe("escaping", () => {
  it("escapes HTML and cleans metadata", () => {
    expect(escapeHtml(`<img src=x onerror="a">'\``)).toBe("&lt;img src=x onerror=&quot;a&quot;&gt;&#39;&#96;");
    expect(cleanText("  讀書會\n\n 第三次\u202e\u0000 ", 5)).toBe("讀書會 第");
    expect(jsonForScript({ a: "</script><b>" })).not.toContain("</script>");
  });
});

describe("CSP", () => {
  it("sandboxes user HTML with an opaque origin and no network", () => {
    const csp = userHtmlCsp({ frameable: false });
    expect(csp).toMatch(/^sandbox allow-scripts/);
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(userHtmlCsp({ frameable: true })).toContain("frame-ancestors 'self'");
    expect(userHtmlHeaders({ frameable: false, noindex: true })["X-Robots-Tag"]).toContain("noindex");
    expect(appCsp({ dev: false, stripe: false })).toContain("frame-ancestors 'none'");
    expect(appCsp({ dev: false, stripe: false })).not.toContain("unsafe-inline' https");
  });
});

describe("redaction", () => {
  it("masks secrets by key and by shape", () => {
    const out = redact({ apiKey: "x", nested: { authorization: "Bearer abc" }, msg: "failed with sk-ant-api03-ABCDEFGHIJKL and sk_live_ABCDEFGHIJKL", list: ["whsec_ABCDEFGHIJ"] }) as Record<string, unknown>;
    expect(JSON.stringify(out)).not.toMatch(/sk-ant-api03-ABC|sk_live_ABC|whsec_ABC|Bearer abc/);
    expect(out.apiKey).toBe("[redacted]");
  });
});

describe("config guards", () => {
  it("refuses mock mode on a public https URL and requires a strong session secret", async () => {
    const { config, ConfigError } = await import("../../worker/env");
    const base = { DB: {}, STORAGE: {}, SHORTLINKS: {} } as never;
    expect(() => config({ ...(base as object), APP_URL: "https://inkspool.example", INKSPOOL_MOCK_EXTERNAL: "1", SESSION_SECRET: "x".repeat(40) } as never)).toThrow(ConfigError);
    expect(config({ ...(base as object), APP_URL: "https://preview.example", INKSPOOL_MOCK_EXTERNAL: "1", INKSPOOL_ALLOW_MOCK_ON_PUBLIC: "1", SESSION_SECRET: "x".repeat(40) } as never).mock).toBe(true);
    expect(() => config({ ...(base as object), APP_URL: "https://inkspool.example", SESSION_SECRET: "short" } as never)).toThrow("SESSION_SECRET");
    expect(() => config({ ...(base as object), APP_URL: "http://inkspool.example", SESSION_SECRET: "x".repeat(40) } as never)).toThrow("https");
    const prod = config({ ...(base as object), APP_URL: "https://inkspool.example", SESSION_SECRET: "x".repeat(40), SECONDARY_STT: "gemini" } as never);
    expect(prod.mock).toBe(false);
    expect(prod.secondary).toBe("none"); // no Gemini/Deepgram key → Soniox-only, never priced
  });
  it("static assets ship a strict CSP without inline scripts", async () => {
    const { readFileSync } = await import("node:fs");
    const headers = readFileSync("public/_headers", "utf8");
    // only 'self' plus Cloudflare Web Analytics and Turnstile: no inline scripts, no other third parties
    expect(headers).toMatch(/script-src 'self' https:\/\/static\.cloudflareinsights\.com https:\/\/challenges\.cloudflare\.com;/);
    expect(headers).toMatch(/connect-src [^;]*https:\/\/cloudflareinsights\.com/);
    expect(headers).toContain("frame-ancestors 'none'");
    expect(readFileSync("index.html", "utf8")).not.toMatch(/<script>(?!\s*<\/script>)/);
  });
  it("Cloudflare Web Analytics is allowed on the app shell but never inside user-HTML sandboxes", async () => {
    const csp = await import("../../worker/lib/security/csp");
    const app = csp.appCsp({ dev: false, stripe: false });
    expect(app).toContain("script-src 'self' https://static.cloudflareinsights.com");
    expect(app).toMatch(/connect-src [^;]*https:\/\/cloudflareinsights\.com/);
    expect(app).not.toContain("'unsafe-inline' https://static"); // still no inline script on the app
    for (const frameable of [false, true]) {
      const sandbox = csp.userHtmlCsp({ frameable });
      expect(sandbox).toMatch(/^sandbox /);
      expect(sandbox).not.toContain("cloudflareinsights");
      expect(sandbox).toContain("connect-src 'none'");
    }
  });
});
