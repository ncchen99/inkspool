import { describe, expect, it } from "vitest";
import { modeInstruction, outputLanguage } from "../../worker/lib/generation/prompt";

describe("output language follows the UI, unless the note line names one (Phase 21)", () => {
  it("maps the Studio's language and always lets the user's note override it", () => {
    expect(outputLanguage("zh-TW")).toMatch(/^台灣繁體中文/);
    expect(outputLanguage("en")).toMatch(/^English/);
    expect(outputLanguage("auto")).toMatch(/^跟錄音的主要語言一致/);
    for (const l of ["zh-TW", "en", "auto"] as const) expect(outputLanguage(l)).toContain("以提醒為準");
    expect(outputLanguage("zh-TW")).toContain("「輸出英文」「照原語言」");
  });
  it("the design prompt carries the same line", () => {
    const m = modeInstruction({ mode: "editorial", depth: "standard", chartDensity: "balanced", language: "en", useSlides: false, hasPhotos: false, hasSecondary: true });
    expect(m).toContain(`- 輸出語言：${outputLanguage("en")}`);
  });
});
