# Naval「Live in the Future」A/B review: skill workflow (A) vs Inkspool pipeline (B)

Benchmark: `benchmarks/2026-12-01-naval-demo/`. A = `variant-a-skill/index.html`, B = `record.html` (prose from `raw.json`, stage-1 draft `manuscript.md`). Source of truth: `variant-a-skill/compact.txt`. I checked 14 claims in A and 15 in B against it.

## Verdict

A is the better record, by a smaller margin than its look suggests. It reads like one editor's work. Its palette comes from the room (wood table, dusk window, Coke-can red). It has a sticky, timestamped TOC, chronological chapters with time ranges, and roughly 90% coverage. Most importantly, it worked out the S2/S3 diarization swap, so the Taiwan monologue, "AI jubilant" and UBR go to the right people. It still has real errors: a mistranslated "80% off", a reversed Florida Keys analogy, a host line given to Naval, and two confident "Farbood" attributions with nothing behind them.

B is longer (11.7k vs 9.1k CJK characters) and more detailed where it covers something. It wins on several specific points: zh-first pull quotes, an inline full transcript, a stronger commodity diagram and error-compounding chart, and correct computed readouts. But it gives the whole geopolitics chapter and the "civil war" quote to Garry Tan when they are Naval's, and it reverses the closing AI-art disagreement. It flags those doubts in an appendix but states them as fact in the prose. The visual system is the base template with new hex values. There is no navigation for 68 minutes, and the "about" section leaks pipeline internals. Most of B's problems trace to three prompt decisions (structure by topic, "preserve the writer's attributions", and a writer that delivered 40% of its length target) rather than to model quality.

## Scores (1–5)

| Dimension | A (skill) | B (platform) |
|---|---|---|
| 1. Tone & design-system expressiveness (light + dark) | 4 | 2.5 |
| 2. Photo integration & caption honesty | 3.5 | 3 |
| 3. Prose depth, clarity, voice, coverage | 4 | 3.5 |
| 4. SVG diagrams & visual storytelling | 3 | 3.5 |
| 5. Long-form pacing & navigation (incl. mobile) | 3.5 | 2 |
| Speaker-attribution honesty | 4 | 2 |
| Factual accuracy (spot-check) | 3.5 | 2.5 |

## 1. Tone & design system

**A.** Its tokens are named after things in the room (`--wood`, `--dusk`, `--can`), with a full dark remap (`#171411` paper, `#E3A56C` accent) that keeps the late-night warmth. Headings are set in Song (Noto Serif TC / Songti), and the type is restrained: an h2 plus a mono time stamp, and hairline TLDR columns (`section-1440-00-top.png`, `-01.png`). Weak points: the pull quotes lead with large English italic and put the zh gloss second, which is backwards for a zh-TW reader (`section-1440-01.png`). There are no inline uncertainty marks. The mobile h2 breaks as 「以／及軟體被吃掉之後」 because `keep-all` is missing (`section-375-05.png`).

**B.** The `<inkspool-style>` override changes the base hexes slightly (`--paper #F3F0EA` vs `#FAF7F2`, vermilion `#C8372D` vs `#D94B2B`), keeps cobalt and adds walnut. That makes three accents, while `ART_DIRECTION` itself asks for a "single low-chroma accent" for contemplative podcasts. Nothing is sampled from the photos. The `--serif` stack is Fraunces + LXGW WenKai TC, and WenKai's Japanese-derived glyphs render 為 as 爲 in pull quotes and serif bold (「因爲憤怒」 in `section-1440-03.png`, 「他認爲」 in `section-1440-04.png`). Those are not Taiwan standard forms. Fraunces' soft display Latin next to CJK makes the H1 lumpy (`section-1440-00-top.png`). The heavy `border-top:2px solid var(--ink)` on every `.chart` reads as default chrome. Seven beige `mark.unsure` chips in body text are honest but noisy (`section-1440-05.png`). B does get one thing right that A gets wrong: zh-first pull quotes with the English in small italic underneath.

## 2. Photos & captions

Timestamp alignment (still time vs what the transcript says at that moment):

| Still | A caption | B caption |
|---|---|---|
| 0:13:55 (hero) | "Garry can't afford his OpenClaw" joke (0:13:57) ✓ | Describes the 0:00:28 "everyone's drinking" line and gives it to the host. It was S2 (Naval) ✗ |
| 0:02:30 | 100k tokens / 90,000× ✓ | same ✓ |
| 0:08:12 | Labs say nothing left for humans ✓ | "又氣又怕" (0:08:19) ✓ |
| 0:19:38 | Paul Buchheit line (~0:19:10, close) | "Welcome to my TED Talk" (0:19:48) ✓, more precise |
| 0:36:47 | Star Trek / holodeck ✓ | not used |
| 0:42:30 | Linux / open-source lead ✓ | Linux plus "limited resources" (0:42:30) ✓ |
| 0:59:39 | "centrist Democrat" ✓ | ✓ |
| 1:05:22 | Pokémon trainers ✓ | ✓ |

Placement: A puts the 0:59:39 still under the 1:02–1:07 chapter, stacked next to the 1:05:22 still, and leaves the California chapter it belongs to without an image. B moves the 0:19:38 still into its last chapter (the AI-writing debate was relocated there), so a 0:19 photo sits among 1:05 content.

Identity: neither names anyone from the image. Both mention the ABEL shirt only as an observation, which is good restraint. But both put "對應 Garry Tan 談…" under a single-person close-up at 0:02:30, which tells the reader the man pictured is Garry. That is unverified. A at least says in its about section that "照片…不代表畫面中就是正在說話的人". B has no such note.

## 3. Prose, voice, coverage

Coverage across about 39 substantive segments: A covers about 36 (~92%). It misses the Anthropic "breadline" joke, the UTC bedtime anecdote, and ASML/Huawei. B covers about 33 (~85%). It misses the Claude Code tipping point (0:23:11), the "advantage half-life" point (0:35:05), AI legibility (0:40:45), COVID/bioweapons (0:12:41), and the whole California, Venezuela and guns run (1:00–1:02). Within what it covers, B keeps more specifics: ASML's "184 台", Cowork/Hermes, Mamdani, Anduril/Saronic, the 12-month open-weights proposal, Patrick Collison.

Voice: A is consistently plain Taiwanese prose (「話題一開就是 AI」, 「Naval 不買單，下了一個戰書」). B still carries the Gemini draft's AI-ish framing sentences: 「隨著 AI 能力逼近人類頂尖水準，社會上也開始出現所謂…」, 「然而，兩人也坦言，社會大眾的恐懼是真實存在的」 (that sentence is not in the source), 「在後半段的談話中，話題轉向…」, 「Garry 抱持較為務實甚至悲觀的看法」. B's topic structure also breaks the causality of the conversation: Star Trek (0:36) comes before the data-center protests (0:09) in the same chapter.

A's own weakness: its zh glosses go beyond the English they sit under. The herd quote and the "displaced" quote each add a sentence that is not in the quoted line.

## 4. SVG & visual storytelling

- **Inference growth (both):** both put magnitudes (1×…100,000×) on the x-axis and also label the ends "現在" / "約三年後", with an unlabeled y-axis. Time and magnitude are mixed on one axis, so the chart encodes nothing (A `section-1440-01.png`, B crop of `full-1440.png` y≈2400). B's 24/36-month readout is correct (300×/yr, 1.46-month doubling; 45×/yr, 2.19 months), and that readout is the only useful part.
- **Error compounding:** both compute 0.999^100 = 90.5% and 0.9^100 = 0.0027% correctly. B's decay curve with a moving cursor shows *why* errors compound. A's two bars only show the end state, though the rendering is clean.
- **Commodity diagram:** B is better. Hardware and software share a hatch for "commoditized", AI research is solid, arrows show value flowing to hardware, and the toggles show the details. A's is three static boxes.
- **Gratuitous or empty:** B's "假設使用者人數" slider multiplies a made-up number. A's agriculture-vs-now bar admits that only one bar holds data. Both are labelled 示意, but neither helps the reader understand anything.
- **Interactivity:** A's tabbed "four theories" panel is a nice replacement for a list (B uses a well-styled bullet list). Both are fine on dark mode via `var()`.
- **Mobile (both):** a 640-unit viewBox shrinks 12–13px SVG text to about 6–7px at 375 wide (A `section-375-05.png`).

## 5. Pacing & navigation

A has a sticky TOC with time codes and an active state, plus `start–end` stamps on every h2 (overlapping: s3 runs 0:14–0:22, s4 0:18–0:24). The TOC is `display:none` below 900px with no replacement, so mobile readers get nothing. B has no TOC, no chapter timestamps, and six long chapters over 68 minutes. It does end with a collapsible full transcript with timestamps, which A lacks entirely and which is the best verifiability feature in either variant. But the transcript shows raw 講者3 labels with no mapping, so it still says S3 for Naval after the swap.

## Speaker attribution

After about 0:32, S3 = Naval and S2 = Garry. A resolved this and explains its anchors in 「關於這份記錄」. B's about section admits the problem, and its 「沒把握」 list asks seven attribution questions. Yet the prose keeps the writer's wrong names, because `buildDesignUserText` tells the designer to 「忠實保留…講者歸屬」. The result is the worst combination: a confident wrong name in the body and a doubt in the appendix.

## Factual errors

**A**
1. "Naval 換算成「五個數量級」". It was the host (S1, 0:03:17).
2. Tab panel "打八折當 API 賣". "80% off" is 打兩折.
3. "就像中國想替我們守佛羅里達群島". The source says China defending the Florida Keys *from* us; A reverses the analogy.
4. "中共其實非常內向". "Internally focused" means 專注內政, not introverted.
5. "現在又多了法規保護". "Regulatory capture" is 監管俘虜, not protection.
6. Byline "Naval 主持" with three guests. The intro is by an unnamed host (S1) and five people are at the table. This contradicts A's own uncertainty note.
7. Gives the 0:35:05 "advantage time contraction" point and the 0:39:21 "Codex Markdown to my devs" line to Farbood. They are S1, which A itself says mixes several people; this breaks A's own "write 一位來賓 if unsure" rule.
8. Surnames Francis and Nivi are not in the audio (B correctly flags this).
9. The 0:59:39 still is placed in the wrong chapter.

**B**
1. The entire 0:53–0:58 geopolitics chapter ("Garry 抱持較為務實甚至悲觀的看法", ASML, Taiwan conscription, Ricardo) is Naval's.
2. The "civil war" quote (0:57:36) is credited to Garry; it is Naval's.
3. "AI jubilant" credited to Garry. It is Naval, in the same turn as "my tweet" (0:35:48).
4. UBR credited to Daniel. It is Garry (1:02:45).
5. 1:06: "uninterested once I know it's AI" credited to Garry, with the "it's just shitty now" rebuttal going to "另一方". This is reversed.
6. Meta "sweatshop / data labelers" credited to Garry. It was S1 (0:49:21, 0:50:01).
7. "Garry Tan 與 Daniel 認為…員工會是 GPU". It was S3/Naval (0:47:16).
8. "Naval 補充：一百年前…50%". It was S1 (0:10:20).
9. Hero caption gives the drinking line to the host; it was S2/Naval. The caption also describes 0:00:28, not 0:13:55.
10. "Paul Bukitism" is left garbled in the prose (Paul Buchheit).

## Prioritized platform gaps

### P0

**P0-1. Diarization swaps are not resolved, and the designer is told not to fix attributions.**
- *Evidence:* B errors 1–7. The writer's draft already credits Taiwan and UBR wrongly (`manuscript.md`).
- *Change:*
  - (a) In `hybrid.ts` `buildDesignUserText`, change 「忠實保留…講者歸屬」 to: attributions must be re-verified against `<transcript>`. When anchors contradict the draft, fix the prose. When neither reading is supported, write 「一位來賓」 in the prose and ask in 「沒把握」. Never use a name and `mark.unsure` together.
  - (b) Add a step to `SYSTEM_PROMPT` 「怎麼讀」 and to `WRITER_SYSTEM` 「誠實」. Build a time-windowed label→person map from anchors: self-reference ("my tweet", "I worked at Microsoft"), direct address ("…, Daniel"), intros, and stated roles. Explicitly check whether a label changes identity mid-recording. Emit the map in `<design_notes>` (e.g. `講者3: 0:00–0:32 Garry；0:32– Naval`).
  - (c) Have `transcriptHtml.ts` accept that windowed map so the inline transcript shows names per segment instead of raw 講者N.

**P0-2. The stage-1 writer under-delivers and its skeleton becomes a ceiling.**
- *Evidence:* `targetChars` = 9,000 for 67.9 min, but the manuscript is 3,571 characters (40%). Claude then tripled it to 11.7k from the transcript while keeping Gemini's six-chapter outline, attributions and framing sentences.
- *Change:* in `GeminiManuscriptWriter`, after `stripInventory`, reject drafts under 0.7×`targetChars` and retry once with 「你交了 N 字，目標 M」. If it is still short, or the audio is over 45 min, fall back to the Claude-only path (`SYSTEM_PROMPT` + `buildUserText`), since the designer is effectively writing anyway.

**P0-3. "Structure by topic, not by time" is wrong for long podcasts.**
- *Evidence:* Star Trek (0:36) comes before the data-center protests (0:09); the AI-writing debate (0:14) appears after 1:04. The 0:19:38 photo lands in the last chapter. No chapter timestamps.
- *Change:* in `genre.ts` `GENRE_GUIDE`, podcast bullet: chronological chapters of about 5–12 minutes. When a topic comes back later, cross-reference it inline (「0:38 又繞回這題」) instead of moving it. Make `SYSTEM_PROMPT` structure item 3 genre-conditional, and require every h2 to be followed by `<span class="ts">start–end</span>`.

### P1

**P1-4. No navigation for long records.**
- *Change:* in `standalone.ts`, post-process `<article>`: build a TOC from `h2[id]` plus the first `.ts` after each heading. Show it as a sticky sidebar at ≥1100px and as a collapsed `<details class="ink-toc">` under the meta line on mobile (avoid A's `display:none`). Add the CSS to `recordCss.ts`. Only for records over 20 min or with more than 4 h2s.

**P1-5. Art direction collapses to a tinted default.**
- *Evidence:* B's override is a near-copy of the base hexes, with three accents.
- *Change:*
  - In `ART_DIRECTION`, require a first-line CSS comment `/* direction: 3 words; colors: #hex←object in photo, … */`, a single accent for the contemplative tone, and an override of at least one non-color token.
  - In `recordCss.ts`, expose more tokens: `--measure`, `--leading`, `--pull-size`, `--photo-frame`, `--chart-rule`.
  - In `claude.ts` (after parse), log a "tinted-default" warning when every overridden hue is within about 15° of the base.

**P1-6. LXGW WenKai TC renders non-Taiwan glyph forms (為→爲).**
- *Change:* in `recordCss.ts`, change `--serif` to `"Noto Serif TC","Songti TC",serif` (Fraunces only for Latin via `unicode-range`, or drop it). Update `FONT_STYLESHEET` to load Noto Serif TC instead of WenKai, and update the font list in `SYSTEM_PROMPT` 「視覺與 HTML」.

**P1-7. Pipeline internals and unresolvable doubts leak to readers.**
- *Evidence:* 「撰稿人的紀錄稿沒有附這 6 處的細節」, 「紀錄稿原寫 4 萬」, and 13 「沒把握」 items, most of them answerable from the transcript.
- *Change:* in `buildDesignUserText` and `SYSTEM_PROMPT` items 6–7: never mention 撰稿人, 紀錄稿 or 排版時. 「沒把握」 should hold at most about 6 items, and only questions a participant could answer that the transcript cannot settle.

**P1-8. Captions imply identity, and the hero caption borrows another timestamp.**
- *Change:* add to `roster.ts` `PHOTO_CAPTION_RULES`: for a single-person close-up, do not name the speaker of that moment in the caption (write 「這時正在聊…」). The hero caption must also describe its own timestamp. Add a fixed line to 「關於這份記錄」 that stills show the moment, not necessarily the speaker.

**P1-9. Chart semantics.**
- *Evidence:* the axis mixing in both 90,000× charts; the user-count slider.
- *Change:* add to `SYSTEM_PROMPT` 「## 圖」:
  - one variable per axis;
  - no interactive control whose only input is an invented number;
  - a readout of derived numbers is preferred over a decorative curve;
  - at 375px SVG text must be ≥11px (keep viewBox width ≤420 or provide a narrow variant).

### P2

**P2-10. AI-ish transitions survive the edit.**
- *Change:* add 「隨著…」 sentence openers, 句首「然而，」, 「話題轉向」, 「眾人」, 「探討」 and 「深度」 to both banned lists (`WRITER_SYSTEM` §1 and designer edit #4). Add a regex lint in `claude.ts` that sends one fix-up turn when it finds more than 3 hits.

**P2-11. Coverage holes in long audio.**
- *Change:* in `buildDesignUserText`, add a "coverage pass": list the transcript minutes each chapter draws from, and add a paragraph for any substantive stretch of 3 minutes or more that is missing (here 1:00–1:02 California and 0:40 legibility).

**P2-12. Cross-check noise.** All six "high" items are 1/one or 3/three.
- *Change:* in `crossref/normalize.ts` `numbersIn`, normalize number words (en one–twenty, zh 一–十) before diffing in `reconcile.ts`.

**P2-13. Keep B's wins and make them standard.**
- *Change:* codify zh-first pull quotes, with the English below and a translation of only the quoted span, in `GENRE_GUIDE` (the podcast bullet currently says 「英文原句旁附中文」, which is ambiguous).
