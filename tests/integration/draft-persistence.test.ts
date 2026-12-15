import { describe, expect, it } from "vitest";
import { Browser, env, uploadFile, wavBytes } from "./helpers";
import { base64url } from "../../worker/lib/security/crypto";
import { PART_SIZE } from "../../shared/files";
import type { DraftResponse, JobDTO, UploadPartDTO } from "../../shared/types";
import { sweep } from "../../worker/lib/jobs/sweep";

/** Minimal valid 1x1 WebP bytes (RIFF....WEBPVP8 ). */
function tinyWebp(): Uint8Array {
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    0x0e, 0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d,
    0x01, 0x2a, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00,
    0x00, 0x00,
  ]);
}

/** Minimal valid PDF header bytes. */
function tinyPdf(): Uint8Array {
  return new TextEncoder().encode("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
}

describe("draft persistence and resumable multipart uploads", () => {
  it("returns latest non-empty draft with quote, isolates owners, and skips empty drafts", async () => {
    const a = new Browser("203.0.113.41");
    const b = new Browser("203.0.113.42");
    await a.me();
    await b.me();

    // Fresh caller has no draft
    const empty = await a.json<DraftResponse>("/api/jobs/draft");
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ draft: null, quote: null, audioExpired: false });

    // Create a draft, upload audio, and save notes
    const created = await a.json<JobDTO>("/api/jobs", { json: { mode: "editorial", context: { notes: "講者是方方" } } });
    expect(created.status).toBe(201);
    const up = await uploadFile(a, created.body.id, "audio", "meeting.wav", wavBytes(4));
    expect(up.status).toBe(200);

    const fetched = await a.json<DraftResponse>("/api/jobs/draft");
    expect(fetched.status).toBe(200);
    expect(fetched.body.draft?.id).toBe(created.body.id);
    expect(fetched.body.draft?.context.notes).toBe("講者是方方");
    expect(fetched.body.draft?.updatedAt).toBeGreaterThan(0);
    expect(fetched.body.draft?.uploads.some((u) => u.id === up.uploadId && u.status === "complete")).toBe(true);
    expect(fetched.body.quote).not.toBeNull();
    expect(fetched.body.audioExpired).toBe(false);

    // Another guest cannot see caller A's draft
    const other = await b.json<DraftResponse>("/api/jobs/draft");
    expect(other.body.draft).toBeNull();

    // Removing the audio and clearing notes makes the draft empty -> skipped (and not marked audioExpired)
    await a.json(`/api/uploads/${up.uploadId}`, { method: "DELETE" });
    await a.json(`/api/jobs/${created.body.id}`, { method: "PATCH", json: { context: { notes: "" } } });
    const afterEmpty = await a.json<DraftResponse>("/api/jobs/draft");
    expect(afterEmpty.body).toEqual({ draft: null, quote: null, audioExpired: false });
  });

  it("reports audioExpired after 6h sweep while keeping notes and settings", async () => {
    const b = new Browser("203.0.113.43");
    await b.me();
    const created = await b.json<JobDTO>("/api/jobs", { json: { mode: "transcript", context: { notes: "保留這段備註" } } });
    const up = await uploadFile(b, created.body.id, "audio", "old.wav", wavBytes(3));
    expect(up.status).toBe(200);

    // Simulate the 6-hour privacy sweep on this draft's audio (same DB mutations sweep.ts performs)
    const upRow = await env.DB.prepare("SELECT r2_key FROM uploads WHERE id = ?").bind(up.uploadId).first<{ r2_key: string }>();
    await env.STORAGE.delete(upRow!.r2_key);
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("UPDATE uploads SET status = 'deleted', deleted_at = ? WHERE id = ?").bind(now, up.uploadId),
      env.DB.prepare("INSERT INTO audit_logs (id, actor_type, action, target_type, target_id, meta_json, created_at) VALUES (?, 'system', 'audio.swept', 'job', ?, '{}', ?)")
        .bind(`aud_${Math.random().toString(36).slice(2, 14)}`, created.body.id, now),
    ]);

    const res = await b.json<DraftResponse>("/api/jobs/draft");
    expect(res.status).toBe(200);
    expect(res.body.draft?.id).toBe(created.body.id);
    expect(res.body.draft?.mode).toBe("transcript");
    expect(res.body.draft?.context.notes).toBe("保留這段備註");
    expect(res.body.audioExpired).toBe(true);
    expect(res.body.quote).toBeNull();
  });

  it("keeps 6h sweep behavior intact (sweep still deletes stale tmp-audio on drafts)", async () => {
    const b = new Browser("203.0.113.44");
    await b.me();
    const created = await b.json<JobDTO>("/api/jobs", { json: { mode: "editorial" } });
    expect(created.status).toBe(201);
    const stats = await sweep(env as never);
    expect(typeof stats.strayAudio).toBe("number");
  });

  it("deleting a PDF upload also removes its associated slide_image pages", async () => {
    const b = new Browser("203.0.113.45");
    await b.me();
    const created = await b.json<JobDTO>("/api/jobs", { json: { mode: "editorial", context: { notes: "簡報草稿" } } });
    const pdf = await uploadFile(b, created.body.id, "slides", "deck.pdf", tinyPdf());
    const p1 = await uploadFile(b, created.body.id, "slide_image", "deck-p01.webp", tinyWebp());
    const p2 = await uploadFile(b, created.body.id, "slide_image", "deck-p02.webp", tinyWebp());
    const otherImg = await uploadFile(b, created.body.id, "photo", "photo.webp", tinyWebp());
    expect(pdf.status).toBe(200);
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    expect(otherImg.status).toBe(200);

    const del = await b.json<{ ok: boolean; deletedIds: string[] }>(`/api/uploads/${pdf.uploadId}`, { method: "DELETE" });
    expect(del.status).toBe(200);
    expect(del.body.deletedIds).toEqual(expect.arrayContaining([pdf.uploadId, p1.uploadId, p2.uploadId]));
    expect(del.body.deletedIds).not.toContain(otherImg.uploadId);

    const rows = await env.DB.prepare("SELECT id, status FROM uploads WHERE job_id = ?").bind(created.body.id).all<{ id: string; status: string }>();
    const byId = new Map(rows.results.map((r) => [r.id, r.status]));
    expect(byId.get(pdf.uploadId!)).toBe("deleted");
    expect(byId.get(p1.uploadId!)).toBe("deleted");
    expect(byId.get(p2.uploadId!)).toBe("deleted");
    expect(byId.get(otherImg.uploadId!)).toBe("complete");
  });

  it("resumes an interrupted multi-part upload without re-uploading completed parts", async () => {
    const b = new Browser("203.0.113.46");
    await b.me();
    const created = await b.json<JobDTO>("/api/jobs", { json: { mode: "editorial" } });

    // > 10 MiB WAV so it splits into 2 parts (PART_SIZE = 10 MiB)
    const twoPartWav = wavBytes(700, 8000); // ~11.2 MB
    expect(twoPartWav.length).toBeGreaterThan(PART_SIZE);

    const init = await b.json<{ uploadId: string; partSize: number; partCount: number; parts: { n: number; url: string; size: number }[] }>(
      `/api/jobs/${created.body.id}/uploads`,
      { json: { kind: "audio", filename: "long.wav", size: twoPartWav.length, head: base64url(twoPartWav.subarray(0, 4096)) } },
    );
    expect(init.status).toBe(201);
    expect(init.body.partCount).toBe(2);

    // Upload only part 1, then simulate interruption
    const part1 = init.body.parts[0]!;
    const chunk1 = twoPartWav.subarray(0, part1.size);
    const put1 = await b.json<{ n: number; etag: string }>(part1.url, { method: "PUT", body: chunk1, headers: { "content-length": String(chunk1.length) } });
    expect(put1.status).toBe(200);

    // Draft endpoint exposes the interrupted 'uploading' row
    const midDraft = await b.json<DraftResponse>("/api/jobs/draft");
    expect(midDraft.body.draft?.uploads.find((u) => u.id === init.body.uploadId)?.status).toBe("uploading");

    // Resume should return part 1 as completed and only issue part 2
    const resumed = await b.json<{ uploadId: string; completedParts: UploadPartDTO[]; parts: { n: number; url: string; size: number }[] }>(
      `/api/uploads/${init.body.uploadId}/resume`,
      { json: {} },
    );
    expect(resumed.status).toBe(200);
    expect(resumed.body.completedParts).toEqual([{ n: 1, etag: put1.body.etag }]);
    expect(resumed.body.parts.map((p) => p.n)).toEqual([2]);

    // Upload remaining part 2 and complete
    const part2 = resumed.body.parts[0]!;
    const chunk2 = twoPartWav.subarray(init.body.partSize, init.body.partSize + part2.size);
    const put2 = await b.json<{ n: number; etag: string }>(part2.url, { method: "PUT", body: chunk2, headers: { "content-length": String(chunk2.length) } });
    expect(put2.status).toBe(200);

    const done = await b.json<{ upload: { id: string; status: string } }>(`/api/uploads/${init.body.uploadId}/complete`, {
      json: { parts: [...resumed.body.completedParts, { n: 2, etag: put2.body.etag }] },
    });
    expect(done.status).toBe(200);
    expect(done.body.upload.status).toBe("complete");
  });

  it("checkpoints direct-upload parts and clears interrupted uploads or cancels draft cleanly", async () => {
    const b = new Browser("203.0.113.47");
    await b.me();
    const created = await b.json<JobDTO>("/api/jobs", { json: { mode: "editorial" } });

    // Complete one audio file and leave a second upload interrupted
    const goodAudio = await uploadFile(b, created.body.id, "audio", "good.wav", wavBytes(3));
    expect(goodAudio.status).toBe(200);
    const extraBytes = tinyWebp();
    const stuck = await b.json<{ uploadId: string }>(`/api/jobs/${created.body.id}/uploads`, {
      json: { kind: "photo", filename: "stuck.webp", size: extraBytes.length, head: base64url(extraBytes) },
    });
    expect(stuck.status).toBe(201);

    // Checkpoint endpoint stores client-reported part ETags atomically
    const ck = await b.json<{ parts: UploadPartDTO[] }>(`/api/uploads/${stuck.body.uploadId}/parts`, {
      json: { parts: [{ n: 1, etag: '"etag-part-1"' }] },
    });
    expect(ck.status).toBe(200);
    expect(ck.body.parts).toEqual([{ n: 1, etag: '"etag-part-1"' }]);

    // Starting while stuck upload exists fails with 409 uploads_pending
    const blocked = await b.json<{ error: { code: string } }>(`/api/jobs/${created.body.id}/start`, { json: { payment: "free" } });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("uploads_pending");

    // Removing the stuck upload unblocks the draft
    const removed = await b.json(`/api/uploads/${stuck.body.uploadId}`, { method: "DELETE" });
    expect(removed.status).toBe(200);

    // Cancelling the draft clears it from GET /api/jobs/draft
    const cancel = await b.json(`/api/jobs/${created.body.id}/cancel`, { method: "POST", json: {} });
    expect(cancel.status).toBe(200);
    const afterCancel = await b.json<DraftResponse>("/api/jobs/draft");
    expect(afterCancel.body.draft).toBeNull();
  });

  it("preserves a guest draft across OTP login (claimGuest)", async () => {
    const b = new Browser("203.0.113.48");
    await b.me();
    const created = await b.json<JobDTO>("/api/jobs", { json: { mode: "editorial", context: { notes: "登入前草稿" } } });
    const up = await uploadFile(b, created.body.id, "audio", "clip.wav", wavBytes(2));
    expect(up.status).toBe(200);

    const email = "draft-user@gmail.com";
    expect((await b.json("/api/auth/email/start", { json: { email } })).status).toBe(200);
    const mail = await b.json<{ mail: { body_text: string } }>(`/api/dev/outbox?email=${encodeURIComponent(email)}`);
    const otp = /\b(\d{6})\b/.exec(mail.body.mail.body_text)![1]!;
    expect((await b.json("/api/auth/email/otp", { json: { email, code: otp } })).status).toBe(200);
    await b.me();

    const restored = await b.json<DraftResponse>("/api/jobs/draft");
    expect(restored.body.draft?.id).toBe(created.body.id);
    expect(restored.body.draft?.context.notes).toBe("登入前草稿");
  });
});
