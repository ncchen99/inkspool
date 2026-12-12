/**
 * Content-Security-Policy builders.
 *
 * App shell: strict, nonce-free (Vite emits external module scripts only).
 * User HTML: `sandbox` directive → opaque origin even when opened top-level, so generated pages
 * can never read Inkspool cookies or call authenticated APIs; `connect-src 'none'` blocks exfiltration.
 */

export interface UserHtmlCspOptions {
  /** allow being framed by the app (owner preview) */
  frameable: boolean;
  /** allow window.print() (print route) */
  modals?: boolean;
}

export function userHtmlCsp({ frameable, modals = true }: UserHtmlCspOptions): string {
  const sandbox = ["sandbox", "allow-scripts", "allow-popups", "allow-popups-to-escape-sandbox", ...(modals ? ["allow-modals"] : [])].join(" ");
  return [
    sandbox,
    "default-src 'none'",
    "img-src data: blob:",
    "media-src data: blob:",
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    "font-src data: https://fonts.gstatic.com",
    "script-src 'unsafe-inline'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    `frame-ancestors ${frameable ? "'self'" : "'none'"}`,
  ].join("; ");
}

/** Cloudflare Web Analytics (zone auto-injection). Allowed on the app shell only, never in user-HTML sandboxes. */
export const CF_ANALYTICS = { script: "https://static.cloudflareinsights.com", connect: "https://cloudflareinsights.com" } as const;

/** Cloudflare Turnstile (human check before a free start, only when its keys are configured). */
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

export function appCsp(opts: { dev: boolean; stripe: boolean }): string {
  const connect = ["'self'", "https://*.r2.cloudflarestorage.com", CF_ANALYTICS.connect, TURNSTILE_ORIGIN];
  if (opts.dev) connect.push("ws:", "wss:");
  return [
    "default-src 'self'",
    `script-src 'self' ${CF_ANALYTICS.script} ${TURNSTILE_ORIGIN}${opts.dev ? " 'unsafe-inline'" : ""}${opts.stripe ? " https://js.stripe.com" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connect.join(" ")}`,
    `frame-src 'self' ${TURNSTILE_ORIGIN}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://checkout.stripe.com https://accounts.google.com",
    "frame-ancestors 'none'",
  ].join("; ");
}

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  // Stripe Checkout is a full-page redirect, so the app never needs the Payment Request API
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

export function userHtmlHeaders(opts: UserHtmlCspOptions & { noindex: boolean }): Record<string, string> {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": userHtmlCsp(opts),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    ...(opts.noindex ? { "X-Robots-Tag": "noindex, nofollow" } : {}),
  };
}
