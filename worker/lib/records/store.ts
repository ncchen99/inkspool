import type { Env } from "../../env";
import { config } from "../../env";
import type { Mode } from "../../../shared/pricing";
import type { OwnerType, RecordDTO, Visibility } from "../../../shared/types";
import { first, now, parseJson } from "../db";
import { dataUri } from "../assets/images";
import { buildStandaloneHtml } from "../generation/standalone";
import { readAll } from "../storage/r2stream";
import { notFound } from "../http";

/** Editable source of a record. The standalone HTML is always rebuilt from this. */
export interface RecordSource {
  version: 1;
  title: string;
  description: string;
  lang: string;
  article: string;
  style: string;
  /** asset id → R2 key + mime */
  assets: Record<string, { key: string; mime: string }>;
  eventDate: string | null;
}

export interface RecordRow {
  id: string;
  owner_type: OwnerType;
  owner_id: string;
  job_id: string | null;
  folder_id: string | null;
  kind: "html" | "pack";
  mode: Mode;
  title: string;
  summary: string;
  tags_json: string;
  language: string;
  event_date: string | null;
  html_r2_key: string | null;
  transcript_r2_key: string | null;
  report_r2_key: string | null;
  pack_r2_key: string | null;
  og_r2_key: string | null;
  size_bytes: number;
  visibility: Visibility;
  hosted_slug: string | null;
  discrepancy_count: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  /** 'unpaid' for generate-then-pay previews (migration 0005) */
  payment_status?: "unpaid" | "paid";
}

export const keys = {
  source: (id: string) => `records/${id}/source.json`,
  html: (id: string) => `records/${id}/index.html`,
  transcript: (id: string) => `records/${id}/transcript.json`,
  report: (id: string) => `records/${id}/report.json`,
  pack: (id: string) => `records/${id}/pack.zip`,
  /** PROMPT.md stored beside the pack so the record page never has to open the ZIP */
  packPrompt: (id: string) => `records/${id}/PROMPT.md`,
  og: (id: string) => `records/${id}/og.jpg`,
  asset: (id: string, assetId: string, ext: string) => `assets/${id}/${assetId}.${ext}`,
  hosted: (slug: string, file: "index.html" | "og.jpg") => `hosted/${slug}/${file}`,
};

export async function getRecordRow(env: Env, id: string): Promise<RecordRow | null> {
  if (!/^rec_[a-z2-9]{20}$/.test(id)) return null;
  return first<RecordRow>(env.DB, "SELECT * FROM records WHERE id = ? AND deleted_at IS NULL", id);
}

/** Load a record owned by `owner`; 404 (not 403) for other owners so ids can't be probed. */
export async function ownedRecord(env: Env, id: string, owner: { type: OwnerType; id: string }, prefetched?: RecordRow | null): Promise<RecordRow> {
  // the paywall middleware already read this row for gated paths (audit P7); same owner rules apply
  const row = prefetched && prefetched.id === id && prefetched.deleted_at == null ? prefetched : await getRecordRow(env, id);
  if (!row || row.owner_type !== owner.type || row.owner_id !== owner.id) throw notFound("找不到這份記錄");
  return row;
}

export async function loadSource(env: Env, id: string): Promise<RecordSource | null> {
  const obj = await env.STORAGE.get(keys.source(id));
  if (!obj) return null;
  return parseJson<RecordSource | null>(await obj.text(), null);
}

export async function saveSource(env: Env, id: string, source: RecordSource): Promise<void> {
  await env.STORAGE.put(keys.source(id), JSON.stringify(source), { httpMetadata: { contentType: "application/json" } });
}

/**
 * Fetch the used assets from R2 and inline them as data URIs: a pool of 6 workers, each taking the
 * next asset as soon as it is free, so one slow image no longer holds back a whole batch (audit P8).
 */
export async function assetDataUris(env: Env, source: RecordSource, onlyIds?: Set<string>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const wanted = Object.entries(source.assets).filter(([id]) => !onlyIds || onlyIds.has(id));
  let next = 0;
  const worker = async () => {
    while (next < wanted.length) {
      const [id, a] = wanted[next++]!;
      const obj = await env.STORAGE.get(a.key);
      if (obj) out[id] = dataUri(a.mime, await readAll(obj.body, 12 * 1024 * 1024));
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, wanted.length) }, worker));
  // same key order as the source (callers only look up by id, but keep output deterministic)
  return Object.fromEntries(wanted.filter(([id]) => id in out).map(([id]) => [id, out[id]!]));
}

/** UTF-8 byte length without allocating an encoded copy of a multi-MB string. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

export interface BuildOptions {
  canonicalUrl?: string | null;
  ogImageUrl?: string | null;
  noindex?: boolean;
}

export async function buildRecordHtml(env: Env, source: RecordSource, opts: BuildOptions = {}): Promise<string> {
  const used = new Set([...source.article.matchAll(/\{\{asset:([A-Za-z0-9_-]{1,40})\}\}/g)].map((m) => m[1]!));
  return buildStandaloneHtml({
    title: source.title,
    description: source.description,
    lang: source.lang,
    articleHtml: source.article,
    extraCss: source.style,
    assets: await assetDataUris(env, source, used),
    canonicalUrl: opts.canonicalUrl ?? null,
    ogImageUrl: opts.ogImageUrl ?? null,
    publishedDate: source.eventDate,
    noindex: opts.noindex ?? true,
  });
}

/** Rebuild and store the offline standalone file; returns its size. */
export async function writeStandalone(env: Env, id: string, source: RecordSource): Promise<number> {
  const html = await buildRecordHtml(env, source);
  await env.STORAGE.put(keys.html(id), html, { httpMetadata: { contentType: "text/html; charset=utf-8" } });
  return utf8Length(html);
}

export function shortUrl(env: Env, slug: string | null): string | null {
  return slug ? new URL(`/s/${slug}`, config(env).appUrl).toString() : null;
}

/**
 * Rows from list queries carry `audio_deleted_at` via a LEFT JOIN, so the DTO needs no extra query
 * (the Library used to run one query per record: up to 201 per load).
 */
export async function recordDto(env: Env, r: RecordRow & { audio_deleted_at?: number | null }): Promise<RecordDTO> {
  const job = "audio_deleted_at" in r ? { audio_deleted_at: r.audio_deleted_at ?? null } : r.job_id ? await first<{ audio_deleted_at: number | null }>(env.DB, "SELECT audio_deleted_at FROM jobs WHERE id = ?", r.job_id) : null;
  return {
    id: r.id,
    kind: r.kind,
    mode: r.mode,
    title: r.title,
    summary: r.summary,
    tags: parseJson<string[]>(r.tags_json, []),
    language: r.language,
    folderId: r.folder_id,
    visibility: r.visibility,
    hostedSlug: r.hosted_slug,
    shortUrl: shortUrl(env, r.hosted_slug),
    sizeBytes: r.size_bytes,
    discrepancyCount: r.discrepancy_count,
    jobId: r.job_id,
    audioDeletedAt: job?.audio_deleted_at ?? null,
    hasOg: !!r.og_r2_key,
    paymentStatus: r.payment_status === "unpaid" ? "unpaid" : "paid",
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function touchRecord(env: Env, id: string, fields: Partial<Pick<RecordRow, "title" | "summary" | "tags_json" | "size_bytes">>): Promise<void> {
  const sets: string[] = ["updated_at = ?"];
  const vals: unknown[] = [now()];
  for (const [k, v] of Object.entries(fields)) {
    sets.push(`${k} = ?`);
    vals.push(v);
  }
  await env.DB.prepare(`UPDATE records SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, id).run();
}
