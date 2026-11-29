# Inkspool（墨軸）— Security Audit (Phase 5)

Audit date: 2026-11-29. Scope: the Worker (`worker/`), shared code (`shared/`), the SPA (`src/`), static
asset headers, and configuration. Every control below is backed by an automated test (file in brackets).

## Findings fixed during the audit

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | The SPA shell is served by Workers Static Assets without running the Worker, so it shipped **without CSP/HSTS/frame-ancestors** | High | `public/_headers` with a strict CSP (`script-src 'self'`, `frame-ancestors 'none'`, …); inline theme script moved to `/theme.js` [`tests/unit/security.test.ts`] |
| 2 | `INKSPOOL_MOCK_EXTERNAL=1` on a public deployment would expose the mock checkout (free "payments") | High | `config()` refuses mock mode on a non-localhost `APP_URL` unless `INKSPOOL_ALLOW_MOCK_ON_PUBLIC=1` [`security.test.ts`] |
| 3 | App `connect-src` allowed any `https:` origin | Medium | narrowed to `'self'` + `https://*.r2.cloudflarestorage.com` |
| 4 | API rate limit keyed by IP before identity: everyone behind one NAT shared 240 req/min | Medium (availability) | two layers: per identity 240/min + per IP 1200/min (`RL_IP` binding) [E2E suite] |
| 5 | `/r/:id/edit` answered 401 to anonymous visitors (distinguishable from unknown ids) | Low | 404 for every non-owner [`tests/integration/editor.test.ts`] |
| 6 | Editor bridge embedded the app origin with `JSON.stringify` inside `<script>` | Low (origin comes from the URL) | `jsonForScript` escaping [`tests/unit/editor.test.ts`] |

## Controls verified

**Untrusted HTML (generated records, edits, AI patches)**
- Served only under a CSP `sandbox` directive (no `allow-same-origin`) → opaque origin; `connect-src 'none'`, `form-action 'none'`, `frame-ancestors 'none'` for share pages. Verified in a real browser: inside `/s/<slug>` `document.cookie` is unavailable, `fetch('/api/me')` and `localStorage` are blocked, `window.origin === "null"` [`tests/e2e/core.spec.ts`].
- `sanitizeHtml` drops remote scripts, iframes/objects/embeds/base/meta/link, `on*` handlers, `javascript:`/`vbscript:` URLs, `srcdoc`/`formaction`, remote `url()`/`@import`; images only `data:image/*` or `{{asset:id}}` [`tests/unit/generation.test.ts`, `editor.test.ts`].
- Downloaded offline files carry a meta CSP with `connect-src 'none'`.
- Prompt injection: transcripts, slides and notes are fenced and declared data; model output is parsed, schema-validated, sanitised and rendered sandboxed — never trusted.

**Authentication & sessions**
- Session tokens are 256-bit random; only SHA-256 is stored; cookies `__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax`; new session on login, deleted on logout.
- Magic link + OTP: hashed, single-use, 15-minute TTL, 5 OTP attempts, identical response for unknown emails, open-redirect-safe `redirect` [`tests/integration/account-wallet.test.ts`].
- Google OAuth: PKCE S256, signed short-lived state cookie, nonce, `iss`/`aud`/`exp`/`email_verified` checks.
- Guest cookie is HMAC-signed and purpose-bound (cannot be replayed as a CSRF token) [`security.test.ts`].

**CSRF** — state-changing `/api/*` requires same-origin `Origin` and an identity-bound `X-Inkspool-CSRF` token; upload part PUTs use a per-part HMAC token; the Stripe webhook uses its signature [`guest-flow.test.ts`, `editor.test.ts`].

**Authorisation** — every record/job/folder/upload query is scoped by `(owner_type, owner_id)`; other owners get 404 [`guest-flow.test.ts`, `editor.test.ts`].

**Uploads** — extension allow-list, size caps per kind, client head sniff *and* server re-sniff of the stored bytes, exact part lengths, size check on complete, image edge limit, zip-bomb caps in PPTX parsing, path-traversal-safe relationship targets and ZIP entry names [`assets.test.ts`, `guest-flow.test.ts`].

**SSRF** — the server only fetches fixed provider hosts; the Gemini resumable upload URL must stay on `generativelanguage.googleapis.com`; Stripe Checkout URLs must be `checkout.stripe.com`; media URLs given to providers are HMAC-signed and expire [`stt-adapters.test.ts`, `security.test.ts`].

**Payments** — Stripe signature (HMAC-SHA256, constant-time, 5-minute tolerance, multiple `v1`), idempotent `stripe_events`, amount/currency checked against our own record, prices never read from the client, guarded atomic wallet ledger (concurrent debits cannot overdraw), failed jobs fully refunded [`account-wallet.test.ts`].

**Privacy** — raw audio deleted right after transcription, verified with `head()`, audited; deleted on every failure path; cron sweep for strays/abandoned drafts; provider-side copies deleted (Soniox transcription + file, Gemini file, Deepgram `mip_opt_out`) [`guest-flow.test.ts`, live Soniox smoke test].

**Secrets** — only read from `env`; never returned to clients; `redact()` masks sensitive keys and secret-shaped strings in logs; `.env*`/`.dev.vars*` git-ignored; `git grep` for key shapes is clean.

**Injection** — all SQL parameterised; dynamic column names only from fixed lists; FTS5 queries built from quoted terms (user operators stripped); `LIKE` wildcards escaped; CSV export neutralises formula injection.

**Dependencies** — `npm audit`: 0 vulnerabilities (prod + dev).

## Residual risks / operator notes
- `style-src 'unsafe-inline'` remains for React style attributes in the app shell (no script execution path).
- Share pages allow Google Fonts stylesheets; offline copies fall back to system fonts.
- Configure a Cloudflare WAF rate-limit rule in front of `/api/auth/*` for defence in depth at the edge.
- If presigned R2 uploads are enabled, set the bucket CORS rule to the production origin only (see `DEPLOY_CHECKLIST.md`).
