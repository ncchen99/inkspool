import { describe, expect, it } from "vitest";
import { applyBlockOps, assignBlockIds, getBlockHtml, listBlocks, PatchError } from "../../worker/lib/editor/blocks";
import { ContentError, articleText, inlineAssetsForEdit, normaliseEditedArticle } from "../../worker/lib/editor/content";
import { MockReviser, RevisionError, buildRevisionMessages, estimateRevision, toOps } from "../../worker/lib/editor/reviser";
import { bridgeScript, withBridge } from "../../worker/lib/editor/bridge";
import { claudeCostMicros } from "../../shared/pricing";

let n = 0;
const ids = () => `b-${String(++n).padStart(8, "a").replace(/[01lo]/g, "a")}`;

const ARTICLE = `<article class="ink-record">
<h1>讀書會</h1>
<section class="tldr"><div><h3>聊了</h3></div></section>
<h2 id="s1">網站</h2>
<p>念誠三月十五號前做測試版。</p>
<figure><svg viewBox="0 0 10 10"><rect width="5" height="5"/></svg><figcaption>票數</figcaption></figure>
<section><h2>主題</h2><p>三月讀《原子習慣》。</p><div class="diagram"><svg viewBox="0 0 1 1"></svg></div></section>
<script>document.querySelector('h1')</script>
</article>`;

describe("block ids", () => {
  it("assigns ids to top-level and section children, marks visual widgets atomic, is idempotent", () => {
    n = 0;
    const out = assignBlockIds(ARTICLE, ids);
    const blocks = listBlocks(out);
    expect(blocks.map((b) => b.tag)).toEqual(["h1", "section", "div", "h2", "p", "figure", "section", "h2", "p", "div"]);
    expect(blocks.filter((b) => b.atomic).map((b) => b.tag)).toEqual(["figure", "div"]);
    expect(out).not.toMatch(/<script data-block-id/);
    expect(assignBlockIds(out, ids)).toBe(out);
    // top-level sections are containers: their children (e.g. TL;DR columns) are editable blocks too
    expect(blocks.find((b) => b.tag === "section")!.atomic).toBe(false);
  });

  it("repairs duplicate or malformed ids", () => {
    n = 100;
    const dup = `<article class="ink-record"><p data-block-id="b-aaaaaaaa">a</p><p data-block-id="b-aaaaaaaa">b</p><p data-block-id="evil">c</p></article>`;
    const out = assignBlockIds(dup, ids);
    const got = listBlocks(out).map((b) => b.id);
    expect(new Set(got).size).toBe(3);
    expect(got.every((id) => /^b-[a-z2-9]{8}$/.test(id))).toBe(true);
  });
});

describe("surgical block patches", () => {
  n = 200;
  const base = assignBlockIds(ARTICLE, ids);
  const [h1, , , p] = listBlocks(base);

  it("replaces one block, keeping its id and every other byte", () => {
    const out = applyBlockOps(base, [{ op: "replace_block", id: p!.id, html: "<p>念誠三月十五號前做好測試版，貼到群組。</p>" }]);
    expect(getBlockHtml(out, p!.id)).toBe(`<p data-block-id="${p!.id}">念誠三月十五號前做好測試版，貼到群組。</p>`);
    expect(out.replace(getBlockHtml(out, p!.id)!, "")).toBe(base.replace(getBlockHtml(base, p!.id)!, ""));
  });
  it("inserts, deletes and moves blocks", () => {
    let out = applyBlockOps(base, [{ op: "insert_after", id: h1!.id, html: "<p>會後補充</p>" }]);
    expect(listBlocks(out)[1]!.tag).toBe("p");
    expect(listBlocks(out)[1]!.id).toMatch(/^b-/);
    out = applyBlockOps(out, [{ op: "delete_block", id: p!.id }]);
    expect(getBlockHtml(out, p!.id)).toBeNull();
    const moved = applyBlockOps(base, [{ op: "move_block", id: p!.id, direction: "up" }]);
    const order = listBlocks(moved).map((b) => b.id);
    expect(order.indexOf(p!.id)).toBeLessThan(order.indexOf(listBlocks(base)[2]!.id));
  });
  it("rejects unknown ids without partial application", () => {
    expect(() => applyBlockOps(base, [{ op: "delete_block", id: p!.id }, { op: "delete_block", id: "b-zzzzzzzz" }])).toThrow(PatchError);
  });
});

describe("edited content normalisation", () => {
  n = 300;
  const base = assignBlockIds(ARTICLE, ids);
  it("strips editor attributes, restores asset placeholders, keeps SVG, drops injected handlers", () => {
    const edited = base
      .replace('<article class="ink-record"', '<article class="ink-record" contenteditable="true" spellcheck="true"')
      .replace("<h1", '<h1 data-ink-anchor="x" onclick="alert(1)"')
      .replace("</article>", '<p>寫著 contenteditable 這個字也沒關係</p><img src="data:image/png;base64,AAAA" data-asset-id="p1" alt="白板"><img src="x" onerror="steal()"><iframe src="https://evil.example"></iframe></article>');
    const out = normaliseEditedArticle(edited, new Set(["p1"]));
    expect(out).not.toMatch(/contenteditable="|spellcheck|data-ink-|onclick|onerror|iframe/);
    expect(out).toContain("寫著 contenteditable 這個字也沒關係");
    expect(out).toContain('src="{{asset:p1}}"');
    expect(out).toContain("<svg");
    expect(out).toContain("<rect");
  });
  it("rejects documents without exactly one record root", () => {
    expect(() => normaliseEditedArticle("<p>no root here at all</p>", new Set())).toThrow(ContentError);
    expect(() => normaliseEditedArticle(`${base}${base}`, new Set())).toThrow(ContentError);
  });
  it("inlines assets for editing with ids preserved and extracts text", () => {
    const html = inlineAssetsForEdit('<article class="ink-record"><img src="{{asset:p1}}" alt="a"><img src="{{asset:gone}}"></article>', { p1: "data:image/png;base64,AA" });
    expect(html).toContain('src="data:image/png;base64,AA" data-asset-id="p1"');
    expect(html).not.toContain("gone");
    expect(articleText('<p>a &amp; b</p><script>x()</script><svg><text>t</text></svg>')).toBe("a & b");
  });
});

describe("AI reviser", () => {
  n = 400;
  const base = assignBlockIds(ARTICLE, ids);
  const target = listBlocks(base)[3]!.id;
  const req = { scope: "block" as const, instruction: "精簡這段文字", article: base, targetBlockId: target, selectedText: "念誠", transcript: "[0:00:58]念誠：可以，我三月十五號前弄好。", history: [], model: "claude-opus-5-5", title: "讀書會" };

  it("enforces scope and validates the structured output", () => {
    expect(toOps({ summary: "精簡了", operations: [{ op: "replace_block", id: target, html: "<p>x</p>", direction: null }], document_html: null }, req).ops).toHaveLength(1);
    expect(() => toOps({ summary: "x", operations: [{ op: "replace_block", id: listBlocks(base)[0]!.id, html: "<p>x</p>", direction: null }], document_html: null }, req)).toThrow("選取範圍以外");
    expect(() => toOps({ summary: "x", operations: [{ op: "delete_block", id: "b-nonexist", html: null, direction: null }], document_html: null }, { ...req, scope: "document" })).toThrow("不存在");
    expect(() => toOps({ summary: "x", operations: [], document_html: null }, req)).toThrow(RevisionError);
    expect(() => toOps({ nope: true }, req)).toThrow("格式不正確");
    expect(toOps({ summary: "重排", operations: [], document_html: "<article class=\"ink-record\"><p>x</p></article>" }, { ...req, scope: "document" }).documentHtml).toContain("ink-record");
  });

  it("puts the transcript in a cached block and fences data from instructions", () => {
    const msgs = buildRevisionMessages(req);
    const content = msgs[0]!.content as { type: string; text: string; cache_control?: unknown }[];
    // 1-hour TTL: editing sessions have gaps longer than the default 5 minutes (Phase 16 token audit)
    expect(content[0]!.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(content[0]!.text).toContain("<transcript>");
    expect(content[1]!.text).toContain(`data-block-id="${target}"`);
    expect(content[1]!.text).not.toContain("<h1");
    expect(content[2]!.text).toContain("精簡這段文字");
  });

  it("estimates cost with prompt caching cheaper on follow-up turns", () => {
    const e = estimateRevision({ ...req, transcript: "字".repeat(40_000) });
    expect(e.cachedEstimateMicros).toBeLessThan(e.estimateMicros);
    expect(e.capMicros).toBeGreaterThan(e.estimateMicros);
    const doc = estimateRevision({ ...req, scope: "document", transcript: "字".repeat(40_000) });
    expect(doc.capMicros).toBeGreaterThan(e.capMicros);
    // cache reads cost 5% of input on Opus 5.5
    expect(claudeCostMicros({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 100_000 }, "claude-opus-5-5")).toBe(20_000);
    expect(claudeCostMicros({ input_tokens: 100_000, output_tokens: 0 }, "claude-opus-5-5")).toBe(400_000);
  });

  it("mock reviser makes scoped, visible edits and reports cache usage", async () => {
    const m = new MockReviser();
    const b = await m.revise(req);
    expect(b.ops).toEqual([expect.objectContaining({ op: "replace_block", id: target })]);
    expect(b.usage[0]!.usage.cache_creation_input_tokens).toBeGreaterThan(0);
    const follow = await m.revise({ ...req, history: [{ role: "user", content: "x" }] });
    expect(follow.usage[0]!.usage.cache_read_input_tokens).toBeGreaterThan(0);
    const d = await m.revise({ ...req, scope: "document", targetBlockId: null, instruction: "補上會後補充：力文寫了十幾張卡" });
    expect(d.ops[0]!.op).toBe("insert_after");
    const applied = applyBlockOps(base, d.ops);
    expect(applied).toContain("會後補充（不在錄音裡）");
  });
});

describe("editor bridge", () => {
  it("pins postMessage to the app origin and verifies the sender", () => {
    const s = bridgeScript("https://inkspool.app");
    expect(s).toContain('var APP = "https://inkspool.app"');
    expect(s).toContain("e.source !== window.parent || e.origin !== APP");
    expect(s).toContain("window.parent.postMessage(msg, APP)");
    expect(withBridge("<html><body><p>x</p></body></html>", "https://a.b")).toMatch(/<script>[\s\S]*<\/script><\/body>/);
    expect(bridgeScript('"</script><script>alert(1)//')).not.toContain('"</script><script>alert(1)//"');
  });
});
