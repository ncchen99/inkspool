# Inkspool（墨軸）— Phase 15: Favicon & OG Polish, Variant-A Readability Upgrade & Naval v2 Model Experiment

> **PM Directive (2026-12-01 11:17)** — Elevate every generated HTML record's visual polish and long-form scannability to match or beat `benchmarks/2026-12-01-naval-demo/variant-a-skill/index.html`, then validate live on the 68-minute Naval podcast using the new Gemini 4 Neon/Hydrogen pipeline (reusing saved transcripts — do NOT re-run Soniox!).

---

## 1. Bespoke Favicon + Complete Meta & OG Tags on Every Generated HTML
- **Inline SVG Favicon (`<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,...">`)**:
  - Every generated standalone HTML record (`worker/lib/generation/standalone.ts`) MUST embed a crisp, refined inline SVG favicon (harmonized with the record's accent color or Inkspool's clean mark) so opening the downloaded `.html` locally or visiting `/s/<slug>` looks polished in the browser tab immediately.
- **Complete Meta & OG Tags**:
  - Guarantee `<meta name="description">`, `<meta property="og:title">`, `<meta property="og:description">`, `<meta property="og:type" content="article">`, `<meta property="og:image">` (1200×630), `<meta property="og:image:width" content="1200">`, `<meta property="og:image:height" content="630">`, `<meta name="twitter:card" content="summary_large_image">`, and `article:published_time` are always present, properly escaped, and tested in `tests/unit/standalone.test.ts`.

---

## 2. Editorial Readability & Scannability Overhaul (Modeled on `variant-a-skill/index.html`)
Inspect `benchmarks/2026-12-01-naval-demo/variant-a-skill/template.html` & `index.html` and bake its winning readability craft into Inkspool's production prompts & CSS (`worker/lib/generation/{hybrid,prompt,recordCss,standalone}.ts`):
1. **Eliminate Dense "Walls of Text"**:
   - Enforce short, breathable paragraphs (2–4 sentences / ~80–160 CJK chars max per `<p>`). Never emit 4 giant dense text blocks in a row!
   - Alternate prose rhythm with clear subheadings, scannable bullet lists, concise pull-quotes, and clean visual breaks.
2. **Colored Eyebrow Kickers & Accent Subheadings**:
   - Give every chapter (`h2`) a crisp colored eyebrow/timestamp label (e.g., accent-colored `0:00–0:14` kicker) and style `h3` subheadings with a clear accent color / visual anchor underneath `h2` so readers can spot section & subsection boundaries instantaneously while scrolling.
3. **Cleaner, Simpler SVG Diagrams**:
   - Prefer crisp, minimal, immediately legible diagrams over busy/over-engineered charts. Every SVG must clarify one concrete mental model or comparison cleanly on both desktop and 375px mobile.
4. **Sticky Desktop TOC + Collapsible Mobile TOC**:
   - Ensure long records (>20 min or >4 `h2`s) ALWAYS have a clean sticky Table of Contents on desktop (`>= 1100px`) with active-section highlighting, plus a compact collapsible `<details class="ink-toc">` on mobile.

---

## 3. Live Naval Podcast v2 Experiment (New Models + Readability Upgrade, Reuse Saved Transcript)
- **Do NOT re-run Soniox** — reuse `benchmarks/2026-12-01-naval-demo/transcript.json` + `/tmp/inkspool-naval-demo/` stills!
- Run the upgraded Inkspool pipeline (with `gemini-4-hydrogen` / `gemini-4-neon` + Claude + Phase 15 readability/favicon/OG upgrades) on Naval's 68-min episode.
- Save output HTML and `1440px` / `375px` screenshots to `benchmarks/2026-12-01-naval-demo/variant-b-v2/` (gitignored!).
- Write an anonymized before/after comparison (`variant-a-skill` vs. `variant-b-v1` vs. `variant-b-v2`, including exact cost, latency, paragraph length/scannability, diagram simplicity, and TOC/favicon/OG verification) to `docs/NAVAL_V2_EXPERIMENT.md` so the PM can visually inspect the new screenshots and confirm the improvement!

---

## 4. NewebPay Store Review Compliance Fixes (URGENT — Added 2026-12-01 14:17)
NewebPay reviewer requested 3 mandatory disclosures on `https://inkspool.app` before approving the store:
1. **Public TWD (`NT$`) Pricing Disclosure (visible WITHOUT uploading a file or logging in)**:
   - Add a clean, concise **收費標準（新台幣）** section/page (`/pricing` or `/terms` + visible compact TWD summary in the landing page FAQ/pricing strip) clearly displaying:
     - Single pay-per-use minimum **NT\$30** (typical 1-hour recording: transcript-only ~**NT\$10–15**, Clean edition ~**NT\$25–35**, Crafted illustrated edition ~**NT\$40–60**; exact TWD estimate & cap shown before every run).
     - Prepaid Wallet top-up packs: **NT\$100 / NT\$300 / NT\$500** (never expire, no auto-renewal).
2. **Visible Customer Support Contact Info (Global Footer + `/terms` / `/support`)**:
   - Add a clean, quiet global Footer across the site (`src/components/Shell.tsx`) showing:
     - Store / Brand name: `Inkspool 墨軸`
     - Support email: `support@inkspool.app` (billing/disputes: `billing@inkspool.app`), service hours (`週一至週五 10:00–18:00 台灣時間，1–2 個工作天內回覆`).
     - Links to **收費標準（新台幣）** (`/pricing`), **退款政策與服務條款** (`/terms`), and **隱私權政策** (`/privacy`).
   - Confirm Cloudflare Email Routing for `support@inkspool.app` and `billing@inkspool.app` -> `ncchen99@gmail.com` is active and verified!
3. **Clear Public Refund Policy (`/terms` + footer link, bilingual `zh-TW` & `en`)**:
   - Clearly disclose:
     - Failed jobs: 100% automatic refund (zero charge).
     - Pre-authorized cap excess: automatically refunded or credited to wallet.
     - Unlocked digital content (per Taiwan Consumer Protection Act Art. 19 digital-content exception): non-refundable once unlocked/downloaded, EXCEPT for duplicate charges, system errors, or defective output — contact `support@inkspool.app` within **7 days** with order ID for a full refund processed in **3–5 business days**.
     - Unused wallet balance: refundable upon email request to `billing@inkspool.app` (less applicable bank/gateway transfer fees).
   - Keep zero trailing periods on all headings (`tests/unit/i18n.test.ts` must pass!) and keep the footer ultra-quiet so it doesn't clutter the landing page or editor.
