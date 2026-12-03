import { payAdvice } from "../../shared/pricing";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_RATES,
  checkoutRefundCents,
  claudeCostMicros,
  finalize,
  formatMinutes,
  formatTwd,
  formatUsd,
  geminiCostMicros,
  maxTokensFor,
  quote,
  ratesFromEnv,
  sonioxCostMicros,
  stripeAdvice,
  type QuoteInput,
} from "../../shared/pricing";

const base: QuoteInput = {
  audioDurationsMs: [60 * 60_000],
  mode: "editorial",
  byoai: false,
  depth: "standard",
  chartDensity: "balanced",
  useSlides: false,
  slidePages: 0,
  slideImages: 0,
  photoCount: 0,
  secondary: "gemini",
  host: false,
};

describe("unit costs", () => {
  it("Soniox is US$0.10 per hour", () => {
    expect(sonioxCostMicros(60 * 60_000)).toBe(100_000);
    expect(sonioxCostMicros(30_000)).toBe(833);
  });
  it("Gemini (3.5 Flash-Lite) charges the whole file's audio per 15-minute window plus output", () => {
    const tenMin = geminiCostMicros(600_000, DEFAULT_RATES, 0);
    expect(tenMin).toBe(Math.round(600 * 32 * 0.3 + 600 * 0.3));
    const oneHour = geminiCostMicros(3_600_000, DEFAULT_RATES, 0);
    // four windows → the hour of audio is billed four times
    expect(oneHour).toBe(Math.round(4 * (3600 * 32 * 0.3 + 600 * 0.3)));
  });
  it("Claude cost uses per-token list prices including cache", () => {
    expect(claudeCostMicros({ input_tokens: 1_000_000, output_tokens: 100_000 }, "claude-opus-5-5")).toBe(4_000_000 + 2_000_000);
    expect(claudeCostMicros({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 }, "claude-opus-5-5")).toBe(200_000 + 5_000_000);
    // unknown models are priced at the most expensive known rate, never understated
    expect(claudeCostMicros({ input_tokens: 1000, output_tokens: 0 }, "claude-unknown")).toBeGreaterThanOrEqual(4_000);
  });
});

describe("quote", () => {
  it("itemises every service, cap ≥ estimate, tip always present", () => {
    const q = quote(base);
    expect(q.lines.map((l) => l.item)).toEqual(["soniox", "gemini", "claude", "tip"]);
    expect(q.capMicros).toBeGreaterThanOrEqual(q.estimateMicros);
    expect(q.lines.find((l) => l.item === "tip")!.estimateMicros).toBe(100_000);
    expect(q.audioMinutes).toBe(60);
    expect(q.claude!.maxTokens).toBe(maxTokensFor("editorial", "standard", "balanced", "crafted", 60));
    // long recordings get more output headroom (a flat cap truncated a 68-minute podcast)
    expect(maxTokensFor("editorial", "standard", "balanced", "crafted", 68)).toBe(maxTokensFor("editorial", "standard", "balanced") + 48 * 400);
    expect(maxTokensFor("editorial", "standard", "balanced", "crafted", 10)).toBe(maxTokensFor("editorial", "standard", "balanced"));
    for (const l of q.lines) expect(l.capMicros).toBeGreaterThanOrEqual(l.estimateMicros);
  });
  it("never charges for an unused secondary engine", () => {
    const q = quote({ ...base, secondary: "none" });
    expect(q.lines.some((l) => l.item === "gemini" || l.item === "deepgram")).toBe(false);
    expect(q.estimateMicros).toBeLessThan(quote(base).estimateMicros);
  });
  it("BYOAI mode has no Claude line; hosting adds a flat fee", () => {
    const q = quote({ ...base, byoai: true, host: true });
    expect(q.lines.some((l) => l.item === "claude")).toBe(false);
    expect(q.lines.find((l) => l.item === "hosting")!.capMicros).toBe(10_000);
  });
  it("scales with length, depth, charts, slides and photos", () => {
    const short = quote({ ...base, audioDurationsMs: [10 * 60_000] });
    const long = quote({ ...base, audioDurationsMs: [4 * 60 * 60_000] });
    expect(long.estimateMicros).toBeGreaterThan(short.estimateMicros);
    expect(quote({ ...base, depth: "detailed", chartDensity: "rich" }).capMicros).toBeGreaterThan(quote({ ...base, depth: "brief", chartDensity: "lean" }).capMicros);
    expect(quote({ ...base, useSlides: true, slidePages: 30, slideImages: 10, photoCount: 5 }).claude!.inputTokens).toBeGreaterThan(quote(base).claude!.inputTokens);
  });
  it("multi-file recordings sum durations", () => {
    expect(quote({ ...base, audioDurationsMs: [30 * 60_000, 30 * 60_000] }).audioMinutes).toBe(60);
  });
  it("transcript mode is cheap", () => {
    expect(quote({ ...base, mode: "transcript" }).capMicros).toBeLessThan(quote(base).capMicros);
  });
});

describe("NewebPay has no minimum charge (Phase 20)", () => {
  it("charges the cap rounded up to whole dollars, from NT$1", () => {
    expect(payAdvice(1, "newebpay", 32)).toMatchObject({ currency: "twd", amount: 1, floor: 1, belowFloor: false });
    expect(payAdvice(62_500, "newebpay", 32)).toMatchObject({ amount: 2 }); // exactly NT$2
    expect(payAdvice(470_000, "newebpay", 32)).toMatchObject({ amount: 16, belowFloor: false }); // NT$15.04
    expect(payAdvice(100_000, "stripe", 32)).toMatchObject({ amount: 50, belowFloor: true }); // Stripe keeps its floor
  });
});

describe("Stripe floor", () => {
  it("lifts tiny charges to the US$0.50 floor and flags it", () => {
    const a = stripeAdvice(120_000);
    expect(a).toMatchObject({ belowFloor: true, checkoutCents: 50, floorCents: 50 });
    expect(a.topupOptionsCents).toEqual([300, 500, 1000]);
    expect(stripeAdvice(1_234_567)).toMatchObject({ belowFloor: false, checkoutCents: 124 });
  });
  it("refunds the difference after settlement but never below the floor", () => {
    expect(checkoutRefundCents(124, 600_000)).toBe(64);
    expect(checkoutRefundCents(50, 120_000)).toBe(0);
    expect(checkoutRefundCents(80, 300_000)).toBe(30);
  });
});

describe("finalize", () => {
  it("bills exact usage and never more than the cap", () => {
    const q = quote(base);
    const r = finalize(
      {
        sonioxDurationsMs: [3_600_000],
        gemini: { audioTokens: 115_200, textTokens: 600, outputTokens: 20_000 },
        claude: [{ model: "claude-opus-5-5", usage: { input_tokens: 50_000, output_tokens: 20_000 } }],
        hosted: false,
      },
      q.capMicros,
    );
    expect(r.lines.map((l) => l.item)).toEqual(["soniox", "gemini", "claude", "tip"]);
    expect(r.totalMicros).toBe(r.subtotalMicros);
    expect(r.absorbedMicros).toBe(0);
    const over = finalize({ sonioxDurationsMs: [3_600_000], claude: [{ model: "claude-opus-5-5", usage: { input_tokens: 0, output_tokens: 10_000_000 } }], hosted: true }, 1_000_000);
    expect(over.totalMicros).toBe(1_000_000);
    expect(over.absorbedMicros).toBeGreaterThan(0);
  });
  it("prices each model in a fallback chain separately", () => {
    const r = finalize({ sonioxDurationsMs: [0], claude: [{ model: "claude-opus-5-5", usage: { input_tokens: 1000, output_tokens: 0 } }, { model: "claude-opus-4-8", usage: { input_tokens: 1000, output_tokens: 0 } }], hosted: false }, 10_000_000);
    expect(r.lines.filter((l) => l.item === "claude").map((l) => l.amountMicros)).toEqual([4000, 5000]);
  });
});

describe("formatting & env overrides", () => {
  it("formats money and durations for zh-TW", () => {
    expect(formatUsd(1_234_567)).toBe("US$1.23");
    expect(formatUsd(833)).toBe("US$0.0008");
    expect(formatTwd(1_000_000, 32)).toBe("≈ NT$32");
    expect(formatTwd(100_000, 32)).toBe("≈ NT$3.2");
    expect(formatMinutes(134)).toBe("2 小時 14 分");
    expect(formatMinutes(0.4)).toBe("1 分鐘");
  });
  it("accepts valid PRICE_* overrides and ignores junk", () => {
    const r = ratesFromEnv({ PRICE_TIP_USD: "0.2", PRICE_SONIOX_USD_PER_HOUR: "abc", PRICE_HOSTING_USD: "-1" });
    expect(r.tip).toBe(200_000);
    expect(r.sonioxPerMinute).toBe(DEFAULT_RATES.sonioxPerMinute);
    expect(r.hostingFlat).toBe(DEFAULT_RATES.hostingFlat);
  });
});
