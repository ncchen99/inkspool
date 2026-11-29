# Inkspool（墨軸）— Build Progress Tracker

> Updated by Claude Code after completing each milestone. Used by the PM to review progress and resume seamlessly across 5-hour Claude Pro rate-limit windows.

## Status Summary
- **Current Phase**: Phase 4.5 (Inline Editor & AI Revision Studio) — next up
- **Overall Status**: In Progress

## Milestones
- [x] **Phase 1**: Brand, Design System, Moku Mascot & Architecture Docs (`docs/BRAND_AND_DESIGN.md`, `docs/ARCHITECTURE.md`, `migrations/0001_init.sql`)
- [x] **Phase 2**: Project Scaffold & Core Domain Engines (Dual-STT Soniox+Gemini, Cross-Reference, Slide/Photo Extraction, Claude HTML Generator, Pricing Engine, BYOAI ZIP Packager)
- [x] **Phase 3**: Backend APIs, Auth & Guest Claiming, Folders, Fresh Cloudflare R2/KV Hosting & Short Links, Stripe Billing & Wallet Ledger
- [x] **Phase 4**: High-Craft Frontend UI (Creation Studio, Moku Animations, Progress View, Record Viewer/Export/Share, HackMD-style Library, Wallet)
- [ ] **Phase 4.5**: Inline Document Editor (Word/Claude-Artifact style, free manual editing) & Iterative AI Revision Studio (`docs/EDITOR_AND_AI_REVISION_SPEC.md`, version history, republish)
- [ ] **Phase 5**: Security Audit & Full Test Suite (Vitest Unit + Integration + Playwright E2E + Typecheck + Build)
- [ ] **Phase 6**: Fresh Cloudflare Provisioning Verification & Ship Readiness (`README.md`, `DEPLOY_CHECKLIST.md`)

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
- **Anthropic SDK 1.x** sends API keys as `Authorization: Bearer` (verified in tests).
- **CJK fonts** load asynchronously (`src/styles/fonts-cjk.css`, ~400 KB of unicode-range @font-face) so critical CSS stays ~15 KB.
- **Workers Paid plan required** in production (CPU + bundle size). Documented for the deploy checklist.

## Missing API Keys / User Actions Needed
- `SONIOX_API_KEY`: Already present at `~/.config/soniox/env`
- `Cloudflare Wrangler`: Already authenticated (`be5f9e827161c443f2ec29b99bfae347`)
- `ANTHROPIC_API_KEY`: Needed for live Claude generation (mock mode works for local tests)
- `GEMINI_API_KEY` (or `DEEPGRAM_API_KEY`): Needed for live secondary STT cross-reference
- `STRIPE_SECRET_KEY` / `STRIPE_PUBLISHABLE_KEY` / `STRIPE_WEBHOOK_SECRET`: Needed for live Stripe Checkout & webhooks

## Session Log
- `2026-11-29 14:12`: PM initialized `/Users/ncchen/Documents/Inkspool` and created `PM_BRIEF.md`. Handing off execution to Claude Code.
- `2026-11-29 18:30`: Phase 4 complete — full frontend, visually verified desktop + 375px.
- `2026-11-29 17:30`: Phase 3 complete — backend, auth, billing, hosting; 20 integration tests.
- `2026-11-29 15:20`: Phase 2 complete — core engines + 86 unit tests.
- `2026-11-29 14:35`: Phase 1 complete (brand system, Moku, icons, OG card, architecture, D1 schema validated incl. CJK trigram FTS). Git repo initialised.
