import { config, type Env } from "../../env";
import { suggestSlug, validateSlug } from "../../../shared/slug";
import type { Visibility } from "../../../shared/types";
import { auditStmt, first, now } from "../db";
import { conflict, badRequest } from "../http";
import { randomId } from "../security/crypto";
import { cleanText } from "../security/escape";
import { buildRecordHtml, keys, loadSource, type RecordRow } from "./store";

export interface ShortLinkKV {
  recordId: string;
  slug: string;
  title: string;
  description: string;
  visibility: "unlisted" | "public";
  hasOg: boolean;
  updatedAt: number;
}

export const kvKey = (slug: string) => `slug:${slug.toLowerCase()}`;

export async function slugAvailable(env: Env, slug: string, recordId?: string): Promise<boolean> {
  const row = await first<{ record_id: string }>(env.DB, "SELECT record_id FROM short_links WHERE slug_lower = ?", slug.toLowerCase());
  return !row || row.record_id === recordId;
}

/** Random part of suggested slugs: 10 chars of [a-z2-9] = 50 bits, so unlisted links can't be enumerated. */
export const SLUG_SUFFIX_LENGTH = 10;

/**
 * Suggested share slugs always end in an unguessable suffix (`Book-Club-1126-k3m9x2q7ha`). Readable
 * prefixes like `Record-1126` alone were enumerable (~366 guesses per year of unlisted records).
 * People who want a vanity slug can still type one.
 */
export async function uniqueSuggestedSlug(env: Env, title: string, at: Date): Promise<string> {
  let slug = suggestSlug(title, at, randomId("", SLUG_SUFFIX_LENGTH));
  for (let i = 0; i < 6 && !(await slugAvailable(env, slug)); i++) slug = suggestSlug(title, at, randomId("", SLUG_SUFFIX_LENGTH));
  return slug;
}

export interface HostOptions {
  slug?: string | null;
  visibility: "unlisted" | "public";
  /** JPEG bytes of the share card rendered in the browser */
  ogJpeg?: Uint8Array | null;
  actor: { type: "user" | "guest" | "system"; id: string };
}

/**
 * Publish (or republish) a record to /s/<slug>: build the standalone HTML with absolute OG URLs,
 * write R2 hosted/<slug>/…, upsert D1 short_links (source of truth) and KV (edge cache).
 * Changing the slug removes the old hosted copy and KV key.
 */
export async function hostRecord(env: Env, record: RecordRow, opts: HostOptions): Promise<{ slug: string; url: string }> {
  if (record.kind !== "html") throw badRequest("素材包不能託管成網頁");
  const cfg = config(env);
  let slug = record.hosted_slug ?? null;
  if (opts.slug) {
    const v = validateSlug(opts.slug);
    if (!v.ok) throw badRequest(v.reason, "bad_slug");
    slug = v.slug;
  }
  slug ??= await uniqueSuggestedSlug(env, record.title, new Date(record.created_at));
  if (!(await slugAvailable(env, slug, record.id))) throw conflict("這個短網址已經有人用了，換一個試試", "slug_taken");

  const source = await loadSource(env, record.id);
  if (!source) throw badRequest("找不到這份記錄的內容");
  const url = new URL(`/s/${slug}`, cfg.appUrl).toString();
  if (opts.ogJpeg) {
    await env.STORAGE.put(keys.og(record.id), opts.ogJpeg, { httpMetadata: { contentType: "image/jpeg" } });
  }
  const ogKey = opts.ogJpeg ? keys.og(record.id) : record.og_r2_key;
  const ogImageUrl = ogKey ? `${url}/og.jpg` : new URL("/og-default.png", cfg.appUrl).toString();
  const html = await buildRecordHtml(env, source, { canonicalUrl: url, ogImageUrl, noindex: opts.visibility !== "public" });

  const old = record.hosted_slug && record.hosted_slug !== slug ? record.hosted_slug : null;
  const t = now();
  const title = cleanText(record.title, 120);
  const description = cleanText(record.summary || source.description, 200);
  // Claim the slug in D1 (the source of truth) BEFORE touching R2/KV. The upsert only updates a row
  // this record already owns, so two owners racing for one new slug can't overwrite each other.
  let claimed: number;
  try {
    const res = await env.DB.prepare(
      `INSERT INTO short_links (slug, slug_lower, record_id, owner_type, owner_id, visibility, title, description, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET visibility = excluded.visibility, title = excluded.title, description = excluded.description, updated_at = excluded.updated_at
       WHERE short_links.record_id = excluded.record_id`,
    )
      .bind(slug, slug.toLowerCase(), record.id, record.owner_type, record.owner_id, opts.visibility, title, description, t, t)
      .run();
    claimed = res.meta.changes ?? 0;
  } catch {
    claimed = 0; // slug_lower uniqueness: a case variant belongs to someone else
  }
  if (claimed !== 1) throw conflict("這個短網址已經有人用了，換一個試試", "slug_taken");
  await env.STORAGE.put(keys.hosted(slug, "index.html"), html, { httpMetadata: { contentType: "text/html; charset=utf-8" } });
  if (ogKey) {
    const og = await env.STORAGE.get(ogKey);
    if (og) await env.STORAGE.put(keys.hosted(slug, "og.jpg"), og.body, { httpMetadata: { contentType: "image/jpeg" } });
  }
  await env.DB.batch([
    ...(old ? [env.DB.prepare("DELETE FROM short_links WHERE slug_lower = ?").bind(old.toLowerCase())] : []),
    env.DB.prepare("UPDATE records SET hosted_slug = ?, visibility = ?, og_r2_key = ?, updated_at = ? WHERE id = ?").bind(slug, opts.visibility as Visibility, ogKey ?? null, t, record.id),
    auditStmt(env.DB, { actorType: opts.actor.type, actorId: opts.actor.id, action: "record.hosted", targetType: "record", targetId: record.id, meta: { slug, visibility: opts.visibility } }),
  ]);
  const kv: ShortLinkKV = { recordId: record.id, slug, title, description, visibility: opts.visibility, hasOg: !!ogKey, updatedAt: t };
  await env.SHORTLINKS.put(kvKey(slug), JSON.stringify(kv));
  if (old) {
    await env.SHORTLINKS.delete(kvKey(old));
    await env.STORAGE.delete([keys.hosted(old, "index.html"), keys.hosted(old, "og.jpg")]);
  }
  return { slug, url };
}

export async function unhostRecord(env: Env, record: RecordRow, actor: { type: "user" | "guest"; id: string }): Promise<void> {
  const slug = record.hosted_slug;
  if (!slug) return;
  await env.SHORTLINKS.delete(kvKey(slug));
  await env.STORAGE.delete([keys.hosted(slug, "index.html"), keys.hosted(slug, "og.jpg")]);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM short_links WHERE slug_lower = ?").bind(slug.toLowerCase()),
    env.DB.prepare("UPDATE records SET hosted_slug = NULL, visibility = 'private', updated_at = ? WHERE id = ?").bind(now(), record.id),
    auditStmt(env.DB, { actorType: actor.type, actorId: actor.id, action: "record.unhosted", targetType: "record", targetId: record.id, meta: { slug } }),
  ]);
}

/** KV first (edge-fast), D1 as the source of truth on a miss (KV is eventually consistent). */
export async function resolveSlug(env: Env, slug: string): Promise<ShortLinkKV | null> {
  if (!validateSlug(slug).ok) return null;
  const cached = await env.SHORTLINKS.get<ShortLinkKV>(kvKey(slug), "json");
  if (cached) return cached;
  const row = await first<{ record_id: string; slug: string; title: string; description: string; visibility: "unlisted" | "public"; updated_at: number }>(
    env.DB,
    "SELECT record_id, slug, title, description, visibility, updated_at FROM short_links WHERE slug_lower = ?",
    slug.toLowerCase(),
  );
  if (!row) return null;
  const rec = await first<{ og_r2_key: string | null }>(env.DB, "SELECT og_r2_key FROM records WHERE id = ? AND deleted_at IS NULL", row.record_id);
  if (!rec) return null;
  const kv: ShortLinkKV = { recordId: row.record_id, slug: row.slug, title: row.title, description: row.description, visibility: row.visibility, hasOg: !!rec.og_r2_key, updatedAt: row.updated_at };
  await env.SHORTLINKS.put(kvKey(slug), JSON.stringify(kv));
  return kv;
}
