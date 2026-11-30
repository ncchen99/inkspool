# Inkspool（墨軸）Design Overhaul Notes

> Phase 7, section 1–3 deliverable. Source: 20 screenshots in `/tmp/ink-review/` (light/dark × 1440/375 ×
> home, workspace, job, record, library), `docs/BRAND_AND_DESIGN.md`, `PRODUCT.md`,
> `docs/PHASE7_REDESIGN_AND_AUDIT_SPEC.md`. Severity: **P0** blocks ship, **P1** fix in this phase,
> **P2** polish.

## 1. Critique

### Summary
The token layer is good (paper, ink, two spot colours, hairline rules, honest receipts). What makes it
read as a developer prototype is everything above the tokens: the landing page explains instead of
showing, the operate screens expose engine internals (vendor names, token counts, four-decimal prices),
every surface uses the same three tricks (crop marks, dashed boxes, big serif headline), and the
mascot is unsettling. Nothing on the home page shows what the finished record looks like, which is the
whole product.

### Global

| Sev | Issue |
|---|---|
| P0 | Hero headline ends with 。(「…精美紀錄。」). Violates the zero-heading-period rule. |
| P0 | The mascot reads as creepy (see "Why Moku is uncanny" below). It appears on home, workspace and job. |
| P1 | Noto Serif TC 600 at 72 px looks like a newspaper notice or a government form, not a printshop. It is the most common CJK serif on the web, so it adds zero identity. |
| P1 | Crop-mark crosshairs appear 2–3 times per screen (drop zone, selected mode card, receipt). On rounded boxes they float off the corners and look misaligned. Keep them for one object per screen, or drop them. |
| P1 | Vendor/engine names on the primary path: Soniox, Gemini 2.5 Flash, Claude, `claude-opus-5-5`, "tokens". The brand doc already forbids this; receipts should hide them behind a disclosure. |
| P1 | Copy ends nearly every fragment with 。, including one-word list items and labels, which makes the UI feel like a form letter. |
| P1 | Pill segmented control (檢視/編輯) with a solid black thumb is the only pill and the only solid-black element in the app; it breaks the "never pill" rule and steals focus from the real primary action. |
| P2 | Mobile nav drops 墨軸 from the wordmark; no language switch anywhere; theme toggle is an unlabeled icon. |
| P2 | Disclosure triangles are inconsistent: chevrons (›) in the studio, native ▶ in job "處理紀錄". |

### Why Moku is uncanny
- **Concentric-ring eyes with a three-hole hub** read as hypnosis spirals, shooting targets or welding
  goggles. There is no solid pupil and no catch-light, so the face has no gaze; viewers read that as
  "dead eyes".
- **The tape strip across the brow** joins the eyes into a mask/goggle shape. Combined with the pale
  drooping snout on a black head, the face reads as a **gas-mask respirator**.
- **Dark mode inverts the head to pale cream** with dark ring eyes, which reads as a skull or ghost
  (dark-desktop-home, dark-mobile-job).
- **Stiff pose**: arms crossed holding a brass block, scarf wrapped like a bandage. No softness, no
  asymmetry, no expression.
- At 64–88 px the reel detail turns into visual noise; the eyes are the only thing you can see.

### Home (`/`)

| Sev | Issue |
|---|---|
| P0 | No picture of the output. A first-time visitor sees a headline, a paragraph, a drop zone and two text sections. The 3-second promise ("錄音 + 簡報 → 排版 → 分享") is never visualised. |
| P0 | The 01/02/03/04 numbered strip is on the brand's own "What we refuse" list, and it talks about engines (雙引擎轉錄, Soniox, Gemini, Claude) instead of outcomes. |
| P1 | Subhead packs five claims into one sentence (不用註冊、選版型、雙引擎、離線、隨用隨付、刪除). Cut to one line. |
| P1 | File-format list (MP3、M4A、WAV、OGG、WEBM、FLAC、PDF、PPTX…) is the second-largest text block in the drop zone. Replace with 「錄音、簡報、照片都可以」 and put formats in a hint/tooltip. |
| P1 | 「四個承諾」 is a 2-column layout with a giant empty left column; the bold labels (「先報上限，跑完只收實際金額」) are full sentences. Collapse into a 4-chip trust strip. |
| P2 | Drop zone dashed border nearly vanishes in dark mode; the button label in dark mode is charcoal on luminous vermilion and is the loudest thing on screen. |

### Workspace (studio after files are dropped)

| Sev | Issue |
|---|---|
| P1 | The page never switches from Persuade to Operate: the 2-line hero and subhead stay at full size and push the files, mode choice and price ~360 px down. Collapse the hero once a file is added. |
| P1 | Cost card shows `約 9.0k 輸入 + 30k 輸出 tokens（上限 56k）`, `US$0.0001`, and engine names. Primary view should be two numbers: 預估 US$0.74 · 最多 US$1.26（約 NT$40）, with the itemised ledger behind 「明細」. |
| P1 | Mode cards are three equal text blocks (4 lines each); the selected state is a shadow plus crop marks, the 推薦 badge is tiny. Give each card a small thumbnail of the output type and a one-line description. |
| P1 | Mobile page is ~2,550 px tall and the pay button sits at the very bottom. Add a sticky bottom bar with price + 「付款並開始」. |
| P2 | Blank ~80 px gap under 「活動資訊（選填，填了會更準）」 before the next rule. |
| P2 | File row: the `oo` reel glyph is cryptic; "m（人聲增強）.wav" reads like a file name, not a status. Show 「已降噪」 as the chip and keep the real filename. |

### Job progress (`/jobs/:id`)

| Sev | Issue |
|---|---|
| P1 | The finished state is the best screen (clear 「記錄排好了」 + one CTA), but the right column is a full itemised receipt with raw model IDs. Lead with 實際費用 US$0.22（約 NT$7）; ledger behind a disclosure. |
| P2 | The deletion timestamp appears three times (sage card, stage list, receipt context). Keep it in the sage card. |
| P2 | Six identical green check rows read as a generic stepper. When done, collapse the stage list into one line 「6 個步驟都完成」 with an expand. |

### Record viewer (`/records/:id`)

| Sev | Issue |
|---|---|
| P0 | Mobile: the toolbar (開始對話、版本紀錄、下載、分享、更多、檢視/編輯) wraps into three rows plus two badge rows; the document starts ~420 px down. |
| P1 | Seven controls of equal visual weight, no primary. Make 分享 primary, 下載 secondary, everything else in 「更多」; on mobile, a bottom action bar. |
| P1 | Title is shown twice (sticky header + document h1 directly below). Show the header title only after the h1 scrolls out. |
| P1 | Document h1 breaks mid-word: 「網站搬／家」. Needs phrase-aware wrapping (see Typography). |
| P2 | Badge 「原始音檔已刪除・2026年11月30日 凌晨3:04」 is too long for a chip; use 「音檔已刪除」 + timestamp in tooltip. Orphan `v1` text next to it. 「5 處需要確認」 vs library 「5 處待確認」: pick one. |
| P2 | Dark mode: Noto Sans TC 400 body looks heavy on charcoal. Use a variable font and drop to ~370 in dark. |
| Note | The TL;DR columns contain raw quotes (「我同意。」「沒問題。」). This is mock output, but the real prompt must produce summaries, not quotes. Flag for the PM audit. |

### Library (`/library`)

| Sev | Issue |
|---|---|
| P1 | Records are text rows with a generic document icon. Records are the product; show them as paper objects (a mini cover: title set in the display face, accent colour band, date). |
| P1 | Mobile: the folder sidebar and the local-storage notice stack above the list, pushing records below the fold. Use a folder dropdown and a one-line dismissible notice. |
| P2 | 「資料夾」 section with no folders shows no empty state or hint. |

## 2. References

URLs checked live (HTTP 200) on 2026-11-30. WebFetch only returns page text, so the visual notes below
come from prior familiarity with these sites. Check them in a browser before relying on details.

| Site | Transferable ideas |
|---|---|
| **Granola** · https://www.granola.ai/ | (1) The hero is the real product mid-workflow: a note with a 「Transcribing」 state, a 「Generate notes」 button and a My notes / Enhanced toggle. Hero copy is 7 words. (2) Different colours show where text came from (user vs AI). Inkspool can mark grounded quotes vs synthesis the same way in the record. |
| **Stripe Press** · https://stripe.press/ | (1) Each book is a physical object with its own cover colour, spine and typographic cover. Apply this to the library: every record gets a cover. (2) Restraint: one serif, lots of air, motion only on the object. |
| **Playdate (Panic)** · https://play.date/ | (1) One signature colour plus hand-made illustration gives a lot of personality without clutter. (2) One tactile toy interaction (the crank). Inkspool's equivalent is dragging the tape reel to scrub the hero animation. |
| **Things 3** · https://culturedcode.com/things/ | (1) Each feature is one short line plus a tiny looping clip of real UI instead of a paragraph. Use this for the collapsed 「怎麼運作」 strip. (2) Calm, even whitespace; nothing competes with the primary object. |
| **iA Writer** · https://ia.net/writer | (1) Type does the hierarchy, with almost no boxes. (2) Product copy is short and argued. Inkspool's operate screens should drop card chrome and lean on rules and type. |
| **報導者 The Reporter** · https://www.twreporter.org/ | (1) A zh-TW long-form reading benchmark: generous line-height, constrained measure, strong serif headlines, pull quotes. Use it to tune the record viewer and generated records. (2) Chapter navigation that stays out of the way on mobile. |
| **justfont** · https://justfont.com/ | (1) Taiwanese foundry: CJK display type set very large with confident negative space. A type specimen can itself be the hero. (2) Shows that CJK headings need their own tracking/leading values, not the Latin ones. |
| **Kinopio** · https://kinopio.club/ | (1) Warmth through microcopy and small hand-made touches (cursor states, playful empty states). (2) Cards with soft tactile shadows that feel like paper on a desk. |
| **mmm.page** · https://mmm.page/ | (1) Sticker/collage objects with slight rotation feel hand-placed. Uploaded file chips could become paper slips at −1° to 1.5°. (2) Imperfection as a brand signal, used on objects only, never on text. |

## 3. Typography decision

### Verified packages (`npm view`, 2026-11-30)

| Package | Version | Licence | Weights | unicode-range slices |
|---|---|---|---|---|
| `@fontsource/lxgw-wenkai-tc` | 5.3.1 | OFL-1.1 | 300 / 400 / 700 | 116 per weight (~45–60 KB each) |
| `@fontsource-variable/noto-sans-tc` | 5.3.1 | OFL-1.1 | wght 100–900 | 108 |
| `@fontsource-variable/fraunces` | 5.3.0 | OFL-1.1 | wght, opsz, SOFT, WONK (`full.css`) | latin/latin-ext |
| `@fontsource-variable/inter` | already installed | OFL-1.1 | wght | latin |
| `@fontsource-variable/jetbrains-mono` | already installed | OFL-1.1 | wght | latin |

Also on Google Fonts with unicode-range slicing (checked css2 API): LXGW WenKai TC (230 ranges for
400+700), Iansui, Huninn, Noto Serif TC.

### Candidates evaluated

| Font | Verdict |
|---|---|
| **LXGW WenKai TC 霞鶩文楷 TC** | **Chosen for display.** Warm kai-style strokes with Taiwan-standard glyph forms; reads as a hand-set print, not a government serif. Has a real 700. Too informal for dense UI at 14 px, so headings, pull quotes and mascot captions only. |
| Iansui 芫荽 | Lovely and friendly, but ships only 400, so headings have no weight. Close cousin of WenKai (both Klee One lineage), so it adds nothing as a pair. |
| Noto Serif TC | Current choice. Refined but generic, and heavy at display sizes. Keep as a fallback only. |
| GenRyuMin 源樣明體 | Beautiful Ming, but not on Google Fonts or @fontsource; self-slicing ~20 MB of OTF is not worth it. |
| Chiron Sung HK | `@fontsource/chiron-sung-hk` returns 404. Also uses Hong Kong glyph forms, which Taiwanese readers notice. Rejected. |
| Huninn 粉圓 | Rounded and cute; too childish for headings. OK for one-off mascot speech bubbles, not needed. |
| **Noto Sans TC (variable)** | **Chosen for body/UI.** Best-hinted TC sans at 14–16 px. The variable axis allows 370 in dark mode and 550 for labels without shipping extra static weights. |
| Latin: **Fraunces** | **Chosen Latin display.** The SOFT axis rounds terminals to match kai brush ends; opsz keeps it crisp at 20 px and theatrical at 64 px. Newsreader is fine but too newspaper next to WenKai. |
| Latin: **Inter** | **Kept for UI.** Tabular figures, excellent at 13–15 px, already installed. The generic feel came from layout, not Inter. |

### CSS

```css
/* fonts.css: critical, Latin only, small */
@import "@fontsource-variable/fraunces/full.css";
@import "@fontsource-variable/inter/index.css";
@import "@fontsource-variable/jetbrains-mono/index.css";

/* fonts-cjk.css: loaded async (see strategy) */
@import "@fontsource/lxgw-wenkai-tc/400.css";
@import "@fontsource/lxgw-wenkai-tc/700.css";
@import "@fontsource-variable/noto-sans-tc/wght.css";

:root {
  --font-display: "Fraunces Variable", "LXGW WenKai TC", "Noto Serif TC",
                  "PingFang TC", "Microsoft JhengHei", serif;
  --font-ui:      "Inter Variable", "Noto Sans TC Variable", "PingFang TC",
                  "Microsoft JhengHei", system-ui, sans-serif;
  --font-hand:    "LXGW WenKai TC", "PingFang TC", serif;   /* quotes, empty states, Moku captions */
  --font-mono:    "JetBrains Mono Variable", ui-monospace, "SFMono-Regular", monospace;
}

h1, h2, h3, .display {
  font-family: var(--font-display);
  font-weight: 700;                          /* WenKai ships 700; Fraunces is variable, any value works */
  font-variation-settings: "SOFT" 80, "WONK" 0;
  line-height: 1.3;
  text-wrap: balance;
}
:lang(zh-Hant) h1, :lang(zh-Hant) h2 { letter-spacing: 0.02em; }  /* kai needs a touch of air */
:lang(zh-Hant) body { line-height: 1.75; text-spacing-trim: trim-start; text-autospace: normal; }
:root[data-theme="dark"] body { font-weight: 370; }
```

Phrase-aware heading wrap (fixes 「網站搬／家」): split h1/h2 text with
`Intl.Segmenter("zh-Hant", { granularity: "word" })` and wrap each segment in
`<span style="display:inline-block">`. `word-break: auto-phrase` only works for Japanese today.

### Loading strategy
1. **Critical (render-blocking, ~90 KB):** Fraunces + Inter + JetBrains Mono Latin. `<link rel="preload">`
   the Fraunces and Inter Latin woff2 files.
2. **CJK async:** load `fonts-cjk.css` without blocking first paint (e.g. `media="print" onload="this.media='all'"`
   or a dynamic import after hydration). fontsource uses `font-display: swap`, and the browser fetches
   only the slices whose unicode-range matches glyphs on the page (typically 6–15 slices).
3. **Hero headline:** at build time, find which 1–2 WenKai 700 slice files contain the hero h1
   characters and preload only those, so the headline swaps within the first second.
4. **Fallback metrics:** PingFang TC and Microsoft JhengHei sit close enough to Noto Sans TC that body
   swap is barely visible. Display swap is visible, so keep hero motion off until `document.fonts.ready`
   or 800 ms.
5. **Generated offline records:** do not embed full webfonts. Use the system stack for body; optionally
   embed a `pyftsubset` of WenKai 700 limited to the record's title glyphs (~20–40 KB base64). Check the
   font's OFL Reserved Font Name clause before shipping a renamed subset.

## 4. Mascot spec: Moku v2

Goal: a round, soft, low-detail creature that is cute at 24 px and at 240 px. Keep a light tapir
lineage (round ears, a short nub snout, the Malayan tapir's cream "saddle" turned into a face patch)
and move the audio/printshop charm into **props**, never into the eyes.

### Base drawing (160 × 160 grid, flat riso fills, no outline strokes)

| Part | Spec |
|---|---|
| Body/head (one bean shape) | Ellipse centre (80, 94), rx 52, ry 48, fill warm sumi `#2A2622`. Bottom flattened slightly so it sits. |
| Ears | Circles r 10 at (46, 52) and (114, 52), same fill; inner circle r 5 `#E9B9A6` (soft pink-cream). |
| Face patch ("saddle") | Ellipse centre (80, 100), rx 38, ry 30, fill `#FAF7F2`. |
| Eyes | **Solid** circles r 6 `#171614` at (66, 96) and (94, 96), set low and wide. Catch-light: white circle r 2 at (+2, −2). No rings, no hubs, no lashes. |
| Snout | Rounded rect 20 × 12, r 6, centred (80, 109), fill `#2A2622`, one 1.5 px cream highlight top-left. No mouth in idle. |
| Blush | Ellipses 9 × 5 at (54, 109) and (106, 109), `#D94B2B` at 35 % opacity. |
| Arms | Two nub circles r 7 at (42, 118) and (118, 118), body fill. |
| Scarf | Vermilion `#D94B2B` band across y 124–132 following the body curve, one short tail to the right with a slight wave. |
| Prop slot | Held at chest (80, 128): default prop is a tiny cassette, 26 × 16 cream rounded rect with two **solid** ink dots r 3 as reels and a vermilion label strip. |
| Misregistration | Cobalt `#2554C7` copy of the body silhouette only, offset (+1.5, +1.5), 50 % opacity, `mix-blend-mode: multiply`. Omit below 48 px. |
| Dark mode | **Do not invert.** Keep the sumi body and add a 2 px `#F4EFE6` sticker outline around the silhouette. |
| Favicon / ≤ 40 px | Head only: body ellipse, ears, face patch, two dot eyes with catch-lights, snout. No scarf, no prop. |

### States (small pose/prop changes only)

| State | Change | Motion (reduced-motion: static pose, no loop) |
|---|---|---|
| `idle` | Holds cassette. | Blink every 5–7 s (eyes scale-y to 0.15 for 120 ms). |
| `listening` | Small headphones over the ears (sumi band, vermilion cups). Eyes become happy closed arcs (^ ^). Cassette dots turn. | Three sound dots bob beside the right ear, 1.2 s loop; reel dots rotate. |
| `typesetting` | Holds a brass composing stick (`#B8893A`). Catch-lights shift down-left so Moku looks at the work. | Three cream type bars slide into the stick one by one, 240 ms stagger. |
| `ready` | Holds up a folded cream sheet with a vermilion header bar; small sage check stamp on the sheet. Tiny smile (6 px arc) below the snout. | Sheet lifts 4 px, stamp scales 1.15 → 1 in 160 ms. Once. |
| `celebrating` | Both arms up, eyes ^ ^, small open mouth. | One 8 px hop plus four riso dots (vermilion, cobalt, amber, sage) bursting outward. Once, never looping. |
| `error` | Cassette tape spills in a loose loop; two short worried brow strokes above the eyes (eyes stay round dots); small cobalt sweat drop. Head tilted 6°. | Tilt eases in over 240 ms, then still. No tears, no X eyes, nothing comic about money. |

Delivery: one `<svg viewBox="0 0 160 160">` with named groups (`#body`, `#face`, `#eyes`, `#prop-*`,
`#fx-*`) so `Moku.tsx` toggles groups per state rather than swapping whole files. Target < 6 KB per
state, gzipped.

## 5. Hero story spec

**Message in 3 s:** 錄音 + 簡報／照片 → 自動整理排版 → 精美可分享的 HTML 紀錄

### Layout
- **Desktop (≥ 960 px):** left column holds the headline (one line, no period, e.g. 「把錄音排成一份好讀的紀錄」),
  a one-line subhead and the drop zone. Right column (≈ 520 × 360) holds the animated SVG.
- **Mobile (375 px):** headline, then a compact 3-panel strip of the animation (≈ 343 × 150), then the
  drop zone, which must stay above the fold on a 667 px-tall screen.

### Frames (one SVG, CSS/WAAPI, no Lottie, < 25 KB)

| Time | Frame |
|---|---|
| 0.0–0.6 s | **Inputs land.** From the left, three paper slips settle with slight rotation: an audio slip (`讀書會.m4a` with a 12-bar waveform and `2:14:08` in mono), a slide thumbnail, a photo thumbnail. 80 ms stagger, ease-out. |
| 0.6–1.6 s | **Spooling.** Slips slide into a central tape reel / print roller (solid shapes, no concentric rings). Waveform bars morph into horizontal type lines; slide and photo shrink into figure frames. Roller rotates 1 turn. |
| 1.6–2.6 s | **The page prints.** A cream page emerges to the right, top-down like paper leaving a press: title bar in display face, three TL;DR lines, one chapter with the slide as a figure, two sage 「決定」 chips, one amber 「需確認」 mark. |
| 2.6–3.0 s | **Share.** The page lifts (shadow deepens), and a link chip `inkspool.app/s/…` plus an 「離線 HTML」 stamp drop in (stamp 1.15 → 1, 160 ms). Animation stops on this frame. |

Under the visual, three captions aligned to the zones: 「丟進錄音和簡報」 →
「自動整理排版」 → 「一份能分享的紀錄」.

### Rules
- Plays **once** when ≥ 50 % in view, after fonts are ready. A small 「再播一次」 text button replays it.
  Optional toy: dragging the reel scrubs the timeline.
- `prefers-reduced-motion: reduce`: render the final state as a static triptych (inputs → reel → page)
  with arrows; no transforms, no morphing.
- All text inside the SVG is real `<text>` with `lang`, so i18n swaps it; `role="img"` plus an
  `aria-label` that states the three steps.
- The final frame is a credible miniature of a real record, using the record stylesheet's colours.

### What to collapse below the hero
| Current section | New treatment |
|---|---|
| 01–04 engine strip | Remove. Replace with a 「怎麼運作」 disclosure: 3 rows, each one line plus a tiny looping UI clip (Things-style). No vendor names. |
| 「四個承諾」 | One-line trust strip of 4 chips: 離線 HTML · 用多少付多少 · 先報上限 · 錄音不留. Each chip opens a one-sentence popover. |
| Pricing detail | A 「看一張收據範例」 link that opens a sample receipt drawer. |
| FAQ | `<details>` list, 5 questions max, at the bottom. |
| Example output | Add one 「看範例紀錄」 link next to the drop zone, opening a real hosted sample. |

## 6. Redesign checklist

- [ ] P0 Remove trailing 。/. from every heading (hero first); add the `tests/unit/i18n.test.ts` guard
- [ ] P0 Replace Moku with v2 (section 4) in all six states, dark-mode sticker outline, new favicon and icons
- [ ] P0 Build the hero story SVG with a reduced-motion static triptych (section 5)
- [ ] P0 Delete the 01–04 numbered strip; move "how it works" into a disclosure with no vendor names
- [ ] P0 Record viewer mobile: single-row header, bottom action bar (分享 primary, 下載, 更多)
- [ ] P1 Swap fonts: LXGW WenKai TC 400/700 + Fraunces (display), Noto Sans TC Variable + Inter (UI); async CJK loading, preload hero slices
- [ ] P1 Phrase-aware heading wrap via `Intl.Segmenter` for all CJK h1/h2
- [ ] P1 Studio collapses the hero into a compact header once the first file is added
- [ ] P1 Cost card: two numbers (預估 / 最多 + NT$) by default; engines, tokens and 4-decimal prices behind 「明細」
- [ ] P1 Mode cards with output thumbnails, one-line descriptions, a clearer selected state (vermilion rule + check)
- [ ] P1 Sticky mobile pay bar on the studio
- [ ] P1 Limit crop marks to one object per screen (the receipt); remove them from the drop zone and mode cards
- [ ] P1 Replace the pill 檢視/編輯 toggle with a squared segmented control (`--r-1`), not solid black
- [ ] P1 Record header: one primary action, title appears only after the document h1 scrolls away, short badges with tooltips
- [ ] P1 Library records as paper covers (display-face title, accent band, date); mobile folder dropdown
- [ ] P1 Trim copy: one-line subhead, 「錄音、簡報、照片都可以」 instead of format lists, no 。 on labels and list fragments
- [ ] P1 Add 繁中 / EN switch to the nav; keep 墨軸 in the mobile wordmark
- [ ] P2 Dark mode: body weight 370, stronger drop-zone border, check vermilion button prominence
- [ ] P2 Unify disclosure icons (chevron everywhere); fix the gap under 「活動資訊」
- [ ] P2 Job page: deletion timestamp shown once; finished stage list collapses to one line
