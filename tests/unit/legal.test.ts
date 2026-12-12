import { describe, expect, it } from "vitest";
import { BILLING_EMAIL, LEGAL, SUPPORT_EMAIL, TOPUP_PACKS_TWD } from "../../src/content/legal";
import { quote } from "../../shared/pricing";

const docs = Object.entries(LEGAL).flatMap(([kind, byLocale]) => Object.entries(byLocale).map(([loc, d]) => ({ id: `${kind}/${loc}`, d })));

describe("public pricing, refund and privacy pages (NewebPay store review)", () => {
  it("both languages have the same sections, and no heading ends with a period", () => {
    for (const kind of Object.keys(LEGAL) as (keyof typeof LEGAL)[]) expect(LEGAL[kind].en.sections.length, kind).toBe(LEGAL[kind]["zh-TW"].sections.length);
    for (const { id, d } of docs) for (const h of [d.title, ...d.sections.map((s) => s.heading)]) expect(h, `${id}: ${h}`).not.toMatch(/[。.]\s*$/);
  });

  it("pricing says there is no minimum (Phase 20), and discloses the three wallet packs, no expiry and no auto-renewal", () => {
    const zh = JSON.stringify(LEGAL.pricing["zh-TW"]);
    const en = JSON.stringify(LEGAL.pricing.en);
    expect(TOPUP_PACKS_TWD).toEqual([100, 300, 500]);
    for (const s of ["沒有最低消費", "NT$100", "NT$300", "NT$500", "沒有使用期限", "不會自動續扣"]) expect(zh).toContain(s);
    for (const s of ["No minimum", "NT$100", "never expires", "No automatic renewal"]) expect(en).toContain(s);
    expect(zh + en).not.toMatch(/NT\$30(?!0)|每次最低/);
  });

  it("the published 1-hour examples match the quote engine (within the stated ranges)", () => {
    const base = { audioDurationsMs: [3_600_000], byoai: false, depth: "standard" as const, chartDensity: "balanced" as const, useSlides: false, slidePages: 0, slideImages: 0, photoCount: 0, secondary: "gemini" as const, host: false, writer: "gemini" as const };
    const twd = (m: number) => (m / 1e6) * 32;
    // 2026-12-12: Gemini 4 Hydrogen cross-check (was Flash-Lite, ≤ NT$20)
    const transcript = twd(quote({ ...base, mode: "transcript" }).estimateMicros);
    expect(transcript).toBeGreaterThanOrEqual(25);
    expect(transcript).toBeLessThanOrEqual(30);
    const clean = twd(quote({ ...base, mode: "editorial", craftLevel: "clean" }).estimateMicros);
    // Phase 25 Option B: Gemini 4 Neon blueprint + Sonnet clean single pass (was NT$65–80)
    expect(clean).toBeGreaterThanOrEqual(60);
    expect(clean).toBeLessThanOrEqual(70);
    const crafted = twd(quote({ ...base, mode: "editorial", craftLevel: "crafted" }).estimateMicros);
    // Phase 25 Option B: Neon blueprint, Opus design system, Sonnet sections (was NT$105–125, Phase 24D)
    expect(crafted).toBeGreaterThanOrEqual(90);
    expect(crafted).toBeLessThanOrEqual(105);
  });

  it("terms cover failed-job refunds, cap refunds, the CPA Art. 19 exception, the 7-day / 3–5 day window and wallet refunds", () => {
    const zh = JSON.stringify(LEGAL.terms["zh-TW"]);
    for (const s of ["全額自動退款", "差額自動退回", "第 19 條", "7 天內", "3–5 個工作天", "錢包餘額退款", SUPPORT_EMAIL, BILLING_EMAIL, "週一至週五 10:00–18:00"]) expect(zh).toContain(s);
    const en = JSON.stringify(LEGAL.terms.en);
    for (const s of ["automatic full refund", "Article 19", "within 7 days", "3–5 business days", "wallet balance"]) expect(en).toContain(s);
  });
});
