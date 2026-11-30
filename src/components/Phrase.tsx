import { useMemo } from "react";
import { useMaybeI18n } from "../lib/i18n";

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("zh-Hant", { granularity: "word" }) : null;

/** Split CJK text into word-level chunks so headings break between words, never mid-word (「網站搬／家」). */
export function phraseChunks(text: string): string[] {
  if (!segmenter || !/\p{Script=Han}/u.test(text)) return [text];
  const out: string[] = [];
  for (const { segment } of segmenter.segment(text)) {
    // keep punctuation glued to the word before it
    if (out.length && /^[\p{P}\s]+$/u.test(segment)) out[out.length - 1] += segment;
    else out.push(segment);
  }
  return out;
}

/** Split at clause punctuation (，、：；) so each clause prefers to stay on one line. */
export function clauses(text: string): string[] {
  return text.match(/[^，、：；,]+[，、：；,]?/gu) ?? [text];
}

/** Phrase-aware heading text: clauses stay together when they fit, and never break mid-word. Latin passes through. */
export function Phrase({ children }: { children: string }) {
  const locale = useMaybeI18n()?.locale;
  const parts = useMemo(() => clauses(children).map(phraseChunks), [children]);
  if (locale === "en" || !/\p{Script=Han}/u.test(children)) return <>{children}</>;
  return (
    <>
      {parts.map((chunks, i) => (
        <span key={i} className="phrase">
          {chunks.map((c, j) => (
            <span key={j} className="phrase">
              {c}
            </span>
          ))}
        </span>
      ))}
    </>
  );
}
