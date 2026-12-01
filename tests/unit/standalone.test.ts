import { describe, expect, it } from "vitest";
import { DEFAULT_OG_IMAGE, accentFromStyle, buildStandaloneHtml, buildToc, recordFavicon } from "../../worker/lib/generation/standalone";
import { MOODS, RECORD_BASE_CSS } from "../../worker/lib/generation/recordCss";
import { DESIGN_SYSTEM_PROMPT, SYSTEM_PROMPT } from "../../worker/lib/generation/prompt";
import { WRITING_PRINCIPLES } from "../../worker/lib/generation/hybrid";

const article = `<article class="ink-record"><h1>標題</h1><p class="meta">2026-07-02</p>${Array.from({ length: 5 }, (_, i) => `<p class="ink-kicker"><span class="ts">0:${String(i * 10).padStart(2, "0")}:00–0:${String(i * 10 + 9).padStart(2, "0")}:59</span></p><h2 id="c${i}">第 ${i + 1} 章</h2><p>…</p>`).join("")}</article>`;
const meta = (html: string, attr: string, key: string) => new RegExp(`<meta ${attr}="${key}" content="([^"]*)">`).exec(html)?.[1];

describe("every generated record: favicon + complete meta / OG / Twitter tags (Phase 15 §1)", () => {
  it("embeds a bespoke inline SVG favicon tinted with the record's accent", () => {
    const html = buildStandaloneHtml({ title: "t", description: "d", lang: "zh-Hant", articleHtml: article, extraCss: ":root{--vermilion:#8A4520}" });
    const href = /<link rel="icon" type="image\/svg\+xml" href="([^"]+)">/.exec(html)?.[1];
    expect(href).toMatch(/^data:image\/svg\+xml,/);
    expect(decodeURIComponent(href!.replace(/&amp;/g, "&"))).toContain('fill="#8A4520"');
    expect(accentFromStyle(":root{--paper:#fff;--vermilion: #A4522A}")).toBe("#A4522A");
    expect(decodeURIComponent(recordFavicon(null))).toContain("#D94B2B"); // Inkspool vermilion by default
    expect(decodeURIComponent(recordFavicon("red;</svg>"))).toContain("#D94B2B"); // never injects a non-hex value
  });

  it("always emits description, og:*, twitter:* and article:published_time, escaped", () => {
    const html = buildStandaloneHtml({ title: '讀書會 "第三次" <紀錄>', description: "三個 & 決定", lang: "zh-Hant", articleHtml: article, generatedAt: new Date("2026-12-02T08:00:00Z") });
    expect(meta(html, "name", "description")).toBe("三個 &amp; 決定");
    expect(meta(html, "property", "og:title")).toBe("讀書會 &quot;第三次&quot; &lt;紀錄&gt;");
    expect(meta(html, "property", "og:description")).toBe("三個 &amp; 決定");
    expect(meta(html, "property", "og:type")).toBe("article");
    expect(meta(html, "property", "og:image")).toBe(DEFAULT_OG_IMAGE);
    expect(meta(html, "property", "og:image:type")).toBe("image/png");
    expect(meta(html, "property", "og:image:width")).toBe("1200");
    expect(meta(html, "property", "og:image:height")).toBe("630");
    expect(meta(html, "name", "twitter:card")).toBe("summary_large_image");
    expect(meta(html, "name", "twitter:image")).toBe(DEFAULT_OG_IMAGE);
    expect(meta(html, "property", "article:published_time")).toBe("2026-12-02");
  });

  it("uses the record's own OG image and date when present", () => {
    const html = buildStandaloneHtml({ title: "t", description: "d", lang: "en", articleHtml: article, ogImageUrl: "https://inkspool.app/s/x/og.jpg", publishedDate: "2026-07-02" });
    expect(meta(html, "property", "og:image")).toBe("https://inkspool.app/s/x/og.jpg");
    expect(meta(html, "property", "og:image:type")).toBe("image/jpeg");
    expect(meta(html, "property", "article:published_time")).toBe("2026-07-02");
    expect(meta(html, "property", "og:locale")).toBe("en_US");
  });
});

describe("readability: kickers, accent subheadings, short paragraphs, TOC (Phase 15 §2)", () => {
  it("the TOC reads chapter times from the kicker above each h2", () => {
    const toc = buildToc(article);
    expect(toc).toContain('<a href="#c0"><span class="ts">0:00:00</span>');
    expect(toc).toContain('<a href="#c4"><span class="ts">0:40:00</span>');
  });
  it("TOC entries are escaped once (entities in headings are decoded first)", () => {
    const html = article.replace('<h2 id="c0">第 1 章</h2>', '<h2 id="c0">A &amp; B &lt;x&gt;</h2>');
    const toc = buildToc(html);
    expect(toc).toContain("<span>A &amp; B &lt;x&gt;</span>");
    expect(toc).not.toContain("&amp;amp;");
  });
  it("still finds the kicker after block ids are added to every paragraph", () => {
    const withIds = article.replace(/<p class="ink-kicker">/g, (_, i) => `<p class="ink-kicker" data-block-id="b${i}">`);
    expect(buildToc(withIds)).toContain('<a href="#c2"><span class="ts">0:20:00</span>');
  });
  it("base CSS styles the kicker and accent h3; the side TOC starts at 1280px with no scrollbar", () => {
    expect(RECORD_BASE_CSS).toContain(".ink-record .ink-kicker{");
    expect(RECORD_BASE_CSS).toMatch(/\.ink-record h3\{[^}]*color:var\(--vermilion-ink\)[^}]*border-left:3px solid var\(--vermilion\)/);
    expect(RECORD_BASE_CSS).toContain("@media (min-width:1280px)");
    expect(RECORD_BASE_CSS).not.toContain("min-width:1100px");
    expect(RECORD_BASE_CSS).toMatch(/\.ink-record \.ink-toc\{position:fixed[^}]*scrollbar-width:none[^}]*mask-image:linear-gradient/);
    expect(RECORD_BASE_CSS).toContain(".ink-toc::-webkit-scrollbar{display:none}");
  });
  it("Phase 17 layout: 760–800px prose column with .wide / .bleed breakouts", () => {
    expect(RECORD_BASE_CSS).toContain("--measure:780px;--wide:1000px");
    expect(RECORD_BASE_CSS).toContain(".ink-record>:not(.wide):not(.bleed),.ink-record>:is(section,header,main,footer)>:not(.wide):not(.bleed){max-width:clamp(760px,var(--measure),800px)");
    expect(RECORD_BASE_CSS).toContain(".ink-record{max-width:calc(var(--wide) + 2*var(--pad))");
    for (const m of Object.values(MOODS)) {
      const w = parseInt(m.shape["--measure"]!, 10);
      expect(w).toBeGreaterThanOrEqual(760);
      expect(w).toBeLessThanOrEqual(800);
    }
  });
  it("prompts let paragraphs breathe (no 160-char chopping), translate idiomatically and keep diagrams simple", () => {
    expect(SYSTEM_PROMPT).not.toContain("2–4 句");
    expect(WRITING_PRINCIPLES).not.toMatch(/80–160|2–4 句/);
    expect(WRITING_PRINCIPLES).toContain("150–280 字");
    expect(WRITING_PRINCIPLES).toContain("活在未來");
    expect(WRITING_PRINCIPLES).toContain("乘著 AGI 浪潮");
    expect(SYSTEM_PROMPT).toContain("一張圖只說明一個概念");
  });
  it("Design Director principles are in both design prompts (cached system prompt)", () => {
    for (const p of [SYSTEM_PROMPT, DESIGN_SYSTEM_PROMPT]) {
      expect(p).toContain("# 設計總監");
      expect(p).toContain("記憶點");
      expect(p).toContain('class="wide"');
    }
  });
});
