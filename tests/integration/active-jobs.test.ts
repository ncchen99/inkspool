import { describe, expect, it } from "vitest";
import { Browser, env } from "./helpers";
import type { MeDTO } from "../../shared/types";

/** Phase 23: /api/me lists this session's running jobs, and only this session's. */
describe("active background jobs in /api/me", () => {
  it("shows the caller's running jobs (newest first, titled), never another guest's, never finished or unpaid drafts", async () => {
    const a = new Browser("203.0.113.31");
    const b = new Browser("203.0.113.32");
    const meA = await a.me();
    await b.me();
    const insert = (id: string, owner: string, status: string, created: number, title = "") =>
      env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, byoai, options_json, context_json, status, created_at, updated_at) VALUES (?, 'guest', ?, 'editorial', 0, '{}', ?, ?, ?, ?)")
        .bind(id, owner, JSON.stringify({ title }), status, created, created)
        .run();
    await insert("job_activeA1aaaaaaaaaaaa", meA.guest!.id, "transcribing", 1_000, "週會");
    await insert("job_activeA2aaaaaaaaaaaa", meA.guest!.id, "generating", 2_000);
    await insert("job_activeA3aaaaaaaaaaaa", meA.guest!.id, "completed", 3_000);
    await insert("job_activeA4aaaaaaaaaaaa", meA.guest!.id, "draft", 4_000);
    await insert("job_activeA5aaaaaaaaaaaa", meA.guest!.id, "awaiting_payment", 5_000);
    const mine = (await a.json<MeDTO>("/api/me")).body.activeJobs!;
    expect(mine.map((j) => [j.id, j.status, j.title])).toEqual([
      ["job_activeA2aaaaaaaaaaaa", "generating", null],
      ["job_activeA1aaaaaaaaaaaa", "transcribing", "週會"],
    ]);
    expect((await b.json<MeDTO>("/api/me")).body.activeJobs).toEqual([]);
  });

  it("a second paid job can start while one is still running (only unpaid previews are one at a time)", async () => {
    const a = new Browser("203.0.113.33");
    const me = await a.me();
    await env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, byoai, options_json, context_json, status, created_at, updated_at) VALUES ('job_runningbbbbbbbbbbbbbb', 'guest', ?, 'editorial', 0, '{}', '{}', 'generating', 1, 1)").bind(me.guest!.id).run();
    const { body: job } = await a.json<{ id: string }>("/api/jobs", { json: { mode: "transcript", context: { title: "第二份" } } });
    expect(job.id).toMatch(/^job_/);
    const r = await a.json<{ status?: string; error?: { code: string } }>(`/api/jobs/${job.id}/start`, { json: { payment: "checkout" } });
    expect(r.body.error?.code).not.toBe("too_many_active");
  });
});
