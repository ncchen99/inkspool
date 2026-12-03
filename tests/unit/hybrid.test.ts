import { afterEach, describe, expect, it, vi } from "vitest";
import { quote, finalize, outputEstimateFor, maxTokensFor, usesWriter, type QuoteInput } from "../../shared/pricing";
import { GeminiManuscriptWriter, MockManuscriptWriter, WriterError, WRITER_SYSTEM, buildDesignUserText, buildWriterUserText, craftInstruction, stripInventory, targetChars } from "../../worker/lib/generation/hybrid";
import { buildEditorialContent } from "../../worker/lib/generation/claude";
import { config } from "../../worker/env";
import { reconcile } from "../../worker/lib/crossref/reconcile";
import { MockSTTProvider } from "../../worker/lib/stt/mock";
import { DEFAULT_JOB_OPTIONS } from "../../shared/types";
import type { GenerationInput } from "../../worker/lib/generation/types";
import { fetchStub, json } from "../fixtures/fetchStub";
import { streamOf } from "../fixtures/builders";

const base: QuoteInput = { audioDurationsMs: [3_600_000], mode: "editorial", byoai: false, depth: "standard", chartDensity: "balanced", useSlides: true, slidePages: 20, slideImages: 10, photoCount: 2, secondary: "gemini", host: false };

async function genInput(over: Partial<GenerationInput> = {}): Promise<GenerationInput> {
  const src = { uploadId: "u", filename: "a.wav", mimeType: "audio/wav", sizeBytes: 3, durationMs: 240_000, open: async () => streamOf(new Uint8Array(3)) };
  const o = { languageHints: [], terms: [], speakers: [], topic: "" };
  const p = new MockSTTProvider("primary");
  const s = new MockSTTProvider("secondary");
  const primary = await p.collect(await p.submit(src, o));
  const secondary = await s.collect(await s.submit(src, o));
  const names = new Map([["1", "方方"], ["2", "念誠"]]);
  return {
    mode: "editorial",
    options: { ...DEFAULT_JOB_OPTIONS },
    context: { title: "讀書會規劃", speakers: "", terms: "", notes: "", eventDate: "2026-11-28" },
    primary,
    secondary,
    report: reconcile(primary, secondary, { terms: [], speakerNames: names }),
    speakerNames: names,
    slidesText: "第 1 頁：議程（深綠配色）",
    images: [],
    model: "claude-opus-5-5",
    maxTokens: 48_000,
    ...over,
  };
}

describe("craft tier pricing", () => {
  it("樸素一點 costs visibly less than 精緻一點, and the quote shows it", () => {
    expect(outputEstimateFor("editorial", "standard", "balanced", 60, "clean")).toBeLessThan(outputEstimateFor("editorial", "standard", "balanced", 60, "crafted"));
    expect(maxTokensFor("editorial", "standard", "balanced", "clean")).toBeLessThan(maxTokensFor("editorial", "standard", "balanced", "crafted"));
    const clean = quote({ ...base, craftLevel: "clean" });
    const crafted = quote({ ...base, craftLevel: "crafted" });
    const claudeLine = (q: ReturnType<typeof quote>) => q.lines.find((l) => l.item === "claude")!;
    // the Claude (layout) line is where craft costs: clean is at least 25% cheaper there
    expect(claudeLine(clean).estimateMicros).toBeLessThan(claudeLine(crafted).estimateMicros * 0.75);
    expect(clean.estimateMicros).toBeLessThan(crafted.estimateMicros);
    expect(clean.capMicros).toBeLessThan(crafted.capMicros);
    expect(quote({ ...base, mode: "transcript", craftLevel: "clean" }).estimateMicros).toBe(quote({ ...base, mode: "transcript", craftLevel: "crafted" }).estimateMicros);
  });
});

async function enInput() {
  const i = await genInput();
  return { ...i, options: { ...i.options, language: "en" as const } };
}

describe("hybrid writer pricing", () => {
  it("adds blueprint and Gemini writing lines; the designer reads prose + blueprint", () => {
    const short = { ...base, audioDurationsMs: [30 * 60_000] };
    const solo = quote({ ...short, writer: "none" });
    const hybrid = quote({ ...short, writer: "gemini" });
    expect(solo.lines.map((l) => l.item)).not.toContain("writer");
    expect(hybrid.lines.map((l) => l.item)).toEqual(["soniox", "gemini", "architect", "writer", "verify", "claude", "tip"]);
    expect(hybrid.architect!.outputEstimate).toBeLessThan(hybrid.claude!.maxTokens); // notes, not HTML
    // long recordings stay three-stage now: the blueprint is what keeps long drafts complete
    expect(quote({ ...base, audioDurationsMs: [68 * 60_000], writer: "gemini" }).lines.map((l) => l.item)).toEqual(expect.arrayContaining(["architect", "writer", "claude"]));
    expect(usesWriter({ writer: "gemini", mode: "editorial", byoai: false, audioDurationsMs: [68 * 60_000] })).toBe(true);
    // the designer reads prose + blueprint instead of both transcripts: roughly the same size (Naval: 58.6k vs 59.5k)
    expect(hybrid.claude!.inputTokens).toBeLessThan(solo.claude!.inputTokens * 1.3);
    expect(hybrid.writer!.inputTokens).toBeGreaterThan(0);
    // transcript mode and BYOAI never run the writer
    expect(usesWriter({ writer: "gemini", mode: "transcript", byoai: false })).toBe(false);
    expect(usesWriter({ writer: "gemini", mode: "editorial", byoai: true })).toBe(false);
  });
  it("bills the writer's exact tokens on the receipt", () => {
    const r = finalize({ sonioxDurationsMs: [60_000], hosted: false, writer: { model: "gemini-3.8-flash", inputTokens: 20_000, outputTokens: 8_000 }, claude: [] }, 10_000_000);
    const w = r.lines.find((l) => l.item === "writer")!;
    expect(w.amountMicros).toBe(Math.round(20_000 * 0.75 + 8_000 * 3.75)); // priced per model
    const lite = finalize({ sonioxDurationsMs: [60_000], hosted: false, writer: { model: "gemini-3.5-flash-lite", inputTokens: 20_000, outputTokens: 8_000 }, claude: [] }, 10_000_000);
    expect(lite.lines.find((l) => l.item === "writer")!.amountMicros).toBe(Math.round(20_000 * 0.3 + 8_000 * 2.5));
  });
});

describe("hybrid prompts", () => {
  it("stage 1 carries the zh-tw-writing principles and the transcript; stage 2 preserves the manuscript", async () => {
    const i = await genInput({ options: { ...DEFAULT_JOB_OPTIONS, craftLevel: "clean" } });
    expect(WRITER_SYSTEM).toContain("不是 X，而是 Y");
    expect(WRITER_SYSTEM).toContain("壓太乾");
    expect(buildWriterUserText(i)).toContain("<transcript>");
    // stage 2 writes from the verified blueprint; the transcript is only for voice and quotes
    const withBlueprint = buildWriterUserText({ ...i, blueprint: "## 章節計畫\n### 網站搬家｜0:00–0:05\n- 要點：三月十五號上線（方方，0:01:00）" });
    expect(withBlueprint).toContain("<blueprint>");
    expect(withBlueprint).toContain("事實以藍圖為準");
    expect(WRITER_SYSTEM).toContain("藍圖是唯一的事實來源");
    const design = buildDesignUserText({ ...i, blueprint: "## 章節計畫\n…", manuscript: "# 標題\n方方說三月十五號上線" }, "# 版型");
    expect(design).toContain("<manuscript>");
    expect(design).toContain("逐字保留撰稿人的句子");
    expect(design).toContain("<blueprint>");
    // stage 3 no longer reads raw transcripts: the blueprint is the fact source
    expect(design).not.toContain("<transcript>");
    expect(design).toContain(craftInstruction("clean"));
    const blocks = buildEditorialContent({ ...i, manuscript: "# 標題" });
    expect((blocks[0] as { text: string }).text).toContain("<manuscript>");
    const solo = buildEditorialContent(i);
    expect((solo[0] as { text: string }).text).toContain("<transcript>");
    expect((solo[0] as { text: string }).text).toContain("樸素一點");
  });
});

describe("GeminiManuscriptWriter", () => {
  it("calls generateContent with the writer system prompt and counts thinking tokens", async () => {
    const stub = fetchStub([[/generateContent/, () => json({ candidates: [{ content: { parts: [{ text: "想一下", thought: true }, { text: "# 讀書會\n內容" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 12_000, candidatesTokenCount: 3_000, thoughtsTokenCount: 500 } })]]);
    const w = new GeminiManuscriptWriter("test-key", "gemini-2.5-flash", stub.fetch as typeof fetch);
    const m = await w.write({ ...(await enInput()), blueprint: "## 章節計畫\n- 要點" }, 16_000); // expand task
    expect(m.text).toBe("# 讀書會\n內容"); // thought parts excluded
    expect(m.usage).toEqual({ model: "gemini-2.5-flash", inputTokens: 12_000, outputTokens: 3_500 });
    const req = stub.calls[0]!;
    expect(req.headers["x-goog-api-key"]).toBe("test-key");
    const body = JSON.parse(req.body!);
    expect(body.systemInstruction.parts[0].text).toBe(WRITER_SYSTEM);
    expect(body.generationConfig.maxOutputTokens).toBe(16_000);
  });
  it("fails cleanly (so the pipeline falls back to Claude-only)", async () => {
    const stub = fetchStub([[/generateContent/, () => new Response("nope", { status: 500 })]]);
    await expect(new GeminiManuscriptWriter("k", "gemini-2.5-flash", stub.fetch as typeof fetch, 1000, []).write(await genInput(), 8_000)).rejects.toBeInstanceOf(WriterError);
  });
  it("falls back to the next model when the preferred one is overloaded or retired", async () => {
    let n = 0;
    const stub = fetchStub([[/generateContent/, (req) => {
      n++;
      if (req.url.includes("gemini-3.8-flash")) return new Response("busy", { status: 503 });
      return json({ candidates: [{ content: { parts: [{ text: "# 稿" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } });
    }]]);
    const m = await new GeminiManuscriptWriter("k", ["gemini-3.8-flash", "gemini-3.6-flash"], stub.fetch as typeof fetch, 1000, []).write(await enInput(), 8_000);
    expect(n).toBe(2);
    expect(m.usage.model).toBe("gemini-3.6-flash"); // billed at the model that actually wrote
    // a non-retryable failure (bad request) doesn't burn through the chain
    const bad = fetchStub([[/generateContent/, () => new Response("bad", { status: 400 })]]);
    await expect(new GeminiManuscriptWriter("k", ["gemini-3.8-flash", "gemini-3.6-flash"], bad.fetch as typeof fetch, 1000, []).write(await enInput(), 8_000)).rejects.toBeInstanceOf(WriterError);
    expect(bad.calls).toHaveLength(1);
  });
  it("retries an overloaded model after a short wait before falling back", async () => {
    let n = 0;
    const stub = fetchStub([[/generateContent/, () => {
      n++;
      if (n === 1) return new Response("busy", { status: 503 });
      return json({ candidates: [{ content: { parts: [{ text: "# 稿" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } });
    }]]);
    const m = await new GeminiManuscriptWriter("k", ["gemini-3.8-flash", "gemini-3.6-flash"], stub.fetch as typeof fetch, 1000, [1]).write(await enInput(), 8_000);
    expect(n).toBe(2);
    expect(m.usage.model).toBe("gemini-3.8-flash"); // same model, second attempt
  });
  it("strips the writer's coverage checklist and asks for a length floor", async () => {
    expect(stripInventory("<inventory>\n- 0:01 老師 撲克牌\n</inventory>\n# 標題\n內容")).toBe("# 標題\n內容");
    expect(stripInventory("<inventory>\n- 0:01 沒收尾\n# 標題\n內容")).toBe("# 標題\n內容");
    const input = await genInput();
    expect(targetChars({ ...input, primary: { ...input.primary, durationMs: 19 * 60_000 } })).toBe(3_400);
    expect(targetChars({ ...input, primary: { ...input.primary, durationMs: 60_000 } })).toBe(1_800); // floor
    expect(buildWriterUserText(input)).toMatch(/正文長度：約 \d+ 字以上/);
  });
  it("a draft far below the length target is retried once with feedback, then the next model is tried", async () => {
    const bodies: string[] = [];
    const long = "內容".repeat(1_500);
    const stub = fetchStub([[/generateContent/, (req) => {
      bodies.push(req.body ?? "");
      const short = bodies.length <= 2; // first model: short twice → next model
      return json({ candidates: [{ content: { parts: [{ text: short ? "# 稿\n太短" : `# 稿\n${long}` }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } });
    }]]);
    const m = await new GeminiManuscriptWriter("k", ["gemini-3.8-flash", "gemini-3.6-flash"], stub.fetch as typeof fetch, 1000, []).write(await genInput(), 8_000);
    expect(bodies).toHaveLength(3);
    expect(bodies[1]).toContain("上一版太短");
    expect(m.usage.model).toBe("gemini-3.6-flash");
  });
  it("the mock writer is deterministic and reports usage", async () => {
    const m = await new MockManuscriptWriter().write(await genInput());
    expect(m.text).toContain("<design_notes>");
    expect(m.usage.outputTokens).toBeGreaterThan(0);
  });
});

describe("Claude-only fallback configuration", () => {
  const env = { DB: {}, STORAGE: {}, SHORTLINKS: {}, APP_URL: "https://inkspool.example", SESSION_SECRET: "x".repeat(40) } as never;
  it("runs Claude-only without a Gemini key, or when HYBRID_WRITER=0", () => {
    expect(config({ ...(env as object) } as never).writer).toBe("none");
    expect(config({ ...(env as object), GEMINI_API_KEY: "k" } as never).writer).toBe("gemini");
    expect(config({ ...(env as object), GEMINI_API_KEY: "k", HYBRID_WRITER: "0" } as never).writer).toBe("none");
  });
});

/** Workers' fetch: calling it with any `this` other than the global throws "Illegal invocation". */
function workersLikeFetch(handler: () => Response) {
  return function (this: unknown) {
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation: function called with incorrect `this` reference");
    return Promise.resolve(handler());
  } as unknown as typeof fetch;
}


describe("Phase 23 root cause: the writer called the global fetch with the wrong `this`", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("the default fetch is now called unbound, so a Workers-style fetch works", async () => {
    vi.stubGlobal("fetch", workersLikeFetch(() => Response.json({ candidates: [{ content: { parts: [{ text: "# Title\n\n## 30 seconds\n- a\n" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } })));
    const input = { ...(await genInput()), options: { ...(await genInput()).options, language: "en" as const } };
    const m = await new GeminiManuscriptWriter("k", ["gemini-4-hydrogen"]).write(input, 1000);
    expect(m.text).toContain("# Title");
    expect(m.usage).toMatchObject({ model: "gemini-4-hydrogen", inputTokens: 10 });
  });

  it("a network-level failure is reported with its real name, not as a timeout", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Network connection lost")));
    const err = (await new GeminiManuscriptWriter("k", ["gemini-4-hydrogen"]).write(await genInput(), 1000).catch((e: unknown) => e)) as WriterError;
    expect(err).toBeInstanceOf(WriterError);
    expect(err.message).toContain("TypeError");
    expect(err.message).not.toContain("逾時");
    expect(err).toMatchObject({ model: "gemini-4-hydrogen", causeName: "TypeError" });
  });

});

