import type { Env } from "../../env";
import { auditStmt, first, now, parseJson } from "../db";
import { randomId } from "../security/crypto";
import { loadSource, saveSource, writeStandalone, type RecordSource } from "../records/store";

export type RevisionSource = "initial" | "manual" | "ai" | "restore";

export interface RevisionRow {
  id: string;
  record_id: string;
  version_number: number;
  source: RevisionSource;
  summary: string;
  r2_html_key: string;
  cost_micro_usd: number;
  created_at: number;
}

export const revisionKey = (recordId: string, version: number) => `records/${recordId}/revisions/${version}.json`;

/** Snapshot the current source as the next version. Returns the new revision row. */
export async function createRevision(env: Env, recordId: string, source: RecordSource, kind: RevisionSource, summary: string, costMicros = 0): Promise<RevisionRow> {
  const last = await first<{ v: number | null }>(env.DB, "SELECT MAX(version_number) AS v FROM record_revisions WHERE record_id = ?", recordId);
  const version = (last?.v ?? 0) + 1;
  const key = revisionKey(recordId, version);
  await env.STORAGE.put(key, JSON.stringify(source), { httpMetadata: { contentType: "application/json" } });
  const row: RevisionRow = { id: randomId("rev"), record_id: recordId, version_number: version, source: kind, summary: summary.slice(0, 300), r2_html_key: key, cost_micro_usd: costMicros, created_at: now() };
  await env.DB.batch([
    env.DB.prepare("INSERT INTO record_revisions (id, record_id, version_number, source, summary, r2_html_key, cost_micro_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(
      row.id,
      recordId,
      version,
      kind,
      row.summary,
      key,
      costMicros,
      row.created_at,
    ),
    env.DB.prepare("UPDATE records SET current_version = ?, dirty = 0, updated_at = ? WHERE id = ?").bind(version, row.created_at, recordId),
  ]);
  return row;
}

/** Make sure a record has its v1 snapshot (records created before editing existed, or by the pipeline). */
export async function ensureInitialRevision(env: Env, recordId: string): Promise<void> {
  const any = await first<{ id: string }>(env.DB, "SELECT id FROM record_revisions WHERE record_id = ? LIMIT 1", recordId);
  if (any) return;
  const source = await loadSource(env, recordId);
  if (source) await createRevision(env, recordId, source, "initial", "初版");
}

/** Save source + rebuild the offline file, bumping content_rev; marks the record dirty. */
export async function saveContent(env: Env, recordId: string, source: RecordSource, opts: { dirty: boolean }): Promise<{ size: number; rev: number }> {
  await saveSource(env, recordId, source);
  const size = await writeStandalone(env, recordId, source);
  const row = await env.DB.prepare("UPDATE records SET title = ?, size_bytes = ?, content_rev = content_rev + 1, dirty = ?, updated_at = ? WHERE id = ? RETURNING content_rev")
    .bind(source.title, size, opts.dirty ? 1 : 0, now(), recordId)
    .first<{ content_rev: number }>();
  return { size, rev: row?.content_rev ?? 0 };
}

export async function restoreRevision(env: Env, recordId: string, version: number, actor: { type: "user" | "guest"; id: string }): Promise<RevisionRow> {
  const rev = await first<RevisionRow>(env.DB, "SELECT * FROM record_revisions WHERE record_id = ? AND version_number = ?", recordId, version);
  if (!rev) throw new Error("revision not found");
  const obj = await env.STORAGE.get(rev.r2_html_key);
  const source = obj ? parseJson<RecordSource | null>(await obj.text(), null) : null;
  if (!source) throw new Error("revision snapshot missing");
  await saveContent(env, recordId, source, { dirty: false });
  const created = await createRevision(env, recordId, source, "restore", `還原到 v${version}`);
  await auditStmt(env.DB, { actorType: actor.type, actorId: actor.id, action: "record.restored", targetType: "record", targetId: recordId, meta: { from: version, to: created.version_number } }).run();
  return created;
}
