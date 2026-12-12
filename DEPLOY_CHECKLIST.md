# Inkspool（墨軸）— Deploy Checklist

Cloudflare account `be5f9e827161c443f2ec29b99bfae347`. Everything below is **new and Inkspool-only**:
never point a binding at the Htmldrop bucket or the Zipl KV namespace.

## Already done (2026-11-29)
- [x] D1 `inkspool-db` created (`7c6d5761-90d9-49bc-b992-4391adcf8b78`, APAC); migrations `0001_init`, `0002_editor_revisions` applied remotely (22 tables incl. FTS5 trigram index).
- [x] R2 bucket `inkspool-storage` created.
- [x] KV namespace `inkspool-shortlinks` created (`4e1a5f298e424a8e85ed8385790e2a56`).
- [x] `wrangler.jsonc` updated with the real IDs; Workflow `inkspool-job-workflow` and rate limiters are created on first deploy.
- [x] `npm run deploy:dry` passes (1.43 MB gzipped upload, all bindings resolved).
- [x] Full suite green: 145 Vitest + 7 Playwright E2E, typecheck, lint, build, `npm audit` 0.

## Live (2026-11-30)
- [x] **https://inkspool.app** is live: custom domain bound via `routes` in `wrangler.jsonc`, Let's Encrypt certificate (valid to 2027-02-27), `INKSPOOL_MOCK_EXTERNAL=0`. Also reachable at `https://inkspool.ncchen99.workers.dev`.
- [x] `/healthz` returns `{"ok":true,"service":"inkspool","mock":false}`. HSTS, CSP, nosniff, referrer and permissions policies are present.
- [x] **Cloudflare Email Service**: Email Sending enabled on `inkspool.app`, `send_email` binding `EMAIL`, `EMAIL_FROM="Inkspool <noreply@inkspool.app>"`. A live sign-in request returned 200 (the route returns 503 if the binding rejects a send).
- [x] Secrets set: `SESSION_SECRET` (generated), `SONIOX_API_KEY` (from `~/.config/soniox/env`, piped on stdin).
- [ ] **Still missing, so these features are off in production** (the UI says so and nothing is charged): `ANTHROPIC_API_KEY` (Claude layouts, AI revisions), `STRIPE_SECRET_KEY` / `STRIPE_PUBLISHABLE_KEY` / `STRIPE_WEBHOOK_SECRET` (all payments, so no job can start yet), `GEMINI_API_KEY` (secondary engine). These keys were not created because the Phase 7 session had no browser-control tools (Claude in Chrome) and could not open the consoles. No login or 2FA step was bypassed.
- [ ] Zone setting to decide: Cloudflare **Web Analytics automatic injection** is on for `inkspool.app`, and the app's CSP blocks the beacon (one console error). Either turn injection off (Dashboard → inkspool.app → Web Analytics) or allow `static.cloudflareinsights.com` in `public/_headers`.

### Add the missing keys (about 10 minutes)
1. Create each key in its console, press its **Copy** button, then append it without printing it:
   ```bash
   printf 'ANTHROPIC_API_KEY=%s\n' "$(pbpaste)" >> ~/.config/inkspool/secrets.env && pbcopy < /dev/null
   ```
   Repeat for `GEMINI_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` and `STRIPE_WEBHOOK_SECRET`. The file already exists with `chmod 600`.
   - Anthropic: platform.claude.com → Settings → API keys → name `inkspool-prod`
   - Gemini: aistudio.google.com/apikey
   - Stripe (**test mode** first): Developers → API keys. Then Webhooks → endpoint `https://inkspool.app/api/webhooks/stripe` with the four events below → signing secret
2. Run `SKIP_CHECK=1 ./scripts/deploy.sh`. It refuses to run unless the file is `chmod 600`, and it pipes every value to `wrangler secret put` on stdin.
3. Run the smoke test below with the Stripe test card.

## NewebPay（藍新金流）payments (Phase 9 §8)
- Provider: `PAYMENT_PROVIDER=newebpay` (default; Stripe stays available with `PAYMENT_PROVIDER=stripe`). MPG 2.0, AES-256-CBC + uppercase SHA-256 TradeSha, byte-compatible with NewebPay's PHP reference (tests compare against OpenSSL).
- Secrets (append to `~/.config/inkspool/secrets.env`, chmod 600; placeholders are already there): `NEWEBPAY_MERCHANT_ID`, `NEWEBPAY_HASH_KEY` (32 chars), `NEWEBPAY_HASH_IV` (16 chars). Var: `NEWEBPAY_ENV`, `production` in `wrangler.jsonc` and by default in `scripts/deploy.sh` since Phase 19 (store approved 2026-12-03 for card, Apple Pay, Google Pay and Samsung Pay; Taiwan Pay, LINE Pay and ATM off). For a sandbox deploy run `NEWEBPAY_ENV=sandbox ./scripts/deploy.sh`.
- Payment methods are explicit flags, all off except card (`NEWEBPAY_ENABLE_CREDIT`, default on). Turn on in `wrangler.jsonc` vars only what the approved store has enabled in the merchant console — MPG rejects a checkout that sends an unenabled method: `NEWEBPAY_ENABLE_APPLEPAY=1`, `NEWEBPAY_ENABLE_GOOGLEPAY=1`, `NEWEBPAY_ENABLE_SAMSUNGPAY=1`, `NEWEBPAY_ENABLE_TAIWANPAY=1`, `NEWEBPAY_ENABLE_LINEPAY=1`, `NEWEBPAY_ENABLE_ATM=1` (ATM only offered from NT$300). 超商代碼 / 超商條碼 are always off. Studio's payment badges follow the same flags (`/api/me` → `features.payMethods`).
- Merchant console URLs: NotifyURL `https://inkspool.app/api/webhooks/newebpay`, ReturnURL `https://inkspool.app/api/billing/newebpay/return` (both are also sent per order in TradeInfo).

### Going live with the approved store (Phase 14)
1. **You**: log in to https://www.newebpay.com (password + CAPTCHA; may ask for SMS OTP), open 商店管理 → Inkspool 墨軸 → API 串接設定. Note which payment methods show as enabled.
2. Copy MerchantID / HashKey / HashIV with the page's copy action, one at a time, straight into `~/.config/inkspool/secrets.env` (chmod 600) with `pbpaste`, then `pbcopy < /dev/null`. Never paste them into chat or a terminal command line.
3. Set the matching `NEWEBPAY_ENABLE_*` flags in `wrangler.jsonc` and change `NEWEBPAY_ENV` to `"production"`.
4. `SKIP_CHECK=1 ./scripts/deploy.sh` (pipes the three secrets to `wrangler secret put` over stdin), then check `/healthz` and that a checkout page posts to `https://core.newebpay.com/MPG/mpg_gateway` (open the form, do not pay).
- URLs Inkspool sends with every order (no console setup needed): NotifyURL `https://inkspool.app/api/webhooks/newebpay`, ReturnURL `https://inkspool.app/api/billing/newebpay/return`.
- Pricing: one-off payments are the quote cap in TWD rounded up, no minimum (NewebPay charges a flat 2.8 %, no fixed fee); wallet top-ups NT$100 / 300 / 500. MPG has no partial refund, so anything paid above the exact cost (and failed jobs) is credited to the wallet (guests: on sign-in). Card refunds on request go through the NewebPay console.
- Smoke test (sandbox): top up NT$100 with NewebPay's test card, check the wallet ledger shows 「儲值 NT$100」; run a short job with 單次付款 and check the receipt.

## You need to provide
| Secret | Required | Where to get it |
|---|---|---|
| `ANTHROPIC_API_KEY` | yes (BYOAI-only mode works without it) | platform.claude.com → API keys |
| `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` | yes | Stripe Dashboard → Developers → API keys (start in test mode) |
| `STRIPE_WEBHOOK_SECRET` | yes | Stripe → Webhooks → add endpoint (below) → signing secret |
| `GEMINI_API_KEY` *or* `DEEPGRAM_API_KEY` | recommended | aistudio.google.com / console.deepgram.com — without one, records are Soniox-only (and never billed for a secondary engine) |
| `SONIOX_API_KEY` | yes | already in `~/.config/soniox/env` (the deploy script reads it) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | optional | Google Cloud Console → OAuth client (Web); redirect URI `https://<APP_URL>/api/auth/google/callback` |
| `RESEND_API_KEY` *or* Email Service binding | yes for sign-in emails | see "Email" below |
| `SESSION_SECRET` | auto | generated by `scripts/deploy.sh` if missing |

## Deploy
1. **Plan**: the account needs **Workers Paid** (CPU time for PPTX/ZIP/diffing; Workflows; bundle > 3 MB uncompressed).
2. **URL**: `https://inkspool.app` (set in `wrangler.jsonc`; `scripts/deploy.sh` defaults to it).
3. **Stripe webhook**: endpoint `https://<APP_URL>/api/webhooks/stripe`, events
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`.
4. **Run**:
   ```bash
   ./scripts/deploy.sh   # reads ~/.config/inkspool/secrets.env (chmod 600) and ~/.config/soniox/env
   ```
   It pipes secrets to `wrangler secret put` over stdin (never echoed), runs `npm run check`, applies migrations and deploys with `INKSPOOL_MOCK_EXTERNAL=0`.
5. **Smoke test**:
   - `curl -fsS https://<APP_URL>/healthz` → `{"ok":true,…,"mock":false}`
   - Upload a short recording as a guest → pay with Stripe test card `4242 4242 4242 4242` → record opens, 「原始音檔已刪除」 shows a timestamp, receipt shows the refund of the difference.
   - Sign in with email → top up US$3 → run a wallet-paid job → ledger shows hold / release / debit.
   - Share a record → open `/s/<slug>` in a private window; check OG card in a link preview.
   - Open the editor, fix a word, ask AI to revise a paragraph, undo, republish.

## Email (magic link / OTP)
- **Cloudflare Email Service** (configured): `inkspool.app` is onboarded, `send_email` binding `EMAIL`, `EMAIL_FROM="Inkspool <noreply@inkspool.app>"`.
- **Resend**: verify the domain, set `RESEND_API_KEY` and `EMAIL_FROM`.

## Phase 18 notes
- Gemini secondary STT now runs 15-minute windows (`GEMINI_WINDOW_MINUTES` in `shared/pricing.ts`). Production model stays `GEMINI_MODEL=gemini-3.5-flash-lite` (`gemini-2.5-flash` is no longer available to new keys). No new secrets.
- Grounded name check uses the existing `GEMINI_API_KEY` (gemini-4-hydrogen + Google Search). No new secrets. Grounding is billed per search query (assumed US$14 / 1,000, `GROUNDING_QUERY_MICROS`); update when the rate card says otherwise.

### Route Claude through Amazon Bedrock (optional, uses the founder's Bedrock credits)
Blueprint, design and editor AI revisions (≈ 80–85% of a job's API cost) can run on Amazon Bedrock's
`bedrock-mantle` endpoint (`https://bedrock-mantle.{AWS_REGION}.api.aws/anthropic/v1/messages`, same
Messages API, SSE streaming, prompt caching and adaptive thinking; server-side refusal fallbacks are
not available there, so they are simply not requested).

1. In the AWS console, enable model access for **Claude Opus 5.5** in Amazon Bedrock for the chosen region.
2. Create **either** a Bedrock API key (Bedrock console → API keys; the IAM identity needs
   `bedrock-mantle:CallWithBearerToken` + `bedrock-mantle:CreateInference`) **or** an IAM user / role
   with `bedrock-mantle:CreateInference` on the Claude model ARNs. Use each console's Copy button →
   `pbpaste` into `~/.config/inkspool/secrets.env` (chmod 600), then `pbcopy < /dev/null`. If AWS asks
   for MFA / passkey, that click is yours.
3. Add to `~/.config/inkspool/secrets.env`:
   ```
   CLAUDE_PROVIDER=bedrock
   AWS_REGION=us-east-1
   AWS_BEARER_TOKEN_BEDROCK=…            # or, instead of the key:
   # AWS_ACCESS_KEY_ID=…
   # AWS_SECRET_ACCESS_KEY=…
   # AWS_SESSION_TOKEN=…                 # only for temporary credentials
   BEDROCK_CLAUDE_MODEL_ID=anthropic.claude-opus-5-5   # optional, this is the default
   ```
4. `NEWEBPAY_ENV=production ./scripts/deploy.sh` pipes them to `wrangler secret put` on stdin and
   prints `• Claude via Amazon Bedrock (us-east-1)`. If the region or credentials are incomplete the
   Worker keeps using `ANTHROPIC_API_KEY` (keep that secret set as the fallback).
5. Roll back: `printf anthropic | npx wrangler secret put CLAUDE_PROVIDER`.

Receipts keep billing Claude at the Anthropic list rate of the underlying model (Bedrock ids such as
`anthropic.claude-opus-5-5` / `global.anthropic.…` map to `claude-opus-5-5`); Bedrock's own invoice
(global endpoint: no premium; regional: +10%) is Inkspool's cost, not the customer's.

## Optional hardening
- Direct-to-R2 presigned uploads: create an R2 API token (Object Read & Write on `inkspool-storage` only), set `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com`, and a bucket CORS rule: origin = `APP_URL`, methods `PUT`, headers `*`, expose `ETag`.
- WAF rate-limit rule on `/api/auth/*` (defence in depth on top of the Worker limiter).
- Observability: Workers Logs is enabled; set a Notification for Workflow failures.
- Pricing overrides without redeploying code: `PRICE_TIP_USD`, `PRICE_HOSTING_USD`, `PRICE_SONIOX_USD_PER_HOUR`, `PRICE_DEEPGRAM_USD_PER_MIN` vars.

## Abuse guards (free generation, AI edits)
- Defaults are on in production: US$50/day site-wide budget for free work, 200 free jobs/day, 3 free jobs per network per day, one running free job per guest/user and per network, 60 AI edits per network per day, US$3 ceiling per AI turn. Tune with the vars listed in `.dev.vars.example` (`npx wrangler deploy --var NAME:value`, or `vars` in `wrangler.jsonc`).
- Turnstile: create a widget for `inkspool.app` in the Cloudflare dashboard, then set `TURNSTILE_SITE_KEY` (var) and `TURNSTILE_SECRET_KEY` (secret). Without both, free starts skip the check.
- Provider-side budget alerts are still the final backstop (AWS Budgets for Bedrock, Google AI Studio spend cap, Soniox usage limit).

## Rollback
`npx wrangler rollback` (Worker versions). D1 migrations are additive; take a backup first with
`npx wrangler d1 export inkspool-db --remote --output backup.sql`.
