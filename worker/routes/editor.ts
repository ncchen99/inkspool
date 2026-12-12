import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app";
import { config, type Env } from "../env";
import { claudeCostMicros } from "../../shared/pricing";
import { all, auditStmt, first, now, parseJson } from "../lib/db";
import { HttpError, badRequest, conflict, notFound, readJson, tooLarge, unavailable } from "../lib/http";
import { ownerOf, requireOwner, type Owner } from "../lib/auth/identity";
import { cleanText } from "../lib/security/escape";
import { randomId } from "../lib/security/crypto";
import { userHtmlHeaders } from "../lib/security/csp";
import { checkLimit, d1Limit } from "../lib/security/ratelimit";
import { releaseDailyBudget, reserveDailyBudget } from "../lib/security/guards";
import { sniff } from "../lib/assets/magic";
import { dataUri } from "../lib/assets/images";
import { imageSize, MAX_IMAGE_EDGE } from "../lib/assets/images";
import { buildStandaloneHtml } from "../lib/generation/standalone";
import { sanitizeHtml } from "../lib/generation/sanitize";
import { assetDataUris, keys, loadSource, ownedRecord, recordDto, saveSource, type RecordRow } from "../lib/records/store";
import { hostRecord } from "../lib/records/hosting";
import { applyBlockOps, listBlocks, PatchError, type BlockOp } from "../lib/editor/blocks";
import { ContentError, inlineAssetsForEdit, normaliseEditedArticle } from "../lib/editor/content";
import { createRevision, ensureInitialRevision, restoreRevision, saveContent, type RevisionRow } from "../lib/editor/revisions";
import { withBridge } from "../lib/editor/bridge";
import { claudeClientOptions } from "../lib/providers";
import { ClaudeReviser, MockReviser, RevisionError, estimateRevision, type Reviser, type RevisionScope } from "../lib/editor/reviser";
import { chargeRevision, owedMicros, preflight, releaseReservation } from "../lib/editor/billing";
import { compactLines } from "../lib/stt/segments";
import type { Transcript } from "../lib/stt/types";

export const editor = new Hono<AppEnv>();

/** Whole-document AI revisions read the entire article; above this the editor asks for a block (audit H1). */
export const MAX_DOCUMENT_REVISION_CHARS = 600_000;

interface EditorRow extends RecordRow {
  current_version: number;
  published_version: number | null;
  published_at: number | null;
  content_rev: number;
  dirty: number;
}

async function editable(env: Env, id: string, owner: Owner, prefetched?: RecordRow | null): Promise<EditorRow> {
  const row = (await ownedRecord(env, id, owner, prefetched)) as EditorRow;
  if (row.kind !== "html") throw badRequest("素材包沒有可編輯的內容");
  return row;
}

function reviser(env: Env): Reviser {
  if (config(env).mock) return new MockReviser();
  const opts = claudeClientOptions(env);
  if (!opts) throw unavailable("AI 修改尚未設定（缺少 ANTHROPIC_API_KEY 或 Bedrock 設定）。手動編輯可以照常使用。", "generator_unconfigured");
  return new ClaudeReviser(opts);
}

async function editorState(env: Env, row: EditorRow, owner: Owner) {
  // three independent reads in parallel (audit P3)
  const [freshRow, walletRow, owed] = await Promise.all([
    first<EditorRow>(env.DB, "SELECT * FROM records WHERE id = ?", row.id),
    owner.type === "user" ? first<{ wallet_balance_micros: number }>(env.DB, "SELECT wallet_balance_micros FROM users WHERE id = ?", owner.id) : Promise.resolve(null),
    owedMicros(env, owner),
  ]);
  const fresh = freshRow!;
  const wallet = walletRow?.wallet_balance_micros ?? 0;
  return {
    record: await recordDto(env, fresh),
    rev: fresh.content_rev,
    currentVersion: fresh.current_version,
    publishedVersion: fresh.published_version,
    dirty: !!fresh.dirty,
    unpublished: !!fresh.hosted_slug && (fresh.dirty === 1 || (fresh.published_version ?? 0) < fresh.current_version),
    owedMicros: owed,
    walletMicros: wallet,
  };
}

editor.get("/api/records/:id/editor", async (c) => {
  const owner = requireOwner(c);
  const row = await editable(c.env, c.req.param("id"), owner, c.get("recordRow"));
  await ensureInitialRevision(c.env, row.id);
  return c.json(await editorState(c.env, row, owner));
});

/** The editable document, sandboxed exactly like the viewer, plus the editor bridge. */
editor.get("/r/:id/edit", async (c) => {
  const owner = ownerOf(c.get("identity"));
  const row = owner ? await editable(c.env, c.req.param("id"), owner, c.get("recordRow")).catch(() => null) : null;
  if (!row) return c.text("Not found", 404);
  const source = await loadSource(c.env, row.id);
  if (!source) return c.text("Not found", 404);
  const article = inlineAssetsForEdit(source.article, await assetDataUris(c.env, source));
  const html = buildStandaloneHtml({ title: source.title, description: source.description, lang: source.lang, articleHtml: article, extraCss: source.style, colophon: false, noindex: true, toc: false });
  return new Response(withBridge(html, new URL(c.req.url).origin), { headers: { ...userHtmlHeaders({ frameable: true, noindex: true }), "Cache-Control": "private, no-store" } });
});

const ContentBody = z.object({
  article: z.string().min(20).max(7_000_000),
  title: z.string().max(200).optional(),
  baseRev: z.number().int().positive(),
  checkpoint: z.boolean().default(false),
  summary: z.string().max(200).optional(),
});

editor.put("/api/records/:id/content", async (c) => {
  const owner = requireOwner(c);
  const row = await editable(c.env, c.req.param("id"), owner, c.get("recordRow"));
  const body = await readJson(c, ContentBody, 7_200_000);
  if (body.baseRev !== row.content_rev) throw conflict("這份記錄在別的分頁被修改過了，請重新載入後再編輯", "stale_rev");
  const source = await loadSource(c.env, row.id);
  if (!source) throw notFound();
  let article: string;
  try {
    article = normaliseEditedArticle(body.article, new Set(Object.keys(source.assets)));
  } catch (e) {
    if (e instanceof ContentError) throw badRequest(e.message, "bad_content");
    throw e;
  }
  const title = body.title !== undefined ? cleanText(body.title, 120) || source.title : source.title;
  const next = { ...source, article, title };
  const { rev } = await saveContent(c.env, row.id, next, { dirty: true });
  let revision: RevisionRow | null = null;
  if (body.checkpoint) revision = await createRevision(c.env, row.id, next, "manual", cleanText(body.summary ?? "手動修改", 120));
  return c.json({ ...(await editorState(c.env, row, owner)), rev, revision });
});

editor.post("/api/records/:id/checkpoint", async (c) => {
  const owner = requireOwner(c);
  const row = await editable(c.env, c.req.param("id"), owner, c.get("recordRow"));
  const body = await readJson(c, z.object({ summary: z.string().max(200).optional() }));
  let revision: RevisionRow | null = null;
  if (row.dirty) {
    const source = await loadSource(c.env, row.id);
    if (source) revision = await createRevision(c.env, row.id, source, "manual", cleanText(body.summary ?? "手動修改", 120));
  }
  return c.json({ ...(await editorState(c.env, row, owner)), revision });
});

/** Inline image from the editor toolbar: raw image body, magic-byte checked, ≤ 8 MB, ≤ 6000 px. */
editor.post("/api/records/:id/assets", async (c) => {
  const owner = requireOwner(c);
  const row = await editable(c.env, c.req.param("id"), owner, c.get("recordRow"));
  if (!(await checkLimit(c, "upload", `asset:${owner.id}`))) throw new HttpError(429, "rate_limited", "上傳太頻繁");
  const len = Number(c.req.header("content-length") ?? "0");
  if (!len || len > 8 * 1024 * 1024) throw tooLarge("圖片上限 8 MB");
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.length > 8 * 1024 * 1024) throw tooLarge("圖片上限 8 MB");
  const type = sniff(bytes.subarray(0, 64));
  if (type !== "image/jpeg" && type !== "image/png" && type !== "image/webp") throw badRequest("只接受 JPG、PNG、WEBP 圖片", "bad_file_type");
  const dim = imageSize(type, bytes.subarray(0, 4096));
  if (dim && (dim.width > MAX_IMAGE_EDGE || dim.height > MAX_IMAGE_EDGE)) throw badRequest(`圖片邊長超過 ${MAX_IMAGE_EDGE}px`, "image_too_large");
  const source = await loadSource(c.env, row.id);
  if (!source) throw notFound();
  if (Object.keys(source.assets).length >= 200) throw badRequest("這份記錄的圖片太多了");
  const id = `u${randomId("", 8)}`;
  const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
  const key = keys.asset(row.id, id, ext);
  await c.env.STORAGE.put(key, bytes, { httpMetadata: { contentType: type } });
  await saveSource(c.env, row.id, { ...source, assets: { ...source.assets, [id]: { key, mime: type } } });
  await auditStmt(c.env.DB, { actorType: owner.type, actorId: owner.id, action: "record.asset_added", targetType: "record", targetId: row.id, meta: { id, size: bytes.length } }).run();
  return c.json({ id, src: dataUri(type, bytes) }, 201);
});

editor.get("/api/records/:id/revisions", async (c) => {
  const owner = requireOwner(c);
  const row = await editable(c.env, c.req.param("id"), owner, c.get("recordRow"));
  await ensureInitialRevision(c.env, row.id);
  const rows = await all<RevisionRow>(c.env.DB, "SELECT * FROM record_revisions WHERE record_id = ? ORDER BY version_number DESC LIMIT 200", row.id);
  const fresh = (await first<EditorRow>(c.env.DB, "SELECT * FROM records WHERE id = ?", row.id))!;
  return c.json({
    currentVersion: fresh.current_version,
    publishedVersion: fresh.published_version,
    dirty: !!fresh.dirty,
    revisions: rows.map((r) => ({ id: r.id, version: r.version_number, source: r.source, summary: r.summary, costMicros: r.cost_micro_usd, createdAt: r.created_at })),
  });
});

editor.post("/api/records/:id/revisions/:version/restore", async (c) => {
  const owner = requireOwner(c);
  const row = await editable(c.env, c.req.param("id"), owner, c.get("recordRow"));
  const version = Number(c.req.param("version"));
  if (!Number.isInteger(version) || version < 1) throw badRequest("版本號碼不正確");
  const exists = await first<{ id: string }>(c.env.DB, "SELECT id FROM record_revisions WHERE record_id = ? AND version_number = ?", row.id, version);
  if (!exists) throw notFound("找不到這個版本");
  if (row.dirty) {
    const src = await loadSource(c.env, row.id);
    if (src) await createRevision(c.env, row.id, src, "manual", "還原前的手動修改");
  }
  const revision = await restoreRevision(c.env, row.id, version, owner);
  return c.json({ ...(await editorState(c.env, row, owner)), revision });
});

// ───────────────────────────── AI revision chat ─────────────────────────────

async function transcriptFor(env: Env, row: RecordRow): Promise<string> {
  const obj = row.transcript_r2_key ? await env.STORAGE.get(row.transcript_r2_key) : null;
  const doc = obj ? parseJson<{ primary: Transcript; speakers?: Record<string, string> } | null>(await obj.text(), null) : null;
  if (!doc) return "（沒有逐字稿）";
  return compactLines(doc.primary.segments, new Map(Object.entries(doc.speakers ?? {})));
}

editor.get("/api/records/:id/chat", async (c) => {
  const owner = requireOwner(c);
  const row = await editable(c.env, c.req.param("id"), owner, c.get("recordRow"));
  const rows = await all<{ id: string; role: string; scope: string; target_block_id: string | null; selected_text: string | null; content: string; revision_id: string | null; cost_micro_usd: number; status: string; created_at: number; version_number: number | null }>(
    c.env.DB,
    `SELECT m.*, r.version_number FROM record_chat_messages m LEFT JOIN record_revisions r ON r.id = m.revision_id
      WHERE m.record_id = ? ORDER BY m.created_at, m.rowid LIMIT 400`,
    row.id,
  );
  return c.json({
    messages: rows.map((m) => ({ id: m.id, role: m.role, scope: m.scope, targetBlockId: m.target_block_id, selectedText: m.selected_text, content: m.content, version: m.version_number, costMicros: m.cost_micro_usd, status: m.status, createdAt: m.created_at })),
  });
});

editor.get("/api/records/:id/chat/estimate", async (c) => {
  const owner = requireOwner(c);
  const row = await editable(c.env, c.req.param("id"), owner, c.get("recordRow"));
  const scope: RevisionScope = c.req.query("scope") === "block" ? "block" : "document";
  const source = await loadSource(c.env, row.id);
  if (!source) throw notFound();
  const est = estimateRevision({ scope, article: source.article, transcript: await transcriptFor(c.env, row), targetBlockId: c.req.query("block") ?? null, model: config(c.env).claudeModel }, config(c.env).rates);
  return c.json({ ...est, usdTwdRate: config(c.env).usdTwdRate });
});

const ChatBody = z.object({
  scope: z.enum(["block", "document"]),
  instruction: z.string().trim().min(2).max(2000),
  targetBlockId: z.string().regex(/^b-[a-z2-9]{8}$/).nullable().optional(),
  selectedText: z.string().max(2000).nullable().optional(),
});

editor.post("/api/records/:id/chat", async (c) => {
  const owner = requireOwner(c);
  const row = await editable(c.env, c.req.param("id"), owner, c.get("recordRow"));
  const body = await readJson(c, ChatBody);
  if (body.scope === "block" && !body.targetBlockId) throw badRequest("請先選取要修改的段落", "no_target");
  if (!(await checkLimit(c, "auth", `ai:${owner.id}`))) throw new HttpError(429, "rate_limited", "AI 修改太頻繁，請稍等一下");
  const cfg = config(c.env);
  const limits = cfg.abuse;
  // per-network ceilings (audit H1): a fresh guest per request no longer resets the AI budget
  const ipHash = c.get("identity").ipHash;
  if (ipHash && limits.aiEditsPerIpMinute > 0 && !(await d1Limit(c.env.DB, `ai-ip-min:${ipHash}`, limits.aiEditsPerIpMinute, 60_000))) throw new HttpError(429, "rate_limited", "AI 修改太頻繁，請稍等一下");
  if (ipHash && limits.aiEditsPerIpDaily > 0 && !(await d1Limit(c.env.DB, `ai-ip-day:${ipHash}`, limits.aiEditsPerIpDaily, 24 * 3600_000))) throw new HttpError(429, "ai_daily_limit", "今天的 AI 修改次數已經用完，明天再來試試；手動編輯可以照常使用");
  const rev = reviser(c.env);
  await ensureInitialRevision(c.env, row.id);
  // the source, the transcript (R2) and the chat history are independent: fetch them together (audit P4)
  const [loaded, transcript, historyDesc] = await Promise.all([
    loadSource(c.env, row.id),
    transcriptFor(c.env, row),
    all<{ role: "user" | "assistant"; content: string }>(c.env.DB, "SELECT role, content FROM record_chat_messages WHERE record_id = ? AND status = 'ok' ORDER BY created_at DESC, rowid DESC LIMIT 8", row.id),
  ]);
  let source = loaded;
  if (!source) throw notFound();
  if (body.targetBlockId && !listBlocks(source.article).some((b) => b.id === body.targetBlockId)) throw badRequest("找不到選取的段落，請重新選取", "bad_target");
  if (body.scope === "document" && source.article.length > MAX_DOCUMENT_REVISION_CHARS) throw new HttpError(413, "document_too_large", "整份文件太長，無法一次交給 AI 修改；請選取一個段落再請 AI 修改");
  const est = estimateRevision({ scope: body.scope, article: source.article, transcript, targetBlockId: body.targetBlockId ?? null, model: cfg.claudeModel }, cfg.rates);
  // worst-case cost ceiling per turn (audit H1)
  if (limits.aiRevisionCapMicros > 0 && est.capMicros > limits.aiRevisionCapMicros) throw new HttpError(413, "revision_too_large", "這次修改的範圍太大，請選取一個段落再請 AI 修改");
  // checkpoint unsaved manual edits so「還原此修改」returns exactly to them
  if (row.dirty) await createRevision(c.env, row.id, source, "manual", "AI 修改前的手動修改");
  const before = (await first<{ current_version: number }>(c.env.DB, "SELECT current_version FROM records WHERE id = ?", row.id))!.current_version;

  // site-wide daily breaker shared with free generation (audit C1 / H1)
  const reservation = await reserveDailyBudget(c.env, "edit", est.capMicros);
  if (!reservation) throw new HttpError(503, "ai_budget_exhausted", "今天的 AI 修改額度已經滿了，明天再來試試；手動編輯可以照常使用");
  const releaseBudget = (spentMicros: number) => releaseDailyBudget(c.env, reservation, reservation.micros - Math.max(0, spentMicros)).catch(() => undefined);
  const funding = await preflight(c.env, owner, est.capMicros, est.estimateMicros);
  const history = historyDesc.reverse();
  const userMsgId = randomId("msg");
  await c.env.DB.prepare("INSERT INTO record_chat_messages (id, record_id, role, scope, target_block_id, selected_text, content, created_at) VALUES (?, ?, 'user', ?, ?, ?, ?, ?)")
    .bind(userMsgId, row.id, body.scope, body.targetBlockId ?? null, body.selectedText ?? null, cleanText(body.instruction, 2000), now())
    .run();

  const fail = async (message: string, status: 402 | 422 | 503 = 422, spentMicros = 0) => {
    await releaseReservation(c.env, owner, funding);
    await releaseBudget(spentMicros);
    await c.env.DB.prepare("INSERT INTO record_chat_messages (id, record_id, role, scope, target_block_id, content, status, created_at) VALUES (?, ?, 'assistant', ?, ?, ?, 'failed', ?)")
      .bind(randomId("msg"), row.id, body.scope, body.targetBlockId ?? null, message, now())
      .run();
    throw new HttpError(status, "revision_failed", `${message}（這次不收費）`);
  };

  let result;
  try {
    result = await rev.revise({ scope: body.scope, instruction: body.instruction, article: source.article, targetBlockId: body.targetBlockId ?? null, selectedText: body.selectedText ?? null, transcript, history, model: cfg.claudeModel, title: source.title });
  } catch (e) {
    if (e instanceof RevisionError) return fail(e.message, 422, (e.usage ?? []).reduce((a, u) => a + claudeCostMicros(u.usage, u.model, cfg.rates), 0));
    await releaseReservation(c.env, owner, funding);
    await releaseBudget(0);
    throw e;
  }

  let article: string;
  try {
    const ops: BlockOp[] = result.ops.map((o) => ("html" in o ? { ...o, html: sanitizeHtml(o.html) } : o));
    const patched = result.documentHtml ? result.documentHtml : applyBlockOps(source.article, ops);
    article = normaliseEditedArticle(patched, new Set(Object.keys(source.assets)));
  } catch (e) {
    const spent = result.usage.reduce((a, u) => a + claudeCostMicros(u.usage, u.model, cfg.rates), 0);
    if (e instanceof PatchError || e instanceof ContentError) return fail(`AI 的修改無法套用：${e.message}`, 422, spent);
    await releaseReservation(c.env, owner, funding);
    await releaseBudget(spent);
    throw e;
  }

  const costMicros = result.usage.reduce((a, u) => a + claudeCostMicros(u.usage, u.model, cfg.rates), 0);
  await releaseBudget(costMicros);
  source = { ...source, article };
  await saveContent(c.env, row.id, source, { dirty: false });
  const revision = await createRevision(c.env, row.id, source, "ai", result.summary, costMicros);
  const assistantId = randomId("msg");
  const chargedVia = await chargeRevision(c.env, owner, funding, costMicros, row.id, assistantId);
  const tok = result.usage.reduce(
    (a, u) => ({ input: a.input + u.usage.input_tokens, output: a.output + u.usage.output_tokens, cacheRead: a.cacheRead + (u.usage.cache_read_input_tokens ?? 0), cacheWrite: a.cacheWrite + (u.usage.cache_creation_input_tokens ?? 0) }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  );
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO record_chat_messages (id, record_id, role, scope, target_block_id, content, revision_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micro_usd, created_at) VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(assistantId, row.id, body.scope, body.targetBlockId ?? null, result.summary, revision.id, tok.input, tok.output, tok.cacheRead, tok.cacheWrite, costMicros, now()),
    c.env.DB.prepare("INSERT INTO cost_events (id, record_id, item, quantity, unit, unit_cost_micros, amount_micros, meta_json, created_at) VALUES (?, ?, 'claude_revision', 1, 'turn', ?, ?, ?, ?)").bind(
      randomId("cost"),
      row.id,
      costMicros,
      costMicros,
      JSON.stringify({ scope: body.scope, models: result.usage.map((u) => u.model), tokens: tok, chargedVia }),
      now(),
    ),
    auditStmt(c.env.DB, { actorType: owner.type, actorId: owner.id, action: "record.ai_revision", targetType: "record", targetId: row.id, meta: { scope: body.scope, costMicros, version: revision.version_number } }),
  ]);
  return c.json({
    ...(await editorState(c.env, row, owner)),
    message: { id: assistantId, role: "assistant", scope: body.scope, content: result.summary, version: revision.version_number, costMicros, status: "ok", createdAt: now() },
    previousVersion: before,
    chargedVia,
    tokens: tok,
  });
});

editor.post("/api/records/:id/republish", async (c) => {
  const owner = requireOwner(c);
  const row = await editable(c.env, c.req.param("id"), owner, c.get("recordRow"));
  if (!row.hosted_slug) throw badRequest("這份記錄還沒有分享網址", "not_hosted");
  if (row.dirty) {
    const src = await loadSource(c.env, row.id);
    if (src) await createRevision(c.env, row.id, src, "manual", "發布前的手動修改");
  }
  const fresh = (await first<EditorRow>(c.env.DB, "SELECT * FROM records WHERE id = ?", row.id))!;
  const result = await hostRecord(c.env, fresh, { slug: fresh.hosted_slug, visibility: fresh.visibility === "public" ? "public" : "unlisted", actor: owner });
  await c.env.DB.prepare("UPDATE records SET published_version = current_version, published_at = ? WHERE id = ?").bind(now(), row.id).run();
  return c.json({ ...result, ...(await editorState(c.env, row, owner)) });
});
