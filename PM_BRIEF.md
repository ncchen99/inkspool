# Inkspool（墨軸）— Product Manager Specification & Build Directive

> **Role Note**: This document is the authoritative PM specification for **Inkspool（墨軸）**.
> **Execution Rule**: We are **NOT** building an MVP. We are building a **complete, ship-ready, tested, security-hardened production web application** in one cohesive build, tracked across structured milestones in `PROGRESS.md`.

---

## 1. Product Vision & Positioning

- **Product Name**: **Inkspool**（中文：**墨軸**）
  - Verified unique across mainstream SaaS / AI meeting tools.
  - Evokes magnetic tape spooling into a warm editorial printshop press.
- **Tagline**:
  - EN: *Turn recordings into something worth sharing.*
  - ZH-TW: *把錄音與簡報，壓成值得分享的精美紀錄。*
- **Core Ethos**:
  - **Your records belong to you.** Standalone HTML works offline forever; full export anytime; zero vendor lock-in.
  - **Pay only for what you use.** Transparent pass-through API/storage cost + **\$0.10 USD** sustainability tip per job. Zero subscriptions, zero FOMO, zero auto-renewals.
  - **Effortless by default, powerful when expanded.** First-time users drop files and pick one of 3 clear cards without signing up. Power users can expand advanced options or switch to BYOAI Asset Pack mode.
  - **Privacy-first.** Raw audio files are permanently deleted from storage immediately after processing, with an auditable deletion timestamp shown to the user.

---

## 2. Brand Identity, Mascot & Design System

Claude must author a complete `docs/BRAND_AND_DESIGN.md` and design token system (`src/styles/tokens.css` / Tailwind theme) using the installed `impeccable` design skill and patterns from `https://github.com/anthropics/skills/tree/main/skills` (`frontend-design`, `brand-guidelines`, `canvas-design`).

- **Visual Direction**: *Warm Editorial Printshop / Modern Risograph Zine* — tactile, human, crafted (never generic purple-gradient AI SaaS).
- **Color Palette**:
  - Light mode: Archival Cream Paper (`#FAF7F2`), Warm Surface (`#F2ECE2`), Deep Sumi Ink (`#171614`), Muted Slate Ink (`#5C574F`), Riso Vermilion Primary (`#D94B2B`), Cobalt Proof-Mark Secondary (`#2554C7`), Sage Verified (`#2E7D5B`), Amber Caution (`#C47A1E`).
  - Dark mode: Warm Charcoal (`#151412`), Elevated Ink (`#1F1D1A`), Cream Text (`#F4EFE6`), Luminous Vermilion (`#EC6847`), Soft Cobalt (`#6C95F5`).
- **Typography**:
  - Editorial Headings: `Newsreader` + `Noto Serif TC`
  - UI & Body: `Inter` + `Noto Sans TC`
  - Timestamps, Cost Ledger & Technical Metadata: `JetBrains Mono`
- **Mascot — Moku（墨捲）**:
  - A charming, geometric risograph-styled **tape-reel tapir / printmaker sprite**: two concentric magnetic tape-reel ears/eyes, warm vermilion scarf, holding a tiny brass print-block/nib — listens to hours of sprawling audio and neatly folds them into crisp, illustrated HTML editions.
  - Deliver clean, reusable, animated SVG components (`src/components/mascot/Moku.tsx`) with states: `idle`, `listening`, `typesetting`, `ready`, `celebrating`, `error`, plus matching SVG/PNG app icon (`favicon.svg`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`) and default OG image.

---

## 3. Core Workflow & Feature Specification (Full Product)

### 3.1 Zero-Friction Guest Upload & Workspace Flow
- **No login required to start.** Users immediately land on the clean creation studio.
- **Supported Uploads**:
  - **Audio** (required, 1 or multiple files, 1–4+ hours): MP3, M4A, WAV, OGG, WEBM, FLAC. Uploaded via **direct-to-R2 multipart/presigned upload** with progress bar and client-side magic-byte/type validation (never hits Worker memory limits).
  - **Slides** (optional): PDF, PPTX (extracted into page text, speaker notes, and slide visuals for Claude to cross-reference).
  - **Photos / Event Visuals** (optional): JPG, PNG, WEBP (compressed/resized cleanly and woven into relevant sections of the generated HTML).
  - **Context** (optional, collapsible): Event title, speaker names (e.g., `1=方方, 2=念誠`), custom glossary/terms (`--terms` biasing for Soniox), background notes.
- **Primary 3-Card Mode Selector** (clean, minimal copy — zero jargon):
  1. **精美圖文紀錄（推薦）** — Editorial HTML with interactive SVG diagrams/charts, 30-second TL;DR, topic-grouped insights, embedded photos/slides, decisions & action items.
  2. **詳細會議紀錄** — Comprehensive topic-grouped minutes, speaker attributions, verbatim key quotes, open questions, collapsible full transcript.
  3. **完整逐字稿** — Clean dual-verified speaker-diarized transcript with timestamps and uncertainty callouts.
- **Collapsible「更多選項」**:
  - Detail depth (`簡要` / `標準` / `詳盡`)
  - Visual/chart density (`精簡` / `平衡` / `豐富圖表`)
  - Attach collapsible full transcript (`開` / `關`)
  - Reference uploaded slides & embed photos (`開` / `關`)
  - Output language (`台灣繁體中文` / `English` / `Auto`)
  - **「自行使用 AI（素材包）」(BYOAI Mode)** — tucked neatly as a secondary option for users who already pay for Claude/ChatGPT: runs Dual-STT + extracts slides/photos + generates a tailored high-craft prompt + delivers a downloadable `.zip` pack (transcripts, discrepancy notes, extracted slide text, resized photos, `PROMPT.md`) with one-click prompt copy.

### 3.2 Dual-STT Cross-Reference Pipeline (Soniox + Gemini 2.5 Flash)
Reference the proven workflow in `~/.claude/skills/recording-to-notes-page/SKILL.md` and `scripts/soniox_transcribe.py`:
- **Primary Engine**: **Soniox Async STT (`stt-async-v6`)** — speaker diarization, word-level timestamps, language ID (`zh`, `en`), custom context/terms biasing, OpenCC `s2twp` (Traditional Chinese Taiwan) normalization, compact backchannel-filtered transcript.
- **Secondary Engine (NotebookLM API Replacement)**: **Google Gemini 2.5 Flash (Audio API)** as default secondary provider (same multimodal model family as NotebookLM, strong zh-TW + English semantic context, ~\$0.08–\$0.11/hr), behind a clean `STTProvider` abstraction that also supports **Deepgram Nova-3** as a pluggable alternative.
- **Cross-Reference Reconciliation Stage**:
  - Runs Primary + Secondary in parallel.
  - Compares aligned segments (especially names, English technical terms, numbers, decision passages) to produce a structured **Discrepancy & Verification Report** passed to Claude alongside the primary speaker-diarized transcript and secondary transcript.
  - If secondary key is not configured, gracefully falls back to Soniox-only while logging and pricing accurately (never charges for unused secondary engine).

### 3.3 Claude Editorial HTML Generation Engine
- Powered by **Anthropic Claude API** (Messages API), incorporating best practices from:
  - Anthropic open-source skills (`https://github.com/anthropics/skills/tree/main/skills`: `frontend-design`, `pptx`, `pdf`, `web-artifacts-builder`)
  - User's proven craftsmanship (`~/.claude/skills/recording-to-notes-page/SKILL.md` & `~/.claude/skills/zh-tw-writing`)
- **Output Quality Bar** (modeled after `~/Documents/Resonance-notes/2026-11-26-cofounder-meeting/index.html`):
  - 30-second executive TL;DR (聊了什麼 / 定了什麼 / 還沒定什麼)
  - Topic-grouped chapters (NOT mechanical chronological dumps)
  - Interactive, meaningful inline SVG diagrams, flowcharts, comparison matrices, and charts (strictly grounded in real data, or clearly labeled `示意` if conceptual)
  - Embedded slide deck viewer & event photo galleries (when uploaded)
  - Honest "沒把握的地方 / 需確認項目" section derived from Dual-STT discrepancies
  - Zero AI-slop phrasing, natural Taiwan Traditional Chinese (or crisp English)
  - **Self-contained single-file HTML** (inline CSS, inline SVG, optimized base64/data-URI images for downloaded bundle) that opens offline forever.
  - **Auto-generated 1200×630 OG thumbnail** + complete Open Graph & Twitter Card meta tags + favicon.
- **Export Formats**:
  - **Download HTML** (standalone offline file)
  - **Download PDF** (clean print-styled PDF export via print stylesheet / server rendering)
  - **NO PPTX export** (explicitly excluded per PM decision; PPTX *upload* is supported).

### 3.4 Brand-New Cloudflare Infrastructure (Zero Legacy Reuse)
- **Strictly brand-new Cloudflare resources** — do **NOT** touch or reuse `Htmldrop` or `Zipl`!
- Architecture on Cloudflare:
  - **App Runtime**: Next.js (or Hono + React/Vite SPA/SSR) deployed on **Cloudflare Workers** (via OpenNext/Wrangler or Vite + `@cloudflare/vite-plugin` — pick the cleanest, rock-solid Cloudflare Workers stack with full TypeScript, SSR/API routes, and fast local dev/test!).
  - **Database**: Fresh **Cloudflare D1** (`inkspool-db`) with SQL migrations for `users`, `sessions`, `folders`, `jobs`, `records`, `short_links`, `wallet_ledger`, `cost_events`, `audit_logs`.
  - **Object Storage**: Fresh **Cloudflare R2** bucket (`inkspool-storage`) with prefixes:
    - `tmp-audio/<jobId>/...` — strictly deleted immediately after transcription completes (verified + recorded in `audit_logs`).
    - `assets/<recordId>/...` — extracted slide/photo assets.
    - `hosted/<slug>/index.html`, `og.jpg`, `icon.png` — optional hosted share pages.
  - **Short Links**: Fresh **Cloudflare KV** (`inkspool-shortlinks`) + D1 backing for `/s/<slug>` (auto-generated or custom Title-Case slug, e.g. `/s/Tech-Book-Club-1129`, serving full OG meta tags for crawlers and instant view/redirect for browsers).
  - **Async Job Processing**: Cloudflare Queues / Workflows (or durable background worker endpoint with state machine in D1) so 1–4 hour recordings never time out an HTTP request, with real-time progress polling/SSE UI showing Moku's stages (`上傳完成 → 雙引擎轉錄中 → 交叉比對 → Claude 排版繪圖 → 刪除原始音檔 → 完成`).

### 3.5 Transparent Pay-As-You-Go Billing (Stripe)
- **Exact Cost Calculator** (`src/lib/pricing.ts`):
  - Calculates itemized real cost in USD (and displays TWD reference):
    - Soniox STT (per audio minute)
    - Secondary STT — Gemini 2.5 Flash (per audio minute)
    - Claude API (exact input/output token usage from API response)
    - Optional Hosting & Short Link (R2 + KV flat micro-cost, \$0 if user only downloads locally)
    - **Inkspool Sustainability Tip**: `+\$0.10 USD`
  - Pre-run **cost estimate** shown transparently before starting; post-run **exact receipt** shown on completion.
- **Two Payment Paths**:
  1. **Single Pay-Per-Use (Stripe Checkout)**: For guests or one-off users. Respects Stripe's minimum charge floor (\$0.50 USD / NT\$15) — if a job costs less than the Stripe floor, transparently explains Stripe's fixed fee and offers either paying the minimum or adding a \$3 wallet balance where only the exact amount is deducted.
  2. **Prepaid Wallet (Stripe Checkout)**: Top up **\$3**, **\$5**, or **\$10 USD**. Never expires, no auto-renewal, exact per-job deduction, full downloadable ledger.
- **Quality Guarantee**: Failed jobs are never charged (or automatically refunded to wallet in an atomic D1 transaction).
- **Stripe Security**: Verified webhook signatures (`stripe-signature`), idempotent event processing (`stripe_events` table), never trust client-supplied prices.

### 3.6 Full Account & HackMD-Style Personal Library
- **Optional Authentication**: Email magic link / passwordless OTP + Google OAuth (with secure httpOnly, SameSite=Lax, Secure signed session cookies).
- **Guest-to-Account Claiming**: Guests get a signed `guest_token` cookie; if they later sign up, their guest records automatically attach to their account.
- **Folders & Organization**: Create/rename/color-tag folders (e.g., 「科技讀書會」, 「共振會議」), move records between folders, full-text search across titles/summaries/tags, manage hosted short URLs (toggle public/unlisted, customize slug, delete hosted copy).
- **One-Click Full Export**: Download all records + transcripts + metadata as a single `.zip` archive at any time.

### 3.7 Security & Testing Requirements (Mandatory Before Ship)
- **XSS / HTML Sandboxing**:
  - Hosted user-generated HTML is served with strict `Content-Security-Policy` (`sandbox allow-scripts` or dedicated isolated preview iframe `sandbox="allow-scripts"` without `allow-same-origin` on the main app domain) so generated HTML can NEVER read session cookies or call authenticated app APIs.
  - Sanitize all user-supplied metadata, folder names, slugs, and OG tags.
- **Upload & API Security**:
  - Magic-byte file validation (audio/PDF/PPTX/images), strict file size limits, path traversal protection, per-IP and per-user rate limiting, CSRF protection on state-changing routes.
  - Zero secret values ever logged, returned to client, or committed to git.
- **Automated Test Suite**:
  - **Unit Tests (Vitest)**: Pricing engine, Dual-STT cross-reference diffing, PPTX/PDF parser, HTML sanitizer/CSP builder, slug validator, wallet ledger atomicity, audio auto-delete verifier.
  - **Integration Tests**: Full API route tests (upload presign, job state machine, BYOAI zip pack, Stripe webhook signature & idempotency, guest-to-account claim, folder CRUD, batch export, short-link OG rendering).
  - **E2E Tests (Playwright)**: Guest upload → mode selection → mock-pipeline generation → preview/download HTML → folder organization → wallet top-up flow → mobile responsiveness (375px, zero horizontal overflow).

---

## 4. Technical Stack & Conventions

- **Recommended Stack**: **Cloudflare Workers** + **Hono** (API & SSR/short-link routes) + **React 19 + Vite + TypeScript (strict)** (using `@cloudflare/vite-plugin` or Cloudflare Pages + Workers) + **D1** + **R2** + **KV** + **Vitest** + **Playwright**. (Claude may refine exact package choices if a better Cloudflare-native pattern fits, documenting the rationale in `docs/ARCHITECTURE.md`.)
- **Environment & Secrets**:
  - `.env.example` documenting all required vars: `SONIOX_API_KEY`, `GEMINI_API_KEY` (optional secondary STT), `DEEPGRAM_API_KEY` (optional alt secondary STT), `ANTHROPIC_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`, `SESSION_SECRET`, `APP_URL`, `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (optional OAuth).
  - Support a clean `INKSPOOL_MOCK_EXTERNAL=1` mode for deterministic local dev & E2E testing when external API keys aren't set, while keeping the real Soniox / Gemini / Anthropic / Stripe clients 100% production-wired and tested!
  - Note: `~/.config/soniox/env` already exists on this machine (never print its value), and `wrangler` is already authenticated for Cloudflare account `be5f9e827161c443f2ec29b99bfae347`.

---

## 5. Phased Execution Plan (Update `PROGRESS.md` After Every Phase!)

1. **Phase 1 — Brand, Design System & Architecture Docs**:
   - Write `docs/BRAND_AND_DESIGN.md` & `docs/ARCHITECTURE.md`.
   - Design Moku mascot SVGs, app icons, design tokens (`tokens.css`), and D1 database schema (`migrations/0001_init.sql`).
2. **Phase 2 — Project Scaffold & Core Domain Engines**:
   - Initialize repo, TypeScript strict config, Cloudflare `wrangler.jsonc` (fresh `inkspool-*` resources), Hono + React/Vite app.
   - Build & unit-test: Pricing calculator, Dual-STT providers (Soniox + Gemini 2.5 Flash + Deepgram fallback) & cross-reference engine, PDF/PPTX/image asset extractor, Claude HTML generation engine (distilled from Anthropic skills + `recording-to-notes-page`), OG card generator, BYOAI ZIP packager.
3. **Phase 3 — Backend APIs, Auth, Folders, Hosting & Stripe Billing**:
   - Multipart R2 upload + magic-byte validation + immediate post-processing audio deletion with audit log.
   - Async job runner / queue processor with real-time progress state.
   - Auth (magic link + Google OAuth + guest token claiming), Folders CRUD, Search, Batch ZIP export.
   - Fresh Cloudflare R2 hosted pages + KV short links (`/s/<slug>`) with OG meta tags & strict CSP sandboxing.
   - Stripe Checkout (single pay-per-use + \$3/\$5/\$10 wallet top-ups), verified webhooks, idempotent ledger, auto-refund on failure.
4. **Phase 4 — High-Craft Frontend UI (with `impeccable` Design Polish)**:
   - Landing & Creation Studio (drag-drop upload, 3-card primary selector, collapsible More Options + BYOAI mode, live cost estimator, Moku mascot animations).
   - Live Job Progress view (Moku states, audio-deleted confirmation badge, itemized cost receipt).
   - Record Viewer (sandboxed HTML preview, Download HTML / PDF, One-click Host & Custom Short Link, Share Card preview, Discrepancy/Verification drawer).
   - Personal Library (HackMD-style sidebar folders, search, wallet & ledger page, one-click Export All ZIP).
   - Light/Dark mode + responsive mobile layout (375px verified).
5. **Phase 4.5 — Inline Document Editor & Iterative AI Revision Studio** (see `docs/EDITOR_AND_AI_REVISION_SPEC.md`):
   - Direct Word / Claude-Artifact-style `Viewing ↔ Editing` mode on generated HTML records (top formatting bar, TOC jump, page width toggle, insert table/image/list, floating selection bubble menu for B/I/U/S/code/color/links/alignment) — **100% free manual edits** while protecting inline SVG diagrams as atomic blocks.
   - Iterative **"Ask AI to revise"（開始對話 / 請 AI 持續修改）** side drawer supporting both selection/block-level surgical patches (`✦ 請 AI 修改這段`) and whole-document revisions with Anthropic prompt caching & transparent pass-through micro-cost.
   - Version history (`record_revisions`), one-click Undo/Restore, and one-click republish to existing `/s/<slug>` short URLs.
6. **Phase 5 — Security Hardening & Comprehensive Testing**:
   - Full security audit (CSP, XSS, CSRF, SSRF, path traversal, webhook verification, rate limiting, secret hygiene).
   - Run full Vitest unit + integration tests + Playwright E2E tests + `tsc --noEmit` + lint + production build. Fix every single failure.
6. **Phase 6 — Cloudflare Resource Provisioning & Ship Readiness**:
   - Provision fresh Cloudflare D1/R2/KV resources (or provide exact `wrangler` deploy script + verify `wrangler deploy --dry-run`), write `README.md` and `DEPLOY_CHECKLIST.md` so the user only needs to drop in missing API keys (if any) and run final testing!
