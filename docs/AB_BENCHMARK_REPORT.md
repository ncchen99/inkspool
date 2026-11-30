# Phase 10 — A/B quality benchmark (anonymized)

Run on 2026-11-30/12-01 against the same real phone recording used by the Phase 5 real-audio E2E
(19.1 min, two speakers, quiet, mixed Mandarin/English). All outputs, transcripts and screenshots stay in
`benchmarks/2026-11-30/` (gitignored). This report holds only scores, measurements and the
changes they led to. It quotes no meeting content.

## Variants

| | How it was made |
|---|---|
| **A — local skill baseline** | `recording-to-notes-page` + `zh-tw-writing` by hand in a Claude session: read the whole Soniox transcript, write, draw SVGs, lint, check facts twice. The NotebookLM cross-check and the htmldrop/zipl publishing steps were skipped: they drive the browser and publish publicly |
| **B — Inkspool as shipped** | `scripts/render-record.ts` with live keys: Soniox + Gemini STT → cross-check → Gemini manuscript → Claude design → sanitize → standalone HTML |
| B2 | B with the improved writer prompt (inventory checklist + length floor + stricter honesty/voice rules) |
| B3 | Claude-only (`--no-writer`): Claude writes and designs (reference point) |
| **B4 — Inkspool after fixes** | B2 + the design stage gets the primary transcript as an editing reference (restore dropped details, drop outside facts, name speakers by role, de-AI phrasing) |

Every B variant used the same Soniox transcript. Gemini STT failed in B (see bug 1 below) and was
overloaded (503) on the retry, so no variant had a second transcript to cross-check against. The
writer always ended up on `gemini-3.5-flash-lite`, because `gemini-3.8-flash` was overloaded throughout.

## Measurements

| | A | B | B2 | B3 | B4 |
|---|---|---|---|---|---|
| Body length (CJK chars, excl. attached transcript) | 3,028 | 1,439 | 2,459 | 3,586 | 3,447 |
| Wall-clock | ~45 min of agent work | 224 s (incl. STT) | 456 s* | 385 s | 406 s* |
| Cost | Soniox ≈ US$0.03 + a long Claude session | US$0.51 | US$0.56 | US$1.07 | US$0.91 |
| Claude output tokens | — | 17.3k | 18.7k | 44.9k | 35.0k |
| SVG figures / interactive controls | 3 / 2 | 3 / 12 | 3 / 12 | 4 / 22 | 3 / 15 |
| 375 px horizontal overflow | none | none | none | none | none |
| Key examples kept (of 14 tracked in A)** | 14 | 5 | 12 | 14 | 14 |

\* includes 1–4 minutes of the writer retrying an overloaded `gemini-3.8-flash` before Flash-Lite.
\** Tracked: the opening analogy, two health/finance examples with their arithmetic, a product idea one
speaker proposed on the spot, a civic-tech example and its counter-example, the "ten AGIs" question,
the "picture of success" questions, four steps of a history-of-AI story (data bet, crowd labelling and
its numbers, competition, GPU/Transformer chain), the gap example with its numbers, and the closing question.
Counted with a keyword check on the generated article (not the attached transcript), so it is a
floor: B paraphrased a few items (for example the opening analogy) without the keyword.

## Rubric (1–5)

| Dimension | A | B | B4 | Notes |
|---|---|---|---|---|
| 1 Audio & transcript fidelity | 3 | 3 | 3 | Same Soniox transcript everywhere. No second engine in this run, so no cross-check. Inkspool's Gemini secondary was silently broken (bug 1) |
| 2 Prose readability & voice | 5 | 2 | 4 | B compressed a 19-minute talk to ~1,400 characters, dropped half the examples, and used AI phrasing (流於、徹底改變、奠定基礎、「無指派之…」). B4 keeps the detail and the source's voice, though a few writer sentences still read generic |
| 3 Structural clarity | 4 | 3 | 4 | B's 進度 section said 「無」 three times and missed the proposed idea. B4 has role names (老師／學生, marked as inferred) and a progress section with the idea, who raised it and its status |
| 4 Visual & diagram craft | 3 | 4 | 5 | Inkspool's design stage is already stronger than the hand-made baseline: interactive timeline, Venn chart with tabs, gap stepper, stat callouts. The sanitizer fix from Phase 9B keeps the SVGs intact |
| 5 Speed, cost & friction | 2 | 5 | 4 | B4 costs US$0.40 more than B, still below Claude-only, and needs no manual work |
| 6 Editability & shareability | 2 | 5 | 5 | A is a static file published by hand. Inkspool gives editor + AI revisions + share link + OG card |
| **Honesty (part of 2/3)** | 5 | 2 | 5 | B "corrected" a speaker with outside knowledge (a job title) and B2 invented a title. B4 removes both and asks the question in 沒把握的地方 instead |

## Gaps found and what changed

1. **Gemini secondary STT was failing on every job (bug).** `gemini-3.5-flash-lite` rejects
   `thinkingConfig.thinkingBudget: 0` with a bare 400. Gemini 3.x wants `thinkingLevel`. Live jobs therefore
   ran Soniox-only with no cross-check. Fix: `thinkingOff(model)` in `worker/lib/stt/gemini.ts`
   (2.x → budget 0, 3.x Flash-Lite → `minimal`, 3.x Flash → `low`), with unit tests.
2. **Overloaded writer models.** Both writer models returned 503 at times. Fix: `GeminiManuscriptWriter`
   retries the same model after 3 s and 10 s on 429/503 before moving on to the next model (unit-tested). The
   pipeline still falls back to Claude-only if every model fails.
3. **Over-compressed manuscript.** Fix in `WRITER_SYSTEM` / `buildWriterUserText`:
   - an explicit length floor (`targetChars`: 180 characters per audio minute for standard, clamped to 1,800–9,000);
   - a private `<inventory>` checklist of every substantive passage that the writer must cover, stripped by `stripInventory` before the designer sees the manuscript;
   - "keep the arithmetic speakers do out loud".
4. **Honesty and voice slips.**
   - The writer prompt forbids correcting speakers from outside knowledge; such points become questions instead.
   - Speakers are named by role when no names are given.
   - Likely ASR errors are restored and flagged.
   - Ideas count as progress; empty 「無」 items are omitted.
   - More AI-tell phrases are banned.
5. **Writer quality depends on which model answers.** Even with the better prompt, Flash-Lite ignored
   role naming and still added outside facts. Fix: the design stage receives the primary transcript as a
   reference (counted in the quote, about 9 tokens per audio second) and a narrow edit brief:
   - restore dropped details;
   - delete facts not in the source;
   - rename speakers by role;
   - rewrite AI/translationese phrases;
   - keep everything else.

   This closed most of the gap (B → B4).

## Open items

- **Cost vs. Claude-only.** B4's Claude stage did more rewriting (35k output tokens), so the hybrid saves
  only ~15% against Claude-only on this recording. Gemini 3.8 Flash produced better manuscripts than
  Flash-Lite in Phase 9 when it was available; if it stays overloaded, it may be simpler to make
  Claude-only the default. The prices quoted to users are unaffected, since jobs bill actual usage under
  the same cap.
- **Gemini billing.** The AI Studio project is still on the free tier, which may use prompts for training.
  Enable billing before relying on the Gemini stages for user recordings.
- **Cross-check coverage.** Re-run this benchmark once Gemini STT is not overloaded, to score dimension 1
  with two engines.
