import { describe, expect, it } from "vitest";
import { ART_DIRECTION, GENRE_GUIDE, genreHintLine, guessGenre } from "../../worker/lib/generation/genre";
import { SYSTEM_PROMPT, buildUserText, modeInstruction } from "../../worker/lib/generation/prompt";
import { BLUEPRINT_SYSTEM } from "../../worker/lib/generation/blueprint";
import { normaliseMeta } from "../../worker/lib/generation/parse";

type Seg = { speaker: string | null; text: string; startMs: number; endMs: number };
function turns(spec: [string, number, string][]): Seg[] {
  let t = 0;
  return spec.map(([speaker, sec, text]) => {
    const s = { speaker, text, startMs: t, endMs: t + sec * 1000 };
    t += sec * 1000;
    return s;
  });
}

describe("guessGenre", () => {
  it("a two-person conversation where the guest holds the floor reads as a podcast", () => {
    const segs = turns([
      ["1", 20, "Welcome back to the show. Our guest today needs no introduction."],
      ["2", 300, "I think the future belongs to people who can learn anything, and AI makes that easier."],
      ["1", 15, "How should a young person think about that?"],
      ["2", 280, "Read the originals, build things, and find leverage."],
    ]);
    const g = guessGenre({ title: "Naval on the future", segments: segs });
    expect(g.genre).toBe("podcast");
    expect(genreHintLine(g)).toContain("訪談");
  });

  it("deadlines, owners and many balanced speakers read as a meeting", () => {
    const segs = turns([
      ["1", 30, "這週的議程有三件事，網站上線要排期限。"],
      ["2", 25, "我負責測試，下週五前完成。"],
      ["3", 28, "預算要再確認，這個待辦我來追。"],
      ["4", 22, "那決議是三月十五號上線，owner 是阿哲。"],
      ["1", 20, "好，下次例會再看進度。"],
    ]);
    expect(guessGenre({ title: "產品週會", segments: segs }).genre).toBe("meeting");
  });

  it("one voice for almost the whole recording reads as a lecture", () => {
    const segs = turns([
      ["1", 1200, "各位同學，今天的主題是注意力機制。下一頁投影片是 Transformer 的架構。"],
      ["2", 20, "老師請問 QKV 是什麼？"],
    ]);
    expect(guessGenre({ segments: segs }).genre).toBe("lecture");
  });

  it("a book club title wins over generic signals", () => {
    const segs = turns([
      ["1", 60, "這本書的第三章我讀到一個很有意思的觀點。"],
      ["2", 50, "作者其實在反駁前一章。"],
      ["3", 55, "下次讀什麼？"],
    ]);
    expect(guessGenre({ title: "科技讀書會第三次聚會", segments: segs }).genre).toBe("bookclub");
  });

  it("weak signals leave the decision to the model instead of guessing", () => {
    const segs = turns([
      ["1", 30, "嗯，對啊。"],
      ["2", 30, "好喔。"],
    ]);
    const g = guessGenre({ segments: segs });
    expect(g.genre).toBeNull();
    expect(genreHintLine(g)).toContain("自己判斷");
  });
});

describe("genre- and tone-adaptive prompts", () => {
  it("both writers carry the genre guide; no forced empty decision boxes", () => {
    for (const p of [SYSTEM_PROMPT, BLUEPRINT_SYSTEM]) {
      expect(p).toContain(GENRE_GUIDE);
      expect(p).toContain("不要寫「無」");
    }
    expect(GENRE_GUIDE).toMatch(/訪談／Podcast[\s\S]*不要有進度、待辦、負責人/);
  });

  it("the designer sets a per-record art direction from tone and photo palette", () => {
    expect(SYSTEM_PROMPT).toContain(ART_DIRECTION);
    expect(ART_DIRECTION).toContain("prefers-color-scheme:dark");
    expect(ART_DIRECTION).toMatch(/4\.5:1/);
    expect(ART_DIRECTION).toMatch(/照片或簡報[\s\S]*取 2–3 個顏色/);
    expect(modeInstruction({ mode: "editorial", depth: "standard", chartDensity: "balanced", language: "auto", useSlides: false, hasPhotos: true, hasSecondary: true })).toContain("其他類型照類型專屬的段落走");
  });

  it("the user turn includes the genre prior", () => {
    const text = buildUserText({
      options: { mode: "editorial", depth: "standard", chartDensity: "balanced", language: "auto", useSlides: false, hasPhotos: false, hasSecondary: false },
      context: { title: "", speakers: "", terms: "", notes: "" },
      speakerMap: new Map(),
      primaryCompact: "[0:00:00] 1: hi",
      secondaryCompact: null,
      reportMarkdown: "",
      slidesText: null,
      assets: [],
      durationLabel: "1 分鐘",
      genreHint: "- 類型判斷：訪談",
    });
    expect(text).toContain("- 類型判斷：訪談");
  });

  it("meta accepts a genre and drops an invalid one", () => {
    expect(normaliseMeta({ title: "t", genre: "podcast" }).genre).toBe("podcast");
    expect(normaliseMeta({ title: "t", genre: "party" }).genre).toBeUndefined();
  });
});
