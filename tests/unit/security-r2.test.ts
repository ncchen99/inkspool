import { describe, expect, it } from "vitest";
import { ipSubject } from "../../worker/lib/security/crypto";
import { plausibleDurationMs, wavDuration } from "../../worker/lib/assets/audioDuration";
import { sanitizeHtml, cleanCss } from "../../worker/lib/generation/sanitize";
import { exceedsQuotedDuration } from "../../worker/lib/jobs/pipeline";
import { extractPptx, DEFAULT_PPTX_LIMITS } from "../../worker/lib/assets/pptx";
import { zipSync, strToU8 } from "fflate";

describe("security re-audit R2 (unit)", () => {
  it("rate limits key IPv6 by /64 and IPv4 by address", () => {
    expect(ipSubject("2001:db8:1:2:aaaa::1")).toBe(ipSubject("2001:db8:1:2:ffff:ffff:ffff:ffff"));
    expect(ipSubject("2001:db8:1:2::1")).not.toBe(ipSubject("2001:db8:1:3::1"));
    expect(ipSubject("203.0.113.7")).toBe("203.0.113.7");
  });

  it("H2: forged WAV byte rates are rejected and every duration is floored by file size", () => {
    const b = new Uint8Array(64);
    const v = new DataView(b.buffer);
    const s = (o: number, t: string) => [...t].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
    s(0, "RIFF"); s(8, "WAVE"); s(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 0xfffffff0, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    s(36, "data"); v.setUint32(40, 0xffffffff, true);
    expect(wavDuration(b, 1_000_000_000)).toBeNull();
    // a 1 GB "MP4" claiming 233 ms is floored to what 640 kbps could hold (~3.5 h)
    expect(plausibleDurationMs("audio/mp4", 1_000_000_000, 233)).toBeGreaterThan(3 * 3600_000);
    expect(plausibleDurationMs("audio/mp4", 50_000_000, 3_600_000)).toBe(3_600_000); // honest files unchanged
  });

  it("H2: the pipeline stops when real audio is far longer than quoted", () => {
    expect(exceedsQuotedDuration(10 * 3600_000, 233)).toBe(true);
    expect(exceedsQuotedDuration(3_660_000, 3_600_000)).toBe(false); // within 10% + 60 s
    expect(exceedsQuotedDuration(5_000_000, 0)).toBe(false);
  });

  it("L3: sanitizer closes the svg/math <style> mXSS and remote CSS / href bypasses", () => {
    const mx = sanitizeHtml('<svg><style><img src=x onerror=alert(1)></style></svg>');
    expect(mx).not.toMatch(/<img/i);
    expect(sanitizeHtml('<math><style><img src=x onerror=alert(1)></style></math>')).not.toMatch(/<img/i);
    expect(cleanCss('a{background:image-set("https://evil.example/x.png" 1x)}')).toBe("");
    expect(cleanCss("a{background:\\75 rl(https://evil.example/x)}")).toBe("");
    expect(cleanCss('a{content:"\\201C"}')).toBe('a{content:"\\201C"}'); // harmless escapes survive
    expect(sanitizeHtml('<svg><image href="https://evil.example/t.png"/></svg>')).not.toContain("evil.example");
    expect(sanitizeHtml('<a href="https://example.com">x</a>')).toContain('href="https://example.com"');
  });

  it("L2: PPTX parsing stops at the total decompressed-XML budget", async () => {
    const big = "<p:sld>" + "x".repeat(6 * 1024 * 1024) + "</p:sld>";
    const files: Record<string, Uint8Array> = { "[Content_Types].xml": strToU8("<Types/>") };
    for (let i = 1; i <= 6; i++) files[`ppt/slides/slide${i}.xml`] = strToU8(big);
    const zip = zipSync(files, { level: 9 });
    expect(zip.length).toBeLessThan(1024 * 1024); // a small upload that would inflate to 36 MB
    await expect(extractPptx(zip, { ...DEFAULT_PPTX_LIMITS, maxXmlTotal: 16 * 1024 * 1024 })).rejects.toThrow();
  });
});

describe("secret redaction covers every provider format", async () => {
  const { redactString } = await import("../../worker/lib/security/redact");
  it("scrubs Stripe, Resend, Deepgram and query-string keys", () => {
    for (const s of ["rk_live_abcdefghijkl", "pk_test_abcdefghijkl", "re_abcdefghijklmnopqr", "Token abcdefghijklmnopqrstuv", "https://x/?api_key=abcdefghijklmnop"]) {
      expect(redactString(`failed: ${s}`)).not.toContain(s.slice(-10));
    }
  });
});

describe("sanitizer keeps SVG self-closing elements (charts rendered empty without it)", () => {
  it("preserves /> on foreign-content elements so siblings stay siblings", () => {
    const svg = '<figure><svg viewBox="0 0 10 10"><rect x="1" y="1" width="2" height="2" class="a"/><text x="1" y="9">標籤</text><line x1="0" y1="0" x2="5" y2="5" /></svg></figure>';
    const out = sanitizeHtml(svg);
    expect(out).toContain('<rect x="1" y="1" width="2" height="2" class="a" />');
    expect(out).toContain('<line x1="0" y1="0" x2="5" y2="5" />');
    // parsed as siblings: the text is not a child of the rect
    expect(out).toMatch(/<rect[^>]*\/><text/);
    expect(sanitizeHtml("<p>a<br/>b</p>")).toBe("<p>a<br>b</p>"); // void HTML elements unchanged
  });
});

describe("preview truncation never cuts inside a tag", () => {
  it("falls back to the title block when the budget has no block boundary", async () => {
    const { truncateArticle } = await import("../../worker/lib/records/paywall");
    const huge = `<article class="ink-record"><h1>標題</h1><svg viewBox="0 0 10 10">${'<path d="M0 0L1 1"/>'.repeat(400)}</svg><h2 id="a">A</h2><h2 id="b">B</h2></article>`;
    const out = truncateArticle(huge);
    expect(out).toBe('<article class="ink-record"><h1>標題</h1></article>');
  });
});
