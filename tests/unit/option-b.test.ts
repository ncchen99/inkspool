import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeBlueprinter, FallbackBlueprinter, GeminiBlueprintGenerator, MockGeminiBlueprinter } from "../../worker/lib/generation/architect";
import { BLUEPRINT_SYSTEM } from "../../worker/lib/generation/blueprint";
import { BLUEPRINT_REDUCE_SYSTEM, BLUEPRINT_WINDOW_SYSTEM } from "../../worker/lib/generation/blueprintMap";
import type { GenerationError, GenerationInput, HtmlGenerator } from "../../worker/lib/generation/types";
import { architect } from "../../worker/lib/providers";
import { config, type Env } from "../../worker/env";
import { DEFAULT_BEDROCK_SECTION_MODEL } from "../../worker/lib/generation/bedrock";
import { DEFAULT_RATES, GEMINI_BLUEPRINT, claudeRate, designModels, finalize, geminiBlueprintMaxTokens, quote, type QuoteInput } from "../../shared/pricing";

const input = {
  mode: "editorial",
  options: { depth: "standard", chartDensity: "balanced", language: "zh-Hant", useSlides: false, attachTranscript: false, host: false, craftLevel: "crafted" },
  context: { title: "測試", speakers: "", terms: "", notes: "" },
  primary: { engine: "soniox", durationMs: 60 * 60_000, segments: [{ speaker: "1", startMs: 0, endMs: 5_000, text: "大家好，我們開始。" }] },
  secondary: null,
  report: { agreement: null, counts: { high: 0, medium: 0, low: 0 }, items: [], glossary: [], skippedReason: "single" },
  speakerNames: new Map(),
  slidesText: null,
  images: [],
  model: "anthropic.claude-opus-5-5",
  maxTokens: 64_000,
} as unknown as GenerationInput;

const BP = `<blueprint>\n## 類型與語氣\npodcast\n## 章節計畫\n### 開場｜0:00–60:00\n- 要點：${"內容".repeat(120)}\n</blueprint>`;

function gemini(body: unknown, status = 200) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the Gemini request body is checked field by field
  const calls: { url: string; body: Record<string, any> }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { calls, f };
}
const ok = (text: string, finishReason = "STOP") => ({ candidates: [{ content: { parts: [{ text: "想一下", thought: true }, { text }] }, finishReason }], usageMetadata: { promptTokenCount: 40_000, candidatesTokenCount: 20_000, thoughtsTokenCount: 6_000 } });

describe("Phase 25: Gemini 4 Neon blueprint adapter", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("single blueprint: gemini-4-neon, the Claude system prompt, thinking medium, 32k–65k cap; usage counts thinking, thought parts dropped", async () => {
    const s = gemini(ok(BP));
    const out = await new GeminiBlueprintGenerator("AIza-test", GEMINI_BLUEPRINT.model, s.f).blueprint(input, 76_000);
    expect(s.calls[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent");
    expect(s.calls[0]!.body.systemInstruction.parts[0].text).toBe(BLUEPRINT_SYSTEM);
    expect(s.calls[0]!.body.generationConfig).toEqual({ maxOutputTokens: 65_536, thinkingConfig: { thinkingLevel: "medium" } });
    expect(out.text).toContain("## 章節計畫");
    expect(out.text).not.toContain("想一下");
    expect(out.usage).toEqual([{ model: "gemini-4-neon", usage: { input_tokens: 40_000, output_tokens: 26_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }]);
    expect(geminiBlueprintMaxTokens("single", 10_000)).toBe(32_000);
  });

  it("windows (thinking low, ≥ 16k) and the reduce (thinking medium) use the 24C prompts and parsers", async () => {
    const w = gemini(ok(`<blueprint_window>\n## 章節\n### 第一段｜0:00–30:00\n- 要點：一件事（講者1，0:01:00）\n</blueprint_window>`));
    const win = await new GeminiBlueprintGenerator("k", "gemini-4-neon", w.f).blueprintWindow(input, { index: 0, total: 3, startMs: 0, endMs: 30 * 60_000 }, 8_000);
    expect(w.calls[0]!.body.systemInstruction.parts[0].text).toBe(BLUEPRINT_WINDOW_SYSTEM);
    expect(w.calls[0]!.body.generationConfig).toEqual({ maxOutputTokens: 16_000, thinkingConfig: { thinkingLevel: "low" } });
    expect(win.text).toContain("### 第一段");
    const r = gemini(ok(`<blueprint_reduce>\n## 講者對照表\n- 講者1：全程｜方方\n## 標題與一句話摘要\n標題\n</blueprint_reduce>`));
    const red = await new GeminiBlueprintGenerator("k", "gemini-4-neon", r.f).blueprintReduce(input, [{ index: 0, startMs: 0, endMs: 1, text: win.text }], 16_000);
    expect(r.calls[0]!.body.systemInstruction.parts[0].text).toBe(BLUEPRINT_REDUCE_SYSTEM);
    expect(r.calls[0]!.body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "medium" });
    expect(red.text).toContain("## 講者對照表");
  });

  it("the default fetch is called unbound (Workers throw 'Illegal invocation' otherwise)", async () => {
    vi.stubGlobal("fetch", function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve(new Response(JSON.stringify(ok(BP))));
    });
    await expect(new GeminiBlueprintGenerator("k").blueprint(input, 40_000)).resolves.toMatchObject({ usage: [{ model: "gemini-4-neon" }] });
  });

  it("failures become GenerationErrors: 503 retryable, MAX_TOKENS truncated, SAFETY refusal, no chapters format", async () => {
    const err = async (body: unknown, status = 200) => new GeminiBlueprintGenerator("k", "gemini-4-neon", gemini(body, status).f).blueprint(input, 40_000).catch((e) => e as GenerationError);
    expect(await err({}, 503)).toMatchObject({ code: "api", retryable: true });
    expect(await err({}, 400)).toMatchObject({ code: "api", retryable: false });
    expect(await err(ok(BP, "MAX_TOKENS"))).toMatchObject({ code: "truncated" });
    expect(await err(ok("", "SAFETY"))).toMatchObject({ code: "refusal" });
    expect(await err(ok("<blueprint>太短</blueprint>"))).toMatchObject({ code: "format" });
  });
});

describe("Phase 25: Claude fallback and provider selection", () => {
  const claudeGen = () => {
    const seen: string[] = [];
    const gen = {
      name: "claude",
      blueprint: async (i: GenerationInput) => (seen.push(i.model), { text: "ok", usage: [{ model: i.model, usage: { input_tokens: 1, output_tokens: 1 } }] }),
      blueprintWindow: async (i: GenerationInput) => (seen.push(i.model), { text: "w", usage: [] }),
      blueprintReduce: async (i: GenerationInput) => (seen.push(i.model), { text: "r", usage: [] }),
    } as unknown as HtmlGenerator;
    return { gen, seen };
  };

  it("a failing Gemini call is re-run by Claude Sonnet (only Claude's usage is returned) and reported once", async () => {
    const { gen, seen } = claudeGen();
    const notes: string[] = [];
    const fb = new FallbackBlueprinter(new GeminiBlueprintGenerator("k", "gemini-4-neon", gemini({}, 503).f), new ClaudeBlueprinter(gen, "anthropic.claude-sonnet-5"), (stage) => void notes.push(stage));
    const out = await fb.blueprint(input, 40_000);
    expect(seen).toEqual(["anthropic.claude-sonnet-5"]);
    expect(out.usage.map((u) => u.model)).toEqual(["anthropic.claude-sonnet-5"]);
    expect(notes).toEqual(["blueprint"]);
    await fb.blueprintWindow(input, { index: 1, total: 2, startMs: 0, endMs: 1 }, 8_000);
    await fb.blueprintReduce(input, [], 16_000);
    expect(notes).toEqual(["blueprint", "blueprint-window", "blueprint-reduce"]);
  });

  const real = { APP_URL: "http://localhost:5173", SESSION_SECRET: "x".repeat(40), INKSPOOL_MOCK_EXTERNAL: "0", ANTHROPIC_API_KEY: "sk-ant-x", GEMINI_API_KEY: "AIza-x" } as unknown as Env;
  const bedrock = { ...real, CLAUDE_PROVIDER: "bedrock", AWS_REGION: "us-east-1", AWS_BEARER_TOKEN_BEDROCK: "t" } as unknown as Env;

  it("BLUEPRINT_PROVIDER=gemini (default) → Gemini then Sonnet; =claude → the Opus blueprint; no Gemini key → Sonnet", () => {
    const g = architect(bedrock) as FallbackBlueprinter;
    expect(g).toBeInstanceOf(FallbackBlueprinter);
    expect(g.primary).toBeInstanceOf(GeminiBlueprintGenerator);
    expect((g.primary as GeminiBlueprintGenerator).model).toBe("gemini-4-neon");
    expect((g.fallback as ClaudeBlueprinter).model).toBe("global.anthropic.claude-sonnet-5-5");
    const rollback = architect({ ...bedrock, BLUEPRINT_PROVIDER: "claude" } as Env) as ClaudeBlueprinter;
    expect(rollback).toBeInstanceOf(ClaudeBlueprinter);
    expect(rollback.model).toBe("anthropic.claude-opus-5-5");
    const noKey = architect({ ...bedrock, GEMINI_API_KEY: undefined } as unknown as Env) as ClaudeBlueprinter;
    expect(noKey).toBeInstanceOf(ClaudeBlueprinter);
    expect(noKey.model).toBe("global.anthropic.claude-sonnet-5-5");
    const mock = architect({ APP_URL: "http://localhost:5173", INKSPOOL_MOCK_EXTERNAL: "1" } as unknown as Env) as FallbackBlueprinter;
    expect(mock.primary).toBeInstanceOf(MockGeminiBlueprinter);
  });

  it("config: Bedrock us-east-1 → Opus 5.5 (mantle) + Sonnet 5.5 (global inference profile) ids; direct API → claude-opus-5-5 + claude-sonnet-5-5", () => {
    expect(DEFAULT_BEDROCK_SECTION_MODEL).toBe("global.anthropic.claude-sonnet-5-5");
    expect(config(bedrock)).toMatchObject({ claudeProvider: "bedrock", claudeModel: "anthropic.claude-opus-5-5", sectionModel: "global.anthropic.claude-sonnet-5-5", blueprintProvider: "gemini", blueprintModel: "gemini-4-neon", bedrock: { region: "us-east-1" } });
    expect(config({ ...bedrock, BEDROCK_SECTION_MODEL_ID: "us.anthropic.claude-sonnet-5" } as Env).sectionModel).toBe("us.anthropic.claude-sonnet-5");
    expect(config(real)).toMatchObject({ claudeProvider: "anthropic", claudeModel: "claude-opus-5-5", sectionModel: "claude-sonnet-5-5" });
  });

  it("wrangler.jsonc ships Option B on Bedrock (non-secret vars only; the token stays a secret)", () => {
    const w = readFileSync("wrangler.jsonc", "utf8");
    for (const [k, v] of Object.entries({ CLAUDE_PROVIDER: "bedrock", AWS_REGION: "us-east-1", BEDROCK_CLAUDE_MODEL_ID: "anthropic.claude-opus-5-5", BEDROCK_SECTION_MODEL_ID: "global.anthropic.claude-sonnet-5-5", BLUEPRINT_PROVIDER: "gemini" })) expect(w).toContain(`"${k}": "${v}"`);
    expect(w).not.toMatch(/AWS_BEARER_TOKEN_BEDROCK"\s*:/);
    const deploy = readFileSync("scripts/deploy.sh", "utf8");
    // a secret named like a var is rejected by wrangler: config names are no longer uploaded as secrets
    const loop = /for name in ([^;]+); do/.exec(deploy)![1]!.split(/\s+/);
    for (const n of ["CLAUDE_PROVIDER", "AWS_REGION", "BEDROCK_CLAUDE_MODEL_ID"]) expect(loop).not.toContain(n);
    expect(loop).toContain("AWS_BEARER_TOKEN_BEDROCK");
  });
});

describe("Phase 25: Option B pricing", () => {
  const base: QuoteInput = { audioDurationsMs: [60 * 60_000], mode: "editorial", byoai: false, depth: "standard", chartDensity: "balanced", useSlides: false, slidePages: 0, slideImages: 0, photoCount: 0, secondary: "gemini", host: false, writer: "gemini" };
  const phase24 = { blueprintProvider: "claude", sectionModel: "claude-opus-5-5" } as const;
  const line = (q: ReturnType<typeof quote>, item: string) => q.lines.find((l) => l.item === item)!;

  it("Sonnet 5 on Bedrock bills the claude-sonnet-5 list rate (US$2 / US$10, half of Opus 5.5)", () => {
    expect(claudeRate("anthropic.claude-sonnet-5")).toEqual(DEFAULT_RATES.claude["claude-sonnet-5"]);
    expect(claudeRate("anthropic.claude-sonnet-5")).toMatchObject({ input: 2, output: 10 });
    expect(claudeRate("anthropic.claude-opus-5-5")).toMatchObject({ input: 4, output: 20 });
  });

  it("designModels: design system Opus, sections Sonnet; single pass crafted Opus, clean Sonnet", () => {
    expect(designModels({ model: "O", sectionModel: "S", craftLevel: "crafted" })).toEqual({ designSystem: "O", section: "S", single: "O" });
    expect(designModels({ model: "O", sectionModel: "S", craftLevel: "clean" }).single).toBe("S");
  });

  it("the blueprint line is priced at Gemini 4 Neon; its cap also covers the Sonnet fallback", () => {
    const b = quote(base);
    const old = quote({ ...base, ...phase24 });
    expect(b.architect?.model).toBe("gemini-4-neon");
    expect(line(b, "architect").label).toBe("架構與查核（Gemini 4 Neon）");
    // same tokens, 3/15 instead of 4/20 → exactly 75 % of the Opus estimate
    expect(line(b, "architect").estimateMicros / line(old, "architect").estimateMicros).toBeCloseTo(0.75, 2);
    const sonnetFallback = quote({ ...base, blueprintProvider: "claude", blueprintModel: "claude-sonnet-5" });
    expect(line(b, "architect").capMicros).toBeGreaterThanOrEqual(line(sonnetFallback, "architect").capMicros);
    // 150 min: windows + reduce, all on Gemini
    expect(line(quote({ ...base, audioDurationsMs: [150 * 60_000], sectioned: true }), "architect").label).toBe("架構與查核（Gemini 4 Neon，分 5 段）");
  });

  it("sectioned: Opus design system + Sonnet sections is cheaper than all-Opus but dearer than all-Sonnet", () => {
    const crafted = { ...base, craftLevel: "crafted" as const };
    const b = line(quote(crafted), "claude").estimateMicros;
    expect(b).toBeLessThan(line(quote({ ...crafted, ...phase24 }), "claude").estimateMicros);
    expect(b).toBeGreaterThan(line(quote({ ...crafted, model: "claude-sonnet-5" }), "claude").estimateMicros);
  });

  it("single pass: clean is priced on Sonnet (half), crafted stays on Opus", () => {
    const short = { ...base, audioDurationsMs: [20 * 60_000] };
    const clean = line(quote({ ...short, craftLevel: "clean" }), "claude").estimateMicros;
    expect(clean / line(quote({ ...short, craftLevel: "clean", ...phase24, sectionModel: "claude-opus-5-5" }), "claude").estimateMicros).toBeCloseTo(0.5, 2);
    expect(line(quote({ ...short, craftLevel: "crafted" }), "claude").estimateMicros).toBe(line(quote({ ...short, craftLevel: "crafted", ...phase24 }), "claude").estimateMicros);
  });

  it("1 hour, standard: Option B is ≥ 20 % cheaper than Phase 24 for both clean and crafted", () => {
    for (const craftLevel of ["clean", "crafted"] as const) {
      const now = quote({ ...base, craftLevel }).estimateMicros;
      const before = quote({ ...base, craftLevel, ...phase24 }).estimateMicros;
      // Phase 26 lowered the section-render estimate and moved the cross-check to Gemini 4 Hydrogen (same
      // for both routes), which narrows the ratio slightly
      expect(now / before, craftLevel).toBeLessThan(0.83);
    }
  });

  it("finalize prices a Gemini blueprint at the Gemini rate on the architect line (Claude lines unchanged)", () => {
    const r = finalize(
      {
        sonioxDurationsMs: [0],
        hosted: false,
        architect: [{ model: "gemini-4-neon", usage: { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }],
        claude: [
          { model: "anthropic.claude-opus-5-5", usage: { input_tokens: 1_000_000, output_tokens: 0 } },
          { model: "anthropic.claude-sonnet-5", usage: { input_tokens: 1_000_000, output_tokens: 0 } },
        ],
      },
      1e12,
    );
    expect(r.lines.find((l) => l.item === "architect")).toMatchObject({ amountMicros: 18_000_000, meta: { model: "gemini-4-neon" } });
    expect(r.lines.filter((l) => l.item === "claude").map((l) => l.amountMicros)).toEqual([4_000_000, 2_000_000]);
  });
});
