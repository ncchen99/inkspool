import { describe, expect, it } from "vitest";
import { planGeneration, quote, SECTIONED_THRESHOLD_TOKENS, designOutputEstimate, DESIGN_SYSTEM_MAX_TOKENS, SECTION_RENDER_MAX_TOKENS, type QuoteInput } from "../../shared/pricing";
import { groupBlueprintSections, sectionBlueprint, sliceTranscript, planSections } from "../../worker/lib/generation/plan";
import { blueprintChapters, runQa } from "../../worker/lib/generation/qa";
import { buildSectionContent, fallbackSectionHtml, parseDesignSystem, parseSection, sharedSectionBlock } from "../../worker/lib/generation/sections";
import type { Transcript } from "../../worker/lib/stt/types";

const base = { mode: "editorial" as const, depth: "standard" as const, chartDensity: "balanced" as const, writer: "gemini" as const, byoai: false };

/** a blueprint with one chapter every `every` minutes over `minutes` */
function blueprint(minutes: number, every: number): string {
  const lines = ["## 類型與語氣", "podcast", "## 講者對照表", "- 講者1：主持人", "## 標題與一句話摘要", "長訪談", "## 三十秒版本", "- 重點", "## 章節計畫"];
  for (let t = 0, k = 1; t < minutes; t += every, k++) lines.push(`### 第 ${k} 章談的事｜${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}:00–${Math.floor(Math.min(minutes, t + every) / 60)}:${String(Math.min(minutes, t + every) % 60).padStart(2, "0")}:00`, `- 要點：第 ${k} 章的事實`);
  lines.push("## 類型專屬段落", "- 名詞：解釋", "## 沒把握", "- 0:10:00 人名");
  return lines.join("\n");
}

describe("Phase 24B planGeneration (one source of truth for quote and pipeline)", () => {
  it("≤ 24k estimated design output stays single; above it switches to sectioned", () => {
    expect(designOutputEstimate("editorial", "standard", "balanced", 40)).toBe(SECTIONED_THRESHOLD_TOKENS);
    expect(planGeneration({ ...base, minutes: 20 }).path).toBe("single");
    expect(planGeneration({ ...base, minutes: 40 }).path).toBe("single");
    const p = planGeneration({ ...base, minutes: 88 });
    expect(p.path).toBe("sectioned");
    expect(p.sections).toBeGreaterThanOrEqual(6);
    expect(planGeneration({ ...base, depth: "detailed", minutes: 30 }).path).toBe("sectioned");
    expect(planGeneration({ ...base, depth: "detailed", minutes: 24 }).path).toBe("single");
  });

  it("HARNESS_SECTIONED=0, no writer, no architect, transcript mode and BYOAI all force single", () => {
    expect(planGeneration({ ...base, minutes: 90, sectioned: false }).path).toBe("single");
    expect(planGeneration({ ...base, minutes: 90, writer: "none" }).path).toBe("single");
    expect(planGeneration({ ...base, minutes: 90, architect: false }).path).toBe("single");
    expect(planGeneration({ ...base, minutes: 90, mode: "transcript" }).path).toBe("single");
    expect(planGeneration({ ...base, minutes: 90, byoai: true }).path).toBe("single");
  });

  it("quote() uses the plan: short recordings unchanged, long ones priced as design system + N sections + repair allowance", () => {
    const q = (minutes: number, sectioned?: boolean): ReturnType<typeof quote> =>
      quote({ audioDurationsMs: [minutes * 60_000], mode: "editorial", byoai: false, depth: "standard", chartDensity: "balanced", useSlides: false, slidePages: 0, slideImages: 0, photoCount: 4, secondary: "gemini", host: false, writer: "gemini", sectioned } satisfies QuoteInput);
    expect(q(20).plan?.path).toBe("single");
    expect(q(20).capMicros).toBe(q(20, false).capMicros);
    const long = q(88);
    expect(long.plan?.path).toBe("sectioned");
    const single = q(88, false);
    expect(single.plan?.path).toBe("single");
    const claude = (x: typeof long) => x.lines.find((l) => l.item === "claude")!;
    expect(claude(long).detail).toContain(`${long.plan!.sections} 段排版`);
    // Phase 24D: priced from the real run (the single-pass estimate itself under-counts long designs)
    expect(long.estimateMicros / single.estimateMicros).toBeLessThan(1.5);
    expect(long.estimateMicros).toBeLessThanOrEqual(long.capMicros);
    // the cap covers the design system + every section at its max + the 2-repair allowance
    expect(long.claude!.maxTokens).toBe(DESIGN_SYSTEM_MAX_TOKENS + (long.plan!.sections + 2) * SECTION_RENDER_MAX_TOKENS);
    expect(long.lines.find((l) => l.item === "writer")!.label).toContain("分");
  });
});

describe("Phase 24B groupBlueprintSections", () => {
  it("groups chapters into 8–15 minute sections, never splits a chapter, covers 0..end", () => {
    const chapters = blueprintChapters(blueprint(88, 6));
    const secs = groupBlueprintSections(chapters, 88 * 60);
    expect(secs.length).toBeGreaterThanOrEqual(5);
    expect(secs.flatMap((s) => s.chapters)).toEqual(chapters);
    expect(secs[0]!.startS).toBe(0);
    expect(secs.at(-1)!.endS).toBe(88 * 60);
    for (const s of secs.slice(0, -1)) {
      const len = s.chapters.reduce((a, c) => a + (c.endS - c.startS), 0);
      expect(len).toBeGreaterThanOrEqual(8 * 60);
      expect(len).toBeLessThanOrEqual(15 * 60);
    }
    expect(secs.map((s) => s.index)).toEqual(secs.map((_, i) => i));
  });

  it("an over-long chapter stays whole; a short tail merges into the previous section; one group → single", () => {
    const long = blueprintChapters(blueprint(60, 25));
    const secs = groupBlueprintSections(long, 3600);
    expect(secs.flatMap((s) => s.chapters)).toEqual(long);
    expect(secs.every((s) => s.chapters.length >= 1)).toBe(true);
    const tail = groupBlueprintSections(blueprintChapters(blueprint(32, 10).replace(/### 第 4 章[\s\S]*?(?=## 類型)/, "### 第 4 章談的事｜0:30:00–0:32:00\n- 要點：尾巴\n")), 32 * 60);
    expect(tail.at(-1)!.chapters.map((c) => c.title)).toContain("第 4 章談的事");
    expect(planSections(blueprint(10, 5), 600)).toEqual([]);
  });

  it("a section writer gets the global summary, only its chapters, and only its transcript window", () => {
    const bp = blueprint(60, 6);
    const secs = groupBlueprintSections(blueprintChapters(bp), 3600);
    const text = sectionBlueprint(bp, secs, 1);
    expect(text).toContain("講者對照表");
    expect(text).toContain("← 這一段");
    for (const c of secs[1]!.chapters) expect(text).toContain(`### ${c.title}`);
    expect(text).not.toContain(`### ${secs[0]!.chapters[0]!.title}`);
    expect(text).not.toContain("類型專屬段落");
    expect(sectionBlueprint(bp, secs, secs.length - 1)).toContain("類型專屬段落");
    const t: Transcript = { engine: "mock-primary", model: "m", durationMs: 3_600_000, usage: { kind: "audio_ms", durationMs: 3_600_000 }, warnings: [], segments: Array.from({ length: 60 }, (_, m) => ({ startMs: m * 60_000, endMs: m * 60_000 + 50_000, speaker: "1", text: `第 ${m} 分鐘` })) };
    const sl = sliceTranscript(t, secs[1]!);
    const lo = secs[1]!.chapters[0]!.startS - 30;
    expect(sl.segments.every((s) => s.endMs / 1000 >= lo)).toBe(true);
    expect(sl.segments.length).toBeLessThan(25);
  });
});

describe("Phase 24B prompt caching, parsing and fallback", () => {
  const secs = groupBlueprintSections(blueprintChapters(blueprint(60, 6)), 3600);
  const shared = sharedSectionBlock({ style: ":root{--accent:#b00}", layout: { mood: "broadsheet", components: ["pull"] } }, secs);

  it("the shared design-system block is first, byte-identical across sections, and carries the cache breakpoint", () => {
    const a = buildSectionContent({ index: 0, total: secs.length, shared, brief: "第 1 段", images: [], maxTokens: 10_000 });
    const b = buildSectionContent({ index: 3, total: secs.length, shared, brief: "第 4 段", images: [], repairNotes: "修", maxTokens: 10_000 });
    expect(a[0]).toEqual(b[0]);
    expect(a[0]).toMatchObject({ type: "text", cache_control: { type: "ephemeral" } });
    expect(a.slice(1).some((x) => "cache_control" in x)).toBe(false);
    expect(b.map((x) => (x.type === "text" ? x.text : "")).join("")).toContain("修");
  });

  it("parses the design system and a section (closing a cut-off one)", () => {
    const ds = parseDesignSystem('<inkspool-meta>{"title":"長訪談","summary":"s","tags":["a"]}</inkspool-meta><inkspool-style>:root{}</inkspool-style><inkspool-layout>{"mood":"nocturne","charts":{"1":2}}</inkspool-layout><article class="ink-record" data-mood="nocturne"><h1>長訪談</h1><section class="tldr"></section></article>');
    expect(ds.meta.title).toBe("長訪談");
    expect(ds.layout.charts).toEqual({ "1": 2 });
    expect(ds.header.startsWith('<article class="ink-record" data-mood="nocturne">')).toBe(true);
    expect(ds.header).not.toContain("</article>");
    expect(parseSection("<inkspool-section><h2>一</h2><p>文</p></inkspool-section>", false)).toBe("<h2>一</h2><p>文</p>");
    expect(parseSection("<inkspool-section><h2>一</h2><p>文字寫到一半<sp", true)).toBe("<h2>一</h2><p>文字寫到一半");
    expect(() => parseSection("<inkspool-section><h2>一</h2>", false)).toThrow();
  });

  it("the deterministic fallback renders every chapter (manuscript prose, else blueprint notes) and passes QA", () => {
    const chs = secs[1]!.chapters;
    const ms = `## ${chs[0]!.title}\n\n這一章的完整文字，講者說明了整件事情的來龍去脈與數字。\n\n## 沒把握的地方\n- 0:10:00 人名`;
    const html = fallbackSectionHtml(chs, ms);
    for (const c of chs) expect(html).toContain(c.title);
    expect(html).toContain("來龍去脈");
    expect(html).toContain("沒把握的地方");
    expect(html).toContain('<p class="ink-kicker">');
    const q = runQa({ article: html, style: "", chapters: chs, durationMs: 3_600_000, assetIds: [], photoIds: [] });
    expect(q.hard).toEqual([]);
  });
});

describe("Phase 24D calibration against the real 68-minute Naval run (2026-12-04)", () => {
  it("the sectioned quote's model lines land within ±10 % of the measured spend, under the cap", () => {
    // the run used Phase 24D routing (Opus blueprint, Opus sections): pin it, the token estimates are what's calibrated
    const q = quote({ audioDurationsMs: [67.9 * 60_000], mode: "editorial", byoai: false, depth: "standard", chartDensity: "balanced", useSlides: false, slidePages: 0, slideImages: 0, photoCount: 8, secondary: "gemini", host: false, writer: "gemini", craftLevel: "crafted", architect: true, sectioned: true, blueprintProvider: "claude", sectionModel: "claude-opus-5-5" });
    expect(q.plan?.path).toBe("sectioned");
    // measured: blueprint US$1.3802, verify US$0.0092, 6 Gemini 4 Neon sections US$0.7168, design system + 6 renders US$1.6073
    const measured = { architect: 1.3802, verify: 0.0092, writer: 0.7168, claude: 1.6073 };
    const est = Object.keys(measured).reduce((a, k) => a + q.lines.find((l) => l.item === k)!.estimateMicros / 1e6, 0);
    const cap = Object.keys(measured).reduce((a, k) => a + q.lines.find((l) => l.item === k)!.capMicros / 1e6, 0);
    const actual = Object.values(measured).reduce((a, b) => a + b, 0);
    expect(Math.abs(est - actual) / actual).toBeLessThan(0.1);
    expect(cap).toBeGreaterThan(actual * 1.5);
    for (const k of ["writer", "claude"] as const) expect(q.lines.find((l) => l.item === k)!.capMicros / 1e6).toBeGreaterThan(measured[k]);
  });
});

