import { describe, expect, it } from "vitest";
import { betterOf, blueprintChapters, insertFallbacks, proseCoverage, repairNotes, runQa, tagBalance, type QaInput } from "../../worker/lib/generation/qa";

const BLUEPRINT = ["## 章節計畫", "### 網站要不要搬家｜0:00–4:00", "- 要點：搬到 Cloudflare（念誠，0:01:10）", "### 三月和四月要聊什麼｜4:00–8:00", "- 要點：三月讀《原子習慣》（方方，0:05:00）", "### 錄音整理交給誰｜8:00–12:00", "- 要點：念誠負責整理（念誠，0:09:30）", "## 沒把握", "- 0:03:00 人名"].join("\n");
const PROSE = [
  "念誠提議把讀書會網站從舊主機搬到 Cloudflare，理由是每個月可以省下一筆固定的主機費用，而且部署比較快。",
  "方方說三月想讀原子習慣，四月再看大家的進度決定要不要換成另一本談專注力的書。",
  "最後大家同意錄音交給墨軸整理，念誠負責確認講者名字和章節是不是正確。",
];
const section = (t: string, title: string, body: string) => `<p class="ink-kicker"><span class="ts">${t}</span></p><h2>${title}</h2><p>${body}</p>`;
const CLEAN = `<article class="ink-record"><h1>讀書會</h1>${section("0:00–4:00", "網站要不要搬家", PROSE[0]!)}${section("4:00–8:00", "三月和四月要聊什麼", PROSE[1]!)}<svg viewBox="0 0 10 10"><title>發言比例</title><rect width="4" height="4"/></svg>${section("8:00–12:00", "錄音整理交給誰", PROSE[2]!)}</article>`;
const base = (over: Partial<QaInput> = {}): QaInput => ({ article: CLEAN, style: ":root{--accent:#b00}", stopReason: "end_turn", blueprint: BLUEPRINT, manuscript: PROSE.join("\n\n"), durationMs: 12 * 60_000, assetIds: ["p1"], photoIds: [], ...over });

describe("Phase 24A deterministic QA gate", () => {
  it("parses the blueprint's chapter plan with notes", () => {
    const ch = blueprintChapters(BLUEPRINT);
    expect(ch.map((c) => [c.title, c.startS, c.endS])).toEqual([["網站要不要搬家", 0, 240], ["三月和四月要聊什麼", 240, 480], ["錄音整理交給誰", 480, 720]]);
    expect(ch[0]!.notes).toContain("Cloudflare");
  });

  it("a clean article passes with zero hard defects", () => {
    const q = runQa(base());
    expect(q.hard).toEqual([]);
    expect(q.stats.matched).toBe(3);
    expect(q.stats.proseCoverage).toBeGreaterThan(0.95);
  });

  it("a truncated answer (stop_reason max_tokens) is a hard defect and asks for a tighter answer", () => {
    const q = runQa(base({ stopReason: "max_tokens" }));
    expect(q.hard.map((d) => d.code)).toContain("truncated");
    expect(repairNotes(q)).toContain("</article>");
  });

  it("a missing blueprint chapter is hard; order drift is soft", () => {
    const missing = runQa(base({ article: CLEAN.replace(/<p class="ink-kicker"><span class="ts">8:00–12:00[\s\S]*?<\/h2>/, "") }));
    const d = missing.hard.find((x) => x.code === "chapter_missing");
    expect(d?.chapter?.title).toBe("錄音整理交給誰");
    const swapped = `<article class="ink-record">${section("4:00–8:00", "三月和四月要聊什麼", PROSE[1]!)}${section("0:00–4:00", "網站要不要搬家", PROSE[0]!)}${section("8:00–12:00", "錄音整理交給誰", PROSE[2]!)}</article>`;
    const drift = runQa(base({ article: swapped }));
    expect(drift.hard).toEqual([]);
    expect(drift.soft.map((x) => x.code)).toContain("chapter_order");
  });

  it("an unclosed <svg> is hard; missing viewBox / title are soft", () => {
    const broken = runQa(base({ article: CLEAN.replace("</svg>", "") }));
    expect(broken.hard.map((d) => d.code)).toContain("svg_unclosed");
    const plain = runQa(base({ article: CLEAN.replace(' viewBox="0 0 10 10"', "").replace("<title>發言比例</title>", "") }));
    expect(plain.hard).toEqual([]);
    expect(plain.soft.map((d) => d.code)).toEqual(expect.arrayContaining(["svg_no_viewbox", "svg_no_title"]));
    expect(tagBalance("<div><p>a</div>").imbalance).toBeGreaterThan(0);
  });

  it("strips unknown {{asset:p99}} images without a repair, keeps known ones", () => {
    const art = CLEAN.replace("</article>", '<figure><img src="{{asset:p99}}" alt="x"></figure><figure><img src="{{asset:p1}}" alt="y"><figcaption>y</figcaption></figure></article>');
    const q = runQa(base({ article: art, photoIds: ["p1"] }));
    expect(q.article).not.toContain("p99");
    expect(q.article).toContain("{{asset:p1}}");
    expect(q.hard).toEqual([]);
    expect(q.soft.map((d) => d.code)).toContain("asset_unknown");
  });

  it("low prose coverage (< 70%) is hard, 70–85% soft", () => {
    const thin = CLEAN.replace(PROSE[1]!, "略").replace(PROSE[2]!, "略");
    expect(runQa(base({ article: thin })).hard.map((d) => d.code)).toContain("prose_low");
    expect(proseCoverage(PROSE.join("\n"), CLEAN)).toBeGreaterThan(0.95);
  });

  it("timestamps after the end of the recording are hard", () => {
    const q = runQa(base({ article: CLEAN.replace("8:00–12:00", "8:00–58:00") }));
    expect(q.hard.map((d) => d.code)).toContain("timestamp_past_end");
  });

  it("fallback sections render missing chapters plainly in blueprint order; betterOf prefers fewer hard defects", () => {
    const ch = blueprintChapters(BLUEPRINT);
    const without = CLEAN.replace(/<p class="ink-kicker"><span class="ts">4:00–8:00[\s\S]*?<\/h2><p>[\s\S]*?<\/p>/, "");
    const out = insertFallbacks(without, [ch[1]!], null);
    expect(out.indexOf("三月和四月要聊什麼")).toBeGreaterThan(out.indexOf("網站要不要搬家"));
    expect(out.indexOf("三月和四月要聊什麼")).toBeLessThan(out.indexOf("錄音整理交給誰"));
    expect(out).toContain("《原子習慣》");
    expect(runQa(base({ article: out, manuscript: null })).hard).toEqual([]);
    const a = { qa: runQa(base({ stopReason: "max_tokens" })), n: 1 };
    const b = { qa: runQa(base()), n: 2 };
    expect(betterOf(a, b).n).toBe(2);
    expect(betterOf(b, a).n).toBe(2);
  });
});

describe("Phase 24D fixes from the real 68-minute run", () => {
  it("the sanitizer keeps an SVG's <title> (text only, escaped) and still drops the document <title>", async () => {
    const { sanitizeHtml } = await import("../../worker/lib/generation/sanitize");
    const out = sanitizeHtml('<title>doc</title><svg viewBox="0 0 10 10"><title>發言 <b>比例</b> &amp; <img src=x onerror=alert(1)></title><rect width="4" height="4"/></svg><p>a</p>');
    expect(out).toContain("<title>發言 比例 &amp; </title>");
    expect(out).not.toContain("doc");
    expect(out).not.toMatch(/onerror|<img|<b>/);
    expect(out.match(/<title>/g)).toHaveLength(1);
  });

  it("a section's tail gap is measured to the section's end, not the end of the recording", () => {
    const art = `<article class="ink-record">${section("0:00:00–0:04:00", "網站要不要搬家", PROSE[0]!)}${section("0:04:00–0:08:00", "三月和四月要聊什麼", PROSE[1]!)}</article>`;
    const chapters = blueprintChapters(BLUEPRINT).slice(0, 2);
    expect(runQa({ ...base({ article: art, manuscript: null }), chapters, durationMs: 60 * 60_000 }).soft.map((d) => d.code)).toContain("timestamp_tail_gap");
    expect(runQa({ ...base({ article: art, manuscript: null }), chapters, durationMs: 60 * 60_000, tailEndMs: 8 * 60_000 }).soft.map((d) => d.code)).not.toContain("timestamp_tail_gap");
  });

  it("kicker times are always H:MM:SS so every section's kickers look the same", () => {
    const html = insertFallbacks(CLEAN.replace(/<p class="ink-kicker"><span class="ts">4:00–8:00[\s\S]*?<\/h2><p>[\s\S]*?<\/p>/, ""), [blueprintChapters(BLUEPRINT)[1]!], null);
    expect(html).toContain('<span class="ts">0:04:00–0:08:00</span>');
  });
});
