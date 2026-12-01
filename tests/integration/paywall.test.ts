import { describe, expect, it } from "vitest";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "./helpers";
import { keys } from "../../worker/lib/records/store";
import { previewBlockedReason } from "../../worker/lib/records/paywall";

/** Phase 9B §3: generate first, pay to unlock (one unpaid preview at a time). */

async function previewRecord(b: Browser, title = "預覽測試") {
  const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title } } });
  await uploadFile(b, job.id, "audio", "a.wav", wavBytes(2));
  const q = await b.json<{ preview: { eligible: boolean; reason: string | null } }>(`/api/jobs/${job.id}/quote`);
  const start = await b.json<{ status: string }>(`/api/jobs/${job.id}/start`, { json: { payment: "preview" } });
  return { jobId: job.id, quote: q.body, start };
}

async function signIn(b: Browser, email: string) {
  await b.me();
  await b.json("/api/auth/email/start", { json: { email } });
  const mail = await b.json<{ mail: { body_text: string } }>(`/api/dev/outbox?email=${encodeURIComponent(email)}`);
  await b.json("/api/auth/email/otp", { json: { email, code: /驗證碼：(\d{6})/.exec(mail.body.mail.body_text)![1] } });
  await b.me();
}

describe("generate-then-pay preview gate", () => {
  it("runs a preview without payment, locks every export and serves only a truncated view", async () => {
    const b = new Browser("198.51.100.10");
    await b.me();
    const { jobId, quote, start } = await previewRecord(b);
    expect(quote.preview).toEqual({ eligible: true, reason: null });
    expect(start.status).toBe(200);
    expect(start.body.status).toBe("queued");
    const done = await waitForJob(b, jobId);
    expect(done.status, done.errorMessage ?? "").toBe("completed");
    const id = done.recordId!;

    const rec = await b.json<{ record: { paymentStatus: string }; unlock: { totalMicros: number; pay: { currency: string; amount: number } } }>(`/api/records/${id}`);
    expect(rec.body.record.paymentStatus).toBe("unpaid");
    expect(rec.body.unlock.totalMicros).toBeGreaterThan(0);
    expect(rec.body.unlock.pay.amount).toBeGreaterThan(0);

    // every export, share and editor path answers 402 Payment Required
    for (const [method, path] of [
      ["GET", `/api/records/${id}/download.html`],
      ["GET", `/api/records/${id}/transcript.md`],
      ["GET", `/api/records/${id}/report`],
      ["GET", `/api/records/${id}/pack.zip`],
      ["GET", `/api/records/${id}/editor`],
      ["GET", `/api/records/${id}/revisions`],
      ["GET", `/api/records/${id}/chat`],
      ["GET", `/r/${id}/print`],
      ["GET", `/r/${id}/edit`],
    ] as const) {
      const r = await b.fetch(path, { method });
      expect(r.status, `${method} ${path}`).toBe(402);
    }
    for (const path of [`/api/records/${id}/host`, `/api/records/${id}/chat`, `/api/records/${id}/republish`]) {
      const r = await b.json<{ error: { code: string } }>(path, { json: {} });
      expect(r.status, path).toBe(402);
      expect(r.body.error.code).toBe("PAYMENT_REQUIRED");
    }
    expect((await b.json(`/api/records/${id}/content`, { method: "PUT", json: { article: "<article></article>", baseRev: 0 } })).status).toBe(402);

    // the view is server-side truncated: the rest of the article is never sent
    const full = await (await env.STORAGE.get(keys.html(id)))!.text();
    const view = await b.fetch(`/r/${id}/view`);
    const html = await view.text();
    expect(view.status).toBe(200);
    expect(html).toContain("ink-preview-fade");
    expect(html).toContain("user-select:none");
    expect(html).toContain("@media print{body{display:none!important}}");
    expect(html.length).toBeLessThan(full.length);
    expect(full).toContain('id="about"');
    expect(html).not.toContain('id="about"'); // the closing chapter isn't in the preview

    // a non-owner still gets 404, not 402 (no id probing through the gate)
    const other = new Browser("198.51.100.11");
    await other.me();
    expect((await other.fetch(`/api/records/${id}/download.html`)).status).toBe(404);

    // export-all skips unpaid previews
    const zip = await b.fetch("/api/library/export.zip");
    expect(zip.status).toBe(200);
    expect(new TextDecoder().decode(new Uint8Array(await zip.arrayBuffer()))).not.toContain(id.slice(-6));
  });

  it("allows one unpaid preview at a time and one preview start per IP per day", async () => {
    const b = new Browser("198.51.100.20");
    await b.me();
    const first = await previewRecord(b, "第一份");
    const done = await waitForJob(b, first.jobId);
    // a second preview while the first is unpaid → 409 with a clear code
    const second = await previewRecord(b, "第二份");
    expect(second.quote.preview).toEqual({ eligible: false, reason: "has_unpaid" });
    expect(second.start.status).toBe(409);
    expect((second.start.body as unknown as { error: { code: string } }).error.code).toBe("preview_has_unpaid");
    // discarding the unpaid record frees the slot, but this IP already used today's free preview
    expect((await b.fetch(`/api/records/${done.recordId}`, { method: "DELETE" })).status).toBe(200);
    const third = await previewRecord(b, "第三份");
    expect(third.start.status).toBe(403);
    expect((third.start.body as unknown as { error: { code: string } }).error.code).toBe("preview_daily_limit");
    // paying upfront still works
    const job = third.jobId;
    const pay = await b.json<{ status: string }>(`/api/jobs/${job}/start`, { json: { payment: "checkout" } });
    expect(pay.body.status).toBe("awaiting_payment");
  });

  it("long recordings and BYOAI packs need payment upfront", async () => {
    const owner = { type: "guest", id: "gst_nobody_for_this_check" };
    expect(await previewBlockedReason(env, owner, { durationMs: 31 * 60_000, byoai: false, ipHash: null })).toBe("too_long");
    expect(await previewBlockedReason(env, owner, { durationMs: 10 * 60_000, byoai: true, ipHash: null })).toBe("byoai");
    expect(await previewBlockedReason(env, owner, { durationMs: 30 * 60_000, byoai: false, ipHash: null })).toBeNull();
  });

  it("paying the exact cost through checkout unlocks everything", async () => {
    const b = new Browser("198.51.100.30");
    await b.me();
    const { jobId } = await previewRecord(b, "解鎖測試");
    const id = (await waitForJob(b, jobId)).recordId!;
    const unlock = await b.json<{ status: string; checkoutUrl: string }>(`/api/records/${id}/unlock`, { json: { payment: "checkout" } });
    expect(unlock.body.status).toBe("awaiting_payment");
    const path = new URL(unlock.body.checkoutUrl).pathname;
    const paid = await b.fetch(`${path}/pay`, { method: "POST" });
    expect(paid.status).toBe(303);
    const rec = await b.json<{ record: { paymentStatus: string } }>(`/api/records/${id}`);
    expect(rec.body.record.paymentStatus).toBe("paid");
    expect((await b.fetch(`/api/records/${id}/download.html`)).status).toBe(200);
    expect((await b.fetch(`/api/records/${id}/editor`)).status).toBe(200);
    const view = await (await b.fetch(`/r/${id}/view`)).text();
    expect(view).toContain('id="about"');
    expect(view).not.toContain("ink-preview-fade");
    // a second unlock is a no-op conflict
    expect((await b.json(`/api/records/${id}/unlock`, { json: { payment: "checkout" } })).status).toBe(409);
  });

  it("a signed-in user can unlock from the wallet at the exact cost", async () => {
    const b = new Browser("198.51.100.40");
    await signIn(b, "unlock-wallet@example.edu");
    const t = await b.json<{ checkoutUrl: string }>("/api/wallet/topup", { json: { cents: 300 } });
    await b.fetch(`${new URL(t.body.checkoutUrl).pathname}/pay`, { method: "POST" });
    const before = (await b.json<{ balanceMicros: number }>("/api/wallet")).body.balanceMicros;
    const { jobId } = await previewRecord(b, "錢包解鎖");
    const id = (await waitForJob(b, jobId)).recordId!;
    const info = await b.json<{ unlock: { totalMicros: number } }>(`/api/records/${id}`);
    const r = await b.json<{ status: string }>(`/api/records/${id}/unlock`, { json: { payment: "wallet" } });
    expect(r.body.status).toBe("paid");
    const after = (await b.json<{ balanceMicros: number }>("/api/wallet")).body.balanceMicros;
    expect(before - after).toBe(info.body.unlock.totalMicros);
    expect((await b.fetch(`/api/records/${id}/download.html`)).status).toBe(200);
  });

  it("a preview cannot be unlocked before it is settled (no free NT$0 wallet unlock)", async () => {
    const b = new Browser("198.51.100.50");
    await signIn(b, "early-unlock@example.edu");
    const { jobId } = await previewRecord(b, "提早解鎖");
    const id = (await waitForJob(b, jobId)).recordId!;
    // simulate the window between the record insert and the settle step: job still generating, no cost yet
    await env.DB.prepare("UPDATE jobs SET status = 'generating', final_cost_micros = NULL WHERE id = ?").bind(jobId).run();
    const r = await b.json<{ error: { code: string } }>(`/api/records/${id}/unlock`, { json: { payment: "wallet" } });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("preview_not_ready");
    expect((await env.DB.prepare("SELECT payment_status FROM records WHERE id = ?").bind(id).first<{ payment_status: string }>())!.payment_status).toBe("unpaid");
    expect(await env.DB.prepare("SELECT 1 FROM wallet_ledger WHERE idempotency_key = ?").bind(`unlock:${jobId}`).first()).toBeNull();
  });

  it("two parallel preview starts by one owner get exactly one free preview", async () => {
    const b = new Browser("198.51.100.61");
    await b.me();
    const jobs: string[] = [];
    for (const t of ["並行一", "並行二"]) {
      const { body } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title: t } } });
      await uploadFile(b, body.id, "audio", "a.wav", wavBytes(2));
      jobs.push(body.id);
    }
    b.ip = "198.51.100.62"; // second network: the per-IP allowance alone would not stop it
    const res = await Promise.all(jobs.map((id) => b.json<{ status: string }>(`/api/jobs/${id}/start`, { json: { payment: "preview" } })));
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
  });
});
