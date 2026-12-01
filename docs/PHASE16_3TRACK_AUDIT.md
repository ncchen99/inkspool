# Phase 16 — three-track audit (performance · security · token cost)

Three read-only audit subagents (2026-12-02) reviewed the code after Phases 9–15; the fixes below were
implemented and tested in this phase. "Measured" numbers come from local benchmarks / builds;
"estimated" numbers are from token counting against the measured Naval v2 run (68-minute podcast,
8 photos: blueprint 45.7k in / 16.0k out, Hydrogen 48.7k / 17.1k, design 49.9k / 48.8k, US$2.12).

## Track 1 — Performance

| Item | Before | After | How |
|---|---|---|---|
| `assignBlockIds`, 300 KB article (every job + every editor save) | 388 ms (O(n²)) | **3.7 ms** (measured) | one linear pass with an array join |
| `bytesToBase64`, 2 MB photo (preview view, Claude images, downloads) | 28 ms | **0.21 ms** (measured) | `Buffer` (nodejs_compat) instead of `fromCharCode`+`btoa` |
| Unpaid `/r/:id/view` with 10×2 MB photos | ≈ 280 ms CPU | ≈ 3 ms of encoding (estimated from the above) | same |
| Worker `index.js` (parsed on every cold start) | 1,894 KB / 443 KB gzip | **773 KB / 230 KB gzip** (measured) | Anthropic SDK loaded lazily on first Claude call |
| D1 reads, paid `/r/:id/view` | 3 | **2** | reuse the record row already loaded |
| Claude image fetch | 1 R2 round trip per image, serial | batches of 6 in parallel | `imagesForClaude` |
| Empty standalone record | 14,116 B | **12,459 B** (measured) | only the record's own mood preset is shipped |
| `og-default.png` | 179 KB | **81 KB** (measured, visually identical) | 256-colour quantized PNG |

Documented, not changed this phase: paywall middleware + route read the record twice (M1, one extra
indexed read on gated routes); Studio PATCH → quote is ~11 D1 queries per settings change (M3); `GET
/api/jobs` is N+1 but unused by the SPA (M4); `/r/:id/print` buffers the record (M6); Google Fonts link
is render-blocking in records (L1); upload-progress re-renders (L3). Client entry chunk 288 KB / 89 KB
gzip and lazy legal pages were confirmed fine.

## Track 2 — Security (`npm audit`: 0 vulnerabilities; no Critical)

| Sev | Finding | Fix | Regression test |
|---|---|---|---|
| **High** | A preview could be unlocked for NT$0 from the wallet between record insert and settle (`final_cost_micros` NULL → debit of 0) | unlock requires a completed job with a positive final cost; 409 `preview_not_ready`; same guard in `unlockPreviewRecord` | `paywall.test.ts` "cannot be unlocked before it is settled" |
| Medium | Paying twice for one preview (two tabs, or wallet + card) silently kept the second payment | second payment credited back in full, idempotent per payment (`unlock-dup:<payment>`) | `newebpay.test.ts` "paying a second time…" |
| Medium | A late NewebPay SUCCESS after we expired / failed the payment (e.g. ATM paid days later) was dropped as "duplicate" | accept `pending/expired/failed → paid`; fulfilment refunds if the job moved on | `newebpay.test.ts` "late SUCCESS…" |
| Medium | Payment marked paid, then fulfilment crashed → every retry said "duplicate" | `paidButUnfulfilled` re-runs fulfilment where it is idempotent or provably not done (NewebPay + Stripe) | covered by the idempotency suites |
| Low | Two parallel preview starts from two networks → two free previews | preview claimed with one conditional `UPDATE … NOT EXISTS` | `paywall.test.ts` "two parallel preview starts…" |
| Low | Signed non-JSON `Result` → 500 | parse inside the try → `bad_payload` | `newebpay.test.ts` unit |
| Low | Unlimited payment rows from `/unlock` | rate limit per owner | — |
| Info | TOC double-escaped entities; preview could be cut inside one huge tag | decode before escaping; fall back to the title block | `standalone.test.ts`, `security-r2.test.ts` |

Confirmed sound: paywall routing (encoded / trailing-slash / HEAD variants all gated or 404), NewebPay
signature (constant-time TradeSha, MerchantID and exact-amount checks, no open redirects, mock routes
off in production), CSP on every HTML surface, sanitizer (SVG `<style>`, `javascript:`), IDOR on all
owner routes, email allowlist and OTP limits, provider keys never in URLs or user-facing errors.

## Track 3 — Token cost (same output quality)

Main finding: on the design stage ~29k of the 48.8k output tokens are adaptive thinking (effort high);
the visible design output is ~20k (article 18.4k + CSS 1.25k). The quality-neutral fixes are small but
real; the big levers need an A/B run before shipping.

| Change (shipped) | Saving per 1-hour recording (estimated) |
|---|---|
| Lean design system prompt for the three-stage path (drops "what you receive / how to read / speaker map / genre & structure / density"; ≈5.6k → ≈3.4k tokens; full prompt kept for Claude-only & fallback) | −2.2k input ≈ −US$0.009 (system prompt also stays cache-shared across jobs) |
| Designer no longer writes its own TOC (the record had two) nor restates base CSS (kicker, h3, figure, blockquote, tldr, tables) | −≈1.2k output ≈ −US$0.024 |
| Retry resume: a retried `generate` step reuses the saved blueprint and prose (with their usage) instead of re-running them | −≈US$0.69 per design retry (Inkspool's own cost) |
| Studio photos resized to 1280 px long edge (was 1600; vision ≈ w×h/750) | 4:3 photo 2,560 → 1,638 tokens: −0.9k per photo, 8 photos ≈ −US$0.03 |
| AI reviser: transcript cache block `ttl: "1h"` (edit sessions have >5-min gaps) | a revision after a 5–60 min gap reads the transcript at 0.05× instead of re-writing it at 1.25× (≈ −US$0.16 on a Naval-size transcript) |
| Prompt caching otherwise: system prompts already cached (`cache_control: ephemeral`) and shared across jobs; per-job transcript breakpoints don't pay (different system prefixes per stage, generation outlives the 5-min TTL) | — |

Per 1-hour recording (Naval-shaped): model spend ≈ US$1.875 → ≈ US$1.81 on a clean run (−3–4%),
plus ≈ US$0.69 avoided on every design retry. `shared/pricing.ts` image estimate raised to 1,700
tokens (was 1,600, below a real 1600×1200 photo).

Not shipped (need an A/B run first): design at effort medium on the three-stage path (est. −US$0.20–0.30),
server-rendering the writer's Markdown and having Claude return block operations instead of retyping
prose (est. −US$0.27 output), a separate 1024 px vision copy alongside the 1600 px display photo
(needs an upload "role" column), dropping the second transcript from the blueprint input.
