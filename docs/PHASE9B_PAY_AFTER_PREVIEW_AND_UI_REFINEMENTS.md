# Inkspool（墨軸）— Phase 9B: Generate-Then-Pay Preview Gate & Header/Studio UI Refinements

> **PM Directive (2026-11-30 20:05)** — Four targeted UX & business-model refinements requested by the founder after reviewing the Phase 9 screenshots.

---

## 1. Studio File List — Remove Repetitive Horizontal Divider Lines
- In `src/pages/Studio.tsx` & `src/styles/pages.css`:
  - Remove the heavy full-width horizontal divider lines between every uploaded file row.
  - Render uploaded files inside a single clean, cohesive container using subtle spacing / soft hover tint (or compact cardless rows with generous vertical padding and zero repetitive `<hr>`/border-bottom lines).

---

## 2. Record / Editor Header — Ultra-Calm Chrome
- **Single Toggle Button for View ↔ Edit**:
  - Replace the 2-button segmented control (`檢視 | 編輯`) with **one single toggle button**:
    - While in View mode → displays `編輯` (with pencil icon).
    - While in Edit mode → flips to `檢視` (with eye icon).
- **Harmonize `分享` Button**:
  - Remove the oversized boxed border on `分享` so it matches the quiet, lightweight visual weight of `↺` (版本紀錄), `⬇` (下載), and `⋯` (更多) beside it.
- **Move `✦ AI 修改` to a Bottom-Right Floating Action Button (FAB)**:
  - Remove `✦ AI 修改` from the top header entirely.
  - Render a sleek, warm-vermilion floating pill/circle FAB (`✦ AI 修改` on desktop, compact icon pill on mobile above the bottom bar) anchored cleanly at the **bottom-right corner** of the Record/Editor viewport.
  - Hide the FAB cleanly whenever the AI Revision Drawer is open (or when the record is still preview-locked / unpaid).

---

## 3. One-at-a-Time Generate-Then-Pay Preview Gate (`unpaid` → `paid`)
- **Core Product Flow**:
  - Guests (and users without sufficient wallet balance) can generate **at most 1 unpaid record at a time** (enforced server-side per guest/user identity + IP limit). Attempting to start a second unpaid job while an unpaid record exists returns a clear localized prompt offering to **unlock the existing record** or **discard it** first.
  - Logged-in users with sufficient wallet balance still settle automatically upon completion and unlock immediately.
- **Hard Backend Enforcement (Server-Side Gate)**:
  - Add/use `payment_status` (`'unpaid' | 'paid'`) on `records` (migration `0003_record_paywall.sql` if needed).
  - While `payment_status !== 'paid'`:
    - `GET /api/records/:id/download` (HTML), `/r/:id/print` (PDF), `POST /api/records/:id/host` (Share short link), `GET /api/records/:id/pack` (BYOAI ZIP), `GET /api/records/:id/transcript`, and `GET /api/records/:id/editor` / `PUT /content` / `POST /chat` MUST return **`402 Payment Required`** (`code: "PAYMENT_REQUIRED"`).
    - `GET /r/:id/view` serves a **server-side truncated preview HTML** (30-second TL;DR + opening section only — NOT the full HTML in the DOM!) ending with a frosted-glass fade.
- **Soft Frontend Deterrents ("防君子不防小人") on Unpaid Preview**:
  - Disable text selection (`user-select: none`), prevent `contextmenu` / `Ctrl+S` / `Cmd+S` / `Ctrl+P` / `Cmd+P`, and include `@media print { body { display: none !important; } }` inside the preview-only HTML.
  - Show a clean, transparent bottom unlock bar with the exact finalized cost (including 「雜支」) and a single **`付款解鎖並下載`** CTA (opening NewebPay / Stripe / Wallet checkout). Once paid, `payment_status` flips to `'paid'` atomically and unlocks full view, HTML/PDF download, inline editor, AI FAB, and short-link sharing!
- **Tests**:
  - Integration tests verifying: (1) second unpaid job blocked while one unpaid record exists, (2) all download/print/host/editor/pack endpoints return `402` while unpaid, (3) `/r/:id/view` returns truncated preview HTML (not full body) while unpaid, (4) paying via webhook/wallet flips to `'paid'` and unlocks all endpoints.
  - E2E + refreshed screenshots (`docs/screenshots/record-zh.webp`, `editor-ai-zh.webp`, `studio-zh.webp`) for PM 2nd-Reviewer inspection!

---

## 4. Trust-Building Sample + Smart Preview-First Guard + Site-Wide Copy Diet (Added 2026-11-30 20:10)

### 4.1 Zero-Cost Instant Sample（「看成品範例」）
- Add a clean, quiet **「看成品範例」** (`View sample`) link on the landing page that opens a real, pre-rendered showcase Inkspool HTML record (no upload, no signup, zero API cost) so first-time visitors with zero prior trust can immediately see the exact quality of an Inkspool report in 3 seconds.

### 4.2 Smart Preview-First Policy (High Conversion + Protected API Budget)
- **Short/Medium Recordings (≤ 30 min, 1 unpaid preview per guest/IP per 24h)**:
  - Allow **"Generate Preview First, Pay to Unlock"** (`先整理預覽` → shows top ~35% TL;DR + opening section with frosted fade → pay exact amount to unlock full view, HTML/PDF download, editor, and short link).
  - Hard-capped at **1 active unpaid record** and **1 free-preview start per IP per 24h** so curious visitors can experience their own recording risk-free while bots/abusers cannot burn API credits.
- **Long Recordings (> 30 min) or Repeat Unpaid Attempts**:
  - Require upfront payment or wallet balance before starting (clearly shown as a single short line).

### 4.3 Quote Card & Site-Wide Copy Diet (`impeccable` `clarify` + `distill`)
- **Quote Card Redesign** (eliminates the cluttered multi-paragraph text in `studio-zh.webp`):
  - Show **one clean primary number** in TWD (e.g. `約 NT$28`) with a tiny muted cap (`上限 NT$47`), keeping USD & full line items tucked inside collapsed `▸ 明細`.
  - Delete redundant duplicate paragraphs (`跑完只收實際金額，不超過上限。沒完成不收費。` AND the 40-char green `透過藍新金流付款（...）` block).
  - Replace the long NewebPay payment paragraph with **compact, low-contrast payment method chips/icons** (`Apple Pay` · `Google Pay` · `信用卡` · `藍新`) and a single crisp 1-line footer (`🛡 音檔轉完即刪 · 失敗不收費`).
- **Site-Wide Copy Audit (All Pages: Home, Studio, Job, Record/Editor, Library, Wallet, Login)**:
  - Enforce max 1 short line (≤ 18 Chinese chars) for helper notes; never repeat the same explanation twice on the same screen; replace prose explanations with clean icons, badges, or collapsed disclosures.

---

## 5. Mobile & Micro-Detail UI Polish Sweep (Added 2026-11-30 23:38)
Based on PM visual inspection of `mobile-home-zh.webp` and founder feedback:
1. **Mobile Header Brand Icon Only (`<= 640px`)**:
   - Hide **both** `Inkspool` and `墨軸` text labels on mobile (`<= 640px`), rendering **ONLY the Moku logo mark** (with `aria-label="Inkspool"`) so the top bar breathes cleanly alongside `紀錄庫`, `登入`, `繁中/EN`, and theme toggle.
2. **Hero SVG Story Animation — Remove `再播一次` / `Replay` & Loop Gently**:
   - Remove the `再播一次` (`Replay`) button completely (both mobile and desktop) and let the SVG story animation loop smoothly and continuously with a calm pause between cycles (still showing the clean static end-state when `prefers-reduced-motion: reduce` is enabled).
3. **Mobile Hero Checkmarks Grid & Copy Tightening**:
   - Render the 4 trust checkmarks (`離線 HTML`, `用多少付多少`, `先報上限`, `錄音不留`) in a balanced **2×2 grid on mobile** instead of an awkward 3+1 orphan wrap.
   - Tighten the hero subtitle to 1 crisp line without repeating what the 4 checkmarks already say, and make the dropzone headline/subtext natural on both touch mobile and desktop (e.g., `放進錄音與簡報` + compact `錄音 · PDF · PPTX · 照片`).
