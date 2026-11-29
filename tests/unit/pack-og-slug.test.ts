import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { buildPackEntries, buildPackPrompt } from "../../worker/lib/pack/byoai";
import { zipStream, safeZipPath } from "../../worker/lib/pack/zip";
import { reconcile } from "../../worker/lib/crossref/reconcile";
import { MockSTTProvider } from "../../worker/lib/stt/mock";
import { DEFAULT_JOB_OPTIONS } from "../../shared/types";
import { suggestSlug, validateSlug } from "../../shared/slug";
import { layoutOgCard, wrapText } from "../../shared/og";
import { safeFilename, kindForFilename, formatBytes } from "../../shared/files";
import { PNG_1x1, streamOf } from "../fixtures/builders";

async function bytesOf(s: ReadableStream<Uint8Array>) {
  return new Uint8Array(await new Response(s).arrayBuffer());
}

describe("BYOAI pack", () => {
  it("zips transcripts, report, prompt, slides and photos", async () => {
    const src = { uploadId: "u", filename: "a.wav", mimeType: "audio/wav", sizeBytes: 3, durationMs: 240_000, open: async () => streamOf(new Uint8Array(3)) };
    const o = { languageHints: [], terms: [], speakers: [], topic: "" };
    const p = new MockSTTProvider("primary");
    const s = new MockSTTProvider("secondary");
    const primary = await p.collect(await p.submit(src, o));
    const secondary = await s.collect(await s.submit(src, o));
    const names = new Map([["1", "方方"]]);
    const input = {
      mode: "editorial" as const,
      options: DEFAULT_JOB_OPTIONS,
      context: { title: "讀書會", speakers: "1=方方", terms: "Cloudflare", notes: "" },
      primary,
      secondary,
      report: reconcile(primary, secondary, { terms: [], speakerNames: names }),
      speakerNames: names,
      slidesMarkdown: "# 簡報\n\n## 第 1 頁",
      slideImages: [{ path: "slides/page-01.png", open: async () => streamOf(PNG_1x1) }],
      photos: [{ path: "photos/photo-01.png", open: async () => streamOf(PNG_1x1) }, { path: "photos/photo-01.png", open: async () => streamOf(PNG_1x1) }],
      createdAt: new Date("2026-11-29T00:00:00Z"),
    };
    const files = unzipSync(await bytesOf(zipStream(buildPackEntries(input))));
    expect(Object.keys(files).sort()).toEqual(
      ["README.txt", "PROMPT.md", "discrepancy-report.json", "discrepancy-report.md", "metadata.json", "photos/photo-01-2.png", "photos/photo-01.png", "slides/page-01.png", "slides/slides.md", "transcript-primary-compact.txt", "transcript-primary.md", "transcript-secondary.md"].sort(),
    );
    expect(strFromU8(files["PROMPT.md"]!)).toContain("<inkspool-meta>");
    expect(strFromU8(files["transcript-primary.md"]!)).toContain("方方");
    expect(files["photos/photo-01.png"]).toEqual(PNG_1x1);
    expect(JSON.parse(strFromU8(files["metadata.json"]!)).engines.primary).toContain("mock-primary");
    expect(buildPackPrompt(input)).toContain("講者對應：1=方方");
  });
  it("sanitises archive paths", () => {
    expect(safeZipPath("../../etc/passwd")).toBe("etc/passwd");
    expect(safeZipPath("/abs/a:b?.txt")).toBe("abs/a_b_.txt");
  });
});

describe("slugs", () => {
  it("validates Title-Case short links", () => {
    expect(validateSlug("Tech-Book-Club-1129")).toEqual({ ok: true, slug: "Tech-Book-Club-1129" });
    for (const bad of ["ab", "-abc", "abc-", "a--b", "has space", "中文網址", "api", "x".repeat(65), "a/b"]) expect(validateSlug(bad).ok, bad).toBe(false);
  });
  it("suggests slugs from titles", () => {
    const d = new Date("2026-11-29T00:00:00Z");
    expect(suggestSlug("tech book club 第三次", d)).toBe("Tech-Book-Club-1129");
    expect(suggestSlug("共振會議", d)).toBe("Record-1129");
    expect(suggestSlug("共振會議", d, "x7k2")).toBe("Record-1129-x7k2");
  });
});

describe("OG card layout", () => {
  const measure = (t: string, font: string) => [...t].length * Number(/(\d+)px/.exec(font)![1]);
  it("wraps CJK, respects kinsoku and truncates with an ellipsis", () => {
    const lines = wrapText("把錄音與簡報，壓成值得分享的精美紀錄。", 10 * 40, "600 40px x", measure, 3);
    expect(lines.every((l) => !"，。".includes(l[0]!))).toBe(true);
    const long = wrapText("一".repeat(200), 400, "600 40px x", measure, 2);
    expect(long).toHaveLength(2);
    expect(long[1]!.endsWith("…")).toBe(true);
  });
  it("shrinks the title to fit three lines", () => {
    const l = layoutOgCard({ title: "讀書會規劃會議：網站搬家、三月主題與錄音整理分工", subtitle: "定了網站，逐字稿是否公開還沒決定", dateLabel: "2026-11-28", siteLabel: "墨軸 Inkspool" }, measure);
    expect(l.titleFontSize).toBeLessThanOrEqual(64);
    expect(l.lines.filter((x) => x.font.includes(`${l.titleFontSize}px`)).length).toBeLessThanOrEqual(3);
  });
});

describe("file helpers", () => {
  it("strips paths and control characters from names", () => {
    expect(safeFilename("../../etc/passwd")).toBe("passwd");
    expect(safeFilename("C:\\Users\\me\\會議 <1>.m4a")).toBe("會議 1.m4a");
    expect(safeFilename("...")).toBe("file");
    expect(kindForFilename("deck.PPTX")).toBe("slides");
    expect(kindForFilename("x.exe")).toBeNull();
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
