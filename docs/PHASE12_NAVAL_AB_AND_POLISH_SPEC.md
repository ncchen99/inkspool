# Inkspool（墨軸）— Phase 12: Naval Podcast A/B Skill Comparison, Critical Review Subagent & Platform Optimizations

> **PM Directive (2026-12-01 08:10)** — Combine the 4 PM findings from Phase 11 with a head-to-head **Local Skill vs. Inkspool Platform** comparison on the 68-minute **Naval Ravikant Podcast** (`benchmarks/2026-12-01-naval-demo/`), use a dedicated Claude Review Subagent to identify every remaining platform weakness, and ship all concrete improvements!

---

## 1. Naval Podcast Variant A (Local Claude Skill Baseline)
- Reuse the already-transcribed `benchmarks/2026-12-01-naval-demo/transcript.json` + extracted video stills in `/tmp/inkspool-naval-demo/` (zero duplicate Soniox cost!).
- Produce **Variant A** using the user's local `~/.claude/skills/recording-to-notes-page/SKILL.md` + `~/.claude/skills/zh-tw-writing/SKILL.md` craftsmanship workflow, saved to `benchmarks/2026-12-01-naval-demo/variant-a-skill/index.html` (gitignored!) with desktop (`1440px`) and mobile (`375px`) screenshots.

---

## 2. Dedicated Claude Review Subagent (Variant A vs. Platform `record.html`)
- Spawn a dedicated **Critical Review Subagent** to compare `benchmarks/2026-12-01-naval-demo/variant-a-skill/index.html` (Local Skill) vs. `benchmarks/2026-12-01-naval-demo/record.html` (Inkspool Platform) across:
  1. **Tone & Design System Expressiveness**: How distinctly and authentically the visual system (palette, typography, spacing, pull quotes, SVG style) reflects Naval's calm, philosophical, high-signal aesthetic vs. looking like a slightly tinted default template.
  2. **Photo Integration & Caption Honesty**: Timestamp alignment, avoiding guessed/hallucinated speaker identifications in photos, natural editorial placement.
  3. **Prose Depth, Clarity & Voice**: Natural Taiwan Traditional Chinese, preserving nuance/humor/numbers/arguments without bloat or generic transitions.
  4. **SVG Diagrams & Visual Storytelling**: Conceptual clarity, interactivity, zero overlap/clipping, genuine comprehension lift.
  5. **Long-Form Pacing & Navigation**: TOC/jump ergonomics, reading rhythm over a 68-minute episode.
- Write the structured comparison and prioritized gap list to `docs/NAVAL_AB_REVIEW.md` (keeping all raw personal/third-party HTML & transcripts gitignored in `benchmarks/`!).

---

## 3. Implement ALL 4 Phase 11 PM Fixes + Top Naval A/B Gap Fixes
1. **Bolder, Source-Driven Art Direction**: Upgrade `worker/lib/generation/prompt.ts` & `recordCss.ts` so Claude genuinely tailors the visual world (palette, surface tone, typography voice, accent treatment, pull-quote & diagram style) to the source material's genre, mood, and uploaded visual assets — while still guaranteeing WCAG AA contrast in both light and dark modes.
2. **Honest Photo Captions & Timestamp Alignment**: Enforce strict rules so photo captions match the photo's actual timestamp/content and never guess unverified people's names in photos unless provided via `context.speakers` / notes.
3. **Wire `context.speakers` End-to-End**: Pass Studio's `context.speakers` cleanly into both the Gemini manuscript writer (`worker/lib/generation/hybrid.ts`) and Claude designer (`worker/lib/generation/prompt.ts`) with unit tests.
4. **Close Top Naval A/B Review Gaps**: Implement the highest-impact prompt, structure, diagram, and CSS upgrades identified by the Critical Review Subagent.

---

## 4. Verify, Redeploy & Push
- Run full test suite (Vitest + Playwright E2E + typecheck + lint + build + git secret scan).
- Commit cleanly, update `PROGRESS.md`, redeploy live to `https://inkspool.app`, verify `/healthz`, and push `origin/main`.
