/**
 * Units for comparison: one CJK character, or one Latin/digit word. Punctuation and whitespace are
 * not units (engines disagree on them constantly and they carry no meaning for verification).
 */
export interface Unit {
  norm: string;
  /** original text of this unit plus trailing punctuation/space, for display */
  orig: string;
  /** index into a parallel time array (token index or segment index) */
  ref: number;
  /** offset of the unit in the (NFKC-normalised) input */
  pos: number;
}

const UNIT_RE = /[A-Za-z]+(?:['’][A-Za-z]+)*|\d+(?:[.,]\d+)*|[零〇一二兩两三四五六七八九十百千萬万億亿]+|\p{Script=Han}|\p{L}|\p{N}/gu;

export function toUnits(text: string, ref: number, refAt?: (pos: number) => number): Unit[] {
  const nf = text.normalize("NFKC");
  const r = (pos: number) => (refAt ? refAt(pos) : ref);
  const out: Unit[] = [];
  let last = 0;
  for (const m of nf.matchAll(UNIT_RE)) {
    const idx = m.index!;
    if (out.length > 0 && idx > last) out[out.length - 1]!.orig += nf.slice(last, idx);
    const tok = m[0];
    if (/^[零〇一二兩两三四五六七八九十百千萬万億亿]+$/.test(tok)) {
      // A numeral run is one unit normalised to digits ("一百五十" ≡ "150"), unless it is a lone
      // digit used as a word ("一起"): then each character stays its own unit.
      const nextCh = nf.charAt(idx + tok.length);
      const converted = numeralsToDigits(tok + nextCh);
      const digits = nextCh ? converted.slice(0, converted.length - nextCh.length) : converted;
      if (/^\d+$/.test(digits)) out.push({ norm: digits, orig: tok, ref: r(idx), pos: idx });
      else [...tok].forEach((ch, k) => out.push({ norm: ch, orig: ch, ref: r(idx + k), pos: idx + k }));
    } else out.push({ norm: tok.toLowerCase(), orig: tok, ref: r(idx), pos: idx });
    last = idx + tok.length;
  }
  if (out.length > 0 && last < nf.length) out[out.length - 1]!.orig += nf.slice(last);
  return out;
}

export function normalizeText(text: string): string {
  return toUnits(text, 0).map((u) => u.norm).join("");
}

const DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const SMALL_UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** Parse a run of Chinese numerals (up to 億 range) into a number; null if not a pure numeral run. */
export function parseChineseNumber(s: string): number | null {
  if (!s || !/^[零〇一二兩两三四五六七八九十百千萬万億亿]+$/.test(s)) return null;
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const ch of s) {
    if (ch in DIGIT) digit = DIGIT[ch]!;
    else if (ch in SMALL_UNIT) {
      section += (digit || 1) * SMALL_UNIT[ch]!;
      digit = 0;
    } else if (ch === "萬" || ch === "万") {
      total += (section + digit) * 10_000;
      section = 0;
      digit = 0;
    } else if (ch === "億" || ch === "亿") {
      total = (total + section + digit) * 100_000_000;
      section = 0;
      digit = 0;
    }
  }
  return total + section + digit;
}

const COUNTER = /[月號号日年天週周次頁页分秒點点個个票元塊块人位場场倍成%]/;

/** Replace Chinese numeral runs with Arabic digits ("三月十五號" → "3月15號"). */
export function numeralsToDigits(s: string): string {
  return s.replace(/[零〇一二兩两三四五六七八九十百千萬万億亿]+/g, (run, offset: number) => {
    // keep words like "一起", "一些" intact: a lone digit converts only before a counter/unit
    if (run.length === 1 && !/[十百千萬万億亿]/.test(run) && !COUNTER.test(s.charAt(offset + 1))) return run;
    const n = parseChineseNumber(run);
    return n == null ? run : String(n);
  });
}

export function numbersIn(s: string): string[] {
  return (numeralsToDigits(s.normalize("NFKC")).match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n.replace(/,/g, ""))));
}
