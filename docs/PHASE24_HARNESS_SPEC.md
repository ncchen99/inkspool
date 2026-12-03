# Phase 24 RFC — Durable generation harness

> Status: **approved — Option A** (PM review 2026-12-03). **24A–24D implemented and live**
> (2026-12-03/04). Decisions are in §6; what shipped is in §6.1 (24A), §6.3 (24B), §6.4 (24C) and
> §6.5 (24D, the real-provider benchmark and calibration).
> Author: Claude (architect pass over `worker/lib/jobs/pipeline.ts`, `worker/workflow.ts`,
> `worker/lib/generation/*`, `shared/pricing.ts`, and the production timeline of `job_ugdcerdsegaf2dfmkg23`).
> Decision: PM approved **Option A** and the 24A → 24D rollout below (see §6).

---

## 0. TL;DR

Today every record is made by **one Workflow step (`generate`) that holds three to four long model
calls in a row**, and the design call asks Claude for the whole magazine (CSS + every chapter + every
SVG) in **one streamed answer of 35–85k tokens**. That is fine at 20 minutes, fragile at 88, and very
likely to fail at 180.

Recommendation, **Option A**: split `generate` into durable steps with R2 checkpoints, and for medium and
long recordings render the record **section by section** against a **shared design system** produced
once up front, then **assemble deterministically, check it with code, and repair at most one or two
sections**. Short recordings keep today's single pass (plus the new checks). Expected effect at 88 min:
no single call over ~12k output tokens, wall clock ~15 → ~10 min, a failure costs one section instead
of the whole design, model spend +5–15 %. At 180 min it turns a likely failure into a ~15-minute job.

---

## 1. Current bottlenecks and failure modes

### 1.1 What the pipeline does today

```
start → auto-terms → transcribe (submit / poll / collect, per engine) → delete-audio → crossref
      → assets → references
      → generate  ← ONE step: blueprint (Claude) → verify-entities (Gemini) → writer (Gemini) → design (Claude) → sanitize → standalone HTML
      → settle → auto-host → cleanup-work
```

`worker/workflow.ts` wraps every step in `step.do(name, { retries: { limit: 3, delay: "15 seconds",
backoff: "exponential" }, timeout: "30 minutes" })`. Inside `generate`, Phase 16 added a partial resume
(the blueprint and the manuscript are saved to `work/*.json` and reused on a retry), but the design call
is all-or-nothing.

### 1.2 What the 88-minute production job did (`job_ugdcerdsegaf2dfmkg23`, 2026-12-03)

| t (s) | event |
|---|---|
| 0 → 248 | payment, Soniox; Gemini secondary failed (413, fixed in Phase 23) |
| 250 | `generate` starts |
| 251 → 540 | blueprint: **31k output tokens in 289 s** (~107 tok/s, effort medium) |
| 540 | writer failed instantly (fetch binding, fixed in Phase 23) → Claude-only design |
| 540 → ~840 | design: **~35k output tokens in one stream** |
| ~840 → 950 | `settle` failed 4× on the cost_events CHECK (fixed in Phase 23) → refunded |

With the writer working, the same job would have spent another ~3–4 min in the writer and then ~6–8
min in design (design output incl. thinking was 48.8k tokens on the 68-min Naval v2 run).

### 1.3 Limits that matter (Cloudflare Workflows, Workers Paid, docs dated 2026-11-10)

| Limit | Value | Effect on us |
|---|---|---|
| Wall clock per step | unlimited (I/O wait) | not the bottleneck; our own `timeout: "30 minutes"` is |
| CPU per step | 30 s default, 5 min max (`limits.cpu_ms` = 300 000 set) | sanitize + block ids + standalone build on a 300 KB article is ~10 ms after Phase 16; fine |
| `step.do` return value | 1 MiB | section HTML must live in R2, steps return small metadata |
| Persisted state per instance | 1 GB | fine |
| Steps per instance | 10 000 (25 000 max) | a 180-min sectioned job uses < 80 |
| Concurrent `step.do` (Promise.all) | **not documented** on the limits page | verify in the 24A spike; a safe fallback is in §4.3 |

### 1.4 Failure modes, ranked

1. **Single-shot output size.** The design call's `max_tokens` grows with length
   (`maxTokensFor`: 48k standard + 400/min beyond 20 min, capped at 128k). At 180 min the blueprint alone
   is ~63k output tokens (350/min observed) and design ~85k. Long streams (a) take 10–15 min each,
   (b) drift in quality toward the tail (later chapters get thinner, charts disappear, CSS rules from
   the top are forgotten), (c) end in `max_tokens` truncation, which today means the whole record fails or
   falls back.
2. **All-or-nothing retries.** A transient 5xx or stream reset at minute 7 of design re-runs the whole
   design call (US$0.7–1.7 of Inkspool's money per retry at 88–180 min).
3. **Opaque progress.** The user sees 「Claude 排版繪圖」 for 6–15 minutes with no movement; on a
   phone this is exactly when they lock the screen and lose trust.
4. **No verification.** Nothing checks the HTML Claude returns beyond sanitizing: a missing chapter,
   an unclosed `<svg>`, a hallucinated `{{asset:p9}}`, or timestamps past the end of the recording ship
   as-is (only `artDirectionWarnings` and `blueprintTailGap` log soft warnings).
5. **Input bloat on long jobs.** The writer and the designer each receive the full blueprint (31k at 88
   min, ~63k at 180) plus the full manuscript; cost and latency grow with length on every call.

---

## 2. Design goals and hard constraints

**Must**
- Run on Cloudflare Workers + Workflows + R2 + D1 only (no new infrastructure, no long-lived servers).
- Keep the record one coherent magazine: one palette, one set of CSS tokens and components, one
  typography system, consistent SVG conventions, the sticky TOC (built deterministically from h2 +
  kickers, `buildToc`), and editor block ids (`assignBlockIds` after assembly).
- Keep cost bounded and quoted up front: every call has a hard `max_tokens`; the number of calls is
  known from the plan; repairs are capped; the quote cap stays an honest upper bound.
- Use prompt caching deliberately (shared prefixes, warm-then-fan-out), never by accident.
- Short recordings (≤ 30 min) must not get slower or pricier: no fragmentation below the threshold.
- Long recordings (60–180 min) must never ask any model for more than ~16k output tokens in one call.

**Should**
- Real progress: per-step and per-section events (「排版第 3／6 章」).
- Every step idempotent: a retry reads its checkpoint from R2 and skips finished work.
- Deterministic QA catches structural defects before the user sees them, and a repair touches one
  section, not the record.

**Won't (this phase)**
- Change STT, cross-check, payments, or the editor.
- Let a model drive the control flow (see Option B).

---

## 3. Options and tradeoffs

### Option A — Durable step split + adaptive sectioned map-reduce + shared design system + deterministic QA with targeted repair

Code owns the control flow. Each model call is a bounded, checkpointed step. For long inputs, work is
split along the blueprint's own chapter plan; a single **design-system** call fixes the look once, and
section renders share it through a cached prompt prefix. Assembly, TOC, block ids and QA are code.

### Option B — Multi-turn tool-use agent loop inside the Workflow

One Claude conversation with tools (`read_blueprint_chapter`, `write_section`, `validate_html`,
`finish`), each turn persisted as a Workflow step. Flexible and self-correcting, but: the context grows
every turn (cached, but output and thinking per turn add up), the number of turns isn't known in
advance (hard to quote a cap), and the record's cohesion depends on the model remembering its own
earlier CSS decisions across a long conversation.

### Option C — Minimal step split + continuation on truncation

Move blueprint, writer and design into their own steps (better retries), and when design stops at
`max_tokens`, ask it to continue from where it stopped. Cheapest to build, but keeps the 35–85k
single stream, the tail-quality drift and the opaque wait; stitching a continuation mid-tag is brittle.

### 3.1 Estimates

Assumptions: Claude Opus 5.5 $4 in / $20 out / $5 cache write / $0.20 cache read; Gemini 4 Neon $3 / $15.
Observed densities: transcript ≈ 360 tok/min; blueprint ≈ 350 out/min (effort medium); manuscript ≈
240 out/min; design visible HTML ≈ 280/min with thinking ≈ 1.4× visible at effort high (Naval v2), ≈
0.6× at effort medium; ~107 output tok/s per stream; 8 photos. Gemini STT, Soniox, verify and tip are the
same across options and excluded. Section renders at effort **medium** in A (A/B against high is a 24D
item). Figures are estimates to ±25 %.

**Model spend per record (blueprint + writer + design + repairs)**

| Recording | Today (single pass) | **A** | B (agent loop) | C (split + continue) |
|---|---|---|---|---|
| 20 min | ≈ US$0.75 | ≈ US$0.75 (single-pass path) | ≈ US$1.00 | ≈ US$0.75 |
| 88 min | ≈ US$2.45 | ≈ US$2.70 (+10 %) | ≈ US$3.30 | ≈ US$2.60 |
| 180 min | ≈ US$4.90 *(likely truncates)* | ≈ US$5.50 (+12 %) | ≈ US$7.00 | ≈ US$5.30 *(likely truncates)* |

**Wall clock of the generation part**

| Recording | Today | **A** | B | C |
|---|---|---|---|---|
| 20 min | ≈ 4 min | ≈ 4 min | ≈ 6 min | ≈ 4 min |
| 88 min | ≈ 15 min | ≈ 10 min | ≈ 16 min | ≈ 15 min |
| 180 min | ≈ 30+ min, often fails | ≈ 15 min | ≈ 28 min | ≈ 30+ min, often fails |

**Largest single model output**

| Recording | Today | **A** | B | C |
|---|---|---|---|---|
| 88 min | ~48k (design) | ~31k (blueprint, still one call below the 40k threshold); design ~7k per section | ~8k per turn | ~48k |
| 180 min | ~85k design, ~63k blueprint | ~11k (per blueprint window or section) | ~8k per turn | ~85k |

**Qualitative**

| | A | B | C |
|---|---|---|---|
| Cohesion | strong (one design system, enforced classes) | medium (memory across turns) | strong (one call) but tail drift |
| Cost predictability | strong (calls known from plan, capped repairs) | weak (turn count varies) | strong |
| Retry granularity | per section | per turn | per stage |
| Progress UX | per section | per turn (noisy) | per stage |
| Build effort | medium-high | high | low |
| Risk | medium (assembly + QA code) | high | low code risk, high quality risk at length |

**Why A:** it's the only option that removes the long single stream *and* keeps cost quotable. Its extra
spend (+10–12 %) buys bounded calls, per-section retries, real progress and a QA gate; at 180 min it is
the difference between a record and a refund. C is a good first slice (it is A's milestone 24A), and B's
self-correction is captured more cheaply by A's targeted repair.

---

## 4. Recommended architecture (Option A in detail)

### 4.1 Steps and checkpoints

All checkpoints live under `work/<jobId>/` in R2 (deleted by `cleanup-work`); steps return only small
JSON (ids, counts, usage) to stay far under the 1 MiB step-result limit.

```
references
→ plan            code: decides single-pass vs sectioned, chapter batches, windows      → plan.json
→ blueprint       single call (≤ 40k est. output)                                     → blueprint.md.json
   │  or  blueprint-map-<w>  (one per 30-min window, parallel ≤ 3)                     → blueprint/w<w>.json
   │      blueprint-reduce   (speaker map, title, 30-second version, chapter plan)     → blueprint.md.json
→ verify-entities  (unchanged, Phase 18)                                               → entities.json
→ write           single Gemini call (short)                                          → manuscript.md.json
   │  or  write-<s>  one per section, parallel ≤ 3                                     → manuscript/s<s>.md
→ design-system   one Claude call: meta + mood + CSS tokens/components + layout contract
                  + header/hero + 30-second version HTML + section briefs              → design.json
→ render-<s>      one Claude call per section, parallel ≤ 3, shared cached prefix      → sections/s<s>.html (+usage)
→ assemble        code: header + sections + transcript details → sanitize → TOC → block ids → standalone
→ qa              code: checks in §4.4; produces a defect list                         → qa.json
→ repair-<s>      ≤ 2 targeted re-renders, only for sections with hard defects          → sections/s<s>.html
→ assemble        (again, only if a repair ran)
→ save-record     write record source + standalone HTML, insert record
→ settle          (unchanged)
```

Every step first looks for its own checkpoint and returns it if present, so Workflow retries and
operator re-runs never pay twice. The existing `generate` contract (`GenerationResult` with
`claude[]`, `writer`, `architect`, `verify`) stays: the new steps append to it; `settle` keeps working.

### 4.2 The adaptive threshold

Decided in `plan` from **estimated output tokens**, not minutes, so depth and chart density count:

| Estimated single-call output | Path |
|---|---|
| design ≤ 24k **and** blueprint ≤ 40k (≈ ≤ 40 min standard) | **single pass**: today's three stages as separate steps + `qa` + repair (repair re-renders the whole article once if it's truncated) |
| design > 24k, blueprint ≤ 40k (≈ 40–110 min) | **sectioned writing + design**; blueprint stays one call |
| blueprint > 40k (≈ > 110 min, or detailed depth > 80 min) | **sectioned blueprint too** (30-min windows → reduce) |

Section sizing: group the blueprint's chapters into sections of **8–15 minutes of audio** (target ~4–6k
visible HTML each), never splitting a chapter; first section also carries the opening. 88 min →
~6 sections; 180 min → ~12. Windows for the blueprint map are 30 min with a 60 s overlap; the reduce
step dedups notes at the seams.

### 4.3 Cohesion and caching

**Design system call** (effort high, `max_tokens` 12k) receives the blueprint, the photo list and the
section briefs it must write. It returns:
- `<inkspool-meta>` (title, summary, tags, OG, speakers, genre) and `data-mood`;
- `<inkspool-style>`: token overrides + *all* component CSS the record may use;
- a **layout contract** (JSON): allowed component classes (`pull`, `callout`, `chart`, `timeline`,
  `wide`, `bleed`, …), SVG conventions (viewBox width ≤ 420, colours only via `var(--…)`, stroke via
  `--chart-rule`, `<title>` + `aria-label`), chart budget per section, which photo (asset id) goes in
  which section;
- header/hero HTML and the 30-second version (`.tldr`).

**Section render** (effort medium, `max_tokens` 10k) prompt order, chosen for cache hits:
1. system prompt (shared across all jobs; already cached),
2. design system + layout contract + global outline (shared across this job's sections) ← cache breakpoint,
3. this section's manuscript, its blueprint excerpt, its photos, its brief (uncached).

The first section runs alone and writes the job-level cache (~12k tokens at $5/M ≈ US$0.06); the rest fan
out (≤ 3 at a time) and read it at $0.20/M. All calls of a job finish well inside the 5-minute TTL
between consecutive uses, so the default TTL suffices.

**Parallelism inside Workflows:** if the 24A spike shows `Promise.all` over `step.do` is safe, sections are
separate steps. If not, a single `render-sections` step fans out internally with bounded concurrency and
writes each section to R2 as it lands, so a retry of that step skips finished sections. Either way the
unit of retry is effectively the section.

**Writer sections (Gemini)** get the global summary (speaker map, chapter plan), only their chapters'
blueprint notes, and only their transcript slice: input no longer grows with recording length per call.

### 4.4 Deterministic QA and targeted repair

Runs in `qa` on the assembled, sanitized article (pure code, < 50 ms CPU at 180 min).

| Check | Hard defect → repair | Soft → log + job note only |
|---|---|---|
| Section returned `stop_reason: max_tokens` | ✓ repair that section | |
| Every blueprint chapter has an `h2` with a kicker; order matches the plan | missing chapter → repair its section | order drift |
| Kicker times parse, are monotonic, within the recording; last chapter reaches the end (existing `blueprintTailGap`) | time past the end → repair | gap > max(3 min, 10 %) |
| Tag balance per section (stack check) and every `<svg>` closed with a `viewBox` | unbalanced / broken SVG → repair | missing `<title>` |
| Every `{{asset:…}}` exists in the manifest; each photo used at most once | unknown asset → strip the figure (no repair) | unused photos |
| Prose coverage: ≥ 85 % of the section manuscript's sentences (normalized n-grams) appear in its HTML (the designer must keep the writer's prose) | < 70 % → repair | 70–85 % |
| Classes used ⊆ base classes + layout contract | | unknown classes (stripped of styling, kept as text) |
| Size ratio HTML / manuscript within [0.8, 4] | < 0.5 → repair | outside range |
| `artDirectionWarnings` (mood, direction comment, token overrides) | | as today |

**Repair policy:** at most **2 repairs per job**, one per section, each a single re-render of that
section with the cached prefix plus a short defect list ("chapter 「…」 missing", "svg #2 unclosed",
"stopped at max_tokens: keep charts to one"). If a section still fails, it is rendered
**deterministically** from its manuscript (Markdown → HTML with the record's base classes) so the record
is never missing content. A repair never touches other sections.

### 4.5 Pricing and receipts (`shared/pricing.ts`)

- `quote()` gains a `plan` shape: `{ path: "single" | "sectioned" | "sectioned-blueprint", sections, windows }`
  computed by the same function `plan` uses (one source of truth, like `usesWriter` today).
- Claude design line = design-system call + N section renders (one cache write, N−1 cache reads) + a
  repair allowance in the **cap only** (2 × one section's max). Estimate excludes repairs.
- Blueprint line = single call, or map windows + reduce.
- Writer line = sum of section calls (inputs: section slices + global summary each).
- Caps become tighter than today: today's cap assumes one design call up to `maxTokensFor` (up to 128k
  output); sectioned caps are N × 10k + 12k + 2 × 10k.
- Receipts already sum arrays of usage (`claude[]`, `architect[]`); `finalize` needs no new line items.
  `cost_events` keeps `claude_design`, `claude_blueprint`, `gemini_writing`; `meta_json` records counts
  (`{ sections: 6, repairs: 1 }`). The settle-time schema test from Phase 23 covers any new item.
- `/pricing` examples are re-derived from the new quote after 24B; the published ranges may move up
  ~NT$3–8 at one hour.

### 4.6 Progress UX

- `job_events` gain per-step messages: 「整理編輯藍圖」 → 「查核名詞」 → 「撰寫第 2／6 段」 →
  「建立版面系統」 → 「排版第 3／6 章」 → 「檢查與修補（1 處）」 → 「完成」.
- `jobs.progress` moves with the plan (each section a known share), so the SSE stream (Phase 23 reconnect)
  shows real movement; the Studio quote can show "約 10 分鐘" from the plan.
- Stage track on the job page stays six stages; the generating stage gets a sub-line 「第 3／6 章」.

### 4.7 What stays the same

STT, cross-check, audio deletion, references, verify-entities, `sanitizeHtml`, `buildToc`,
`assignBlockIds`, `buildStandaloneHtml`, record storage, the editor, payments, settle.

---

## 5. Rollout

### 24A — Durable step split + deterministic QA (no sectioning yet)

- Split `generate` into `blueprint`, `verify-entities`, `write`, `design`, `assemble`, `qa`, `repair`,
  `save-record`, each with R2 checkpoints; `GenerationResult` contract unchanged.
- Implement the QA checks in §4.4 and whole-article repair for the single-pass path (truncation, missing
  chapter, broken SVG), max 1 repair.
- Per-step progress events.
- Spike: `Promise.all` over `step.do` in our Workflow (documented outcome in this doc).

Acceptance: a fault-injection test (design 5xx on attempt 1) re-runs only `design`; QA catches a
synthetic truncated article, a missing chapter, an unclosed SVG and an unknown asset; all existing tests
pass; a real 20-min job's cost and wall clock are within ±5 % of today.

### 24B — Sectioned writing + design with a shared design system

- `plan` step and threshold (§4.2); design-system call; section renders with the cached prefix and
  warm-then-fan-out; sectioned Gemini writer with transcript slices; assembly; section-level repair (≤ 2);
  deterministic fallback renderer.
- Quote / cap / receipt changes (§4.5); `/pricing` examples re-derived.

Acceptance: an 88-min real job completes with no call over 12k output tokens, wall clock ≤ 11 min,
cost within +15 % of the estimate; a fault in section 4 re-renders only section 4; cache-read tokens are
> 0 on sections 2–N (verified from usage); visual review against the Naval showcase (palette, type,
components consistent across sections).

### 24C — Sectioned blueprint for very long recordings

- 30-min window map + reduce, speaker-map reconciliation at the reduce step, seam dedup.

Acceptance: a 150–180-min recording completes; coverage check finds every 30-min window represented;
speaker attributions consistent across windows (spot-check 10 quotes).

### 24D — Tuning

- A/B section effort medium vs high and design-system effort; QA thresholds from real data; consider
  1-hour cache TTL only if measured gaps exceed 5 minutes; update `PROGRESS.md`, `DEPLOY_CHECKLIST.md`.

---

## 6. PM decisions (2026-12-03)

The questions this RFC asked, and the answers:

1. **Cost: approved.** +10–15 % model spend on medium and long recordings is acceptable in exchange for
   bounded calls, per-section retries and real progress. Short recordings stay unchanged. The 24A repair
   pass is absorbed by Inkspool: `finalize` caps the receipt at the quote cap.
2. **Threshold: estimated design output > 24k tokens** (about 40 min at standard depth) switches a job
   to the sectioned path in 24B. Below that, the 24A single-pass path with the QA gate applies.
3. **Effort:** section renders use `medium`; the `design-system` call uses `high`. The 24D A/B revisits
   this with real data.
4. **Deterministic fallback: approved.** If repair cannot recover a section or chapter, Inkspool renders
   it plainly from the manuscript (or from the blueprint chapter notes when there is no manuscript) with
   the base classes, and does not fail the job. Every use writes `harness.section_fallback` to
   `audit_logs`. In 24A this happens after the single repair pass. 24B allows up to 2 repairs per section.
5. **Rollout:** 24A ships live as the default immediately. 24B ships behind the env kill switch
   `HARNESS_SECTIONED`. It defaults to `"1"` once 24B passes its acceptance criteria. Setting `"0"` is
   an instant rollback to the 24A single-pass path, with no redeploy of code.

### 6.1 What 24A shipped

- **Steps**, in `worker/lib/jobs/pipeline.ts`, in this order:
  1. `generate-prep`: state transition, record transcript and report, and the BYOAI pack.
  2. `blueprint`, checkpointed to `blueprint.md.json`. A failure is checkpointed too (`failed: true`),
     so a retry never calls Claude again for a blueprint that already failed.
  3. `verify-entities`, checkpointed to `entities.json`.
  4. `write`, checkpointed to `manuscript.md.json`.
  5. `design`, checkpointed to `design.json` (meta, style, raw article, usage, `stopReason`).
  6. `assemble-and-qa`, checkpointed to `qa.json`. Runs sanitize, the QA gate, the transcript appendix
     and block IDs.
  7. `repair`, only when there are hard defects. Checkpointed to `repair.json`.
  8. `assemble-and-qa-repair`, checkpointed to `qa-repair.json`.
  9. `save-record`: writes the standalone HTML, source, D1 row and `usage.json`.

  Every step reads its checkpoint first. Each step returns only small values. Large text stays in R2,
  well under the 1 MiB step-return limit.
- **QA gate** (`worker/lib/generation/qa.ts`) is deterministic, with no model calls.
  - Hard defects:
    - `truncated`: `stop_reason: max_tokens`. Claude's `editorial()` now returns the partial answer
      with the article closed, instead of failing the job.
    - `chapter_missing`: matched by kicker time within ±90 s, or title bigram Jaccard ≥ 0.5.
    - `timestamp_past_end`.
    - `svg_unclosed`.
    - More than 5 unbalanced tags.
    - `prose_low`: less than 70 % of the manuscript prose (8-char shingles) appears in the page.
  - Soft defects:
    - Chapter order drift.
    - Tail gap.
    - SVG without `viewBox` or `<title>`.
    - Minor tag imbalance.
    - Prose coverage of 70–85 %.
    - Size ratio below 0.6× or above 2.5×.
    - Unused photos.
    - `artDirectionWarnings`.
  - Unknown `{{asset:…}}` references are stripped without a repair.
  - Each pass writes a redacted `harness.qa` row to `audit_logs`: codes, counts and ratios only, never
    content.
- **Repair:** at most one pass.
  - It receives the explicit defect list. On truncation, `max_tokens` is raised to 1.5× (capped at
    128k) with an instruction to answer more tightly.
  - Whichever render has fewer hard defects is kept; a tie goes to the repair.
  - A failed repair keeps the first render and logs `harness.repair_failed`.
  - Chapters that are still missing get the deterministic fallback section.
  - The repair's usage is appended to `claude[]`.
- **Tests:**
  - `tests/unit/qa.test.ts`.
  - `tests/integration/harness.test.ts`: fault injection where design fails once and blueprint, writer
    and design are called 1/1/2 times; truncate-once leads to one repair that is kept; truncate-always
    leads to no second repair and 2 fallback sections.
  - Mock hooks: `[mock:design-fail-once]`, `[mock:design-truncate-once]`,
    `[mock:design-truncate-always]`.

### 6.2 Parallelism note for 24B (Cloudflare Workflows)

Cloudflare documents `step.do` as durable and individually retried. It does not document a guarantee
for running several `step.do` calls concurrently with `Promise.all` inside one Workflow instance: how
they replay, how step names are ordered in the event history, and how retries interleave. The two
candidate patterns:

| Pattern | Pros | Risks |
| --- | --- | --- |
| `Promise.all([step.do("section-1"), step.do("section-2"), …])` | Each section is its own durable step with its own retry policy and its own entry in the dashboard | Undocumented concurrency semantics on replay. Each step counts toward the 10,000 / 25,000 step limit. A non-deterministic step order could break resume after a deploy |
| **One `step.do("render-sections")` with bounded internal fan-out (e.g. 3–4 concurrent calls) and a per-section R2 checkpoint (`work/<jobId>/section-<n>.json`)** | Uses only documented behaviour. A retry of the step skips every section that already has a checkpoint, so a fault in section 4 re-renders only section 4. Concurrency is under our control (rate limits, cache warm-up) | One step's CPU budget covers all sections, but they are I/O-bound streaming calls, so CPU stays far below the 5-min `cpu_ms` limit. The dashboard shows one step, and we emit per-section `job_events` instead |

**Recommendation for 24B: bounded internal fan-out with per-section R2 checkpoints** as the safe
default. It gives the same "pay for each section once" property as the 24A stage checkpoints.
`Promise.all` over `step.do` can be adopted later if Cloudflare documents it, behind the same
`HARNESS_SECTIONED` switch.

### 6.3 What 24B shipped

- **One plan function, used by both the quote and the pipeline.** `planGeneration()` in
  `shared/pricing.ts`.
  - It returns `"sectioned"` when the estimated design output is above 24k tokens. The estimate is
    600 tok/min standard, 960 detailed and 400 brief, so the switch happens above 40 min standard or
    25 min detailed.
  - Sectioning also needs the three-stage path (writer + architect), a generator that supports it,
    and `HARNESS_SECTIONED !== "0"`. The default is `"1"` in `wrangler.jsonc`; `"0"` is an instant
    rollback.
  - `quote()` exposes the result as `plan`.
- **Plan step.** `plan` → `plan.json`.
  - `groupBlueprintSections()` (`worker/lib/generation/plan.ts`) groups the blueprint's chapters, in
    order, into sections of 8–15 min. It never splits a chapter.
  - Section 0 starts at 0 and the last section ends at the end of the recording. A short tail merges
    into the previous section.
  - Fewer than 2 sections → single pass.
- **Sectioned writer.** `write-sections` → `manuscript/s<i>.md.json`.
  - At most 3 calls in flight.
  - Each call receives:
    - the global summary (genre, speaker map, title, the full chapter outline);
    - its own chapters' notes;
    - its transcript window, ±30 s;
    - the cross-check items inside that window.
  - The last section also writes the genre-specific closing and the open questions.
  - The joined `manuscript.md.json` keeps the 24A contract, and usage is summed into `writer`.
  - A section that fails twice is written by Claude from the blueprint and its transcript slice.
- **Design system.** `design-system` → `design-system.json`; effort high, max_tokens 12k.
  - It returns meta, mood, all CSS, a JSON layout contract (components, SVG rules, charts per section,
    photo → section) and the header plus `.tldr`.
  - It sees the blueprint without per-chapter notes, so its input stays around 4k at any length.
  - If it fails twice, the job falls back to the 24A single pass.
- **Section renders.** `render-sections` → `sections/s<i>.json`; effort medium, 10k per section.
  - The content is `[shared block: CSS + layout contract + outline, cache_control]` + `[section brief]`
    + `[repair notes]` + `[assigned photos]`, after the shared system prompt.
  - Warm-then-fan-out: section 0 runs alone, then the rest run with at most 3 in flight. Each result is
    written to R2 as it lands, so a Workflow retry re-renders only missing sections.
  - A section that fails twice is recorded as failed and handled by the fallback.
  - The internal fan-out pattern of §6.2 is used, not concurrent `step.do`.
- **Assembly and QA.** `assemble-and-qa`, and `assemble-and-qa-repair` after repairs.
  - QA runs per section (`runQa` with that section's chapters, manuscript and photos). The output is
    header + sections + `</article>` → `sanitizeHtml` → transcript appendix → `assignBlockIds`.
    `buildToc` and `buildStandaloneHtml` run in `save-record`.
  - Each pass writes `harness.qa` with `path`, `hardSections` and `repaired`.
- **Repair.** `repair-sections` → `sections/r<i>.json`.
  - At most 2 per job, one per section, chosen by the number of hard defects. The shared prefix stays
    cached; only the defect list is new. Truncated sections get 15k.
  - Healthy sections are never re-rendered.
  - A section that is still broken is rendered by `fallbackSectionHtml()` from its manuscript (or the
    blueprint notes) with base classes, and logged as `harness.section_fallback`.
- **Receipts.**
  - `cost_events` items are unchanged. The `claude_design` and `gemini_writing` rows record
    `{ sections, repairs }` in `meta_json`.
  - Claude usage of a sectioned record is merged per model at settle, so the receipt shows one design
    line with the same total.
- **Progress.** `job_events`: 「撰寫第 i／N 段」, 「建立版面系統」, 「排版第 i／N 章」 and
  「檢查與修補（k 處）」. The job page shows the current section beside the generating stage, in the
  UI language.
- **Quote** (standard depth, balanced charts, 4 photos, Gemini cross-check; whole receipt, same
  assumptions for both paths):

  | Recording | Single pass | Sectioned | Difference |
  | --- | --- | --- | --- |
  | 45 min | US$2.25 | US$2.33 | +4 % |
  | 88 min | US$3.51 | US$4.05 | +15 % |
  | 120 min | US$4.52 | US$5.38 | +19 % |

  - At 120 min the sectioned estimate is above the approved +10–15 %. It mostly reflects output the
    single-pass estimate under-counts, because that call truncates at this length. 24D revisits it
    with real usage.
  - The cap covers the design system, every section at 10k, and the 2-repair allowance. Inkspool
    absorbs anything above the cap.
- **Tests:**
  - `tests/unit/sectioned.test.ts`: threshold, kill switch, quote, grouping, transcript slicing,
    cache breakpoint, parsing, fallback.
  - `tests/integration/sectioned.test.ts`, using an 80-min mock recording:
    - sectioned run with warm-then-fan-out order and peak concurrency ≤ 3;
    - section 2 fails once and only section 2 re-renders;
    - section 3 broken once, so only section 3 is repaired;
    - section 3 broken twice, so it falls back;
    - 3 broken sections, so 2 repairs and the third falls back.
  - E2E: the section sub-line on the job page.

### 6.4 What 24C shipped

- **Threshold.** `planGeneration()` returns `"sectioned-blueprint"` when visible blueprint notes are
  estimated above 40k tokens: 350 tok/min standard, 500 detailed, 280 brief (RFC §3.1). That is about
  > 114 min standard or > 80 min detailed. It also needs the sectioned conditions of 24B, including
  `HARNESS_SECTIONED !== "0"`.
  - *Deviation from the 24C brief:* the brief said `blueprintTokens().outEstimate > 40k`. That
    estimate includes thinking (600/min, every depth), so it would trip at about 62 min instead of the
    intended 110/80. The visible-notes measure keeps the intended thresholds.
  - The design side of such a record is always sectioned as well (24B).
- **Windows.** `blueprintWindows(durationMs)` returns 30-min windows. Each window after the first
  starts 60 s before the previous one ends, so a turn or quote at a boundary is in both. Together they
  cover `0..durationMs`, and a last window under 5 min merges into the previous one. 150 min gives
  5 windows, 180 min gives 6.
- **`blueprint-map`.** One Claude call per window, effort medium, at most 3 in flight. Each is
  checkpointed to `blueprint/w<i>.json` as it lands, so a retry re-runs only the missing windows.
  - It uses the single blueprint's reading rules, with a window-sized answer: speaker anchors,
    chapters with facts and quotes in absolute time, genre extras, doubts and doubtful names.
  - Each window gets its transcript slice, the secondary slice and the cross-check items inside it.
  - Job events: 「整理藍圖第 i／N 段」.
- **`blueprint-reduce`.** One Claude call, effort medium, 16k max, over every window's notes. It
  returns:
  - the unified speaker map, plus per-window label corrections (`w1｜講者2 → 講者1`);
  - the title, 30-second version, genre and mood;
  - the merged closing blocks, doubts, doubtful names and the visual plan.

  It never re-emits the chapter notes, so its answer stays about 6k at any length.
- **Assembly** (code, `worker/lib/generation/blueprintMap.ts`). The output is the exact
  `blueprint.md.json` format that verify-entities, plan, write and design-system already read.
  - Chapters are concatenated in time order, with each window's label corrections applied.
  - A note inside a window's 60 s lead-in that the previous window already has (same time ± 5 s,
    similar text) is dropped.
  - A chapter cut by the boundary (similar title, starting in the overlap) is merged.
  - The audit records `harness.blueprint`: windows, failed windows, chapters, uncovered windows,
    whether the reduce ran, and the tail gap.
- **Fallbacks:**
  - **A window fails twice:** it becomes a placeholder chapter for its range, so its section writer
    works from the transcript; logged as `harness.blueprint_window_failed`. Failed window calls are
    not billed.
  - **The reduce fails twice:** a deterministic merge (speakers from the windows, title from the job,
    first points as the 30-second version); logged as `harness.blueprint_reduce_fallback`.
  - **Every window fails:** the blueprint fails exactly like a single one would (the writer drafts
    from scratch).
- **Pricing.**
  - The blueprint line is the sum of the window calls plus the reduce. A window uses the single
    call's per-minute density, with a smaller fixed part (1k estimate, 8k max), since it writes no
    title, 30-second version or visual plan.
  - Window and reduce usage are merged into one architect receipt line.
  - Quote (standard depth, 4 photos):

    | Recording | Blueprint, one call | Blueprint, windows | Whole estimate, single pass | Whole estimate, sectioned |
    | --- | --- | --- | --- | --- |
    | 120 min | US$1.86 | US$2.29 (4 windows) | US$4.52 | US$5.84 |
    | 150 min | US$2.31 | US$2.83 (5) | US$5.56 | US$7.30 |
    | 180 min | US$2.75 | US$3.37 (6) | US$6.66 | US$8.83 |

  - These are above the RFC's +12 % at 180 min. The single-pass column assumes a 90k+-token blueprint
    call and a 70k+ design call that, in practice, truncate at these lengths (RFC §1), so it is not a
    record that would actually be delivered. 24D recalibrates from real usage.
- **Tests:**
  - `tests/unit/blueprint-windows.test.ts`: window coverage and overlap, tail merge, thresholds, kill
    switch, the quote, seam dedup and boundary merge, label corrections, failed-window placeholder,
    output format, parsers.
  - `tests/integration/sectioned.test.ts`, with a 150-min mock recording:
    - 5 windows, then the reduce, then a sectioned record; a chapter starts inside every 30-min
      window, no chapter is duplicated, and only roster names appear;
    - window 2 fails once, and only window 2 re-runs before the reduce;
    - the reduce fails, the deterministic merge is used, and the job completes.

### 6.5 What 24D measured and calibrated (real providers, 2026-12-04)

**Run.**
- Input: the 68-minute Naval podcast (67.9 min, 921 turns, Gemini cross-check, 8 photos), crafted,
  standard depth, balanced charts.
- Models: Claude Opus 5.5 and Gemini 4 Neon. Path: `sectioned`, 6 sections of 5–14 min.
- Script: `scripts/bench-harness.ts`. It runs the same shared modules as the Workflow (`plan.ts`,
  `sections.ts`, `harness.ts`, `qa.ts`) and checkpoints each step. Outputs are in
  `benchmarks/2026-12-04-harness-24d/` (gitignored).
- Gemini Files API chunked upload, live: 26.6 MB in 2 chunks, 26.3 s, file ACTIVE, then deleted.

**Wall clock (the clean path)**

| Step | Time | Tokens |
|---|---|---|
| blueprint (Claude, effort medium) | 523.0 s | 42.3k in, 59.7k out |
| verify-entities | 9.0 s | 4 grounded queries |
| plan | 0 s | 6 sections |
| write-sections (6 × Gemini 4 Neon, ≤ 3 in flight) | 105.9 s (40.5–61.5 s each) | 77.2k in, 32.3k out |
| design-system (effort high) | 149.0 s | 6.7k in + 5.2k cache read, 18.1k out |
| render-sections (s0 alone 68.0 s, then s1–s5 at ≤ 3) | 165.3 s (37.9–80.8 s each) | 71k in + 78k cache read + 7.9k cache write, 44.0k out |
| QA + assembly | < 1 s | — |
| **Total** | **952 s (15.9 min)** | |

- Projected after the 24D change below (design system runs alongside the writer): about 846 s.
- Single-pass baseline on the same transcript (2026-12-01): 622 s. Its blueprint took 157 s and wrote
  16k tokens; today's wrote 59.7k in 523 s.
- Blueprint thinking varies widely on the same input. 16k vs 59.7k output, with 18.4k vs 29.2k
  characters of notes, now dominates wall clock. The other stages took 429 s together.

**Prompt cache**
- Section 0 wrote 7,856 tokens (the shared design-system block). It read 5,212 (the system prompt,
  already cached by the design-system call).
- Sections 1–5 each read 13,068 and wrote 0: **5 / 5 hits (100 %)**, about 53 % of each section's input.

**QA**
- Pass 1: **0 hard defects, 0 repairs, 0 fallbacks.**
- The only soft warning was `timestamp_tail_gap` on sections 0–3, a false positive (fixed below).

**DOM and visual audit** (Playwright, 1440 light and dark, 375; seam screenshots):
- One `data-mood="nocturne"`, one h1, 14 h2 (10 chapters plus the closing blocks), 10 kickers.
- 4 SVGs, all with viewBox. Their `<title>` was stripped by the sanitizer (fixed below).
- 7 of 8 photos placed. The fixed TOC has 14 links.
- One type system: Fraunces, Inter, JetBrains Mono. No horizontal overflow at 375 px.
- Seams: the same kicker, h2, blockquote and colour treatment across sections. The only seam artefact
  was kicker times mixing `5:29` and `0:35:38` (fixed below).
- Prose reads as one natural zh-TW piece; section starts carry no recap or "下一段" phrasing.

**Cost: measured vs quote**

| Line | Measured | Quote before 24D (est / cap) | Quote after 24D (est / cap) |
|---|---|---|---|
| Blueprint (Claude) | US$1.3802 | US$1.087 / 1.515 | US$1.156 / 1.923 |
| Name check | US$0.0092 | US$0.063 / 0.126 | US$0.063 / 0.126 |
| Writer (6 × Gemini 4 Neon) | US$0.7168 | US$0.479 / 1.457 | US$0.757 / 1.388 |
| Design system + 6 sections (Claude) | US$1.6073 | US$1.172 / 4.113 | US$1.736 / 4.064 |
| **Model total** | **US$3.7135** | US$2.80 (−25 %) / 7.21 | **US$3.71 (±0 %)** / 7.50 |

- The design system cost about US$0.39 and the six renders about US$1.22.
- Single pass on the same transcript (2026-12-01): US$1.88 model spend. That run's blueprint was
  US$0.49, its writer was Gemini 4 Hydrogen at US$0.20 (the crafted tier has since moved to Neon), and
  its design was US$1.18.
- Comparing the design stage alone: sectioned US$1.61 vs single US$1.18 (+36 %). The single call used
  49k of its 75k cap.
- Absorbed by Inkspool during the run, before the fixes: three section-writer calls truncated at 6k
  and one design-system call truncated at 12k (about US$0.27 for the design-system attempt).

**Bugs found and fixed**
1. **Section writer cap.** A 6k cap truncated every 14-min section on Gemini 4 Neon (thinking counts
   against `maxOutputTokens`). `sectionWriterMaxTokens` now has a 12k floor, 2.5× the even share above
   it. Measured per-section output was 4.5–6.8k.
2. **Design-system budget.** At effort high, thinking used all 12k before any text, which surfaced as a
   misleading "missing <inkspool-meta>" format error.
   - `DESIGN_SYSTEM_MAX_TOKENS` is now 24k (measured 18.1k).
   - A `max_tokens` stop without CSS is now a retryable `truncated` error.
   - Section renders 10k → 16k (section 1 used 10.6k). Repairs 15k → 24k.
3. **Per-section QA.** The tail gap was measured to the end of the recording, so every section but the
   last warned. It is now measured to the section's own end (`tailEndMs`).
4. **Sanitizer.** It dropped every `<title>`, including SVG accessible names (a bug from before
   Phase 24). An SVG's `<title>` is now kept as escaped text only; a document `<title>` is still
   dropped.
5. **Kicker times.** `fmt()` is now always H:MM:SS, so every section's kickers match the
   blueprint's.
6. **Speed.** The design system needs only the blueprint, so it now runs alongside the section writers
   in one `write-and-design-system` step. Each half keeps its R2 checkpoint.
7. **Shared code.** QA, assembly, render task and repair targets moved to
   `worker/lib/generation/harness.ts`. The Workflow and the benchmark run the same code.

**Pricing calibration** (`shared/pricing.ts`)
- Blueprint: 600 → 650 tok/min estimate (the mean of three real 68-min runs: 16k, 46.5k, 59.7k) and
  700 → 1,000/min cap.
- Design system: output estimate 7k → 18k.
- Section renders: output factor 0.75 → 1.1 × nominal design output (measured 1.08×).
- Sectioned writer: output 480 tok/min (measured 475). Input is sized from the visible blueprint notes
  each section reads (measured 77k).
- Published 1-hour examples were re-derived: clean NT$65–80, crafted NT$105–125. The measured
  68-minute crafted run cost ≈ NT$126 (US$3.95 including STT and tip).

**Follow-ups (not in 24D)**
- Blueprint thinking variance (16k–60k output, 157–523 s). Consider a thinking cap or effort low
  for the blueprint, judged on note quality.
- The single-pass design estimate under-counts long records (estimated 32.7k vs 49k real at
  68 min). Recalibrating it would move short-record prices, so it is a separate PM decision.
- Section concurrency 3 → 5 would save about 15 s at 6 sections. Leave at 3 until rate limits are
  known.

