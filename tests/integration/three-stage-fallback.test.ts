import { describe, expect, it } from "vitest";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "./helpers";

/** Runs one paid guest job through the mock pipeline with a test hook in the notes; returns receipt + cost items. */
async function runJob(notes: string) {
  const b = new Browser();
  await b.me();
  const created = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title: "藍圖測試", speakers: "1=方方, 2=念誠", terms: "", notes } } });
  const jobId = created.body.id;
  expect((await uploadFile(b, jobId, "audio", "meeting.wav", wavBytes(2))).status).toBe(200);
  const start = await b.json<{ checkoutUrl: string }>(`/api/jobs/${jobId}/start`, { json: { payment: "checkout" } });
  await b.fetch(`${new URL(start.body.checkoutUrl).pathname}/pay`, { method: "POST" });
  const done = await waitForJob(b, jobId);
  expect(done.status, done.errorMessage ?? "").toBe("completed");
  const job = await b.json<{ receipt: { totalMicros: number; capMicros: number; lines: { item: string; meta?: { model?: string } }[] }; events: { message: string | null }[] }>(`/api/jobs/${jobId}`);
  const costs = await env.DB.prepare("SELECT item FROM cost_events WHERE job_id = ? ORDER BY rowid").bind(jobId).all<{ item: string }>();
  const audits = await env.DB.prepare("SELECT action, meta_json FROM audit_logs WHERE target_id = ? ORDER BY rowid").bind(jobId).all<{ action: string; meta_json: string }>();
  return {
    receipt: job.body.receipt,
    events: job.body.events.map((e) => e.message ?? ""),
    costs: costs.results.map((r) => r.item),
    audits: audits.results.map((a) => ({ action: a.action, meta: JSON.parse(a.meta_json) as Record<string, unknown> })),
  };
}

describe("three-stage pipeline fallbacks (mock providers, real D1/R2/KV)", () => {
  it("no blueprint → Gemini 4 Neon writes from scratch, Claude designs; the failed architect call is not billed", async () => {
    const r = await runJob("[mock:architect-fail]");
    expect(r.receipt.lines.map((l) => l.item)).toEqual(["soniox", "gemini", "writer", "claude", "tip"]);
    expect((r.receipt.lines.find((l) => l.item === "writer") as { meta?: { model?: string } }).meta?.model).toBe("gemini-4-neon");
    expect(r.costs).toEqual(expect.arrayContaining(["gemini_writing", "claude_design"]));
    expect(r.costs).not.toContain("claude_blueprint");
    expect(r.events.some((m) => m.includes("改由 Gemini 4 Neon 從逐字稿撰寫全文"))).toBe(true);
    expect(r.audits.find((a) => a.action === "harness.blueprint_failed")?.meta).toMatchObject({ stage: "blueprint", provider: "claude" });
    expect(r.receipt.totalMicros).toBeLessThanOrEqual(r.receipt.capMicros);
  });

  it("no blueprint and no prose → Claude-only, neither failed call billed", async () => {
    const r = await runJob("[mock:architect-fail][mock:writer-fail]");
    expect(r.receipt.lines.map((l) => l.item)).toEqual(["soniox", "gemini", "claude", "tip"]);
    expect(r.costs).toContain("claude_output");
    expect(r.costs).not.toEqual(expect.arrayContaining(["claude_blueprint"]));
    expect(r.costs).not.toContain("gemini_writing");
  });

  it("no prose → Claude-only that still follows the blueprint; blueprint billed, writer not", async () => {
    const r = await runJob("[mock:writer-fail]");
    expect(r.receipt.lines.map((l) => l.item)).toEqual(["soniox", "gemini", "architect", "claude", "tip"]);
    expect(r.costs).toEqual(expect.arrayContaining(["claude_blueprint", "claude_output"]));
    expect(r.costs).not.toContain("gemini_writing");
    expect(r.events.some((m) => m.includes("依藍圖直接撰寫"))).toBe(true);
    expect(r.receipt.totalMicros).toBeLessThanOrEqual(r.receipt.capMicros);
  });
});
