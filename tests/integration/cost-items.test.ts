import { describe, expect, it } from "vitest";
import { env } from "./helpers";
import { LINE_ITEMS } from "../../shared/pricing";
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
});
