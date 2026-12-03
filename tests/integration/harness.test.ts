import { describe, expect, it } from "vitest";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "./helpers";

/** Phase 24A: durable generation steps, QA gate and the single targeted repair (mock providers, real D1/R2/KV). */
async function runJob(title: string, notes: string) {
  const b = new Browser();
  await b.me();
  const created = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title, speakers: "1=方方, 2=念誠", terms: "", notes } } });
  const jobId = created.body.id;
  expect((await uploadFile(b, jobId, "audio", "meeting.wav", wavBytes(2))).status).toBe(200);
  const start = await b.json<{ checkoutUrl: string }>(`/api/jobs/${jobId}/start`, { json: { payment: "checkout" } });
  await b.fetch(`${new URL(start.body.checkoutUrl).pathname}/pay`, { method: "POST" });
  const done = await waitForJob(b, jobId);
  expect(done.status, done.errorMessage ?? "").toBe("completed");
  const job = await b.json<{ recordId: string; receipt: { totalMicros: number; capMicros: number; lines: { item: string }[] }; events: { message: string | null }[] }>(`/api/jobs/${jobId}`);
  const audits = await env.DB.prepare("SELECT action, meta_json FROM audit_logs WHERE target_id = ? AND action LIKE 'harness.%' ORDER BY created_at, rowid").bind(jobId).all<{ action: string; meta_json: string }>();
  const rec = await env.DB.prepare("SELECT id, html_r2_key FROM records WHERE job_id = ?").bind(jobId).first<{ id: string; html_r2_key: string }>();
  const html = rec ? await (await env.STORAGE.get(rec.html_r2_key))!.text() : "";
  return {
    jobId,
    lines: job.body.receipt.lines.map((l) => l.item),
    receipt: job.body.receipt,
    events: job.body.events.map((e) => e.message ?? ""),
    audits: audits.results.map((a) => ({ action: a.action, meta: JSON.parse(a.meta_json) as Record<string, unknown> })),
    html,
  };
}
const count = (xs: string[], needle: string) => xs.filter((m) => m.includes(needle)).length;

describe("Phase 24A generation harness", () => {
  it("a clean render passes QA once: no repair, one design line, harness.qa logged without content", async () => {
    const r = await runJob("乾淨的一次", "");
    expect(r.lines.filter((l) => l === "claude")).toHaveLength(1);
    const qa = r.audits.filter((a) => a.action === "harness.qa");
    expect(qa).toHaveLength(1);
    expect(qa[0]!.meta.hard).toEqual([]);
    expect(r.audits.some((a) => a.action === "harness.repair")).toBe(false);
    expect(JSON.stringify(qa[0]!.meta)).not.toMatch(/網站|讀書會/);
  });

  it("design fails on attempt 1 → the retry re-runs only design (blueprint, entities and writer are not called again)", async () => {
    const r = await runJob("設計重試", "[mock:design-fail-once]");
    expect(count(r.events, "整理編輯藍圖")).toBe(1);
    expect(count(r.events, "依藍圖撰寫文字")).toBe(1);
    // one blueprint, one writer, one design billed: the failed design attempt produced nothing
    expect(r.lines).toEqual(["soniox", "gemini", "architect", "writer", "claude", "tip"]);
    const { mockCalls } = await import("../../worker/lib/generation/mock");
    expect(mockCalls.get("設計重試|blueprint")).toBe(1);
    expect(mockCalls.get("設計重試|writer")).toBe(1);
    expect(mockCalls.get("設計重試|design")).toBe(2);
  });

  it("a truncated design gets exactly one targeted repair; its usage is added to claude[] and the repaired render is kept", async () => {
    const r = await runJob("截斷修復", "[mock:design-truncate-once]");
    expect(r.lines.filter((l) => l === "claude")).toHaveLength(2);
    expect(r.receipt.totalMicros).toBeLessThanOrEqual(r.receipt.capMicros);
    const qa = r.audits.filter((a) => a.action === "harness.qa");
    expect(qa.map((a) => a.meta.pass)).toEqual([1, 2]);
    expect(qa[0]!.meta.hard).toEqual(expect.arrayContaining(["truncated", "chapter_missing"]));
    expect(qa[1]!.meta.hard).toEqual([]);
    expect(r.audits.find((a) => a.action === "harness.repair")?.meta).toMatchObject({ kept: "repair", failed: false });
    expect(r.events.some((m) => m.includes("重新排版一次"))).toBe(true);
    expect(r.html).toContain("錄音整理交給誰、怎麼公開");
  });

  it("still truncated after the repair → never a second repair; missing chapters are rendered from the manuscript/blueprint and logged", async () => {
    const r = await runJob("一直截斷", "[mock:design-truncate-always]");
    expect(r.lines.filter((l) => l === "claude")).toHaveLength(2);
    expect(r.audits.filter((a) => a.action === "harness.qa")).toHaveLength(2);
    const fb = r.audits.find((a) => a.action === "harness.section_fallback");
    expect(fb?.meta.chapters).toBe(2);
    expect(r.html).toContain("第 2 段");
    expect(r.html).toContain("第 3 段");
    expect(r.html).toMatch(/<\/article>/);
  });
});
