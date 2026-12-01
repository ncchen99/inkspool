# Inkspool（墨軸）— Phase 17: Design Director Skill Injection, Editorial Layout & Prose Flow Upgrade + Ultra-Minimal 3D Gallery Homepage

> **PM & Design Director Directive (2026-12-01 21:20)** — Elevate Inkspool's generated records to **surpass native Claude.ai Artifacts** in both design craft and natural prose flow, and reinvent the homepage from a traditional SaaS landing page into an **ultra-minimal, interactive 3D Spatial Gallery** showcasing 4 real Inkspool-generated records from diverse public talks/podcasts.

---

## 1. Phase 17A — Surpassing Native Claude Artifacts (Design Director Skill + Layout + Prose Flow)

### 1.1 Why Native Claude Looked Better & How We Surpass It
- Native Claude.ai/Claude Code runs with Anthropic's `frontend-design` Design Director philosophy (deliberate visual identity, design thinking before code, generous magazine-scale layouts, zero generic defaults).
- **Action**: Distill and embed the core principles of Anthropic's `frontend-design` skill + editorial art direction directly into Inkspool's Stage 3 Claude system prompt (`worker/lib/generation/prompt.ts`), wrapped in **Anthropic Prompt Caching (`cache_control: { type: "ephemeral" }`)** so the richer design-director guidance costs almost nothing on cache hits!

### 1.2 Fix Cramped Layout & Ugly TOC Scrollbar (`worker/lib/generation/recordCss.ts` & `standalone.ts`)
Based on direct screenshot review (`media_1796130131748_eba05954.jpg`):
1. **Generous Magazine Reading Stage**:
   - Widen the prose column to a comfortable **`760px–800px`** (so titles like Naval's H1 don't awkwardly cramp into 4 narrow lines!) and allow **breakout figures, photos, tables, and SVG diagrams** to span **`920px–1040px`** on desktop (`full-bleed` / `wide` editorial rhythm!).
2. **Invisible-Scrollbar, Ultra-Calm Sticky TOC**:
   - Hide the harsh native scrollbar on the TOC (`scrollbar-width: none; -ms-overflow-style: none; &::-webkit-scrollbar { display: none; }`) and add subtle top/bottom gradient fade masks so scrolling feels effortless and refined.
   - Increase horizontal breathing room between article and TOC (`gap: 48px–64px`), remove heavy box chrome, and only show the side TOC on wide desktops (`>= 1280px`); below `1280px`, render a sleek, compact collapsible top TOC pill.
3. **Bolder, Cohesive Art Direction per Record**:
   - Let each generated record's `<inkspool-style>` commit to a genuinely tailored editorial world (surface tone, typography scale, accent restraint, pull-quote geometry, subtle micro-interactions) while preserving WCAG AA contrast in both light & dark modes.

### 1.3 Natural, Unhurried Prose Flow & Root-Cause Fix for Stiff Translations (Added 2026-12-02 00:12)
- **Root-Cause Diagnosis (`variant-b-v2-truncated/` vs. `variant-b-v2/`)**:
  - Both runs used `gemini-4-hydrogen`, yet `variant-b-v2-truncated` read much more naturally (`活在未來` vs. clunky `住在未來`, `騎上 AGI`). Why? Because `v2` lowered Stage 1 Claude Blueprint to `effort: low` and stripped it into terse shorthand, and `gemini-4-hydrogen` copied those stiff literal phrases verbatim!
- **Fixes**:
  1. **Model Routing by Craft Tier**:
     - **`crafted`（精緻一點）tier**: Use **`gemini-4-neon`** (\$3/\$15 per 1M) as the Stage 2 prose writer (only ~+\$0.20 / ~NT\$6 more on a 1-hour episode for noticeably sharper idiom, translation, and literary rhythm!).
     - **`clean`（樸素一點）tier**: Use **`gemini-4-hydrogen`** (\$1.50/\$7.50 per 1M) to keep costs lean.
     - **Full-article from scratch (no blueprint)**: Always **`gemini-4-neon`**.
  2. **Stage 1 Blueprint Effort (`medium` sweet spot)**: Raise Stage 1 Claude Blueprint from `low` to `medium` effort (keeping compact note length so it never truncates at 46k, while preserving nuanced phrasing & context).
  3. **Idiomatic Translation Autonomy in `WRITER_SYSTEM`**: Explicitly instruct Gemini (`Neon` / `Hydrogen`) to translate English titles, idioms, and metaphors into **natural, idiomatic Taiwan Traditional Chinese** (e.g. "Live in the Future" → 「活在未來」, not literal 「住在未來」; "Riding AGI" → 「乘著 AGI 浪潮」, not 「騎上 AGI」), and NEVER copy stiff blueprint shorthand verbatim!
  4. **Remove rigid mechanical character limits per paragraph** (do NOT force every paragraph to be ≤ 160 chars or chop complete thoughts into jumpy 2-sentence fragments!): mix short punchy transitions with cohesive 150–280 char narrative paragraphs whenever unfolding a complete argument or story.

---

## 2. Phase 17B — Ultra-Minimal 3D Spatial Gallery Homepage (`motion` 3D Coverflow / Perspective Gallery)

### 2.1 Visual & UX Direction (Ditch Traditional SaaS Hero!)
- Replace the conventional SaaS hero (big headline + subtitle + static box + diagram) with an **ultra-minimal, gallery-first spatial experience** inspired by **Motion (`motion.dev/examples` — 3D Coverflow / Perspective Archive Gallery)**:
  - Use `motion` (`motion/react` with spring physics, `useMotionValue` / `useTransform` / 3D CSS `perspective(1200px)` `rotateY`, `translateZ`, depth scale & subtle edge blur — buttery 60fps, lightweight, responsive to mouse drag, wheel/keyboard arrows, and mobile touch swipe; respects `prefers-reduced-motion`).
  - **Hero Composition**:
    - Ultra-clean minimal header (already refined in Phase 9B §5!).
    - One whisper-quiet editorial line above the stage (minimalist brand poise, no SaaS pitch wall!).
    - **Centerpiece: Interactive 3D Spatial Gallery** displaying our 4 curated real Inkspool-generated showcase records as tactile, tilted 3D editorial covers (each showing its own distinct art-directed palette, typography, genre tag, and visual preview).
    - Clicking the active center card opens the **full, real interactive HTML record** at `/showcase/<slug>` (with a quiet floating bar to return or start making your own!).
    - **Effortless Creation Trigger**: Right below the 3D gallery sits a **single, calm, high-craft upload pill / drop trigger** (`放進錄音或簡報，開始整理` / `Drop audio or slides to start`), plus full-page drag-and-drop overlay so dropping a file anywhere immediately enters the Studio!
    - Keep pricing/how-it-works/FAQ quietly tucked below or in the clean minimal footer so the first viewport is pure, unforgettable 3D gallery craft.

### 2.2 Generate 4 Real Public Showcase Records for the Gallery
Generate (or upgrade) 4 real, diverse showcase records using Inkspool's upgraded **Phase 17A** pipeline (`gemini-4-hydrogen` / `gemini-4-neon` + Claude Design Director) from these 4 public YouTube videos (showing both visual-frame videos and static-frame talks authentically!):
1. **Naval Ravikant —〈Live in the Future〉** (`https://youtu.be/6m-ZZBCiiEE` — reuse saved transcript + stills, re-rendered with Phase 17A Design Director + Natural Flow!)
2. **Public Video #2**: `https://www.youtube.com/watch?v=islq4j6ijeo`
3. **Public Video #3**: `https://www.youtube.com/watch?v=I0yK93XlfVU`
4. **Public Video #4**: `https://youtu.be/OcKl98ZQbMQ`

- For each video: fetch audio (+ crisp key frames if the video has dynamic visuals, or note static-visual talk cleanly) into `/tmp/inkspool-gallery-src/` (NEVER commit raw video/audio to git!).
- Store the finished, self-contained, sanitized showcase HTML records & cover thumbnails in `public/showcase/<slug>/` (or R2 showcase prefix) so `/showcase/<slug>` loads instantaneously with zero API cost for every visitor!
- Ensure each of the 4 records has a **distinct, authentic art direction** matching its topic & tone (so flipping through the 3D Gallery feels like browsing 4 custom-printed magazines!).

### 2.3 Site-Wide Unified Motion / Spatial Design System (Added 2026-12-02 00:17)
- **One Cohesive Visual World Across EVERY Page** (NOT a 3D gallery bolted onto an old SaaS shell!):
  - Evolve `docs/BRAND_AND_DESIGN.md` and `src/styles/{tokens,base,app,pages,editor}.css` so the **entire site** — Homepage 3D Gallery, Studio, Job Progress, Record/Editor, Library, Wallet, `/pricing`, `/terms`, `/privacy`, and Footer — shares one unmistakably modern, ultra-minimal, spatial Motion-inspired design language:
    - Crisp architectural surfaces, refined depth & spring choreography (`motion/react` layout & presence transitions, respecting `prefers-reduced-motion`), generous breathing room, calm typographic hierarchy, and zero cluttered SaaS chrome.
    - Redesign the Footer and `/pricing`, `/terms`, `/privacy` to match this exact minimal gallery-studio aesthetic (keeping all 3 NewebPay compliance disclosures crystal clear yet effortlessly serene).

### 2.4 AI "Mind-Reading" Zero-Friction Studio (Delete Buttons, Auto-Infer Everything!)
- **Core UX Principle**: Use LLM intelligence to eliminate configuration burden and cognitive load. Delete unnecessary toggles/dropdowns and replace them with **smart automatic inference**:
  - **Auto-inferred automatically (NO knobs shown by default)**:
    - Genre & structure (Meeting vs. Podcast vs. Lecture vs. Book Club)
    - Output language (automatically matches the recording's language unless requested otherwise)
    - Detail depth, diagram density, slide/photo integration, and collapsible transcript inclusion
    - Automatic Soniox `--terms` biasing extracted silently from uploaded slides/PDF/PPTX filenames & text!
    - Automatic phone-recording audio enhancement when quiet/noisy
  - **Ultra-Minimal Studio Surface After Dropping Files**:
    1. Clean borderless file list.
    2. **One optional natural-language instruction line** (`有什麼想特別留意的？（選填）` — e.g. speaker names, language override, focus area — can be left completely blank!).
    3. **Clean `樸素` / `精緻` choice** (only kept because it directly controls token cost & visual richness) + transparent TWD quote + single primary CTA (`先整理預覽` / `開始整理`).
    4. Tuck `只要逐字稿或自行用 AI 素材包？` into one tiny quiet secondary link — **zero sprawling "More Options" form walls!**

---

## 3. Verification, Screenshots, Live Deploy & Push
- Run full `npm run check` (Vitest + typecheck + lint + build) + Playwright E2E (desktop 1440px + mobile 375px, verifying 3D Gallery interaction, showcase record view, and zero horizontal overflow) + git secret scan.
- Capture fresh screenshots (`docs/screenshots/home-zh.webp`, `home-en.webp`, `home-dark.webp`, `mobile-home-zh.webp`, plus showcase record screenshots) for PM visual inspection!
- Deploy live to `https://inkspool.app` and push `origin/main` cleanly.
