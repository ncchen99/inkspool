import { categoryLabel } from "../crossref/reconcile";
import { escapeHtml } from "../security/escape";
import { formatTimestamp, speakerName } from "../stt/segments";
import type { Segment } from "../stt/types";
import type { GenerationMeta } from "./parse";
import type { EditorialOutput, GenerationInput, HtmlGenerator, IndexOutput } from "./types";
import type { BlueprintOutput } from "./types";
import { GenerationError } from "./types";
import type { DesignSystemOutput, DesignSystemTask, SectionOutput, SectionTask } from "./sections";
import type { WindowNotes } from "./blueprintMap";

const DECIDED = /定了|就這樣|交給你|沒問題|我同意|這個好|可以，我/;
const OPEN = /待確認|還沒解決|不確定|要先問|再決定|下次/;
const TASK = /前弄好|負責|一週內|會問|會更新|貼連結/;

function sentences(text: string): string[] {
  return text.split(/(?<=[。？！?!])/).map((s) => s.trim()).filter((s) => s.length > 3);
}

function pick(segments: Segment[], re: RegExp, n: number): Segment[] {
  return segments.filter((s) => re.test(s.text)).slice(0, n);
}

/** Talk-time per speaker from real segment durations (grounded data for the one chart). */
function talkShare(segments: Segment[], names: Map<string, string>): { name: string; ms: number }[] {
  const by = new Map<string, number>();
  for (const s of segments) {
    const k = speakerName(s.speaker, names);
    by.set(k, (by.get(k) ?? 0) + Math.max(0, s.endMs - s.startMs));
  }
  return [...by].map(([name, ms]) => ({ name, ms })).sort((a, b) => b.ms - a.ms);
}

function barChart(rows: { name: string; ms: number }[]): string {
  const total = rows.reduce((a, r) => a + r.ms, 0) || 1;
  const h = 34 * rows.length + 16;
  const bars = rows
    .map((r, i) => {
      const w = Math.max(2, Math.round((r.ms / total) * 420));
      const pct = Math.round((r.ms / total) * 100);
      return `<g transform="translate(0 ${8 + i * 34})"><text x="0" y="17" font-size="14">${escapeHtml(r.name)}</text><rect x="96" y="4" width="${w}" height="18" rx="3" fill="${i === 0 ? "var(--vermilion)" : "var(--cobalt)"}"/><text x="${104 + w}" y="18" font-size="13" font-family="var(--mono)">${pct}%</text></g>`;
    })
    .join("");
  return `<figure><svg viewBox="0 0 600 ${h}" role="img" aria-label="各講者發言時間比例"><title>各講者發言時間比例</title>${bars}</svg><figcaption>各講者發言時間比例，依逐字稿的時間戳計算。</figcaption></figure>`;
}

/** Slide titles and speaker notes from the extracted deck markdown (grounded, so mock records show slide use). */
export function slideDigest(md: string | null): { title: string; notes: string }[] {
  if (!md) return [];
  const out: { title: string; notes: string }[] = [];
  for (const block of md.split(/^## /m).slice(1)) {
    const [head = "", ...rest] = block.split("\n");
    const body = rest.join("\n");
    const note = /講者備註：(.+)/.exec(body)?.[1]?.trim() ?? "";
    const firstLine = rest.map((l) => l.trim()).find((l) => l && !l.startsWith("講者備註") && !l.startsWith("#")) ?? "";
    const title = head.replace(/^第 \d+ 頁：?/, "").trim() || firstLine.slice(0, 30);
    if (title) out.push({ title, notes: note });
  }
  return out.slice(0, 12);
}

function quote(s: Segment, names: Map<string, string>): string {
  const first = sentences(s.text)[0] ?? s.text;
  return `<blockquote>${escapeHtml(first)}<footer><span class="who">${escapeHtml(speakerName(s.speaker, names))}</span>・<span class="ts">${formatTimestamp(s.startMs)}</span></footer></blockquote>`;
}

function li(s: Segment, names: Map<string, string>): string {
  return `<li>${escapeHtml(sentences(s.text)[0] ?? s.text)}（<span class="who">${escapeHtml(speakerName(s.speaker, names))}</span>，<span class="ts">${formatTimestamp(s.startMs)}</span>）</li>`;
}

export function mockMeta(input: GenerationInput): GenerationMeta {
  const title = input.context.title.trim() || "讀書會規劃會議：網站搬家、三月主題與錄音整理";
  return {
    title,
    summary: "討論讀書會網站搬到 Cloudflare、三月與四月的分享主題，以及錄音整理的分工。網站與主題已定，逐字稿是否公開還沒決定。",
    tags: ["讀書會", "會議記錄", "Cloudflare", "分工"],
    ogDescription: "網站搬到 Cloudflare、三月讀《原子習慣》、四月做 agent 實作分享，錄音整理交給念誠。",
    eventDate: input.context.eventDate ?? null,
    speakers: Object.fromEntries(input.speakerNames),
    chapters: input.primary.segments
      .filter((_, i) => i % 6 === 0)
      .map((s) => ({ start: formatTimestamp(s.startMs), title: (sentences(s.text)[0] ?? s.text).slice(0, 24) })),
  };
}

/**
 * Deterministic generator for INKSPOOL_MOCK_EXTERNAL=1. Produces a structurally faithful record
 * (TL;DR, topic chapters, quotes, grounded chart, decisions, open questions, uncertainty) from the
 * actual transcript and discrepancy report, so E2E tests exercise the same storage/hosting paths.
 */
/** Test-only call counts per job title (mock mode), so harness tests can prove a retry skips finished stages. */
export const mockCalls = new Map<string, number>();
/** Phase 25 test log: the model each mock call ran on, per "title|stage" (tiered routing checks) */
export const mockModels = new Map<string, string[]>();
export function countMockCall(input: { context: { title: string }; model?: string }, stage: string): void {
  const k = `${input.context.title}|${stage}`;
  mockCalls.set(k, (mockCalls.get(k) ?? 0) + 1);
  if (input.model) mockModels.set(k, [...(mockModels.get(k) ?? []), input.model]);
}
const failedOnce = new Set<string>();

/** Phase 24B test log: section render start/end order (warm-then-fan-out) per job title */
export const mockSectionLog: { title: string; index: number; event: "start" | "end"; repair: boolean }[] = [];
const hookIndex = (notes: string, hook: string): number[] => [...notes.matchAll(new RegExp(`\\[mock:${hook}:(\\d+)\\]`, "g"))].map((m) => Number(m[1]));

export class MockGenerator implements HtmlGenerator {
  readonly name = "mock";

  /** Deterministic stage-1 blueprint for INKSPOOL_MOCK_EXTERNAL=1 (same sections as the real one). */
  async blueprint(input: GenerationInput): Promise<BlueprintOutput> {
    countMockCall(input, "blueprint");
    // test hook (mock mode only): exercise the "no blueprint → Claude-only" fallback
    if (input.context.notes.includes("[mock:architect-fail]")) throw new GenerationError("mock architect failure", "api", false);
    const segs = input.primary.segments;
    const names = input.speakerNames;
    const third = Math.max(1, Math.ceil(segs.length / 3));
    const minutes = input.primary.durationMs / 60_000;
    const nCh = minutes > 30 ? Math.max(3, Math.round(minutes / 10)) : 3;
    const per = Math.max(1, Math.ceil(segs.length / nCh));
    const chapters = nCh === 3 ? [segs.slice(0, third), segs.slice(third, third * 2), segs.slice(third * 2)].filter((c) => c.length) : Array.from({ length: nCh }, (_, i) => segs.slice(i * per, (i + 1) * per)).filter((c) => c.length);
    const lines = ["## 類型與語氣", "meeting；務實；broadsheet", "## 講者對照表"];
    for (const sp of [...new Set(segs.map((x) => x.speaker))]) lines.push(`- 講者${sp ?? "?"}：全程｜${speakerName(sp, names)}｜錨點：（測試模式）`);
    lines.push("## 標題與一句話摘要", `${mockMeta(input).title}`, "## 三十秒版本", "- 聊了什麼：測試模式", "## 章節計畫");
    chapters.forEach((c, i) => {
      lines.push(`### 第 ${i + 1} 段｜${formatTimestamp(c[0]!.startMs)}–${formatTimestamp(c[c.length - 1]!.endMs)}`);
      for (const x of c.slice(0, 4)) lines.push(`- 要點：${x.text.slice(0, 60)}（${speakerName(x.speaker, names)}，${formatTimestamp(x.startMs)}）`);
    });
    lines.push("## 沒把握", ...input.report.items.filter((d) => d.severity === "high").slice(0, 6).map((d) => `- ${formatTimestamp(d.startMs)} 「${d.primary}」還是「${d.secondary}」？`));
    lines.push("## 視覺計畫", "- 圖表：發言時間比例長條圖，放第 2 段。");
    const text = lines.join("\n");
    const inputTokens = Math.round(segs.reduce((a2, x) => a2 + x.text.length, 0) * 2.2) + 3_500;
    return { text, usage: [{ model: input.model, usage: { input_tokens: inputTokens, output_tokens: Math.round(text.length / 2) + 800, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }] };
  }

  async blueprintWindow(input: GenerationInput, w: { index: number; total: number; startMs: number; endMs: number }): Promise<BlueprintOutput> {
    countMockCall(input, `blueprint-w${w.index}`);
    const notes = input.context.notes;
    const key = `${input.context.title}|${notes}|w${w.index}`;
    if (hookIndex(notes, "window-fail-once").includes(w.index) && !failedOnce.has(key)) {
      failedOnce.add(key);
      throw new GenerationError(`mock blueprint window ${w.index} 503`, "api", true);
    }
    const names = input.speakerNames;
    const segs = input.primary.segments;
    const lines = ["## 講者"];
    for (const sp of [...new Set(segs.map((x) => x.speaker))]) lines.push(`- 講者${sp ?? "?"}｜${speakerName(sp, names)}｜錨點：（測試模式）`);
    lines.push("## 章節");
    // one chapter per 10-minute bucket of the recording (absolute times, so overlapping windows agree)
    const buckets = new Map<number, typeof segs>();
    for (const x of segs) {
      const b = Math.floor(x.startMs / 600_000);
      if (!buckets.has(b)) buckets.set(b, []);
      buckets.get(b)!.push(x);
    }
    for (const [b, xs] of [...buckets].sort((p, q) => p[0] - q[0])) {
      lines.push(`### 第 ${b + 1} 段｜${formatTimestamp(Math.max(b * 600_000, xs[0]!.startMs))}–${formatTimestamp(xs[xs.length - 1]!.endMs)}`);
      for (const x of xs.slice(0, 4)) lines.push(`- 要點：${x.text.slice(0, 60)}（${speakerName(x.speaker, names)}，${formatTimestamp(x.startMs)}）`);
    }
    lines.push("## 沒把握", ...input.report.items.filter((d) => d.severity === "high").slice(0, 2).map((d) => `- ${formatTimestamp(d.startMs)} 「${d.primary}」還是「${d.secondary}」？`));
    const text = lines.join("\n");
    return { text, usage: [{ model: input.model, usage: { input_tokens: 3_500 + Math.round(segs.reduce((a, x) => a + x.text.length, 0) * 2.2), output_tokens: Math.round(text.length / 2) + 800, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }] };
  }

  async blueprintReduce(input: GenerationInput, windows: WindowNotes[]): Promise<BlueprintOutput> {
    countMockCall(input, "blueprint-reduce");
    if (input.context.notes.includes("[mock:reduce-fail]")) throw new GenerationError("mock reduce failure", "api", false);
    const speakers = new Map<string, string>();
    for (const w of windows) for (const m of w.text.matchAll(/^- (講者\S+)｜([^｜]+)｜/gm)) speakers.set(m[1]!, m[2]!);
    const text = [
      "## 類型與語氣",
      "meeting；務實；broadsheet",
      "## 講者對照表",
      ...[...speakers].map(([label, name]) => `- ${label}：全程｜${name}｜錨點：（測試模式）`),
      "## 標籤對照",
      "無",
      "## 標題與一句話摘要",
      mockMeta(input).title,
      "## 三十秒版本",
      `- 全場 ${windows.length} 段都整理了`,
      "## 視覺計畫",
      "- 圖表：發言時間比例長條圖，放第 2 段。",
    ].join("\n");
    return { text, usage: [{ model: input.model, usage: { input_tokens: 3_500 + windows.reduce((a, w) => a + w.text.length, 0), output_tokens: 1_200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }] };
  }

  async designSystem(input: GenerationInput, task: DesignSystemTask): Promise<DesignSystemOutput> {
    countMockCall(input, "design-system");
    const meta = mockMeta(input);
    const photos: Record<string, number> = {};
    task.photos.forEach((p, i) => (photos[p.id] = i % task.sections.length));
    const header = [
      `<article class="ink-record" data-mood="broadsheet">`,
      `<h1>${escapeHtml(meta.title)}</h1>`,
      `<p class="meta">${input.context.eventDate ? `${escapeHtml(input.context.eventDate)}・` : ""}長度 <span class="ts">${formatTimestamp(input.primary.durationMs)}</span></p>`,
      `<section class="tldr" aria-label="三十秒版本"><div><h3>聊了什麼</h3><ul>${task.sections.map((s) => `<li>${escapeHtml(s.chapters[0]!.title)}</li>`).join("")}</ul></div></section>`,
    ].join("\n");
    const style = ":root{--accent:var(--vermilion)}\n/* mood: broadsheet; direction: printed broadsheet */\n.ink-record .pull{font-size:1.2rem}";
    const out = `<inkspool-meta>${JSON.stringify(meta)}</inkspool-meta>`;
    return {
      meta,
      style,
      layout: { mood: "broadsheet", components: ["pull"], svg: "viewBox ≤ 420, var(--…) colours", charts: { "1": 1 }, photos, briefs: task.sections.map((s) => `第 ${s.index + 1} 段：照時間順序`) },
      header,
      usage: [{ model: input.model, usage: { input_tokens: 9_000 + (input.blueprint?.length ?? 0), output_tokens: 3_000 + out.length, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }],
      stopReason: "end_turn",
    };
  }

  async renderSection(input: GenerationInput, task: SectionTask): Promise<SectionOutput> {
    const title = input.context.title;
    const notes = input.context.notes;
    countMockCall(input, `section-${task.index}${task.repairNotes ? "-repair" : ""}`);
    mockSectionLog.push({ title, index: task.index, event: "start", repair: !!task.repairNotes });
    await new Promise((r) => setTimeout(r, 5));
    const key = `${title}|${notes}|s${task.index}`;
    if (hookIndex(notes, "section-fail-once").includes(task.index) && !failedOnce.has(key)) {
      failedOnce.add(key);
      mockSectionLog.push({ title, index: task.index, event: "end", repair: !!task.repairNotes });
      throw new GenerationError(`mock section ${task.index} 503`, "api", true);
    }
    const chapters = [...task.brief.matchAll(/^- (.+?)｜(\d{1,2}:\d{2}(?::\d{2})?)–(\d{1,2}:\d{2}(?::\d{2})?)$/gm)].map((m) => ({ title: m[1]!, from: m[2]!, to: m[3]! }));
    const ms = /<manuscript>\n([\s\S]*?)\n<\/manuscript>/.exec(task.brief)?.[1] ?? "";
    const blocks = new Map<string, string>();
    for (const part of ms.split(/^(?=##\s)/m)) {
      const h = /^##\s+(.+)$/m.exec(part);
      if (h) blocks.set(h[1]!.trim(), part.slice(h[0].length).trim());
    }
    const paras = (body: string) => body.split(/\n+/).filter((l) => l.trim()).map((l) => `<p>${escapeHtml(l.replace(/^[-*]\s+/, ""))}</p>`).join("\n");
    const html: string[] = [];
    chapters.forEach((c, i) => {
      html.push(`<p class="ink-kicker"><span class="ts">${c.from}–${c.to}</span></p>`, `<h2 id="s${task.index}-${i}">${escapeHtml(c.title)}</h2>`, paras(blocks.get(c.title) ?? "（這一章依藍圖整理）"));
      blocks.delete(c.title);
    });
    for (const [h, body] of blocks) html.push(`<h2>${escapeHtml(h)}</h2>`, paras(body));
    const broken = hookIndex(notes, "section-broken").includes(task.index) || (hookIndex(notes, "section-broken-once").includes(task.index) && !task.repairNotes);
    html.push(broken ? `<figure><svg viewBox="0 0 400 100"><title>圖</title><rect width="40" height="10"/>` : task.index === 1 ? `<figure><svg viewBox="0 0 400 100" role="img" aria-label="示意"><title>示意</title><rect width="40" height="10"/></svg><figcaption>示意</figcaption></figure>` : "");
    mockSectionLog.push({ title, index: task.index, event: "end", repair: !!task.repairNotes });
    const text = html.join("\n");
    return { html: text, usage: [{ model: input.model, usage: { input_tokens: 3_000 + task.brief.length, output_tokens: 1_500 + Math.round(text.length / 2.4), cache_creation_input_tokens: task.index === 0 && !task.repairNotes ? 13_500 : 0, cache_read_input_tokens: task.index === 0 && !task.repairNotes ? 0 : 13_500 } }], stopReason: broken ? "max_tokens" : "end_turn" };
  }

  async editorial(input: GenerationInput): Promise<EditorialOutput> {
    countMockCall(input, "design");
    const notes = input.context.notes;
    const key = `${input.context.title}|${notes}`;
    // test hooks (mock mode only) for the Phase 24A harness
    if (notes.includes("[mock:design-fail-once]") && !failedOnce.has(key)) {
      failedOnce.add(key);
      throw new GenerationError("mock design 503", "api", true);
    }
    const full = this.fullEditorial(input);
    const truncateNow = notes.includes("[mock:design-truncate-always]") || (notes.includes("[mock:design-truncate-once]") && !input.repairNotes);
    if (!truncateNow) return { ...full, stopReason: "end_turn" };
    // cut the article after its first chapter, as a stream stopped at max_tokens would be
    const cut = full.article.indexOf("<h2", full.article.indexOf("<h2") + 3);
    return { ...full, article: `${full.article.slice(0, cut > 0 ? cut : full.article.length)}\n<svg viewBox="0 0 10 10"><rect width="5" height="5"/>\n</article>`, stopReason: "max_tokens" };
  }

  private fullEditorial(input: GenerationInput): EditorialOutput {
    const names = input.speakerNames;
    const segs = input.primary.segments;
    const meta = mockMeta(input);
    const decided = pick(segs, DECIDED, 4);
    const open = pick(segs, OPEN, 3);
    const tasks = pick(segs, TASK, 4);
    const third = Math.ceil(segs.length / 3);
    const chapters = [segs.slice(0, third), segs.slice(third, third * 2), segs.slice(third * 2)].filter((c) => c.length);
    const chapterTitles = input.mode === "minutes" ? ["議題一", "議題二", "議題三"] : ["網站要不要搬家", "三月和四月要聊什麼", "錄音整理交給誰、怎麼公開"];
    const photos = input.images.filter((i) => i.kind === "photo");
    const slideImages = input.images.filter((i) => i.kind !== "photo").slice(0, 4);
    const slides = slideDigest(input.slidesText);
    const highs = input.report.items.filter((d) => d.severity === "high");
    const agreement = input.report.agreement != null ? `${(input.report.agreement * 100).toFixed(1)}%` : null;

    const body: string[] = [];
    body.push(`<h1>${escapeHtml(meta.title)}</h1>`);
    body.push(`<p class="meta">${input.context.eventDate ? `${escapeHtml(input.context.eventDate)}・` : ""}參與者：${escapeHtml([...new Set(segs.map((s) => speakerName(s.speaker, names)))].join("、"))}・長度 <span class="ts">${formatTimestamp(input.primary.durationMs)}</span></p>`);
    body.push(`<section class="tldr" aria-label="三十秒版本"><div><h3>聊了什麼</h3><ul>${chapters.map((c, i) => `<li>${escapeHtml(chapterTitles[i] ?? "")}：${escapeHtml((sentences(c[0]!.text)[0] ?? "").slice(0, 40))}</li>`).join("")}</ul></div><div><h3>定了什麼</h3><ul>${decided.map((s) => `<li>${escapeHtml((sentences(s.text)[0] ?? s.text).slice(0, 48))}</li>`).join("")}</ul></div><div><h3>還沒定什麼</h3><ul>${open.map((s) => `<li>${escapeHtml((sentences(s.text)[0] ?? s.text).slice(0, 48))}</li>`).join("")}</ul></div></section>`);
    chapters.forEach((c, i) => {
      body.push(`<h2 id="s${i + 1}">${escapeHtml(chapterTitles[i] ?? `第 ${i + 1} 段`)}</h2>`);
      for (const s of c.slice(0, 6)) {
        body.push(`<p><span class="who">${escapeHtml(speakerName(s.speaker, names))}</span>：${escapeHtml(s.text)} <span class="ts">${formatTimestamp(s.startMs)}</span></p>`);
      }
      if (c[1]) body.push(quote(c[1], names));
      if (i === 0) for (const photo of photos.slice(0, 4)) body.push(`<figure><img src="{{asset:${photo.id}}}" alt="${escapeHtml(photo.label)}"><figcaption>${escapeHtml(photo.label)}</figcaption></figure>`);
      if (i === 1 && input.options.chartDensity !== "lean") body.push(barChart(talkShare(segs, names)));
    });
    if (slides.length || slideImages.length) {
      body.push(`<h2 id="slides">簡報重點</h2>`);
      if (slides.length) body.push(`<ol>${slides.map((sl) => `<li><strong>${escapeHtml(sl.title)}</strong>${sl.notes ? `：${escapeHtml(sl.notes)}` : ""}</li>`).join("")}</ol>`);
      for (const im of slideImages) body.push(`<figure><img src="{{asset:${im.id}}}" alt="${escapeHtml(im.label)}"><figcaption>${escapeHtml(im.label)}</figcaption></figure>`);
    }
    body.push(`<h2 id="progress">進度</h2><h3>這次定下來的</h3><ul>${decided.map((s) => li(s, names)).join("")}</ul><h3>提到要做的事</h3><ul>${tasks.map((s) => li(s, names)).join("")}</ul><details><summary>待解決的問題（${open.length}）</summary><ul>${open.map((s) => li(s, names)).join("")}</ul></details>`);
    const pipelineNote = input.manuscript ? "文字由 Gemini 撰寫，Claude 排版設計。" : "文字與排版都由 Claude 完成。";
    const craftNote = (input.options.craftLevel ?? "crafted") === "clean" ? "視覺：樸素一點。" : "視覺：精緻一點。";
    body.push(`<h2 id="about">關於這份記錄</h2><p>${input.secondary ? `錄音由兩個轉錄引擎各轉一次再交叉比對${agreement ? `，一致率 ${agreement}` : ""}。` : "這次只有一份逐字稿，沒有對照引擎。"}<span data-testid="pipeline-note">${pipelineNote}${craftNote}</span>這份頁面是墨軸的測試模式產生的示範內容。</p>`);
    if (highs.length) {
      body.push(`<h2 id="unsure">沒把握的地方</h2><ul>${highs.map((d) => `<li><span class="ts">${formatTimestamp(d.startMs)}</span> ${escapeHtml(categoryLabel(d.category))}：主轉錄是「<mark class="unsure">${escapeHtml(d.primary)}</mark>」，對照轉錄是「${escapeHtml(d.secondary || "（沒有）")}」。哪個才對？</li>`).join("")}</ul>`);
    }
    const article = `<article class="ink-record">\n${body.join("\n")}\n</article>`;
    const inputTokens = Math.round(segs.reduce((a, s) => a + s.text.length, 0) * 2.2) + 7_500;
    return {
      meta,
      style: ".ink-record .lede{font-size:1.1rem}",
      article,
      usage: [{ model: input.model, usage: { input_tokens: inputTokens, output_tokens: Math.round(article.length / 2.4) + 2_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }],
    };
  }

  async transcriptIndex(input: GenerationInput): Promise<IndexOutput> {
    return { meta: mockMeta(input), usage: [{ model: input.model, usage: { input_tokens: 4_200, output_tokens: 600, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }] };
  }
}
