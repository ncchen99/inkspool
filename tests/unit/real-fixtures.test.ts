import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractPptx } from "../../worker/lib/assets/pptx";
import { extractPdfText } from "../../worker/lib/assets/pdf";
import { sniff } from "../../worker/lib/assets/magic";

const fx = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/pm/${name}`));

describe("PM audit fixtures (real files from scripts/make-fixtures.mjs + make-pptx.py)", () => {
  it("PPTX: every slide title, body text, speaker notes and the embedded picture", async () => {
    const deck = await extractPptx(fx("book-club-notes.pptx"));
    expect(deck.slides.map((s) => s.title)).toEqual(["讀書會營運報告", "網站搬家計畫", "出席人數成長", "下一步"]);
    expect(deck.slides[1]!.text).toContain("Cloudflare Workers");
    expect(deck.slides[1]!.notes).toContain("短網址會保留");
    expect(deck.slides[0]!.notes).toContain("原始音檔會刪除");
    expect(deck.slides[3]!.notes).toContain("週五截止");
    expect(deck.media).toHaveLength(1);
    expect(deck.media[0]!.mime).toBe("image/png");
    expect(deck.slides[2]!.images).toEqual([deck.media[0]!.path]);
    expect(deck.warnings).toEqual([]);
  });

  it("PDF: three pages of CJK text in page order", async () => {
    const pdf = await extractPdfText(fx("book-club-deck.pdf"));
    expect(pdf.totalPages).toBe(3);
    expect(pdf.pages[0]!.text).toContain("科技讀書會");
    expect(pdf.pages[1]!.text).toContain("34");
    expect(pdf.pages[2]!.text).toContain("逐字稿要不要公開");
    // Kangxi radicals from the PDF text layer are mapped back to unified Han; full-width punctuation kept
    expect(pdf.pages[0]!.text).toContain("三月主題：《原子習慣》");
    expect(pdf.pages.map((p) => p.text).join("")).not.toMatch(/[\u2E80-\u2FDF]/);
  });

  it("magic-byte sniffing recognises every fixture", () => {
    expect(sniff(fx("book-club-deck.pdf").slice(0, 64))).toMatch(/pdf/);
    expect(sniff(fx("book-club-notes.pptx").slice(0, 64))).toMatch(/zip|presentation/);
    expect(sniff(fx("photo-1.jpg").slice(0, 64))).toBe("image/jpeg");
  });
});

describe("mock generator slide digest", async () => {
  const { slideDigest } = await import("../../worker/lib/generation/mock");
  it("reads titles and speaker notes from the pipeline's deck markdown", () => {
    const md = "# deck.pptx\n\n## 第 1 頁：網站搬家計畫\n\n從舊主機搬到 Workers\n\n講者備註：短網址會保留\n\n## 第 2 頁\n\n六月出席 34 人\n";
    expect(slideDigest(md)).toEqual([
      { title: "網站搬家計畫", notes: "短網址會保留" },
      { title: "六月出席 34 人", notes: "" },
    ]);
    expect(slideDigest(null)).toEqual([]);
  });
});
