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
