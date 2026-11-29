/**
 * Short-link slugs: Title-Case words joined by hyphens, e.g. `Tech-Book-Club-1129`.
 * Rules: 3–64 chars, ASCII letters/digits/hyphen, starts and ends alphanumeric, no "--",
 * case-insensitively unique (enforced by D1 `slug_lower`), not reserved.
 */
export const SLUG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?!-)){1,62}[A-Za-z0-9]$/;

export const RESERVED_SLUGS = new Set([
  "api", "admin", "app", "assets", "auth", "dev", "healthz", "login", "logout", "new", "og", "r", "s",
  "static", "www", "inkspool", "moku", "help", "about", "privacy", "terms", "wallet", "library", "settings",
]);

export type SlugCheck = { ok: true; slug: string } | { ok: false; reason: string };

export function validateSlug(input: string): SlugCheck {
  const slug = input.trim();
  if (slug.length < 3) return { ok: false, reason: "短網址至少要 3 個字元" };
  if (slug.length > 64) return { ok: false, reason: "短網址最多 64 個字元" };
  if (!SLUG_RE.test(slug)) return { ok: false, reason: "只能用英文字母、數字和單一連字號，頭尾不能是連字號" };
  if (RESERVED_SLUGS.has(slug.toLowerCase())) return { ok: false, reason: "這個短網址保留給系統使用" };
  return { ok: true, slug };
}

const toTitle = (w: string) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

/**
 * Suggest a Title-Case slug from a record title. Latin words are kept (max 5); CJK-only titles fall
 * back to `Record`. The MMDD suffix follows the user's convention (e.g. `Resonance-Meeting-1126`).
 */
export function suggestSlug(title: string, date: Date, randomSuffix?: string): string {
  const words = (title.normalize("NFKD").match(/[A-Za-z0-9]+/g) ?? [])
    .filter((w) => !/^\d+$/.test(w) || w.length <= 4)
    .slice(0, 5)
    .map(toTitle);
  const mmdd = `${String(date.getUTCMonth() + 1).padStart(2, "0")}${String(date.getUTCDate()).padStart(2, "0")}`;
  const parts = words.length > 0 ? words : ["Record"];
  if (!parts.includes(mmdd)) parts.push(mmdd);
  if (randomSuffix) parts.push(randomSuffix);
  let slug = parts.join("-").slice(0, 64).replace(/-+$/, "");
  if (!validateSlug(slug).ok) slug = `Record-${mmdd}${randomSuffix ? `-${randomSuffix}` : ""}`;
  return slug;
}
