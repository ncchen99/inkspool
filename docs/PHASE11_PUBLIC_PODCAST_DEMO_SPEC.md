# Inkspool（墨軸）— Phase 11: Public Podcast / Lecture Multimodal Demo & Tone-Adaptive Design System Test

> **PM Directive (2026-12-01 02:34)** — Stress-test Inkspool beyond meetings using a real, public long-form podcast/video (**Naval Ravikant**: `https://nav.al/future` / `https://youtu.be/6m-ZZBCiiEE`) paired with extracted video stills (simulating live-event photos), then evaluate as PM Reviewer and strengthen Inkspool's ability to adapt its **visual design system, palette, and editorial structure** to the source material's authentic tone!

---

## 1. Source Preparation (Public Demo Material)
- Fetch audio and video frames from `https://youtu.be/6m-ZZBCiiEE` (and optionally read `https://nav.al/future` for official title/context) using `yt-dlp` + `ffmpeg` into `/tmp/inkspool-naval-demo/` (never commit raw video/audio to git!):
  - Extract clean audio track (`.m4a` / `.wav`).
  - Extract **6–8 visually compelling, non-blurry key frames** (`.jpg`, resized cleanly) from across the talk — simulating real photos taken by an attendee at a live lecture/podcast recording.

---

## 2. Genre & Tone-Adaptive Design System Upgrade (Check & Strengthen Before/During Run)
Inspect `worker/lib/generation/hybrid.ts` & `worker/lib/generation/prompt.ts` to ensure Inkspool does **NOT** force every recording into a rigid corporate "meeting minutes / action items / assignee" mold:
- **Automatic Genre Recognition**: Detect whether the source is a **Meeting（會議）**, **Podcast / Interview（訪談）**, **Lecture / Talk（講座）**, or **Book Club / Workshop（讀書會／工作坊）**, and adapt the section structure accordingly (e.g., for a philosophical podcast like Naval's: core thesis / mental models / thematic essays / memorable verbatim quotes / conceptual diagrams / reflection questions — NOT awkward empty "會議決議：無" boxes!).
- **Source-Material Tone & Visual Design System Adaptation**:
  - Analyze both the **intellectual/emotional tone** of the transcript AND the **color palette / lighting mood** of the uploaded photos/stills.
  - Reflect that authentic mood consistently across the generated HTML's CSS custom properties (background surface, ink color, primary/secondary accents, border weight, typography cadence, pull-quote treatment, photo framing, and SVG diagram style) so the final HTML feels custom-art-directed for that exact talk/podcast!

---

## 3. Run Live Inkspool Pipeline & Capture Review Artifacts
- Run the Naval audio + 6–8 extracted stills through Inkspool's real live pipeline (`craftLevel: 'crafted'`, using real Soniox + Gemini + Claude keys from `~/.config/soniox/env` and `~/.config/inkspool/secrets.env` — never print keys!).
- Save the generated standalone HTML and full-page desktop (`1440px`) + mobile (`375px`) screenshots into `benchmarks/2026-12-01-naval-demo/` (and optionally make it available as an official public showcase demo if PM review approves!).
- Report exact cost breakdown, wall-clock duration, transcript/cross-check stats, and paths to the HTML & rendered screenshots so the PM can visually inspect and judge the output!
