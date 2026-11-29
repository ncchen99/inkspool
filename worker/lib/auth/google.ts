import { base64url, base64urlDecode, randomToken, sha256Hex } from "../security/crypto";

export const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";

export interface OAuthState {
  state: string;
  verifier: string;
  nonce: string;
  redirect: string;
  exp: number;
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(digest);
}

export async function newOAuthState(redirect: string): Promise<OAuthState> {
  return { state: randomToken(24), verifier: randomToken(48), nonce: randomToken(16), redirect, exp: Date.now() + 10 * 60_000 };
}

export async function authorizeUrl(clientId: string, redirectUri: string, s: OAuthState): Promise<string> {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: s.state,
    nonce: s.nonce,
    code_challenge: await pkceChallenge(s.verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `${GOOGLE_AUTH}?${q.toString()}`;
}

export interface GoogleClaims {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
}

/**
 * Exchange the code and validate the ID token claims. The token is received directly from Google's
 * token endpoint over TLS, which OIDC Core §3.1.3.7 allows in place of signature verification; we
 * still check iss, aud, exp, nonce and email_verified.
 */
export async function exchangeCode(opts: { clientId: string; clientSecret: string; redirectUri: string; code: string; verifier: string; nonce: string; fetchImpl?: typeof fetch; now?: number }): Promise<GoogleClaims> {
  const res = await (opts.fetchImpl ?? fetch)(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: opts.code, client_id: opts.clientId, client_secret: opts.clientSecret, redirect_uri: opts.redirectUri, grant_type: "authorization_code", code_verifier: opts.verifier }),
  });
  if (!res.ok) throw new Error(`Google token exchange failed (${res.status})`);
  const body = (await res.json()) as { id_token?: string };
  if (!body.id_token) throw new Error("Google did not return an id_token");
  const parts = body.id_token.split(".");
  if (parts.length !== 3) throw new Error("malformed id_token");
  const claims = JSON.parse(new TextDecoder().decode(base64urlDecode(parts[1]!))) as Record<string, unknown>;
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") throw new Error("bad issuer");
  if (claims.aud !== opts.clientId) throw new Error("bad audience");
  if (typeof claims.exp !== "number" || claims.exp < now) throw new Error("token expired");
  if (claims.nonce !== opts.nonce) throw new Error("bad nonce");
  if (claims.email_verified !== true || typeof claims.email !== "string" || typeof claims.sub !== "string") throw new Error("email not verified");
  return { sub: claims.sub, email: claims.email, email_verified: true, name: typeof claims.name === "string" ? claims.name.slice(0, 80) : undefined };
}

export { sha256Hex };
