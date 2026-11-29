import { describe, expect, it } from "vitest";
import { reconcile, reportToMarkdown } from "../../worker/lib/crossref/reconcile";
import { alignSemiGlobal, diff } from "../../worker/lib/crossref/diff";
import { numeralsToDigits, numbersIn, parseChineseNumber, toUnits } from "../../worker/lib/crossref/normalize";
import { MockSTTProvider } from "../../worker/lib/stt/mock";
import type { AudioSource, Transcript } from "../../worker/lib/stt/types";

const src: AudioSource = {
  uploadId: "u1",
  filename: "a.wav",
  mimeType: "audio/wav",
  sizeBytes: 10,
  durationMs: 240_000,
  open: async () => new ReadableStream({ start: (c) => (c.enqueue(new Uint8Array([1, 2, 3])), c.close()) }),
};
const opts = { languageHints: ["zh", "en"], terms: [], speakers: [], topic: "" };

async function fixturePair(): Promise<[Transcript, Transcript]> {
  const p = new MockSTTProvider("primary");
  const s = new MockSTTProvider("secondary");
  const hp = await p.submit(src, opts);
  const hs = await s.submit(src, opts);
  return [await p.collect(hp), await s.collect(hs)];
}

describe("normalize", () => {
  it("splits CJK per character and Latin per word, ignoring punctuation", () => {
    expect(toUnits("我用 Cloudflare Workers，很好！", 0).map((u) => u.norm)).toEqual(["我", "用", "cloudflare", "workers", "很", "好"]);
  });
  it("parses Chinese numerals", () => {
    expect(parseChineseNumber("十五")).toBe(15);
    expect(parseChineseNumber("一百五十")).toBe(150);
    expect(parseChineseNumber("三千零二")).toBe(3002);
    expect(parseChineseNumber("兩萬三千")).toBe(23000);
    expect(numeralsToDigits("三月十五號")).toBe("3月15號");
    expect(numeralsToDigits("一起去")).toBe("一起去");
    expect(numbersIn("三月十五號")).toEqual(["3", "15"]);
  });
});

describe("diff", () => {
  it("produces equal and replace hunks", () => {
    const ops = diff([..."abcdef"], [..."abXdef"], (a, b) => a === b);
    expect(ops.map((o) => o.op)).toEqual(["equal", "replace", "equal"]);
    expect(ops[1]!.a).toEqual(["c"]);
    expect(ops[1]!.b).toEqual(["X"]);
  });
  it("aligns a segment to a substring of the window with free primary edges", () => {
    const al = alignSemiGlobal([..."xxabcyy"], [..."abc"], (a, b) => a === b);
    expect(al.ops).toEqual([{ op: "equal", a: ["a", "b", "c"], b: ["a", "b", "c"] }]);
    expect(al.head.join("")).toBe("xx");
    expect(al.tail.join("")).toBe("yy");
  });
  it("prefers one contiguous match over a repeated earlier phrase", () => {
    // window: "...不到一美元。不到一美元那比..." / segment: "不到一美元那比"
    const al = alignSemiGlobal([..."成本不到一美元不到一美元那比我"], [..."不到一美元那比"], (a, b) => a === b);
    expect(al.ops).toHaveLength(1);
    expect(al.head.join("")).toBe("成本不到一美元");
  });
  it("reports internal gaps and substitutions", () => {
    const al = alignSemiGlobal([..."三月十五號前弄好"], [..."三月五號前弄好"], (a, b) => a === b);
    expect(al.ops.map((o) => o.op)).toEqual(["equal", "replace", "equal"]);
    expect(al.ops[1]!.a.join("")).toBe("十");
  });
});

describe("reconcile", () => {
  it("finds the planted discrepancies in the fixture and ranks them", async () => {
    const [p, s] = await fixturePair();
    const names = new Map([["1", "方方"], ["2", "念誠"]]);
    const r = reconcile(p, s, { terms: ["Cloudflare", "Soniox", "Wendy", "念誠"], speakerNames: names });
    const found = r.items.map((d) => `${d.category}:${d.primary}→${d.secondary}`);
    expect(r.agreement).toBeGreaterThan(0.9);
    expect(found.some((f) => f.startsWith("number:") && f.includes("十五") && f.includes("五"))).toBe(true);
    expect(found.some((f) => f.includes("七") && f.includes("十"))).toBe(true);
    expect(found.some((f) => f.includes("誠") && f.includes("成"))).toBe(true);
    expect(found.some((f) => f.includes("Soniox") && f.includes("Sonics"))).toBe(true);
    expect(found.some((f) => f.includes("Wendy"))).toBe(true);
    expect(r.items.some((d) => d.category === "omission" || d.primary.includes("隨興"))).toBe(true);
    expect(r.counts.high).toBeGreaterThanOrEqual(4);
    const md = reportToMarkdown(r, names);
    expect(md).toContain("雙引擎交叉比對報告");
    expect(md).toContain("Sonics");
  });

  it("does not flag numeral-format-only differences", async () => {
    const [p] = await fixturePair();
    const s: Transcript = { ...p, engine: "mock-secondary", tokens: undefined, segments: p.segments.map((x) => ({ ...x, text: x.text.replace("十五號", "15號").replace("一百五十元", "150元") })) };
    const r = reconcile(p, s, { terms: [], speakerNames: new Map() });
    expect(r.items.filter((d) => d.category === "number")).toHaveLength(0);
  });

  it("reports when no secondary engine ran", async () => {
    const [p] = await fixturePair();
    const r = reconcile(p, null, { terms: ["Cloudflare"], speakerNames: new Map() });
    expect(r.agreement).toBeNull();
    expect(r.skippedReason).toContain("沒有設定對照");
    expect(r.glossary[0]).toEqual({ term: "Cloudflare", primaryCount: 2, secondaryCount: 0 });
  });

  it("flags long stretches the secondary engine missed", async () => {
    const [p, s] = await fixturePair();
    const cut: Transcript = { ...s, segments: s.segments.filter((x) => x.startMs < 60_000 || x.startMs > 140_000) };
    const r = reconcile(p, cut, { terms: [], speakerNames: new Map() });
    expect(r.items.some((d) => d.category === "uncovered")).toBe(true);
  });
});
