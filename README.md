# Inkspool（墨軸）

> Turn recordings into something worth sharing. 把錄音與簡報，壓成值得分享的精美紀錄。

Drop a 1–4 hour recording (plus optional slides and photos), pick one of three layouts, and Inkspool
conditions the audio in the browser, transcribes it with two engines, cross-checks them, and has
Claude typeset a self-contained, offline-forever HTML record you can edit, version, and share by
short link. Pay-as-you-go: itemised pass-through cost + US$0.10 per record; raw audio is deleted
right after transcription.

## Features
- **Zero-friction studio**: guest use without sign-up; direct-to-R2 multipart uploads; magic-byte checks.
- **Speech conditioning** (client-side, Web Worker): hum high-pass, presence EQ, speech-gated leveler,
  noise-floor attenuation, −16 dBFS normalisation, 16 kHz mono; Audio Health badge.
- **Dual STT + cross-reference**: Soniox `stt-async-v6` (diarization, terms) + Gemini 2.5 Flash or
  Deepgram Nova-3; alignment-based Discrepancy & Verification Report.
- **Claude editorial engine**: `claude-opus-5-5`, topic chapters, grounded inline SVG, honest
  「沒把握的地方」; 完整逐字稿 mode; BYOAI asset pack with a tailored `PROMPT.md`.
- **Inline editor**: free Word-style editing in a sandbox, atomic diagram blocks, bubble menu,
  Ask-AI drawer (block or document scope, prompt-cached, exact micro-billing), version history,
  one-click republish to the same `/s/<slug>`.
- **Library**: folders, CJK full-text search, Export-All ZIP; accounts via email OTP / magic link /
  Google, with guest-work claiming.
- **Billing**: Stripe Checkout per job (quote = cap, exact settlement, auto-refund of the difference),
  US$3 / 5 / 10 wallet top-ups, downloadable ledger; failed jobs are never charged.
- **Security**: sandboxed user HTML (opaque origin, no network), strict CSP, CSRF, layered rate
  limits, verified idempotent webhooks — see [`docs/SECURITY.md`](docs/SECURITY.md).

## Stack
One Cloudflare Worker (Hono API + React 19 SPA via Vite 8 + `@cloudflare/vite-plugin`), D1, R2, KV,
Workflows, Rate Limiting. Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Brand & design
system: [`docs/BRAND_AND_DESIGN.md`](docs/BRAND_AND_DESIGN.md). Specs: `docs/EDITOR_AND_AI_REVISION_SPEC.md`,
`docs/AUDIO_ENHANCEMENT_SPEC.md`.

## Quick start (local, no API keys needed)
```bash
npm install
npx playwright install chromium          # for E2E only
npm run db:migrate:local
npm run dev:mock                         # http://localhost:5173 — every external API is mocked
```
`INKSPOOL_MOCK_EXTERNAL=1` runs deterministic Soniox / Gemini / Claude / Stripe / email mocks. The mock
checkout page posts a correctly signed Stripe webhook, and magic-link emails land in
`GET /api/dev/outbox?email=…`. Mock mode refuses to start on a public https `APP_URL`.

To use the real providers locally, copy `.env.example` to `.dev.vars`, fill in keys, set
`INKSPOOL_MOCK_EXTERNAL=0`, and run `npm run dev`.

## Tests
| Command | What |
|---|---|
| `npm run test` | Vitest: unit (Node) + UI + integration (workerd with Miniflare D1/R2/KV) |
| `npm run test:e2e` | Playwright against `vite dev` in mock mode (desktop + 375 px mobile) |
| `npm run typecheck && npm run lint && npm run build` | static checks + production build |
| `npm run check` | all of the above except E2E |

The real-audio E2E (`tests/e2e/real-audio.spec.ts`) uses `INKSPOOL_REAL_AUDIO` (or the default local
path) and is skipped when the file is absent.

## Useful scripts
- `node scripts/enhance-audio.mjs <in> [out.wav]` — run the speech-conditioning chain on any file (ffmpeg) and print before/after metrics.
- `SONIOX_API_KEY=… node scripts/live-stt-smoke.mjs <audio>` — live check of the real Soniox adapter.
- `node scripts/screens.mjs` — capture UI screenshots from the mock app for visual QA.
- `node scripts/export-moku.mjs && node scripts/render-brand-assets.mjs` — regenerate mascot SVGs, icons, OG card.

## Deploy
See [`DEPLOY_CHECKLIST.md`](DEPLOY_CHECKLIST.md). Resources (`inkspool-db`, `inkspool-storage`,
`inkspool-shortlinks`) are provisioned and migrated; with keys exported, `./scripts/deploy.sh` does the rest.

## Project layout
```
worker/   Worker: app.ts, routes/, lib/{stt,crossref,generation,editor,jobs,billing,auth,records,assets,pack,security,storage}
shared/   pricing, audio DSP, slug, OG layout, types (used by Worker and UI)
src/      React app: pages/, components/, lib/, styles/
migrations/  D1 SQL       tests/{unit,ui,integration,e2e}       docs/
```
