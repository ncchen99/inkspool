import { describe, expect, it } from "vitest";
import { ClaudeManuscriptWriter, MockManuscriptWriter, ShortDraftError, WRITER_SCRATCH_SYSTEM, WRITER_SYSTEM, WriterError, addWriterUsage, writerUsageFromClaude } from "../../worker/lib/generation/hybrid";
import { ClaudeGenerator } from "../../worker/lib/generation/claude";
import { ClaudeBlueprinter, FallbackBlueprinter } from "../../worker/lib/generation/architect";
import { GenerationError, type GenerationInput, type HtmlGenerator, type ManuscriptOutput } from "../../worker/lib/generation/types";
import { architect, manuscriptWriter } from "../../worker/lib/providers";
import { config, type Env } from "../../worker/env";
import { anthropicSse, fetchStub } from "../fixtures/fetchStub";
import { claudeLabel, designModels, finalize, isClaudeModel, quote, usesWriter, writerLabel, writerPricing, type QuoteInput } from "../../shared/pricing";

const SONNET = "global.anthropic.claude-sonnet-5-5";
const HAIKU = "global.anthropic.claude-haiku-5-5";

const input = {
  mode: "editorial",
  options: { depth: "standard", chartDensity: "balanced", language: "zh-Hant", useSlides: false, attachTranscript: false, host: false, craftLevel: "crafted" },
  context: { title: "測試", speakers: "", terms: "", notes: "" },
  // 10 minutes, standard → target 1,800 characters
  primary: { engine: "soniox", durationMs: 10 * 60_000, segments: [{ speaker: "1", startMs: 0, endMs: 5_000, text: "大家好，我們開始。" }] },
  secondary: null,
  report: { agreement: null, counts: { high: 0, medium: 0, low: 0 }, items: [], glossary: [], skippedReason: "single" },
  speakerNames: new Map(),
  slidesText: null,
  images: [],
  model: "anthropic.claude-opus-5-5",
  maxTokens: 64_000,
  blueprint: "<blueprint>\n## 章節計畫\n### 開場｜0:00–10:00\n- 要點：一件事\n</blueprint>",
} as unknown as GenerationInput;

const LONG = `# 標題\n\n## 開場\n${"這一段寫得很完整。".repeat(250)}`;
const SHORT = `# 標題\n\n## 開場\n太短了。`;

/** a fake HtmlGenerator that answers manuscript() from a queue and records what it was asked */
function fakeGen(answers: (ManuscriptOutput | Error)[]) {
  const calls: { model: string; maxTokens: number; feedback?: string }[] = [];
  const gen = {
    name: "claude",
    manuscript: async (i: GenerationInput, maxTokens: number, feedback?: string) => {
      calls.push({ model: i.model, maxTokens, feedback });
      const a = answers.shift()!;
      if (a instanceof Error) throw a;
      return a;
    },
  } as unknown as HtmlGenerator;
  return { gen, calls };
}
const out = (text: string, stopReason = "end_turn", model = SONNET): ManuscriptOutput => ({ text, stopReason, usage: [{ model, usage: { input_tokens: 20_000, output_tokens: 9_000, cache_creation_input_tokens: 4_500, cache_read_input_tokens: 0 } }] });

describe("Phase 26: Claude prose writer", () => {
  it("writes on its own model, strips the <inventory> checklist and reports cache tokens inside the input", async () => {
    const { gen, calls } = fakeGen([out(`<inventory>\n- 0:00 開場\n</inventory>\n${LONG}`)]);
    const m = await new ClaudeManuscriptWriter(gen, SONNET).write(input, 16_000);
    expect(calls).toEqual([{ model: SONNET, maxTokens: 16_000, feedback: undefined }]);
    expect(m.text.startsWith("# 標題")).toBe(true);
    expect(m.text).not.toContain("<inventory>");
    expect(m.usage).toEqual({ model: SONNET, inputTokens: 24_500, outputTokens: 9_000, cacheCreationTokens: 4_500 });
  });

  it("a short draft is retried once with feedback, and both calls are billed", async () => {
    const { gen, calls } = fakeGen([out(SHORT), out(LONG)]);
    const m = await new ClaudeManuscriptWriter(gen, SONNET).write(input, 16_000);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.feedback).toMatch(/目標是 \d+ 字以上/);
    expect(m.usage.inputTokens).toBe(49_000);
    expect(m.usage.outputTokens).toBe(18_000);
    expect(m.usage.cacheCreationTokens).toBe(9_000);
  });

  it("two short drafts, a cut-off draft or an API error become WriterErrors (the pipeline falls back to the designer)", async () => {
    await expect(new ClaudeManuscriptWriter(fakeGen([out(SHORT), out(SHORT)]).gen, SONNET).write(input, 16_000)).rejects.toBeInstanceOf(ShortDraftError);
    const cut = new ClaudeManuscriptWriter(fakeGen([out(LONG, "max_tokens")]).gen, SONNET).write(input, 16_000);
    await expect(cut).rejects.toBeInstanceOf(WriterError);
    await expect(cut).rejects.toThrow(/長度上限/);
    const busy = await new ClaudeManuscriptWriter(fakeGen([new GenerationError("Claude 目前忙碌（rate limit）", "api", true)]).gen, SONNET).write(input, 16_000).catch((e: unknown) => e);
    expect(busy).toBeInstanceOf(WriterError);
    expect((busy as WriterError).retryable).toBe(true);
    expect((busy as WriterError).model).toBe(SONNET);
  });

  it("ClaudeGenerator.manuscript sends the Gemini writer's prompts: WRITER_SYSTEM at effort low with a blueprint, the scratch prompt at medium without", async () => {
    const stub = fetchStub([[/api\.anthropic\.com\/v1\/messages/, () => anthropicSse({ text: "# 標題", model: "claude-sonnet-5-5" })]]);
    const body = (i: number) => JSON.parse(stub.calls[i]!.body!) as Record<string, unknown>;
    const gen = new ClaudeGenerator("sk-ant-test", stub.fetch);
    const a = await gen.manuscript({ ...input, model: "claude-sonnet-5-5" }, 12_000);
    expect(a.text).toBe("# 標題");
    expect(body(0)).toMatchObject({ model: "claude-sonnet-5-5", max_tokens: 12_000, output_config: { effort: "low" }, thinking: { type: "adaptive" } });
    expect((body(0).system as { text: string }[])[0]!.text).toBe(WRITER_SYSTEM);
    expect(body(0)).not.toHaveProperty("temperature");
    await gen.manuscript({ ...input, model: "claude-sonnet-5-5", blueprint: null }, 12_000, "你交了約 300 字");
    expect(body(1)).toMatchObject({ output_config: { effort: "medium" } });
    expect((body(1).system as { text: string }[])[0]!.text).toBe(WRITER_SCRATCH_SYSTEM);
    expect(JSON.stringify(body(1).messages)).toContain("上一版太短");
  });

  it("usage helpers add sections and fold refusal-fallback models into one line", () => {
    const a = writerUsageFromClaude(SONNET, [
      { model: SONNET, usage: { input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 50 } },
      { model: "claude-sonnet-5", usage: { input_tokens: 30, output_tokens: 5 } },
    ]);
    expect(a).toEqual({ model: SONNET, inputTokens: 180, outputTokens: 15, cacheReadTokens: 50 });
    expect(addWriterUsage(undefined, a)).toEqual(a);
    expect(addWriterUsage(a, { model: "x", inputTokens: 20, outputTokens: 1 })).toEqual({ model: SONNET, inputTokens: 200, outputTokens: 16, cacheReadTokens: 50 });
    expect(writerUsageFromClaude(SONNET, [])).toEqual({ model: SONNET, inputTokens: 0, outputTokens: 0 });
  });
});

describe("Phase 26: configuration (all-Claude switch)", () => {
  const bedrock = { APP_URL: "http://localhost:5173", SESSION_SECRET: "x".repeat(40), INKSPOOL_MOCK_EXTERNAL: "0", GEMINI_API_KEY: "AIza-x", CLAUDE_PROVIDER: "bedrock", AWS_REGION: "us-east-1", AWS_BEARER_TOKEN_BEDROCK: "t" } as unknown as Env;

  it("defaults are unchanged: Gemini writer and blueprint, Opus design system", () => {
    expect(config(bedrock)).toMatchObject({ writer: "gemini", blueprintProvider: "gemini", blueprintModel: "gemini-4-neon", designModel: "anthropic.claude-opus-5-5", claudeWriterModel: SONNET });
    expect(config({ ...bedrock, HYBRID_WRITER: "0", WRITER_PROVIDER: "claude" } as Env).writer).toBe("none");
  });

  it("WRITER_PROVIDER=claude + BLUEPRINT_MODEL + DESIGN_MODEL route every text and design stage to Claude, without a Gemini key", () => {
    const env = { ...bedrock, GEMINI_API_KEY: undefined, WRITER_PROVIDER: "claude", BLUEPRINT_MODEL: SONNET, DESIGN_MODEL: SONNET } as unknown as Env;
    const cfg = config(env);
    expect(cfg).toMatchObject({ writer: "claude", claudeWriterModel: SONNET, blueprintProvider: "claude", blueprintModel: SONNET, designModel: SONNET, claudeModel: "anthropic.claude-opus-5-5" });
    const w = manuscriptWriter(env, "expand", "crafted");
    expect(w).toBeInstanceOf(ClaudeManuscriptWriter);
    expect((w as ClaudeManuscriptWriter).model).toBe(SONNET);
    const a = architect(env) as ClaudeBlueprinter;
    expect(a).toBeInstanceOf(ClaudeBlueprinter);
    expect(a.model).toBe(SONNET);
    expect(designModels(cfg)).toEqual({ designSystem: SONNET, section: SONNET, single: SONNET });
  });

  it("a Claude BLUEPRINT_MODEL wins over the Gemini provider; a Gemini id stays Gemini; CLAUDE_WRITER_MODEL picks the writer", () => {
    expect(architect({ ...bedrock, BLUEPRINT_MODEL: HAIKU } as Env)).toBeInstanceOf(ClaudeBlueprinter);
    expect(config({ ...bedrock, BLUEPRINT_MODEL: HAIKU } as Env).blueprintModel).toBe(HAIKU);
    expect(architect({ ...bedrock, BLUEPRINT_MODEL: "gemini-4-hydrogen" } as Env)).toBeInstanceOf(FallbackBlueprinter);
    expect(config({ ...bedrock, BLUEPRINT_MODEL: "gemini-4-hydrogen" } as Env).blueprintModel).toBe("gemini-4-hydrogen");
    // the rollback still ignores a Gemini id and lands on Opus
    expect(config({ ...bedrock, BLUEPRINT_PROVIDER: "claude", BLUEPRINT_MODEL: "gemini-4-neon" } as Env).blueprintModel).toBe("anthropic.claude-opus-5-5");
    expect(config({ ...bedrock, WRITER_PROVIDER: "claude", CLAUDE_WRITER_MODEL: HAIKU } as Env).claudeWriterModel).toBe(HAIKU);
  });

  it("mock mode keeps the deterministic writer, billed as the Claude model", () => {
    const w = manuscriptWriter({ APP_URL: "http://localhost:5173", INKSPOOL_MOCK_EXTERNAL: "1", WRITER_PROVIDER: "claude" } as unknown as Env);
    expect(w).toBeInstanceOf(MockManuscriptWriter);
  });
});

describe("Phase 26: pricing for the Claude writer", () => {
  const q = (over: Partial<QuoteInput>): QuoteInput => ({
    audioDurationsMs: [60 * 60_000],
    mode: "editorial",
    byoai: false,
    depth: "standard",
    chartDensity: "balanced",
    useSlides: true,
    slidePages: 0,
    slideImages: 0,
    photoCount: 0,
    secondary: "gemini",
    host: false,
    model: "anthropic.claude-opus-5-5",
    sectionModel: SONNET,
    craftLevel: "crafted",
    architect: true,
    sectioned: true,
    ...over,
  });
  const gemini = q({ writer: "gemini", blueprintProvider: "gemini", blueprintModel: "gemini-4-neon" });
  const allClaude = q({ writer: "claude", claudeWriterModel: SONNET, blueprintProvider: "claude", blueprintModel: SONNET, designModel: SONNET });

  it("labels and model detection cover Bedrock ids", () => {
    expect(isClaudeModel(SONNET)).toBe(true);
    expect(isClaudeModel("anthropic.claude-opus-5-5")).toBe(true);
    expect(isClaudeModel("gemini-4-neon")).toBe(false);
    expect(claudeLabel(SONNET)).toBe("Claude Sonnet 5.5");
    expect(claudeLabel("claude-haiku-5-5")).toBe("Claude Haiku 5.5");
    expect(claudeLabel("something-else")).toBe("Claude");
    expect(writerLabel(SONNET)).toBe("Claude Sonnet 5.5");
    expect(writerLabel("gemini-4-neon")).toBe("Gemini 4 Neon");
  });

  it("usesWriter and the plan treat the Claude writer like the Gemini one (sectioned at 60 minutes)", () => {
    expect(usesWriter({ writer: "claude", mode: "editorial", byoai: false })).toBe(true);
    expect(usesWriter({ writer: "claude", mode: "transcript", byoai: false })).toBe(false);
    expect(quote(allClaude).plan).toEqual(quote(gemini).plan);
  });

  it("the writer line is priced at the Claude rate and named after the model", () => {
    expect(writerPricing({ writer: "claude", claudeWriterModel: SONNET }, "expand")).toEqual({ model: SONNET, input: 2, output: 10 });
    expect(writerPricing({ writer: "gemini", craftLevel: "crafted" }, "expand")).toEqual({ model: "gemini-4-neon", input: 3, output: 15 });
    const line = quote(allClaude).lines.find((l) => l.item === "writer")!;
    expect(line.label).toBe("文字撰寫（Claude Sonnet 5.5，分 5 段）");
  });

  it("1 hour crafted: the all-Claude (Sonnet) route is cheaper than today's Gemini route, and moving the design system off Opus is part of that", () => {
    const now = quote(gemini).estimateMicros;
    const claude = quote(allClaude).estimateMicros;
    const keepOpus = quote({ ...allClaude, designModel: undefined }).estimateMicros;
    expect(claude).toBeLessThan(now * 0.8);
    expect(claude).toBeLessThan(keepOpus);
    expect(keepOpus).toBeLessThan(now);
  });

  it("Phase 26 calibration: Sonnet/Haiku blueprints and the Claude writer are estimated from the real runs, caps unchanged", () => {
    // 75.2-minute lecture, all-Sonnet real run: blueprint US$0.195, writer US$0.318, design US$0.537
    const lecture = { audioDurationsMs: [Math.round(75.2 * 60_000)], photoCount: 8 };
    const lines = quote(q({ ...allClaude, ...lecture })).lines;
    const est = (item: string) => lines.find((l) => l.item === item)!.estimateMicros / 1e6;
    expect(est("architect")).toBeGreaterThan(0.195);
    expect(est("architect")).toBeLessThan(0.195 * 1.8);
    expect(est("writer")).toBeGreaterThan(0.318);
    expect(est("writer")).toBeLessThan(0.318 * 1.5);
    expect(est("claude")).toBeGreaterThan(0.537);
    expect(est("claude")).toBeLessThan(0.537 * 1.5);
    // the cap still covers the Opus-era output budget: blueprint max at Sonnet's output rate
    const arch = lines.find((l) => l.item === "architect")!;
    expect(arch.capMicros).toBeGreaterThan(arch.estimateMicros * 2.5);
    // an Opus blueprint keeps the measured Opus budget
    const opus = quote(q({ ...allClaude, ...lecture, blueprintModel: "anthropic.claude-opus-5-5" }));
    expect(opus.architect!.outputEstimate).toBeGreaterThan(quote(q({ ...allClaude, ...lecture })).architect!.outputEstimate * 2);
  });

  it("finalize bills a Claude writer at the Claude rate, cache writes and reads at their own rates", () => {
    const r = finalize({ sonioxDurationsMs: [60 * 60_000], writer: { model: SONNET, inputTokens: 100_000, outputTokens: 30_000, cacheCreationTokens: 4_500, cacheReadTokens: 9_000 }, hosted: false }, 10_000_000);
    const w = r.lines.find((l) => l.item === "writer")!;
    expect(w.label).toBe("文字撰寫（Claude Sonnet 5.5）");
    // 86.5k × $2 + 4.5k × $2.5 + 9k × $0.1 + 30k × $10 (per 1M)
    expect(w.amountMicros).toBe(173_000 + 11_250 + 900 + 300_000);
    const g = finalize({ sonioxDurationsMs: [0], writer: { model: "gemini-4-neon", inputTokens: 1_000_000, outputTokens: 0 }, hosted: false }, 10_000_000);
    expect(g.lines.find((l) => l.item === "writer")).toMatchObject({ label: "文字撰寫（Gemini）", amountMicros: 3_000_000 });
  });
});
