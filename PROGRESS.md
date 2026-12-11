# Inkspool（墨軸）— Build Progress Tracker

> Updated by Claude Code after completing each milestone. Used by the PM to review progress and resume seamlessly across 5-hour Claude Pro rate-limit windows.

## Status Summary
- **Current Phase**: Phase 24D complete — durable harness 24A–24D shipped and calibrated on a real 68-minute run
- **Overall Status**: Phase 1–23 complete; live at https://inkspool.app

## Milestones
- [x] **Phase 1**: Brand, Design System, Moku Mascot & Architecture Docs (`docs/BRAND_AND_DESIGN.md`, `docs/ARCHITECTURE.md`, `migrations/0001_init.sql`)
- [x] **Phase 2**: Project Scaffold & Core Domain Engines (Dual-STT Soniox+Gemini, Cross-Reference, Slide/Photo Extraction, Claude HTML Generator, Pricing Engine, BYOAI ZIP Packager)
- [x] **Phase 3**: Backend APIs, Auth & Guest Claiming, Folders, Fresh Cloudflare R2/KV Hosting & Short Links, Stripe Billing & Wallet Ledger
- [x] **Phase 4**: High-Craft Frontend UI (Creation Studio, Moku Animations, Progress View, Record Viewer/Export/Share, HackMD-style Library, Wallet)
- [x] **Phase 4.5**: Inline Document Editor (Word/Claude-Artifact style, free manual editing) & Iterative AI Revision Studio (`docs/EDITOR_AND_AI_REVISION_SPEC.md`, version history, republish)
- [x] **Phase 4.6**: Client-Side Audio Enhancement & Noise Reduction (`docs/AUDIO_ENHANCEMENT_SPEC.md` — loudness normalization, high-pass hum removal, speech presence EQ, adaptive noise floor suppression, audio health badge, toggle in 更多選項, unit tests)
- [x] **Phase 5**: Security Audit & Full Test Suite (Vitest Unit + Integration + Playwright E2E + Real Audio E2E with `/Users/ncchen/Downloads/10月16日 下午1-25.m4a` + Typecheck + Build)
- [x] **Phase 6**: Fresh Cloudflare Provisioning (`inkspool-*` D1/R2/KV via `wrangler` CLI) & Ship Readiness (`README.md`, `DEPLOY_CHECKLIST.md`)
- [x] **Phase 7**: Brand & UX Overhaul (Design Review Subagent + web references, Cute Mascot via ChatGPT in Chrome, `zh-tw-writing` copy tightening + SVG storytelling + hero animation, zero periods on headings, full `zh-TW`/`en` bilingual i18n, PM real PDF/PPTX/feature audit in `docs/PM_AUDIT_REPORT.md`) + `inkspool.app` Domain, Email Service, API Keys & Live Deploy (`docs/PHASE7_REDESIGN_AND_AUDIT_SPEC.md`)
- [x] **Phase 8**: Mascot Mouth Fix (Moku v2.1 — committed `c4f850b`), MIT License, Web Analytics CSP Allowlist & Deep Performance/Security Audit (`docs/PHASE8_MASCOT_AND_PERF_SEC_SPEC.md`)
- [x] **Phase 9**: Record/Editor UI Distillation (2nd-Reviewer critique, icon-only secondary controls, calm chrome), Craft Tier (`樸素一點` / `精緻一點`), Gemini-Prose + Claude-Design Hybrid Pipeline & Live Chrome API Keys + E2E (`docs/PHASE9_UI_DISTILL_AND_HYBRID_WRITER_SPEC.md`)
- [x] **Phase 9B**: Pay-after-preview gate (one unpaid preview per owner, ≤30 min, 1/IP/24h, 402 on every gated route, server-side truncated view), divider-free file list, single View↔Edit toggle + quiet 分享 + floating ✦ AI 修改, 看成品範例 sample record, copy diet (`docs/PHASE9B_PAY_AFTER_PREVIEW_AND_UI_REFINEMENTS.md`)
- [x] **Phase 10**: A/B Quality Benchmark (Same real recording `10月16日 下午1-25.m4a`: Local `recording-to-notes-page` Skill vs. Live Inkspool Platform → 6-dimension rubric comparison + PM 2nd-Reviewer screenshot review → prompt/design optimization loop; personal outputs gitignored in `benchmarks/`, see `docs/PHASE10_AB_QUALITY_BENCHMARK_PLAN.md`)

## Phase 1 deliverables (done)
| File | What |
|---|---|
| `PRODUCT.md` | product context for Impeccable (derived from brief; inferred lines marked) |
| `docs/BRAND_AND_DESIGN.md` | printshop/riso world, palette with computed WCAG ratios, type, space, motion, Moku spec, voice |
| `docs/ARCHITECTURE.md` | stack rationale, job state machine, Workflow steps, money model, identity, sandbox model, storage layout |
| `src/styles/tokens.css` | light/dark/system tokens |
| `src/components/mascot/Moku.tsx` + `moku.css` | 6 animated states, reduced-motion safe |
| `public/favicon.svg`, `icon-32/192/512.png`, `apple-touch-icon.png`, `og-default.png`, `public/moku/*.svg` | brand rasters (regenerate: `node scripts/export-moku.mjs && node scripts/render-brand-assets.mjs`) |
| `migrations/0001_init.sql` | users, guests, sessions, auth_challenges, folders, jobs, uploads, job_events, records (+FTS5 trigram), short_links, wallet_ledger, payments, cost_events, stripe_events, audit_logs, rate_limits, dev_outbox |

## Phase 2 deliverables (done) — 86 unit tests passing, worker + app typecheck clean, `vite build` OK
| Area | Files |
|---|---|
| Scaffold | `package.json`, `wrangler.jsonc` (inkspool-* bindings, placeholder IDs until Phase 6), `vite.config.ts`, `vitest.config.ts` (unit / ui / integration projects), `tsconfig.*.json`, `eslint.config.js`, `.env.example`, `index.html`, `src/main.tsx` |
| Config & providers | `worker/env.ts` (Env, `config()` incl. secondary-key fallback, SESSION_SECRET enforcement), `worker/lib/providers.ts` (mock vs real selection) |
| Pricing | `shared/pricing.ts` (re-exported at `src/lib/pricing.ts`): quote (estimate + cap), finalize (exact receipt ≤ cap), Stripe floor advice, refund math, formatters |
| Dual STT | `worker/lib/stt/{types,soniox,gemini,deepgram,mock,fixture,segments,multipart,opencc}.ts` — submit/poll/collect/cleanup lifecycle, streamed uploads, s2twp |
| Cross-reference | `worker/lib/crossref/{normalize,diff,reconcile}.ts` — Gotoh semi-global affine alignment, numeral-aware units, time+speaker-bounded omissions; report JSON + Markdown |
| Assets | `worker/lib/assets/{magic,audioDuration,pptx,pdf,images,xml}.ts` — magic bytes, ranged-read durations (WAV/FLAC/MP4/Ogg/WebM/MP3), streamed PPTX w/ zip-bomb caps, unpdf |
| Generation | `worker/lib/generation/{prompt,claude,mock,parse,sanitize,standalone,recordCss,transcriptHtml,types}.ts` |
| Packaging | `worker/lib/pack/{byoai,zip}.ts`, `worker/lib/storage/r2stream.ts` (unknown-length → R2 multipart) |
| OG | `shared/og.ts` (pure layout; browser canvas renderer comes in Phase 4) |
| Security | `worker/lib/security/{crypto,escape,csp,redact}.ts` |
| Tests | `tests/unit/*.test.ts`, `tests/fixtures/{builders,fetchStub}.ts` (real binary fixtures, Anthropic SSE stub) |

## Phase 3 deliverables (done) — 20 integration tests (workerd + Miniflare D1/R2/KV) + 86 unit tests passing
| Area | Files |
|---|---|
| App assembly | `worker/app.ts` (error mapping, security headers, identity → rate limit → CSRF), `worker/index.ts` (fetch + cron `scheduled` + `JobWorkflow` export) |
| Identity | `worker/lib/auth/{identity,cookies,email,google}.ts` — hashed session tokens (`__Host-` cookies in prod), signed guest cookie, identity-bound CSRF token, magic link + OTP (hashed, single-use, 5 attempts), Google OAuth PKCE + nonce, guest → account claiming in one batch |
| Security middleware | `worker/lib/security/{csrf,ratelimit}.ts` (Origin + token; Workers RL binding with D1 fallback) |
| Jobs & uploads | `worker/routes/jobs.ts` — create/patch/quote/start/cancel, SSE `/events`, streamed multipart part PUTs (signed per-part token, exact length), re-sniff after complete, server-side duration; optional presigned S3 path `worker/lib/storage/presign.ts` |
| Pipeline | `worker/lib/jobs/{state,pipeline,runner,sweep}.ts`, `worker/workflow.ts` — CAS state machine, durable steps, audio deleted+verified right after transcription (audit row), crossref, assets, generate/pack, settle exact cost, failure → full refund |
| Records | `worker/lib/records/{store,hosting}.ts`, `worker/routes/records.ts` — editable source.json + rebuilt standalone, downloads, report, transcript.md, pack + prompt, folders, CJK search (FTS5 trigram + LIKE for <3 chars), streamed Export-All ZIP |
| Hosting | `/s/:slug` (KV → D1 fallback, sandbox CSP, noindex unless public, OG card), slug rename/unhost, `/s/:slug/og.jpg` |
| Billing | `worker/lib/billing/{stripe,wallet,charges}.ts`, `worker/routes/billing.ts` — Checkout (job + $3/$5/$10 top-ups), verified idempotent webhook, amount check, guarded atomic ledger, CSV export (formula-injection safe), mock checkout page posts a signed webhook |
| Public | `worker/routes/public.ts` — `/r/:id/view` (framed sandbox), `/r/:id/print`, signed `/api/media/:id` (Range) for providers |
| Editor seed | `worker/lib/editor/blocks.ts` — block ids assigned at generation (used by Phase 4.5) |

## Phase 4 deliverables (done) — verified in the browser at 1440px and 375px (zero horizontal overflow), mock flow end to end
| Area | Files |
|---|---|
| Client core | `src/lib/{api,router,session,upload,ogCanvas}.ts(x)` — CSRF-aware fetch, tiny router, identity context, sniff/resize/PDF-page rendering + parallel resumable part uploads, canvas OG card |
| Components | `src/components/{ui,Shell,icons,CostLedger,ShareDrawer,ReportDrawer}.tsx` — buttons, fields, segmented, drawer/bottom sheet, confirm dialog, toasts, crop marks (signature move), authored 1.5px icon set |
| Pages | `src/pages/{Studio,Job,Record,Library,Wallet,Login}.tsx` — drop-plate hero → workspace with 3 mode cards, 更多選項 + BYOAI, live itemised quote + Stripe-floor guidance; SSE job progress with Moku states + audio-deleted timestamp + receipt; sandboxed record viewer with downloads/share/verification; HackMD-style folders + search + export; wallet ledger; passwordless login |
| Styles | `src/styles/{tokens,base,app,pages}.css` — themed selection/caret/scrollbars/focus, light/dark/system, responsive |
| Visual QA | `scripts/screens.mjs` (drives the mock app, captures screenshots, reports overflow) |

## Phase 4.5 deliverables (done) — 128 Vitest tests (99 unit + 29 integration) + editor Playwright E2E passing
| Area | Files |
|---|---|
| Schema | `migrations/0002_editor_revisions.sql` — `record_revisions`, `record_chat_messages`, `owner_balances`, records `current_version/published_version/published_at/content_rev/dirty`, `cost_events` rebuilt to allow record-level `claude_revision` costs |
| Block model | `worker/lib/editor/blocks.ts` — stable `data-block-id`s, atomic SVG/diagram/deck blocks, `applyBlockOps` (replace/insert/delete/move; all-or-nothing) |
| Content | `worker/lib/editor/content.ts` — strips editor attrs (tags only), restores `{{asset:id}}`, sanitises, enforces one `<article class="ink-record">` root |
| Versions | `worker/lib/editor/revisions.ts` — snapshots in R2 `records/<id>/revisions/<v>.json`; v1 created at generation; restore = new version |
| AI reviser | `worker/lib/editor/reviser.ts` — Claude (streaming, adaptive thinking, structured JSON ops, transcript block prompt-cached, refusal fallbacks), scope enforcement, cache-aware estimate, deterministic `MockReviser` |
| Billing | `worker/lib/editor/billing.ts` — exact pass-through cost, no tip; wallet debit or accrual ≤ $0.50 (gated on estimate), auto-settled on top-up, merged on guest claim |
| Bridge | `worker/lib/editor/bridge.ts` — injected into sandboxed `/r/:id/edit`; contenteditable text, atomic hover bar (請 AI 調整圖表 / 上移 / 下移 / 刪除), selection + format state, plain-text paste, origin-pinned postMessage |
| Routes | `worker/routes/editor.ts` — `GET /api/records/:id/editor`, `GET /r/:id/edit`, `PUT /content` (optimistic `baseRev`), `POST /checkpoint`, `POST /assets`, `GET /revisions`, `POST /revisions/:v/restore`, `GET/POST /chat`, `GET /chat/estimate`, `POST /republish` |
| UI | `src/pages/RecordEditor.tsx`, `src/styles/editor.css` — 檢視/編輯 pill, inline title + save status + version tag, TOC / TT / width / insert (table, image, checklist, list, callout) / undo-redo bar, floating bubble menu (請 AI 修改, B I U S code, highlight & ink swatches, lists, align, link), docked AI drawer (chips, scope chip, estimate, per-turn cost + 還原此修改), version history drawer, 更新線上版 |
| Tests | `tests/unit/editor.test.ts`, `tests/integration/editor.test.ts`, `tests/e2e/editor.spec.ts`, `playwright.config.ts` |

## Phase 4.6 deliverables (done) — 15 DSP unit tests; real recording verified in Chromium and via CLI
| Area | Files |
|---|---|
| DSP (shared, pure Float32) | `shared/audioDsp.ts` — diagnostics (peak/RMS/noise floor/SNR/clipping → health + zh label), RBJ biquads, 4th-order 85 Hz high-pass, 7.6 kHz anti-alias low-pass, 2.8 kHz +2.5 dB presence, speech-gated leveler, peak compressor, adaptive noise-floor attenuation (after dynamics), −16 dBFS loudness normalisation, −1 dBFS lookahead limiter, downmix, cubic resample to 16 kHz, WAV encoder |
| Browser | `src/lib/audioEnhance.ts` + `src/lib/audioEnhance.worker.ts` — Web Audio decode, DSP in a Web Worker, fallbacks (unsupported codec / > 90 min / huge decode / silent) to the original file with a clear note |
| UI | Audio Health badge on file rows; 「人聲增強與降噪」 toggle in 更多選項 (`JobOptions.enhanceAudio`, default on) |
| Tools | `scripts/enhance-audio.mjs <in> [out.wav]` — runs the same DSP via ffmpeg decode and prints before/after metrics |
| Tests | `tests/unit/audioDsp.test.ts`, `tests/e2e/real-audio.spec.ts` |

Real recording (`10月16日 下午1-25.m4a`, 19.1 min, 48 kHz stereo AAC): speech −34.1 → −16.2 dBFS RMS, SNR 14.6 → 19.7 dB, peak −1.0 dBFS, 0 % clipping, health `quiet_noisy` → `ok`; 0.9 s CPU for 19 min. Browser badge: 「音量偏低（-34 dBFS）・已自動增益並降噪」.

## Phase 5 deliverables (done) — 145 Vitest (unit + integration) · 7 Playwright E2E (desktop + 375px mobile) · typecheck ×3 · lint · production build · npm audit 0
| Area | Result |
|---|---|
| Audit report | `docs/SECURITY.md` — 6 findings fixed (static-asset CSP via `public/_headers`, mock-mode guard on public URLs, tighter connect-src, layered per-identity + per-IP rate limits, 404 for anonymous `/r/:id/edit`, script-safe origin escaping) + controls inventory |
| E2E | `tests/e2e/{core,editor,mobile,real-audio}.spec.ts` — guest journey + download + share; browser-proven isolation of `/s/<slug>` (no cookies, no fetch, no storage, origin "null"); folders/search/export; OTP login + guest claim + wallet top-up + wallet-paid job; inline editor + AI revision + undo; real m4a through speech conditioning; zero horizontal overflow at 375px |
| Live provider check | `scripts/live-stt-smoke.mjs` — real Soniox on a 2-min clip of the enhanced recording: 2 speakers diarized, Taiwan Traditional output, provider-side cleanup verified |

## Phase 6 deliverables (done)
| Item | Result |
|---|---|
| D1 `inkspool-db` | created `7c6d5761-90d9-49bc-b992-4391adcf8b78` (APAC); 0001 + 0002 applied remotely; 22 tables verified |
| R2 `inkspool-storage` | created |
| KV `inkspool-shortlinks` | created `4e1a5f298e424a8e85ed8385790e2a56` |
| `wrangler.jsonc` | real IDs; `RL_IP` limiter added; Workflow + limiters created on first deploy |
| Dry run | `npm run deploy:dry` ✓ — 5.0 MB / 1.43 MB gzip, all bindings resolved |
| Untouched | existing `htmldrop` R2 bucket and `LINKS` KV namespace (Zipl) were listed only, never modified |
| Docs & tooling | `README.md`, `DEPLOY_CHECKLIST.md`, `scripts/deploy.sh` (secrets via stdin, generates `SESSION_SECRET`, enforces https `APP_URL`, runs `npm run check` + remote migrations + deploy) |
| Not deployed | intentionally: no `ANTHROPIC_API_KEY` / Stripe keys yet, so the public app could not take jobs or payments |

## Phase 26 (draft, off by default) — all-Claude pipeline to spend Anthropic/Bedrock credits
- Goal: run the blueprint, the prose writer and the design system on Claude Sonnet 5.5 instead of Gemini 4 Neon / Claude Opus, so a lecture is paid from Bedrock credits and costs less. Production defaults are unchanged until a real benchmark passes
- Switches (plain vars, all empty by default): `WRITER_PROVIDER=claude` (new `ClaudeManuscriptWriter`, same prompts and 70% length check as the Gemini writer, one retry with feedback, effort low with a blueprint / medium from scratch), `CLAUDE_WRITER_MODEL` (default = section model, Sonnet 5.5), `BLUEPRINT_MODEL` (a Claude id now forces the Claude blueprinter; a Gemini id stays Gemini), `DESIGN_MODEL` (design system + crafted single pass; default = `BEDROCK_CLAUDE_MODEL_ID`, Opus)
- Pricing: the writer line is priced at the Claude rate (cache write/read billed at their own rates in `finalize`) and named after the model (`文字撰寫（Claude Sonnet 5.5，分 5 段）`); `cost_events.item` stays `gemini_writing` (D1 CHECK, no migration), `meta_json.model` carries the real model
- 1-hour standard estimates from `quote()`: crafted NT$92 → NT$70 (all Sonnet) / NT$54 (Haiku 5.5 blueprint); clean NT$55 → NT$49 / NT$33; 90-minute crafted NT$130 → NT$101. Secondary Gemini STT (≈US$0.19/h) and the grounded name check (≈US$0.06) stay on Gemini
- Real runs (`docs/PHASE26_REAL_RUN.md`): 75-min lecture all-Sonnet US$1.05 / Haiku blueprint US$0.81 in models; 68-min Naval baseline US$1.92 → US$1.22 → US$0.89
- Fixes from the real runs: the blueprint prompts (single and window) require `H:MM:SS` chapter ranges; `normalizeChapterClocks()` rewrites an all-`h:mm` blueprint (`0:02–0:06`) to `H:MM:SS` when only that reading fits the recording, in `stageBlueprint`, `stageBlueprintReduce` and the bench (`harness.blueprint_clocks` audit, `clocksRewritten` on `harness.blueprint`)
- Quote recalibrated to the real runs (estimates only, caps unchanged): Sonnet/Haiku blueprint output × 0.4, Claude sectioned writer 260 tok/min, section renders 0.7× (all routes). 1-hour standard at 32 TWD/USD: crafted NT$87 → NT$52 (all Sonnet) / NT$44 (Haiku blueprint); clean NT$55 → NT$39 / NT$31; 90-minute crafted NT$123 → NT$75
- Not yet: three-way rerun of the lecture with the Gemini baseline (key was out of credit); published price ranges untouched
- Tests: `tests/unit/claude-writer.test.ts`, `tests/unit/chapter-clocks.test.ts`

## Phase 25 deliverables — Option B cost-optimized tiered pipeline on Amazon Bedrock
- Every Claude call on Amazon Bedrock (`bedrock-mantle`, us-east-1): `CLAUDE_PROVIDER`, `AWS_REGION`, `BEDROCK_CLAUDE_MODEL_ID=anthropic.claude-opus-5-5`, `BEDROCK_SECTION_MODEL_ID=anthropic.claude-sonnet-5` are plain vars in `wrangler.jsonc` (only `AWS_BEARER_TOKEN_BEDROCK` is a secret; `deploy.sh` no longer uploads config names as secrets). Live-verified 2026-12-04: streaming, adaptive thinking, `effort`, system `cache_control` (write then read of a 9.9k prefix) on both models
- `BLUEPRINT_PROVIDER=gemini` (default): Gemini 4 Neon writes the single blueprint (thinking medium, 32k–65k cap), the 24C windows (thinking low, ≥ 16k) and the reduce, in the same Markdown contract; 8-minute timeout; any failure (or no `GEMINI_API_KEY`) falls back to Claude Sonnet per call (`harness.blueprint_fallback` audit). `BLUEPRINT_PROVIDER=claude` = instant rollback to the Opus blueprint
- Tiered design: design system on Opus (effort high); section renders (section 0 warms the Sonnet cache) and section repairs on Sonnet; short single pass: crafted Opus, clean Sonnet (the single-pass repair stays on the model that designed it)
- Pricing: Gemini blueprint rides the architect line (`cost_events.item = claude_blueprint`, `meta_json { model, stage, provider }`; no migration); quote prices design system at Opus and sections at Sonnet; the blueprint cap covers the Sonnet fallback. 1-hour standard estimate: clean NT$74 → NT$55, crafted NT$118 → NT$92; published ranges clean NT$50–65, crafted NT$85–100
- Tests: `tests/unit/option-b.test.ts`, `tests/integration/option-b.test.ts`, Option B lines in `tests/integration/cost-items.test.ts`

## Phase 24D deliverables — real 68-minute sectioned benchmark and calibration
- Real providers (Claude Opus 5.5, Gemini 4 Neon) on the 68-min Naval transcript, sectioned into 6: 952 s total (blueprint 523 s, writer 106 s, design system 149 s, sections 165 s); prompt cache 5/5 hits (13,068 tokens read per section); QA 0 hard, 0 repairs, 0 fallbacks; model spend US$3.71 vs quote US$2.80 before → US$3.71 after calibration (cap US$7.50)
- Live Gemini Files API chunked upload: 26.6 MB in 2 chunks, ACTIVE, deleted
- Fixed: section writer cap (6k truncated every section → 12k floor), design-system budget (12k all thinking → 24k + truncation error), section render 10k → 16k, per-section tail-gap false positive, sanitizer stripping SVG `<title>`, kicker time format; design system now runs alongside the section writers
- Pricing recalibrated (blueprint 650/min, design system 18k, section factor 1.1, sectioned writer 480/min); published 1-hour examples clean NT$65–80, crafted NT$105–125
- `scripts/bench-harness.ts` (real-provider benchmark on the shared harness modules); measured table in `docs/PHASE24_HARNESS_SPEC.md` §6.5

## Phase 24C deliverables — sectioned blueprint map-reduce for 2–3 hour recordings
- `planGeneration()` → `"sectioned-blueprint"` above 40k estimated visible blueprint notes (≈ > 114 min standard, > 80 min detailed); `HARNESS_SECTIONED=0` still forces single
- `blueprintWindows()`: 30-minute windows, 60 s overlap, covering 0..duration
- `blueprint-map` (≤ 3 in flight, `blueprint/w<i>.json` checkpoints) → `blueprint-reduce` (speaker map + label fixes, title, 30-second version, closing blocks) → code assembly (seam dedup, boundary merges) in the existing blueprint format
- Fallbacks: failed window → placeholder chapter; failed reduce → deterministic merge; all windows failed → same as a failed single blueprint
- Quote: blueprint line = windows + reduce; one architect receipt line
- Tests: `tests/unit/blueprint-windows.test.ts`, 150-minute cases in `tests/integration/sectioned.test.ts`

## Phase 24B deliverables — adaptive sectioned harness with shared design system and per-section repair
- `planGeneration()` (quote + pipeline): > 24k estimated design output → sectioned; `HARNESS_SECTIONED=0` kill switch (default `1`)
- `plan` → `write-sections` (≤ 3 Gemini calls, transcript windows ±30 s) → `design-system` (effort high, 12k) → `render-sections` (warm-then-fan-out, effort medium, 10k, cached shared prefix) → per-section QA → ≤ 2 targeted section repairs → deterministic section fallback (`harness.section_fallback`)
- Quote prices design system + N sections + repair allowance; receipts merge per model; `cost_events.meta_json` records `{ sections, repairs }`
- Job page shows 「排版第 3／6 章」 beside the generating stage
- Tests: `tests/unit/sectioned.test.ts`, `tests/integration/sectioned.test.ts`, E2E sub-line

## Phase 24A deliverables — durable generation steps, deterministic QA gate, targeted repair
- `generate` is split into durable Workflow steps (`generate-prep`, `blueprint`, `verify-entities`, `write`, `design`, `assemble-and-qa`, conditional `repair` + `assemble-and-qa-repair`, `save-record`), each checkpointed under `work/<jobId>/`; a design 5xx retries only design
- `worker/lib/generation/qa.ts`: deterministic QA (truncation, missing chapter, timestamps, tags/SVG, unknown asset stripping, prose coverage, size ratio, art direction); redacted `harness.qa` audit per pass
- A max_tokens answer is no longer a failed job: one targeted repair with the defect list (1.5× tokens on truncation), the better render kept, still-missing chapters rendered plainly from the manuscript (`harness.section_fallback`)
- Tests: `tests/unit/qa.test.ts`, `tests/integration/harness.test.ts` (fault injection, repair, fallback)

## Phase 23 deliverables — production hotfixes from the first live paid job (`job_ugdcerdsegaf2dfmkg23`, refunded)
- P0 settle: `migrations/0007_entity_verification_cost_item.sql` adds `entity_verification` to the `cost_events` CHECK; `costEventItem()` is the one mapping, and `tests/integration/cost-items.test.ts` inserts every value it can produce into the migrated schema
- P0 Gemini STT 413: resumable upload in 16 MiB chunks (`upload` … `upload, finalize`), read by R2 ranged gets (`AudioSource.readRange`), stream-slice fallback
- P0 writer < 1 s: `GeminiManuscriptWriter`'s default was the bare global `fetch`, called as `this.fetchImpl(...)` → "Illegal invocation" in Workers, reported as a retryable timeout, so every job fell back to Claude-only (production had zero `gemini_writing` cost rows). Fixed (also in the Resend sender); request built outside the try; timeout 180 → 480 s (Neon needs it for long recordings); redacted `provider.failed` diagnostics in `audit_logs` for writer and secondary STT
- Job page: SSE reconnect with 1→2→4→8 s backoff, state sync on visibilitychange / pageshow / online, auto-open the record if it finished while away, quiet 「重新連線中…」 after 3 s, 「背景處理中・去整理另一份 →」; separate audio-deleted banner removed (the step checks off)
- Background jobs: `/api/me` → `activeJobs` (this user / guest only); floating pill when away from that job; 「整理中」 section on top of the library; paid jobs already run concurrently (only previews are one at a time)
- Record header: single line with ellipsis + tooltip (a heading's `text-wrap: balance` had been resetting `nowrap`), slimmer on phones
- 401 / 403 reference pages: never bypassed; with a Gemini key, one Gemini 4 Hydrogen + Google Search call for the public summary (labelled as not the original), else a note suggesting pasting the text or uploading a PDF / screenshot

## Phase 22 deliverables
- Phone audio: the picker `accept` lists MIME families (`audio/*`, `video/mp4`, `video/quicktime`, `video/3gpp`, `image/*`) plus every extension, so iOS / Android no longer grey out `.m4a` Voice Memos. New formats m4b, aac (ADTS), amr, 3gp/3gpp/3g2, aif/aiff/aifc, mp4, mov; CAF and HEIC accepted only for in-browser conversion. The sniffer moved to `shared/magic.ts` (browser and Worker agree); picks without an extension classify by OS MIME type or bytes and get the real extension. Durations for AAC (frame bitrate), AMR (20 ms frames), AIFF (COMM); phone videos priced by length (video-track ceiling 80 Mbps). Real files checked in Chromium (Pixel 7) and WebKit (iPhone 15): m4a, extensionless m4a, aac, aiff, 3gp, mov all upload; CAF converts in WebKit and is refused with a clear message in Chromium
- Reference pages: up to 3 https URLs pasted in the note line are read server-side (`worker/lib/assets/urlFetch.ts`): https only, blocked internal names, private / loopback / link-local / CGNAT / metadata IPv4 and IPv6 (incl. mapped / NAT64), DNS-over-HTTPS answers checked, ≤ 3 hand-followed redirects re-checked, 10 s, 5 MB pages, 4 MB images with magic-byte and size checks. Main text (≤ 8,000 chars per page) goes to the blueprint and writer as `<reference_pages>`; up to 6 content images become job assets labelled with their source for the designer. Every failure is a soft job note. Quote counts the extra text and images; privacy page says pasted links are read; note hint mentions links

## Phase 21 deliverables
- Output language follows the UI language (繁中 → 台灣繁體中文, EN → English), kept in sync until the job starts; every prompt's language line says a language named in the note line (「輸出英文」「照原語言」) wins (`outputLanguage()` in `prompt.ts`)
- The sun/moon follows an OS colour-scheme switch live while the theme is on "system"
- 繁中 | EN segmented control replaced by a globe button and a small ARIA menu (menuitemradio, arrow keys, Escape, outside click, focus returns to the globe)

## Phase 20 deliverables
- Home: slogan removed (the h1 stays for screen readers); the upload pill leads, then the wall
- NewebPay has no minimum: one-off payments are the cap rounded up to whole TWD from NT$1 (NewebPay charges a flat 2.8 %, no fixed fee); `/pricing`, FAQ and the homepage line say 「新台幣計價，用多少付多少」 / 沒有最低消費; Stripe keeps its US$0.50 floor
- 怎麼運作 / 常見問題 in one centred 680px column, triggers and content left-aligned
- Wall: the four records as whole, unbroken document strips (`scripts/showcase-strips.mjs`, 50 WebP tiles, 2.9 MB total, loaded as they drift close); each record in exactly one column (desktop Naval · 小Lin說+愛瑞克 · 楊士毅, mobile Naval+愛瑞克 · 小Lin說+楊士毅); 98–110 s loops, eased pause on hover / focus, still under reduced motion

## Phase 19 deliverables — `docs/PHASE19_NEWEBPAY_LIVE_AND_VERTICAL_WALL_SPEC.md`
- §1 NewebPay live methods: card, Apple Pay, Google Pay, Samsung Pay (`SAMSUNGPAY=1`); Taiwan Pay, LINE Pay and ATM off; flags in `wrangler.jsonc`, badges 「信用卡 · Apple Pay · Google Pay · Samsung Pay」; `scripts/deploy.sh` now defaults to the production gateway
- §2 home: the 3D coverflow is replaced by a staggered vertical wall (3 columns ≥900px, 2 below) of 20 real record sections captured by `scripts/showcase-slices.mjs`; CSS loop, eased pause on hover / focus, static on reduced motion
- §3 borderless home and Studio: header, footer, disclosure, cost-card and choice borders removed; NewebPay disclosures unchanged

## Phase 18 deliverables
- §1 Gemini secondary STT in 15-minute windows (was 120: one JSON response stopped around 0:02 on a 68-minute recording). One upload, every window reuses the file URI, 3 windows in flight, segments merged in time order with boundary duplicates dropped, file deleted in cleanup. Gemini can't clip audio parts (`video_metadata` offsets are video-only, probed live), so each call bills the whole file's audio; the quote prices windows × audio (`GEMINI_WINDOW_MINUTES` shared by quote and provider). 1-hour crafted estimate ≈ NT$83 → `/pricing` and FAQ now say 約 NT$75–85
- §2 grounded proper-noun check (`worker/lib/generation/verifyEntities.ts`): the blueprint lists ≤ 8 doubtful names under 「## 待查證名詞」 (`名詞 | context: …`); one `gemini-4-hydrogen` call with `google_search` gets only those lines (live: 443 input tokens, Bukitism → Buchheit, Nivy → Nivi, 勇器 → 勇氣); only spelling-level fixes are accepted (no sentences, added numbers or unasked terms); the map goes to the writer and designer as 「名詞拼寫查核」; saved in `entities.json` for retry resume; skipped on any failure. Own quote/receipt line (`verify`, tokens + US$14/1k search queries) and `cost_events.item = entity_verification`. With it the 1-hour examples are clean ≈ NT$71, crafted ≈ NT$85 → `/pricing` 約 NT$60–75 / 75–90, FAQ up to NT$90
- §3 Claude on Amazon Bedrock (`CLAUDE_PROVIDER=bedrock`): Workers-native, no AWS SDK. Bedrock's `bedrock-mantle` endpoint serves the Messages API unchanged, so the lazily-loaded Anthropic SDK streams and parses as before; `worker/lib/generation/bedrock.ts` supplies the base URL and a signing `fetch` (Bedrock API key → `Authorization: Bearer`, else Web Crypto SigV4 for service `bedrock-mantle`, verified against botocore), strips `?beta=true` / the Anthropic key, and server-side fallbacks are not sent (unsupported there). Blueprint, design and editor revisions all go through `claudeClientOptions(env)`; Bedrock only when chosen and fully configured, otherwise the direct API. Model default `anthropic.claude-opus-5-5` (`BEDROCK_CLAUDE_MODEL_ID`); receipts map Bedrock ids to the Anthropic list rate. Env vars in `.env.example`, steps in `DEPLOY_CHECKLIST.md`; deploy pipes the new secrets when present

## Phase 17B deliverables — spec §2–§3
- Home is a 3D spatial gallery: one quiet line, a `motion/react` coverflow (perspective 1200px, spring position → rotateY / translateZ / scale / edge blur; drag, wheel, arrow keys, dots; reduced-motion flat fan) of four real records, one creation pill, full-page drop veil; pricing / how / FAQ tucked below
- Four public showcase records, rendered with the Phase 17A pipeline and published as static sandboxed pages in `public/showcase/<slug>/` (index.html + cover.webp; `scripts/publish-showcase.mjs`): Naval 〈Live in the Future〉 (68 min, English; nocturne), 楊士毅〈沒有門檻的幸福〉 (55 min radio-studio interview; reading-room), 愛瑞克 50+Talk EP.52 (34 min, one static frame; reading-room), 小Lin說 AI 巨頭資本混戰 (19 min, moving visuals; lecture). Model cost US$2.67 / 2.08 / 1.47 / 1.60. No audio or video committed (sources stayed in /tmp)
- Mind-reading Studio: files (borderless), one optional note line 「有什麼想特別留意的？（選填）」, 樸素／精緻, TWD quote, one CTA; 「只要逐字稿或素材包？」 link for transcript-only / AI pack. Mode cards, event form and the 更多選項 wall removed; language auto; Soniox terms auto-extracted from slide text + file names (`worker/lib/stt/autoTerms.ts`, new pipeline step `auto-terms`)
- Spatial design layer `src/styles/spatial.css` + `docs/BRAND_AND_DESIGN.md` §11; LazyMotion keeps the entry at 110 KB gzip (motion features in a lazy 16 KB chunk); dead hero / mode-card CSS and HeroStory removed
- Tests 273 unit/integration + 14 Playwright (gallery keyboard/dots → /showcase/<slug>/, 375 px gallery + three showcases without overflow); fresh screenshots incl. showcase-*.webp and home-gallery-zh.webp

## Phase 17A deliverables — `docs/PHASE17_DESIGN_DIRECTOR_AND_3D_GALLERY_SPEC.md` §1
- Design Director section (frontend-design: purpose / tone / constraints / one memorable thing; type scale, wide-and-narrow rhythm, restrained colour, no generic AI chrome) in both Claude design prompts — part of the cached system prompt
- Record layout: prose column clamp(760px, --measure, 800px), `.wide` (≈1000px) and `.bleed` breakouts, works through `<section>`/`<header>` wrappers; side TOC only ≥1280px (record shifts left, 64px gap, no scrollbar, top/bottom fade mask), compact pill TOC below
- Prose: crafted tier writes with Gemini 4 Neon (Hydrogen fallback), clean with Hydrogen, scratch Neon; blueprint effort medium; idiomatic translation rule (活在未來, 乘著 AGI 浪潮); 2–4-sentence / 160-char paragraph rule replaced by 150–280-char coherent paragraphs. 1-hour quote: clean ≈ NT$66, crafted ≈ NT$79

## Phase 16 deliverables — `docs/PHASE16_UI_SYSTEM_AND_3TRACK_AUDIT_SPEC.md`, audit in `docs/PHASE16_3TRACK_AUDIT.md`
- §1 copy: legal pages ~14% shorter, all three NewebPay disclosures intact; 「精美圖文紀錄」 → 「圖文紀錄」 everywhere
- §2 design system: `--link` / `--link-hover` / `--link-underline` / `--focus` tokens (no browser blue; AA light + dark), finished base styles for selection, code/kbd/pre, lists, tables, summary, hr; records use the same link treatment
- §3 footer: calm two-column footer (mark, support/billing/hours left; 收費標準 · 退款與條款 · 隱私權 + © right), clean 375 px stack; screenshots refreshed + `pricing-zh.webp`
- §4 audits (three subagents): **security** — free-unlock window (High), duplicate unlock payments, late NewebPay SUCCESS, crash-after-paid, parallel previews, bad payload, unlock rate limit, TOC entities, mid-tag truncation, all with regression tests; **performance** — assignBlockIds 388 → 3.7 ms, base64 28 → 0.21 ms, Worker bundle 1,894 → 773 KB (lazy Anthropic SDK), parallel image fetch, per-record mood CSS, og-default 179 → 81 KB; **tokens** — lean three-stage design prompt (≈−2.2k input), no duplicate TOC / restated CSS, retry resume from saved blueprint + prose (≈ −US$0.69 per retry), 1280 px photos (−0.9k vision tokens each), 1-hour reviser transcript cache

## Phase 15 deliverables — `docs/PHASE15_READABILITY_OG_AND_NEON_EXPERIMENT.md`
- **§4 NewebPay store review** (live): `/pricing` 收費標準（新台幣）, `/terms` 退款政策與服務條款, `/privacy` 隱私權政策 — bilingual, public; content in `src/content/legal.ts` (prices are the quote engine's real 1-hour estimates: transcript ≈ NT$15, clean ≈ NT$40–45, crafted ≈ NT$50–60; NT$30 one-off minimum; wallet NT$100/300/500, no expiry, no auto-renew; failed-job and cap refunds; CPA Art. 19 exception with 7-day window and 3–5 business-day refunds; wallet refunds). Quiet global footer (support@ / billing@ / hours / links), TWD pricing strip + FAQ on the landing page. Unit + E2E
- **NewebPay production**: store status on the member center is **商店審核中 (under review) for every payment method**. MerchantID / HashKey / HashIV were copied from the member center via selection + ⌘C → clipboard → `~/.config/inkspool/secrets.env` (chmod 600, never seen) → `wrangler secret put` over stdin. `NEWEBPAY_ENV=production`; live checkout verified (no payment): form posts to `https://core.newebpay.com/MPG/mpg_gateway`, TradeSha verifies with the stored keys, decrypted order has the correct NotifyURL / ReturnURL, card only. NewebPay will decline payments until the review passes. Store logo and store-level API URLs were not saved (the store-data form is under review; URLs are sent per order anyway)
- **Gemini 4 routing**: blueprint expansion → `gemini-4-hydrogen` ($1.50 / $7.50); whole article from scratch → `gemini-4-neon` ($3 / $15). Ids verified on the key (`/v1beta/models`, 200 with thinkingLevel). No older Flash/Pro by default, never Flash-Lite
- **§1 favicon + meta/OG**: every standalone record embeds an inline SVG reel favicon tinted with the record's accent, and always emits description, og:title/description/type/image (fallback `og-default.png` 1200×630, type from extension), og:image:width/height, twitter:card `summary_large_image`, article:published_time (build date fallback). `tests/unit/standalone.test.ts`
- **§3 Naval v2** (`docs/NAVAL_V2_EXPERIMENT.md`): reused transcripts and stills; Claude blueprint → Gemini 4 Hydrogen → Claude design: US$2.12, 622 s, full 0:00–1:07 coverage, 0% paragraphs over 160 chars (v1: 24%), 14 kickers, 15 accent h3, TOC with times, SVG favicon, full OG. The run exposed blueprint sizing: effort medium needed 46.5k tokens and a truncated blueprint dropped the last 9 minutes → now effort low + compact notes (16k tokens here), larger cap, hard reject on `max_tokens`, tail-gap log; the quote's blueprint estimate is now data-based, so `/pricing` 1-hour examples moved to clean ≈ NT$60–70, crafted ≈ NT$70–80. TOC parser fixed for block ids; `scripts/rebuild-record.ts` rebuilds HTML from raw.json without model calls; prompts stop inline 「（推測）」 hedges
- **§2 readability** (from Variant A): 2–4 sentence paragraphs (writer + designer; designer may split long paragraphs without rewording), accent time-range kicker `<p class="ink-kicker">` above every h2, accent h3 with a left rule, single-idea diagrams, sticky TOC from 1100px (narrow 1100–1299px, wide ≥1300px) with the kicker's start time, collapsed `<details>` on phones

## Phase 14 (in progress) — paid Gemini routing + NewebPay production
- **Gemini paid billing confirmed** (2026-12-02, key probed, never printed): `gemini-3.1-pro-preview` and all full-tier Flash (3.5–3.8) return 200; 2.5 models still 404. Paid tier: prompts not used for training
- **Founder's routing**: Gemini expanding/rewriting Claude's blueprint → full-tier Flash (`gemini-3.8-flash → 3.6-flash → 3-flash-preview`, `thinkingLevel: low`); Gemini writing the whole article + structure from scratch (no blueprint) → **Gemini Pro** `gemini-3.1-pro-preview` (stable id, $2 / $12 per 1M, `thinkingLevel: medium`, its own `WRITER_SCRATCH_SYSTEM` with speaker map, genre structure, inventory and design notes). Never Flash-Lite. `writerChain(preferred, task)`, `PRO_WRITER_MODEL` / `HYBRID_ARCHITECT=0` env. Pipeline: blueprint fails → Pro from scratch → Claude design; Pro fails → Claude-only. Quote with architect off prices the prose line as 「全文撰寫（Gemini Pro）」
- **NewebPay methods**: every MPG method is an explicit flag (`NEWEBPAY_ENABLE_CREDIT` default on; Apple Pay, Google Pay, 台灣 Pay, LINE Pay, ATM default off) so checkout never sends an unenabled method; Studio badges follow `features.payMethods`
- **Blocked on the user**: NewebPay member center needs the user's password + CAPTCHA, so production MerchantID / HashKey / HashIV, the enabled-method list and the console URLs are not wired yet; live stays `NEWEBPAY_ENV=sandbox` (see DEPLOY_CHECKLIST → Going live with the approved store)

## Phase 13 deliverables (done) — founder's three-stage pipeline
- **Stage 1, Claude architect & fact-checker** (`worker/lib/generation/blueprint.ts`, `ClaudeGenerator.blueprint`, effort medium): reads both transcripts, the cross-check report, slides, roster and photo labels; emits a dense Editorial Blueprint (genre/tone + mood, time-windowed speaker map with anchors, title, 30-second version, chapter plan with every fact/number/arithmetic/quote and timestamps, genre sections, ≤6 questions, chart + photo plan). Notes, not HTML, so it is small next to the design stage
- **Stage 2, Gemini prose writer**: expands the blueprint (single source of truth for facts, attributions, structure, quotes) into zh-tw-writing prose; the transcript is only a reference for voice and verbatim quotes. **Flash-Lite banned**: `isProseModel` / `writerChain` allow full-tier Flash/Pro only; chain `gemini-3.8-flash → gemini-3.6-flash → gemini-3-flash-preview` (all with published prices; checked on this key: 3.8 often 503, 3.7/Pro 429, 2.5 404); `writerThinking`: 3.x `thinkingLevel: "low"`, 2.x `thinkingBudget`; one 4 s retry on 429/503; short-draft guard kept
- **Stage 3, Claude designer**: keeps the prose verbatim, fixes only sentences that contradict the blueprint, follows the blueprint's speaker map, mood, charts and photo plan; no raw transcripts in the design turn
- **Fallbacks**: no blueprint → Claude-only (failed architect call not billed); no prose → Claude-only that follows the blueprint (blueprint billed, writer not). Integration tests via mock-only hooks
- **Pricing**: `blueprintTokens` + quote line `architect` 「架構與查核（Claude）」, receipt line per model, cost item `claude_blueprint` (migration `0006_blueprint_cost_item.sql`); the >45-min Claude-only workaround is removed; Gemini rates added for 3.6 Flash, 3 Flash preview, 3.1 Pro preview (3.8/3.6 Flash double on 2027-01-01)
- `scripts/render-record.ts` runs all three stages (`--speakers` supported); live smoke on the fictional book-club sample (4.8 min): 241 s total, US$0.76 (blueprint $0.158, prose by gemini-3.6-flash while 3.8 was overloaded $0.015, design $0.483)

## Phase 12 deliverables (done) — `docs/PHASE12_NAVAL_AB_AND_POLISH_SPEC.md`, review in `docs/NAVAL_AB_REVIEW.md`
- Naval Variant A (local `recording-to-notes-page` + `zh-tw-writing`, from the saved transcript, no new STT) in gitignored `benchmarks/2026-12-01-naval-demo/variant-a-skill/`; a Critical Review Subagent compared it with the platform record (A 4/3.5/4/3/3.5 vs B 2.5/3/3.5/3.5/2) and listed P0–P2 gaps, including errors in A that were then corrected
- **Speakers**: `worker/lib/generation/roster.ts` — `context.speakers` (label map *or* plain roster) reaches the Gemini writer, the Claude designer and Claude-only; `SPEAKER_MAP_RULES` builds a time-windowed label→person map from anchors (labels swapped mid-recording on Naval); the designer may correct attributions against the transcript
- **Photos**: `PHOTO_CAPTION_RULES` — captions describe the photo's own timestamp, never name people without roster + visible evidence, close-ups don't name the current speaker
- **Structure**: podcasts/lectures chaptered chronologically with `start–end` under every h2; zh-first pull quotes; ≤6 participant-answerable 沒把握 items; no pipeline jargon (撰稿人/紀錄稿) for readers; coverage pass; more banned AI phrases; chart rules (one variable per axis, no sliders on invented numbers, ≥11px SVG text on phones)
- **Art direction**: four contrast-tested mood presets in `recordCss.ts` (`broadsheet`, `nocturne`, `lecture`, `reading-room`, chosen via `data-mood`) + shape tokens (`--measure`, `--leading`, `--pull-size`, `--photo-frame`, `--chart-rule`); designer must state a direction and colours sampled from the photos; `artDirectionWarnings` logged; Noto Serif TC replaces LXGW WenKai (為/爲)
- **Navigation**: generated TOC (≥5 chapters) with start times, collapsed on phones, sticky rail ≥1220px (`standalone.ts`, off in the editor)
- **Writer**: drafts under 70% of `targetChars` are retried once with feedback, then the next model; recordings over 45 min go Claude-only (quote and pipeline decide through `usesWriter`)
- **Cross-check**: English number words normalized (Naval: 6 false "high" items → 0)
- `.impeccable/` (design-hook local state) gitignored

## Phase 11 deliverables (done) — `docs/PHASE11_PUBLIC_PODCAST_DEMO_SPEC.md`
- `worker/lib/generation/genre.ts`: `guessGenre` prior (title/notes, vocabulary, speaker balance) for meeting / podcast / lecture / book club; `GENRE_GUIDE` per-genre structures (podcasts get 核心主張／關鍵觀念／值得帶走的問題, 名詞與觀念, 延伸思考, no 進度/待辦); `ART_DIRECTION` per-record CSS-variable overrides from tone + photo palette (dark mode, 4.5:1). Wired into the Gemini writer, the Claude designer and Claude-only; meta `genre`. `tests/unit/genre.test.ts`
- **Bug** found by the demo: Claude's output cap was flat (56k) and truncated a 68-minute podcast → `maxTokensFor(..., minutes)` adds 400 tokens per minute beyond 20 (quote cap follows)
- `scripts/render-record.ts`: `--photos <dir>` (+ labels.json), `--notes`, `--terms`, `--language`, and reuses a previous run's `{primary, secondary}` transcript
- Naval Podcast demo (public YouTube episode, 67.9 min, 8 video stills): Soniox + Gemini agreement 93.3% (6 high), detected `podcast`, US$1.92 for the successful run (+ US$1.37 for the truncated first attempt), outputs in gitignored `benchmarks/2026-12-01-naval-demo/`; raw media only in `/tmp/inkspool-naval-demo/`

## Phase 10 deliverables (done) — see `docs/AB_BENCHMARK_REPORT.md`
Same real recording through the local skill (A) and the live pipeline (B, then B2/B3/B4), outputs and side-by-side 1440/375 screenshots in gitignored `benchmarks/2026-11-30/`. Rubric: prose 2 → 4, structure 3 → 4, honesty 2 → 5 after fixes; visuals already ahead of the baseline. Shipped:
- **Bug**: Gemini secondary STT sent `thinkingBudget: 0`, which Gemini 3.x rejects (400), so every live job ran Soniox-only → `thinkingOff(model)`
- Writer retries an overloaded model (429/503) after 3 s / 10 s before falling back
- Writer prompt: `<inventory>` coverage checklist (stripped before design), length floor `targetChars`, no outside-knowledge corrections, role names for unnamed speakers, ideas count as progress, more banned AI-tell phrases
- Design stage gets the primary transcript as an editing reference (quote input estimate updated) with a narrow brief: restore dropped details, drop unsourced facts, rename speakers by role, de-AI phrasing
- Open: hybrid now costs ~85% of Claude-only on this recording while `gemini-3.8-flash` is overloaded; enable Gemini billing

## Phase 9B deliverables (done) — 204 Vitest · 12 Playwright E2E · typecheck · lint · build · npm audit 0 · secret scan clean
| § | What shipped |
|---|---|
| 1 File list | One rounded surface per file group, hover tint, no `border-bottom` dividers |
| 2 Record/editor chrome | One `mode-toggle` button (檢視 ↔ 編輯), 分享 as a `quiet-btn`, ✦ AI 修改 as a bottom-right `.ai-fab` (icon pill on phones) |
| 3 Generate, then pay | `migrations/0005_record_paywall.sql` (`records.payment_status`, `jobs.preview`); `worker/lib/records/paywall.ts`: eligibility (≤30 min audio, not BYOAI, no other unpaid record, 1 preview per IP per 24 h via `rate_limits`), `paywallMiddleware` (402 `PAYMENT_REQUIRED` for owners on download/pack/prompt/report/transcript/host/editor/content/checkpoint/assets/revisions/chat/republish/edit/print; non-owners still 404), `/r/:id/view` serves the first ~35% cut at a block boundary + frosted fade + copy/print/context-menu deterrents. Unlock via wallet (atomic debit + flip, idempotent) or checkout/NewebPay (`?unlocked=1`); overpayment credited back. Auto-host skipped for unpaid records; export.zip skips them. Studio defaults to 先整理預覽 when eligible; Record shows a 預覽 chip and the unlock bar. Tests: `tests/integration/paywall.test.ts` (5), NewebPay unlock, `tests/e2e/preview.spec.ts` |
| 4 Landing + copy | `public/sample/index.html` is a real two-stage render of a fictional book-club transcript (`scripts/sample/book-club-transcript.json`, `scripts/render-record.ts`), served under the user-HTML sandbox CSP; 「看成品範例 →」 link under the drop zone. Cost card: one `約 NT$X` + small `上限 NT$Y`, line items folded into 明細; payment badges (Apple Pay · Google Pay · 信用卡 · 藍新) replace the long paragraph; one-line trust footer; helper texts cut to ≤18 characters |
| Fixes found on the way | Sanitizer kept dropping the `/` of self-closing SVG tags, so `<rect …/>` swallowed its siblings and charts rendered empty (fixed + regression test). `gemini-2.5-flash` is closed to new projects: STT now uses `gemini-3.5-flash-lite`; the writer tries `gemini-3.8-flash` then falls back to `gemini-3.5-flash-lite` on 404/429/5xx/timeout, each priced per model (`GEMINI_RATES`) |
| 5 Mobile polish | Phones (≤ 640 px) show only the Moku mark (link `aria-label="Inkspool"`); hero story loops on its own with a 4.5 s rest on the finished page (resumes when the tab is visible again, static under reduced motion), replay button removed; trust checks in a 2×2 grid on phones; one-line hero subtitle; dropzone 「放進錄音與簡報」 / 「錄音 · PDF · PPTX · 照片」 (en: "Add recordings and slides" / "Audio · PDF · PPTX · Photos") |
| Ops | Email Routing verified (`support@`, `billing@` → owner, enabled). Screenshots refreshed (+ `record-preview-zh`), NewebPay store images re-exported |

## Phase 9 progress (`docs/PHASE9_UI_DISTILL_AND_HYBRID_WRITER_SPEC.md`)
| § | Status | What shipped |
|---|---|---|
| 1 UI distillation | ✅ | Record/editor header: `AI 修改` + `分享` are the only text buttons; 版本紀錄 / 下載 / 更多 are borderless 32 px icon buttons with tooltips; audio-deleted pill → shield icon with tooltip, 「5 處需要確認」 → quiet `⚠ 5` chip; compact icon-led 檢視/編輯; 36 px tinted format bar without the helper text (moved to tooltip); one-line AI drawer intro; low-contrast chips |
| 2 Craft tier | ✅ | `craftLevel: clean \| crafted` in `JobOptions` (schema default crafted), Studio selector under the modes, `CRAFT_FACTOR` on Claude output budget (clean ≥ 25% cheaper on the layout line, live quote), prompt instructions for both (clean still adapts palette from slides/photos) |
| 3 Hybrid pipeline | ✅ | `worker/lib/generation/hybrid.ts`: Gemini manuscript writer (zh-tw-writing principles, thinking budget 1024) → Claude designs from the manuscript (preserve prose, no raw transcripts). Falls back to Claude-only without `GEMINI_API_KEY`, with `HYBRID_WRITER=0`, or if the writer fails (never billed). Quote/receipt line `writer`, `cost_events` `gemini_writing` + `claude_design` (migration `0003_hybrid_cost_items.sql`). Unit + integration tests |
| 5 Pricing copy | ✅ | US$0.10 line renamed 「雜支」 / "Misc. overhead"; landing/FAQ no longer explain it |
| 7 Email allowlist | ✅ | `shared/emailPolicy.ts` (global + Taiwan providers, .edu/.edu.tw/.ac.jp/.ac.uk/.gov.tw, disposable denylist, `EMAIL_ALLOWLIST_EXTRA`); enforced in `/api/auth/email/start` before any challenge/email (400 `email_not_allowed`) and instantly in the Login form |
| 8 NewebPay | ✅ (code) | `worker/lib/billing/newebpay.ts` (Web Crypto AES-256-CBC with NewebPay's 32-byte padding, uppercase SHA-256 TradeSha; tested byte-for-byte against OpenSSL), `worker/routes/newebpay.ts` (checkout page that auto-posts the MPG form, verified idempotent NotifyURL, ReturnURL, signed local mock gateway), migration `0004_newebpay.sql`, TWD pricing (cap rounded up, NT$30 minimum, top-ups NT$100/300/500), overpayment and failed jobs credited to the wallet (guests on sign-in), `PAYMENT_PROVIDER` switch (Stripe kept). Unit + `integration-newebpay` project + E2E on NewebPay. Live keys pending the user's NewebPay store approval |
| 6 Mascot via ChatGPT | ✅ | One ChatGPT generation (Claude in Chrome) → `design/mascot-chatgpt/chatgpt-sheet-v1.png`; Moku v3 SVG redrawn from it (standing bear/tapir, face patch with dip, warm smiles, side-tail scarf, props per state); favicon, icons 32/192/512, apple-touch, OG card regenerated and visually checked |
| Email Routing + showcase | ✅ | Cloudflare Email Routing enabled on `inkspool.app`: `support@` and `billing@` forward to the owner's verified address. Four 1280×800 JPG store images exported to `~/Downloads/inkspool-newebpay-images/` (not in git) |
| 4 Live keys + deploy | ✅ | `ANTHROPIC_API_KEY` (Claude Console, key `inkspool-prod`, no expiry) and `GEMINI_API_KEY` (AI Studio, new project `inkspool`, key `inkspool-prod`) created in Chrome, copied to `~/.config/inkspool/secrets.env` (chmod 600) via clipboard, clipboard cleared, both verified with HTTP 200. Stripe skipped (NewebPay instead); NewebPay keys pending store approval |

Also fixed while testing: the studio quote now refreshes after PDF page images finish uploading.

## Phase 8 deliverables (done) — see `docs/PERF_AND_SEC_AUDIT_R2.md`
| Item | Result |
|---|---|
| Moku v2.1 | Snout that read as an O mouth → button nose + a mouth per state; props moved onto the scarf; favicon, icons, OG regenerated and visually checked |
| Audits | Dedicated performance and security subagents (read-only, with benchmarks/probes) |
| Performance | ZIP backpressure (200 MB → 5 MB buffered), Claude image budget (~144 MB → ≤ 24 MB base64), PROMPT.md beside the pack, PDF text cap, browser DSP at 16 kHz mono in place (10 min: 541 → 323 ms, 293 → 73 MB), long-segment aligner fix, Library N+1 → 1 query, SSE ~1,200 → ~300 reads, 304s on hosted content, parallel asset fetch, route + locale code splitting (initial JS 114.7 → 87.0 KB gz), CJK font CSS 148.5 → 104 KB gz |
| Security | H1 login CSRF guest takeover, H2 forged audio duration, H3 OTP race + per-email budget + IPv6 /64 keys, M1 unguessable slugs + `RL_SHARE`, M2 share wrapper with sandboxed frame, L1 slug race, L2 PPTX XML budget, L3 sanitizer mXSS/CSS/href, L4 owed reservation, L5 draft guard, redaction patterns; `npm audit` 0 |
| Also | MIT `LICENSE`, Cloudflare Web Analytics allowed on the app CSP only |
| Tests | 173 Vitest (new: `perf-r2`, `security-r2` unit + integration), 11 Playwright E2E |

## Phase 7 progress (`docs/PHASE7_REDESIGN_AND_AUDIT_SPEC.md`)
| § | Status | What shipped |
|---|---|---|
| 1 Design review + typography | ✅ | Design-review subagent → `docs/DESIGN_OVERHAUL_NOTES.md` (critique, 7 references, type decision, 20-item checklist). Fonts: Fraunces (display Latin) + LXGW WenKai TC (display CJK, `--font-hand`) + Inter / Noto Sans TC Variable (UI); CJK loads async by unicode-range slice. Phrase-aware CJK heading wrap (`Phrase.tsx`, `Intl.Segmenter` + clause grouping), `word-break: keep-all` on record headings. Studio collapses the hero into a compact header once a file is added; 01–04 vendor strip removed; crop marks removed from drop zone and mode cards; mode-card thumbnails; cost card shows two totals with line items behind 「明細」; squared 檢視/編輯 and 繁中/EN controls; record viewer bottom action bar on mobile |
| 2 Mascot v2 | ✅ (hand-drawn) | ChatGPT in Chrome was **not available** (no browser-control tools in the session), so Moku v2 was drawn as code to the spec: round bean, cream face patch, dot eyes, scarf, props per state, dark-mode sticker edge. Six states, favicon (head only), icons 32/192/512, apple-touch, OG card regenerated. Notes + a ready ChatGPT prompt in `design/mascot-chatgpt/README.md` |
| 3 Copy + hero story | ✅ | zh-TW/en copy rewritten short; animated SVG hero story (`HeroStory.tsx`: inputs land → reel spools → page prints → link + offline stamp; plays once in view after fonts, replay button, reduced-motion static frame); trust strip; 「怎麼運作」 and FAQ collapsed into `<details>`; FAQ prices checked against `quote()` (1 h ≈ US$1.30 editorial, US$0.54 transcript) |
| 4 Bilingual i18n | ✅ | `src/messages/{zh-TW,en}.json`, `useI18n()/t()`, 繁中/EN switch in the header, persisted in `localStorage`, default from `navigator.language`; server error codes translated via `errors.*`; audio-health and upload problems return keys. `tests/unit/i18n.test.ts`: key parity, placeholders, **zero trailing 。/. on headings**, zh house style, zero Han characters in UI source, every `t()` key exists. `tests/e2e/i18n.spec.ts`: EN default, switch, persistence, 375 px EN overflow |
| 5 PM audit | ✅ | `docs/PM_AUDIT_REPORT.md`. Real fixtures (3-page CJK PDF with image, 4-slide PPTX with notes + picture, JPEG photos; generators in `scripts/make-fixtures.mjs`, `scripts/make-pptx.py`). `tests/unit/real-fixtures.test.ts` + `tests/e2e/pm-audit.spec.ts` cover PDF/PPTX/photos → record, offline HTML, print, BYOAI ZIP, no PPTX export. Fixed: PDF Kangxi-radical text (「⽉」→「月」), mock records now show slides/notes/all images, English job failure messages |
| 6 Domain, email, keys, deploy | ✅ live, ⚠️ keys | **https://inkspool.app is live** (custom domain route, Let's Encrypt, `mock:false`, security headers verified, live UI checked in zh/en). Email Service on `inkspool.app` with `send_email` → `EMAIL`, `EMAIL_FROM="Inkspool <noreply@inkspool.app>"`; a live sign-in send returned 200. Secrets set: `SESSION_SECRET`, `SONIOX_API_KEY`. **Not created:** Anthropic, Gemini and Stripe keys (no Claude in Chrome tools in this session). Payments and Claude are off in production with a visible notice. `~/.config/inkspool/secrets.env` (chmod 600) is ready and `scripts/deploy.sh` reads it. Steps are in `DEPLOY_CHECKLIST.md` |
| 7 GitHub + README | ✅ | History scan: no API keys, tokens, `.env`/`.dev.vars`, or audio files in any commit; the real Soniox key was compared against every commit and tracked file (never printed): absent. Only fake strings in the redaction unit test. 9 WebP screenshots in `docs/screenshots/` (540 KB, `scripts/readme-shots.mjs`). New README: mascot, Shields.io badges, screenshot grid, Mermaid workflow, local setup, tests, deploy. Public repo **github.com/ncchen99/inkspool** with description, homepage and topics; `main` pushed |

Verification after §1–5: 155 Vitest · 11 Playwright E2E · typecheck · lint · build. Screenshots reviewed at 1440 and 375 px, light and dark, zh-TW and en.

## Key decisions (read before resuming)
- **Stack**: one Worker (Hono API + static SPA assets) built with Vite 8 + `@cloudflare/vite-plugin`; React 19; D1/R2/KV; **Cloudflare Workflows** for long jobs (inline runner in mock mode).
- **Toolchain pins**: TypeScript `~6.0` (typescript-eslint does not support TS 7 yet); Vitest `~4.1` with `@cloudflare/vitest-plugin` (renamed from `vitest-pool-workers`). npm 11 blocks install scripts: `allowScripts` in package.json approves esbuild/workerd/fsevents only.
- **Money** is integer micro-USD. **Quote = estimate + cap**; charge/hold the cap, settle exact cost, refund the rest; failed jobs fully refunded.
- **Pricing constants**: Soniox async $0.10/h; Gemini 2.5 Flash audio $1.00/M tokens (32 tok/s), output $2.50/M; Deepgram Nova-3 $0.0052/min; Claude Opus 5.5 $4/M in, $20/M out, cache read $0.20/M. Tip $0.10. Hosting $0.01 flat.
- **Claude**: `claude-opus-5-5`, streaming + `finalMessage()`, adaptive thinking, effort `high`, `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`).
- **Contrast**: brand vermilion `#D94B2B` fails AA for white button text (4.2:1) → buttons use `--action #C4401F` (5.1:1); amber text uses `--amber-ink`.
- **Stage order deviation**: raw audio is deleted right after transcription (status `deleting_audio` sits between `transcribing` and `cross_checking`), honouring the brief's "strictly deleted immediately after transcription" promise.
- **`/api/me` creates the guest** so the identity-bound CSRF token is stable from the first request.
- **Quote is a cap**: wallet holds the cap → release + exact debit; Checkout charges max(cap, $0.50) → partial refund of the difference (never below Stripe's floor).
- **Audio**: 4th-order (not 2nd) high-pass because the spec's own test needs > 15 dB at 50 Hz; noise attenuation runs after the leveler/compressor and the leveler returns to unity in pauses, otherwise SNR drops on real meeting audio (measured). 16 kHz WAV can be larger than a compressed phone m4a (≈ 1.9 MB/min) — accepted for accuracy, bounded by the 90-min in-browser limit.
- **Editor authz**: non-owners get 404 on every editor route (no id probing); missing CSRF → 403.
- **AI revision accrual** is gated on the estimate (not the cap) so whole-document turns are possible for guests; one overshoot is bounded by max_tokens and blocks further accrual until settled.
- **Anthropic SDK 1.x** sends API keys as `Authorization: Bearer` (verified in tests).
- **CJK fonts** load asynchronously (`src/styles/fonts-cjk.css`: LXGW WenKai TC 400/700 + Noto Sans TC Variable, unicode-range slices) so critical CSS stays small. Brand name 墨軸 lives in `meta.brandZh` so UI source has zero Han characters.
- **i18n**: dotted keys; heading keys end in `title`/`heading` and must not end with 。 or `.` (enforced by test). Playwright runs with `locale: "zh-TW"`.
- **Workers Paid plan required** in production (CPU + bundle size). Documented for the deploy checklist.

## Missing API Keys / User Actions Needed
- `SONIOX_API_KEY`: ✅ present (`~/.config/soniox/env`); live adapter verified
- **Live site**: https://inkspool.app (deployed 2026-11-30). Add keys to `~/.config/inkspool/secrets.env`, then rerun `SKIP_CHECK=1 ./scripts/deploy.sh`
- `ANTHROPIC_API_KEY`: ✅ live
- `GEMINI_API_KEY`: ✅ live — ⚠️ **enable billing on the AI Studio project `inkspool`**: on the free tier Google may use prompts for training, which is not acceptable for user recordings. `gemini-3.8-flash` list price doubles on 2027-01-01 (update `GEMINI_RATES`)
- `STRIPE_SECRET_KEY` / `STRIPE_PUBLISHABLE_KEY` / `STRIPE_WEBHOOK_SECRET`: ❌ needed for payments (webhook endpoint `/api/webhooks/stripe`)
- Email sender: ✅ Cloudflare Email Service on `inkspool.app`
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`: optional
- Stripe webhook endpoint `https://inkspool.app/api/webhooks/stripe` (4 checkout events), test mode first
- Decide on Cloudflare Web Analytics auto-injection (the CSP currently blocks it)

## Session Log
- `2026-12-11`: Phase 26 draft — optional all-Claude (Sonnet 5.5) writer, blueprint and design system; off by default.
- `2026-12-11`: Phase 26 fixes from the real runs — H:MM:SS chapter ranges + `normalizeChapterClocks()`, quote recalibrated to measured Claude spend.
- `2026-12-04`: Phase 24D — real 68-minute sectioned harness benchmark and calibration.
- `2026-12-03`: Phase 24C — sectioned blueprint map-reduce for 2–3 hour recordings.
- `2026-12-03`: Phase 24B — adaptive sectioned harness, shared design system, per-section repair.
- `2026-12-03`: Phase 24A — durable generation steps, deterministic QA gate, targeted repair.
- `2026-12-03`: Phase 23 — settle CHECK fix, chunked Gemini upload, writer fetch binding, mobile wake recovery, background jobs.
- `2026-12-03`: Phase 22 — phone audio formats, reference web pages from the note line.
- `2026-12-03`: Phase 21 — output language follows the UI, live OS dark mode, globe language menu.
- `2026-12-03`: Phase 20 — no minimum charge, whole-document wall, calmer home.
- `2026-12-03`: Phase 19 — live NewebPay methods, vertical showcase wall, borderless pass.
- `2026-12-02 08:00`: Phase 18 complete — 15-minute Gemini STT windows, grounded name check, Claude via Amazon Bedrock.
- `2026-12-02 06:00`: Phase 17 complete — Design Director records, 3D gallery home, four showcases, mind-reading Studio.
- `2026-12-02 01:00`: Phase 16 complete — copy, link tokens, footer, three-track audit fixes.
- `2026-12-02 16:40`: Phase 15 §3 Naval v2 experiment + blueprint sizing / truncation fixes, TOC kicker fix.
- `2026-12-02 15:40`: Phase 15 §4/§1/§2 + Gemini 4 routing shipped; NewebPay production keys live (store still under review).
- `2026-12-02 10:30`: Phase 14 part 1 — paid Gemini Pro/Flash routing, explicit NewebPay method flags; NewebPay production keys wait on the user's login.
- `2026-12-02 02:40`: Phase 13 complete — three-stage pipeline, Flash-Lite banned for prose, migration 0006.
- `2026-12-01 10:10`: Phase 12 complete — Naval A/B review, speakers/captions/structure/art-direction/TOC fixes.
- `2026-12-01 21:20`: Phase 11 complete — genre/tone-adaptive prompts, long-audio output cap, Naval podcast demo.
- `2026-12-01 04:50`: Phase 9B §5 mobile polish shipped.
- `2026-12-01 00:40`: Phase 10 complete — A/B benchmark, Gemini STT fix, writer/design prompt improvements.
- `2026-11-30 23:59`: Phase 9B complete — pay-after-preview, UI refinements, sample record, copy diet; migration 0005.
- `2026-11-30 00:10`: Phase 6 complete — inkspool-* D1/R2/KV provisioned and migrated, dry-run deploy verified, README + DEPLOY_CHECKLIST + deploy script.
- `2026-11-29 23:45`: Phase 5 complete — audit fixes, full suite green, live Soniox smoke test.
- `2026-11-29 23:10`: Phase 4.6 complete — client-side speech conditioning, verified on the real recording.
- `2026-11-29 22:30`: Phase 4.5 complete — inline editor + AI revision studio, versions, republish.
- `2026-11-29 14:12`: PM initialized `/Users/ncchen/Documents/Inkspool` and created `PM_BRIEF.md`. Handing off execution to Claude Code.
- `2026-11-29 18:30`: Phase 4 complete — full frontend, visually verified desktop + 375px.
- `2026-11-29 17:30`: Phase 3 complete — backend, auth, billing, hosting; 20 integration tests.
- `2026-11-29 15:20`: Phase 2 complete — core engines + 86 unit tests.
- `2026-11-29 14:35`: Phase 1 complete (brand system, Moku, icons, OG card, architecture, D1 schema validated incl. CJK trigram FTS). Git repo initialised.
