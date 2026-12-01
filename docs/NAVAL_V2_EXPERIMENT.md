# Naval v2 experiment: Gemini 4 + Phase 15 readability (anonymized)

Run on 2026-12-02 against the public 67.9-minute Naval Podcast episode used in Phases 11–12. No new STT:
the saved Soniox + Gemini transcripts (93.3% agreement) and the 8 video stills were reused. All HTML,
transcripts and screenshots stay in gitignored `benchmarks/2026-12-01-naval-demo/`. This report holds
only measurements; it quotes no episode content.

| Variant | How it was made | Folder |
|---|---|---|
| A | Hand-made with the local `recording-to-notes-page` + `zh-tw-writing` skills (Phase 12) | `variant-a-skill/` |
| B v1 | Platform, Phase 11: Gemini 3.5 Flash-Lite writer → Claude design | `record.html` |
| B v2 (truncated attempt) | Platform, Phase 15 rules, blueprint at effort medium; the blueprint hit its token cap | `variant-b-v2-truncated/` |
| **B v2** | Platform, Phase 15: Claude blueprint (effort low, compact) → **Gemini 4 Hydrogen** prose → Claude design | `variant-b-v2/` |

Screenshots: `screenshots/full-{1440,375}.png` and `screenshots/section-{1440,375}-NN.png` in each folder.

## Cost and latency

| | B v1 | B v2 truncated attempt | **B v2** |
|---|---|---|---|
| Blueprint (Claude) | — | 46.5k out · US$1.10 | 16.0k out · **US$0.49** |
| Prose (Gemini) | 3.5 Flash-Lite · US$0.02 | 4 Hydrogen · US$0.21 | **4 Hydrogen** · US$0.20 |
| Design (Claude) | 70.4k out · US$1.65 | 53.7k out · US$1.32 | 48.8k out · US$1.18 |
| Soniox + Gemini STT + 雜支 | US$0.25 | US$0.25 | US$0.25 |
| **Total** | **US$1.92** | US$2.88 | **US$2.12** |
| Wall-clock (generation) | 671 s | 948 s | **622 s** |

v1's total excludes its own failed first attempt (US$1.37, Phase 11). Gemini 4 Neon was not used:
it only writes when there is no blueprint, and the blueprint succeeded.

## Readability and polish (measured on the rendered HTML)

| Metric | A | B v1 | B v2 truncated | **B v2** |
|---|---|---|---|---|
| Paragraphs | 52 | 45 | 159 | 116 |
| Avg CJK chars / paragraph | 82 | 120 | 56 | **71** |
| Longest paragraph (CJK chars) | 160 | 276 | 119 | 132 |
| Paragraphs over 160 chars | 0% | 24% | 0% | **0%** |
| Longest run of plain paragraphs | 6 | 5 | 7 | 7 |
| Chapters (h2) / subheads (h3) | 15 / 0 | 11 / 4 | 12 / 20 | **19 / 15** |
| Time-range kickers above chapters | 10 | 0 | 12 | **14** |
| Pull quotes | 9 | 5 | 23 | 16 |
| SVG diagrams | 4 | 4 | 4 | 4 |
| Last timestamp covered | 1:07 | 1:06 | 0:58 (chapters) | **1:07** |
| Glossary + reflection questions | yes | yes | **missing** | yes |
| TOC (sticky desktop, collapsible phone) | yes (hidden on phones) | no | yes | **yes, with start times** |
| Inline SVG favicon | no | no | yes | **yes** |
| og:image 1200×630 / twitter large card / published_time | no / no / no | no / no / yes | yes | **yes / yes / yes** |
| 375 px horizontal overflow | none | none | none | **none** |

## What changed, and what the run taught us

1. **Walls of text are gone.** v1 had a quarter of its paragraphs over 160 characters (longest 276). v2
   has none (longest 132, average 71), plus 14 accent time-range kickers and 15 accent `h3` subheads,
   matching A's scannability and adding subheads A did not have.
2. **Navigation and sharing.** v2 has the sticky TOC with chapter start times (fixed after this run: block
   ids added to every `<p>` hid the kickers from the TOC parser; the v2 HTML was rebuilt from its saved
   raw output with no model calls), an inline SVG favicon tinted with the record's accent, and complete
   OG/Twitter tags. Neither A nor v1 had these.
3. **The blueprint must be compact, and truncation must fail loudly.** At effort medium the blueprint
   for this dense four-speaker episode needed 46.5k output tokens. The first attempt was cut off by the
   old cap; the second slipped through cut off at 0:58:52, silently dropping the last nine minutes and
   the glossary. Fixes now live: effort low with one-line-per-fact notes (16.0k tokens, US$0.49 here,
   ~40% cheaper on the short sample), a larger cap, a hard reject when the blueprint stops on
   `max_tokens` (the job falls back to Gemini 4 Neon from scratch), and a logged tail-gap check.
4. **Public prices corrected.** The quote's blueprint estimate was set from this run, which moved the
   published 1-hour examples on `/pricing` to clean ≈ NT$60–70 and crafted ≈ NT$70–80 (transcript
   ≈ NT$15 unchanged). These are estimates; customers are charged actual usage under the cap shown first.
5. **Remaining gap vs A:** v2 hedges attributions inline 46 times ("（推測）"). The prompts now say to explain
   inferred attribution once in 關於這份記錄 instead; this applies to future runs, not to the v2 HTML.

## How to inspect

Open `benchmarks/2026-12-01-naval-demo/variant-b-v2/record.html` next to
`variant-a-skill/index.html` and `record.html` (v1), or compare
`screenshots/section-1440-NN.png` / `section-375-NN.png` across the three folders.
