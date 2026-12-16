import { describe, expect, it } from "vitest";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "./helpers";

describe("guest end-to-end (mock providers, real D1/R2/KV)", () => {
  it("upload → quote → mock Stripe Checkout → pipeline → record → audio deleted", async () => {
    const b = new Browser();
    const me = await b.me();
    expect(me.guest?.id).toMatch(/^g_/);
    expect(me.user).toBeNull();

    const created = await b.json<{ id: string; status: string }>("/api/jobs", { json: { mode: "editorial", context: { title: "讀書會規劃", speakers: "1=方方, 2=念誠", terms: "Cloudflare, Soniox" } } });
    expect(created.status).toBe(201);
    const jobId = created.body.id;

    const up = await uploadFile(b, jobId, "audio", "meeting.wav", wavBytes(2));
    expect(up.status).toBe(200);
    expect((up.body as { upload: { durationMs: number } }).upload.durationMs).toBe(2000);

    const q = await b.json<{ quote: { capMicros: number; lines: { item: string }[]; stripe: { belowFloor: boolean; checkoutCents: number } } }>(`/api/jobs/${jobId}/quote`);
    // two-stage hybrid (mock writer): Gemini manuscript + Claude design are separate, honest lines
    expect(q.body.quote.lines.map((l) => l.item)).toEqual(["soniox", "gemini", "architect", "writer", "verify", "claude", "tip"]);

    const start = await b.json<{ status: string; checkoutUrl: string }>(`/api/jobs/${jobId}/start`, { json: { payment: "checkout" } });
    expect(start.body.status).toBe("awaiting_payment");
    const checkoutPath = new URL(start.body.checkoutUrl).pathname;
    expect(checkoutPath).toMatch(/^\/dev\/checkout\/cs_mock_/);

    const page = await b.fetch(checkoutPath);
    expect(await page.text()).toContain("測試付款");
    const pay = await b.fetch(`${checkoutPath}/pay`, { method: "POST" });
    expect(pay.status).toBe(303);
    expect(pay.headers.get("location")).toBe(`/jobs/${jobId}?paid=1`);

    const done = await waitForJob(b, jobId);
    expect(done.status, done.errorMessage ?? "").toBe("completed");
    const job = await b.json<{ audioDeletedAt: number; receipt: { totalMicros: number; capMicros: number; lines: { item: string }[] }; paymentStatus: string; events: { stage: string }[] }>(`/api/jobs/${jobId}`);
    expect(job.body.audioDeletedAt).toBeGreaterThan(0);
    expect(job.body.paymentStatus).toBe("settled");
    expect(job.body.receipt.totalMicros).toBeLessThanOrEqual(job.body.receipt.capMicros);
    expect(job.body.events.map((e) => e.stage)).toEqual(expect.arrayContaining(["queued", "transcribing", "deleting_audio", "cross_checking", "generating", "completed"]));
    expect(job.body.receipt.lines.map((l) => l.item)).toEqual(["soniox", "gemini", "architect", "writer", "claude", "tip"]);
    const costs = await env.DB.prepare("SELECT item FROM cost_events WHERE job_id = ? ORDER BY rowid").bind(jobId).all<{ item: string }>();
    expect(costs.results.map((r) => r.item)).toEqual(expect.arrayContaining(["claude_blueprint", "gemini_writing", "claude_design"]));

    // privacy: raw audio really gone, with an audit row
    const listed = await env.STORAGE.list({ prefix: `tmp-audio/${jobId}/` });
    expect(listed.objects).toHaveLength(0);
    const audit = await env.DB.prepare("SELECT meta_json FROM audit_logs WHERE action = 'audio.deleted' AND target_id = ?").bind(jobId).first<{ meta_json: string }>();
    expect(JSON.parse(audit!.meta_json).verified).toBe(true);
    const work = await env.STORAGE.list({ prefix: `work/${jobId}/` });
    expect(work.objects).toHaveLength(0);

    const recordId = done.recordId!;
    const rec = await b.json<{ record: { title: string; discrepancyCount: number; audioDeletedAt: number }; receipt: unknown; audioDeletion: { verified: boolean } }>(`/api/records/${recordId}`);
    expect(rec.body.record.title).toBe("讀書會規劃");
    expect(rec.body.record.discrepancyCount).toBeGreaterThan(0);
    expect(rec.body.audioDeletion.verified).toBe(true);

    const view = await b.fetch(`/r/${recordId}/view`);
    expect(view.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts/);
    expect(view.headers.get("content-security-policy")).toContain("connect-src 'none'");
    const html = await view.text();
    expect(html).toContain('class="ink-record"');
    expect(html).toContain("data-block-id=");
    expect(html).toContain("完整逐字稿");
    expect(html).toContain("文字由 Gemini 撰寫，Claude 排版設計"); // Claude stage received the manuscript
    // the viewer reports its scroll offset to the app (and only to the app's origin) so the phone header can slide away
    expect(html).toContain('source: "inkspool-view", type: "scroll"');
    expect(html).toMatch(/var APP = "https?:\/\/[^"]+";/);
    expect(html.indexOf("inkspool-view")).toBeLessThan(html.lastIndexOf("</body>"));

    const dl = await b.fetch(`/api/records/${recordId}/download.html`);
    expect(dl.headers.get("content-disposition")).toContain("attachment");
    expect(await dl.text()).toContain("Content-Security-Policy");

    const print = await b.fetch(`/r/${recordId}/print`);
    expect(await print.text()).toContain("setTimeout(print");

    const report = await b.json<{ items: unknown[]; agreement: number }>(`/api/records/${recordId}/report`);
    expect(report.body.items.length).toBeGreaterThan(0);
    const md = await b.fetch(`/api/records/${recordId}/transcript.md`);
    expect(await md.text()).toContain("方方");

    // payment row reflects the refund of the overpayment (settled at exact cost)
    const payment = await env.DB.prepare("SELECT status, amount_cents, refunded_cents FROM payments WHERE job_id = ?").bind(jobId).first<{ status: string; amount_cents: number; refunded_cents: number }>();
    expect(["paid", "partially_refunded"]).toContain(payment!.status);
  });

  it("rejects requests without CSRF token or from another origin", async () => {
    const b = new Browser();
    await b.me();
    const noToken = await b.json("/api/jobs", { json: { mode: "editorial" }, noCsrf: true });
    expect(noToken.status).toBe(403);
    expect((noToken.body as { error: { code: string } }).error.code).toBe("bad_csrf");
    const evil = await b.json("/api/jobs", { json: { mode: "editorial" }, origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    expect((evil.body as { error: { code: string } }).error.code).toBe("bad_origin");
  });

  it("validates uploads by content, not by name", async () => {
    const b = new Browser();
    await b.me();
    const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "transcript" } });
    const fake = new TextEncoder().encode("<html><script>alert(1)</script></html>".padEnd(200, " "));
    const r = await uploadFile(b, job.id, "audio", "song.mp3", fake);
    expect(r.status).toBe(400);
    expect((r.body as { error: { code: string } }).error.code).toBe("bad_file_type");
    const ext = await uploadFile(b, job.id, "audio", "song.exe", wavBytes(0.1));
    expect(ext.status).toBe(400);
    const tooMany = await b.json(`/api/jobs/${job.id}/start`, { json: { payment: "checkout" } });
    expect(tooMany.status).toBe(400);
  });

  it("hides other owners' records and jobs (404)", async () => {
    const a = new Browser();
    await a.me();
    const { body: job } = await a.json<{ id: string }>("/api/jobs", { json: { mode: "editorial" } });
    const b = new Browser();
    await b.me();
    expect((await b.json(`/api/jobs/${job.id}`)).status).toBe(404);
    expect((await b.json(`/api/records/rec_aaaaaaaaaaaaaaaaaaaa`)).status).toBe(404);
  });
});
