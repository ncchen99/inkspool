# Phase 26 — real runs of the all-Claude pipeline (2026-12-11)

Branch `claude/claude-only-pipeline` (draft PR #1), run locally with `scripts/bench-harness.ts` and the
production keys in `~/.config/inkspool/secrets.env`. Claude calls go through Bedrock (`CLAUDE_PROVIDER=bedrock`,
us-east-1). Crafted tier, standard depth. Outputs stay in the gitignored `benchmarks/2026-12-11-*`.

The bench script now routes through the Worker's own `config(env)` / `architect()` / `manuscriptWriter()`
(wrangler.jsonc vars, then the environment on top), runs the writer and the design system in parallel as
`pipeline.ts` does, and quotes with the same fields as `computeQuote`. So "baseline" is today's production
routing (Gemini 4 Neon blueprint + writer, Opus design system, Sonnet sections), not the older Phase 24D setup.

Setups compared:

| Name | Env |
|---|---|
| baseline | production defaults |
| all-sonnet | `WRITER_PROVIDER=claude BLUEPRINT_MODEL=global.anthropic.claude-sonnet-5-5 DESIGN_MODEL=global.anthropic.claude-sonnet-5-5` |
| haiku-blueprint | as all-sonnet, `BLUEPRINT_MODEL=global.anthropic.claude-haiku-5-5` |

## 1. Lecture: 塞掐 Side Chat E435 — Ryo Lu (75.2 min, Mandarin)

`https://www.youtube.com/watch?v=L-bVNuS1x2k`, 3 speakers, 705 turns, 8 stills from the video.

STT: Soniox only. The Gemini cross-check failed with **402 "prepayment credits are depleted"**, and so did the
grounded name check (verify-entities returned nothing). The baseline could not run on this lecture: its
blueprint and writer are Gemini. Section 2 is the same-input comparison with the baseline.

| Setup | Blueprint | Writer | Claude design | **Models** | + Soniox + misc | Wall | Sections | QA |
|---|---|---|---|---|---|---|---|---|
| all-sonnet, attempt 1 | US$0.184 | — | — | US$0.184 | — | 79 s | **0** (see §3.1) | stopped |
| all-sonnet, attempt 2 | US$0.195 | US$0.318 | US$0.537 | **US$1.05** | US$1.28 (NT$41) | 244 s | 7 | clean |
| haiku-blueprint | US$0.014 | US$0.285 | US$0.509 | **US$0.81** | US$1.03 (NT$33) | 247 s | 6 | 1 soft (`tags_unbalanced`) |

Quote shown before the job: all-sonnet est US$2.14 / cap US$4.42; haiku est US$1.59 / cap US$3.49. Actual model
spend was about half the estimate.

Output: all-sonnet 19.3k characters of body, 18 chapters, 4 SVG, 8 photos; haiku 17.4k, 16 chapters, 3 SVG, 8
photos. Spot checks against the transcript (hosts Mia and Fox, 哈爾濱 → 蒙特婁, the jazz-band metaphor, Cursor
20 → 1,200 people, Grok applying for the Gold Card, "two hours" promise) all hold. Both records write the
music app as "Ardio" (the STT spelling); it is **Rdio**. That is exactly what the Gemini name check is for.

## 2. Same input, all three setups: Naval Podcast (67.9 min, English)

Saved Phase 11 transcript (Soniox + Gemini secondary) and the 7 stills placed in Phase 24D.

| Setup | Blueprint | Verify | Writer | Claude design | **Models** | Paid to Google | Wall | Chapters | QA |
|---|---|---|---|---|---|---|---|---|---|
| baseline | US$0.456 (Gemini) | US$0.008 | US$0.569 (Gemini) | US$0.884 (Opus 0.490 + Sonnet 0.394) | **US$1.92** | US$1.03 (54%) | 452 s | 13 | 1 soft |
| all-sonnet | US$0.277 | US$0.009 | US$0.350 | US$0.584 | **US$1.22** | US$0.01 | 342 s | 22 | clean |
| haiku-blueprint | US$0.022 | US$0.009 | US$0.329 | US$0.528 | **US$0.89** | US$0.01 | 328 s | 14 | clean |

With Soniox (US$0.113) and misc (US$0.10): NT$68 → NT$46 → NT$35 at 32 TWD/USD. The secondary Gemini STT
(~US$0.19/h) is not in these numbers (transcript reused) and is the same for every setup.

Quality (read side by side, screenshots at 1280 and 390 px, no horizontal scroll in any):

- **Speaker attribution.** The Gemini blueprint commits to label swaps it cannot anchor ("Naval" for 講者2
  across 0:01–0:38) and spells Gary for Garry. Sonnet leaves unanchored turns as 「一位來賓」 and names people
  only where someone is addressed by name. Haiku does the same but floats a guest "Nathan" from one line
  (marked unconfirmed in the blueprint, not used in the body).
- **Coverage.** Sonnet's writer kept more examples and numbers (19.9k chars vs 17.7k baseline) and puts a
  timestamp on each 30-second point. Its blueprint splits into 22 chapters, some with overlapping ranges
  (0:04:01–0:10:00 contains 0:06:41–0:08:20).
- **Design.** Sonnet's design system is as tidy as Opus's in this sample: same mood, masthead, 30-second grid,
  charts render. Baseline TOC has stray `0:00:37` stamps on 延伸思考 / 沒把握的地方; Sonnet's 11 pull quotes are
  more than the brief needs.

## 3. Findings for the PR

1. **Sonnet blueprint can break the chapter timestamps (blocker for switching).** On the lecture, attempt 1
   wrote `0:02–0:06` meaning h:mm. The parser (`qa.ts` chapter regex) reads that as m:ss, so all 14 chapters
   fall inside the first two minutes and `planSections` returns []. The bench stops; production would quietly
   take the single-pass design path for a 75-minute recording (`pipeline.ts` plan step). Attempt 2 was fine.
   Fix before enabling: require `H:MM:SS` in the blueprint prompt and reject/repair a blueprint whose last
   chapter ends far before the recording does.
2. **The Gemini key is out of prepaid credit** (402 on gemini-4-neon and gemini-3.5-flash-lite, 2026-12-11).
   The same key is in the production secrets, so inkspool.app is currently running on fallbacks: no secondary
   STT, no name check, Gemini blueprint → Sonnet, Gemini writer → designer writes the prose. The all-Claude
   setup still depends on Gemini for exactly those two checks.
3. **Cost.** Real model spend is 36–58% below the baseline and nearly all of it is Bedrock credit. The quote
   overestimates the Claude setups by about 2×; the PR's NT$70 / NT$54 table comes from `quote()`, the real runs
   were NT$41–46 / NT$33–35.
4. **Haiku blueprint** costs US$0.01–0.02 and produced a usable plan twice. Worth keeping as the cheap option,
   but it needs the same timestamp guard as Sonnet.

## Reproduce

```bash
npx esbuild scripts/bench-harness.ts --bundle --platform=node --format=esm --outfile=/tmp/bench-harness.mjs
bash -c 'set -a; source ~/.config/inkspool/secrets.env; set +a; WRITER_PROVIDER=claude \
  BLUEPRINT_MODEL=global.anthropic.claude-sonnet-5-5 DESIGN_MODEL=global.anthropic.claude-sonnet-5-5 \
  node /tmp/bench-harness.mjs --transcript <transcript.json> --photos <dir> --out benchmarks/<name>'
```

## 4. Rerun on 26c6b03: Ryo Lu lecture, all three setups, same input (2026-12-12)

Input for every setup: the Soniox transcript from §1 plus a Gemini cross-check transcript (gemini-3.5-flash-lite),
the same 8 stills, title and terms. Gemini was working for every stage this time (the key's billing account
needed a prepay balance above zero; its eligible GCP credits are applied to usage first). The name check ran
in all three. Each setup's blueprint was written once; everything after it (name check → writer ‖ design
system → section renders → QA) ran again because the name check feeds the writer and the designer.

### Cost per lecture (NT$, 32 TWD/USD)

| Stage | baseline | all-sonnet | haiku-blueprint |
|---|---|---|---|
| Soniox STT | 4.0 | 4.0 | 4.0 |
| Gemini cross-check STT | 1.3 | 1.3 | 1.3 |
| Blueprint | 9.5 (Gemini 4 Neon) | 6.6 (Sonnet 5.5) | 1.0 (Haiku 5.5) |
| Name check (Gemini + Search) | 0.3 | 0.3 | 0.3 |
| Prose writer | 13.2 (Gemini 4 Neon) | 9.4 (Sonnet 5.5) | 10.8 (Sonnet 5.5) |
| Design system | 16.1 (Opus) + **17.0 failed attempt** | Sonnet, in the line below | Sonnet, in the line below |
| Section renders (Sonnet) | 11.8 | 16.2 (incl. design system) | 19.4 (incl. design system) |
| Misc | 3.2 | 3.2 | 3.2 |
| **Total** | **76.4** (59.4 without the retry) | **41.0** | **40.0** |
| Paid to Google | 24.3 | 1.6 | 1.6 |
| Quote before the run: estimate / cap | 108 / 192 | 66 / 162 | 56 / 131 |

- Baseline: the first Opus design-system call stopped at `DESIGN_SYSTEM_MAX_TOKENS` (24,000 output) without
  `<article class="ink-record">`; the retry (what `stageDesignSystem` does with a retryable format error)
  passed. Neither Sonnet design system came near the cap here or in §1–2 (7 runs).
- The recalibrated quote is still above the actual cost: about 1.6× for all-sonnet and 1.4× for haiku (whole
  receipt). The baseline's 108 covered even the retry.
- Haiku was not cheaper than Sonnet on this lecture: its blueprint planned 15 chapters (Sonnet 13, Gemini 9),
  so the designer rendered more. Its blueprint also took 246 s (Sonnet 93 s, Gemini 111 s).

### Structure, clocks, QA

| | baseline | all-sonnet | haiku-blueprint |
|---|---|---|---|
| Blueprint chapters → sections | 9 → 5 | 13 → 6 | 15 → 6 |
| `normalizeChapterClocks` rewrite | no | no | no |
| Body characters / h2 / SVG / photos | 15.5k / 12 / 3 / 8 | 18.6k / 17 / 4 / 8 | 20.6k / 19 / 3 / 8 |
| QA pass 1 | soft `tags_unbalanced` | soft `tags_unbalanced` | clean |
| Repairs / fallbacks | 0 / 0 | 0 / 0 | 0 / 0 |
| Mobile (390 px) horizontal scroll | none | none | none |

All three blueprints wrote H:MM:SS ranges, so the clock rewrite never fired; it stays a guard.

### Quality

- **Speakers.** A clean three-person recording (Ryo Lu, hosts Mia and Fox), and all three setups map the labels
  correctly with anchors. Only the Gemini blueprint noticed that the teaser line at 0:00:43 is Fox's, though the
  teaser labels it 講者2.
- **Names.** The name check fixed Ardio → Rdio, Break Vector → Bret Victor, Cat → Cat Wu / Boris Cherny,
  陳世俊 → Steve Chen 陳士駿 and Versault → Vercel where a blueprint flagged them. Baseline and all-sonnet print
  Rdio (all-sonnet keeps "Ardio" once, in the note explaining the fix). Haiku's blueprint did not flag Ardio,
  so its record still says "Ardio" twice. Haiku's check also turned "Strix" (1:14:30) into Threads, which the
  record hedges as unclear.
- **Coverage.** Each record covers all 11 chapters in the episode description (Bill Gates dream, agile, the
  Asana vision video, Notion blocks, the "contain everything" tool, Ian's two-hour promise, Cursor's growth,
  Taiwan and the Gold Card, ryOS, designer jobs, computer history). Baseline is the tightest (15.5k); the two
  Claude writers keep more examples and dialogue (18.6k, 20.6k), and Haiku's extra chapters split some
  stories thinly.

### Recommendation

all-sonnet: NT$41 against NT$59–76 for today's setup, nearly all on Bedrock credit, equal or better on
speakers, names and coverage, and no design-system cap failure. Haiku saves nothing on a lecture like this and
misses names its blueprint does not flag.

Other problem seen in this round (already in production): the Gemini cross-check transcript stops early: it
covered 0:00–6:28 of 75 minutes here and 0:00–2:04 of the Naval podcast. It still produced 5 high-severity
discrepancies, but the rest of the recording is never cross-checked.

## 5. Gemini cross-check transcript: why it stopped early, and the fix (2026-12-12)

The cross-check "covering only 0:00–6:28" in §1–4 was partly the bench script: it passed no duration, and
`geminiWindows()` makes one window when the length is unknown. Production reads the length from the upload
(75:09 for this file), so it does get every window. But with the length supplied, Flash-Lite still failed:

| Ryo Lu, 75 min, Gemini cross-check | windows | agreement with Soniox | output tokens | cost |
|---|---|---|---|---|
| gemini-3.5-flash-lite, 15-min windows | 6 | 0.092 | 7.6k | ≈ US$0.07 |
| gemini-4-hydrogen, 15-min windows | 6 | 0.921 | 45.7k | ≈ US$1.65 |
| **gemini-4-hydrogen, 30-min windows** | 3 | **0.918** | 38.3k | **≈ US$0.94** |

Flash-Lite cannot find a time range inside a long file: asked for 0:30:00–0:32:00 it re-transcribes the
opening minutes and stamps them 0:30:00 (with thinking "minimal" or "low"). 4 Hydrogen and 4 Neon start at
the right place and match Soniox word for word. The API rejects `video_metadata` clipping for audio, so the
whole file is attached to every window and billed each time; that is why fewer, longer windows are cheaper.

Changes (this commit):
- `GEMINI_MODEL` → `gemini-4-hydrogen` (also the default in `config()`); the quote and receipt price the
  cross-check at `GEMINI_MODEL`'s own rates instead of fixed Flash-Lite rates.
- `GEMINI_WINDOW_MINUTES` 15 → 30, and a last window under 3 minutes joins the one before it.
- The secondary engine gets the primary transcript's duration when the upload's container gave none, so it
  can never fall back to a single window again.
- Public 1-hour price examples (`src/content/legal.ts`) follow the quote engine: transcript NT$25–30
  (was 15), clean NT$60–70 (was 50–65), crafted NT$90–105 (was 85–100), about NT$10 more per hour.
