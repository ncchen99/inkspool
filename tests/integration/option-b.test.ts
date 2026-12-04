import { describe, expect, it } from "vitest";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "./helpers";
import { mockCalls, mockModels } from "../../worker/lib/generation/mock";

/**
 * Phase 25 Option B end to end (mock providers, real D1/R2/KV): Gemini 4 Neon blueprint with a Claude
 * Sonnet fallback, Opus design system, Sonnet section renders and repairs, crafted on Opus / clean on Sonnet.
 * Mock mode runs on the direct-API ids: Opus = claude-opus-5-5, Sonnet = claude-sonnet-5-5.
 */
const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";
const NEON = "gemini-4-neon";

async function run(title: string, minutes: number, opts: { notes?: string; craftLevel?: "clean" | "crafted" } = {}) {
  const b = new Browser();
  await b.me();
  const created = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", options: { craftLevel: opts.craftLevel ?? "crafted" }, context: { title, speakers: "1=方方, 2=念誠", terms: "", notes: opts.notes ?? "" } } });
  const jobId = created.body.id;
  expect((await uploadFile(b, jobId, "audio", "talk.wav", wavBytes(minutes * 60, 100))).status).toBe(200);
  const quote = await b.json<{ quote: { plan?: { path: string }; lines: { item: string; label: string }[]; architect?: { model: string } } }>(`/api/jobs/${jobId}/quote`);
  const start = await b.json<{ checkoutUrl: string }>(`/api/jobs/${jobId}/start`, { json: { payment: "checkout" } });
  await b.fetch(`${new URL(start.body.checkoutUrl).pathname}/pay`, { method: "POST" });
  const done = await waitForJob(b, jobId, ["completed", "failed"], 40_000);
  expect(done.status, done.errorMessage ?? "").toBe("completed");
  const job = await b.json<{ receipt: { totalMicros: number; capMicros: number; lines: { item: string; meta?: { model?: string } }[] } }>(`/api/jobs/${jobId}`);
  const costs = await env.DB.prepare("SELECT item, meta_json FROM cost_events WHERE job_id = ? ORDER BY rowid").bind(jobId).all<{ item: string; meta_json: string }>();
  const audits = await env.DB.prepare("SELECT action, meta_json FROM audit_logs WHERE target_id = ? AND action LIKE 'harness.%' ORDER BY created_at, rowid").bind(jobId).all<{ action: string; meta_json: string }>();
  return {
    quote: quote.body.quote,
    receipt: job.body.receipt,
    costs: costs.results.map((c) => ({ item: c.item, meta: JSON.parse(c.meta_json) as Record<string, unknown> })),
    audit: audits.results.map((a) => ({ action: a.action, meta: JSON.parse(a.meta_json) as Record<string, unknown> })),
    calls: (stage: string) => mockCalls.get(`${title}|${stage}`) ?? 0,
    models: (stage: string) => mockModels.get(`${title}|${stage}`) ?? [],
  };
}

describe("Phase 25 Option B: tiered models and the Gemini blueprint", () => {
  it("80 min crafted: Gemini blueprint, Opus design system, every section on Sonnet; receipt + cost_events record the models", async () => {
    const r = await run("選項B長錄音", 80, { notes: "[mock:section-broken-once:1]" });
    expect(r.quote.plan?.path).toBe("sectioned");
    expect(r.quote.architect?.model).toBe(NEON);
    expect(r.quote.lines.find((l) => l.item === "architect")!.label).toContain("Gemini 4 Neon");
    // blueprint: one Gemini call, no Claude fallback
    expect(r.calls("gemini-blueprint")).toBe(1);
    expect(r.models("blueprint")).toEqual([NEON]);
    expect(r.audit.some((a) => a.action === "harness.blueprint_fallback")).toBe(false);
    // design: Opus locks the design system; Sonnet renders every section (section 0 warms its cache) and repairs
    expect(r.models("design-system")).toEqual([OPUS]);
    const sections = [...mockModels.keys()].filter((k) => /^選項B長錄音\|section-\d+$/.test(k));
    expect(sections.length).toBeGreaterThanOrEqual(4);
    for (const k of sections) expect(mockModels.get(k)).toEqual([SONNET]);
    expect(r.models("section-1-repair")).toEqual([SONNET]);
    expect(r.calls("design")).toBe(0);
    // receipt: architect at the Gemini model, one Claude line per model, never above the cap
    expect(r.receipt.lines.filter((l) => l.item === "architect").map((l) => l.meta?.model)).toEqual([NEON]);
    expect(r.receipt.lines.filter((l) => l.item === "claude").map((l) => l.meta?.model).sort()).toEqual([OPUS, SONNET]);
    expect(r.receipt.totalMicros).toBeLessThanOrEqual(r.receipt.capMicros);
    // cost_events: the Gemini blueprint reuses claude_blueprint (allowed by the CHECK) with the model in meta_json
    expect(r.costs.find((c) => c.item === "claude_blueprint")!.meta).toMatchObject({ model: NEON, stage: "blueprint", provider: "gemini" });
    expect(r.costs.filter((c) => c.item === "claude_design").map((c) => c.meta.model).sort()).toEqual([OPUS, SONNET]);
  });

  it("Gemini blueprint fails → Claude Sonnet writes it in the same step; the fallback is audited and Gemini is not billed", async () => {
    const r = await run("選項B藍圖後備", 30, { notes: "[mock:gemini-blueprint-fail]" });
    expect(r.calls("gemini-blueprint")).toBe(1);
    expect(r.models("blueprint")).toEqual([SONNET]);
    expect(r.audit.find((a) => a.action === "harness.blueprint_fallback")?.meta).toMatchObject({ stage: "blueprint", provider: "gemini", to: SONNET });
    expect(r.receipt.lines.filter((l) => l.item === "architect").map((l) => l.meta?.model)).toEqual([SONNET]);
    expect(r.costs.find((c) => c.item === "claude_blueprint")!.meta).toMatchObject({ model: SONNET, provider: "claude" });
  });

  it("150 min: every 30-minute window and the reduce run on Gemini; a failing Gemini falls back to Sonnet per call", async () => {
    const ok = await run("選項B三小時", 150);
    for (let i = 0; i < 5; i++) expect(ok.models(`blueprint-w${i}`)).toEqual([NEON]);
    expect(ok.calls("gemini-blueprint-window")).toBe(5);
    expect(ok.models("blueprint-reduce")).toEqual([NEON]);
    expect(ok.receipt.lines.filter((l) => l.item === "architect").map((l) => l.meta?.model)).toEqual([NEON]);
    const fb = await run("選項B三小時後備", 150, { notes: "[mock:gemini-blueprint-fail]" });
    for (let i = 0; i < 5; i++) expect(fb.models(`blueprint-w${i}`)).toEqual([SONNET]);
    expect(fb.models("blueprint-reduce")).toEqual([SONNET]);
    expect(fb.audit.filter((a) => a.action === "harness.blueprint_fallback")).toHaveLength(6);
  });

  it("short single pass: crafted designs on Opus, clean on Sonnet", async () => {
    const crafted = await run("選項B短精緻", 6, { craftLevel: "crafted" });
    expect(crafted.models("design")).toEqual([OPUS]);
    expect(crafted.models("blueprint")).toEqual([NEON]);
    const clean = await run("選項B短樸素", 6, { craftLevel: "clean" });
    expect(clean.models("design")).toEqual([SONNET]);
    expect(clean.receipt.lines.filter((l) => l.item === "claude").map((l) => l.meta?.model)).toEqual([SONNET]);
  });
});
