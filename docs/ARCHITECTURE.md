# Inkspool（墨軸）— Architecture

## 1. Stack and why

| Layer | Choice | Rationale |
|---|---|---|
| Runtime | **One Cloudflare Worker** (`inkspool`) serving API, short links, sandboxed record routes and static assets | single deploy unit, zero cold-start, bindings to D1/R2/KV/Workflows |
| Build | **Vite 8 + `@cloudflare/vite-plugin`** | the plugin runs the Worker inside `workerd` during `vite dev`, so local dev uses the real runtime and real local D1/R2/KV |
| API | **Hono 4** | tiny, typed, Workers-native middleware model |
| UI | **React 19 SPA** (TypeScript strict), own ~80-line history router | no SSR is needed for the app (hosted pages are rendered HTML already); keeps the bundle small |
| DB | **D1** `inkspool-db` | relational ledger with transactional `batch()` for wallet atomicity |
| Objects | **R2** `inkspool-storage` | multipart uploads up to many GB, range reads for duration parsing |
| Short links | **KV** `inkspool-shortlinks` (+ D1 `short_links` as source of truth) | edge-cached lookup for `/s/<slug>` |
| Long jobs | **Cloudflare Workflows** `inkspool-job-workflow` | durable steps, retries, `step.sleep` while Soniox works; a 4-hour recording never holds an HTTP request |
| Rate limiting | Workers **Rate Limiting binding** in production; D1 fixed-window fallback locally | |
| Tests | **Vitest 4** (unit, Node env) + **`@cloudflare/vitest-pool-workers`** (integration inside `workerd` with Miniflare D1/R2/KV) + **Playwright** (E2E against `vite dev` in mock mode) | |

> **Plan requirement:** Workers **Paid** is required in production (CPU time for PPTX parsing, diffing
> and ZIP packaging exceeds the Free plan's 10 ms; bundle exceeds 3 MB). See `DEPLOY_CHECKLIST.md`.

## 2. Directory map

```
worker/                 Cloudflare Worker (server)
  index.ts              fetch entry + Workflow export
  app.ts                Hono app assembly, middleware order
  env.ts                Bindings/secrets types, config parsing, mock flag
  routes/               auth, jobs, uploads, records, folders, library, hosting, billing, webhooks, dev
  lib/
    pricing.ts          ← canonical cost calculator (also imported by the UI)
    stt/                STTProvider interface, soniox.ts, gemini.ts, deepgram.ts, mock.ts
    crossref/           normalise.ts, diff.ts, reconcile.ts (Discrepancy & Verification Report)
    assets/             magic.ts (file sniffing), audioDuration.ts, pptx.ts, pdf.ts, images.ts
    generation/         prompt.ts, claude.ts, mock.ts, standalone.ts, transcriptHtml.ts, sanitize.ts
    pack/byoai.ts       BYOAI ZIP packager
    billing/            stripe.ts (REST + webhook verification), wallet.ts (atomic ledger), mock
    auth/               sessions, cookies, magic link/OTP, Google OAuth (PKCE), guest tokens
    security/           csp.ts, csrf.ts, ratelimit.ts, slug.ts, escape.ts, crypto.ts
    jobs/               state machine, pipeline steps, runner (Workflow | inline)
shared/                 types + pure helpers used by both UI and Worker (pricing re-export, slug, formats)
src/                    React app (studio, job progress, record viewer, library, wallet)
migrations/             D1 SQL migrations
tests/unit|integration|e2e
```

## 3. Request flow: creating a record

```
Browser                         Worker (Hono)                         Storage / Providers
───────                         ─────────────                         ───────────────────
drop files ─► sniff magic bytes, read duration locally (preview only)
POST /api/jobs ───────────────► create draft job (owner = user | guest)
POST /api/jobs/:id/uploads ───► validate name/size/type/magic, create R2 multipart ──► R2 createMultipartUpload
PUT  part URLs (3 parallel) ──► stream body → R2 uploadPart (no buffering)  ───────► R2 (tmp-audio/<job>/…)
                                (or presigned R2 S3 URLs when R2 S3 creds exist)
POST /api/uploads/:id/complete► complete multipart, RE-SNIFF first 4 KB from R2,
                                parse duration from container headers (range reads)
GET  /api/jobs/:id/quote ─────► pricing.quote(): estimate + cap, Stripe-floor advice
POST /api/jobs/:id/start ─────► pay: wallet hold (atomic) | Stripe Checkout | free(mock)
                                → status queued → Workflow.create(jobId)
GET  /api/jobs/:id/events (SSE, polling fallback) ◄── progress from D1
```

### Job state machine (`worker/lib/jobs/state.ts`)

```
draft ─► awaiting_payment ─► queued ─► transcribing ─► cross_checking ─► generating ─► deleting_audio ─► completed
   │            │               └───────────┴──────────────┴──────────────┴─────────────┴──► failed
   └────────────┴──► cancelled
```

Transitions are validated by a pure table and applied with a compare-and-set
(`UPDATE jobs SET status=? WHERE id=? AND status=?`), so a retried Workflow step never moves a job
backwards. Every transition writes a `job_events` row that the progress view renders as Moku stages:
上傳完成 → 雙引擎轉錄中 → 交叉比對 → Claude 排版繪圖 → 刪除原始音檔 → 完成.

### Workflow steps (`worker/lib/jobs/workflow.ts`)
1. `prepare` — load job + uploads, verify every audio object exists, lock quote.
2. `transcribe:primary:<n>` — Soniox: stream R2 object into `POST /v1/files` (multipart body built
   as a `ReadableStream`, fixed length), create transcription (`stt-async-v6`, diarization, language
   ID, `context.terms` from glossary). Poll with `step.sleep("20 seconds")` until complete, fetch
   tokens, delete Soniox file. Multiple audio files are concatenated with time offsets.
3. `transcribe:secondary:<n>` — in parallel conceptually (separate step): Gemini 2.5 Flash via Files
   API resumable upload (streamed), then `generateContent` with a JSON response schema over
   ≤ 120-minute windows (`file_data` + "transcribe 00:00–120:00" instructions). Deepgram Nova-3 when
   `SECONDARY_STT=deepgram`. Missing key ⇒ skipped, no cost recorded, report says so.
4. `crossref` — normalise (OpenCC s2twp, width folding, punctuation strip), align secondary
   segments to primary token windows by time, Myers diff, classify hunks (glossary term, name, number,
   English term, decision passage) ⇒ Discrepancy & Verification Report JSON.
5. `assets` — PDF text (unpdf), PPTX slide text + speaker notes + media (fflate + XML scan), photos and
   client-rendered slide images validated and listed with ids.
6. `generate` — mode-specific:
   * `editorial` / `minutes`: Claude Messages API (streaming, `claude-opus-5-5`, adaptive thinking,
     effort `high`, server-side refusal fallback). Output is a tagged `<inkspool-meta>` JSON + an
     `<article>` fragment that references images as `{{asset:<id>}}`.
   * `transcript`: deterministic HTML from the primary transcript with uncertainty marks; Claude only
     writes title, summary and a topic index (small call).
   * BYOAI: no Claude call; builds the `.zip` pack with `PROMPT.md` tailored to mode/options.
   The fragment is neutralised (`sanitize.ts`), assets are inlined as data URIs and wrapped by
   `standalone.ts` into a complete offline document.
7. `delete-audio` — delete every `tmp-audio/<job>/…` object, then `head()` each key to **verify**
   absence, write `audit_logs(action='audio.deleted', meta={keys, verifiedAt})` and
   `jobs.audio_deleted_at`. This step also runs on failure paths.
8. `settle` — write `cost_events` from real usage (Soniox audio ms, Gemini usage metadata, Claude
   `usage`), compute final cost (never above the quote cap), settle wallet hold or partial-refund the
   Checkout overpayment, mark completed.

Failure handling: any non-retryable error ⇒ `failed` + audio deletion + **full refund** (wallet
release / Stripe refund) in one D1 batch with audit rows. In mock mode, or when the Workflow binding is
absent, `InlineRunner` executes the same step functions inside `ctx.waitUntil`.

## 4. Money

- `pricing.ts` is pure and shared by UI and Worker. Rates are constants with a source/date comment
  and overridable via env (`PRICE_*`). Every amount is integer micro-USD.
- **Quote = estimate + cap.** The cap assumes the Claude `max_tokens` ceiling. Users are charged at
  most the cap; after the run they pay only the exact cost. Wallet: `hold(cap)` → `settle(actual)`
  releases the remainder. Checkout: charge `max(cap, $0.50)`, then refund `paid − actual` (only above
  Stripe's floor; amounts below the floor are explained in the receipt).
- **Stripe floor**: if `cap < $0.50`, the UI offers 「付最低 $0.50」 or 「儲值 $3，只扣實際金額」.
- Wallet operations use one `db.batch()` (a single SQLite transaction) with guarded statements:
  `UPDATE users SET wallet_balance_micros = wallet_balance_micros - ? WHERE id = ? AND wallet_balance_micros >= ?`
  followed by an `INSERT … SELECT … WHERE changes() = 1` ledger row, so concurrent debits cannot
  overdraw and the ledger always matches the balance.
- Webhooks: `stripe-signature` HMAC-SHA256 verified with constant-time compare and 5-minute
  tolerance; events are recorded in `stripe_events` first (`INSERT OR IGNORE`), processed once.
  Prices are never read from the client; Checkout amounts come from the stored quote.

## 5. Identity

- **Guest**: on first API call a `__Host-inkspool_guest` cookie holds `<guestId>.<HMAC>`; all guest
  work is owned by `('guest', guestId)`.
- **Account**: magic link + 6-digit OTP (email via Cloudflare Email Service binding, or Resend; in mock
  mode written to `dev_outbox`), Google OAuth 2.0 auth-code + PKCE + `state` + `nonce`.
- **Session**: random 256-bit token in `__Host-inkspool_session` (httpOnly, Secure, SameSite=Lax,
  Path=/); D1 stores only SHA-256(token). 30-day sliding expiry.
- **Claiming**: after sign-in, every table with `(owner_type='guest', owner_id=<guest>)` is moved to
  the user in one batch and `guests.claimed_by_user_id` is set.
- **CSRF**: state-changing `/api/*` requests require `Origin` (or `Sec-Fetch-Site: same-origin`) to
  match `APP_URL` **and** a double-submit `X-Inkspool-CSRF` header equal to the `__Host-inkspool_csrf`
  cookie. Stripe webhook route is exempt (signature-verified instead).

## 6. Untrusted HTML: sandboxing model

Generated HTML is user content. It is never rendered with the app's origin privileges:

| Route | Served with |
|---|---|
| `/r/:id/view` (owner preview, loaded in `<iframe sandbox="allow-scripts allow-popups">`) | `Content-Security-Policy: sandbox allow-scripts allow-popups allow-modals; default-src 'none'; img-src data: blob:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src data: https://fonts.gstatic.com; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; frame-ancestors 'self'` |
| `/r/:id/print` | same, plus an injected `window.print()` |
| `/s/:slug` (public/unlisted share) | same CSP with `frame-ancestors 'none'`; `X-Robots-Tag: noindex` for unlisted |

The CSP `sandbox` directive gives the document an opaque origin even when opened top-level, so it
cannot read cookies, `localStorage` or call authenticated APIs; `connect-src 'none'` blocks
exfiltration via fetch/XHR/WebSocket. Session cookies are `__Host-` + SameSite=Lax as a second wall.
Before storage, `sanitize.ts` removes external `<script src>`, `<iframe>`, `<object>`, `<embed>`,
`<base>`, `<meta http-equiv>`, external `<link>`, `javascript:` URLs and `on*` handlers that reference
`document.cookie`/`fetch`/`XMLHttpRequest`; inline scripts for interactive diagrams are kept.

All user-supplied metadata (titles, folder names, speaker names, slugs, OG text) is validated with
zod, length-capped and HTML-escaped at render time (`escape.ts`).

## 7. Storage layout

```
R2 inkspool-storage
  tmp-audio/<jobId>/<uploadId>.<ext>      deleted + verified right after transcription
  uploads/<jobId>/<uploadId>.<ext>        slides & photos (kept until the record is deleted)
  assets/<recordId>/…                     extracted slide text, images used in the record
  records/<recordId>/index.html           standalone record
  records/<recordId>/transcript.json|md   primary + secondary transcripts
  records/<recordId>/report.json          discrepancy report
  records/<recordId>/pack.zip             BYOAI pack
  hosted/<slug>/index.html, og.jpg, icon.png
KV inkspool-shortlinks
  slug:<lowercase-slug> → {recordId, slug, title, description, visibility, updatedAt}
```

## 8. External adapters

All providers implement narrow interfaces and are chosen by `providers.ts`:

| Interface | Real | Mock (`INKSPOOL_MOCK_EXTERNAL=1`) |
|---|---|---|
| `STTProvider` | `SonioxProvider`, `GeminiProvider`, `DeepgramProvider` | `MockSTTProvider` (deterministic fixture transcript with planted discrepancies) |
| `HtmlGenerator` | `ClaudeGenerator` (`@anthropic-ai/sdk`) | `MockGenerator` (deterministic editorial HTML from the transcript) |
| `PaymentGateway` | `StripeGateway` (REST) | `MockStripeGateway` (local checkout page that posts a **correctly signed** webhook, so verification code is exercised) |
| `EmailSender` | Cloudflare `send_email` binding / Resend | `OutboxEmailSender` (D1 `dev_outbox`) |

Real adapters are unit-tested against recorded request/response shapes with a stubbed `fetch`, so
request construction (auth headers, payloads, polling, error mapping) is covered without network.

## 9. Observability & hygiene
- Structured `console.log(JSON)` with job ids; Workers Logs enabled in `wrangler.jsonc`.
- `redact()` wraps every log payload; keys matching `/key|secret|token|authorization|cookie/i` are
  replaced. Secrets are only read from `env`, never echoed to the client.
- Cron trigger (`*/15 * * * *`): sweep stale `tmp-audio/` objects older than 6 h (belt-and-braces for
  the privacy promise), abort stale multipart uploads, expire sessions/challenges/rate-limit rows.
