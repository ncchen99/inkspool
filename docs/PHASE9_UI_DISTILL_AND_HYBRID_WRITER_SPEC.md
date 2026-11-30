# Inkspool（墨軸）— Phase 9: Editor UI Distillation, Craft Tier (`樸素` / `精緻`) & Gemini-Prose + Claude-Design Hybrid Pipeline

> **PM & 2nd Design Reviewer Directive** — Based on direct screenshot inspection (`record-zh.webp`, `editor-ai-zh.webp`, `studio-zh.webp`, `home-zh.webp`) and user feedback on 2026-11-30.

---

## 1. 2nd-Reviewer UI Critique & Distillation Spec (`impeccable`: `distill` + `quieter` + `Operate` Mode)

### What the Screenshots Revealed (`record-zh.webp` & `editor-ai-zh.webp`)
1. **Header Chrome Overload (~200px of stacked bars before the document)**:
   - Currently stacks 3 full bars: Global Nav + 3-line Document Header + Editing Toolbar.
   - The Document Header displays **6 heavy boxed text buttons side-by-side** (`開始對話`, `版本紀錄`, `下載 ▾`, `分享`, `更多 ▾`, `檢視 | 編輯`) PLUS **two loud colored pills** (`原始音檔已刪除・2026年11月30日 上午8:20` and `5 處需要確認`) PLUS a 3rd line (`● 已自動儲存 v1`). This creates high cognitive load and competes with the document itself.
2. **Actionable Redesign Directives (Target: Zero Visual Stress, Artifact Leads)**:
   - **Use Icon-Only Ghost Buttons (with clean tooltips & `aria-label`) for secondary actions**:
     - Replace boxed text buttons for `版本紀錄` (`↺`), `下載` (`⬇`), and `更多` (`⋯`) with borderless icon-only buttons (`32×32` hit targets with subtle hover bg).
     - Keep **at most 2 text controls** in the right cluster: a crisp **`✦ AI 修改`** button and **`分享`** (plus a compact icon-led `檢視 / 編輯` segmented pill).
   - **De-clutter Document Metadata**:
     - Collapse the verbose green pill `原始音檔已刪除・2026年11月30日 上午8:20` into a subtle shield-check icon (`🛡`) with hover tooltip showing the exact deletion timestamp (and full audit detail inside the `⋯` info/verification drawer).
     - Replace the loud amber `5 處需要確認` pill with a quiet compact chip (`⚠ 5`) that opens the Verification Drawer on click.
     - Keep title + `已儲存 · v1` compact on a single calm line; on `/r/:id` consider a slimmer integrated top bar so the document gets maximum breathing room.
   - **Quiet Editing Toolbar (Editing mode only)**:
     - Ultra-slim (`36px`), borderless light tint strip with icon-led controls (`目錄 ▾`, `TT ▾`, `↔`, `+`, `↶`, `↷`).
     - Remove the permanent right-side instructional text `手動編輯免費・⌘S 存成新版本` from the toolbar (keep it subtly in tooltips / AI drawer footer only).
   - **Calm AI Revision Drawer**:
     - Tighten the 2-paragraph intro into a single crisp line; keep quick prompt chips compact and low-contrast so they don't shout.
   - **Run `impeccable` (`distill` + `quieter`)** and capture fresh before/after screenshots (`docs/screenshots/record-zh.webp`, `editor-ai-zh.webp`, `studio-zh.webp`) for PM 2nd-reviewer visual verification!

---

## 2. Craft Tier Selector: 「樸素一點」 vs 「精緻一點」 (`craftLevel: 'clean' | 'crafted'`)

Add a clean, low-friction 2-option selector in Creation Studio (right beneath the 3 record modes, with live cost estimate updating transparently so users control their token spend):

- **`clean` — 樸素一點（zh-TW） / Clean & Light（en）** *(lower token cost)*:
  - Comfortable, refined editorial layout with generous whitespace and clear hierarchy.
  - **Still adapts color palette & visual mood** from uploaded slides/photos (extracts dominant harmonious accent palette from slides, or falls back to Inkspool's warm archival paper/ink palette when audio-only).
  - Clean tables, callouts, and minimal lightweight charts — skips heavy custom SVG illustrations so Claude output tokens stay lean and affordable.
- **`crafted` — 精緻一點（zh-TW） / Rich & Illustrated（en）** *(default for 精美圖文紀錄, transparently priced)*:
  - Full bespoke visual craft: converts slide diagrams, conceptual frameworks, timelines, comparisons, and even slide visual motifs/mascots into crisp inline HTML/SVG illustrations woven seamlessly into the document, alongside interactive charts and embedded slide viewers.
- **Pricing & Schema**:
  - Add `craftLevel: 'clean' | 'crafted'` to `JobOptions` (`shared/types.ts`), D1 job config, `shared/pricing.ts` (distinct output-token estimate multipliers so the quote card honestly shows the savings of `clean` vs `crafted`), and bilingual i18n keys (`zh-TW` & `en`, zero trailing periods on headings!).

---

## 3. Two-Stage Hybrid Writing & Design Pipeline (Gemini Prose → Claude HTML)

### Rationale
- **Gemini** produces clearer, more natural, human-readable prose (especially in Traditional Chinese when guided by `zh-tw-writing`).
- **Claude** excels at rock-solid, visually refined, structurally reliable HTML/CSS/SVG engineering.

### Architecture (`worker/lib/generation/hybrid.ts`)
1. **Stage 1 — Editorial Manuscript Writer (Gemini 2.5 Flash / Pro)**:
   - Runs when `GEMINI_API_KEY` is configured (and in `INKSPOOL_MOCK_EXTERNAL=1` with a deterministic mock writer).
   - System prompt incorporates `~/.claude/skills/zh-tw-writing/SKILL.md` principles (zero AI-slop, zero translationese, preserve concrete stories/numbers/quotes/speaker attribution, omit unnecessary 「我」, natural Taiwan Traditional Chinese or crisp English).
   - Inputs: Dual-STT primary transcript + cross-reference discrepancy report + extracted slide text/notes + photo captions + user context.
   - Outputs a clean, structured **Editorial Manuscript** (JSON/Markdown: title, 30-second TL;DR, topic chapters with natural prose, decisions, action items, open questions, uncertainty list, and suggested diagram specs + palette hints extracted from slides/photos).
2. **Stage 2 — Visual Designer & HTML Builder (Claude)**:
   - Receives Gemini's finished manuscript (instructed to **preserve Gemini's clear, natural prose faithfully** rather than rewriting it into dense Claude-ese!) + slide/photo assets + `craftLevel` (`clean` vs `crafted`).
   - Focuses 100% on visual craft: palette adaptation, typography rhythm, responsive layout, bespoke SVG diagrams/illustrations (scaled to `clean` vs `crafted`), and clean `data-block-id` structure for the inline editor.
3. **Graceful Fallback & Transparent Costing**:
   - If `GEMINI_API_KEY` is absent, falls back seamlessly to Claude-only generation (with `zh-tw-writing` embedded) and records `$0` for Gemini prose stage.
   - When both run, `cost_events` and the user's itemized receipt accurately record both `gemini_writing` and `claude_design` token usage!
   - Add unit & integration tests verifying both the 2-stage hybrid path and the Claude-only fallback path.

---

## 4. Live API Keys via Claude in Chrome + Full Live E2E Verification
- Once Claude in Chrome is available in the CLI session:
  1. Safely create & save `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET` into `chmod 600 ~/.config/inkspool/secrets.env` (via Copy button → `pbpaste` → clear clipboard; never print/commit; pause & notify user if 2FA/CAPTCHA blocks any tab).
  2. Deploy live to `https://inkspool.app` (`./scripts/deploy.sh`) and run a full live end-to-end test + capture fresh screenshots (`docs/screenshots/`) and logs for the PM (2nd Reviewer) to inspect!
  3. Push all committed improvements + refreshed README screenshots to `https://github.com/ncchen99/inkspool`.

---

## 5. Pricing Copy & Line-Item Adjustment (Added 2026-11-30 11:05)
- **Landing page / FAQ**: Remove any explanation of what the `\$0.10` fee is used for — keep the landing page clean and concise.
- **Quote / Checkout / Receipt line item**: Rename the `\$0.10` line item label to **「雜支」** in `zh-TW` (and **"Misc. overhead"** in `en`) to accurately reflect domain, Workers, and infrastructure overhead.

---

## 6. Cute & Iconic Mascot Refresh via ChatGPT in Chrome (Added 2026-11-30 12:41)
- Now that `--chrome` (Claude in Chrome) is enabled, open **ChatGPT** in Chrome and generate a **truly adorable AND unmistakably representative** Inkspool mascot reference image (combining warm cute charm with clear Inkspool identity: audio reel/spool + editorial ink/folded page, clean readable silhouette even at favicon scale, warm cream / sumi-ink / riso vermilion palette, NO uncanny/creepy eyes or awkward O-mouth).
- **Daily Image Budget Constraint**: Keep ChatGPT image generations to **1–2 attempts max** (craft a rock-solid, crystal-clear art-direction prompt on the first shot; see `design/mascot-chatgpt/README.md`).
- Save the generated image(s) to `design/mascot-chatgpt/`, derive crisp multi-state assets (`idle`, `listening`, `typesetting`, `ready`, `celebrating`, `error`) + `favicon.svg` / `icon-32/192/512.png` / `apple-touch-icon.png` / `og-default.png`, and visually verify!

---

## 7. Email Provider Allowlist & Disposable Email Blocking (Added 2026-11-30 15:08)
- Prevent abuse from disposable / burner email services on login & signup (`shared/emailPolicy.ts`, enforced on **both** client Login form and server `POST /api/auth/email/start` BEFORE creating any auth challenge or sending any email):
  - **Trusted Provider Allowlist**:
    - Major global providers: `gmail.com`, `googlemail.com`, `icloud.com`, `me.com`, `mac.com`, `outlook.com`, `hotmail.com`, `live.com`, `msn.com`, `yahoo.com`, `yahoo.com.tw`, `yahoo.co.jp`, `proton.me`, `protonmail.com`, `pm.me`, `fastmail.com`, `hey.com`, `zoho.com`, `aol.com`, `gmx.com`, `gmx.net`
    - Regional / Taiwan providers: `pchome.com.tw`, `msa.hinet.net`, `hinet.net`, `seed.net.tw`, `kimo.com`, `naver.com`, `163.com`, `126.com`, `qq.com`
    - Academic / institutional suffixes: `*.edu.tw`, `*.edu`, `*.ac.jp`, `*.ac.uk`, `*.gov.tw`
    - Optional `EMAIL_ALLOWLIST_EXTRA` env var (comma-separated domains) for whitelisting custom company domains without redeploying.
  - **Explicit Disposable Denylist** (defense in depth): `mailinator.com`, `guerrillamail.com`, `10minutemail.com`, `tempmail.com`, `temp-mail.org`, `yopmail.com`, `sharklasers.com`, `throwaway.email`, `getnada.com`, `trashmail.com`, `maildrop.cc`, `dispostable.com`, `fakeinbox.com`, `mohmal.com`, `burnermail.io`, etc.
  - **Clear Bilingual Validation Prompt** (inline in Login UI + structured server error code):
    - `zh-TW`: `目前僅支援常見信箱（如 Gmail、iCloud、Outlook、Yahoo、Proton 或學校 .edu 信箱），暫不支援免洗信箱`
    - `en`: `Please use a major email provider (such as Gmail, iCloud, Outlook, Yahoo, Proton, or an .edu address). Disposable emails aren't supported`
  - **Tests**: Add unit & integration tests confirming major providers + `.edu.tw` pass, while disposable & unlisted domains are rejected cleanly with `400` without triggering email sends.

---

## 8. NewebPay（藍新金流 MPG 2.0）Primary Taiwan Payment Gateway (Added 2026-11-30 15:19)
- Stripe requires a US entity for Taiwan founders; **NewebPay（藍新金流）Personal Account** supports Taiwan domestic cards + Apple Pay + Google Pay at a flat **2.8% with zero fixed fee** (no NT\$10–16 floor penalty!).
- **Provider Abstraction (`PAYMENT_PROVIDER=newebpay | stripe`, default `newebpay`)**:
  - Keep existing `stripe.ts` intact for future international expansion, and implement **`worker/lib/billing/newebpay.ts`** using standard Web Crypto API (100% Cloudflare Workers compatible):
    - **MPG 2.0 Checkout** (`NEWEBPAY_ENV=sandbox` → `https://ccore.newebpay.com/MPG/mpg_gateway`; `production` → `https://core.newebpay.com/MPG/mpg_gateway`).
    - AES-256-CBC (PKCS7) encryption of `TradeInfo` + uppercase SHA-256 `TradeSha` (`HashKey=<HashKey>&<TradeInfo>&HashIV=<HashIV>`).
    - Enabled methods: `CREDIT=1`, `APPLEPAY=1`, `ANDROIDPAY=1`, `TAIWANPAY=1`, optional `LINEPAY=1` (via `NEWEBPAY_ENABLE_LINEPAY`), optional `VACC=1` (standard ATM for larger top-ups); keep `CVS=0` and `BARCODE=0` disabled.
    - **Verified & Idempotent `POST /api/webhooks/newebpay`** (`NotifyURL`): timing-safe `TradeSha` verification BEFORE decryption, strict `MerchantID` / `MerchantOrderNo` / `Status === 'SUCCESS'` / exact integer TWD `Amt` checks, idempotent ledger credit or job start.
    - **`POST /api/billing/newebpay/return`** (`ReturnURL`): handles NewebPay POST redirect back to the SPA cleanly (`/job/:id` or `/wallet?topup=ok`).
    - Mock-mode support (`INKSPOOL_MOCK_EXTERNAL=1`): renders a local mock NewebPay checkout page that posts a validly signed `TradeInfo` + `TradeSha` to `/api/webhooks/newebpay` so E2E tests exercise the real crypto/webhook path!
- **TWD Pricing & Wallet UX**:
  - Wallet top-up tiers in TWD: **NT\$100 / NT\$300 / NT\$500** (never expires, no auto-renew).
  - Single pay-per-use minimum charge: **NT\$30** (clean, friendly messaging — no scary Stripe fixed-fee penalty).
  - Update `.env.example`, `DEPLOY_CHECKLIST.md`, and `~/.config/inkspool/secrets.env` template with `NEWEBPAY_MERCHANT_ID`, `NEWEBPAY_HASH_KEY`, `NEWEBPAY_HASH_IV`, `NEWEBPAY_ENV=sandbox`.
  - Note for Section 4 (Chrome API keys): Only create `ANTHROPIC_API_KEY` and `GEMINI_API_KEY` via Chrome — skip Stripe since user is registering NewebPay directly!
- **Tests**: Unit tests for AES-256-CBC + `TradeSha` sign/verify + tamper rejection + TWD conversion + integration tests for `NotifyURL` idempotency, amount mismatch rejection, wallet top-up, and single-job payment.
