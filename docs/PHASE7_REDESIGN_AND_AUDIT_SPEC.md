# Inkspool（墨軸）— Phase 7: Brand Overhaul, Bilingual UX, Cute Mascot Redesign & PM Feature Audit

> **PM Directive** — Based on the user's direct review of the live UI on 2026-11-30. Every item below is mandatory before final ship sign-off.

---

## 1. Design Review Subagent, Web Reference Research & CJK Typography Upgrade
- **Mandatory**: Spawn a dedicated **Design Review Subagent** inside Claude Code to:
  1. Capture and critically inspect screenshots of the current Inkspool pages (Desktop 1440px + Mobile 375px, light & dark).
  2. Search the web for top-tier, distinctive web product & creative-tool design references (tactile editorial tools, studio utilities, indie craft SaaS) and synthesize concrete UI/UX improvements that make Inkspool feel **unmistakably crafted, welcoming, and effortless** — NOT like a developer prototype or generic template.
  3. **Traditional Chinese Font Redesign（中文字體升級）**: Replace generic default CJK font styling with a thoughtfully chosen, high-craft Traditional Chinese font pairing that fits Inkspool's warm editorial/craft aesthetic (e.g., evaluate open-source/Google-Fonts-hosted Taiwan-friendly display & UI fonts such as `LXGW WenKai TC` (霞鶩文楷 TC) / `Shippori Mincho` / `Zen Old Mincho` / `Iansui` (芫荽) / `GenRyuMin` for warm editorial headings paired with crisp readable body UI sans, with fast unicode-range/subset loading and clean fallbacks). Verify visually in rendered screenshots that Traditional Chinese headings and body text look refined, balanced, and easy to read.
  4. Deliver a concise critique + redesign checklist in `docs/DESIGN_OVERHAUL_NOTES.md`, then execute the full visual & brand overhaul.

---

## 2. Cute Mascot Redesign (via ChatGPT in Chrome)
- **User feedback**: The current Moku mascot looks creepy/uncanny ("有點恐怖、怪怪的" — avoid uncanny concentric/spiral eyes!).
- **Required process**:
  1. Open **ChatGPT** in Chrome via **Claude in Chrome**.
  2. Generate an **adorable, warm, friendly, memorable mascot** for Inkspool (soft rounded silhouette, genuinely cute friendly eyes, warm cream/ink/vermilion accents, studio/printshop/audio charm — zero horror/uncanny vibes). Iterate once if the first image isn't genuinely cute.
  3. Save the generated mascot image(s) to `design/mascot-chatgpt/` and build crisp, adorable multi-state mascot assets (`idle`, `listening`, `typesetting`, `ready`, `celebrating`, `error`) as optimized transparent WebP / clean SVG + regenerate `favicon.svg`, `icon-32/192/512.png`, `apple-touch-icon.png`, and `og-default.png`.

---

## 3. Copywriting Overhaul (`zh-tw-writing` Skill), Zero Heading Periods & Visual Storytelling
- **Mandatory Writing Skill**: Load and strictly follow `~/.claude/skills/zh-tw-writing/SKILL.md` for all Traditional Chinese copy, and write equally crisp, natural, concise English.
- **Cut unnecessary text ruthlessly**: Remove verbose explanations, redundant paragraphs, and self-evident instructions.
- **Show, Don't Tell (Hero Animation + SVG Storytelling)**:
  - Add a **clean, realistic, smooth hero animation / interactive SVG story** right on the landing page so a first-time visitor understands in **3 seconds** what Inkspool does (`錄音 + 簡報/照片 → 自動整理排版 → 精美可分享 HTML 紀錄`) and how to use it, without reading a wall of text.
  - Collapse or tuck away secondary landing sections (pricing details, how-it-works deep dive, FAQ) into clean collapsible disclosures / minimal visual strips so the landing page breathes and centers immediately on the upload studio.
- **STRICT Global Rule — NO Trailing Periods on Headings**:
  - **Every heading (`h1`, `h2`, `h3`, `h4`, hero titles, section titles, card titles, modal titles, drawer titles) in BOTH `zh-TW` and `en` MUST NOT end with `。` or `.`!**
  - Add an automated unit test (`tests/unit/i18n.test.ts`) that asserts ZERO heading keys in `zh-TW` or `en` end with `。` or `.`, and that both locale dictionaries have 100% key parity!

---

## 4. Full Bilingual Support (`zh-TW` ↔ `en`)
- Implement complete i18n across the entire web application:
  - Structured locale dictionaries (`src/messages/zh-TW.json` & `src/messages/en.json`) with a clean `useI18n()` / `t()` hook.
  - Clean language switcher (`繁中 / EN`) in the top navigation bar, persisted in `localStorage` / cookie, defaulting to browser language (`zh*` → `zh-TW`, else `en`).
  - Zero untranslated / hardcoded Chinese or English strings left behind in UI components (Studio, Job Progress, Record Viewer, Inline Editor, AI Revision Drawer, Library, Wallet, Login, Audio Health badges, Toasts, Errors).

---

## 5. PM Feature Reality Audit & Real PDF / PPTX End-to-End Testing
- Verify **every single advertised feature** actually works end-to-end and document results in `docs/PM_AUDIT_REPORT.md`:
  1. **Real PDF Slide Upload & Extraction**: Test with a real multi-page PDF fixture (text + embedded page rendering/images) → confirm extracted slide content & visuals actually appear in the generated HTML and BYOAI pack.
  2. **Real PPTX Slide Upload & Extraction**: Test with a real `.pptx` deck (multiple slides + speaker notes + embedded image) → confirm slide text, speaker notes, and structure are extracted accurately and referenced in the generated HTML (and confirm NO PPTX export is offered).
  3. **Real Photo Upload**: Upload JPG/PNG photos → confirm resizing, embedding in generated HTML, and standalone offline HTML rendering.
  4. **Real Audio Enhancement + Dual-STT**: Confirm audio conditioning, Audio Health badge, toggle, and post-transcription audio deletion audit timestamp.
  5. **Inline Document Editor & AI Revision Drawer**: Confirm free manual edits (B/I/U/Color/Link/Table/Image), protected SVG blocks, AI block & whole-doc revisions, version history restore, and `/s/<slug>` republish.
  6. **Downloads & Exports**: Verify standalone HTML opens offline with zero broken images/styles, PDF print/export is clean, BYOAI ZIP unpacks cleanly with `PROMPT.md`, and Export-All ZIP works.
  7. **Auth, Folders, Search, Wallet & Stripe**: Verify every flow works cleanly with no dead buttons or unimplemented stubs.
- Fix EVERY discrepancy or rough edge uncovered during this audit before deploying!

---

## 6. `inkspool.app` Custom Domain, Cloudflare Email Service, Safe API Keys & Live Deploy
- Execute the previously approved `inkspool.app` live setup:
  - Bind custom domain `inkspool.app` in `wrangler.jsonc` (`APP_URL = "https://inkspool.app"`).
  - Enable Cloudflare Email Service on `inkspool.app` (`send_email` binding `EMAIL`, `EMAIL_FROM = "Inkspool <noreply@inkspool.app>"`).
  - Safely create & wire `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET` via Claude in Chrome (Copy button → `pbpaste` → `chmod 600 ~/.config/inkspool/secrets.env` / stdin `wrangler secret put` → clear clipboard; NEVER print/commit secrets; pause & report if 2FA/Passkey/CAPTCHA blocks any console).
  - Deploy live to `https://inkspool.app` (`INKSPOOL_MOCK_EXTERNAL=0`), run live `/healthz` & smoke tests, and commit all changes cleanly.

---

## 7. GitHub Repository, Polished README (with Screenshots & Badges) & Safe Push
- **Pre-push Security Verification**:
  - Verify `git status` is clean, `.gitignore` excludes `.dev.vars`, `.env*`, secrets, and temp files, and scan `git log` / tracked files to guarantee **ZERO API keys, tokens, or personal recordings** exist anywhere in git history.
- **Polished `README.md` with Real Screenshots & Badges**:
  - Capture crisp, up-to-date screenshots of the redesigned UI (Hero & Studio, Record Viewer + Inline Editor & AI Revision Drawer, Library/Wallet — light & dark / mobile) and save optimized PNG/WebP screenshots under `docs/screenshots/`.
  - Craft an executive, visually engaging `README.md` featuring:
    - Inkspool logo/banner & cute redesigned mascot
    - Shields.io badges (Live site `inkspool.app`, TypeScript, Cloudflare Workers, React 19, Tests Passing, License)
    - Concise value proposition & visual workflow diagram
    - Embedded UI screenshots (`docs/screenshots/...`)
    - Key features, architecture overview, local dev & deployment guide.
- **Create & Configure GitHub Repository (`gh` CLI)**:
  - Create a new GitHub repository named `inkspool` (via `gh repo create inkspool --public --source=. --remote=origin --push` — or if `gh` auth prompts, verify `gh auth status` first).
  - Set repository **Description** (e.g., `"Turn recordings, slides & photos into crafted, shareable HTML records — pay-as-you-go on Cloudflare Workers."`), **Homepage URL** (`https://inkspool.app`), and relevant **Topics** (`cloudflare-workers`, `ai`, `meeting-notes`, `transcription`, `soniox`, `claude`, `pay-as-you-go`, `html`).
