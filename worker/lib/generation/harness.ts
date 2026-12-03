/**
 * Phase 24B/24D: the pure parts of the sectioned harness (no D1/R2), shared by the Workflow pipeline
 * and the real-provider benchmark (scripts/bench-harness.ts), so what we measure is what ships.
 */
import { SECTION_RENDER_MAX_TOKENS, SECTION_REPAIR_MAX_TOKENS } from "../../../shared/pricing";
import { artDirectionWarnings } from "./recordCss";
import { betterOf, runQa, type QaDefect, type QaResult } from "./qa";
import { sectionBlueprint, type SectionPlan } from "./plan";
import { fallbackSectionHtml, sectionBrief, sectionRepairNotes, type LayoutContract, type SectionTask } from "./sections";
import type { GenerationImage, ModelUsage } from "./types";

export interface SectionRender {
  html?: string;
  usage: ModelUsage[];
  stopReason?: string;
  failed?: boolean;
}

export interface SectionQaSummary {
  index: number;
  hard: QaDefect["code"][];
  soft: QaDefect["code"][];
  repaired: boolean;
  fallback: boolean;
}

export const photosFor = (layout: LayoutContract, i: number): string[] =>
  Object.entries(layout.photos ?? {})
    .filter(([, s]) => Number(s) === i)
    .map(([id]) => id);

/** the render task of one section (the shared block is identical for every section of a job) */
export function sectionTask(a: {
  index: number;
  sections: SectionPlan[];
  shared: string;
  layout: LayoutContract;
  blueprint: string;
  manuscript: string | null;
  transcriptExcerpt: string | null;
  photos: { id: string; label: string }[];
  images: GenerationImage[];
  repair?: { notes: string; truncated: boolean } | null;
}): SectionTask {
  const ids = new Set(photosFor(a.layout, a.index));
  const brief = sectionBrief({
    index: a.index,
    sections: a.sections,
    manuscript: a.manuscript,
    blueprintExcerpt: sectionBlueprint(a.blueprint, a.sections, a.index),
    layout: a.layout,
    photos: a.photos.filter((p) => ids.has(p.id)),
    transcriptExcerpt: a.manuscript ? null : a.transcriptExcerpt,
  });
  return {
    index: a.index,
    total: a.sections.length,
    shared: a.shared,
    brief,
    images: a.images.filter((im) => ids.has(im.id)),
    repairNotes: a.repair?.notes ?? null,
    maxTokens: a.repair?.truncated ? SECTION_REPAIR_MAX_TOKENS : SECTION_RENDER_MAX_TOKENS,
  };
}

/**
 * Per-section QA + assembly. Pass 1 measures every section; pass 2 (after repairs) keeps the better
 * render per section and renders any section still broken deterministically from its manuscript.
 * Returns the unsanitized article (header + sections + </article>).
 */
export function qaSections(a: {
  sections: SectionPlan[];
  header: string;
  style: string;
  layout: LayoutContract;
  renders: (SectionRender | null)[];
  repairs: (SectionRender | null)[];
  manuscripts: (string | null)[];
  endMs: number;
  assetIds: string[];
  pass: 1 | 2;
}): { body: string; summaries: SectionQaSummary[]; defects: Record<number, QaResult>; fallbacks: number[]; artWarnings: string[] } {
  const htmls: string[] = [];
  const summaries: SectionQaSummary[] = [];
  const defects: Record<number, QaResult> = {};
  const fallbacks: number[] = [];
  for (const sec of a.sections) {
    const i = sec.index;
    const ms = a.manuscripts[i] ?? null;
    const photoIds = photosFor(a.layout, i);
    const check = (r: SectionRender | null | undefined): { qa: QaResult; html: string } | null => {
      if (!r || r.failed || !r.html) return null;
      const qa = runQa({ article: r.html, style: "", stopReason: r.stopReason, chapters: sec.chapters, manuscript: ms, durationMs: a.endMs, tailEndMs: Math.min(a.endMs, sec.endS * 1000), assetIds: a.assetIds, photoIds });
      // art direction is checked once for the whole record, not per fragment
      qa.soft = qa.soft.filter((d) => d.code !== "art_direction");
      return { qa, html: qa.article };
    };
    const first = check(a.renders[i]);
    const second = a.pass === 2 ? check(a.repairs[i]) : null;
    let pick = first && second ? betterOf(first, second) : (second ?? first);
    const failedQa: QaResult = { article: "", hard: [{ code: "render_failed", severity: "hard", detail: `section ${i + 1} was not rendered` }], soft: [], stats: { chapters: sec.chapters.length, matched: 0, proseCoverage: null, sizeRatio: null, svgs: 0, imbalance: 0 } };
    const qa = pick?.qa ?? failedQa;
    let html = pick?.html ?? "";
    let fallback = false;
    if (a.pass === 2 && qa.hard.length) {
      html = fallbackSectionHtml(sec.chapters, ms);
      fallback = true;
      fallbacks.push(i);
      pick = null;
    }
    if (qa.hard.length) defects[i] = qa;
    summaries.push({ index: i, hard: qa.hard.map((d) => d.code), soft: qa.soft.map((d) => d.code), repaired: !!second && pick === second, fallback });
    htmls.push(html);
  }
  const artWarnings = artDirectionWarnings(a.style, `${a.header}${htmls.join("")}`);
  return { body: `${a.header}\n${htmls.join("\n")}\n</article>`, summaries, defects, fallbacks, artWarnings };
}

/** ≤ cap sections with hard defects, most defects first, each with its own defect list */
export function repairTargets(summaries: SectionQaSummary[], defects: Record<number, QaResult>, cap: number): { index: number; notes: string; truncated: boolean }[] {
  return summaries
    .filter((x) => x.hard.length)
    .sort((p, q) => q.hard.length - p.hard.length || p.index - q.index)
    .slice(0, cap)
    .map((x) => ({ index: x.index, notes: sectionRepairNotes(x.index, defects[x.index]?.hard ?? x.hard.map((code) => ({ code, detail: code }))), truncated: x.hard.includes("truncated") }));
}
