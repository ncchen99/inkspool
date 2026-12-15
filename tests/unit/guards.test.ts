import { describe, expect, it, vi } from "vitest";
import { config, ConfigError, type Env } from "../../worker/env";
import { utcDay, verifyTurnstile } from "../../worker/lib/security/guards";
import { appCsp } from "../../worker/lib/security/csp";

describe("Turnstile, env guards and the CSP", () => {
  it("verifyTurnstile posts the secret, token and optional IP and trusts only success: true", async () => {
    const seen: FormData[] = [];
    const ok = (success: boolean) => (async (_url: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init!.body as FormData);
      return new Response(JSON.stringify({ success }), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    expect(await verifyTurnstile("sec", "tok", "203.0.113.5", ok(true))).toBe(true);
    expect(seen[0]!.get("secret")).toBe("sec");
    expect(seen[0]!.get("response")).toBe("tok");
    expect(seen[0]!.get("remoteip")).toBe("203.0.113.5");
    expect(await verifyTurnstile("sec", "tok", null, ok(true))).toBe(true);
    expect(seen[1]!.get("remoteip")).toBeNull();
    expect(await verifyTurnstile("sec", "tok", null, ok(false))).toBe(false);
    expect(await verifyTurnstile("sec", undefined, null, ok(true))).toBe(false); // no token: no call
    expect(await verifyTurnstile("sec", "tok", null, (async () => new Response("down", { status: 500 })) as typeof fetch)).toBe(false);
    expect(await verifyTurnstile("sec", "tok", null, (async () => Promise.reject(new Error("net"))) as typeof fetch)).toBe(false);
  });

  it("verifyTurnstile logs structured warnings for missing tokens and siteverify rejections without leaking the token", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const secretToken = "tok_should_never_be_logged_12345";
      expect(await verifyTurnstile("sec", undefined, null)).toBe(false);
      expect(await verifyTurnstile("sec", "x".repeat(2049), null)).toBe(false);
      const rejected = (async () =>
        new Response(JSON.stringify({ success: false, "error-codes": ["timeout-or-duplicate"] }), {
          headers: { "content-type": "application/json" },
        })) as typeof fetch;
      expect(await verifyTurnstile("sec", secretToken, null, rejected)).toBe(false);

      const entries = warn.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(entries[0]).toMatchObject({ event: "turnstile.missing_token", reason: "missing", length: 0 });
      expect(entries[1]).toMatchObject({ event: "turnstile.missing_token", reason: "too_long", length: 2049 });
      expect(entries[2]).toMatchObject({ event: "turnstile.rejected", errorCodes: ["timeout-or-duplicate"] });
      for (const [line] of warn.mock.calls) expect(String(line)).not.toContain(secretToken);
    } finally {
      warn.mockRestore();
    }
  });

  it("verifyTurnstile rejects a valid token minted for another action or hostname", async () => {
    const reply = (body: object) => (async () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })) as typeof fetch;
    const want = { action: "free_start", hostname: "inkspool.app" };
    expect(await verifyTurnstile("sec", "tok", null, reply({ success: true, action: "free_start", hostname: "inkspool.app" }), want)).toBe(true);
    expect(await verifyTurnstile("sec", "tok", null, reply({ success: true, action: "login", hostname: "inkspool.app" }), want)).toBe(false);
    expect(await verifyTurnstile("sec", "tok", null, reply({ success: true, action: "free_start", hostname: "evil.example" }), want)).toBe(false);
  });

  it("L8: mock mode refuses NewebPay production keys (and any merchant keys on a public URL)", () => {
    const base = { SESSION_SECRET: "s".repeat(40), INKSPOOL_MOCK_EXTERNAL: "1", NEWEBPAY_MERCHANT_ID: "MS1", NEWEBPAY_HASH_KEY: "k".repeat(32), NEWEBPAY_HASH_IV: "i".repeat(16) };
    expect(() => config({ ...base, APP_URL: "http://localhost:5173", NEWEBPAY_ENV: "production" } as unknown as Env)).toThrow(ConfigError);
    expect(() => config({ ...base, APP_URL: "https://preview.inkspool.app", INKSPOOL_ALLOW_MOCK_ON_PUBLIC: "1" } as unknown as Env)).toThrow(ConfigError);
    // local sandbox keys with mock mode keep working
    expect(config({ ...base, APP_URL: "http://localhost:5173" } as unknown as Env).mock).toBe(true);
  });

  it("the app CSP allows Turnstile's script and frame, nothing else new", () => {
    const csp = appCsp({ dev: false, stripe: false });
    expect(csp).toContain("script-src 'self' https://static.cloudflareinsights.com https://challenges.cloudflare.com");
    expect(csp).toContain("frame-src 'self' https://challenges.cloudflare.com");
  });

  it("budget days are UTC dates", () => {
    expect(utcDay(Date.parse("2026-12-12T23:59:59Z"))).toBe("2026-12-12");
    expect(utcDay(Date.parse("2026-12-13T00:00:00Z"))).toBe("2026-12-13");
  });
});
