# Inkspool（墨軸）— Phase 19: NewebPay Live Payment Methods (Apple/Google/Samsung Pay) + Ultra-Minimal Staggered Vertical Scrolling Showcase Wall

> **PM Directive (2026-12-03 02:51)** — (1) Enable all newly approved live NewebPay payment methods (`Credit Card`, `Apple Pay`, `Google Pay`, `Samsung Pay`; keep `Taiwan Pay` OFF for now), and (2) evolve the homepage & site chrome into an **ultra-minimal, borderless aesthetic** anchored by a **staggered multi-column vertical scrolling showcase wall** (inspired by Motion's Examples Vault) so visitors can effortlessly preview the rich, tall sections of our 4 real Inkspool records!

---

## 1. NewebPay Live Payment Methods Activation
- The founder received official NewebPay approval for: **Credit Card**, **Apple Pay**, **Google Pay**, and **Samsung Pay** (Taiwan Pay is NOT enabled yet).
- Update `worker/lib/billing/newebpay.ts`, `worker/env.ts`, `wrangler.jsonc`, and Studio payment badges:
  - Add `SAMSUNGPAY` (`NEWEBPAY_ENABLE_SAMSUNGPAY`, official NewebPay MPG 2.0 parameter `SAMSUNGPAY=1`) alongside `CREDIT=1`, `APPLEPAY=1`, `ANDROIDPAY=1`.
  - Set live production flags in `wrangler.jsonc`:
    - `NEWEBPAY_ENV = "production"`
    - `CREDIT = 1`, `NEWEBPAY_ENABLE_APPLEPAY = "1"`, `NEWEBPAY_ENABLE_GOOGLEPAY = "1"`, `NEWEBPAY_ENABLE_SAMSUNGPAY = "1"`
    - `NEWEBPAY_ENABLE_TAIWANPAY = "0"`, `NEWEBPAY_ENABLE_LINEPAY = "0"`, `NEWEBPAY_ENABLE_ATM = "0"`
  - Update Studio payment badges to reflect the enabled methods cleanly (`信用卡 · Apple Pay · Google Pay · Samsung Pay`).
  - Add/update unit tests in `tests/unit/newebpay.test.ts` verifying `SAMSUNGPAY=1`, `APPLEPAY=1`, `ANDROIDPAY=1`, `TAIWANPAY=0`.

---

## 2. Staggered Multi-Column Vertical Scrolling Showcase Wall (`src/components/Gallery.tsx` & `src/styles/spatial.css`)
Inspired by Motion's Examples Vault (`media_1796237393224_fe07c9f3.jpg`), tailored specifically for **Inkspool's tall, rich editorial HTML records**:
- **Why Vertical Staggered Columns**: Inkspool records are tall, multi-section editorial pages with photos, charts, pull quotes, and diagrams. A single static cover hides 90% of the beauty; a **multi-column staggered vertical scrolling wall** lets visitors effortlessly see multiple sections across all 4 real records at once!
- **Architecture & Motion Craft**:
  - **3 columns on desktop (`>= 900px`)**, **2–3 compact staggered columns on mobile (`375px`)**, framed by **seamless top & bottom gradient fade masks** (`mask-image: linear-gradient(to bottom, transparent, black 12%, black 88%, transparent)`).
  - **Staggered Starting Offsets & Rich Visual Slices**: Each column starts at a **different vertical offset** (`0%`, `-35%`, `-68%`) and scrolls continuously upward at a **calm, slightly varied speed** (e.g., `42s`, `52s`, `46s`, or alternating gently — pausing smoothly on hover/focus so users can inspect and click any card effortlessly!).
  - **Showcase Cards**: Populate the columns with crisp, diverse visual cards captured from multiple sections of our **4 real public showcase records** (Naval〈活在未來〉, 楊士毅〈鏤空自己，讓光穿透〉, 愛瑞克〈從 ETF 到命定之書〉, 小 Lin 說〈誰在押誰？〉 — e.g. hero covers, SVG diagram sections, pull-quote sections, photo sections, 30-second TL;DR cards — generating any extra crisp section thumbnails from `public/showcase/<slug>/index.html` into `public/showcase/<slug>/`!).
  - Clicking **any** card opens its real interactive `/showcase/<slug>/` record!
  - Respect `prefers-reduced-motion: reduce` (renders a clean, calm, staggered static grid without continuous motion).

---

## 3. Ultra-Minimal, Borderless Visual Refinement (Reduce Lines & Clutter)
- Following the founder's aesthetic direction ("減少不必要的線條或者是排版上面的東西，走極簡然後突出重點"):
  - Strip unnecessary hairline borders, boxed chrome, and redundant dividers on the Homepage & Studio (let spacing, surface contrast, and typography create hierarchy instead of lines!).
  - Keep the hero above/around the vertical wall whisper-minimal: crisp concise line + one high-contrast primary upload CTA (`放進錄音或簡報，開始整理` + full-page drag-and-drop overlay), with zero visual clutter.
  - Keep the calm footer and all 3 NewebPay compliance disclosures (`/pricing`, `/terms`, `/privacy`, `support@inkspool.app`, TWD pricing line) intact and ultra-clean.

---

## 4. Verify, Capture Screenshots, Deploy Live & Push GitHub
- Run full `npm run check` (Vitest + typecheck + lint + build) + Playwright E2E (desktop 1440px + mobile 375px, zero horizontal overflow, verify clicking a vertical-wall card opens `/showcase/<slug>/`) + secret scan.
- Capture fresh screenshots (`docs/screenshots/home-zh.webp`, `home-dark.webp`, `home-en.webp`, `mobile-home-zh.webp`, `studio-zh.webp`) for PM visual verification!
- Commit cleanly, deploy live to `https://inkspool.app`, verify `/healthz` + live checkout flags (`CREDIT`, `APPLEPAY`, `ANDROIDPAY`, `SAMSUNGPAY` = 1; `TAIWANPAY` = 0), and push `origin/main`!
