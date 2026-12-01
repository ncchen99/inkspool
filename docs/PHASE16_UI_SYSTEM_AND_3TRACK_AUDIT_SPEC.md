# Inkspool（墨軸）— Phase 16: Legal/Pricing Copy Tightening, Design System Link & Footer Overhaul, and 3-Track Audit (Perf · Security · Token Savings)

> **PM Directive (2026-12-01 15:38)** — Polish the Design System & public pages, then run a rigorous 3-track subagent audit focused on Performance, Security, and Token/Cost Efficiency while maintaining identical output quality.

---

## 1. Copy Tightening (`/pricing`, `/privacy`, `/terms` & Mode Labels)
- Tighten `/pricing`, `/privacy`, and `/terms` prose in both `zh-TW` and `en`: remove verbose filler while keeping **100% of NewebPay's 3 required disclosures intact** (TWD pricing, support contact & hours, refund policy).
- Trim redundant marketing adjectives across UI copy (e.g., `精美圖文紀錄` → **`圖文紀錄`**, and similar redundant phrasing), keeping zero trailing periods on headings (`tests/unit/i18n.test.ts` must pass!).

---

## 2. Design System Audit & Hyperlink Styling Overhaul
- Audit `src/styles/{tokens,base,app,pages,editor}.css` and `worker/lib/generation/recordCss.ts` for any unfinished or raw browser-default styling:
  - **Hyperlinks (`a`)**: Replace harsh/default blue hyperlinks with a cohesive Inkspool editorial link token (`--link`, `--link-hover`, `--link-underline`): warm ink/subtle accent underline (`text-underline-offset: 3px`, `text-decoration-thickness: 1px`) transitioning smoothly on hover to `--action` vermilion, meeting WCAG AA contrast in both light and dark modes (never raw browser `#0000EE` blue!).
  - Check all other base elements (buttons, focus-visible rings, `<details>`, prose lists, tables, code tags) so the entire Design System feels 100% intentional and finished.

---

## 3. Clean, Minimal Global Footer Redesign (`src/components/Shell.tsx`)
- Redesign the global footer to be calm, airy, and uncluttered:
  - Desktop: crisp, balanced minimal layout (brand mark/name + `support@inkspool.app` / service hours quietly grouped on the left; clean horizontal policy links `收費標準 · 退款與條款 · 隱私權` on the right; single subtle hairline top border, generous padding).
  - Mobile (`375px`): tidy, scannable vertical rhythm with zero wrapping collisions or cramped density.
- Capture fresh screenshots (`docs/screenshots/home-zh.webp`, `pricing-zh.webp`, `mobile-home-zh.webp`) so the PM can visually verify links, `/pricing`, and the redesigned footer!

---

## 4. Three-Track Deep Audit via Dedicated Subagents (`docs/PHASE16_3TRACK_AUDIT.md`)
Spawn 3 focused subagents (or sequential deep audit passes) and implement every high-impact improvement with measurable before/after numbers:

1. **Track 1 — Performance**:
   - Audit Worker CPU/memory, D1 queries/indexes, R2 streaming, static/API caching headers, and frontend bundle/render performance. Fix any newly introduced regressions from Phases 9–15.
2. **Track 2 — Security**:
   - Re-audit all surfaces including Phases 9–15 additions: NewebPay production callback/signature/replay protection, pay-after-preview 402 paywall bypass checks, email allowlist bypasses, Gemini 4 error/secret redaction, CSP, inline editor/AI HTML sanitizer, IDOR, rate limits, `npm audit`. Fix every Medium/High/Critical issue with regression tests.
3. **Track 3 — Token & Cost Optimization (Same Quality, Lower Cost!)**:
   - Audit every token spent across Stage 1 (Claude Blueprint), Stage 2 (`gemini-4-hydrogen` / `gemini-4-neon`), Stage 3 (Claude Design), and AI Editor Revisions:
     - Maximize **Anthropic Prompt Caching (`cache_control: { type: "ephemeral" }`)** on large system prompts and shared context blocks across stages/retries.
     - Tighten redundant prompt boilerplate without weakening quality/honesty/readability rules.
     - Move any remaining deterministic HTML/CSS/wrapper scaffolding into server-side `standalone.ts` so Claude spends output tokens strictly on editorial content & bespoke SVG diagrams (never repeating boilerplate!).
     - Optimize image payload sizing sent to vision models (right-sized resolution for palette/caption inspection so vision input tokens stay lean!).
     - Document exact before/after token & USD cost savings per 1-hour recording in `docs/PHASE16_3TRACK_AUDIT.md` and keep `shared/pricing.ts` accurate!

---

## 5. Verification, Redeploy & Push
- Run full `npm run check` (Vitest + typecheck + lint + build) + Playwright E2E + git secret scan.
- Commit cleanly, update `PROGRESS.md`, redeploy live to `https://inkspool.app`, verify `/healthz`, `/pricing`, `/terms`, `/privacy`, and push `origin/main`!
