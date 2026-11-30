# Moku v2: mascot redesign notes

## What happened to the ChatGPT step

Phase 7 §2 asked for the mascot concept to be generated with ChatGPT through Claude in Chrome. The
session that ran Phase 7 had **no browser-control tools** (no Claude in Chrome or computer use), so it
could not open ChatGPT. Rather than skip the redesign, Moku v2 was drawn by hand as code, following the
spec in `docs/DESIGN_OVERHAUL_NOTES.md` §4. No ChatGPT output exists in this folder.

To run the ChatGPT pass later, paste the prompt below into ChatGPT (image generation), save the
reference images here as `concept-*.png`, then adjust `src/components/mascot/Moku.tsx` to match. The
React component stays the single source of truth for every exported asset.

> A cute mascot for a Taiwanese note-taking app, flat riso-print style, no outlines. A round soft
> bean-shaped creature in warm sumi black (#2A2622) with small round ears (pink-cream inner), a big
> cream face patch like a Malayan tapir's saddle, two small solid black dot eyes set low and wide with
> a white catch-light, a short rounded nub snout, soft vermilion blush, a vermilion (#D94B2B) scarf
> with one short wavy tail, and tiny nub arms holding a cream cassette tape with two black dots.
> A slight cobalt (#2554C7) misregistration offset behind the silhouette. Cream paper background
> (#FAF7F2). Six poses on one sheet: idle, listening with headphones and happy closed eyes,
> typesetting with a brass composing stick, ready holding up a printed sheet with a green check stamp,
> celebrating with both arms up and confetti dots, error with a spilled loop of tape and worried brows.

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
