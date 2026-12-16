import { describe, expect, it } from "vitest";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "./helpers";
import { failJob } from "../../worker/lib/jobs/pipeline";
import { signStripePayload } from "../../worker/lib/billing/stripe";
import { debit } from "../../worker/lib/billing/wallet";

async function login(b: Browser, email: string) {
  await b.me();
  const start = await b.json("/api/auth/email/start", { json: { email, redirect: "/library" } });
  expect(start.status).toBe(200);
  const mail = await b.json<{ mail: { body_text: string } }>(`/api/dev/outbox?email=${encodeURIComponent(email)}`);
  const code = /驗證碼：(\d{6})/.exec(mail.body.mail.body_text)![1]!;
  const link = /(http:\/\/localhost:5173\/api\/auth\/email\/verify\?token=[A-Za-z0-9_%-]+)/.exec(mail.body.mail.body_text)![1]!;
  return { code, link };
}

async function topup(b: Browser, cents: number) {
  const r = await b.json<{ checkoutUrl: string }>("/api/wallet/topup", { json: { cents } });
  expect(r.status).toBe(200);
  const path = new URL(r.body.checkoutUrl).pathname;
  const pay = await b.fetch(`${path}/pay`, { method: "POST" });
  expect(pay.headers.get("location")).toBe("/wallet?topup=success");
}

describe("accounts, guest claiming and wallet", () => {
  it("magic-link OTP login claims guest work; wrong codes are limited", async () => {
    const b = new Browser();
    const guest = (await b.me()).guest!.id;
    const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial" } });
    const { code } = await login(b, "Fang@Example.edu");
    for (let i = 0; i < 2; i++) expect((await b.json("/api/auth/email/otp", { json: { email: "fang@example.edu", code: code === "000000" ? "111111" : "000000" } })).status).toBe(400);
    const ok = await b.json<{ redirect: string }>("/api/auth/email/otp", { json: { email: "fang@example.edu", code } });
    expect(ok.status).toBe(200);
    expect(ok.body.redirect).toBe("/library");
    const me = await b.me();
    expect(me.user).not.toBeNull();
    const owned = await env.DB.prepare("SELECT owner_type, owner_id FROM jobs WHERE id = ?").bind(job.id).first<{ owner_type: string; owner_id: string }>();
    expect(owned).toEqual({ owner_type: "user", owner_id: me.user!.id });
    const g = await env.DB.prepare("SELECT claimed_by_user_id FROM guests WHERE id = ?").bind(guest).first<{ claimed_by_user_id: string }>();
    expect(g!.claimed_by_user_id).toBe(me.user!.id);
    // code reuse fails
    expect((await b.json("/api/auth/email/otp", { json: { email: "fang@example.edu", code } })).status).toBe(400);
  });

  it("magic link logs in once and rejects open redirects", async () => {
    const b = new Browser();
    await b.me();
    await b.json("/api/auth/email/start", { json: { email: "nc@example.edu", redirect: "//evil.example/x" } });
    const mail = await b.json<{ mail: { body_text: string } }>("/api/dev/outbox?email=nc@example.edu");
    const link = /(http:\/\/localhost:5173\/api\/auth\/email\/verify\?token=[A-Za-z0-9_%-]+)/.exec(mail.body.mail.body_text)![1]!;
    const path = new URL(link).pathname + new URL(link).search;
    const first = await b.fetch(path);
    expect(first.status).toBe(302);
    expect(first.headers.get("location")).toBe("/library");
    expect((await b.me()).user?.email).toBe("nc@example.edu");
    const again = await new Browser().fetch(path);
    expect(again.headers.get("location")).toBe("/login?error=expired_link");
    await b.json("/api/auth/logout", { json: {} });
    expect((await b.me()).user).toBeNull();
  });

  it("wallet: top-up, hold the cap, settle exact cost, ledger + CSV", async () => {
    const b = new Browser();
    const { code } = await login(b, "wallet@example.edu");
    await b.json("/api/auth/email/otp", { json: { email: "wallet@example.edu", code } });
    await b.me();
    await topup(b, 300);
    let w = await b.json<{ balanceMicros: number; ledger: { type: string }[] }>("/api/wallet");
    expect(w.body.balanceMicros).toBe(3_000_000);

    const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "minutes", options: { depth: "brief", chartDensity: "lean" } } });
    await uploadFile(b, job.id, "audio", "a.wav", wavBytes(1));
    const start = await b.json<{ status: string }>(`/api/jobs/${job.id}/start`, { json: { payment: "wallet" } });
    expect(start.body.status).toBe("queued");
    const done = await waitForJob(b, job.id);
    expect(done.status).toBe("completed");
    const j = await b.json<{ receipt: { totalMicros: number } }>(`/api/jobs/${job.id}`);
    w = await b.json("/api/wallet");
    expect(w.body.balanceMicros).toBe(3_000_000 - j.body.receipt.totalMicros);
    expect(w.body.ledger.map((l) => l.type)).toEqual(["debit", "release", "hold", "topup"]);
    const csv = await b.fetch("/api/wallet/ledger.csv");
    const text = await csv.text();
    expect(text).toContain("topup");
    expect(text.split("\r\n").length).toBeGreaterThan(4);
  });

  it("insufficient balance is refused without side effects; guests cannot use the wallet", async () => {
    const guest = new Browser();
    await guest.me();
    const { body: gj } = await guest.json<{ id: string }>("/api/jobs", { json: { mode: "editorial" } });
    await uploadFile(guest, gj.id, "audio", "a.wav", wavBytes(1));
    expect((await guest.json(`/api/jobs/${gj.id}/start`, { json: { payment: "wallet" } })).status).toBe(401);

    const b = new Browser();
    const { code } = await login(b, "poor@example.edu");
    await b.json("/api/auth/email/otp", { json: { email: "poor@example.edu", code } });
    await b.me();
    const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial" } });
    await uploadFile(b, job.id, "audio", "a.wav", wavBytes(1));
    const r = await b.json<{ error: { code: string } }>(`/api/jobs/${job.id}/start`, { json: { payment: "wallet" } });
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe("insufficient_balance");
    const after = await b.json<{ status: string }>(`/api/jobs/${job.id}`);
    expect(after.body.status).toBe("draft");
    expect((await b.json<{ ledger: unknown[] }>("/api/wallet")).body.ledger).toHaveLength(0);
  });

  it("concurrent debits never overdraw", async () => {
    const id = "u_concurrentaaaaaaaaaaa";
    await env.DB.prepare("INSERT INTO users (id, email, wallet_balance_micros, created_at, updated_at) VALUES (?, 'c@example.edu', 1000000, 0, 0)").bind(id).run();
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) => debit(env.DB, { userId: id, type: "debit", amountMicros: 300_000, description: `t${i}` })));
    expect(results.filter(Boolean)).toHaveLength(3);
    const u = await env.DB.prepare("SELECT wallet_balance_micros FROM users WHERE id = ?").bind(id).first<{ wallet_balance_micros: number }>();
    expect(u!.wallet_balance_micros).toBe(100_000);
    const sum = await env.DB.prepare("SELECT SUM(amount_micros) AS s FROM wallet_ledger WHERE user_id = ?").bind(id).first<{ s: number }>();
    expect(sum!.s).toBe(-900_000);
  });

  it("failed jobs are fully refunded to the wallet and audio is deleted", async () => {
    const b = new Browser();
    const { code } = await login(b, "refund@example.edu");
    await b.json("/api/auth/email/otp", { json: { email: "refund@example.edu", code } });
    await b.me();
    await topup(b, 500);
    const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial" } });
    await uploadFile(b, job.id, "audio", "a.wav", wavBytes(1));
    // hold without dispatching: simulate the pipeline failing before transcription
    const user = (await b.me()).user!;
    await env.DB.prepare("UPDATE jobs SET quote_micros = 1200000, status = 'queued', payment_method = 'wallet', payment_status = 'held' WHERE id = ?").bind(job.id).run();
    await env.DB.prepare("UPDATE users SET wallet_balance_micros = wallet_balance_micros - 1200000 WHERE id = ?").bind(user.id).run();
    await env.DB.prepare("INSERT INTO wallet_ledger (id, user_id, type, amount_micros, balance_after_micros, job_id, description, created_at) VALUES ('led_testhold', ?, 'hold', -1200000, 3800000, ?, 'hold', 1)").bind(user.id, job.id).run();
    await failJob(env, job.id, "test", "測試失敗");
    const w = await b.json<{ balanceMicros: number; ledger: { type: string }[] }>("/api/wallet");
    expect(w.body.balanceMicros).toBe(5_000_000);
    expect(w.body.ledger[0]!.type).toBe("refund");
    const j = await b.json<{ status: string; paymentStatus: string; audioDeletedAt: number }>(`/api/jobs/${job.id}`);
    expect(j.body).toMatchObject({ status: "failed", paymentStatus: "refunded" });
    expect(j.body.audioDeletedAt).toBeGreaterThan(0);
    expect((await env.STORAGE.list({ prefix: `tmp-audio/${job.id}/` })).objects).toHaveLength(0);
  });
});

describe("Stripe webhook security", () => {
  const secret = "whsec_test_inkspool_0123456789";
  const event = (id: string, paymentId = "pay_none") => JSON.stringify({ id, type: "checkout.session.completed", data: { object: { id: "cs_x", object: "checkout.session", amount_total: 300, currency: "usd", payment_status: "paid", payment_intent: "pi_x", metadata: { paymentId } } } });
  const post = (raw: string, sig: string | null) => new Browser().fetch("/api/webhooks/stripe", { method: "POST", body: raw, headers: { "content-type": "application/json", ...(sig ? { "stripe-signature": sig } : {}) }, origin: null, noCsrf: true });

  it("rejects missing, forged and stale signatures", async () => {
    const raw = event("evt_forged1");
    expect((await post(raw, null)).status).toBe(400);
    expect((await post(raw, `t=${Math.floor(Date.now() / 1000)},v1=${"0".repeat(64)}`)).status).toBe(400);
    expect((await post(raw, await signStripePayload(raw, secret, Date.now() - 10 * 60_000))).status).toBe(400);
    expect((await post(raw, await signStripePayload(raw, "whsec_wrong_secret_xxxxxx"))).status).toBe(400);
  });

  it("processes a valid event once (idempotent) and ignores unknown payments", async () => {
    const raw = event("evt_valid_once");
    const sig = await signStripePayload(raw, secret);
    const first = await post(raw, sig);
    expect(first.status).toBe(200);
    expect(((await first.json()) as { result: string }).result).toContain("ignored");
    const again = await post(raw, sig);
    expect(((await again.json()) as { duplicate: boolean }).duplicate).toBe(true);
  });

  it("refuses to credit when the paid amount differs from our record", async () => {
    await env.DB.prepare("INSERT INTO users (id, email, created_at, updated_at) VALUES ('u_amountmismatchaaaaaa', 'm@example.edu', 0, 0)").run();
    await env.DB.prepare("INSERT INTO payments (id, owner_type, owner_id, kind, amount_cents, stripe_checkout_session_id, status, created_at, updated_at) VALUES ('pay_mismatch', 'user', 'u_amountmismatchaaaaaa', 'topup', 1000, 'cs_x', 'pending', 0, 0)").run();
    const raw = event("evt_mismatch", "pay_mismatch");
    const r = await post(raw, await signStripePayload(raw, secret));
    expect(((await r.json()) as { result: string }).result).toBe("amount mismatch");
    const u = await env.DB.prepare("SELECT wallet_balance_micros FROM users WHERE id = 'u_amountmismatchaaaaaa'").first<{ wallet_balance_micros: number }>();
    expect(u!.wallet_balance_micros).toBe(0);
  });
});

describe("usage & tips page (free mode)", () => {
  it("GET /api/wallet reports the API cost of this account's jobs and AI revisions, and its paid tips", async () => {
    const b = new Browser();
    const { code } = await login(b, "usage@example.edu");
    await b.json("/api/auth/email/otp", { json: { email: "usage@example.edu", code } });
    const me = await b.me();
    const uid = me.user!.id;
    const empty = await b.json<{ usage: { costMicros: number; jobs: number; revisionMicros: number }; tips: { total: number; currency: string }; balanceMicros: number }>("/api/wallet");
    expect(empty.body.usage).toEqual({ costMicros: 0, jobs: 0, revisionMicros: 0 });
    expect(empty.body.tips).toEqual({ total: 0, currency: "usd" });
    expect(empty.body.balanceMicros).toBe(0);

    const t = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, status, payment_method, payment_status, final_cost_micros, created_at, updated_at) VALUES ('job_usageoneaaaaaaaaaaa', 'user', ?, 'editorial', 'completed', 'free', 'waived', 1250000, ?, ?)").bind(uid, t, t),
      env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, status, payment_method, payment_status, final_cost_micros, created_at, updated_at) VALUES ('job_usagetwoaaaaaaaaaaa', 'user', ?, 'editorial', 'completed', 'free', 'waived', 750000, ?, ?)").bind(uid, t, t),
      // a failed (refunded) run and someone else's run do not count
      env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, status, final_cost_micros, created_at, updated_at) VALUES ('job_usagezeroaaaaaaaaaa', 'user', ?, 'editorial', 'failed', 0, ?, ?)").bind(uid, t, t),
      env.DB.prepare("INSERT INTO jobs (id, owner_type, owner_id, mode, status, final_cost_micros, created_at, updated_at) VALUES ('job_usageotheraaaaaaaaa', 'guest', 'g_usageotheraaaaaaaaa', 'editorial', 'completed', 9000000, ?, ?)").bind(t, t),
      env.DB.prepare("INSERT INTO records (id, owner_type, owner_id, job_id, mode, title, created_at, updated_at) VALUES ('rec_usageoneaaaaaaaaaaa', 'user', ?, 'job_usageoneaaaaaaaaaaa', 'editorial', 'x', ?, ?)").bind(uid, t, t),
      env.DB.prepare("INSERT INTO cost_events (id, record_id, item, quantity, unit, unit_cost_micros, amount_micros, created_at) VALUES ('ce_usagerevaaaaaaaaaaaa', 'rec_usageoneaaaaaaaaaaa', 'claude_revision', 1, 'turn', 40000, 40000, ?)").bind(t),
      // pipeline line items are already inside final_cost_micros and must not be counted twice
      env.DB.prepare("INSERT INTO cost_events (id, job_id, record_id, item, quantity, unit, unit_cost_micros, amount_micros, created_at) VALUES ('ce_usagepipeaaaaaaaaaaa', 'job_usageoneaaaaaaaaaaa', 'rec_usageoneaaaaaaaaaaa', 'soniox', 1, 'h', 100000, 100000, ?)").bind(t),
      env.DB.prepare("INSERT INTO payments (id, owner_type, owner_id, kind, amount_cents, currency, status, created_at, updated_at) VALUES ('pay_usagetippaidaaaaaa', 'user', ?, 'tip', 300, 'usd', 'paid', ?, ?)").bind(uid, t, t),
      env.DB.prepare("INSERT INTO payments (id, owner_type, owner_id, kind, amount_cents, currency, status, created_at, updated_at) VALUES ('pay_usagetippendaaaaaa', 'user', ?, 'tip', 900, 'usd', 'pending', ?, ?)").bind(uid, t, t),
    ]);
    const w = await b.json<{ usage: { costMicros: number; jobs: number; revisionMicros: number }; tips: { total: number; currency: string } }>("/api/wallet");
    expect(w.body.usage).toEqual({ costMicros: 2_040_000, jobs: 2, revisionMicros: 40_000 });
    expect(w.body.tips).toEqual({ total: 300, currency: "usd" });
  });

  it("a general tip from the usage page returns there; other return paths are refused", async () => {
    const b = new Browser();
    await b.me();
    const ok = await b.json<{ checkoutUrl: string }>("/api/tips", { json: { amount: 100, returnTo: "/wallet" } });
    expect(ok.status).toBe(200);
    const path = new URL(ok.body.checkoutUrl).pathname;
    const pay = await b.fetch(`${path}/pay`, { method: "POST" });
    expect(pay.headers.get("location")).toBe("/wallet?tipped=100");
    expect((await b.json("/api/tips", { json: { amount: 100, returnTo: "//evil.example" } })).status).toBe(400);
  });
});
