import { describe, expect, it } from "vitest";
import { blueprintWindows, planGeneration, quote, BLUEPRINT_WINDOW_OVERLAP_MS, type QuoteInput } from "../../shared/pricing";
import { assembleBlueprint, assembleChapters, parseBlueprintReduce, parseBlueprintWindow, parseRelabels, type WindowNotes } from "../../worker/lib/generation/blueprintMap";
import { planSections } from "../../worker/lib/generation/plan";
import { blueprintChapters } from "../../worker/lib/generation/qa";

const MIN = 60_000;
const base = { mode: "editorial" as const, depth: "standard" as const, chartDensity: "balanced" as const, writer: "gemini" as const, byoai: false };

describe("Phase 24C blueprint windows", () => {
  it("30-minute windows with a 60 s overlap cover 0..duration", () => {
    const w = blueprintWindows(150 * MIN);
    expect(w).toHaveLength(5);
    expect(w[0]).toEqual([0, 30 * MIN]);
    expect(w[1]).toEqual([29 * MIN, 60 * MIN]);
    expect(w.at(-1)![1]).toBe(150 * MIN);
    for (let i = 1; i < w.length; i++) {
      expect(w[i]![0]).toBe(w[i - 1]![1] - BLUEPRINT_WINDOW_OVERLAP_MS);
      expect(w[i]![0]).toBeLessThan(w[i - 1]![1]);
    }
  });

  it("a short tail merges into the previous window; short recordings are one window", () => {
    const w = blueprintWindows(62 * MIN);
    expect(w).toEqual([
      [0, 30 * MIN],
      [29 * MIN, 62 * MIN],
    ]);
    expect(blueprintWindows(20 * MIN)).toEqual([[0, 20 * MIN]]);
    expect(blueprintWindows(70 * MIN)).toHaveLength(3);
  });

  it("planGeneration: sectioned-blueprint above ~110 min standard / ~80 min detailed; the kill switch forces single", () => {
    expect(planGeneration({ ...base, minutes: 110 }).path).toBe("sectioned");
    const long = planGeneration({ ...base, minutes: 150 });
    expect(long.path).toBe("sectioned-blueprint");
    expect(long.windows).toBe(5);
    expect(planGeneration({ ...base, depth: "detailed", minutes: 80 }).path).toBe("sectioned");
    expect(planGeneration({ ...base, depth: "detailed", minutes: 85 }).path).toBe("sectioned-blueprint");
    expect(planGeneration({ ...base, minutes: 150, sectioned: false }).path).toBe("single");
    expect(planGeneration({ ...base, minutes: 150, architect: false }).path).toBe("single");
  });

  it("quote(): the blueprint line is the sum of the window calls plus one reduce", () => {
    const q = (minutes: number, sectioned?: boolean) =>
      quote({ audioDurationsMs: [minutes * MIN], mode: "editorial", byoai: false, depth: "standard", chartDensity: "balanced", useSlides: false, slidePages: 0, slideImages: 0, photoCount: 4, secondary: "gemini", host: false, writer: "gemini", sectioned } satisfies QuoteInput);
    const long = q(150);
    expect(long.plan?.path).toBe("sectioned-blueprint");
    const a = long.lines.find((l) => l.item === "architect")!;
    expect(a.label).toContain("分 5 段");
    expect(a.capMicros).toBeGreaterThanOrEqual(a.estimateMicros);
    // windows re-send a little overlap and the reduce reads the notes again: within +25 % of one big call
    const single = q(150, false).lines.find((l) => l.item === "architect")!;
    expect(a.estimateMicros / single.estimateMicros).toBeLessThan(1.25);
    expect(q(100).lines.find((l) => l.item === "architect")!.label).not.toContain("段");
  });
});

const w0: WindowNotes = {
  index: 0,
  startMs: 0,
  endMs: 30 * MIN,
  text: ["## 講者", "- 講者1｜方方｜錨點：「開始吧」（0:00:05）", "- 講者2｜念誠｜錨點：「好」（0:00:09）", "## 章節", "### 網站搬家｜0:00:00–0:24:00", "- 要點：搬到 Cloudflare（念誠，0:03:10）", "### 產品路線圖｜0:24:00–0:30:00", "- 要點：三月先做測試版（方方，0:25:00）", "- 引句：「先上線再說」（講者2，0:29:30）", "## 沒把握", "- 0:12:00 人名"].join("\n"),
};
const w1: WindowNotes = {
  index: 1,
  startMs: 29 * MIN,
  endMs: 60 * MIN,
  text: ["## 講者", "- 講者2｜方方｜錨點：「接著說」（0:31:00）", "## 章節", "### 產品路線圖（續）｜0:29:00–0:38:00", "- 引句：「先上線再說」（講者2，0:29:30）", "- 要點：四月開放邀請（講者2，0:33:00）", "### 讀書會選書｜0:38:00–0:60:00", "- 要點：五月讀《原子習慣》（講者1，0:41:00）"].join("\n"),
};

describe("Phase 24C assembly (code-side reduce)", () => {
  it("drops seam duplicates inside the 60 s overlap and merges a chapter cut by the window boundary", () => {
    const ch = assembleChapters([w0, w1], new Map());
    expect(ch.map((c) => c.title)).toEqual(["網站搬家", "產品路線圖", "讀書會選書"]);
    const road = ch[1]!;
    expect([road.startS, road.endS]).toEqual([24 * 60, 38 * 60]);
    expect(road.notes.match(/先上線再說/g)).toHaveLength(1);
    expect(road.notes).toContain("四月開放邀請");
  });

  it("applies the reduce's per-window label corrections (a swap does not chain)", () => {
    const relabels = parseRelabels("## 標籤對照\n- w1｜講者2 → 講者1\n- w1｜講者1 → 講者2");
    expect(relabels.get(1)?.get("講者2")).toBe("講者1");
    const ch = assembleChapters([w0, w1], relabels);
    const books = ch.find((c) => c.title === "讀書會選書")!;
    expect(books.notes).toContain("（講者2，0:41:00）");
    expect(ch[1]!.notes).toContain("（講者1，0:33:00）");
  });

  it("a failed window still gets a chapter for its range, so every window is represented", () => {
    const w2: WindowNotes = { index: 2, startMs: 59 * MIN, endMs: 90 * MIN, text: "" };
    const bp = assembleBlueprint([w0, w1, w2], null, "讀書會");
    expect(bp.uncoveredWindows).toEqual([]);
    expect(bp.chapters.at(-1)!.title).toContain("的討論");
    expect(bp.chapters.at(-1)!.endS).toBe(90 * 60);
  });

  it("the assembled blueprint has the single-call format the rest of the pipeline reads", () => {
    const reduce = parseBlueprintReduce("<blueprint_reduce>## 類型與語氣\nmeeting\n## 講者對照表\n- 講者1：全程｜方方\n- 講者2：全程｜念誠\n## 標籤對照\n無\n## 標題與一句話摘要\n讀書會規劃\n## 三十秒版本\n- 搬家、路線圖、選書\n## 待查證名詞\nPaul Bukitism | context: YC\n## 視覺計畫\n- 圖表：時間軸</blueprint_reduce>");
    const bp = assembleBlueprint([w0, w1], reduce, "讀書會");
    for (const h of ["## 類型與語氣", "## 講者對照表", "## 標題與一句話摘要", "## 三十秒版本", "## 章節計畫", "## 沒把握", "## 待查證名詞", "## 視覺計畫"]) expect(bp.text).toContain(h);
    expect(bp.text).toContain("讀書會規劃");
    expect(bp.text).not.toContain("標籤對照");
    expect(blueprintChapters(bp.text)).toHaveLength(3);
    expect(planSections(bp.text, 3600).length).toBeGreaterThanOrEqual(2);
    // without a reduce answer: speakers from the windows, title from the job
    const det = assembleBlueprint([w0, w1], null, "讀書會");
    expect(det.text).toContain("講者1｜方方");
    expect(det.text).toMatch(/## 標題與一句話摘要\n讀書會/);
  });

  it("parsers reject a window without chapters and a reduce without the speaker map", () => {
    expect(() => parseBlueprintWindow("<blueprint_window>## 講者\n- 講者1｜方方</blueprint_window>")).toThrow();
    expect(parseBlueprintWindow(`<blueprint_window>${w1.text}</blueprint_window>`)).toContain("讀書會選書");
    expect(() => parseBlueprintReduce("<blueprint_reduce>## 三十秒版本\n- x</blueprint_reduce>")).toThrow();
  });
});
