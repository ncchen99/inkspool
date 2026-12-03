# Inkspool（墨軸）— Brand & Design System

> Source of truth for visual decisions. Tokens live in `src/styles/tokens.css`; this document explains
> them. Product truth lives in `PRODUCT.md`; the PM brief (`PM_BRIEF.md`) pins palette, type and mascot,
> and this system honours those pins exactly.

## 1. The world: a warm risograph printshop

Inkspool is the back room of a small print studio. Magnetic tape comes in on reels; crisp folded
editions go out. Every surface should feel like it was **pulled from a press**, not rendered by a
SaaS template:

- **Paper first.** Backgrounds are archival cream paper with a faint fibre grain (an SVG turbulence
  noise at 3–4% opacity, never a photo texture). Dark mode is warm charcoal, like an inked plate.
- **Two spot inks.** Riso Vermilion is the only "action" colour. Cobalt is the proof-mark colour used
  for links, selection, focus and informational marks. They never appear as gradients.
- **Misregistration as the one signature effect.** On exactly two things — the Moku mascot and the
  wordmark — a cobalt layer is offset by 1.5 px under the vermilion/ink layer with
  `mix-blend-mode: multiply`. It is never applied to text, cards or buttons.
- **Rules, not boxes.** Structure comes from hairline rules (`--rule`), generous margins and type
  scale, as in a printed zine. Cards are used only where an object is genuinely an object (a record in
  the library, a mode choice). No nested cards, no icon-heading-text card grids as page structure.
- **Depth is paper on paper.** Shadows have a real offset and soft blur in warm ink
  (`0 1px 2px rgb(23 22 20 / .06), 0 8px 24px -12px rgb(23 22 20 / .18)`). No hard offset block
  shadows, no glow halos, no glassmorphism.

### What we refuse
Purple/blue AI gradients, gradient text, eyebrow/kicker labels above headings, 01/02/03 section
numbers, emoji as icons, glass blur, coloured thick `border-left` callouts, hero-metric templates,
monospace as decoration. Mono is used only for timestamps, money, sizes, slugs and IDs.

## 2. Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--paper` | `#FAF7F2` Archival Cream | `#151412` Warm Charcoal | page background |
| `--surface` | `#F2ECE2` Warm Surface | `#1F1D1A` Elevated Ink | panels, inputs, drawers |
| `--surface-2` | `#E9E1D4` | `#29261F` | hover rows, pressed |
| `--ink` | `#171614` Deep Sumi | `#F4EFE6` Cream Text | body text, headings |
| `--ink-muted` | `#5C574F` Muted Slate | `#B5AC9E` | secondary text (≥4.5:1 on paper and surface) |
| `--rule` | `#D9D0C2` | `#3A362F` | hairlines, borders |
| `--vermilion` | `#D94B2B` Riso Vermilion | `#EC6847` Luminous Vermilion | primary action, Moku scarf |
| `--action` | `#C4401F` | `#EC6847` | primary button fill (white label / dark label in dark mode) |
| `--vermilion-ink` | `#B23A1E` | `#F08A6E` | vermilion *text* on paper (AA) |
| `--cobalt` | `#2554C7` Cobalt Proof-Mark | `#6C95F5` Soft Cobalt | links, focus, selection, info |
| `--sage` | `#2E7D5B` Sage Verified | `#5FB48C` | success, "audio deleted" badge |
| `--amber` | `#C47A1E` Amber Caution | `#E0A04A` | caution fills, icons, uncertainty marks |
| `--amber-ink` | `#8A5410` | `#E0A04A` | caution *text* |
| `--sage-ink` | `#256B4C` | `#5FB48C` | success *text* on surface |
| `--danger` | `#B3261E` | `#F2867D` | destructive actions, errors |
| `--brass` | `#B8893A` | `#D4A65A` | Moku's print-block / nib only |

Contrast checks (WCAG 2.2, computed): ink on paper 16.9:1; ink-muted on paper 6.7:1, on surface
6.1:1; cobalt on paper 6.2:1; vermilion-ink on paper 5.6:1; amber-ink on paper 5.9:1; sage-ink on
surface 5.4:1; dark mode cream on charcoal 16.1:1, ink-muted 8.2:1, charcoal label on luminous
vermilion 5.8:1. The pinned Riso Vermilion `#D94B2B` gives white text only 4.2:1, so it is used for
fills, illustration and large display marks, while button fills use the one-step-deeper `--action`
`#C4401F` (white label 5.1:1). Amber `#C47A1E` (3.2:1) is likewise never used for body text.

Colour roles are strict: **vermilion = do**, **cobalt = look/where you are**, **sage = verified / safe**,
**amber = please check**. Secondary text on coloured surfaces is tinted from that hue, never grey.

## 3. Typography

| Role | Family | Notes |
|---|---|---|
| Editorial display & headings | `Newsreader` + `Noto Serif TC` | optical size axis on; weights 500/600 |
| UI & body | `Inter` + `Noto Sans TC` | 15–17 px body, 1.65 line-height for CJK |
| Data | `JetBrains Mono` | timestamps, costs, file sizes, slugs; `tabular-nums` |

All fonts are self-hosted via `@fontsource` (CJK families ship unicode-range slices so only used glyphs
download). Fallback stacks end in `"PingFang TC", "Microsoft JhengHei", system-ui`.

Scale (1.25, rem): `--step--1 .8`, `--step-0 1`, `--step-1 1.25`, `--step-2 1.563`, `--step-3 1.953`,
`--step-4 2.441`, `--step-5 3.052` (display max ≈ 4.2rem on desktop via `clamp`). Tracking floor
`-0.02em` on Latin display; CJK headings keep `0` tracking. Body measure 65–72ch (≈ 36–40 CJK
characters). Headings use `text-wrap: balance`; body `text-wrap: pretty`.

## 4. Space, shape, motion

- **Space**: 4 px base. Tokens `--s-1 … --s-10` (4, 8, 12, 16, 24, 32, 48, 64, 96, 128). More space
  above a heading than below it (`margin-block: var(--s-7) var(--s-3)`).
- **Radius**: `--r-1 4px` (inputs, chips), `--r-2 8px` (buttons, cards), `--r-3 14px` (mode cards,
  drop zone). Never pill-shaped primary buttons.
- **Rules**: 1 px `--rule`; a 2 px ink rule marks the active nav item (printer's register line).
- **Motion**: one authored moment per surface. On the studio it is **Moku spooling** (reels rotate
  as the upload progresses). Easing `--ease-out: cubic-bezier(.16,1,.3,1)` (exponential out),
  durations 160/240/420 ms. Everything starts already visible; motion adds, never gates content.
  `prefers-reduced-motion: reduce` stops reel rotation and replaces transforms with opacity.

## 5. Browser surfaces (themed, not defaults)
- `::selection` cobalt at 22% on paper; caret `--vermilion`.
- Focus ring: `outline: 2px solid var(--cobalt); outline-offset: 2px` on `:focus-visible` only.
- Scrollbars: thin, `--rule` thumb on `--surface` track (`scrollbar-color`).
- Links: cobalt, underline offset `0.18em`, thickness `1px` → `2px` on hover.
- Numbers in ledgers and receipts: `font-variant-numeric: tabular-nums`.

## 6. Moku（墨捲）— the mascot

A geometric risograph **tape-reel tapir / printmaker sprite**. Moku listens to hours of sprawling
audio and folds it into crisp illustrated editions.

- **Anatomy**: a rounded sumi-ink tapir head with a short drooping snout; two **tape-reel eyes**
  (cream flange, wound brown tape, three-hole hub) joined by a strip of tape across the brow like
  spectacles; small round ears with cream rims; a **vermilion scarf** with one tail; a tiny **brass
  print-block** held in the left paw. Drawn on a 160 × 160 grid with 2.5 px ink strokes.
- **Misregistration**: a cobalt copy of the silhouette offset (+1.5, +1.5) with multiply blend.
- **States** (`src/components/mascot/Moku.tsx`):

| State | Where | Motion |
|---|---|---|
| `idle` | studio empty state | slow blink every 6 s, reels at rest |
| `listening` | upload / transcription | reels spin (tape winding), sound arcs pulse by the ear |
| `typesetting` | cross-check + Claude stage | print-block taps, three type lines set one by one |
| `ready` | record finished | reels settle, sage proof-stamp check appears |
| `celebrating` | first record / top-up success | single hop + four riso dots burst (once) |
| `error` | failed job | reels stop, tape loops loose, head tilts; never comic about lost money |

- **Usage**: Moku is a guide, not decoration. One Moku per screen, maximum. Never on hosted records
  (those belong to the user). Minimum size 40 px; below that use the head-only mark (favicon).

## 7. Logo & icons
- **Wordmark**: "Inkspool" set in Newsreader 600 with 墨軸 in Noto Serif TC; the dot of the "i" is a
  tiny tape reel. The mark (`public/favicon.svg`) is Moku's head with both reels.
- Raster exports: `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` (180), maskable safe zone
  80%. Default OG card `public/og-default.png` (1200×630).

## 8. Voice & copy

Plain Taiwan Traditional Chinese, written like a thoughtful printshop owner explaining what happens to
your files. Follows the `zh-tw-writing` rules: no "不是X而是Y", no em dashes, no 「值得注意的是」,
full-width punctuation, space between CJK and Latin/numbers.

| Instead of | Write |
|---|---|
| 上傳成功！🎉 | 收到 3 個檔案，總長 2 小時 14 分。 |
| AI 正在努力為您處理中… | Moku 正在比對兩份逐字稿（第 2 步，共 5 步） |
| 發生錯誤 | 轉錄服務沒有回應。這次不會收費，按「重試」再跑一次。 |
| 立即升級 | （沒有這種按鈕） |

Primary-path labels never use STT/token/diarization. Receipts may (in mono) because they are an
itemised bill.

## 9. Components (inventory)
Button (primary vermilion / secondary ink outline / quiet text / danger), Field (label above, hint
below, error in `--danger` with icon), Segmented control, Craft choice (樸素／精緻), Wall document (full record strip), Drop pill + full-page drop veil, Note line,
Drop zone, File row (name, type chip, size mono, progress rule, remove), Cost ledger (two-column,
mono numbers, totals rule), Stage track (5 stages with Moku), Drawer (discrepancy report), Toast
(bottom-left, auto-dismiss 5 s, `role=status`), Folder tree (HackMD-style sidebar), Record row,
Badge (`sage` 音檔已刪除 / `amber` 需確認 / `cobalt` 公開 / `ink` 未公開), Empty state (Moku + one
sentence + one action). Icons: authored 1.5 px-stroke SVG set in `src/components/icons.tsx`.

## 10. Generated record pages
Records produced by Claude follow their own embedded stylesheet (see
`worker/lib/generation/prompt.ts`) that shares this palette and fonts but is self-contained and
offline: inline CSS, inline SVG, data-URI images, system-font fallbacks. They carry no Inkspool chrome
apart from a one-line colophon「由 墨軸 Inkspool 排版」 that the user can remove.

## 11. The spatial layer (Phase 17, wall and borderless pass in Phase 19)

The printshop gains depth. One language on every page, defined in `src/styles/spatial.css`:

- **Space, not chrome.** Objects that are genuinely objects (a record, a cost card, the creation pill)
  float on `--depth-1` / `--depth-2` paper shadows; everything else is hairlines and air. No cards
  inside cards, no option walls.
- **The wall is the hero.** The home page is one pill 「放進錄音或簡報，開始整理」 and the four showcase
  records as whole, unbroken documents drifting upward behind top and bottom fade masks. Each record sits
  in exactly one column, so nothing is ever on screen twice: three columns from 900px (Naval · 小Lin說 +
  愛瑞克 · 楊士毅), two below (Naval + 愛瑞克 · 小Lin說 + 楊士毅), each loop 98–110 s from its own offset.
  Hover, focus or touch eases a column to a stop; a click anywhere on a document opens it. Reduced
  motion: the same columns, still. Pricing, how it works and the FAQ sit below in one 680px column.
- **Lines are the last resort.** No hairline under the header, above the footer, around the cost column
  or between disclosures on the home page and in the Studio. Choices are surface tone plus a vermilion
  dot or radio; only the note line keeps its underline, because it is a field.
- **Spring choreography.** `motion/react` springs (stiffness ≈170–260, damping ≈24–28) for
  presence (drop veil, disclosure) and entrances; CSS `--spring-out` for hover/press micro-motion
  (buttons scale to .98 on press). Animation features load lazily (`LazyMotion` + `m.*`).
  `prefers-reduced-motion`: no spring, a static wall, no hover lift.
- **Mind-reading Studio.** After a drop: a borderless file list, one optional instruction line
  「有什麼想特別留意的？（選填）」, the 樸素／精緻 choice, the TWD quote and one primary button.
  Transcript-only and the AI pack hide behind one small link 「只要逐字稿或素材包？」. Genre, language,
  depth, diagrams, slide use, audio enhancement and Soniox terms (from slide text and file names) are
  inferred.
- **Showcase records** live at `/showcase/<slug>/` as static, sandboxed files with a floating pill
  (← 墨軸 · 原始影片 · 做一份自己的 →). Each keeps its own art direction; the wall's cards are
  full-length strips of the records themselves (`scripts/showcase-strips.mjs`).
- **Legal pages and footer** keep the Phase 16 calm two-column footer and the three NewebPay
  disclosures (TWD pricing, support contact and hours, refund policy) in plain sight.
