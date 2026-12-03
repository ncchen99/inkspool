import { describe, expect, it } from "vitest";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "./helpers";
import { mockCalls, mockSectionLog } from "../../worker/lib/generation/mock";

/** Phase 24B: an 80-minute recording (low-rate WAV, mock providers) takes the sectioned path end to end. */
async function runLong(title: string, notes = "") {
  const b = new Browser();
  await b.me();
  const created = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title, speakers: "1=方方, 2=念誠", terms: "", notes } } });
  const jobId = created.body.id;
  expect((await uploadFile(b, jobId, "audio", "long.wav", wavBytes(80 * 60, 100))).status).toBe(200);
  const quote = await b.json<{ quote: { plan?: { path: string; sections: number }; capMicros: number } }>(`/api/jobs/${jobId}/quote`);
  const start = await b.json<{ checkoutUrl: string }>(`/api/jobs/${jobId}/start`, { json: { payment: "checkout" } });
  await b.fetch(`${new URL(start.body.checkoutUrl).pathname}/pay`, { method: "POST" });
  const done = await waitForJob(b, jobId, ["completed", "failed"], 40_000);
  expect(done.status, done.errorMessage ?? "").toBe("completed");
  const job = await b.json<{ receipt: { totalMicros: number; capMicros: number; lines: { item: string }[] }; events: { message: string | null }[] }>(`/api/jobs/${jobId}`);
  const audits = await env.DB.prepare("SELECT action, meta_json FROM audit_logs WHERE target_id = ? AND action LIKE 'harness.%' ORDER BY created_at, rowid").bind(jobId).all<{ action: string; meta_json: string }>();
  const costs = await env.DB.prepare("SELECT item, meta_json FROM cost_events WHERE job_id = ? ORDER BY rowid").bind(jobId).all<{ item: string; meta_json: string }>();
  const rec = await env.DB.prepare("SELECT html_r2_key FROM records WHERE job_id = ?").bind(jobId).first<{ html_r2_key: string }>();
  const html = await (await env.STORAGE.get(rec!.html_r2_key))!.text();
  const audit = audits.results.map((a) => ({ action: a.action, meta: JSON.parse(a.meta_json) as Record<string, unknown> }));
  const plan = audit.find((a) => a.action === "harness.plan")!.meta as { path: string; sections: number };
  const calls = (stage: string) => mockCalls.get(`${title}|${stage}`) ?? 0;
  return { jobId, quote: quote.body.quote, receipt: job.body.receipt, events: job.body.events.map((e) => e.message ?? ""), audit, costs: costs.results, html, plan, calls, log: mockSectionLog.filter((l) => l.title === title) };
}

describe("Phase 24B adaptive sectioned harness (mock providers, real D1/R2/KV)", () => {
  it("an 80-minute record is planned, written and designed in sections; warm-then-fan-out; one receipt line; counts in meta_json", async () => {
    const r = await runLong("長錄音分段");
    expect(r.quote.plan?.path).toBe("sectioned");
    expect(r.plan.path).toBe("sectioned");
    const n = r.plan.sections;
    expect(n).toBeGreaterThanOrEqual(4);
    expect(r.calls("blueprint")).toBe(1);
    expect(r.calls("writer")).toBe(n);
    expect(r.calls("design-system")).toBe(1);
    expect(r.calls("design")).toBe(0);
    for (let i = 0; i < n; i++) expect(r.calls(`section-${i}`)).toBe(1);
    // warm-then-fan-out: section 0 finishes before any other section starts
    const end0 = r.log.findIndex((l) => l.index === 0 && l.event === "end");
    const firstOther = r.log.findIndex((l) => l.index !== 0 && l.event === "start");
    expect(end0).toBeGreaterThanOrEqual(0);
    expect(end0).toBeLessThan(firstOther);
    // then at most 3 in flight
    let inFlight = 0;
    let peak = 0;
    for (const l of r.log) {
      inFlight += l.event === "start" ? 1 : -1;
      peak = Math.max(peak, inFlight);
    }
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
    // every chapter in the record, in order, under one design system
    for (let k = 1; k <= 8; k++) expect(r.html).toContain(`第 ${k} 段`);
    expect(r.html).toContain('data-mood="broadsheet"');
    expect(r.html.match(/<h1\b/g)).toHaveLength(1);
    expect(r.html).toContain("class=\"tldr\"");
    // receipt: one Claude design line (merged), cost_events keep their items and record the counts
    expect(r.receipt.lines.filter((l) => l.item === "claude")).toHaveLength(1);
    expect(r.receipt.totalMicros).toBeLessThanOrEqual(r.receipt.capMicros);
    const design = r.costs.find((c) => c.item === "claude_design")!;
    expect(JSON.parse(design.meta_json)).toMatchObject({ sections: n, repairs: 0 });
    expect(JSON.parse(r.costs.find((c) => c.item === "gemini_writing")!.meta_json)).toMatchObject({ sections: n });
    expect(r.events.some((m) => m.includes(`撰寫第 2／${n} 段`))).toBe(true);
    expect(r.events.some((m) => m.includes("建立版面系統"))).toBe(true);
    expect(r.events.some((m) => m.includes(`排版第 ${n}／${n} 章`))).toBe(true);
    expect(r.audit.filter((a) => a.action === "harness.qa")).toHaveLength(1);
    expect(r.audit.some((a) => a.action === "harness.section_fallback")).toBe(false);
  });

  it("section 2 fails on attempt 1 → the retry re-renders only section 2 (design system and other sections are not called again)", async () => {
    const r = await runLong("第二段重試", "[mock:section-fail-once:2]");
    const n = r.plan.sections;
    expect(r.calls("design-system")).toBe(1);
    expect(r.calls("blueprint")).toBe(1);
    expect(r.calls("writer")).toBe(n);
    expect(r.calls("section-2")).toBe(2);
    for (let i = 0; i < n; i++) if (i !== 2) expect(r.calls(`section-${i}`)).toBe(1);
    expect(r.audit.some((a) => a.action === "harness.section_fallback")).toBe(false);
  });

  it("section 3 broken once → only section 3 is repaired (healthy sections untouched) and the repair is kept", async () => {
    const r = await runLong("第三段修補", "[mock:section-broken-once:3]");
    const n = r.plan.sections;
    expect(r.calls("section-3-repair")).toBe(1);
    for (let i = 0; i < n; i++) {
      expect(r.calls(`section-${i}`)).toBe(1);
      if (i !== 3) expect(r.calls(`section-${i}-repair`)).toBe(0);
    }
    const qa = r.audit.filter((a) => a.action === "harness.qa");
    expect(qa.map((a) => a.meta.pass)).toEqual([1, 2]);
    expect(qa[0]!.meta.hardSections).toEqual([3]);
    expect(qa[1]!.meta.hardSections).toEqual([]);
    expect(qa[1]!.meta.repaired).toEqual([3]);
    expect(r.audit.find((a) => a.action === "harness.repair")?.meta).toMatchObject({ sections: [3], failed: [] });
    expect(r.audit.some((a) => a.action === "harness.section_fallback")).toBe(false);
    expect(JSON.parse(r.costs.find((c) => c.item === "claude_design")!.meta_json)).toMatchObject({ repairs: 1 });
    expect(r.html).not.toMatch(/<svg[^>]*>(?:(?!<\/svg>)[\s\S])*$/);
  });

  it("section 3 still broken after its repair → rendered deterministically from its manuscript, logged; no second repair", async () => {
    const r = await runLong("第三段後備", "[mock:section-broken:3]");
    expect(r.calls("section-3-repair")).toBe(1);
    const fb = r.audit.find((a) => a.action === "harness.section_fallback");
    expect(fb?.meta).toMatchObject({ sections: [3], pass: 2 });
    expect(r.audit.filter((a) => a.action === "harness.repair")).toHaveLength(1);
    // section 3's chapters are present (plain base classes), the record is closed and well-formed
    const qa2 = r.audit.filter((a) => a.action === "harness.qa")[1]!;
    expect(qa2.meta.hardSections).toEqual([3]);
    expect(r.html).toMatch(/<\/article>/);
    expect((r.html.match(/<svg\b/g) ?? []).length).toBe((r.html.match(/<\/svg>/g) ?? []).length);
  });

  it("two broken sections plus a third → at most 2 repairs per job; the third falls back without a repair", async () => {
    const r = await runLong("修補上限", "[mock:section-broken:1][mock:section-broken:2][mock:section-broken:3]");
    const repaired = [1, 2, 3].filter((i) => r.calls(`section-${i}-repair`) > 0);
    expect(repaired).toHaveLength(2);
    expect(r.audit.find((a) => a.action === "harness.section_fallback")?.meta.sections).toEqual([1, 2, 3]);
  });
});
