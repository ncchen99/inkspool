/**
 * Phase 24B: deterministic section planning for long recordings.
 *
 * The blueprint's chapter plan is grouped into sections of 8–15 minutes of audio; a chapter is never
 * split. Each section gets its own writer call (only its transcript window) and its own design render
 * (sharing one cached design system), so no single call has to produce a whole long record.
 */
import { SECTION_MINUTES } from "../../../shared/pricing";
import type { DiscrepancyReport } from "../crossref/reconcile";
import type { Transcript } from "../stt/types";
import { blueprintChapters, fmt, type BlueprintChapter } from "./qa";

export interface SectionPlan {
  index: number;
  chapters: BlueprintChapter[];
  /** audio range the section covers (section 0 starts at 0, the last ends at the end of the recording) */
  startS: number;
  endS: number;
}

export interface SectionLayout {
  path: "sectioned";
  sections: SectionPlan[];
}

const span = (c: BlueprintChapter) => Math.max(0, c.endS - c.startS);

/**
 * Group chapters (in blueprint order) into sections of minS–maxS seconds of audio. A section closes
 * once it holds ≥ minS and the next chapter would push it past maxS; a short tail merges into the
 * previous section. Never splits a chapter.
 */
export function groupBlueprintSections(chapters: BlueprintChapter[], durationS: number, opts: { minS?: number; maxS?: number } = {}): SectionPlan[] {
  const minS = opts.minS ?? SECTION_MINUTES.min * 60;
  const maxS = opts.maxS ?? SECTION_MINUTES.max * 60;
  if (!chapters.length) return [];
  const groups: BlueprintChapter[][] = [];
  let cur: BlueprintChapter[] = [];
  let len = 0;
  for (const ch of chapters) {
    if (cur.length && (len >= maxS || (len >= minS && len + span(ch) > maxS))) {
      groups.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(ch);
    len += span(ch);
  }
  if (cur.length) {
    // a short tail (under half the minimum) reads better as the end of the previous section
    if (groups.length && len < minS / 2) groups[groups.length - 1]!.push(...cur);
    else groups.push(cur);
  }
  return groups.map((chs, index) => ({
    index,
    chapters: chs,
    startS: index === 0 ? 0 : Math.min(...chs.map((c) => c.startS)),
    endS: index === groups.length - 1 ? Math.max(durationS, ...chs.map((c) => c.endS)) : Math.max(...chs.map((c) => c.endS)),
  }));
}

/** sections for a blueprint, or [] when it has fewer than two groups (the single path is better) */
export function planSections(blueprint: string, durationS: number): SectionPlan[] {
  const sections = groupBlueprintSections(blueprintChapters(blueprint), durationS);
  return sections.length >= 2 ? sections : [];
}

/** the transcript window a section's writer sees (its chapters' range ± marginS) */
export function sliceTranscript(t: Transcript, plan: SectionPlan, marginS = 30): Transcript {
  const ranges = plan.chapters.map((c) => [c.startS - marginS, c.endS + marginS] as const);
  if (plan.index === 0) ranges.push([-1, plan.startS + marginS] as const);
  const lo = Math.min(...ranges.map((r) => r[0]));
  const hi = Math.max(...ranges.map((r) => r[1]), plan.endS + marginS);
  // topic-ordered chapters can come from scattered times: keep every segment inside any chapter range
  const inside = (startMs: number, endMs: number) => ranges.some(([a, b]) => endMs / 1000 >= a && startMs / 1000 <= b);
  const segments = t.segments.filter((s) => inside(s.startMs, s.endMs));
  return { ...t, segments, tokens: undefined, durationMs: Math.max(1_000, Math.round((Math.min(hi, t.durationMs / 1000) - Math.max(0, lo)) * 1000)) } as Transcript;
}

/** cross-check items inside the section's window */
export function sliceReport(r: DiscrepancyReport, plan: SectionPlan, marginS = 30): DiscrepancyReport {
  const items = r.items.filter((d) => plan.chapters.some((c) => d.startMs / 1000 >= c.startS - marginS && d.startMs / 1000 <= c.endS + marginS));
  const counts = { ...r.counts, high: items.filter((d) => d.severity === "high").length, medium: items.filter((d) => d.severity === "medium").length };
  return { ...r, items, counts } as DiscrepancyReport;
}

/** `## heading` → block body of the blueprint */
export function blueprintBlocks(blueprint: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of blueprint.split(/^(?=##\s(?!#))/m)) {
    const m = /^##\s+(.+)$/m.exec(part);
    if (m) out.set(m[1]!.trim(), part.slice(m[0].length).trim());
  }
  return out;
}

const pick = (blocks: Map<string, string>, prefix: string) => [...blocks].find(([k]) => k.startsWith(prefix));

export function chapterOutline(sections: SectionPlan[], mark?: number): string {
  return sections
    .flatMap((s) => s.chapters.map((c) => `- 第 ${s.index + 1} 段｜${c.title}｜${fmt(c.startS)}–${fmt(c.endS)}${mark === s.index ? "　← 這一段" : ""}`))
    .join("\n");
}

/**
 * The blueprint a section writer receives: the global summary (genre, speaker map, title, the whole
 * chapter outline), only this section's chapters in full, and, for the last section, the genre-specific
 * closing blocks (decisions, to-dos, open questions).
 */
export function sectionBlueprint(blueprint: string, sections: SectionPlan[], index: number): string {
  const blocks = blueprintBlocks(blueprint);
  const sec = sections[index]!;
  const parts: string[] = [];
  for (const head of ["類型與語氣", "講者對照表", "標題與一句話摘要"]) {
    const b = pick(blocks, head);
    if (b) parts.push(`## ${b[0]}`, b[1], "");
  }
  parts.push("## 全份章節（只列章名，讓你知道前後文）", chapterOutline(sections, index), "", "## 章節計畫（這一段要寫的章節）");
  for (const c of sec.chapters) parts.push(`### ${c.title}｜${fmt(c.startS)}–${fmt(c.endS)}`, c.notes.trim(), "");
  if (index === sections.length - 1) {
    for (const head of ["類型專屬段落", "沒把握"]) {
      const b = pick(blocks, head);
      if (b) parts.push(`## ${b[0]}`, b[1], "");
    }
  }
  return parts.join("\n").trim();
}

/** what the section writer is told about its slice of the record */
export function sectionWriterNote(sections: SectionPlan[], index: number): string {
  const sec = sections[index]!;
  const last = index === sections.length - 1;
  return [
    `# 分段撰寫：這是整份紀錄的第 ${index + 1}／${sections.length} 段`,
    "這份錄音很長，紀錄稿分段撰寫，最後由設計師接起來排版。這一次只寫下面這些章節：",
    ...sec.chapters.map((c) => `- ${c.title}（${fmt(c.startS)}–${fmt(c.endS)}）`),
    "",
    "- 每一章用 `## 章名` 開頭，章名照藍圖寫（不要加時間），順序照藍圖。",
    "- 不要寫全文標題、開場摘要或三十秒版本（另一位設計師會做），也不要寫「下一段」之類的銜接語。",
    "- 逐字稿只給了這一段的時間範圍，事實以藍圖為準。",
    last ? "- 這是最後一段：寫完章節後，接著寫藍圖裡的類型專屬段落（例如定下來的事、要做的事、待解決的問題）和「沒把握的地方」，各用 `## 標題`。" : "- 這不是最後一段：不要寫結尾、定案清單或「沒把握的地方」。",
    "- 不要附 <design_notes>。",
  ].join("\n");
}

/**
 * The design-system call's view of the blueprint: everything except the per-chapter notes (those go to
 * each section render), so its input stays small however long the recording is.
 */
export function designSystemBlueprint(blueprint: string, sections: SectionPlan[]): string {
  const parts: string[] = [];
  for (const [head, body] of blueprintBlocks(blueprint)) {
    if (head.startsWith("章節計畫")) parts.push("## 章節計畫（只列章名；每章的要點交給各段排版）", chapterOutline(sections), "");
    else if (!head.startsWith("待查證名詞")) parts.push(`## ${head}`, body, "");
  }
  return parts.join("\n").trim();
}
