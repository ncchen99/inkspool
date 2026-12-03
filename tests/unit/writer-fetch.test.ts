import { afterEach, describe, expect, it, vi } from "vitest";
import { WriterError } from "../../worker/lib/generation/hybrid";
import { ResendEmailSender } from "../../worker/lib/auth/email";
import { providerDiagnostic } from "../../worker/lib/jobs/diagnostics";

/** Workers' fetch: calling it with any `this` other than the global throws "Illegal invocation". */
function workersLikeFetch(handler: () => Response) {
  return function (this: unknown) {
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation: function called with incorrect `this` reference");
    return Promise.resolve(handler());
  } as unknown as typeof fetch;
}


describe("Phase 23: the email sender calls fetch unbound too", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("the email sender has the same fix", async () => {
    vi.stubGlobal("fetch", workersLikeFetch(() => Response.json({ id: "1" })));
    const sender = new ResendEmailSender("re_test_key_000000000000", "Inkspool <noreply@inkspool.app>") as unknown as { fetchImpl: typeof fetch };
    await expect(sender.fetchImpl("https://api.resend.com/emails", { method: "POST" })).resolves.toBeInstanceOf(Response);
  });
});

describe("redacted provider diagnostics for audit_logs", () => {
  it("keeps stage, provider, model, name and status; scrubs keys, cuts URLs to the origin, caps length", () => {
    const e = new WriterError("Gemini 撰稿失敗（gemini-4-neon 400） key=AIzaSyA1234567890abcdefghijklmnop at https://generativelanguage.googleapis.com/v1beta/models/x:generateContent?key=AIzaSecret " + "逐字稿".repeat(200));
    e.model = "gemini-4-neon";
    e.status = 400;
    const d = providerDiagnostic("writer", "gemini", e);
    expect(d).toMatchObject({ stage: "writer", provider: "gemini", model: "gemini-4-neon", name: "WriterError", status: 400 });
    expect(d.message).not.toMatch(/AIza/);
    expect(d.message).toContain("https://generativelanguage.googleapis.com");
    expect(d.message).not.toContain("generateContent");
    expect(d.message.length).toBeLessThanOrEqual(200);
    const p = providerDiagnostic("secondary_stt", "gemini", Object.assign(new Error("gemini upload failed (413)"), { name: "ProviderError", status: 413 }), "gemini-3.5-flash-lite");
    expect(p).toMatchObject({ name: "ProviderError", status: 413, model: "gemini-3.5-flash-lite" });
  });
});
