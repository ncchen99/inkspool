#!/usr/bin/env bash
# Inkspool（墨軸）production deploy. Secrets are read from the environment and piped to
# `wrangler secret put` on stdin — values are never echoed or passed on the command line.
#
#   APP_URL=https://inkspool.example.com \
#   ANTHROPIC_API_KEY=… STRIPE_SECRET_KEY=… STRIPE_WEBHOOK_SECRET=… STRIPE_PUBLISHABLE_KEY=… \
#   [GEMINI_API_KEY=… | DEEPGRAM_API_KEY=…] [GOOGLE_CLIENT_ID=… GOOGLE_CLIENT_SECRET=…] [RESEND_API_KEY=…] \
#   ./scripts/deploy.sh
#
# SONIOX_API_KEY is taken from ~/.config/soniox/env when not already exported.
set -euo pipefail
cd "$(dirname "$0")/.."

[[ -z "${SONIOX_API_KEY:-}" && -f "$HOME/.config/soniox/env" ]] && source "$HOME/.config/soniox/env"

fail() { echo "✘ $*" >&2; exit 1; }
[[ "${APP_URL:-}" =~ ^https://[^/]+$ ]] || fail "APP_URL must be https://host (no trailing slash), e.g. https://inkspool.<subdomain>.workers.dev"
for req in SONIOX_API_KEY ANTHROPIC_API_KEY STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET; do
  [[ -n "${!req:-}" ]] || fail "$req is required"
done
[[ -n "${GEMINI_API_KEY:-}${DEEPGRAM_API_KEY:-}" ]] || echo "• no GEMINI_API_KEY / DEEPGRAM_API_KEY: secondary engine disabled (Soniox-only, never billed)"

existing="$(npx wrangler secret list 2>/dev/null || echo '[]')"
put() {
  local name="$1" value="$2"
  printf '%s' "$value" | npx wrangler secret put "$name" >/dev/null
  echo "✓ secret $name"
}
if ! grep -q '"SESSION_SECRET"' <<<"$existing"; then
  put SESSION_SECRET "$(openssl rand -base64 48 | tr -d '\n')"
fi
for name in SONIOX_API_KEY ANTHROPIC_API_KEY STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_PUBLISHABLE_KEY GEMINI_API_KEY DEEPGRAM_API_KEY GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET RESEND_API_KEY R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_S3_ENDPOINT; do
  [[ -n "${!name:-}" ]] && put "$name" "${!name}"
done

npm run check
npx wrangler d1 migrations apply inkspool-db --remote
npx wrangler deploy --var "APP_URL:${APP_URL}" --var "INKSPOOL_MOCK_EXTERNAL:0"
echo "✓ deployed. Smoke test: curl -fsS ${APP_URL}/healthz"
