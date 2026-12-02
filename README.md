<p align="center">
  <img src="design/moku-ready.svg" width="120" alt="Moku, the Inkspool mascot, holding a printed record">
</p>

<h1 align="center">Inkspool 墨軸</h1>

<p align="center">
  <strong>Turn recordings and slides into records worth sharing</strong><br>
  把錄音與簡報，壓成值得分享的紀錄
</p>

<p align="center">
  <a href="https://inkspool.app"><img alt="Live at inkspool.app" src="https://img.shields.io/badge/live-inkspool.app-C4401F?style=flat-square"></a>
  <img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers%20%C2%B7%20D1%20%C2%B7%20R2%20%C2%B7%20Workflows-F38020?style=flat-square&logo=cloudflare&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-6.0-3178C6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Claude" src="https://img.shields.io/badge/Claude-Opus%205.5-171614?style=flat-square">
  <img alt="Soniox" src="https://img.shields.io/badge/STT-Soniox%20%2B%20Gemini-2554C7?style=flat-square">
  <br>
  <img alt="Vitest" src="https://img.shields.io/badge/Vitest-196%20passing-2E7D5B?style=flat-square&logo=vitest&logoColor=white">
  <img alt="Playwright" src="https://img.shields.io/badge/Playwright-11%20E2E%20passing-2E7D5B?style=flat-square&logo=playwright&logoColor=white">
  <img alt="i18n" src="https://img.shields.io/badge/i18n-%E7%B9%81%E4%B8%AD%20%7C%20EN-B23A1E?style=flat-square">
  <img alt="Pay as you go" src="https://img.shields.io/badge/pricing-pay%20as%20you%20go-C47A1E?style=flat-square">
  <img alt="NewebPay" src="https://img.shields.io/badge/payments-%E8%97%8D%E6%96%B0%E9%87%91%E6%B5%81%20NT%24-2554C7?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-171614?style=flat-square"></a>
</p>

<p align="center">
  <img src="docs/screenshots/home-zh.webp" alt="Inkspool home page in Traditional Chinese: one quiet line, one upload pill, and a staggered wall of sections from four real records drifting upward" width="900">
</p>

Drop in a one-to-four-hour recording, with slides and photos if you have them. There is nothing to configure: genre, language, depth, diagrams and the speech-recognition glossary are inferred, and one optional line takes anything you want to point out.
Inkspool cleans up the audio in your browser, transcribes it twice with two different engines,
flags every place they disagree. Gemini then writes the record in clear, natural prose, and Claude
designs it into a self-contained HTML page that opens offline forever. Edit it like a document, ask AI to revise one paragraph, and share it with a short
link.

You pay the itemised pass-through cost plus a small flat 雜支 (misc. overhead) line, in New Taiwan
dollars through NewebPay（藍新金流）. You see the maximum before you start, and the original audio
is deleted right after transcription.

## Screenshots

| | |
|---|---|
| ![Studio with a recording, a PDF, a PPTX and a photo uploaded, and the cost card](docs/screenshots/studio-zh.webp) | ![Finished record with the three-column summary](docs/screenshots/record-zh.webp) |
| **Studio**: files, one optional note line, 樸素／精緻, one TWD price and one button | **Record**: summary, chapters, grounded charts, verification badges |
| ![Inline editor with the Ask AI drawer open](docs/screenshots/editor-ai-zh.webp) | ![Library with folders and search](docs/screenshots/library-zh.webp) |
| **Editor**: free manual edits, AI revisions with exact cost, version history | **Library**: folders, CJK full-text search, export everything |
| ![English home page](docs/screenshots/home-en.webp) | ![Dark mode home page](docs/screenshots/home-dark.webp) |
| **English** UI, chosen from the browser or the 繁中 / EN switch | **Dark mode**, with Moku keeping its colours |
| ![Unpaid preview with the unlock bar](docs/screenshots/record-preview-zh.webp) | |
| **Pay after preview**: the first part of the record, then one tap to unlock | |

| ![Naval showcase record](docs/screenshots/showcase-naval.webp) | ![AI capital war showcase record](docs/screenshots/showcase-ai-capital.webp) |
| **Showcase**: Naval Podcast (English, 68 min) → 活在未來 | **Showcase**: a 19-minute video explainer with moving visuals |
| ![Erick showcase record](docs/screenshots/showcase-inner-wealth.webp) | ![Yang Shih-yi showcase record](docs/screenshots/showcase-threshold-happiness.webp) |
| **Showcase**: a podcast with one static frame for the whole episode | **Showcase**: a two-person radio-studio interview |

The four showcase records are real Inkspool output from public talks, served as static, sandboxed pages
at `/showcase/<slug>/` (no API cost per visit) and shown on the home page as a slowly drifting wall of their sections.

<p align="center"><img src="docs/screenshots/mobile-home-zh.webp" width="280" alt="Home page on a 375 px phone"></p>

## How it works

```mermaid
flowchart LR
  A[Recording<br>+ PDF / PPTX<br>+ photos] -->|in the browser| B[Speech conditioning<br>16 kHz mono]
  B --> C[Upload to R2]
  C --> D[Soniox<br>speakers, timestamps]
  C --> E[Gemini 2.5 Flash<br>second opinion]
  D --> F[Delete original audio<br>verified + timestamped]
  E --> F
  F --> G[Cross-check<br>names, numbers, terms]
  G --> H{Layout}
  H -->|Illustrated record| W[Gemini writes the manuscript<br>zh-tw-writing principles]
  H -->|Detailed minutes| W
  W --> I[Claude designs the HTML<br>palette, charts, figures<br>樸素 or 精緻]
  H -->|Full transcript| J[Transcript page<br>+ index]
  H -->|Bring your own AI| K[ZIP pack<br>transcript, report,<br>slides, photos, prompt]
  I --> L[Offline HTML · PDF<br>short link · editor]
  J --> L
```

Each job runs as a Cloudflare Workflow with durable steps. The quote is a cap: the wallet holds it
(or a NewebPay payment covers it), the job settles the exact cost, and anything paid above that goes
back as wallet balance. Failed jobs are never charged. Without a Gemini key the pipeline falls back
to Claude writing and designing on its own.

## Features

- **No sign-up needed.** Guests can upload and pay once. Email sign-in (code or magic link) claims
  guest work later.
- **Speech conditioning in a Web Worker**: hum high-pass, presence EQ, speech-gated leveller,
  noise-floor attenuation, loudness normalisation, with an audio health badge.
- **Two transcripts, cross-checked**: Soniox `stt-async-v6` plus Gemini 2.5 Flash (or Deepgram
  Nova-3), aligned into a discrepancy and verification report.
- **Slides and photos in context**: PDF text and rendered pages, PPTX text, **speaker notes** and
  embedded pictures, and resized photos are all placed next to the parts of the talk they belong to.
- **Three-stage writing and design**: Claude drafts a fact-checked blueprint, Gemini 4 writes the manuscript with the zh-tw-writing
  principles (no AI tone, no translationese, details kept). Claude (`claude-opus-5-5`) keeps that prose
  and designs the page: a three-column summary, chapters by topic, SVG charts drawn only from real
  data, and an honest 「沒把握的地方」 (things we're not sure about) section. Each stage is its own
  line on the receipt.
- **Craft tier**: 樸素一點 (clean, cheaper; Gemini 4 Hydrogen writes) or 精緻一點 (Gemini 4 Neon writes,
  bespoke illustrations redrawn from your slides). The quote shows the difference before you start.
- **Design Director**: the design stage works from Anthropic's frontend-design principles (one committed
  tone, one memorable element, wide-and-narrow rhythm): 760–800 px prose with 1000 px breakouts and a
  quiet side table of contents on wide screens.
- **Nothing to configure**: one optional instruction line; Soniox terms are pulled from your slides and
  file names automatically.
- **Inline editor**: Word-style editing inside a sandbox, an Ask-AI drawer scoped to a block or the
  whole document (exact micro-billing), version history, and republishing to the same short link.
- **Library**: folders, CJK full-text search (FTS5 trigram), export everything as a ZIP.
- **Payments in TWD**: NewebPay（藍新金流）MPG 2.0 with cards, Apple Pay, Google Pay and Samsung Pay.
  Wallet top-ups of NT$100 / 300 / 500, one-off payments from NT$30. AES-256-CBC and TradeSha are
  implemented with Web Crypto and tested byte-for-byte against OpenSSL. Stripe stays available behind
  `PAYMENT_PROVIDER=stripe`.
- **Sign-in**: email code or magic link from major providers and school or government addresses.
  Disposable inboxes are refused before any email is sent.
- **Bilingual UI**: Traditional Chinese and English with 100% key parity. A test fails the build if
  any heading ends with 。 or `.`, or if UI code contains a hardcoded Chinese string.
- **Security**: user HTML is served from an opaque origin with no network access, plus a strict CSP,
  CSRF tokens, layered rate limits and verified, idempotent Stripe webhooks. See
  [`docs/SECURITY.md`](docs/SECURITY.md).

## Run it locally (no API keys needed)

```bash
npm install
npx playwright install chromium     # only for E2E tests and screenshots
npm run db:migrate:local
npm run dev:mock                    # http://localhost:5173
```

`INKSPOOL_MOCK_EXTERNAL=1` swaps Soniox, Gemini, Claude, Stripe and email for deterministic mocks
while the real adapters stay wired. The mock checkout posts a correctly signed webhook, and sign-in
emails land in `GET /api/dev/outbox?email=…`. Mock mode refuses to start on a public https `APP_URL`.

To use the real providers locally, copy `.dev.vars.example` to `.dev.vars`, fill in the keys, set
`INKSPOOL_MOCK_EXTERNAL=0` and run `npm run dev`.

## Tests

| Command | What runs |
|---|---|
| `npm run test` | Vitest: unit (Node), UI (jsdom), integration (workerd with Miniflare D1/R2/KV) |
| `npm run test:e2e` | Playwright against `vite dev` in mock mode, desktop and 375 px |
| `npm run check` | typecheck, lint, Vitest and the production build |

Highlights: `tests/unit/i18n.test.ts` (key parity, no trailing heading periods, no hardcoded Chinese
in UI code), `tests/unit/real-fixtures.test.ts` and `tests/e2e/pm-audit.spec.ts` (a real
multi-page PDF, a PPTX with speaker notes and a picture, and photos, all the way to the offline
HTML, the print view and the BYOAI ZIP). The real-audio E2E runs when `INKSPOOL_REAL_AUDIO` points
at a recording and is skipped otherwise.

## Deploy

Production runs at **https://inkspool.app** on one Cloudflare Worker with brand-new `inkspool-*`
resources: D1 `inkspool-db`, R2 `inkspool-storage`, KV `inkspool-shortlinks`, the Workflow
`inkspool-job-workflow`, Cloudflare Email Service (sending) and Email Routing (`support@` and
`billing@`) on `inkspool.app`.

```bash
# secrets live in ~/.config/inkspool/secrets.env (chmod 600) and are piped to `wrangler secret put` on stdin
./scripts/deploy.sh
```

The script refuses a world-readable secrets file, generates `SESSION_SECRET` once, runs the checks,
applies migrations and deploys with mocks off. Without Anthropic or NewebPay keys the matching
features are switched off and the UI says so. The full list is in
[`DEPLOY_CHECKLIST.md`](DEPLOY_CHECKLIST.md). It needs the Workers Paid plan.

## Project layout

```
worker/      Worker: app.ts, routes/, lib/{stt,crossref,generation,editor,jobs,billing,auth,records,assets,pack,security,storage}
shared/      pricing, audio DSP, slugs, OG layout, types (shared by the Worker and the UI)
src/         React app: pages/, components/ (HeroStory, mascot/Moku), lib/ (i18n, upload, audio), messages/{zh-TW,en}.json, styles/
migrations/  D1 SQL
tests/       unit/, ui/, integration/, e2e/, fixtures/
design/      Moku SVGs, icon master, OG card, mascot notes
docs/        architecture, brand and design, security, specs, PM audit report, screenshots
```

Useful scripts: `scripts/export-moku.mjs` and `scripts/render-brand-assets.mjs` (mascot, favicon,
icons, OG card), `scripts/make-fixtures.mjs` and `scripts/make-pptx.py` (audit fixtures),
`scripts/readme-shots.mjs` (these screenshots), `scripts/enhance-audio.mjs` (run the speech chain on
any file).

## License

[MIT](LICENSE) © 2026 ncchen99
