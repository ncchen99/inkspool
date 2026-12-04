#!/usr/bin/env bash
# Inkspool（墨軸）production deploy to https://inkspool.app.
#
# Secrets are read from the environment, from ~/.config/inkspool/secrets.env (must be chmod 600) and
# from ~/.config/soniox/env, then piped to `wrangler secret put` on stdin. Values are never echoed,
# logged or passed on a command line.
#
#   ./scripts/deploy.sh                 # deploy with whatever secrets exist
#   SKIP_CHECK=1 ./scripts/deploy.sh    # skip `npm run check` (already run)
#
# Required: SONIOX_API_KEY. Without ANTHROPIC_API_KEY the Claude layouts are off; without the Stripe
# keys payments are off. The UI shows a clear notice for both, and nothing is ever charged.
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "✘ $*" >&2; exit 1; }

SECRETS_FILE="$HOME/.config/inkspool/secrets.env"
if [[ -f "$SECRETS_FILE" ]]; then
  perms="$(stat -f '%Lp' "$SECRETS_FILE" 2>/dev/null || stat -c '%a' "$SECRETS_FILE")"
  [[ "$perms" == "600" ]] || fail "$SECRETS_FILE must be chmod 600 (is $perms)"
  set -a; source "$SECRETS_FILE"; set +a
fi
[[ -z "${SONIOX_API_KEY:-}" && -f "$HOME/.config/soniox/env" ]] && { set -a; source "$HOME/.config/soniox/env"; set +a; }

APP_URL="${APP_URL:-https://inkspool.app}"
[[ "$APP_URL" =~ ^https://[^/]+$ ]] || fail "APP_URL must be https://host (no trailing slash)"
[[ -n "${SONIOX_API_KEY:-}" ]] || fail "SONIOX_API_KEY is required"
# Phase 25: CLAUDE_PROVIDER, AWS_REGION and the Bedrock model ids are plain vars in wrangler.jsonc (not secrets;
# a secret with the same name as a var is rejected). Only the credentials below are uploaded as secrets.
CLAUDE_PROVIDER="$(sed -n 's/^ *"CLAUDE_PROVIDER": *"\([a-z]*\)".*/\1/p' wrangler.jsonc)"
AWS_REGION="$(sed -n 's/^ *"AWS_REGION": *"\([a-z0-9-]*\)".*/\1/p' wrangler.jsonc)"
[[ -n "${ANTHROPIC_API_KEY:-}" || "${CLAUDE_PROVIDER:-}" == "bedrock" ]] || echo "• no ANTHROPIC_API_KEY (and CLAUDE_PROVIDER≠bedrock): Claude layouts and AI revisions disabled"
if [[ "${CLAUDE_PROVIDER:-}" == "bedrock" ]]; then
  [[ -n "${AWS_REGION:-}" && ( -n "${AWS_BEARER_TOKEN_BEDROCK:-}" || ( -n "${AWS_ACCESS_KEY_ID:-}" && -n "${AWS_SECRET_ACCESS_KEY:-}" ) ) ]] \
    && echo "• Claude via Amazon Bedrock (${AWS_REGION})" \
    || echo "• CLAUDE_PROVIDER=bedrock but AWS_REGION / credentials incomplete: the Worker falls back to the direct Anthropic API"
fi
[[ -n "${NEWEBPAY_MERCHANT_ID:-}" && -n "${NEWEBPAY_HASH_KEY:-}" && -n "${NEWEBPAY_HASH_IV:-}" ]] || echo "• no NewebPay keys: payments disabled (UI shows a notice)"
[[ -n "${GEMINI_API_KEY:-}${DEEPGRAM_API_KEY:-}" ]] || echo "• no GEMINI_API_KEY / DEEPGRAM_API_KEY: secondary engine disabled (Soniox-only, never billed)"

[[ -n "${SKIP_CHECK:-}" ]] || npm run check
npm run build

existing="$(npx wrangler secret list 2>/dev/null || echo '[]')"
put() {
  local name="$1"
  printf '%s' "${!name}" | npx wrangler secret put "$name" >/dev/null
  echo "✓ secret $name"
}
if ! grep -q '"SESSION_SECRET"' <<<"$existing"; then
  SESSION_SECRET="$(openssl rand -base64 48 | tr -d '\n')"
  put SESSION_SECRET
  unset SESSION_SECRET
fi
for name in SONIOX_API_KEY ANTHROPIC_API_KEY NEWEBPAY_MERCHANT_ID NEWEBPAY_HASH_KEY NEWEBPAY_HASH_IV STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_PUBLISHABLE_KEY GEMINI_API_KEY DEEPGRAM_API_KEY GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET RESEND_API_KEY R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_S3_ENDPOINT AWS_BEARER_TOKEN_BEDROCK AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN; do
  [[ -n "${!name:-}" ]] && put "$name"
done

npx wrangler d1 migrations apply inkspool-db --remote
npx wrangler deploy --var "APP_URL:${APP_URL}" --var "INKSPOOL_MOCK_EXTERNAL:0" --var "NEWEBPAY_ENV:${NEWEBPAY_ENV:-production}"
echo "✓ deployed. Smoke test: curl -fsS ${APP_URL}/healthz"
