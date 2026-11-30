/**
 * Sign-in email policy (docs/PHASE9_UI_DISTILL_AND_HYBRID_WRITER_SPEC.md §7). Shared by the Login form
 * (instant feedback) and POST /api/auth/email/start (enforced before any challenge or email).
 *
 * Allowlist first: major global and Taiwan providers plus academic and government suffixes. An explicit
 * disposable denylist is checked before everything, as defence in depth. EMAIL_ALLOWLIST_EXTRA
 * (comma-separated domains) admits company domains without a redeploy.
 */

export const TRUSTED_DOMAINS: readonly string[] = [
  // global
  "gmail.com", "googlemail.com", "icloud.com", "me.com", "mac.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "yahoo.com", "yahoo.com.tw", "yahoo.co.jp", "proton.me", "protonmail.com", "pm.me", "fastmail.com", "hey.com", "zoho.com",
  "aol.com", "gmx.com", "gmx.net",
  // Taiwan and regional
  "pchome.com.tw", "msa.hinet.net", "hinet.net", "seed.net.tw", "kimo.com", "naver.com", "163.com", "126.com", "qq.com",
];

/** Any subdomain under these suffixes (e.g. gs.ncku.edu.tw, mit.edu, ox.ac.uk, moe.gov.tw). */
export const TRUSTED_SUFFIXES: readonly string[] = ["edu.tw", "edu", "ac.jp", "ac.uk", "gov.tw"];

export const DISPOSABLE_DOMAINS: readonly string[] = [
  "mailinator.com", "guerrillamail.com", "guerrillamail.net", "guerrillamailblock.com", "10minutemail.com", "tempmail.com",
  "temp-mail.org", "yopmail.com", "yopmail.net", "sharklasers.com", "grr.la", "throwaway.email", "getnada.com", "trashmail.com",
  "maildrop.cc", "dispostable.com", "fakeinbox.com", "mohmal.com", "burnermail.io", "emailondeck.com", "mintemail.com",
  "mailnesia.com", "moakt.com", "tempail.com", "spamgourmet.com", "33mail.com", "inboxkitten.com", "minuteinbox.com",
];

export type EmailPolicyResult = { ok: true; domain: string } | { ok: false; reason: "invalid" | "disposable" | "unsupported" };

/** Parse EMAIL_ALLOWLIST_EXTRA ("acme.com, example.org"). */
export function parseExtraDomains(raw: string | undefined | null): string[] {
  return (raw ?? "")
    .split(/[,\s]+/)
    .map((d) => d.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, ""))
    .filter((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d));
}

const matches = (domain: string, entry: string) => domain === entry || domain.endsWith(`.${entry}`);

export function checkEmailDomain(email: string, extra: readonly string[] = []): EmailPolicyResult {
  const at = email.trim().toLowerCase().lastIndexOf("@");
  const domain = at > 0 ? email.trim().toLowerCase().slice(at + 1).replace(/\.$/, "") : "";
  if (!domain || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return { ok: false, reason: "invalid" };
  if (DISPOSABLE_DOMAINS.some((d) => matches(domain, d))) return { ok: false, reason: "disposable" };
  // exact provider domains only (no subdomains of gmail.com etc.), but any depth under academic suffixes
  if (TRUSTED_DOMAINS.includes(domain) || extra.includes(domain)) return { ok: true, domain };
  if (TRUSTED_SUFFIXES.some((s) => domain.endsWith(`.${s}`))) return { ok: true, domain };
  return { ok: false, reason: "unsupported" };
}
