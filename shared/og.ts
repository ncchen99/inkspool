/**
 * 1200×630 share-card layout. Pure: the caller supplies `measure(text, font)` (canvas measureText in
 * the browser, a fake in tests) and draws the returned boxes. CJK wraps per character; Latin wraps
 * on spaces; kinsoku rules keep closing punctuation off line starts.
 */
export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

export type Measure = (text: string, font: string) => number;

export interface OgCardInput {
  title: string;
  subtitle: string;
  dateLabel: string;
  siteLabel: string;
}

export interface OgTextLine {
  text: string;
  x: number;
  y: number;
  font: string;
  color: string;
}

export interface OgLayout {
  lines: OgTextLine[];
  /** Moku illustration box */
  mascot: { x: number; y: number; size: number };
  rule: { x1: number; x2: number; y: number };
  titleFontSize: number;
}

const NO_LINE_START = new Set([..."，。、；：？！）」』》〉】,.;:?!)]}%"]);
const NO_LINE_END = new Set([..."（「『《〈【([{"]);

/** Break text into wrap units: CJK chars individually, Latin words with trailing space. */
export function wrapUnits(text: string): string[] {
  return text.match(/[A-Za-z0-9][A-Za-z0-9'’.\-_/]*\s*|\s+|./gu) ?? [];
}

export function wrapText(text: string, maxWidth: number, font: string, measure: Measure, maxLines: number): string[] {
  const units = wrapUnits(text.trim());
  const lines: string[] = [];
  let line = "";
  for (let i = 0; i < units.length; i++) {
    const u = units[i]!;
    const candidate = line + u;
    if (measure(candidate.trimEnd(), font) <= maxWidth || line === "") {
      line = candidate;
      continue;
    }
    // kinsoku: pull a forbidden line-start char back onto this line; push a forbidden line-end char down
    if (NO_LINE_START.has(u)) {
      line = candidate;
      continue;
    }
    let carry = "";
    const lastChar = line.trimEnd().slice(-1);
    if (NO_LINE_END.has(lastChar)) {
      carry = lastChar;
      line = line.trimEnd().slice(0, -1);
    }
    lines.push(line.trimEnd());
    line = carry + u.trimStart();
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && line.trim()) lines.push(line.trimEnd());
  const consumed = lines.join("").replace(/\s/g, "").length;
  if (consumed < text.replace(/\s/g, "").length && lines.length) {
    let last = lines[lines.length - 1]!;
    while (last.length > 1 && measure(`${last}…`, font) > maxWidth) last = last.slice(0, -1);
    lines[lines.length - 1] = `${last.replace(/[，。、\s]+$/, "")}…`;
  }
  return lines;
}

export const OG_COLORS = { paper: "#FAF7F2", ink: "#171614", muted: "#5C574F", vermilion: "#B23A1E", rule: "#171614" };

export function layoutOgCard(input: OgCardInput, measure: Measure): OgLayout {
  const left = 84;
  const textWidth = 760;
  const lines: OgTextLine[] = [];
  let size = 64;
  let titleLines: string[] = [];
  const serif = (px: number) => `700 ${px}px "Fraunces Variable", "LXGW WenKai TC", "Noto Serif TC", serif`;
  // shrink until the title fits in 3 lines
  for (; size >= 44; size -= 4) {
    titleLines = wrapText(input.title, textWidth, serif(size), measure, 3);
    const full = titleLines.join("").replace(/…$/, "").length >= input.title.replace(/\s/g, "").length - 1;
    if (titleLines.length <= 3 && (full || size === 44)) break;
  }
  const lineHeight = Math.round(size * 1.28);
  let y = 150;
  lines.push({ text: input.siteLabel, x: left, y: 92, font: `700 26px "Fraunces Variable", "LXGW WenKai TC", "Noto Serif TC", serif`, color: OG_COLORS.vermilion });
  for (const t of titleLines) {
    y += lineHeight;
    lines.push({ text: t, x: left, y, font: serif(size), color: OG_COLORS.ink });
  }
  if (input.subtitle) {
    const sub = wrapText(input.subtitle, textWidth, `400 28px "Inter Variable", "Noto Sans TC", sans-serif`, measure, 2);
    y += 30;
    for (const s of sub) {
      y += 42;
      lines.push({ text: s, x: left, y, font: `400 28px "Inter Variable", "Noto Sans TC", sans-serif`, color: OG_COLORS.muted });
    }
  }
  lines.push({ text: input.dateLabel, x: left, y: OG_HEIGHT - 52, font: `500 22px "JetBrains Mono Variable", ui-monospace, monospace`, color: OG_COLORS.muted });
  return { lines, mascot: { x: 900, y: 300, size: 230 }, rule: { x1: left, x2: OG_WIDTH - left, y: OG_HEIGHT - 96 }, titleFontSize: size };
}
