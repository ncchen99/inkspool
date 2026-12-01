import { alignSemiGlobal, expandNumericHunks, type Op } from "./diff";
import { englishNumbersToDigits, normalizeText, numbersIn, toUnits, type Unit } from "./normalize";
import { formatTimestamp, speakerName } from "../stt/segments";
import type { Engine, Transcript } from "../stt/types";

export type Category = "number" | "term" | "name" | "english" | "omission" | "wording" | "uncovered";
export type Severity = "high" | "medium" | "low";

export interface Discrepancy {
  id: string;
  startMs: number;
  endMs: number;
  speaker: string | null;
  category: Category;
  severity: Severity;
  /** what the primary engine heard (the text the record is written from) */
  primary: string;
  /** what the secondary engine heard */
  secondary: string;
  /** primary sentence around the disagreement, with the disputed part in 【】 */
  context: string;
  inDecision: boolean;
}

export interface GlossaryHit {
  term: string;
  primaryCount: number;
  secondaryCount: number;
}

export interface DiscrepancyReport {
  version: 1;
  primaryEngine: Engine;
  secondaryEngine: Engine | null;
  /** 0–1 share of aligned units both engines agree on (null when no secondary) */
  agreement: number | null;
  /** 0–1 share of the recording the secondary engine produced text for */
  coverage: number | null;
  items: Discrepancy[];
  counts: Record<Severity, number>;
  glossary: GlossaryHit[];
  skippedReason: string | null;
  generatedAt: number;
}

export interface ReconcileOptions {
  terms: string[];
  speakerNames: Map<string, string>;
  /** extra slack around a secondary segment when picking primary units (ms) */
  slackMs?: number;
  maxItems?: number;
}

const DECISION_RE = /決定|定了|定案|確定|就這樣|負責|交給|截止|弄好|完成|下次|投票|待確認|同意|不要|要不要|deadline|due|decide|agreed/i;

interface TimedUnit extends Unit {
  ms: number;
}

function primaryUnits(primary: Transcript): TimedUnit[] {
  if (primary.tokens?.length) {
    // Concatenate tokens first (Soniox emits CJK roughly per character) so multi-token units such as
    // numeral runs and English words are formed, then map each unit back to its token by offset.
    const tokens = primary.tokens;
    const starts: number[] = [];
    let full = "";
    for (const t of tokens) {
      starts.push(full.length);
      full += t.text.normalize("NFKC");
    }
    const tokenAt = (pos: number) => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid]! <= pos) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    return toUnits(full, 0, tokenAt).map((u) => ({ ...u, ms: tokens[u.ref]!.startMs }));
  }
  return primary.segments.flatMap((s, i) => {
    const units = toUnits(s.text, i);
    const span = Math.max(1, s.endMs - s.startMs);
    return units.map((u, k) => ({ ...u, ms: s.startMs + Math.round((span * k) / Math.max(1, units.length)) }));
  });
}

function joinOrig(units: Unit[]): string {
  return units.map((u) => u.orig).join("").trim();
}

/** Longest secondary segment compared as one window; longer ones are split (time interpolated). */
export const MAX_SEGMENT_UNITS = 400;

/**
 * Some engines return very long segments (a whole monologue). The aligner caps each window, so a
 * 40k-unit segment used to be silently truncated to its first 1,400 units while coverage still
 * read 100%. Split such segments into ≤ MAX_SEGMENT_UNITS pieces with proportional time spans.
 */
export function splitLongSegments<S extends { text: string; startMs: number; endMs: number }>(segments: S[], maxUnits = MAX_SEGMENT_UNITS): S[] {
  const out: S[] = [];
  for (const seg of segments) {
    const units = toUnits(seg.text, 0);
    if (units.length <= maxUnits) {
      out.push(seg);
      continue;
    }
    const pieces = Math.ceil(units.length / maxUnits);
    const span = Math.max(0, seg.endMs - seg.startMs);
    for (let k = 0; k < pieces; k++) {
      const part = units.slice(k * maxUnits, (k + 1) * maxUnits);
      out.push({ ...seg, text: part.map((u) => u.orig).join(""), startMs: seg.startMs + Math.round((span * k) / pieces), endMs: seg.startMs + Math.round((span * (k + 1)) / pieces) });
    }
  }
  return out;
}

function lowerBound(units: TimedUnit[], ms: number): number {
  let lo = 0;
  let hi = units.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (units[mid]!.ms < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i >= 0) {
    n++;
    i = haystack.indexOf(needle, i + needle.length);
  }
  return n;
}

const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

export function reconcile(primary: Transcript, secondary: Transcript | null, opts: ReconcileOptions): DiscrepancyReport {
  const base = {
    version: 1 as const,
    primaryEngine: primary.engine,
    generatedAt: Date.now(),
  };
  const normTerms = opts.terms.map((t) => ({ term: t, norm: normalizeText(t) })).filter((t) => t.norm.length > 0);
  const primaryFull = normalizeText(primary.segments.map((s) => s.text).join(""));

  if (!secondary || secondary.segments.length === 0) {
    return {
      ...base,
      secondaryEngine: secondary?.engine ?? null,
      agreement: null,
      coverage: secondary ? 0 : null,
      items: [],
      counts: { high: 0, medium: 0, low: 0 },
      glossary: normTerms.map((t) => ({ term: t.term, primaryCount: countOccurrences(primaryFull, t.norm), secondaryCount: 0 })),
      skippedReason: secondary ? "對照引擎沒有回傳內容" : "沒有設定對照轉錄引擎，這份記錄只根據一份逐字稿",
    };
  }

  const pUnits = primaryUnits(primary);
  const slack = opts.slackMs ?? 8_000;
  const nameNorms = [...opts.speakerNames.values()].map((n) => normalizeText(n)).filter(Boolean);
  const items: Discrepancy[] = [];
  let equalUnits = 0;
  let alignedUnits = 0;
  let coveredMs = 0;
  const segs = splitLongSegments(secondary.segments);

  for (let si = 0; si < segs.length; si++) {
    const seg = segs[si]!;
    const segEnd = Math.max(seg.endMs, segs[si + 1]?.startMs ?? seg.endMs, seg.startMs + 1_000);
    coveredMs += Math.max(0, Math.min(segEnd, primary.durationMs || segEnd) - seg.startMs);
    const sUnits = toUnits(seg.text, si);
    if (sUnits.length === 0) continue;
    let lo = lowerBound(pUnits, seg.startMs - slack);
    let hi = lowerBound(pUnits, segEnd + slack);
    // keep diff windows bounded
    if (hi - lo > 1400) hi = lo + 1400;
    if (sUnits.length > 1400) sUnits.length = 1400;
    if (hi <= lo) {
      lo = Math.max(0, lo - 1);
    }
    const window = pUnits.slice(lo, hi);
    const al = alignSemiGlobal<Unit>(window, sUnits, (x, y) => x.norm === y.norm);
    const ops: Op<Unit>[] = [...al.ops];
    // Free edge gaps are usually neighbouring speech in the time window. Primary speech that lies
    // strictly inside this segment's own span, from the same diarized speaker as the aligned text,
    // is speech the secondary engine skipped: keep it as an omission (≥ 4 units).
    const speakerOf = (u: Unit | undefined) => (u && primary.tokens ? (primary.tokens[u.ref]?.speaker ?? null) : null);
    const alignedA = al.ops.flatMap((o) => o.a);
    const firstSpeaker = speakerOf(alignedA[0]);
    const lastSpeaker = speakerOf(alignedA[alignedA.length - 1]);
    const msOf = (u: Unit) => (u as TimedUnit).ms;
    const headInside: Unit[] = [];
    for (let k = al.head.length - 1; k >= 0; k--) {
      const u = al.head[k]!;
      if (msOf(u) < seg.startMs || speakerOf(u) !== firstSpeaker) break;
      headInside.unshift(u);
    }
    if (headInside.length >= 4 && alignedA.length > 0) ops.unshift({ op: "replace", a: headInside, b: [] });
    const tailInside: Unit[] = [];
    const nextStart = segs[si + 1]?.startMs ?? segEnd;
    for (let k = 0; k < al.tail.length; k++) {
      const u = al.tail[k]!;
      if (msOf(u) >= nextStart - 300 || speakerOf(u) !== lastSpeaker) break;
      tailInside.push(u);
    }
    if (tailInside.length >= 4 && alignedA.length > 0) ops.push({ op: "replace", a: tailInside, b: [] });
    const merged = expandNumericHunks(ops);

    const aligned = merged.reduce((a, o) => a + o.a.length + o.b.length, 0);
    const eq = merged.filter((o) => o.op === "equal").reduce((a, o) => a + o.a.length, 0);
    equalUnits += eq * 2;
    alignedUnits += aligned;

    merged.forEach((o, k) => {
      if (o.op !== "replace") return;
      const pText = joinOrig(o.a);
      const sText = joinOrig(o.b);
      const pNorm = o.a.map((u) => u.norm).join("");
      const sNorm = o.b.map((u) => u.norm).join("");
      if (pNorm === sNorm) return;
      const pNums = numbersIn(pText);
      const sNums = numbersIn(sText);
      const numeric = pNums.length > 0 || sNums.length > 0;
      const strip = (x: string) => englishNumbersToDigits(x).replace(/\d|[零〇一二兩两三四五六七八九十百千萬万]/g, "");
      if (numeric && pNums.join(",") === sNums.join(",") && strip(pNorm) === strip(sNorm)) return;

      const prev = merged[k - 1];
      const next = merged[k + 1];
      const before = prev ? joinOrig(prev.a.slice(-8)) : "";
      const after = next ? joinOrig(next.a.slice(0, 8)) : "";
      const context = `${before}【${pText || "（無）"}】${after}`;
      const inDecision = DECISION_RE.test(`${before}${pText}${after}${sText}`);
      const overlaps = (x: string, y: string) => x.length > 0 && y.length > 0 && (x.includes(y) || y.includes(x));
      const touchedTerm = normTerms.some((t) => overlaps(t.norm, pNorm) || overlaps(t.norm, sNorm));
      const touchedName = nameNorms.some((n) => overlaps(n, pNorm) || overlaps(n, sNorm));
      const latin = /[A-Za-z]/.test(pText + sText);
      const units = Math.max(o.a.length, o.b.length);

      let category: Category;
      if (numeric) category = "number";
      else if (touchedName) category = "name";
      else if (touchedTerm) category = "term";
      else if (latin) category = "english";
      else if ((o.a.length === 0 || o.b.length === 0) && units >= 4) category = "omission";
      else category = "wording";

      // single-character wording swaps are usually particles or homophones with no change in meaning
      if (category === "wording" && units < 2 && !inDecision) return;

      let severity: Severity;
      if (category === "number" || category === "name" || category === "term") severity = "high";
      else if (inDecision && units >= 2) severity = "high";
      else if (category === "english" || category === "omission") severity = "medium";
      else severity = "low";

      const anchor = (o.a[0] ?? prev?.a.at(-1) ?? next?.a[0]) as TimedUnit | undefined;
      const startMs = anchor?.ms ?? seg.startMs;
      const speaker = anchor && primary.tokens?.[anchor.ref] ? primary.tokens[anchor.ref]!.speaker : seg.speaker;
      items.push({
        id: "",
        startMs,
        endMs: Math.max(startMs + 1000, startMs + units * 250),
        speaker,
        category,
        severity,
        primary: pText,
        secondary: sText,
        context,
        inDecision,
      });
    });
  }

  // Stretches of ≥ 60 s where the secondary engine produced nothing.
  const starts = segs.map((s) => s.startMs).sort((a, b) => a - b);
  let cursor = 0;
  for (const s of [...starts, primary.durationMs]) {
    if (s - cursor >= 60_000 && primary.durationMs > 0) {
      const lo = lowerBound(pUnits, cursor);
      const hi = lowerBound(pUnits, s);
      if (hi > lo) {
        items.push({
          id: "",
          startMs: cursor,
          endMs: s,
          speaker: null,
          category: "uncovered",
          severity: "medium",
          primary: `${formatTimestamp(cursor)}–${formatTimestamp(s)}`,
          secondary: "",
          context: joinOrig(pUnits.slice(lo, Math.min(hi, lo + 40))),
          inDecision: false,
        });
      }
    }
    cursor = Math.max(cursor, s);
  }

  const secondaryFull = normalizeText(segs.map((s) => s.text).join(""));
  const glossary = normTerms.map((t) => ({ term: t.term, primaryCount: countOccurrences(primaryFull, t.norm), secondaryCount: countOccurrences(secondaryFull, t.norm) }));

  const maxItems = opts.maxItems ?? 150;
  const sorted = items.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.startMs - b.startMs).slice(0, maxItems);
  sorted.sort((a, b) => a.startMs - b.startMs);
  sorted.forEach((d, i) => (d.id = `d${i + 1}`));
  const counts = { high: 0, medium: 0, low: 0 };
  for (const d of sorted) counts[d.severity]++;

  return {
    ...base,
    secondaryEngine: secondary.engine,
    agreement: alignedUnits > 0 ? Math.round((equalUnits / alignedUnits) * 1000) / 1000 : null,
    coverage: primary.durationMs > 0 ? Math.min(1, Math.round((coveredMs / primary.durationMs) * 1000) / 1000) : null,
    items: sorted,
    counts,
    glossary,
    skippedReason: null,
  };
}

const CATEGORY_LABEL: Record<Category, string> = {
  number: "數字",
  term: "專有名詞",
  name: "人名",
  english: "英文",
  omission: "漏句",
  wording: "用字",
  uncovered: "對照缺段",
};
const SEVERITY_LABEL: Record<Severity, string> = { high: "高", medium: "中", low: "低" };

export function categoryLabel(c: Category): string {
  return CATEGORY_LABEL[c];
}
export function severityLabel(s: Severity): string {
  return SEVERITY_LABEL[s];
}

/** Markdown rendering for Claude input and the BYOAI pack. */
export function reportToMarkdown(r: DiscrepancyReport, names: Map<string, string>): string {
  const lines: string[] = ["# 雙引擎交叉比對報告", ""];
  if (r.skippedReason) {
    lines.push(`- ${r.skippedReason}`);
  } else {
    lines.push(`- 主引擎：${r.primaryEngine}；對照引擎：${r.secondaryEngine}`);
    if (r.agreement != null) lines.push(`- 一致率：${(r.agreement * 100).toFixed(1)}%`);
    if (r.coverage != null) lines.push(`- 對照涵蓋率：${(r.coverage * 100).toFixed(1)}%`);
    lines.push(`- 不一致：高 ${r.counts.high}、中 ${r.counts.medium}、低 ${r.counts.low}`);
  }
  const off = r.glossary.filter((g) => g.primaryCount !== g.secondaryCount);
  if (off.length) {
    lines.push("", "## 專有名詞出現次數不同", "", "| 名詞 | 主引擎 | 對照引擎 |", "|---|---|---|");
    for (const g of off) lines.push(`| ${g.term} | ${g.primaryCount} | ${g.secondaryCount} |`);
  }
  if (r.items.length) {
    lines.push("", "## 不一致的地方", "", "| 時間 | 講者 | 類型 | 嚴重度 | 主引擎 | 對照引擎 | 上下文 |", "|---|---|---|---|---|---|---|");
    const cell = (s: string) => s.replace(/\|/g, "／").replace(/\n/g, " ");
    for (const d of r.items) {
      lines.push(`| ${formatTimestamp(d.startMs)} | ${d.speaker ? speakerName(d.speaker, names) : "—"} | ${CATEGORY_LABEL[d.category]}${d.inDecision ? "（決策段）" : ""} | ${SEVERITY_LABEL[d.severity]} | ${cell(d.primary)} | ${cell(d.secondary) || "（無）"} | ${cell(d.context)} |`);
    }
  }
  return lines.join("\n");
}
