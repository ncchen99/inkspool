# Inkspool（墨軸）— Phase 10: A/B Quality Benchmark Test Plan (Platform vs. Local Claude Skill)

> **PM Quality Gate** — After Phases 8 & 9 are live with real API keys, run a head-to-head A/B comparison using the **exact same real phone recording** (`/Users/ncchen/Downloads/10月16日 下午1-25.m4a`) to systematically close any quality gap between the Inkspool platform and the user's gold-standard local Claude skill workflow.

---

## 1. Test Setup (Controlled Apples-to-Apples)

- **Shared Input**: `/Users/ncchen/Downloads/10月16日 下午1-25.m4a` (19.1 min, real low-volume smartphone recording, −34.1 dBFS).
- **Variant A — Gold-Standard Baseline (Local Skill)**:
  - Run the user's existing local `~/.claude/skills/recording-to-notes-page/SKILL.md` + `~/.claude/skills/zh-tw-writing/SKILL.md` workflow on the recording.
  - Save output to `benchmarks/2026-11-30/baseline-skill/index.html` (gitignored if containing personal audio/content — store only anonymized rubric scores & learnings in `docs/AB_BENCHMARK_REPORT.md`!).
- **Variant B — Inkspool Platform (Live Pipeline)**:
  - Run the exact same recording through **Inkspool** (Client-side DSP Audio Enhancement → Dual-STT Soniox + Gemini 2.5 Flash → Cross-Reference Reconciliation → Stage 1 Gemini Prose (`zh-tw-writing`) → Stage 2 Claude HTML/SVG Design, testing both `clean` and `crafted` tiers).
  - Save output to `benchmarks/2026-11-30/inkspool-platform/index.html` (gitignored to protect personal meeting content!).

---

## 2. 6-Dimension Evaluation Rubric (Scored 1–5 by Claude + PM 2nd Reviewer)

| Dimension | What We Measure |
|---|---|
| **1. Audio & Transcript Fidelity** | Quiet/distant speaker recovery (thanks to DSP enhancement), speaker diarization accuracy, English/proper-noun accuracy, and usefulness of the Dual-STT discrepancy callouts. |
| **2. Prose Readability & Voice** | Natural Taiwan Traditional Chinese (`zh-tw-writing`), zero AI-slop / translationese, preserves concrete stories, numbers, quotes, and decisions instead of over-compressing. |
| **3. Structural Clarity** | 30-second TL;DR scannability, topic-grouped (not chronological) chapters, clear decisions vs. open questions vs. action items. |
| **4. Visual & Diagram Craft** | Relevance and clarity of SVG diagrams/charts, typography rhythm, palette harmony, mobile (375px) & desktop (1440px) screenshots, standalone offline opening. |
| **5. Speed, Cost & Friction** | Wall-clock time, exact itemized USD/TWD cost (Soniox + Gemini + Claude + \$0.10 tip), and user effort vs. manual workflow. |
| **6. Editability & Shareability** | How cleanly the output opens in Inkspool's distilled Inline Editor, supports quick typo fixes & AI follow-up revisions, and previews on `/s/<slug>` OG cards. |

---

## 3. Optimization Loop
1. Generate side-by-side screenshots (`1440px` & `375px`) of Variant A and Variant B for both Claude and the PM (2nd Reviewer) to inspect.
2. Identify the **Top 3–5 concrete quality gaps** where Inkspool trails the manual skill (e.g., prompt detail preservation, SVG diagram relevance, section rhythm, quote formatting, uncertainty surfacing).
3. Patch Inkspool's prompts (`worker/lib/generation/hybrid.ts`, `prompt.ts`, `recordCss.ts`) and re-run Variant B to verify measurable improvement.
4. Commit anonymized summary & prompt improvements (strictly keeping personal meeting HTML/transcripts out of git under `.gitignore` `benchmarks/`) and redeploy to `https://inkspool.app`.
