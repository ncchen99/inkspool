import { describe, expect, it } from "vitest";
import { BLUEPRINT_BUDGET, DEFAULT_RATES, GEMINI_RATES, WRITER_MODELS, blueprintTokens, finalize, geminiRate, isProseModel, quote, writerChain, type QuoteInput } from "../../shared/pricing";
import { BLUEPRINT_SYSTEM, buildBlueprintUserText, parseBlueprint, BlueprintFormatError, blueprintTailGap } from "../../worker/lib/generation/blueprint";
import { GeminiManuscriptWriter, WRITER_SCRATCH_SYSTEM, WRITER_SYSTEM, WriterError, writerThinking } from "../../worker/lib/generation/hybrid";
import { MockGenerator } from "../../worker/lib/generation/mock";
import { reconcile } from "../../worker/lib/crossref/reconcile";
import { MockSTTProvider } from "../../worker/lib/stt/mock";
import { DEFAULT_JOB_OPTIONS } from "../../shared/types";
import type { GenerationInput } from "../../worker/lib/generation/types";
import { fetchStub, json } from "../fixtures/fetchStub";
import { streamOf } from "../fixtures/builders";

const base: QuoteInput = { audioDurationsMs: [68 * 60_000], mode: "editorial", byoai: false, depth: "standard", chartDensity: "balanced", useSlides: false, slidePages: 0, slideImages: 0, photoCount: 8, secondary: "gemini", host: false, writer: "gemini", sectioned: false }; // single-pass pricing (24B sectioned pricing: sectioned.test.ts)

async function input(): Promise<GenerationInput> {
  const src = { uploadId: "u", filename: "a.wav", mimeType: "audio/wav", sizeBytes: 10, durationMs: 60_000, open: async () => streamOf(new Uint8Array(10)) };
  const o = { languageHints: ["zh"], terms: [], speakers: [], topic: "" };
  const p = new MockSTTProvider("primary");
  const s = new MockSTTProvider("secondary");
  const primary = await p.collect(await p.submit(src, o));
  const secondary = await s.collect(await s.submit(src, o));
  return {
    mode: "editorial",
    options: DEFAULT_JOB_OPTIONS,
    context: { title: "讀書會規劃", speakers: "1=方方, 2=念誠", terms: "", notes: "" },
    primary,
    secondary,
    report: reconcile(primary, secondary, { terms: [], speakerNames: new Map() }),
    speakerNames: new Map([["1", "方方"], ["2", "念誠"]]),
    slidesText: null,
    images: [],
    model: "claude-opus-5-5",
    maxTokens: 60_000,
  };
}

describe("prose writer model selection (never Flash-Lite)", () => {
  it("only full-tier Gemini Flash / Pro may write prose", () => {
    for (const m of ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3-flash-preview", "gemini-3.1-pro-preview", "gemini-2.5-pro"]) expect(isProseModel(m), m).toBe(true);
    for (const m of ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-flash-lite-latest", "gemini-3.8-flash-tts", "gemini-3.1-flash-image", "gemma-4-31b-it"]) expect(isProseModel(m), m).toBe(false);
    expect(WRITER_MODELS.every(isProseModel)).toBe(true);
  });

  it("a configured Flash-Lite preference is ignored; every chain model has a published price", () => {
    expect(writerChain("gemini-3.5-flash-lite")).toEqual([...WRITER_MODELS]);
    for (const m of [...writerChain(null, "expand"), ...writerChain(null, "scratch")]) expect(GEMINI_RATES[m], `${m} has a published rate`).toBeDefined();
    expect(geminiRate("gemini-3.6-flash")).toEqual({ input: 0.75, audio: 0.75, output: 3.75 });
  });

  it("founder's routing: Gemini 4 Hydrogen expands Claude's blueprint, Gemini 4 Neon writes from scratch", () => {
    expect(writerChain(null, "expand")).toEqual(["gemini-4-hydrogen"]);
    expect(writerChain(null, "scratch")).toEqual(["gemini-4-neon"]);
    // Phase 17 §1.3: the crafted tier writes with Neon (Hydrogen as fallback); clean stays on Hydrogen
    expect(writerChain(null, "expand", "crafted")).toEqual(["gemini-4-neon", "gemini-4-hydrogen"]);
    expect(writerChain(null, "expand", "clean")).toEqual(["gemini-4-hydrogen"]);
    expect(writerChain(null, "scratch", "clean")).toEqual(["gemini-4-neon"]);
    // a preference is honoured only within its tier; never Flash-Lite
    expect(writerChain("gemini-4-neon", "expand")).toEqual(["gemini-4-hydrogen"]);
    expect(writerChain("gemini-4-hydrogen", "scratch")).toEqual(["gemini-4-neon"]);
    expect(writerChain("gemini-3.5-flash-lite", "expand")).toEqual(["gemini-4-hydrogen"]);
    expect(geminiRate("gemini-4-neon")).toEqual({ input: 3, audio: 3, output: 15 });
    expect(geminiRate("gemini-4-hydrogen")).toEqual({ input: 1.5, audio: 1.5, output: 7.5 });
    expect(writerThinking("gemini-4-neon", "scratch")).toEqual({ thinkingLevel: "medium" });
    expect(writerThinking("gemini-4-hydrogen", "expand")).toEqual({ thinkingLevel: "low" });
    expect(isProseModel("gemini-4-neon") && isProseModel("gemini-4-hydrogen")).toBe(true);
  });


  it("the writer's system prompt follows the task (blueprint → expand rules, none → scratch planner)", async () => {
    const reply = () => json({ candidates: [{ content: { parts: [{ text: `# 稿\n${"內容".repeat(1500)}` }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } });
    const a = fetchStub([[/generateContent/, reply]]);
    await new GeminiManuscriptWriter("k", ["gemini-3.1-pro-preview"], a.fetch as typeof fetch, 1000, []).write(await input(), 8_000);
    const scratch = JSON.parse(a.calls[0]!.body!);
    expect(scratch.systemInstruction.parts[0].text).toBe(WRITER_SCRATCH_SYSTEM);
    expect(scratch.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "medium" });
    const b = fetchStub([[/generateContent/, reply]]);
    await new GeminiManuscriptWriter("k", ["gemini-3.8-flash"], b.fetch as typeof fetch, 1000, []).write({ ...(await input()), blueprint: "## 章節計畫\n- 要點" }, 8_000);
    expect(JSON.parse(b.calls[0]!.body!).systemInstruction.parts[0].text).toBe(WRITER_SYSTEM);
    expect(WRITER_SCRATCH_SYSTEM).toContain("講者是誰");
    expect(WRITER_SCRATCH_SYSTEM).toContain("<design_notes>");
  });

  it("the writer refuses to run with only Lite models, and filters them out of a mixed chain", async () => {
    expect(() => new GeminiManuscriptWriter("k", ["gemini-3.5-flash-lite"])).toThrow(WriterError);
    const stub = fetchStub([[/generateContent/, () => json({ candidates: [{ content: { parts: [{ text: `# 稿\n${"內容".repeat(1500)}` }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } })]]);
    await new GeminiManuscriptWriter("k", ["gemini-3.5-flash-lite", "gemini-3.6-flash"], stub.fetch as typeof fetch, 1000, []).write(await input(), 8_000);
    expect(stub.calls.map((c) => c.url)).toEqual([expect.stringContaining("gemini-3.6-flash:generateContent")]);
  });

  it("thinking config matches the model generation (3.x thinkingLevel, 2.x thinkingBudget)", async () => {
    expect(writerThinking("gemini-3.8-flash")).toEqual({ thinkingLevel: "low" });
    expect(writerThinking("gemini-3.1-pro-preview")).toEqual({ thinkingLevel: "low" });
    expect(writerThinking("gemini-2.5-pro")).toEqual({ thinkingBudget: 1024 });
    const stub = fetchStub([[/generateContent/, () => json({ candidates: [{ content: { parts: [{ text: `# 稿\n${"內容".repeat(1500)}` }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } })]]);
    await new GeminiManuscriptWriter("k", ["gemini-3.8-flash"], stub.fetch as typeof fetch, 1000, []).write({ ...(await input()), blueprint: "## 章節計畫\n- 要點" }, 8_000);
    expect(JSON.parse(stub.calls[0]!.body!).generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
  });
});

describe("stage 1: Claude architect blueprint", () => {
  it("reads everything a fact-checker needs: both transcripts, the report, the roster", async () => {
    const text = buildBlueprintUserText(await input());
    expect(text).toContain("<transcript>");
    expect(text).toContain("<secondary_transcript>");
    expect(text).toContain("講者標籤對應（使用者確認過）：1=方方、2=念誠");
    for (const section of ["## 講者對照表", "## 章節計畫", "## 沒把握", "## 視覺計畫", "寧可多，不可漏"]) expect(BLUEPRINT_SYSTEM).toContain(section);
  });

  it("parses a blueprint and rejects one without a chapter plan", () => {
    const ok = `<blueprint>\n## 類型與語氣\npodcast\n## 章節計畫\n### 九萬倍的推論量｜0:01:10–0:08:19\n- 要點：${"推論量三年九萬倍（Garry Tan，0:02:56）".repeat(8)}\n</blueprint>`;
    expect(parseBlueprint(ok)).toMatch(/^## 類型與語氣/);
    expect(() => parseBlueprint("<blueprint>## 類型與語氣\npodcast</blueprint>")).toThrow(BlueprintFormatError);
  });

  it("measures how much of the recording's end the chapter plan leaves out", () => {
    const bp = "## 章節計畫\n### 開場｜0:00:00–0:06:40\n- 要點\n### 台灣｜0:52:46–0:58:52\n- 要點";
    expect(blueprintTailGap(bp, 4072_000)).toBe(4072 - (58 * 60 + 52)); // the Naval v2 defect: ~9 minutes
    expect(blueprintTailGap(bp.replace("0:58:52", "1:07:52"), 4072_000)).toBe(0);
    expect(blueprintTailGap("## 章節計畫\n### 無時間", 600_000)).toBe(0);
  });

  it("the mock architect returns a parseable blueprint with usage (E2E runs all three stages)", async () => {
    const b = await new MockGenerator().blueprint(await input());
    expect(() => parseBlueprint(`<blueprint>${b.text}${"\n- 補充".repeat(40)}</blueprint>`)).not.toThrow();
    expect(b.usage[0]!.usage.output_tokens).toBeGreaterThan(0);
  });
});

describe("three-stage pricing: quote and receipt", () => {
  it("quotes blueprint + prose + design separately; the blueprint estimate stays under the design cap", () => {
    const q = quote(base);
    expect(q.lines.map((l) => l.item)).toEqual(["soniox", "gemini", "architect", "writer", "verify", "claude", "tip"]);
    const b = blueprintTokens(base, 68);
    expect(q.architect!.outputEstimate).toBe(b.outEstimate);
    expect(b.outMax).toBe(BLUEPRINT_BUDGET.max + Math.round(68 * BLUEPRINT_BUDGET.maxPerMin));
    // measured on a 68-min podcast: blueprint 46.5k vs design 53.7k output tokens
    expect(q.architect!.outputEstimate).toBeLessThan(q.claude!.maxTokens);
    for (const l of q.lines) expect(l.capMicros).toBeGreaterThanOrEqual(l.estimateMicros);
  });

  it("architect off: no blueprint line, the prose line is Gemini 4 Neon at its rates", () => {
    const q = quote({ ...base, architect: false });
    expect(q.lines.map((l) => l.item)).toEqual(["soniox", "gemini", "writer", "claude", "tip"]);
    const w = q.lines.find((l) => l.item === "writer")!;
    expect(w.label).toBe("全文撰寫（Gemini 4 Neon）");
    const clean = quote({ ...base, craftLevel: "clean" }).lines.find((l) => l.item === "writer")!;
    expect(clean.label).toBe("文字撰寫（Gemini 4 Hydrogen）");
    expect(w.estimateMicros).toBeGreaterThan(clean.estimateMicros); // Neon costs more per token
    expect(quote({ ...base, craftLevel: "crafted" }).lines.find((l) => l.item === "writer")!.label).toBe("文字撰寫（Gemini 4 Neon）");
    const r = finalize({ sonioxDurationsMs: [60_000], writer: { model: "gemini-4-neon", inputTokens: 40_000, outputTokens: 10_000 }, claude: [], hosted: false }, 50_000_000);
    expect(r.lines.find((l) => l.item === "writer")!.amountMicros).toBe(40_000 * 3 + 10_000 * 15);
  });

  it("the receipt itemises the architect stage and never exceeds the cap", () => {
    const q = quote(base);
    const r = finalize(
      {
        sonioxDurationsMs: [68 * 60_000],
        architect: [{ model: "claude-opus-5-5", usage: { input_tokens: 60_000, output_tokens: 9_000 } }],
        writer: { model: "gemini-3.6-flash", inputTokens: 30_000, outputTokens: 12_000 },
        claude: [{ model: "claude-opus-5-5", usage: { input_tokens: 25_000, output_tokens: 45_000 } }],
        hosted: false,
      },
      q.capMicros,
      DEFAULT_RATES,
    );
    expect(r.lines.map((l) => l.item)).toEqual(["soniox", "architect", "writer", "claude", "tip"]);
    expect(r.lines.find((l) => l.item === "architect")!.amountMicros).toBe(60_000 * 4 + 9_000 * 20);
    expect(r.lines.find((l) => l.item === "writer")!.amountMicros).toBe(Math.round(30_000 * 0.75 + 12_000 * 3.75));
    expect(r.totalMicros).toBeLessThanOrEqual(q.capMicros);
    expect(r.absorbedMicros).toBe(0);
  });
});

describe("token savings (Phase 16 §4)", () => {
  it("the three-stage design prompt drops writing-only sections but keeps design rules", async () => {
    const { DESIGN_SYSTEM_PROMPT, SYSTEM_PROMPT } = await import("../../worker/lib/generation/prompt");
    expect(DESIGN_SYSTEM_PROMPT.length).toBeLessThan(SYSTEM_PROMPT.length * 0.75);
    for (const keep of ["依內容調整視覺", "## 好讀", "## 圖片", "## 技術規則", "<inkspool-meta>", "不要自己寫目錄"]) expect(DESIGN_SYSTEM_PROMPT).toContain(keep);
    for (const drop of ["# 你會收到", "# 怎麼讀", "# 先判斷類型", "# 密度"]) expect(DESIGN_SYSTEM_PROMPT).not.toContain(drop);
  });
});
