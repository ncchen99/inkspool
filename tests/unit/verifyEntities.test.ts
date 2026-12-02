import { describe, expect, it } from "vitest";
import { acceptSpellings, parseUncertainEntities, spellingBlock, verifyEntities, verifyPrompt, MAX_ENTITIES } from "../../worker/lib/generation/verifyEntities";
import { BLUEPRINT_SYSTEM } from "../../worker/lib/generation/blueprint";
import { GROUNDING_QUERY_MICROS, finalize, quote, verifyCostMicros, type QuoteInput } from "../../shared/pricing";
import { fetchStub, json } from "../fixtures/fetchStub";

const blueprint = `## 類型與語氣
podcast
## 章節計畫
### 開場｜0:00–0:05
- 要點
## 待查證名詞
- Paul Bukitism | context: YC 創辦人之一、Gmail 的創造者
- 原子習慣 | context: 讀書會三月要讀的書
- Abel Police | context: 一位來賓的公司
## 視覺計畫
- 圖表`;

describe("Phase 18 §2: ultra-lean entity verification", () => {
  it("the blueprint asks for up to 8 doubtful names in its own section", () => {
    expect(BLUEPRINT_SYSTEM).toContain("## 待查證名詞");
    expect(BLUEPRINT_SYSTEM).toContain("最多 8 行");
  });

  it("parses the section (term + one-line context), stops at the next heading, caps at 8", () => {
    expect(parseUncertainEntities(blueprint)).toEqual([
      { term: "Paul Bukitism", context: "YC 創辦人之一、Gmail 的創造者" },
      { term: "原子習慣", context: "讀書會三月要讀的書" },
      { term: "Abel Police", context: "一位來賓的公司" },
    ]);
    expect(parseUncertainEntities("## 章節計畫\n- x")).toEqual([]);
    const many = `## 待查證名詞\n${Array.from({ length: 12 }, (_, i) => `- Name${i} | context: c`).join("\n")}`;
    expect(parseUncertainEntities(many)).toHaveLength(MAX_ENTITIES);
  });

  it("sends only the ≤ 8 items (≈ 500 tokens, never the transcript) with Google Search grounding", async () => {
    const items = parseUncertainEntities(blueprint);
    const stub = fetchStub([
      [
        /gemini-4-hydrogen:generateContent$/,
        () =>
          json({
            candidates: [
              {
                content: { parts: [{ text: '```json\n{"items":[{"heard":"Paul Bukitism","verified":"Paul Buchheit","confident":true},{"heard":"原子習慣","verified":"原子習慣","confident":true},{"heard":"Abel Police","verified":"Abel Police","confident":false}]}\n```' }] },
                groundingMetadata: { webSearchQueries: ["Paul Buchheit Gmail", "Abel Police startup"] },
              },
            ],
            usageMetadata: { promptTokenCount: 420, toolUsePromptTokenCount: 900, candidatesTokenCount: 120, thoughtsTokenCount: 80 },
          }),
      ],
    ]);
    const r = await verifyEntities("k", items, stub.fetch);
    const req = JSON.parse(stub.calls[0]!.body!);
    expect(req.tools).toEqual([{ google_search: {} }]);
    const prompt = req.contents[0].parts[0].text as string;
    expect(prompt.length).toBeLessThan(900); // ≈ 500 tokens at most
    expect(prompt).toContain("Paul Bukitism | 脈絡：YC 創辦人之一");
    expect(prompt).not.toContain("<transcript>");
    expect(r!.spellings).toEqual([{ heard: "Paul Bukitism", verified: "Paul Buchheit" }]);
    expect(r!.usage).toEqual({ model: "gemini-4-hydrogen", inputTokens: 1320, outputTokens: 200, searchQueries: 2 });
    expect(stub.calls.every((c) => !c.url.includes("k?"))).toBe(true);
  });

  it("accepts spelling fixes only: no claims, sentences, new numbers, or terms we didn't ask about", () => {
    const items = [{ term: "Paul Bukitism", context: "" }, { term: "Farbood", context: "" }, { term: "GBrain", context: "" }];
    expect(
      acceptSpellings(items, {
        items: [
          { heard: "Paul Bukitism", verified: "Paul Buchheit, who created Gmail in 2004 and later co-founded FriendFeed as a partner at Y Combinator", confident: true },
          { heard: "Farbood", verified: "Farbood Nivi。", confident: true },
          { heard: "GBrain", verified: "GBrain 2", confident: true },
          { heard: "Someone Else", verified: "Other", confident: true },
          { heard: "farbood", verified: "Farbood Nivi", confident: true },
        ],
      }),
    ).toEqual([{ heard: "Farbood", verified: "Farbood Nivi" }]);
    expect(acceptSpellings(items, null)).toEqual([]);
    expect(spellingBlock([])).toBe("");
    expect(spellingBlock([{ heard: "Paul Bukitism", verified: "Paul Buchheit" }])).toContain("- Paul Bukitism → Paul Buchheit");
    expect(spellingBlock([{ heard: "a", verified: "b" }])).toContain("不要因此加入任何新的事實");
  });

  it("skips gracefully: nothing to check, HTTP error, network error", async () => {
    expect(await verifyEntities("k", [])).toBeNull();
    const bad = fetchStub([[/generateContent$/, () => new Response("quota", { status: 429 })]]);
    expect(await verifyEntities("k", [{ term: "X Y", context: "" }], bad.fetch)).toBeNull();
    expect(await verifyEntities("k", [{ term: "X Y", context: "" }], async () => { throw new Error("offline"); })).toBeNull();
    expect(verifyPrompt([{ term: "A B", context: "" }])).toContain("只修正拼寫");
  });

  it("is quoted and billed as its own line (tokens + search queries) and lands in cost_events as entity_verification", () => {
    const base: QuoteInput = { audioDurationsMs: [3_600_000], mode: "editorial", byoai: false, depth: "standard", chartDensity: "balanced", useSlides: false, slidePages: 0, slideImages: 0, photoCount: 0, secondary: "gemini", host: false, writer: "gemini" };
    const q = quote(base);
    const line = q.lines.find((l) => l.item === "verify")!;
    expect(line.estimateMicros).toBeGreaterThan(0);
    expect(line.capMicros).toBeGreaterThanOrEqual(line.estimateMicros);
    expect(quote({ ...base, architect: false }).lines.some((l) => l.item === "verify")).toBe(false);
    const usage = { model: "gemini-4-hydrogen", inputTokens: 1320, outputTokens: 200, searchQueries: 2 };
    expect(verifyCostMicros(usage)).toBe(Math.round(1320 * 1.5 + 200 * 7.5 + 2 * GROUNDING_QUERY_MICROS));
    const r = finalize({ sonioxDurationsMs: [60_000], hosted: false, claude: [], verify: usage }, 50_000_000);
    expect(r.lines.find((l) => l.item === "verify")!.amountMicros).toBe(verifyCostMicros(usage));
  });
});
