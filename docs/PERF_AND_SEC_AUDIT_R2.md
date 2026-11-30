# Performance & security audit, round 2 (Phase 8)

Date: 2026-11-30. Two dedicated audit subagents reviewed the code read-only: one for performance (with
benchmarks) and one for security (with probes). This file records what they found, what changed,
and the measured before/after numbers. Everything below is covered by tests.

Reproduce the benchmarks:

```bash
npx esbuild scripts/bench-r2.ts --bundle --platform=node --format=esm --outfile=/tmp/bench-r2/b.mjs && node --expose-gc /tmp/bench-r2/b.mjs
npx vite build --outDir /tmp/ink-final   # then gzip -9 the JS/CSS referenced by index.html
```

## Headline numbers

| Area | Before | After | Change |
|---|---|---|---|
| ZIP stream, consumer stalled after 1 chunk (200 MB entry) | 200 MB buffered | 5 MB buffered | −97.5% |
| Claude image payload held in the Worker (worst case) | 24 × 4.5 MB → ~144 MB base64 | ≤ 18 MB raw → ≤ 24 MB base64 | −83% |
| `GET /api/records/:id/prompt` on a pack | whole `pack.zip` in memory | one few-KB R2 object (old packs: streamed, stops at `PROMPT.md`) | O(pack) → O(1) |
| Browser speech conditioning, 10 min of audio | 541 ms, 293 MB peak buffers | 323 ms, 73 MB peak buffers | −40% time, −75% RAM |
| Browser decoded PCM for a 60 min stereo file | 1.38 GB (48 kHz) + 1.38 GB copies | 0.46 GB (16 kHz), copies removed | 90 min files fit again |
| Initial JS on first visit (gzip) | 114.7 KB | 87.0 KB + 8.9 KB dictionary | −16.5% |
| Initial CSS (gzip) | 14.5 KB | 13.3 KB | −8% |
| CJK font CSS fetched after first paint (gzip) | 148.5 KB (2 families, ~215 KB raw @font-face) | 104.0 KB (1 family) | −30% |
| D1 queries for one Library load (200 records) | up to 201 | 1 | N+1 removed |
| D1 queries per job SSE connection (10 min) | ~1,200 (over D1's per-invocation limit) | ~300 small reads + 3 per change | −75%, under the limit |
| Record detail page | 3 sequential queries, audit lookup scanned every `audio.deleted` row | 2 parallel queries on `idx_audit_target` | indexed |

Measured on Node 24 / M-series Mac (benchmarks) and the production Vite build.

## Performance changes

1. **ZIP backpressure** (`worker/lib/pack/zip.ts`). The writer was push-only: it read every entry as
   fast as it could while the R2 upload or the browser download drained slowly. It is now pull-driven
   with a 4 MB `ByteLengthQueuingStrategy`; the producer waits whenever the queue is full and stops on
   cancel. `putStreamMultipart` uses `subarray` instead of a 10 MB `slice` per part.
   Tests: `tests/unit/perf-r2.test.ts` (stalled consumer, valid archive end to end).
2. **Claude image budget** (`pipeline.ts`). Image sizes are checked with `head()` before any bytes are
   read; photos first, then slides, within 18 MB raw (max 4.5 MB each, 24 images). Test: `pickWithinBudget`.
3. **Prompt without the ZIP** (`records.ts`, `pipeline.ts`). `PROMPT.md` is stored beside the pack.
   For packs built earlier, `findInZip()` streams the archive and stops at the entry. Test: a 64 MB
   entry after `PROMPT.md` is never read.
4. **PDF text cap.** PDFs over 32 MB skip server-side text extraction (pdf.js would risk the 128 MB
   isolate). The browser has already attached the rendered page images, and the job log says so.
5. **Browser audio** (`src/lib/audioEnhance.ts`, worker, `shared/audioDsp.ts`). The browser decodes
   at 16 kHz (`AudioContext({ sampleRate: 16000 })`), so it resamples natively and the JS resampler is
   a no-op. The main thread mixes one mono buffer, drops the `AudioBuffer`, and transfers the buffer
   zero-copy. The worker runs the chain in place (`downmix(…, inPlace)`). The 90-minute limit, which
   the old 48 kHz estimate made unreachable past ~61 minutes, works again. The preview `<audio>`
   element is released on timeout. The real-recording E2E passes.
6. **Cross-reference** (`reconcile.ts`). Secondary segments longer than 400 units are split with
   interpolated times. Before, a 40k-unit monologue was silently truncated to its first 1,400 units
   while coverage still read 100% (a correctness bug as well as a hot spot). Full 3-hour transcripts
   stay at 157–224 ms and 17–35 MB heap (audit benchmark), far under 128 MB.
7. **D1.** The records list joins `jobs.audio_deleted_at` (1 query instead of 1 + N). The record
   detail page runs two queries in parallel and the audit lookup uses `idx_audit_target`
   (`EXPLAIN QUERY PLAN`: `SEARCH audit_logs USING INDEX idx_audit_target`). `jobDto` loads uploads
   and events in parallel. The other list queries already used their indexes, so no migration was needed.
8. **Job SSE.** Each 2 s tick reads one fingerprint row (status, progress, updated_at, event count).
   The full DTO is rebuilt only when it changes.
9. **Hosted pages.** `/s/:slug/content` honours `If-None-Match` via R2 `onlyIf` and returns 304.
   `/r/:id/view` streams the R2 body instead of buffering it. The share wrapper reads only the first 64 KB.
10. **Editor autosave.** Assets are fetched from R2 in parallel (batches of 6), and the stored size
    is computed without allocating a second encoded copy of the HTML (`utf8Length`).
11. **Frontend transfer.** `React.lazy` for Job, Record, Editor, Library, Wallet and Login, prefetched
    when idle. `editor.css` moved into the editor chunk. Dictionaries load per locale before the first
    render. Noto Sans TC was dropped from the web fonts (the system CJK sans renders body text), leaving
    LXGW WenKai TC for display.

Not changed (measured, fine): DSP speed (~1,000× realtime), Gotoh alignment cost per window (≤ 65 ms,
≤ 29 MB at the 1400×1400 cap), other D1 indexes, `/api/me` (fetched once).

Deferred: rebuilding the standalone HTML lazily (on download or publish) instead of on every
autosave, and having the editor bridge post `{{asset:id}}` placeholders instead of inlined images.
Both need editor-protocol changes and are tracked for the next round.

## Security findings and fixes

`npm audit` and `npm audit --omit=dev`: **0 vulnerabilities**. No Critical findings.

| # | Severity | Finding | Fix | Regression test |
|---|---|---|---|---|
| H1 | High | Login CSRF: a magic link requested by an attacker, opened by a victim, logged the victim's browser into the attacker's account **and moved the victim's guest records to it** | `/email/verify` only accepts a link in the browser (guest) that requested it; otherwise it redirects to `/login?error=other_browser` with no login and no claim | `security-r2.test.ts` H1 |
| H2 | High | A forged audio header (WAV `byteRate` 0xFFFFFFF0) quoted 8.7 h of audio as 233 ms, and the cap limited the charge to that | PCM WAV headers must be self-consistent; every duration is floored at size ÷ max bitrate for its format; the pipeline stops (and refunds) if the transcribed audio exceeds the quote by 10% + 60 s | unit + integration H2 |
| H3 | High | OTP attempts were check-then-increment and limited only per IP, so parallel guesses from many IPs (IPv6 /64) slipped past the 5-try cap | Atomic `UPDATE … attempts < 5 RETURNING` before comparing; a per-email budget of 10 wrong codes per 15 min across challenges and IPs; IPv6 rate-limit keys use the /64 | `security-r2.test.ts` H3, `ipSubject` unit test |
| M1 | Medium | Unlisted share links could be guessed (`Record-MMDD`, 20-bit suffixes) and `/s/*` was not rate-limited | Suggested slugs always end in 10 random characters (50 bits); a new `RL_SHARE` limit of 60/min per IP on `/s/*` and `/api/slugs/check` | M1 |
| M2 | Medium | User HTML ran top-level on inkspool.app, so a hosted page could impersonate the sign-in page and send a typed code elsewhere by navigating | `/s/:slug` is now a trusted wrapper (link-preview tags, an "Inkspool" bar) that frames `/s/:slug/content` with no top navigation or forms. The wrapper's `frame-src 'self'` blocks the frame from navigating to another site; top-level visits to `/content` redirect to the wrapper (`Vary: Sec-Fetch-Dest`). The sign-in email says to enter codes only at inkspool.app/login | E2E `core.spec.ts` (frame cannot navigate to example.com; `/content` redirects), integration hosting test |
| L1 | Low | Slug publish race could overwrite another owner's page | The slug is claimed in D1 first with an owner-scoped upsert; R2/KV are written only after the claim | L1 (parallel publish: exactly one 200, one 409) |
| L2 | Low | PPTX: per-part XML cap only; many 8 MB deflate-bomb slides could exhaust memory | A total decompressed-XML budget of 24 MB | unit L2 |
| L3 | Low | Sanitizer: `<svg><style>` / `<math><style>` mXSS, `image-set()` and CSS-escaped `url(`, and https `href` on `<image>`/`<use>` | `<` inside `<style>` becomes the CSS escape `\3c `; CSS that still references anything remote after escape decoding is dropped; external `href` only on `<a>` | unit L3 |
| L4 | Low | Parallel AI turns could push a guest's owed balance past the $0.50 floor | The estimate is reserved atomically at preflight and swapped for the exact cost; failed turns release it | editor integration tests |
| L5 | Low | Upload completion didn't require a draft job | `job_started` conflict when not draft | (guard) |
| Info | — | Redaction missed Stripe `rk_`/`pk_`, Resend, Deepgram `Token` and query-string keys; the Worker allowed `payment=(self …)` while `_headers` said `payment=()` | Patterns added; both now `payment=()` | unit redaction test |

Also added this phase: the Cloudflare Web Analytics script and beacon are allowed on the app-shell
CSP only. User-HTML sandboxes keep `connect-src 'none'` (unit test).

Verified OK by the audit (no change needed): IDOR on every jobs, uploads, records, folders, editor,
revisions, chat, assets, republish, prompt, pack and export route (404 for other owners); postMessage
origin and source checks; parser path traversal; outbound requests limited to fixed hosts; FTS/LIKE
escaping; CSV formula injection; redirects; CSRF; Stripe signature, tolerance and idempotency;
`__Host-` session cookies; atomic wallet operations.

## Verification

173 Vitest (unit, UI, integration), 11 Playwright E2E (desktop, 375 px, real audio), typecheck, lint,
production build, `npm audit` 0.
