import { describe, expect, it } from "vitest";
import { MOODS, RECORD_BASE_CSS, FONT_STYLESHEET, artDirectionWarnings, moodCss } from "../../worker/lib/generation/recordCss";
import { buildStandaloneHtml, buildToc, insertToc } from "../../worker/lib/generation/standalone";
import { SYSTEM_PROMPT, buildUserText } from "../../worker/lib/generation/prompt";
import { buildDesignUserText, buildWriterUserText } from "../../worker/lib/generation/hybrid";
import { BLUEPRINT_SYSTEM, buildBlueprintUserText } from "../../worker/lib/generation/blueprint";
import { ART_DIRECTION, GENRE_GUIDE } from "../../worker/lib/generation/genre";
import { PHOTO_CAPTION_RULES, SPEAKER_MAP_RULES } from "../../worker/lib/generation/roster";
import { englishNumbersToDigits, numbersIn } from "../../worker/lib/crossref/normalize";
import { reconcile } from "../../worker/lib/crossref/reconcile";
import { DEFAULT_JOB_OPTIONS } from "../../shared/types";
import type { GenerationInput } from "../../worker/lib/generation/types";

function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

describe("mood presets (bolder, source-driven art direction)", () => {
  it("every preset passes WCAG AA for text in light and dark", () => {
    for (const [name, m] of Object.entries(MOODS)) {
      for (const mode of ["light", "dark"] as const) {
        const t = m[mode];
        for (const fg of ["--ink", "--muted", "--vermilion-ink", "--cobalt"]) {
          for (const bg of ["--paper", "--surface"]) {
            const r = contrast(t[fg]!, t[bg]!);
            expect(r, `${name} ${mode} ${fg} on ${bg} = ${r.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  it("presets differ in shape, not just colour, and never outrank the record's own :root overrides", () => {
    const shapes = new Set(Object.values(MOODS).map((m) => JSON.stringify(m.shape)));
    expect(shapes.size).toBe(Object.keys(MOODS).length);
    const css = moodCss();
    expect(css).toContain(':where(:root:has(.ink-record[data-mood="nocturne"]))');
    expect(RECORD_BASE_CSS).toContain(":where(:root){--measure:");
    expect(css).not.toMatch(/(^|\})\s*:root\s*\{/);
  });

  it("Chinese serif is Noto Serif TC (LXGW WenKai drew 為 as 爲)", () => {
    expect(RECORD_BASE_CSS).not.toContain("LXGW");
    expect(FONT_STYLESHEET).toContain("Noto+Serif+TC");
    expect(SYSTEM_PROMPT).not.toContain("LXGW");
  });

  it("flags a record that skipped art direction", () => {
    expect(artDirectionWarnings("", '<article class="ink-record">')).toEqual(["no data-mood preset", "no stated direction comment", "no token overrides"]);
    expect(artDirectionWarnings("/* direction: late night; colors: #8A4520←wood table */ :root{--paper:#EEE}", '<article class="ink-record" data-mood="nocturne">')).toEqual([]);
    expect(ART_DIRECTION).toContain("data-mood");
    expect(ART_DIRECTION).toMatch(/只用一個強調色/);
  });
});

describe("generated table of contents", () => {
  const chapters = Array.from({ length: 6 }, (_, i) => `<h2 id="c${i}">第 ${i + 1} 章 <em>x</em></h2><span class="ts">0:${String(i * 10).padStart(2, "0")}:00–0:${String(i * 10 + 9).padStart(2, "0")}:59</span><p>…</p>`).join("");
  const article = `<article class="ink-record"><h1>標題</h1><p class="meta">2026-07-02</p>${chapters}</article>`;

  it("lists chapters with their start times under the title block", () => {
    const toc = buildToc(article);
    expect(toc).toContain('<a href="#c0"><span class="ts">0:00:00</span><span>第 1 章 x</span></a>');
    expect(toc).toContain("章節（6）");
    const out = insertToc(article, toc);
    expect(out.indexOf("ink-toc")).toBeGreaterThan(out.indexOf('class="meta"'));
    expect(out.indexOf("ink-toc")).toBeLessThan(out.indexOf('id="c0"'));
  });

  it("short records get no TOC, and the editor can turn it off", () => {
    expect(buildToc('<article class="ink-record"><h1>t</h1><h2 id="a">A</h2><h2 id="b">B</h2></article>')).toBe("");
    expect(buildStandaloneHtml({ title: "t", description: "", lang: "zh-Hant", articleHtml: article })).toContain('class="ink-toc');
    expect(buildStandaloneHtml({ title: "t", description: "", lang: "zh-Hant", articleHtml: article, toc: false })).not.toContain('class="ink-toc');
  });
});

describe("prompts: speakers, captions, structure, charts", () => {
  const input = {
    mode: "editorial",
    options: DEFAULT_JOB_OPTIONS,
    context: { title: "Naval Podcast", speakers: "Naval、Garry Tan、Daniel Francis", terms: "", notes: "" },
    primary: { engine: "soniox", model: "x", segments: [{ startMs: 0, endMs: 1000, speaker: "1", text: "hi" }], durationMs: 60_000, usage: { kind: "audio_ms", durationMs: 60_000 }, warnings: [] },
    secondary: null,
    report: { agreement: null, counts: { high: 0, medium: 0, low: 0 }, items: [], glossary: [] },
    speakerNames: new Map(),
    slidesText: null,
    images: [{ id: "photo1", kind: "photo", label: "Podcast 錄影現場的影片畫面，約 0:13:55", mime: "image/jpeg", base64: "" }],
    model: "claude-opus-5-5",
    maxTokens: 1000,
  } as unknown as GenerationInput;

  it("context.speakers reaches the writer, the designer and the Claude-only prompt", () => {
    expect(buildWriterUserText(input)).toContain("與會者名單（使用者提供，以這個寫法為準）：Naval、Garry Tan、Daniel Francis");
    expect(buildBlueprintUserText(input)).toContain("與會者名單（使用者提供，以這個寫法為準）：Naval、Garry Tan、Daniel Francis");
    expect(buildDesignUserText({ ...input, manuscript: "# t" }, "# 版型")).toContain("與會者名單（使用者提供，以這個寫法為準）：Naval、Garry Tan、Daniel Francis");
    const claudeOnly = buildUserText({ options: { mode: "editorial", depth: "standard", chartDensity: "balanced", language: "zh-TW", useSlides: false, hasPhotos: true, hasSecondary: false }, context: input.context, speakerMap: new Map(), primaryCompact: "", secondaryCompact: null, reportMarkdown: "", slidesText: null, assets: [], durationLabel: "1 分鐘" });
    expect(claudeOnly).toContain("Naval、Garry Tan、Daniel Francis");
  });

  it("speaker attribution is resolved per time window in the blueprint; the designer follows it", () => {
    expect(BLUEPRINT_SYSTEM).toContain(SPEAKER_MAP_RULES);
    expect(SYSTEM_PROMPT).toContain(SPEAKER_MAP_RULES);
    const design = buildDesignUserText({ ...input, blueprint: "## 章節計畫", manuscript: "# t" }, "# 版型");
    expect(design).toContain("講者名字照藍圖的「講者對照表」");
    expect(design).toContain("不要出現總編輯、藍圖、撰稿人、紀錄稿、排版時、設計師");
  });

  it("photo captions follow the photo's own timestamp and never guess identities", () => {
    expect(SYSTEM_PROMPT).toContain(PHOTO_CAPTION_RULES);
    expect(BLUEPRINT_SYSTEM).toContain(PHOTO_CAPTION_RULES);
    expect(buildBlueprintUserText(input)).toContain("photo1：Podcast 錄影現場的影片畫面，約 0:13:55");
    expect(PHOTO_CAPTION_RULES).toContain("單人近景");
  });

  it("podcasts are chaptered chronologically with time ranges; charts keep one variable per axis", () => {
    expect(GENRE_GUIDE).toMatch(/訪談／Podcast[\s\S]*章節照時間順序走/);
    expect(GENRE_GUIDE).toContain("引句先寫中文意思，英文原句放在下一行");
    expect(SYSTEM_PROMPT).toContain('每個 h2 前面放時間眉標 <p class="ink-kicker"><span class="ts">起–迄</span></p>');
    expect(SYSTEM_PROMPT).toContain("一個軸只放一種變數");
    expect(SYSTEM_PROMPT).toContain("最多約 6 項");
  });
});

describe("cross-check: number words", () => {
  it("1 vs one is not a discrepancy", () => {
    expect(englishNumbersToDigits("except One person, three months")).toBe("except 1 person, 3 months");
    expect(numbersIn("one")).toEqual(numbersIn("1"));
    const seg = (text: string) => ({ startMs: 0, endMs: 5000, speaker: "1", text });
    const t = (text: string) => ({ engine: "x", model: "x", segments: [seg(text)], durationMs: 5000, usage: { kind: "audio_ms" as const, durationMs: 5000 }, warnings: [] });
    const r = reconcile(t("We're all drinking except 1 person who is sober.") as never, t("We're all drinking except one person who is sober.") as never, { terms: [], speakerNames: new Map() });
    expect(r.counts.high).toBe(0);
  });
});
