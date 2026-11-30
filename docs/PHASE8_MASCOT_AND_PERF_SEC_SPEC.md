# Inkspool（墨軸）— Phase 8: Mascot Mouth Fix + Deep Performance & Security Overhaul

> **PM Directive** — User reviewed the live site and requested:
> 1. Fix Moku's awkward O-shaped mouth across all mascot states.
> 2. Run a comprehensive **Performance & Information Security Audit**, substantially improving **memory usage**, **processing speed**, and **reducing unnecessary data transfer**, then re-verify, redeploy to `https://inkspool.app`, and push to GitHub.

---

## 1. Mascot Mouth Fix (Moku v2.1)
- Replace the awkward O-shaped mouth across all 6 states (`idle`, `listening`, `typesetting`, `ready`, `celebrating`, `error`) with warm, genuinely cute, natural expressions:
  - `idle` / `ready`: gentle warm curved smile (no O-mouth).
  - `listening`: soft attentive slight smile.
  - `typesetting`: focused subtle straight/gentle curve.
  - `celebrating`: cheerful open-arc happy smile (crescent/D-smile, not a hollow O).
  - `error`: soft gentle worried curve.
- Regenerate `public/moku/*.svg`, `public/favicon.svg`, `public/icon-32/192/512.png`, `public/apple-touch-icon.png`, `public/og-default.png`, and refresh `docs/screenshots/` if the mascot appears in them. Visually inspect the rendered PNG/SVG to confirm it looks genuinely cute!

---

## 2. Comprehensive Performance Audit & Optimization (`docs/PERF_AND_SEC_AUDIT_R2.md`)
Spawn a dedicated **Performance Audit Subagent** (and **Security Audit Subagent**) to audit every layer and deliver measurable before/after improvements:

### 2.1 Memory Usage (Cloudflare Worker 128 MB ceiling & Browser RAM)
- **Worker**:
  - Audit `worker/lib/crossref/diff.ts` (Gotoh alignment): ensure long 2–3 hour transcripts (tens of thousands of tokens) cannot OOM the Worker (enforce banded/chunked/linear-space DP or bounded windowing + add a large-transcript benchmark/unit test).
  - Audit `worker/lib/assets/{pptx,pdf,images}.ts`, `worker/lib/pack/zip.ts`, and `worker/lib/records/store.ts`: eliminate redundant full-buffer copies, stream R2 objects directly where possible, enforce strict per-request memory ceilings.
- **Browser**:
  - Audit `src/lib/audioEnhance.ts`, `src/lib/audioEnhance.worker.ts`, and `shared/audioDsp.ts`: use zero-copy `Transferable` (`[buffer]`) between main thread and Web Worker, process Float32Array in-place where safe to halve peak RAM, and revoke object URLs / release buffers promptly.

### 2.2 Processing Speed
- Benchmark and optimize hot paths:
  - DSP conditioning speed on real audio (`10月16日 下午1-25.m4a`).
  - Cross-reference alignment speed on long transcripts.
  - Eliminate any D1 N+1 queries (batch queries in Library, Folders, Revisions, Billing Ledger, and verify proper D1 indexes via `EXPLAIN QUERY PLAN` or migration `0003_perf_indexes.sql` if needed).
  - Parallelize independent R2/D1 calls (`Promise.all`) in job status, record load, and hosting routes.

### 2.3 Reduce Unnecessary Data Transfer
- **Frontend Bundle & Code Splitting**:
  - Lazy-load heavy non-landing routes (`RecordEditor`, `Record`, `Library`, `Wallet`, `Login`) via `React.lazy` + `Suspense` so first-visit Studio loads minimal JS!
  - Record exact before/after gzipped initial JS & CSS sizes in `docs/PERF_AND_SEC_AUDIT_R2.md`.
- **API Payload & Caching Hygiene**:
  - Strip unnecessary heavy fields from list endpoints (`GET /api/records`, `GET /api/folders`, `GET /api/records/:id/revisions`).
  - Add proper `Cache-Control` / `ETag` (`304 Not Modified`) headers for immutable brand assets, fonts, OG images, and hosted `/s/:slug` pages.
  - Eliminate duplicate client fetches on mount/navigation (e.g. redundant `/api/me` or list refetches) and optimize SSE/polling intervals.
  - Ensure compression & minimal payload sizes for editor autosave diffs / revision lists.

---

## 3. Comprehensive Security Re-Audit
- Spawn a **Security Audit Subagent** to re-verify every attack surface:
  - IDOR checks across every authenticated/guest route (`jobs`, `uploads`, `records`, `revisions`, `chat`, `assets`, `folders`, `billing`, `republish`).
  - XSS & CSP audit on main app, `/r/:id/view`, `/r/:id/edit`, `/s/:slug` (inline editor sanitizer + AI revision HTML sanitizer + postMessage origin checks).
  - SSRF, path traversal, zip-bomb / XXE in PPTX/PDF/ZIP parsers, CSV formula injection, SQL injection in FTS5/LIKE search, rate-limiting bypasses, CSRF token binding, Stripe webhook signature + replay protection, secret redaction in logs/errors, and `npm audit`.
- Fix EVERY Medium/High/Critical finding and add regression tests for every fix.

---

## 4. Verification, Live Redeploy & GitHub Push
- Run full `npm run check` (Vitest unit + integration + Playwright E2E + typecheck + lint + build) and verify all tests pass.
- Commit cleanly with measurable before/after metrics in `docs/PERF_AND_SEC_AUDIT_R2.md` and updated `PROGRESS.md`.
- Redeploy live to `https://inkspool.app` (using `npx wrangler deploy` — preserving all existing Worker secrets!) and verify `https://inkspool.app/healthz` + live page headers.
- Push `main` to `https://github.com/ncchen99/inkspool` cleanly (confirming zero secrets in git).

---

## 5. Additional PM Items (Added 2026-11-30 09:03)
- **Cloudflare Web Analytics CSP Allowlist**:
  - Allow Cloudflare Web Analytics (`https://static.cloudflareinsights.com` in `script-src` and `https://cloudflareinsights.com` in `connect-src`) on the **main app CSP** (`public/_headers` and Worker app security headers) so `inkspool.app` has zero console CSP errors, while keeping hosted user `/s/:slug` and `/r/:id/*` sandboxes strictly isolated (no analytics/network allowed inside user-generated HTML sandboxes!).
- **MIT License**:
  - Add a standard `LICENSE` (MIT License, 2026) file at repo root, set `"license": "MIT"` in `package.json`, and ensure the `README.md` license badge reflects MIT.
