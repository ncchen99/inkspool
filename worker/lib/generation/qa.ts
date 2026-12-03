/**
 * Phase 24A: the deterministic QA gate between the design render and save.
 *
 * No model calls: string and tag checks only, so it is cheap enough to run on every record and
 * reproducible in tests. "hard" defects trigger the single targeted repair pass; "soft" ones are
 * logged (redacted) to audit_logs as harness.qa and otherwise left alone.
 */
import { artDirectionWarnings } from "./recordCss";

export type QaSeverity = "hard" | "soft";
export interface QaDefect {
  code:
    | "truncated"
    | "chapter_missing"
    | "chapter_order"
    | "timestamp_past_end"
    | "timestamp_tail_gap"
    | "svg_unclosed"
    | "tags_unbalanced"
    | "svg_no_viewbox"
    | "svg_no_title"
    | "asset_unknown"
    | "photo_unused"
    | "prose_low"
    | "size_ratio"
    | "art_direction"
    | "render_failed";
  severity: QaSeverity;
  /** human-readable, safe for prompts (chapter titles, counts); never transcript text in logs */
  detail: string;
  /** for chapter_missing: the blueprint chapter */
  chapter?: BlueprintChapter;
}

export interface BlueprintChapter {
  title: string;
  startS: number;
  endS: number;
  /** the chapter's notes block (for the deterministic fallback section) */
  notes: string;
}

export interface QaInput {
  article: string;
  style: string;
  stopReason?: string | null;
  blueprint?: string | null;
  manuscript?: string | null;
  durationMs: number;
  /** every asset id in the manifest */
  assetIds: string[];
  /** photo asset ids (unused ones are a soft note) */
  photoIds: string[];
  /** Phase 24B: check these chapters instead of the blueprint's whole plan (one section) */
  chapters?: BlueprintChapter[];
  /** Phase 24D: the tail-gap check measures to here (a section's end), not the end of the recording */
  tailEndMs?: number;
}

export interface QaResult {
  /** the article with unknown {{asset:…}} references stripped (no repair needed for those) */
  article: string;
  hard: QaDefect[];
  soft: QaDefect[];
  stats: { chapters: number; matched: number; proseCoverage: number | null; sizeRatio: number | null; svgs: number; imbalance: number };
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
// SVG children are often self-closed; anything written <x/> is skipped by the tag walker anyway
const TIME = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})/g;

export function parseClock(h: string | undefined, m: string, s: string): number {
  return (h != null ? +h * 3600 : 0) + +m * 60 + +s;
}

/** `### 章名｜起–迄` lines of the blueprint's chapter plan, with each chapter's notes. */
export function blueprintChapters(blueprint: string | null | undefined): BlueprintChapter[] {
  if (!blueprint) return [];
  const out: BlueprintChapter[] = [];
  const lines = blueprint.split("\n");
  let cur: BlueprintChapter | null = null;
  for (const line of lines) {
    const m = /^###\s+(.+?)\s*[｜|]\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*[–—-]\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*$/.exec(line);
    if (m) {
      cur = { title: m[1]!.trim(), startS: parseClock(m[2], m[3]!, m[4]!), endS: parseClock(m[5], m[6]!, m[7]!), notes: "" };
      out.push(cur);
      continue;
    }
    if (/^#{1,3}\s/.test(line)) cur = null;
    else if (cur && line.trim()) cur.notes += `${line}\n`;
  }
  return out;
}

export function textOf(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function bigrams(s: string): Set<string> {
  const t = s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

export function jaccard(a: string, b: string): number {
  const x = bigrams(a);
  const y = bigrams(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const g of x) if (y.has(g)) n++;
  return n / (x.size + y.size - n);
}

/** each h2 with the first `.ts` time of its section (the kicker sits just before the h2) */
export function articleSections(article: string): { title: string; startS: number | null }[] {
  const heads = [...article.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)];
  return heads.map((h, i) => {
    const at = h.index!;
    const kicker = article.lastIndexOf("ink-kicker", at);
    const from = kicker >= 0 && at - kicker < 400 ? kicker : at;
    const to = i + 1 < heads.length ? heads[i + 1]!.index! : article.length;
    const ts = /<span\b[^>]*class=["'][^"']*\bts\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(article.slice(from, to));
    const t = ts ? new RegExp(TIME.source).exec(ts[1]!) : null;
    return { title: textOf(h[1]!).trim(), startS: t ? parseClock(t[1], t[2]!, t[3]!) : null };
  });
}

/** every time written in a `.ts` span (ranges contribute both ends) */
function articleTimes(article: string): number[] {
  const out: number[] = [];
  for (const m of article.matchAll(/<span\b[^>]*class=["'][^"']*\bts\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi)) {
    for (const t of m[1]!.matchAll(TIME)) out.push(parseClock(t[1], t[2]!, t[3]!));
  }
  return out;
}

/** open/close walk; returns the number of mismatches and whether every <svg> closed */
export function tagBalance(html: string): { imbalance: number; svgUnclosed: number; svgs: string[] } {
  const stack: string[] = [];
  let imbalance = 0;
  const body = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  for (const m of body.matchAll(/<(\/?)([a-zA-Z][\w:-]*)\b[^>]*?(\/?)>/g)) {
    const name = m[2]!.toLowerCase();
    if (m[3] === "/" || VOID.has(name)) continue;
    if (!m[1]) {
      stack.push(name);
      continue;
    }
    const idx = stack.lastIndexOf(name);
    if (idx < 0) {
      imbalance++;
      continue;
    }
    imbalance += stack.length - 1 - idx;
    stack.length = idx;
  }
  imbalance += stack.length;
  const svgs = [...body.matchAll(/<svg\b[\s\S]*?(?:<\/svg>|$)/gi)].map((m) => m[0]);
  const opened = (body.match(/<svg\b/gi) ?? []).length;
  const closed = (body.match(/<\/svg>/gi) ?? []).length;
  return { imbalance, svgUnclosed: Math.max(0, opened - closed), svgs };
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** share of the manuscript's prose (by length) that made it into the article, via 8-char shingles */
export function proseCoverage(manuscript: string, articleHtml: string): number | null {
  const prose = manuscript
    .replace(/<design_notes>[\s\S]*?<\/design_notes>/g, "")
    .split("\n")
    .filter((l) => l.trim() && !/^\s*#/.test(l))
    .join("\n");
  const sentences = prose
    .split(/(?<=[。！？!?；;])|\n/)
    .map(norm)
    .filter((s) => s.length >= 12);
  if (!sentences.length) return null;
  const art = norm(textOf(articleHtml));
  const have = new Set<string>();
  for (let i = 0; i + 8 <= art.length; i++) have.add(art.slice(i, i + 8));
  let total = 0;
  let covered = 0;
  for (const s of sentences) {
    let hit = 0;
    let n = 0;
    for (let i = 0; i + 8 <= s.length; i += 2) {
      n++;
      if (have.has(s.slice(i, i + 8))) hit++;
    }
    total += s.length;
    if (n && hit / n >= 0.6) covered += s.length;
  }
  return total ? covered / total : null;
}

export function runQa(i: QaInput): QaResult {
  const hard: QaDefect[] = [];
  const soft: QaDefect[] = [];
  const add = (d: QaDefect) => (d.severity === "hard" ? hard : soft).push(d);

  // asset references: unknown ids are stripped here (no repair round-trip for a hallucinated id)
  const known = new Set(i.assetIds);
  let unknown = 0;
  let article = i.article.replace(/<img\b[^>]*\{\{asset:([\w-]+)\}\}[^>]*>/gi, (tag, id: string) => (known.has(id) ? tag : (unknown++, "")));
  article = article.replace(/\{\{asset:([\w-]+)\}\}/g, (ref, id: string) => (known.has(id) ? ref : (unknown++, "")));
  // a figure left with nothing but a caption reads as a broken image
  article = article.replace(/<figure\b[^>]*>\s*(?:<figcaption\b[\s\S]*?<\/figcaption>\s*)?<\/figure>/gi, "");
  if (unknown) add({ code: "asset_unknown", severity: "soft", detail: `removed ${unknown} unknown image reference(s)` });
  const used = new Set([...article.matchAll(/\{\{asset:([\w-]+)\}\}/g)].map((m) => m[1]!));
  const unused = i.photoIds.filter((p) => !used.has(p));
  if (unused.length) add({ code: "photo_unused", severity: "soft", detail: `${unused.length} photo(s) not placed: ${unused.join(", ")}` });

  if (i.stopReason === "max_tokens") add({ code: "truncated", severity: "hard", detail: "the design answer was cut off at the output limit; the end of the record is missing" });

  // chapters
  const chapters = i.chapters ?? blueprintChapters(i.blueprint);
  const sections = articleSections(article);
  const matchedAt: number[] = [];
  for (const ch of chapters) {
    const idx = sections.findIndex((s) => (s.startS != null && Math.abs(s.startS - ch.startS) <= 90) || jaccard(s.title, ch.title) >= 0.5);
    if (idx < 0) add({ code: "chapter_missing", severity: "hard", detail: `chapter "${ch.title}" (${fmt(ch.startS)}–${fmt(ch.endS)}) is missing`, chapter: ch });
    else matchedAt.push(idx);
  }
  if (matchedAt.some((v, k) => k > 0 && v < matchedAt[k - 1]!)) add({ code: "chapter_order", severity: "soft", detail: "chapters appear in a different order than the blueprint" });

  // timestamps
  const endS = i.durationMs / 1000;
  const times = articleTimes(article);
  const past = times.filter((t) => t > endS + 60);
  if (past.length) add({ code: "timestamp_past_end", severity: "hard", detail: `${past.length} timestamp(s) after the end of the recording (${fmt(endS)}), e.g. ${fmt(past[0]!)}` });
  const lastT = times.length ? Math.max(...times.filter((t) => t <= endS + 60), 0) : null;
  const tailS = i.tailEndMs != null ? i.tailEndMs / 1000 : endS;
  if (lastT != null && tailS - lastT > Math.max(180, tailS / 10)) add({ code: "timestamp_tail_gap", severity: "soft", detail: `the last ${Math.round((tailS - lastT) / 60)} min of the recording are not referenced` });

  // markup
  const bal = tagBalance(article);
  if (bal.svgUnclosed) add({ code: "svg_unclosed", severity: "hard", detail: `${bal.svgUnclosed} chart <svg> left unclosed` });
  if (bal.imbalance > 5) add({ code: "tags_unbalanced", severity: "hard", detail: `${bal.imbalance} unbalanced tags` });
  else if (bal.imbalance) add({ code: "tags_unbalanced", severity: "soft", detail: `${bal.imbalance} unbalanced tag(s)` });
  const noView = bal.svgs.filter((s) => !/<svg\b[^>]*\bviewBox=/i.test(s)).length;
  const noTitle = bal.svgs.filter((s) => !/<title\b/i.test(s)).length;
  if (noView) add({ code: "svg_no_viewbox", severity: "soft", detail: `${noView} chart(s) without viewBox` });
  if (noTitle) add({ code: "svg_no_title", severity: "soft", detail: `${noTitle} chart(s) without <title>` });

  // prose coverage + size
  let coverage: number | null = null;
  let ratio: number | null = null;
  if (i.manuscript) {
    coverage = proseCoverage(i.manuscript, article);
    if (coverage != null && coverage < 0.7) add({ code: "prose_low", severity: "hard", detail: `only ${Math.round(coverage * 100)}% of the manuscript's prose made it into the page` });
    else if (coverage != null && coverage < 0.85) add({ code: "prose_low", severity: "soft", detail: `${Math.round(coverage * 100)}% of the manuscript's prose made it into the page` });
    const m = norm(i.manuscript).length;
    if (m > 0) {
      ratio = norm(textOf(article)).length / m;
      if (ratio < 0.6 || ratio > 2.5) add({ code: "size_ratio", severity: "soft", detail: `page text is ${ratio.toFixed(2)}× the manuscript` });
    }
  }
  const ad = artDirectionWarnings(i.style, article);
  if (ad.length) add({ code: "art_direction", severity: "soft", detail: ad.join("; ") });

  return { article, hard, soft, stats: { chapters: chapters.length, matched: matchedAt.length, proseCoverage: coverage, sizeRatio: ratio, svgs: bal.svgs.length, imbalance: bal.imbalance } };
}

/** H:MM:SS always (Phase 24D: matches the blueprint and the transcript, so section kickers look the same) */
export function fmt(s: number): string {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  return `${h}:${String(m).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/** the defect list the single repair pass receives (appended to the design prompt) */
export function repairNotes(q: QaResult): string {
  const lines = q.hard.map((d) => `- ${d.detail}`);
  const truncated = q.hard.some((d) => d.code === "truncated");
  return [
    "# 品質檢查沒有通過，請重新交稿一次",
    "上一版有以下必須修正的問題：",
    ...lines,
    "",
    "請重新輸出完整的 <inkspool-meta>、<inkspool-style>、<article class=\"ink-record\">，並確認：",
    "- 藍圖裡每一章都有對應的 h2（時間眉標照藍圖的起–迄），順序照藍圖。",
    "- 每個 <svg> 都要關閉，帶 viewBox 和 <title>。",
    "- 撰稿人的文字照用，不要刪減或改寫成摘要。",
    "- 時間戳不能超過錄音長度。",
    ...(truncated ? ["- 上一版寫到一半被截斷：這次樣式寫精簡一點、圖表最多三張、少用裝飾性結構，確保整份寫完並以 </article> 結尾。"] : []),
  ].join("\n");
}

/** fewer hard defects wins; ties go to the newer (repaired) render */
export function betterOf<T extends { qa: QaResult }>(first: T, second: T): T {
  return second.qa.hard.length <= first.qa.hard.length ? second : first;
}

/** redacted summary for audit_logs (codes and counts only, never content) */
export function qaAuditMeta(q: QaResult, pass: number): Record<string, unknown> {
  return {
    pass,
    hard: q.hard.map((d) => d.code),
    soft: q.soft.map((d) => d.code),
    chapters: q.stats.chapters,
    matched: q.stats.matched,
    proseCoverage: q.stats.proseCoverage == null ? null : Math.round(q.stats.proseCoverage * 100) / 100,
    sizeRatio: q.stats.sizeRatio == null ? null : Math.round(q.stats.sizeRatio * 100) / 100,
    svgs: q.stats.svgs,
    imbalance: q.stats.imbalance,
  };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** the manuscript's own section for a chapter (heading with a similar title), else null */
function manuscriptSection(manuscript: string | null | undefined, ch: BlueprintChapter): string | null {
  if (!manuscript) return null;
  const parts = manuscript.replace(/<design_notes>[\s\S]*?<\/design_notes>/g, "").split(/^(?=#{2,3}\s)/m);
  let best: { body: string; score: number } | null = null;
  for (const p of parts) {
    const head = /^#{2,3}\s+(.+)$/m.exec(p);
    if (!head) continue;
    const score = jaccard(head[1]!.replace(/[｜|].*$/, ""), ch.title);
    if (score >= 0.5 && (!best || score > best.score)) best = { body: p.slice(head[0].length).trim(), score };
  }
  return best?.body || null;
}

/** markdown-lite → plain base-class HTML (escaped; lists, quotes, paragraphs only) */
export function plainHtml(md: string): string {
  const out: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) out.push(`<ul>${list.map((l) => `<li>${l}</li>`).join("")}</ul>`);
    list = [];
  };
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const inline = (s: string) => esc(s.replace(/\*\*(.+?)\*\*/g, "$1")).replace(/(?:(\d{1,2}):)?(\d{1,2}):(\d{2})/g, (t) => `<span class="ts">${t}</span>`);
    if (/^[-*]\s+/.test(line)) list.push(inline(line.replace(/^[-*]\s+(?:要點：|引句：)?/, "")));
    else if (/^>\s?/.test(line)) {
      flush();
      out.push(`<blockquote><p>${inline(line.replace(/^>\s?/, ""))}</p></blockquote>`);
    } else if (!/^#/.test(line)) {
      flush();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  flush();
  return out.join("\n");
}

/** Approved by the PM (24A decision 4): a missing chapter is rendered plainly from the manuscript. */
export function fallbackSection(ch: BlueprintChapter, manuscript: string | null | undefined): string {
  const body = manuscriptSection(manuscript, ch) ?? ch.notes;
  return [`<p class="ink-kicker"><span class="ts">${fmt(ch.startS)}–${fmt(ch.endS)}</span></p>`, `<h2>${esc(ch.title)}</h2>`, plainHtml(body)].join("\n");
}

/** insert fallback sections for the missing chapters, each before the first later chapter (else before </article>) */
export function insertFallbacks(article: string, missing: BlueprintChapter[], manuscript: string | null | undefined): string {
  let out = article;
  for (const ch of [...missing].sort((a, b) => a.startS - b.startS)) {
    const html = fallbackSection(ch, manuscript);
    const heads = [...out.matchAll(/<h2\b[^>]*>[\s\S]*?<\/h2>/gi)];
    const sections = articleSections(out);
    const k = sections.findIndex((s) => s.startS != null && s.startS > ch.startS);
    let at = k >= 0 ? heads[k]!.index! : out.lastIndexOf("</article>");
    if (k >= 0) {
      const kicker = out.lastIndexOf('<p class="ink-kicker"', at);
      if (kicker >= 0 && at - kicker < 400) at = kicker;
    }
    if (at < 0) at = out.length;
    out = `${out.slice(0, at)}${html}\n${out.slice(at)}`;
  }
  return out;
}
