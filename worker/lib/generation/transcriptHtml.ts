import type { DiscrepancyReport, Discrepancy } from "../crossref/reconcile";
import { categoryLabel } from "../crossref/reconcile";
import { escapeHtml } from "../security/escape";
import { formatTimestamp, parseTimestamp, speakerName } from "../stt/segments";
import type { Segment } from "../stt/types";
import type { GenerationMeta } from "./parse";

interface Turn {
  startMs: number;
  speaker: string | null;
  text: string;
}

export function mergeTurns(segments: Segment[]): Turn[] {
  const out: Turn[] = [];
  for (const s of segments) {
    const last = out[out.length - 1];
    if (last && last.speaker === s.speaker && s.startMs - last.startMs < 120_000) last.text += s.text;
    else out.push({ startMs: s.startMs, speaker: s.speaker, text: s.text });
  }
  return out;
}

/** Wrap disputed spans in <mark class="unsure"> with the secondary engine's reading as a tooltip. */
function markUncertain(text: string, startMs: number, endMs: number, items: Discrepancy[]): string {
  const relevant = items.filter((d) => d.category !== "uncovered" && d.severity !== "low" && d.primary && d.startMs >= startMs - 2_000 && d.startMs < endMs + 2_000);
  let html = escapeHtml(text);
  for (const d of relevant) {
    const needle = escapeHtml(d.primary);
    const idx = html.indexOf(needle);
    if (idx < 0 || needle.length === 0) continue;
    const title = escapeHtml(`對照轉錄：${d.secondary || "（沒有這段）"}・${categoryLabel(d.category)}`);
    html = `${html.slice(0, idx)}<mark class="unsure" title="${title}" data-d="${escapeHtml(d.id)}">${needle}</mark>${html.slice(idx + needle.length)}`;
  }
  return html;
}

export function transcriptList(segments: Segment[], names: Map<string, string>, report: DiscrepancyReport | null): string {
  const turns = mergeTurns(segments);
  const items = report?.items ?? [];
  const lis = turns.map((t, i) => {
    const end = turns[i + 1]?.startMs ?? t.startMs + 600_000;
    const ts = formatTimestamp(t.startMs);
    return `<li id="t-${ts.replace(/:/g, "")}"><span class="ts">${ts}</span><span class="who">${escapeHtml(speakerName(t.speaker, names))}</span><span class="t">${markUncertain(t.text, t.startMs, end, items)}</span></li>`;
  });
  return `<ol>${lis.join("\n")}</ol>`;
}

/** Collapsible transcript appended to editorial/minutes records when "attach transcript" is on. */
export function transcriptDetails(segments: Segment[], names: Map<string, string>, report: DiscrepancyReport | null, lang: string): string {
  const label = lang.startsWith("en") ? "Full transcript" : "完整逐字稿";
  const note = lang.startsWith("en")
    ? "Automatic speech recognition, not hand-checked. Highlighted words are where the two engines disagreed."
    : "自動語音辨識，沒有人工校對。標色的地方是兩個轉錄引擎聽到不一樣的字。";
  return `<details class="ink-transcript" id="transcript"><summary>${label}</summary><p class="meta">${note}</p>${transcriptList(segments, names, report)}</details>`;
}

/** Insert the transcript before </article>. */
export function appendToArticle(article: string, html: string): string {
  const i = article.lastIndexOf("</article>");
  return i < 0 ? article + html : `${article.slice(0, i)}${html}\n</article>`;
}

/** Full article for transcript mode: Claude supplies title/summary/chapters; the body is deterministic. */
export function transcriptArticle(input: {
  meta: GenerationMeta;
  segments: Segment[];
  names: Map<string, string>;
  report: DiscrepancyReport | null;
  durationMs: number;
  lang: string;
  dateLabel: string | null;
}): string {
  const { meta, report } = input;
  const en = input.lang.startsWith("en");
  const chapters = (meta.chapters ?? [])
    .map((c) => ({ ms: parseTimestamp(c.start), title: c.title }))
    .filter((c): c is { ms: number; title: string } => c.ms != null)
    .sort((a, b) => a.ms - b.ms);
  const turns = mergeTurns(input.segments);
  const anchorFor = (ms: number) => {
    const t = turns.find((x) => x.startMs >= ms - 15_000) ?? turns[turns.length - 1];
    return t ? `t-${formatTimestamp(t.startMs).replace(/:/g, "")}` : "";
  };
  const speakers = [...new Set(input.segments.map((s) => speakerName(s.speaker, input.names)))];
  const verify = report
    ? report.skippedReason
      ? escapeHtml(report.skippedReason)
      : en
        ? `Cross-checked by two engines; agreement ${((report.agreement ?? 0) * 100).toFixed(1)}%. ${report.counts.high} high-priority differences are highlighted.`
        : `由兩個轉錄引擎交叉比對，一致率 ${((report.agreement ?? 0) * 100).toFixed(1)}%。${report.counts.high} 處重要差異已在文中標色。`
    : "";
  const highs = (report?.items ?? []).filter((d) => d.severity === "high");
  return `<article class="ink-record">
<h1>${escapeHtml(meta.title)}</h1>
<p class="meta">${[input.dateLabel, `${en ? "Length" : "長度"} ${formatTimestamp(input.durationMs)}`, `${en ? "Speakers" : "講者"}：${escapeHtml(speakers.join("、"))}`].filter(Boolean).join("・")}</p>
${meta.summary ? `<p class="lede">${escapeHtml(meta.summary)}</p>` : ""}
${chapters.length ? `<h2 id="contents">${en ? "Contents" : "目錄"}</h2><ol>${chapters.map((c) => `<li><a href="#${anchorFor(c.ms)}"><span class="ts">${formatTimestamp(c.ms)}</span> ${escapeHtml(c.title)}</a></li>`).join("")}</ol>` : ""}
<h2 id="transcript">${en ? "Transcript" : "逐字稿"}</h2>
<p class="meta">${verify}</p>
<div class="ink-transcript">${transcriptList(input.segments, input.names, report)}</div>
${highs.length ? `<h2 id="unsure">${en ? "Please double-check" : "需要確認的地方"}</h2><table><thead><tr><th>${en ? "Time" : "時間"}</th><th>${en ? "Primary" : "主轉錄"}</th><th>${en ? "Secondary" : "對照轉錄"}</th></tr></thead><tbody>${highs.map((d) => `<tr><td class="ts">${formatTimestamp(d.startMs)}</td><td>${escapeHtml(d.primary)}</td><td>${escapeHtml(d.secondary || "—")}</td></tr>`).join("")}</tbody></table>` : ""}
</article>`;
}
