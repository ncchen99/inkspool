# Moku v3: mascot from a ChatGPT reference

## The ChatGPT reference (Phase 9 §6)

On 2026-11-30 the reference sheet `chatgpt-sheet-v1.png` (1536 × 1024) was generated in ChatGPT
through Claude in Chrome. **One image generation**, within the 1–2 budget. The prompt asked for one
3 × 2 character sheet in flat riso style, using the Inkspool palette (sumi #2A2622, cream #FAF7F2,
vermilion #D94B2B, with cobalt and sage accents) and the six product states. It explicitly ruled out an
open O-shaped mouth, creepy eyes and text. The result was cute and on-brief on the first try, so no
second generation was used.

`src/components/mascot/Moku.tsx` redraws that reference as flat SVG. Every exported asset still comes
from the component:

| From the reference | In the SVG |
|---|---|
| Standing little sumi-black bear/tapir with grey feet | Separate head and body shapes, grey oval feet |
| Round ears with pink inner | Ears r 13, inner #F2B8A8 |
| Wide cream face patch with a soft dip at the top | `FACE` path with a centre notch |
| Dot eyes with catch-light, button nose, small warm smile | Same, plus a mouth per state (never an O) |
| Vermilion scarf with a side tail | Scarf band and right tail |
| Props: cassette, headphones + amber sparks, composing stick, printed page with green check, confetti, film reel with spilled tape | One prop group per state |

Earlier versions: v2 and v2.1 were hand-drawn (when Chrome tools weren't available). v2.1 fixed v2's
snout, which read as an O mouth.

## The drawing

| Part | Decision |
|---|---|
| Silhouette | One bean (body and head together) on a 160 × 160 grid. Reads at 24 px. |
| Face | Cream "saddle" patch, solid dot eyes with one catch-light. v1's reel eyes looked mechanical and stared; dots read as friendly at every size. |
| Face (v2.1) | The v2 snout was a dark rounded rectangle under the eyes, which read as a hollow O mouth. v2.1 replaces it with a small button nose plus a mouth per state: a gentle smile (idle), a wider smile (ready), a soft slight smile (listening), a small focused curve (typesetting), an open D-smile with a tongue (celebrating) and a wobbly worried line (error). Props moved down onto the scarf so the cassette never reads as a second face. |
| Lineage | Round ears and a small nose keep the tapir. The audio and print-shop story moved into props (cassette, composing stick, printed sheet). |
| Colour | Sumi body, cream face, vermilion scarf and blush, cobalt misregistration plate. |
| Dark mode | Never inverted. A cream sticker edge appears around the silhouette instead. |

## States

| State | Pose and prop | Motion (none with reduced motion) |
|---|---|---|
| `idle` | Holds the cassette | Blinks about every 6 s |
| `listening` | Headphones, happy closed eyes | Cassette reels turn, three sound dots bob |
| `typesetting` | Brass composing stick, eyes look down at the work | Type bars drop in one by one |
| `ready` | Holds up a printed sheet with a sage check stamp, small smile | Sheet lifts, stamp lands, once |
| `celebrating` | Arms up, open smile | One hop plus four riso dots, once |
| `error` | Spilled tape loop, worried brows, cobalt sweat drop | Head tilts 6°, then stays still |

## Files

- Source: `src/components/mascot/Moku.tsx` and `moku.css`
- Exported states: `design/moku-<state>.svg` and `public/moku/<state>.svg` (`node scripts/export-moku.mjs`)
- Favicon (head only, with a sticker edge in dark tabs): `public/favicon.svg`
- Icon master: `design/icon-master.svg`, rendered to `public/icon-32.png`, `icon-192.png`,
  `icon-512.png` and `apple-touch-icon.png` by `node scripts/render-brand-assets.mjs`
- Default OG card: `design/og-default.html` → `public/og-default.png`
