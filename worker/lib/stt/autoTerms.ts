/**
 * Phase 17 §2.4: Soniox context terms inferred silently from what the user dropped — slide text and
 * file names — so nobody has to type a glossary. Keeps tokens that look like names, products and
 * jargon: Latin words with a capital or a digit (Cloudflare, GPT-5, NewebPay), acronyms, and
 * multi-word capitalised phrases (Garry Tan, Y Combinator), plus 「」『』-quoted CJK names. User-typed
 * terms always come first.
 */
const STOP = new Set(
  "The A An And Or Of In On At To For With From By As Is Are Be This That These Those It Its We You Your Our I My He She They Them His Her Their If Then So But Not No Yes Do Does Did Can Will Would Should Could May Might Must Here There What When Where Why How Who Which All Any Some Each Every More Most Less Few Many Much One Two Three First Last Next New Page Slide Q A Agenda Summary Thanks Thank Questions Final Draft Copy Untitled Recording Audio Video Voice Memo IMG DSC Screen Shot Screenshot".split(" "),
);

function fromName(name: string): string[] {
  const base = name.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_]+/g, " ");
  return base
    .split(/[\s\-–—·,，、()（）[\]【】]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !/^\d+$/.test(w) && !/^\d{4}[-.]?\d{2}[-.]?\d{2}/.test(w) && !/^(v|ver|final|draft|copy|img|dsc|rec|p)\d*$/i.test(w));
}

export function autoTerms(input: { userTerms: string[]; slidesText?: string | null; filenames?: string[]; max?: number }): string[] {
  const max = input.max ?? 120;
  const counts = new Map<string, number>();
  const add = (t: string, w = 1) => {
    const term = t.trim().replace(/[.:;!?]+$/, "");
    if (term.length < 2 || term.length > 60 || STOP.has(term)) return;
    counts.set(term, (counts.get(term) ?? 0) + w);
  };
  for (const f of input.filenames ?? []) for (const w of fromName(f)) if (/[A-Z0-9]/.test(w) || /[㐀-鿿]{2,}/.test(w)) add(w, 2);
  const text = (input.slidesText ?? "").replace(/^#+ .*$/gm, " ");
  // multi-word capitalised phrases first (Garry Tan, Y Combinator), then single tokens
  for (const m of text.matchAll(/\b([A-Z][\w&+.-]*(?:\s+[A-Z][\w&+.-]*){1,3})\b/g)) add(m[1]!);
  for (const m of text.matchAll(/(?<![\w-])([A-Za-z][A-Za-z0-9+.#-]*[A-Za-z0-9+#])(?![\w-])/g)) {
    const w = m[1]!;
    if (/[A-Z]/.test(w.slice(1)) || /\d/.test(w) || /^[A-Z]{2,}$/.test(w) || /^[A-Z][a-z]{2,}$/.test(w)) add(w);
  }
  for (const m of text.matchAll(/[「『]([^」』\n]{2,20})[」』]/g)) add(m[1]!);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of [...input.userTerms, ...ranked]) {
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}
