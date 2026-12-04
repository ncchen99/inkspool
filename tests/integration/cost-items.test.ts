import { describe, expect, it } from "vitest";
import { env } from "./helpers";
import { LINE_ITEMS, finalize } from "../../shared/pricing";
import { costEventItem } from "../../worker/lib/jobs/pipeline";

/**
 * Phase 23 P0: settle wrote cost_events.item = 'entity_verification', which the CHECK constraint
 * rejected, so a paid job failed after its record was made. Every item the code can write must be
 * accepted by the schema the migrations actually build.
 */
describe("cost_events accepts every item the code writes", () => {
  it("each receipt line item, in both pipeline shapes, plus the editor's claude_revision", async () => {
    const job = `job_costitems${Date.now().toString(36)}`;
    await env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, byoai, options_json, context_json, status, created_at, updated_at) VALUES (?, 'guest', 'g_cost', 'editorial', 0, '{}', '{}', 'draft', 1, 1)").bind(job).run();
    const items = new Set<string>(["claude_revision"]);
    for (const li of LINE_ITEMS) for (const threeStage of [true, false]) items.add(costEventItem(li, threeStage));
    expect(items).toContain("entity_verification");
    for (const item of items) {
      const r = env.DB.prepare("INSERT INTO cost_events (id, job_id, item, quantity, unit, unit_cost_micros, amount_micros, meta_json, created_at) VALUES (?, ?, ?, 1, 'line', 1, 1, '{}', 1)").bind(`cost_${item}_${Math.random().toString(36).slice(2)}`, job, item);
      await expect(r.run(), item).resolves.toBeTruthy();
    }
    await expect(env.DB.prepare("INSERT INTO cost_events (id, job_id, item, quantity, unit, unit_cost_micros, amount_micros, meta_json, created_at) VALUES ('cost_bad', ?, 'not_an_item', 1, 'line', 1, 1, '{}', 1)").bind(job).run()).rejects.toThrow(/CHECK/);
  });

  it("Phase 25 Option B: every line finalize() emits (Gemini 4 Neon blueprint, Opus + Sonnet design) is accepted by the CHECK", async () => {
    const job = `job_optionb${Date.now().toString(36)}`;
    await env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, byoai, options_json, context_json, status, created_at, updated_at) VALUES (?, 'guest', 'g_cost', 'editorial', 0, '{}', '{}', 'draft', 1, 1)").bind(job).run();
    const u = { input_tokens: 1_000, output_tokens: 1_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    const receipt = finalize(
      {
        sonioxDurationsMs: [60_000],
        gemini: { audioTokens: 1, textTokens: 1, outputTokens: 1 },
        hosted: true,
        writer: { model: "gemini-4-neon", inputTokens: 1, outputTokens: 1 },
        verify: { model: "gemini-4-hydrogen", inputTokens: 1, outputTokens: 1, searchQueries: 1 },
        architect: [{ model: "gemini-4-neon", usage: u }, { model: "anthropic.claude-sonnet-5", usage: u }],
        claude: [{ model: "anthropic.claude-opus-5-5", usage: u }, { model: "anthropic.claude-sonnet-5", usage: u }],
      },
      1e9,
    );
    expect(receipt.lines.filter((l) => l.item === "architect").map((l) => l.meta?.model)).toEqual(["gemini-4-neon", "anthropic.claude-sonnet-5"]);
    for (const l of receipt.lines) {
      const item = costEventItem(l.item, true);
      const meta = JSON.stringify({ label: l.label, model: l.meta?.model, ...(l.item === "architect" ? { stage: "blueprint" } : {}) });
      await expect(env.DB.prepare("INSERT INTO cost_events (id, job_id, item, quantity, unit, unit_cost_micros, amount_micros, meta_json, created_at) VALUES (?, ?, ?, 1, 'line', ?, ?, ?, 1)").bind(`cost_b_${Math.random().toString(36).slice(2)}`, job, item, l.amountMicros, l.amountMicros, meta).run(), item).resolves.toBeTruthy();
    }
    const rows = await env.DB.prepare("SELECT item, meta_json FROM cost_events WHERE job_id = ? AND item = 'claude_blueprint'").bind(job).all<{ meta_json: string }>();
    expect(rows.results.map((r) => JSON.parse(r.meta_json).model)).toEqual(["gemini-4-neon", "anthropic.claude-sonnet-5"]);
  });
});
