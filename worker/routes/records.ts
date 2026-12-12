import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { config, type Env } from "../env";
import type { FolderDTO } from "../../shared/types";
import { validateSlug } from "../../shared/slug";
import { all, auditStmt, first, now, parseJson } from "../lib/db";
import { HttpError, badRequest, conflict, notFound, readJson, unavailable } from "../lib/http";
import { payAdvice } from "../../shared/pricing";
import { applyWalletOps } from "../lib/billing/wallet";
import { checkLimit } from "../lib/security/ratelimit";
import { paymentsAvailable, startCheckout, tipsTotalFor } from "../lib/billing/charges";
import { requireOwner, type Owner } from "../lib/auth/identity";
import { cleanText } from "../lib/security/escape";
import { randomId, base64urlDecode } from "../lib/security/crypto";
import { keys, ownedRecord, recordDto, loadSource, saveSource, type RecordRow } from "../lib/records/store";
import { hostRecord, slugAvailable, unhostRecord, uniqueSuggestedSlug } from "../lib/records/hosting";
import { findInZip, zipStream, type ZipEntry } from "../lib/pack/zip";
import { transcriptMarkdown } from "../lib/pack/byoai";
import type { Transcript } from "../lib/stt/types";
import { reportToMarkdown, type DiscrepancyReport } from "../lib/crossref/reconcile";
import { sniff } from "../lib/assets/magic";

export const records = new Hono<AppEnv>();

const FOLDER_COLORS = ["ink", "vermilion", "cobalt", "sage", "amber", "brass"] as const;

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function fileBase(title: string): string {
  // eslint-disable-next-line no-control-regex
  return (title || "inkspool-record").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "inkspool-record";
}

/** Escape LIKE wildcards. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** FTS5 trigram query: each ≥3-char term quoted (no operators from user input). */
export function ftsQuery(q: string): string | null {
  const terms = q.split(/\s+/).map((t) => t.replace(/"/g, "")).filter((t) => [...t].length >= 3);
  return terms.length ? terms.map((t) => `"${t}"`).join(" AND ") : null;
}

records.get("/api/records", async (c) => {
  const owner = requireOwner(c);
  const folder = c.req.query("folder");
  const q = cleanText(c.req.query("q") ?? "", 80);
  const where = ["r.owner_type = ?", "r.owner_id = ?", "r.deleted_at IS NULL"];
  const params: unknown[] = [owner.type, owner.id];
  if (folder === "none") where.push("r.folder_id IS NULL");
  else if (folder) {
    where.push("r.folder_id = ?");
    params.push(folder);
  }
  if (q) {
    const fts = ftsQuery(q);
    const short = q.split(/\s+/).filter((t) => t && [...t].length < 3);
    const conds: string[] = [];
    if (fts) {
      conds.push("r.id IN (SELECT record_id FROM records_fts WHERE records_fts MATCH ?)");
      params.push(fts);
    }
    for (const s of short) {
      conds.push("(r.title LIKE ? ESCAPE '\\' OR r.summary LIKE ? ESCAPE '\\' OR r.tags_json LIKE ? ESCAPE '\\')");
      const p = `%${likeEscape(s)}%`;
      params.push(p, p, p);
    }
    where.push(`(${conds.join(" AND ") || "1=1"})`);
  }
  const sql = `SELECT r.*, j.audio_deleted_at FROM records r LEFT JOIN jobs j ON j.id = r.job_id WHERE ${where.join(" AND ")} ORDER BY r.created_at DESC LIMIT 200`;
  const rows = await all<RecordRow & { audio_deleted_at: number | null }>(c.env.DB, sql, ...params);
  return c.json({ records: await Promise.all(rows.map((r) => recordDto(c.env, r))) });
});

records.get("/api/records/:id", async (c) => {
  const row = await ownedRecord(c.env, c.req.param("id"), requireOwner(c));
  // one jobs read (shared with the DTO), indexed audit lookup, and paid tips total, in parallel
  const [job, audit, tips] = await Promise.all([
    row.job_id
      ? first<{ receipt_json: string | null; payment_method: string | null; audio_deleted_at: number | null; final_cost_micros: number | null }>(c.env.DB, "SELECT receipt_json, payment_method, audio_deleted_at, final_cost_micros FROM jobs WHERE id = ?", row.job_id)
      : Promise.resolve(null),
    row.job_id
      ? first<{ meta_json: string; created_at: number }>(c.env.DB, "SELECT meta_json, created_at FROM audit_logs WHERE target_type = 'job' AND target_id = ? AND action = 'audio.deleted' ORDER BY created_at DESC LIMIT 1", row.job_id)
      : Promise.resolve(null),
    tipsTotalFor(c.env, { recordId: row.id, jobId: row.job_id }),
  ]);
  return c.json({
    record: await recordDto(c.env, { ...row, audio_deleted_at: job?.audio_deleted_at ?? null }),
    receipt: parseJson(job?.receipt_json, null),
    paymentMethod: job?.payment_method ?? null,
    tips,
    audioDeletion: audit ? { at: audit.created_at, ...parseJson<{ keys?: string[]; verified?: boolean }>(audit.meta_json, {}), keys: undefined } : null,
    unlock: row.payment_status === "unpaid" ? unlockInfo(c.env, job?.final_cost_micros ?? 0) : null,
  });
});

/** What unlocking costs: the exact final cost, in the provider's currency (NewebPay: whole TWD, rounded up). */
function unlockInfo(env: Env, totalMicros: number) {
  const cfg = config(env);
  return { totalMicros, pay: payAdvice(totalMicros, cfg.paymentProvider, cfg.usdTwdRate, cfg.rates) };
}

const UnlockBody = z.object({ payment: z.enum(["wallet", "checkout"]) });

/** Pay the exact final cost of a generate-then-pay preview. Wallet: atomic debit + unlock. */
records.post("/api/records/:id/unlock", async (c) => {
  const owner = requireOwner(c);
  const row = await ownedRecord(c.env, c.req.param("id"), owner);
  if (row.payment_status !== "unpaid" || !row.job_id) throw conflict("這份紀錄已經解鎖了", "already_paid");
  const { payment } = await readJson(c, UnlockBody);
  if (!(await checkLimit(c, "auth", `pay:${owner.id}`))) throw new HttpError(429, "rate_limited", "操作太頻繁，請稍後再試");
  const job = (await first<{ id: string; status: string; final_cost_micros: number | null }>(c.env.DB, "SELECT id, status, final_cost_micros FROM jobs WHERE id = ?", row.job_id))!;
  // only a finished, settled preview has a price: before settle final_cost_micros is NULL and a
  // wallet "debit" of 0 would unlock for free (Phase 16 security audit H1)
  if (job.status !== "completed" || job.final_cost_micros == null || job.final_cost_micros <= 0) throw conflict("這份預覽還在整理，完成後才能解鎖", "preview_not_ready");
  const total = job.final_cost_micros;
  if (payment === "wallet") {
    const user = c.get("identity").user;
    if (!user) throw new HttpError(401, "login_required", "使用錢包需要先登入");
    const [ok] = await applyWalletOps(
      c.env.DB,
      [{ userId: user.id, type: "debit", amountMicros: -total, description: `解鎖紀錄 ${row.id.slice(-6)}`, jobId: job.id, idempotencyKey: `unlock:${job.id}` }],
      [
        c.env.DB.prepare("UPDATE records SET payment_status = 'paid', updated_at = ? WHERE id = ? AND payment_status = 'unpaid'").bind(now(), row.id),
        c.env.DB.prepare("UPDATE jobs SET payment_method = 'wallet', payment_status = 'settled', updated_at = ? WHERE id = ?").bind(now(), job.id),
        auditStmt(c.env.DB, { actorType: "user", actorId: user.id, action: "record.unlocked", targetType: "record", targetId: row.id, meta: { method: "wallet", total } }),
      ],
    );
    if (!ok) throw new HttpError(402, "insufficient_balance", "錢包餘額不足，請先儲值或改用單次付款");
    return c.json({ status: "paid" as const });
  }
  if (!paymentsAvailable(c.env)) throw unavailable("付款服務尚未設定", "payments_unconfigured");
  const info = unlockInfo(c.env, total);
  const checkout = await startCheckout(c.env, {
    owner,
    kind: "job",
    jobId: job.id,
    amountCents: info.pay.amount,
    email: c.get("identity").user?.email ?? null,
    productName: "墨軸 Inkspool 紀錄解鎖",
    description: "解鎖完整紀錄、下載、編輯與分享",
    successPath: `/records/${row.id}?unlocked=1`,
    cancelPath: `/records/${row.id}`,
  });
  return c.json({ status: "awaiting_payment" as const, checkoutUrl: checkout.url });
});

const PatchRecord = z.object({
  title: z.string().min(1).max(200).optional(),
  folderId: z.string().nullable().optional(),
  tags: z.array(z.string().max(30)).max(12).optional(),
});

records.patch("/api/records/:id", async (c) => {
  const owner = requireOwner(c);
  const row = await ownedRecord(c.env, c.req.param("id"), owner);
  const body = await readJson(c, PatchRecord);
  if (body.folderId) await ownedFolder(c.env, body.folderId, owner);
  const sets: string[] = ["updated_at = ?"];
  const vals: unknown[] = [now()];
  if (body.title !== undefined) {
    const title = cleanText(body.title, 120);
    if (!title) throw badRequest("標題不能是空的");
    sets.push("title = ?");
    vals.push(title);
    const src = await loadSource(c.env, row.id);
    if (src) await saveSource(c.env, row.id, { ...src, title });
  }
  if (body.folderId !== undefined) {
    sets.push("folder_id = ?");
    vals.push(body.folderId);
  }
  if (body.tags) {
    sets.push("tags_json = ?");
    vals.push(JSON.stringify([...new Set(body.tags.map((t) => cleanText(t, 24)).filter(Boolean))]));
  }
  await c.env.DB.prepare(`UPDATE records SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, row.id).run();
  return c.json({ record: await recordDto(c.env, (await ownedRecord(c.env, row.id, owner))) });
});

records.delete("/api/records/:id", async (c) => {
  const owner = requireOwner(c);
  const row = await ownedRecord(c.env, c.req.param("id"), owner);
  await unhostRecord(c.env, row, owner);
  const listed = [...(await c.env.STORAGE.list({ prefix: `records/${row.id}/` })).objects, ...(await c.env.STORAGE.list({ prefix: `assets/${row.id}/` })).objects].map((o) => o.key);
  if (listed.length) await c.env.STORAGE.delete(listed);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE records SET deleted_at = ?, updated_at = ? WHERE id = ?").bind(now(), now(), row.id),
    c.env.DB.prepare("DELETE FROM records_fts WHERE record_id = ?").bind(row.id),
    auditStmt(c.env.DB, { actorType: owner.type, actorId: owner.id, action: "record.deleted", targetType: "record", targetId: row.id, meta: { objects: listed.length } }),
  ]);
  return c.json({ ok: true });
});

records.get("/api/records/:id/download.html", async (c) => {
  const row = await ownedRecord(c.env, c.req.param("id"), requireOwner(c), c.get("recordRow"));
  const obj = row.html_r2_key ? await c.env.STORAGE.get(row.html_r2_key) : null;
  if (!obj) throw notFound("這份記錄沒有 HTML 檔");
  return new Response(obj.body, { headers: { "Content-Type": "text/html; charset=utf-8", "Content-Disposition": contentDisposition(`${fileBase(row.title)}.html`), "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } });
});

records.get("/api/records/:id/pack.zip", async (c) => {
  const row = await ownedRecord(c.env, c.req.param("id"), requireOwner(c), c.get("recordRow"));
  const obj = row.pack_r2_key ? await c.env.STORAGE.get(row.pack_r2_key) : null;
  if (!obj) throw notFound("這份記錄沒有素材包");
  return new Response(obj.body, { headers: { "Content-Type": "application/zip", "Content-Disposition": contentDisposition(`${fileBase(row.title)}-素材包.zip`), "Cache-Control": "private, no-store" } });
});

records.get("/api/records/:id/prompt", async (c) => {
  const row = await ownedRecord(c.env, c.req.param("id"), requireOwner(c), c.get("recordRow"));
  if (!row.pack_r2_key) throw notFound("這份記錄沒有素材包");
  // PROMPT.md is stored beside the pack (a few KB). Packs built before Phase 8 fall back to a
  // streaming scan that stops at PROMPT.md, so the ZIP is never buffered whole.
  const direct = await c.env.STORAGE.get(keys.packPrompt(row.id));
  if (direct) return c.json({ prompt: await direct.text() }, 200, { "Cache-Control": "private, max-age=300" });
  const obj = await c.env.STORAGE.get(row.pack_r2_key);
  if (!obj) throw notFound("找不到素材包");
  return c.json({ prompt: await findInZip(obj.body, "PROMPT.md", 256 * 1024) }, 200, { "Cache-Control": "private, max-age=300" });
});

records.get("/api/records/:id/report", async (c) => {
  const row = await ownedRecord(c.env, c.req.param("id"), requireOwner(c), c.get("recordRow"));
  const obj = row.report_r2_key ? await c.env.STORAGE.get(row.report_r2_key) : null;
  if (!obj) throw notFound("這份記錄沒有比對報告");
  return new Response(obj.body, { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" } });
});

records.get("/api/records/:id/transcript.md", async (c) => {
  const row = await ownedRecord(c.env, c.req.param("id"), requireOwner(c), c.get("recordRow"));
  const doc = await loadTranscriptDoc(c.env, row);
  if (!doc) throw notFound("這份記錄沒有逐字稿");
  const md = transcriptMarkdown(doc.primary, new Map(Object.entries(doc.speakers ?? {})), "逐字稿");
  return new Response(md, { headers: { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": contentDisposition(`${fileBase(row.title)}-逐字稿.md`), "Cache-Control": "private, no-store" } });
});

async function loadTranscriptDoc(env: Env, row: RecordRow) {
  const obj = row.transcript_r2_key ? await env.STORAGE.get(row.transcript_r2_key) : null;
  return obj ? parseJson<{ primary: Transcript; secondary: Transcript | null; speakers?: Record<string, string> } | null>(await obj.text(), null) : null;
}

// ───────────────────────────── hosting ─────────────────────────────

const HostBody = z.object({
  slug: z.string().max(64).nullable().optional(),
  visibility: z.enum(["unlisted", "public"]).default("unlisted"),
  /** base64url JPEG share card (≤ 700 KB) rendered in the browser */
  ogJpeg: z.string().max(1_000_000).nullable().optional(),
});

records.post("/api/records/:id/host", async (c) => {
  const owner = requireOwner(c);
  const row = await ownedRecord(c.env, c.req.param("id"), owner, c.get("recordRow"));
  const body = await readJson(c, HostBody, 1_100_000);
  let og: Uint8Array | null = null;
  if (body.ogJpeg) {
    og = base64urlDecode(body.ogJpeg);
    if (og.length > 700 * 1024 || sniff(og.subarray(0, 16)) !== "image/jpeg") throw badRequest("分享縮圖必須是 700 KB 以內的 JPEG", "bad_og");
  }
  const result = await hostRecord(c.env, row, { slug: body.slug ?? null, visibility: body.visibility, ogJpeg: og, actor: owner });
  await c.env.DB.prepare("UPDATE records SET published_version = current_version, published_at = ? WHERE id = ?").bind(Date.now(), row.id).run();
  return c.json({ ...result, record: await recordDto(c.env, await ownedRecord(c.env, row.id, owner)) });
});

records.delete("/api/records/:id/host", async (c) => {
  const owner = requireOwner(c);
  const row = await ownedRecord(c.env, c.req.param("id"), owner);
  await unhostRecord(c.env, row, owner);
  return c.json({ ok: true });
});

records.get("/api/slugs/check", async (c) => {
  const slug = c.req.query("slug") ?? "";
  const recordId = c.req.query("record") ?? undefined;
  const v = validateSlug(slug);
  if (!v.ok) return c.json({ ok: false, reason: v.reason });
  return c.json((await slugAvailable(c.env, v.slug, recordId)) ? { ok: true } : { ok: false, reason: "這個短網址已經有人用了" });
});

records.get("/api/records/:id/slug-suggestion", async (c) => {
  const row = await ownedRecord(c.env, c.req.param("id"), requireOwner(c));
  return c.json({ slug: row.hosted_slug ?? (await uniqueSuggestedSlug(c.env, row.title, new Date(row.created_at))) });
});

// ───────────────────────────── folders ─────────────────────────────

async function ownedFolder(env: Env, id: string, owner: Owner) {
  const f = await first<{ id: string }>(env.DB, "SELECT id FROM folders WHERE id = ? AND owner_type = ? AND owner_id = ?", id, owner.type, owner.id);
  if (!f) throw notFound("找不到這個資料夾");
  return f;
}

records.get("/api/folders", async (c) => {
  const owner = requireOwner(c);
  // one GROUP BY gives every folder's count and the unfiled count (audit P12)
  const [rows, counts] = await Promise.all([
    all<{ id: string; name: string; color: FolderDTO["color"]; position: number }>(c.env.DB, "SELECT id, name, color, position FROM folders WHERE owner_type = ? AND owner_id = ? ORDER BY position, created_at", owner.type, owner.id),
    all<{ folder_id: string | null; n: number }>(c.env.DB, "SELECT folder_id, COUNT(*) AS n FROM records WHERE owner_type = ? AND owner_id = ? AND deleted_at IS NULL GROUP BY folder_id", owner.type, owner.id),
  ]);
  const countOf = new Map(counts.map((r) => [r.folder_id, r.n]));
  return c.json({ folders: rows.map((r): FolderDTO => ({ id: r.id, name: r.name, color: r.color, position: r.position, recordCount: countOf.get(r.id) ?? 0 })), unfiledCount: countOf.get(null) ?? 0 });
});

const FolderBody = z.object({ name: z.string().min(1).max(100), color: z.enum(FOLDER_COLORS).default("ink") });

records.post("/api/folders", async (c) => {
  const owner = requireOwner(c);
  const body = await readJson(c, FolderBody);
  const name = cleanText(body.name, 40);
  if (!name) throw badRequest("資料夾名稱不能是空的");
  const count = await first<{ n: number; maxpos: number | null }>(c.env.DB, "SELECT COUNT(*) AS n, MAX(position) AS maxpos FROM folders WHERE owner_type = ? AND owner_id = ?", owner.type, owner.id);
  if ((count?.n ?? 0) >= 100) throw badRequest("資料夾最多 100 個");
  const id = randomId("fld");
  const t = now();
  await c.env.DB.prepare("INSERT INTO folders (id, owner_type, owner_id, name, color, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, owner.type, owner.id, name, body.color, (count?.maxpos ?? -1) + 1, t, t).run();
  return c.json({ folder: { id, name, color: body.color, position: (count?.maxpos ?? -1) + 1, recordCount: 0 } satisfies FolderDTO }, 201);
});

records.patch("/api/folders/:id", async (c) => {
  const owner = requireOwner(c);
  await ownedFolder(c.env, c.req.param("id"), owner);
  const body = await readJson(c, FolderBody.partial().extend({ position: z.number().int().min(0).max(1000).optional() }));
  const sets: string[] = ["updated_at = ?"];
  const vals: unknown[] = [now()];
  if (body.name !== undefined) {
    const name = cleanText(body.name, 40);
    if (!name) throw badRequest("資料夾名稱不能是空的");
    sets.push("name = ?");
    vals.push(name);
  }
  if (body.color) {
    sets.push("color = ?");
    vals.push(body.color);
  }
  if (body.position !== undefined) {
    sets.push("position = ?");
    vals.push(body.position);
  }
  await c.env.DB.prepare(`UPDATE folders SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, c.req.param("id")).run();
  return c.json({ ok: true });
});

records.delete("/api/folders/:id", async (c) => {
  const owner = requireOwner(c);
  await ownedFolder(c.env, c.req.param("id"), owner);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE records SET folder_id = NULL WHERE folder_id = ?").bind(c.req.param("id")),
    c.env.DB.prepare("DELETE FROM folders WHERE id = ?").bind(c.req.param("id")),
  ]);
  return c.json({ ok: true });
});

// ───────────────────────────── export ─────────────────────────────

/** Everything the owner has, streamed as one ZIP (no server-side buffering). */
records.get("/api/library/export.zip", async (c) => {
  const owner = requireOwner(c);
  const env = c.env;
  // unpaid previews are never exported
  const rows = await all<RecordRow>(env.DB, "SELECT * FROM records WHERE owner_type = ? AND owner_id = ? AND deleted_at IS NULL AND payment_status = 'paid' ORDER BY created_at", owner.type, owner.id);
  const folders = new Map((await all<{ id: string; name: string }>(env.DB, "SELECT id, name FROM folders WHERE owner_type = ? AND owner_id = ?", owner.type, owner.id)).map((f) => [f.id, f.name]));
  const entries: ZipEntry[] = [];
  const index: unknown[] = [];
  for (const r of rows) {
    const dir = `${r.folder_id ? fileBase(folders.get(r.folder_id) ?? "資料夾") : "未分類"}/${fileBase(r.title)}-${r.id.slice(-6)}`;
    const add = (path: string, key: string | null, compress = true) => {
      if (key) entries.push({ path: `${dir}/${path}`, data: async () => (await env.STORAGE.get(key))?.body ?? new Response("").body!, compress });
    };
    add("index.html", r.html_r2_key);
    add("pack.zip", r.pack_r2_key, false);
    add("report.json", r.report_r2_key);
    add("transcript.json", r.transcript_r2_key);
    entries.push({
      path: `${dir}/transcript.md`,
      data: async () => {
        const doc = await loadTranscriptDoc(env, r);
        const md = doc ? transcriptMarkdown(doc.primary, new Map(Object.entries(doc.speakers ?? {})), r.title) : "";
        return new Response(md).body!;
      },
    });
    entries.push({
      path: `${dir}/report.md`,
      data: async () => {
        const obj = r.report_r2_key ? await env.STORAGE.get(r.report_r2_key) : null;
        const rep = obj ? parseJson<DiscrepancyReport | null>(await obj.text(), null) : null;
        return new Response(rep ? reportToMarkdown(rep, new Map()) : "").body!;
      },
    });
    const meta = { id: r.id, title: r.title, summary: r.summary, tags: parseJson(r.tags_json, []), mode: r.mode, folder: r.folder_id ? folders.get(r.folder_id) : null, createdAt: new Date(r.created_at).toISOString(), shortUrl: r.hosted_slug ? new URL(`/s/${r.hosted_slug}`, config(env).appUrl).toString() : null };
    index.push({ ...meta, path: dir });
    entries.push({ path: `${dir}/metadata.json`, data: JSON.stringify(meta, null, 2) });
  }
  entries.unshift({ path: "README.txt", data: `墨軸 Inkspool 完整匯出\n匯出時間：${new Date().toISOString()}\n共 ${rows.length} 份記錄。每個 index.html 都可以離線打開。\n` });
  entries.push({ path: "index.json", data: JSON.stringify(index, null, 2) });
  await auditStmt(env.DB, { actorType: owner.type, actorId: owner.id, action: "library.exported", meta: { records: rows.length } }).run();
  return new Response(zipStream(entries), { headers: { "Content-Type": "application/zip", "Content-Disposition": contentDisposition(`inkspool-export-${new Date().toISOString().slice(0, 10)}.zip`), "Cache-Control": "private, no-store" } });
});

export { contentDisposition, fileBase };
