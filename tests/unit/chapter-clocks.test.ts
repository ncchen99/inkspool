import { describe, expect, it } from "vitest";
import { BLUEPRINT_SYSTEM, blueprintTailGap, normalizeChapterClocks } from "../../worker/lib/generation/blueprint";
import { planSections } from "../../worker/lib/generation/plan";

const MIN = 60_000;
// Phase 26 lecture, attempt 1: 75 minutes written as h:mm, so every chapter fell in the first 2 minutes
const hmmBlueprint = [
  "## 章節計畫",
  "### 開場與來賓介紹｜0:00–0:08",
  "- 要點：主持人介紹來賓（Mia，0:01:10）",
  "### 從哈爾濱到蒙特婁｜0:08–0:21",
  "### 第一份工作｜0:21–0:34",
  "### 設計與工程｜0:34–0:48",
  "### 爵士樂團的比喻｜0:48–1:02",
  "### 結尾｜1:02–1:15",
  "## 沒把握",
].join("\n");

describe("normalizeChapterClocks (Phase 26)", () => {
  it("rewrites two-part ranges as H:MM:SS when only the h:mm reading fits the recording", () => {
    expect(planSections(hmmBlueprint, 75.2 * 60)).toEqual([]);
    const { text, rewritten } = normalizeChapterClocks(hmmBlueprint, 75.2 * MIN);
    expect(rewritten).toBe(6);
    expect(text).toContain("### 開場與來賓介紹｜0:00:00–0:08:00");
    expect(text).toContain("### 結尾｜1:02:00–1:15:00");
    // bullets keep their own timestamps
    expect(text).toContain("（Mia，0:01:10）");
    expect(blueprintTailGap(text, 75.2 * MIN)).toBeLessThan(60);
    expect(planSections(text, 75.2 * 60).length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the dash style the model used", () => {
    const { text } = normalizeChapterClocks("### 甲｜0:00 - 0:30\n### 乙｜0:30-1:05", 66 * MIN);
    expect(text).toBe("### 甲｜0:00:00 - 0:30:00\n### 乙｜0:30:00-1:05:00");
  });

  it("leaves m:ss ranges that already fit the recording alone", () => {
    const mss = "### 甲｜0:00–12:30\n### 乙｜12:30–25:40";
    expect(normalizeChapterClocks(mss, 26 * MIN)).toEqual({ text: mss, rewritten: 0 });
  });

  it("leaves H:MM:SS and mixed blueprints alone", () => {
    const full = "### 甲｜0:00:00–0:40:00\n### 乙｜0:40:00–1:15:00";
    expect(normalizeChapterClocks(full, 75 * MIN).rewritten).toBe(0);
    const mixed = "### 甲｜0:00–0:40\n### 乙｜0:40:00–1:15:00";
    expect(normalizeChapterClocks(mixed, 75 * MIN).rewritten).toBe(0);
  });

  it("does not guess when the h:mm reading does not fit either", () => {
    // ends at 3:10 read as h:mm (3 h 10 min) for a 75-minute recording: no rewrite
    const off = "### 甲｜0:00–1:30\n### 乙｜1:30–3:10";
    expect(normalizeChapterClocks(off, 75 * MIN).rewritten).toBe(0);
    // short recordings are left to the parser
    expect(normalizeChapterClocks("### 甲｜0:00–0:04", 5 * MIN).rewritten).toBe(0);
    expect(normalizeChapterClocks("no chapters here", 75 * MIN).rewritten).toBe(0);
  });

  it("the prompt asks for H:MM:SS chapter ranges", () => {
    expect(BLUEPRINT_SYSTEM).toMatch(/一律寫 時:分:秒/);
  });
});
