import { describe, expect, it } from "vitest";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "./helpers";
import { config, type Env } from "../../worker/env";
import { hashIp } from "../../worker/lib/security/crypto";
import { d1Limit } from "../../worker/lib/security/ratelimit";
import { reserveDailyBudget, utcDay } from "../../worker/lib/security/guards";
import { creditBack } from "../../worker/lib/billing/charges";
import { sweep } from "../../worker/lib/jobs/sweep";
import { MAX_DOCUMENT_REVISION_CHARS } from "../../worker/routes/editor";

/** Security hardening: free-generation guards (C1), AI edit guards (H1), sweep windows (M1), guests (M2), headers (M4), batch DTOs (P1). */

type Err = { error?: { code: string } };

async function draftWithAudio(b: Browser, title = "免費防刷") {
  const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title } } });
  const up = await uploadFile(b, job.id, "audio", "a.wav", wavBytes(1));
  expect(up.status).toBe(200);
  return job.id;
}

async function freeRecord(b: Browser, title = "免費紀錄") {
  const id = await draftWithAudio(b, title);
  const start = await b.json<{ status: string } & Err>(`/api/jobs/${id}/start`, { json: { payment: "free" } });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const done = await waitForJob(b, id);
  expect(done.status, done.errorMessage ?? "").toBe("completed");
  return { jobId: id, recordId: done.recordId! };
}

const spend = async () => (await env.DB.prepare("SELECT micros, jobs, edits FROM daily_spend WHERE day = ?").bind(utcDay()).first<{ micros: number; jobs: number; edits: number }>()) ?? { micros: 0, jobs: 0, edits: 0 };

describe("C1: free generation guards", () => {
  it("mock mode keeps the per-network limits off by default; production defaults are strict", () => {
    const mock = config(env as unknown as Env).abuse;
    expect(mock).toMatchObject({ dailyBudgetMicros: 0, dailyFreeJobs: 0, freeJobsPerIpDaily: 0, freeActivePerIp: false, turnstile: null });
    const prod = config({ APP_URL: "https://inkspool.app", SESSION_SECRET: "s".repeat(40), TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" } as unknown as Env).abuse;
    expect(prod).toMatchObject({ dailyBudgetMicros: 50_000_000, dailyFreeJobs: 200, freeJobsPerIpDaily: 3, freeActivePerIp: true, aiEditsPerIpDaily: 60, turnstile: { siteKey: "site", secretKey: "secret" } });
    // Turnstile is skipped in mock mode even when keys are present; "0" turns a limit off
    expect(config({ ...(env as unknown as Env), TURNSTILE_SITE_KEY: "a", TURNSTILE_SECRET_KEY: "b" } as Env).abuse.turnstile).toBeNull();
    expect(config({ APP_URL: "https://inkspool.app", SESSION_SECRET: "s".repeat(40), FREE_JOBS_PER_IP_DAILY: "0", FREE_ACTIVE_PER_IP: "0" } as unknown as Env).abuse).toMatchObject({ freeJobsPerIpDaily: 0, freeActivePerIp: false });
  });

  it("N free starts per network per day, then 429 free_daily_limit; the job stays a draft", async () => {
    const vars = { FREE_JOBS_PER_IP_DAILY: "2" };
    const ip = "198.51.100.202";
    for (let i = 0; i < 2; i++) {
      const b = new Browser(ip, vars);
      await b.me();
      await freeRecord(b, `網路 ${i}`);
    }
    await sweep(env as unknown as Env); // M1: the 24-hour window must outlive the cron
    const c = new Browser(ip, vars);
    await c.me();
    const id = await draftWithAudio(c);
    const r = await c.json<Err>(`/api/jobs/${id}/start`, { json: { payment: "free" } });
    expect(r.status).toBe(429);
    expect(r.body.error?.code).toBe("free_daily_limit");
    const row = await env.DB.prepare("SELECT status, payment_method, start_ip_hash FROM jobs WHERE id = ?").bind(id).first<{ status: string; payment_method: string | null; start_ip_hash: string | null }>();
    expect(row).toEqual({ status: "draft", payment_method: null, start_ip_hash: null });
    // another network is unaffected
    const d = new Browser("198.51.100.203", vars);
    await d.me();
    await freeRecord(d, "別的網路");
  });

  it("one running free job per owner and per network", async () => {
    const vars = { FREE_ACTIVE_PER_IP: "1" };
    const ip = "198.51.100.210";
    const ipHash = await hashIp(config(env as unknown as Env).sessionSecret, ip);
    const a = new Browser(ip, vars);
    const me = await a.me();
    const t = Date.now();
    await env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, status, payment_method, payment_status, created_at, updated_at) VALUES ('job_freerunningaaaaaaaaa', 'guest', ?, 'editorial', 'generating', 'free', 'waived', ?, ?)").bind(me.guest!.id, t, t).run();
    const id = await draftWithAudio(a);
    const own = await a.json<Err>(`/api/jobs/${id}/start`, { json: { payment: "free" } });
    expect(own.status).toBe(429);
    expect(own.body.error?.code).toBe("free_job_active");
    expect((await env.DB.prepare("SELECT status, payment_method FROM jobs WHERE id = ?").bind(id).first())!).toEqual({ status: "draft", payment_method: null });

    // a different guest on the same network is blocked by the network's running job …
    await env.DB.prepare("UPDATE jobs SET owner_id = 'g_someoneelseaaaaaaaaa', start_ip_hash = ? WHERE id = 'job_freerunningaaaaaaaaa'").bind(ipHash).run();
    const b = new Browser(ip, vars);
    await b.me();
    const id2 = await draftWithAudio(b);
    expect((await b.json<Err>(`/api/jobs/${id2}/start`, { json: { payment: "free" } })).body.error?.code).toBe("free_job_active");
    // … until it finishes
    await env.DB.prepare("UPDATE jobs SET status = 'completed' WHERE id = 'job_freerunningaaaaaaaaa'").run();
    expect((await b.json<{ status: string }>(`/api/jobs/${id2}/start`, { json: { payment: "free" } })).body.status).toBe("queued");
    expect((await waitForJob(b, id2)).status).toBe("completed");
  });

  it("the daily budget breaker refuses a start it cannot cover, and gives the claim back", async () => {
    const b = new Browser(undefined, { FREE_DAILY_BUDGET_USD: "0.000001" });
    await b.me();
    const id = await draftWithAudio(b);
    const r = await b.json<Err>(`/api/jobs/${id}/start`, { json: { payment: "free" } });
    expect(r.status).toBe(503);
    expect(r.body.error?.code).toBe("free_budget_exhausted");
    expect((await env.DB.prepare("SELECT status, payment_method, free_reserved_micros FROM jobs WHERE id = ?").bind(id).first())!).toEqual({ status: "draft", payment_method: null, free_reserved_micros: 0 });
    // the same draft starts once the breaker allows it (nothing was left half-claimed)
    const ok = new Browser(undefined, {});
    ok.cookies = b.cookies;
    ok.csrf = b.csrf;
    expect((await ok.json<{ status: string }>(`/api/jobs/${id}/start`, { json: { payment: "free" } })).body.status).toBe("queued");
    await waitForJob(ok, id);
  });

  it("parallel reservations never pass the ceiling, and a finished free job keeps only what it spent", async () => {
    const day = "2099-01-01";
    const tight = { ...(env as unknown as Env), FREE_DAILY_BUDGET_USD: "0.3", FREE_DAILY_JOBS: "100" } as Env;
    const t = Date.parse(`${day}T12:00:00Z`);
    const results = await Promise.all(Array.from({ length: 10 }, () => reserveDailyBudget(tight, "job", 100_000, t)));
    expect(results.filter(Boolean)).toHaveLength(3);
    expect((await env.DB.prepare("SELECT micros, jobs FROM daily_spend WHERE day = ?").bind(day).first())!).toEqual({ micros: 300_000, jobs: 3 });
    const jobsCap = { ...(env as unknown as Env), FREE_DAILY_JOBS: "1" } as Env;
    expect(await reserveDailyBudget(jobsCap, "job", 1, Date.parse("2099-01-02T00:00:00Z"))).not.toBeNull();
    expect(await reserveDailyBudget(jobsCap, "job", 1, Date.parse("2099-01-02T00:00:00Z"))).toBeNull();
    // AI edits do not count as jobs
    expect(await reserveDailyBudget(jobsCap, "edit", 1, Date.parse("2099-01-02T00:00:00Z"))).not.toBeNull();

    const before = await spend();
    const b = new Browser();
    await b.me();
    const { jobId } = await freeRecord(b, "預算結算");
    const job = (await env.DB.prepare("SELECT final_cost_micros, free_reserved_micros, quote_micros FROM jobs WHERE id = ?").bind(jobId).first<{ final_cost_micros: number; free_reserved_micros: number; quote_micros: number }>())!;
    expect(job.free_reserved_micros).toBe(0);
    expect(job.quote_micros).toBeGreaterThanOrEqual(job.final_cost_micros);
    const after = await spend();
    expect(after.micros - before.micros).toBe(job.final_cost_micros);
    expect(after.jobs - before.jobs).toBe(1);
  });
});

describe("H1: AI revision guards", () => {
  async function editableRecord(b: Browser) {
    const { recordId } = await freeRecord(b, "AI 修改防護");
    const st = await b.json<{ rev: number }>(`/api/records/${recordId}/editor`);
    expect(st.status).toBe(200);
    return { recordId, rev: st.body.rev };
  }
  const chat = (b: Browser, id: string, scope: "document" | "block" = "document", targetBlockId?: string) => b.json<Err & { message?: { content: string } }>(`/api/records/${id}/chat`, { json: { scope, instruction: "把語氣改得更口語一點", ...(targetBlockId ? { targetBlockId } : {}) } });

  it("whole-document revisions refuse oversized articles; the per-turn cost ceiling refuses big turns", async () => {
    const b = new Browser();
    await b.me();
    const { recordId, rev } = await editableRecord(b);
    const filler = `<p data-block-id="b-fillerab">${"長".repeat(MAX_DOCUMENT_REVISION_CHARS)}</p>`;
    const put = await b.json(`/api/records/${recordId}/content`, { method: "PUT", json: { article: `<article class="ink-record"><h1 data-block-id="b-titleabc">標題</h1>${filler}</article>`, baseRev: rev } });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const big = await chat(b, recordId);
    expect(big.status).toBe(413);
    expect(big.body.error?.code).toBe("document_too_large");
    // nothing was reserved for a refused turn
    const before = await spend();

    const c = new Browser(undefined, { AI_REVISION_MAX_USD: "0.0001" });
    await c.me();
    const r2 = await editableRecord(c);
    const costly = await chat(c, r2.recordId);
    expect(costly.status).toBe(413);
    expect(costly.body.error?.code).toBe("revision_too_large");
    expect((await spend()).edits).toBe(before.edits);
  });

  it("per-network daily AI edits, and every turn is counted against the daily breaker then settled to its cost", async () => {
    const b = new Browser("198.51.100.220", { AI_EDITS_PER_IP_DAILY: "1" });
    await b.me();
    const { recordId } = await editableRecord(b);
    const before = await spend();
    const ok = await chat(b, recordId);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const after = await spend();
    expect(after.edits - before.edits).toBe(1);
    const cost = (await env.DB.prepare("SELECT COALESCE(SUM(amount_micros), 0) AS c FROM cost_events WHERE record_id = ? AND item = 'claude_revision'").bind(recordId).first<{ c: number }>())!.c;
    expect(after.micros - before.micros).toBe(cost);
    const again = await chat(b, recordId);
    expect(again.status).toBe(429);
    expect(again.body.error?.code).toBe("ai_daily_limit");
    // a fresh guest on the same network does not reset it
    const g = new Browser("198.51.100.220", { AI_EDITS_PER_IP_DAILY: "1" });
    await g.me();
    expect((await chat(g, recordId)).status).toBe(404); // not theirs, and no AI call happens
  });

  it("the breaker refuses AI turns once the day is full", async () => {
    const b = new Browser(undefined, { FREE_DAILY_BUDGET_USD: "0.000001" });
    await b.me();
    const plain = new Browser();
    plain.cookies = b.cookies;
    plain.csrf = b.csrf;
    const { recordId } = await freeRecord(plain, "AI 熔斷");
    const r = await chat(b, recordId);
    expect(r.status).toBe(503);
    expect(r.body.error?.code).toBe("ai_budget_exhausted");
  });
});

describe("M1 / M2 / M4 / P1", () => {
  it("M1: the sweep keeps live 24-hour windows and drops ended short ones", async () => {
    const t = Date.now();
    await d1Limit(env.DB, "test:m1-day", 1, 24 * 3600_000, t);
    const row = await env.DB.prepare("SELECT window_start, expires_at FROM rate_limits WHERE key = 'test:m1-day'").first<{ window_start: number; expires_at: number }>();
    expect(row!.expires_at - row!.window_start).toBe(24 * 3600_000);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO rate_limits (key, window_start, count, expires_at) VALUES ('preview-ip:m1', ?, 1, ?)").bind(t - 5 * 3600_000, t + 19 * 3600_000),
      env.DB.prepare("INSERT INTO rate_limits (key, window_start, count, expires_at) VALUES ('api:m1', ?, 3, ?)").bind(t - 2 * 3600_000, t - 2 * 3600_000 + 60_000),
      env.DB.prepare("INSERT INTO rate_limits (key, window_start, count) VALUES ('legacy:m1', ?, 3)").bind(t - 2 * 3600_000),
    ]);
    await sweep(env as unknown as Env);
    const keys = (await env.DB.prepare("SELECT key FROM rate_limits WHERE key LIKE '%m1%'").all<{ key: string }>()).results.map((r) => r.key).sort();
    expect(keys).toEqual(["preview-ip:m1", "test:m1-day"]);
  });

  it("M2: one network mints a limited number of guests an hour; past it /api/me still answers anonymously", async () => {
    const vars = { GUESTS_PER_IP_HOURLY: "2" };
    const ids: (string | undefined)[] = [];
    const browsers: Browser[] = [];
    for (let i = 0; i < 3; i++) {
      const b = new Browser("198.51.100.230", vars);
      const me = await b.me();
      browsers.push(b);
      ids.push(me.guest?.id);
      expect(me.csrf).toBeTruthy();
    }
    expect(ids.filter(Boolean)).toHaveLength(2);
    expect(ids[2]).toBeUndefined();
    // a returning guest (cookie already set) is never affected
    expect((await browsers[0]!.me()).guest?.id).toBe(ids[0]);
    // creating work past the ceiling answers 429 instead of minting another guest
    expect((await browsers[2]!.json("/api/jobs", { json: { mode: "editorial" } })).status).toBe(429);
  });

  it("M2: the sweep removes month-old guests that never owned anything, and a swept guest can still be claimed", async () => {
    const old = Date.now() - 40 * 86_400_000;
    await env.DB.batch([
      env.DB.prepare("INSERT INTO guests (id, created_at, last_seen_at) VALUES ('g_emptyoldaaaaaaaaaaaa', ?, ?)").bind(old, old),
      env.DB.prepare("INSERT INTO guests (id, created_at, last_seen_at) VALUES ('g_withjobaaaaaaaaaaaaa', ?, ?)").bind(old, old),
      env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, status, created_at, updated_at) VALUES ('job_ownedbyoldguestaaaa', 'guest', 'g_withjobaaaaaaaaaaaaa', 'editorial', 'cancelled', ?, ?)").bind(old, old),
    ]);
    await sweep(env as unknown as Env);
    const left = (await env.DB.prepare("SELECT id FROM guests WHERE id IN ('g_emptyoldaaaaaaaaaaaa','g_withjobaaaaaaaaaaaaa')").all<{ id: string }>()).results.map((r) => r.id);
    expect(left).toEqual(["g_withjobaaaaaaaaaaaaa"]);
    const { claimGuest } = await import("../../worker/lib/auth/identity");
    await env.DB.prepare("INSERT INTO users (id, email, created_at, updated_at) VALUES ('u_sweptclaimaaaaaaaaaa', 'swept-claim@example.edu', 1, 1)").run();
    await env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, status, created_at, updated_at) VALUES ('job_afterguestsweepaaa', 'guest', 'g_emptyoldaaaaaaaaaaaa', 'editorial', 'draft', 1, 1)").run();
    expect(await claimGuest(env as unknown as Env, "g_emptyoldaaaaaaaaaaaa", "u_sweptclaimaaaaaaaaaa", null)).toBeGreaterThan(0);
    expect((await env.DB.prepare("SELECT owner_type, owner_id FROM jobs WHERE id = 'job_afterguestsweepaaa'").first())!).toEqual({ owner_type: "user", owner_id: "u_sweptclaimaaaaaaaaaa" });
  });

  it("M5: tips are limited per network, not just per guest", async () => {
    const vars = { TIPS_PER_IP_HOURLY: "2" };
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) {
      const b = new Browser("198.51.100.240", vars);
      await b.me();
      codes.push((await b.json("/api/tips", { json: { amount: 100 } })).status);
    }
    expect(codes.slice(0, 2).every((s) => s === 200)).toBe(true);
    expect(codes[2]).toBe(429);
  });

  it("M4: a header that claims far less audio than the file holds is refused at upload, before any STT", async () => {
    const b = new Browser();
    await b.me();
    const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial" } });
    const bytes = wavBytes(120, 8000); // ~1.9 MB of PCM
    new DataView(bytes.buffer).setUint32(40, 1600, true); // data chunk claims 0.1 s
    const up = await uploadFile(b, job.id, "audio", "forged-short.wav", bytes);
    expect(up.status).toBe(400);
    expect((up.body as Err).error?.code).toBe("audio_header_mismatch");
    // an honest recording of the same size is fine
    const honest = await uploadFile(b, job.id, "audio", "honest.wav", wavBytes(120, 8000));
    expect(honest.status).toBe(200);
  });

  it("P1: GET /api/jobs (batched) returns exactly what GET /api/jobs/:id returns for each job, tips included", async () => {
    const b = new Browser();
    await b.me();
    const a1 = await freeRecord(b, "列表一");
    const a2 = await freeRecord(b, "列表二");
    const owner = (await env.DB.prepare("SELECT owner_id FROM jobs WHERE id = ?").bind(a1.jobId).first<{ owner_id: string }>())!.owner_id;
    const t = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO payments (id, owner_type, owner_id, kind, job_id, record_id, amount_cents, currency, status, created_at, updated_at) VALUES ('pay_tiponrecordaaaaaaaa', 'guest', ?, 'tip', NULL, ?, 150, 'usd', 'paid', ?, ?)").bind(owner, a1.recordId, t, t),
      env.DB.prepare("INSERT INTO payments (id, owner_type, owner_id, kind, job_id, record_id, amount_cents, currency, status, created_at, updated_at) VALUES ('pay_tiponjobaaaaaaaaaaa', 'guest', ?, 'tip', ?, ?, 200, 'usd', 'paid', ?, ?)").bind(owner, a1.jobId, a1.recordId, t, t),
      env.DB.prepare("INSERT INTO payments (id, owner_type, owner_id, kind, job_id, record_id, amount_cents, currency, status, created_at, updated_at) VALUES ('pay_tippendingaaaaaaaa', 'guest', ?, 'tip', ?, NULL, 999, 'usd', 'pending', ?, ?)").bind(owner, a2.jobId, t, t),
    ]);
    const list = await b.json<{ jobs: { id: string; tips?: { total: number } }[] }>("/api/jobs");
    expect(list.body.jobs.map((j) => j.id)).toEqual([a2.jobId, a1.jobId]);
    for (const j of list.body.jobs) expect(j).toEqual((await b.json(`/api/jobs/${j.id}`)).body);
    expect(list.body.jobs.find((j) => j.id === a1.jobId)!.tips?.total).toBe(350);
    expect(list.body.jobs.find((j) => j.id === a2.jobId)!.tips?.total).toBe(0);
  });
});

describe("H2: guest credit is idempotent", () => {
  it("creditBack with the same key credits a guest once", async () => {
    const owner = { type: "guest" as const, id: "g_creditonceaaaaaaaaaa" };
    const e = env as unknown as Env;
    expect(await creditBack(e, owner, 5_000, "test", "unit:once", "job_x", "pay_x")).toBe(true);
    expect(await creditBack(e, owner, 5_000, "test", "unit:once", "job_x", "pay_x")).toBe(false);
    await Promise.all([creditBack(e, owner, 7, "t", "unit:race", "j", "p"), creditBack(e, owner, 7, "t", "unit:race", "j", "p"), creditBack(e, owner, 7, "t", "unit:race", "j", "p")]);
    const bal = await env.DB.prepare("SELECT credit_micros FROM owner_balances WHERE owner_type = 'guest' AND owner_id = ?").bind(owner.id).first<{ credit_micros: number }>();
    expect(bal!.credit_micros).toBe(5_007);
  });
});
