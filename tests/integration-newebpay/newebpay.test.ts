import { describe, expect, it } from "vitest";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "../integration/helpers";
import { MOCK_NEWEBPAY_KEYS as K, decryptTradeInfo, signNotify, twdToMicros } from "../../worker/lib/billing/newebpay";

/** NewebPay（藍新金流）MPG 2.0 end to end in mock mode: the real AES/TradeSha path, a local gateway. */

const form = (fields: Record<string, string>) => ({ method: "POST", body: new URLSearchParams(fields).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } });

function hidden(html: string): Record<string, string> {
  return Object.fromEntries([...html.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)].map((m) => [m[1]!, m[2]!.replace(/&amp;/g, "&")]));
}

async function startJob(b: Browser) {
  const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title: "藍新測試" } } });
  await uploadFile(b, job.id, "audio", "a.wav", wavBytes(2));
  const q = await b.json<{ quote: { capMicros: number; pay: { provider: string; currency: string; amount: number; floor: number } } }>(`/api/jobs/${job.id}/quote`);
  const start = await b.json<{ status: string; checkoutUrl: string }>(`/api/jobs/${job.id}/start`, { json: { payment: "checkout" } });
  return { jobId: job.id, quote: q.body.quote, start: start.body };
}

/** Our checkout page → mock gateway (verifies TradeSha) → local pay page. Returns the payment id. */
async function throughGateway(b: Browser, checkoutUrl: string): Promise<{ paymentId: string; fields: Record<string, string> }> {
  const page = await b.fetch(new URL(checkoutUrl).pathname);
  expect(page.status).toBe(200);
  expect(page.headers.get("content-security-policy")).toContain("form-action http://localhost:5173");
  const html = await page.text();
  expect(html).toContain('action="http://localhost:5173/dev/newebpay/mpg"');
  expect(html).toContain('<script src="/pay-submit.js">');
  const fields = hidden(html);
  const gw = await b.fetch("/dev/newebpay/mpg", form(fields));
  expect(gw.status).toBe(303);
  const paymentId = gw.headers.get("location")!.split("/").pop()!;
  return { paymentId, fields };
}

describe("NewebPay MPG 2.0", () => {
  it("guest pays a job in TWD (no minimum); the overpayment becomes credit that moves into the wallet on sign-in", async () => {
    const b = new Browser();
    await b.me();
    const { jobId, quote, start } = await startJob(b);
    expect(quote.pay).toMatchObject({ provider: "newebpay", currency: "twd", floor: 1 });
    expect(quote.pay.amount).toBe(Math.ceil(Math.round((quote.capMicros / 1e6) * 32 * 100) / 100)); // the cap itself, nothing added
    expect(start.status).toBe("awaiting_payment");
    expect(new URL(start.checkoutUrl).pathname).toMatch(/^\/api\/billing\/newebpay\/checkout\/pay_[a-z2-9]{20}$/);

    const { paymentId, fields } = await throughGateway(b, start.checkoutUrl);
    const order = new URLSearchParams(await decryptTradeInfo(fields.TradeInfo!, K));
    expect(Object.fromEntries(order)).toMatchObject({ MerchantOrderNo: paymentId, Amt: String(quote.pay.amount), CREDIT: "1", APPLEPAY: "1", ANDROIDPAY: "1", SAMSUNGPAY: "1", TAIWANPAY: "0", LINEPAY: "0", VACC: "0", CVS: "0", BARCODE: "0", NotifyURL: "http://localhost:5173/api/webhooks/newebpay" });

    const pay = await b.fetch(`/dev/newebpay/${paymentId}/pay`, { method: "POST" });
    expect(pay.headers.get("location")).toBe(`/jobs/${jobId}?paid=1`);
    const done = await waitForJob(b, jobId);
    expect(done.status, done.errorMessage ?? "").toBe("completed");
    const row = await env.DB.prepare("SELECT status, provider_trade_no, amount_cents, currency FROM payments WHERE id = ?").bind(paymentId).first<{ status: string; provider_trade_no: string; amount_cents: number; currency: string }>();
    expect(row).toMatchObject({ currency: "twd", amount_cents: quote.pay.amount });
    expect(row!.provider_trade_no).toMatch(/^MOCK/);

    const job = await env.DB.prepare("SELECT payment_status, final_cost_micros, owner_id FROM jobs WHERE id = ?").bind(jobId).first<{ payment_status: string; final_cost_micros: number; owner_id: string }>();
    expect(job!.payment_status).toBe("settled");
    const credit = await env.DB.prepare("SELECT credit_micros FROM owner_balances WHERE owner_type = 'guest' AND owner_id = ?").bind(job!.owner_id).first<{ credit_micros: number }>();
    const expected = twdToMicros(quote.pay.amount, 32) - job!.final_cost_micros;
    expect(credit!.credit_micros).toBe(expected);
    expect(expected).toBeGreaterThan(0);

    // sign in: the guest credit becomes wallet balance
    await b.json("/api/auth/email/start", { json: { email: "nwp-guest@example.edu" } });
    const mail = await b.json<{ mail: { body_text: string } }>("/api/dev/outbox?email=nwp-guest@example.edu");
    await b.json("/api/auth/email/otp", { json: { email: "nwp-guest@example.edu", code: /驗證碼：(\d{6})/.exec(mail.body.mail.body_text)![1] } });
    const w = await b.json<{ balanceMicros: number }>("/api/wallet");
    expect(w.body.balanceMicros).toBe(expected);
  });

  it("NotifyURL rejects tampering and amount mismatches, and is idempotent", async () => {
    const b = new Browser();
    await b.me();
    const { start } = await startJob(b);
    const { paymentId } = await throughGateway(b, start.checkoutUrl);
    const amt = (await env.DB.prepare("SELECT amount_cents FROM payments WHERE id = ?").bind(paymentId).first<{ amount_cents: number }>())!.amount_cents;
    const result = (Amt: number) => ({ MerchantID: K.merchantId, Amt, TradeNo: "T123", MerchantOrderNo: paymentId, PaymentType: "CREDIT" });

    // tampered TradeInfo → 400 before decryption, nothing changes
    const good = await signNotify({ Status: "SUCCESS", Result: result(amt) }, K);
    const tampered = { ...good, TradeInfo: good.TradeInfo.replace(/^./, (ch) => (ch === "0" ? "1" : "0")) };
    expect((await b.fetch("/api/webhooks/newebpay", form(tampered))).status).toBe(400);
    expect((await env.DB.prepare("SELECT status FROM payments WHERE id = ?").bind(paymentId).first<{ status: string }>())!.status).toBe("pending");

    // validly signed but the wrong amount → 400, payment failed, nothing credited
    const { start: s2 } = await startJob(b);
    const { paymentId: p2 } = await throughGateway(b, s2.checkoutUrl);
    const wrong = await signNotify({ Status: "SUCCESS", Result: { ...result(1), MerchantOrderNo: p2 } }, K);
    expect((await b.fetch("/api/webhooks/newebpay", form(wrong))).status).toBe(400);
    expect((await env.DB.prepare("SELECT status FROM payments WHERE id = ?").bind(p2).first<{ status: string }>())!.status).toBe("failed");

    // the real notify, delivered twice (NotifyURL retry + ReturnURL): paid exactly once
    const first = await b.fetch("/api/webhooks/newebpay", form(good));
    expect(first.status).toBe(200);
    expect(await first.text()).toBe("SUCCESS");
    const ret = await b.fetch("/api/billing/newebpay/return", form(good));
    expect(ret.status).toBe(303);
    expect(ret.headers.get("location")).toMatch(/\?paid=1$/);
    const audits = await env.DB.prepare("SELECT meta_json FROM audit_logs WHERE action = 'newebpay.notify' AND target_id = ?").bind(paymentId).all<{ meta_json: string }>();
    expect(audits.results.map((r) => JSON.parse(r.meta_json).result)).toContain("job queued");
    expect((await env.DB.prepare("SELECT status FROM payments WHERE id = ?").bind(paymentId).first<{ status: string }>())!.status).not.toBe("pending");
  });

  it("wallet tops up in TWD tiers (NT$100 / 300 / 500)", async () => {
    const b = new Browser();
    await b.me();
    await b.json("/api/auth/email/start", { json: { email: "nwp-wallet@example.edu" } });
    const mail = await b.json<{ mail: { body_text: string } }>("/api/dev/outbox?email=nwp-wallet@example.edu");
    await b.json("/api/auth/email/otp", { json: { email: "nwp-wallet@example.edu", code: /驗證碼：(\d{6})/.exec(mail.body.mail.body_text)![1] } });
    await b.me(); // the CSRF token is bound to the new session
    const w0 = await b.json<{ topupCurrency: string; topupOptionsCents: number[] }>("/api/wallet");
    expect(w0.body).toMatchObject({ topupCurrency: "twd", topupOptionsCents: [100, 300, 500] });
    expect((await b.json("/api/wallet/topup", { json: { cents: 1000 } })).status).toBe(400);
    const t = await b.json<{ checkoutUrl: string }>("/api/wallet/topup", { json: { cents: 300 } });
    const { paymentId } = await throughGateway(b, t.body.checkoutUrl);
    const paid = await b.fetch(`/dev/newebpay/${paymentId}/pay`, { method: "POST" });
    expect(paid.headers.get("location")).toBe("/wallet?topup=success");
    const w = await b.json<{ balanceMicros: number; ledger: { type: string; description: string }[] }>("/api/wallet");
    expect(w.body.balanceMicros).toBe(twdToMicros(300, 32));
    expect(w.body.ledger[0]).toMatchObject({ type: "topup", description: "儲值 NT$300" });
    // a replayed success notify can't credit twice
    const replay = await signNotify({ Status: "SUCCESS", Result: { MerchantID: K.merchantId, Amt: 300, TradeNo: "T9", MerchantOrderNo: paymentId } }, K);
    await b.fetch("/api/webhooks/newebpay", form(replay));
    expect((await b.json<{ balanceMicros: number }>("/api/wallet")).body.balanceMicros).toBe(twdToMicros(300, 32));
  });

  it("the checkout page belongs to its owner, and a cancelled payment puts the job back to draft", async () => {
    const b = new Browser();
    await b.me();
    const { jobId, start } = await startJob(b);
    const other = new Browser();
    await other.me();
    expect((await other.fetch(new URL(start.checkoutUrl).pathname)).status).toBe(404);
    const { paymentId } = await throughGateway(b, start.checkoutUrl);
    const cancel = await b.fetch(`/dev/newebpay/${paymentId}/cancel`, { method: "POST" });
    expect(cancel.headers.get("location")).toBe(`/jobs/${jobId}?cancelled=1`);
    const j = await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(jobId).first<{ status: string }>();
    expect(j!.status).toBe("draft");
  });

  it("unlocks a generate-then-pay preview through NewebPay at its exact cost; the whole-dollar rounding becomes credit", async () => {
    const b = new Browser("203.0.113.77");
    await b.me();
    const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title: "藍新解鎖" } } });
    await uploadFile(b, job.id, "audio", "a.wav", wavBytes(2));
    expect((await b.json<{ status: string }>(`/api/jobs/${job.id}/start`, { json: { payment: "preview" } })).body.status).toBe("queued");
    const done = await waitForJob(b, job.id);
    const id = done.recordId!;
    const info = await b.json<{ unlock: { totalMicros: number; pay: { currency: string; amount: number } } }>(`/api/records/${id}`);
    expect(info.body.unlock.pay.currency).toBe("twd");
    expect(info.body.unlock.pay.amount).toBe(Math.max(1, Math.ceil(Math.round((info.body.unlock.totalMicros / 1e6) * 32 * 100) / 100)));
    const u = await b.json<{ checkoutUrl: string }>(`/api/records/${id}/unlock`, { json: { payment: "checkout" } });
    const { paymentId } = await throughGateway(b, u.body.checkoutUrl);
    await b.fetch(`/dev/newebpay/${paymentId}/pay`, { method: "POST" });
    expect((await b.json<{ record: { paymentStatus: string } }>(`/api/records/${id}`)).body.record.paymentStatus).toBe("paid");
    expect((await b.fetch(`/api/records/${id}/download.html`)).status).toBe(200);
    const owner = await env.DB.prepare("SELECT owner_id FROM jobs WHERE id = ?").bind(job.id).first<{ owner_id: string }>();
    const credit = await env.DB.prepare("SELECT credit_micros FROM owner_balances WHERE owner_type = 'guest' AND owner_id = ?").bind(owner!.owner_id).first<{ credit_micros: number }>();
    expect(credit!.credit_micros).toBe(twdToMicros(info.body.unlock.pay.amount, 32) - info.body.unlock.totalMicros);
  });

  it("paying a second time for an already-unlocked preview credits the second payment back in full", async () => {
    const b = new Browser("203.0.113.88");
    await b.me();
    const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title: "重複解鎖" } } });
    await uploadFile(b, job.id, "audio", "a.wav", wavBytes(2));
    await b.json(`/api/jobs/${job.id}/start`, { json: { payment: "preview" } });
    const id = (await waitForJob(b, job.id)).recordId!;
    const u1 = await b.json<{ checkoutUrl: string }>(`/api/records/${id}/unlock`, { json: { payment: "checkout" } });
    const u2 = await b.json<{ checkoutUrl: string }>(`/api/records/${id}/unlock`, { json: { payment: "checkout" } });
    const { paymentId: p1 } = await throughGateway(b, u1.body.checkoutUrl);
    const { paymentId: p2 } = await throughGateway(b, u2.body.checkoutUrl);
    await b.fetch(`/dev/newebpay/${p1}/pay`, { method: "POST" });
    const owner = (await env.DB.prepare("SELECT owner_id FROM jobs WHERE id = ?").bind(job.id).first<{ owner_id: string }>())!.owner_id;
    const creditAfterFirst = (await env.DB.prepare("SELECT credit_micros FROM owner_balances WHERE owner_type = 'guest' AND owner_id = ?").bind(owner).first<{ credit_micros: number }>())?.credit_micros ?? 0;
    await b.fetch(`/dev/newebpay/${p2}/pay`, { method: "POST" });
    const amt2 = (await env.DB.prepare("SELECT amount_cents FROM payments WHERE id = ?").bind(p2).first<{ amount_cents: number }>())!.amount_cents;
    const creditAfterSecond = (await env.DB.prepare("SELECT credit_micros FROM owner_balances WHERE owner_type = 'guest' AND owner_id = ?").bind(owner).first<{ credit_micros: number }>())!.credit_micros;
    expect(creditAfterSecond - creditAfterFirst).toBe(twdToMicros(amt2, 32));
  });

  it("a late SUCCESS for a payment we already expired is accepted, not dropped as a duplicate", async () => {
    const b = new Browser();
    await b.me();
    const { start } = await startJob(b);
    const { paymentId } = await throughGateway(b, start.checkoutUrl);
    const amt = (await env.DB.prepare("SELECT amount_cents FROM payments WHERE id = ?").bind(paymentId).first<{ amount_cents: number }>())!.amount_cents;
    await env.DB.prepare("UPDATE payments SET status = 'expired' WHERE id = ?").bind(paymentId).run();
    const late = await signNotify({ Status: "SUCCESS", Result: { MerchantID: K.merchantId, Amt: amt, TradeNo: "TLATE", MerchantOrderNo: paymentId, PaymentType: "VACC" } }, K);
    const res = await b.fetch("/api/webhooks/newebpay", form(late));
    expect(res.status).toBe(200);
    expect((await env.DB.prepare("SELECT status FROM payments WHERE id = ?").bind(paymentId).first<{ status: string }>())!.status).toBe("paid");
  });

  it("free generation unlocks immediately, records actual cost, and accepts voluntary TWD tips via NewebPay", async () => {
    const b = new Browser("203.0.113.90");
    await b.me();
    const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title: "自由打賞測試" } } });
    await uploadFile(b, job.id, "audio", "a.wav", wavBytes(2));
    // default payment is "free" — starts immediately with zero paywall
    const started = await b.json<{ status: string }>(`/api/jobs/${job.id}/start`, { json: { payment: "free" } });
    expect(started.status).toBe(200);
    expect(started.body.status).toBe("queued");
    const done = await waitForJob(b, job.id);
    expect(done.status, done.errorMessage ?? "").toBe("completed");
    const recordId = done.recordId!;

    // job recorded actual cost and stayed waived; record is immediately full & unlocked
    const jobRow = await env.DB.prepare("SELECT payment_method, payment_status, final_cost_micros FROM jobs WHERE id = ?").bind(job.id).first<{ payment_method: string; payment_status: string; final_cost_micros: number }>();
    expect(jobRow!.payment_method).toBe("free");
    expect(jobRow!.payment_status).toBe("waived");
    expect(jobRow!.final_cost_micros).toBeGreaterThan(0);
    const rec0 = await b.json<{ record: { paymentStatus: string }; receipt: { totalMicros: number }; tips: { total: number; currency: string }; unlock: null }>(`/api/records/${recordId}`);
    expect(rec0.body.record.paymentStatus).toBe("paid");
    expect(rec0.body.unlock).toBeNull();
    expect(rec0.body.receipt.totalMicros).toBeGreaterThan(0);
    expect(rec0.body.tips).toEqual({ total: 0, currency: "twd" });
    expect((await b.fetch(`/api/records/${recordId}/download.html`)).status).toBe(200);
    expect((await b.fetch(`/api/records/${recordId}/editor`)).status).toBe(200);

    // validation: reject bad amounts and foreign record ids
    expect((await b.json("/api/tips", { json: { amount: 0, recordId } })).status).toBe(400);
    expect((await b.json("/api/tips", { json: { amount: 100_000, recordId } })).status).toBe(400);
    const stranger = new Browser("203.0.113.91");
    await stranger.me();
    expect((await stranger.json("/api/tips", { json: { amount: 10, recordId } })).status).toBe(404);

    // 1-click NT$10 tip → NewebPay MPG → redirects back to the record with ?tipped=10
    const t1 = await b.json<{ checkoutUrl: string; paymentId: string }>("/api/tips", { json: { amount: 10, recordId } });
    expect(t1.status).toBe(200);
    const { paymentId: p1, fields: f1 } = await throughGateway(b, t1.body.checkoutUrl);
    const order1 = new URLSearchParams(await decryptTradeInfo(f1.TradeInfo!, K));
    expect(order1.get("Amt")).toBe("10");
    expect(order1.get("ItemDesc")).toContain("NT$10");
    const paid1 = await b.fetch(`/dev/newebpay/${p1}/pay`, { method: "POST" });
    expect(paid1.status).toBe(303);
    expect(paid1.headers.get("location")).toBe(`/records/${recordId}?tipped=10`);

    // duplicate notify is idempotent; job payment_method/status remain untouched
    const dup = await signNotify({ Status: "SUCCESS", Result: { MerchantID: K.merchantId, Amt: 10, TradeNo: "TDUP10", MerchantOrderNo: p1 } }, K);
    expect((await b.fetch("/api/webhooks/newebpay", form(dup))).status).toBe(200);
    const jobAfterTip = await env.DB.prepare("SELECT status, payment_method, payment_status FROM jobs WHERE id = ?").bind(job.id).first<{ status: string; payment_method: string; payment_status: string }>();
    expect(jobAfterTip).toEqual({ status: "completed", payment_method: "free", payment_status: "waived" });

    // second tip (NT$20) accumulates; cancelled tip returns cleanly to /records/:id
    const t2 = await b.json<{ checkoutUrl: string }>("/api/tips", { json: { amount: 20, recordId } });
    const { paymentId: p2 } = await throughGateway(b, t2.body.checkoutUrl);
    await b.fetch(`/dev/newebpay/${p2}/pay`, { method: "POST" });
    const t3 = await b.json<{ checkoutUrl: string }>("/api/tips", { json: { amount: 50, recordId } });
    const { paymentId: p3 } = await throughGateway(b, t3.body.checkoutUrl);
    const cancelled = await b.fetch(`/dev/newebpay/${p3}/cancel`, { method: "POST" });
    expect(cancelled.headers.get("location")).toBe(`/records/${recordId}`);

    const rec1 = await b.json<{ tips: { total: number; currency: string } }>(`/api/records/${recordId}`);
    expect(rec1.body.tips).toEqual({ total: 30, currency: "twd" });
    const jobDtoRes = await b.json<{ tips: { total: number; currency: string } }>(`/api/jobs/${job.id}`);
    expect(jobDtoRes.body.tips).toEqual({ total: 30, currency: "twd" });
  });
});

describe("H2: NotifyURL and ReturnURL racing, and replayed signed forms", () => {
  async function unpaidPreview(ip: string) {
    const b = new Browser(ip);
    await b.me();
    const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title: "競態" } } });
    await uploadFile(b, job.id, "audio", "a.wav", wavBytes(2));
    await b.json(`/api/jobs/${job.id}/start`, { json: { payment: "preview" } });
    const recordId = (await waitForJob(b, job.id)).recordId!;
    const u = await b.json<{ checkoutUrl: string }>(`/api/records/${recordId}/unlock`, { json: { payment: "checkout" } });
    const { paymentId } = await throughGateway(b, u.body.checkoutUrl);
    const amt = (await env.DB.prepare("SELECT amount_cents FROM payments WHERE id = ?").bind(paymentId).first<{ amount_cents: number }>())!.amount_cents;
    const owner = (await env.DB.prepare("SELECT owner_id FROM jobs WHERE id = ?").bind(job.id).first<{ owner_id: string }>())!.owner_id;
    const total = (await env.DB.prepare("SELECT final_cost_micros FROM jobs WHERE id = ?").bind(job.id).first<{ final_cost_micros: number }>())!.final_cost_micros;
    const signed = await signNotify({ Status: "SUCCESS", Result: { MerchantID: K.merchantId, Amt: amt, TradeNo: "TRACE1", MerchantOrderNo: paymentId, PaymentType: "CREDIT" } }, K);
    return { b, jobId: job.id, recordId, paymentId, amt, owner, total, signed };
  }
  const credit = async (owner: string) => (await env.DB.prepare("SELECT credit_micros FROM owner_balances WHERE owner_type = 'guest' AND owner_id = ?").bind(owner).first<{ credit_micros: number }>())?.credit_micros ?? 0;

  it("Notify + Return (+ replays) at the same moment unlock once and credit only the rounding, never the whole payment", async () => {
    const p = await unpaidPreview("203.0.113.101");
    const results = await Promise.all([
      p.b.fetch("/api/webhooks/newebpay", form(p.signed)),
      p.b.fetch("/api/billing/newebpay/return", form(p.signed)),
      p.b.fetch("/api/billing/newebpay/return", form(p.signed)),
      p.b.fetch("/api/webhooks/newebpay", form(p.signed)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 303, 303]);
    const rec = await env.DB.prepare("SELECT payment_status, unlocked_by_payment_id FROM records WHERE id = ?").bind(p.recordId).first<{ payment_status: string; unlocked_by_payment_id: string }>();
    expect(rec).toEqual({ payment_status: "paid", unlocked_by_payment_id: p.paymentId });
    const expected = twdToMicros(p.amt, 32) - p.total;
    expect(await credit(p.owner)).toBe(expected);
    const dup = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'record.unlock_duplicate' AND target_id = ?").bind(p.paymentId).first<{ n: number }>();
    expect(dup!.n).toBe(0);
    // replaying the payer's own signed Return form later changes nothing
    for (let i = 0; i < 3; i++) expect((await p.b.fetch("/api/billing/newebpay/return", form(p.signed))).status).toBe(303);
    expect(await credit(p.owner)).toBe(expected);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM guest_credit_ledger WHERE payment_id = ?").bind(p.paymentId).first<{ n: number }>())!.n).toBe(expected > 0 ? 1 : 0);
  });

  it("a crashed fulfilment is finished by the next notify; an in-flight claim is left alone until its lease runs out", async () => {
    const p = await unpaidPreview("203.0.113.102");
    // paid, claimed a moment ago, not yet unlocked: another request must not fulfil it
    await env.DB.prepare("UPDATE payments SET status = 'paid', fulfilled_at = ? WHERE id = ?").bind(Date.now(), p.paymentId).run();
    await p.b.fetch("/api/webhooks/newebpay", form(p.signed));
    expect((await env.DB.prepare("SELECT payment_status FROM records WHERE id = ?").bind(p.recordId).first<{ payment_status: string }>())!.payment_status).toBe("unpaid");
    // the claim is three minutes old: that attempt crashed, take over and unlock exactly once
    await env.DB.prepare("UPDATE payments SET fulfilled_at = ? WHERE id = ?").bind(Date.now() - 3 * 60_000, p.paymentId).run();
    await Promise.all([p.b.fetch("/api/webhooks/newebpay", form(p.signed)), p.b.fetch("/api/billing/newebpay/return", form(p.signed))]);
    expect((await env.DB.prepare("SELECT payment_status FROM records WHERE id = ?").bind(p.recordId).first<{ payment_status: string }>())!.payment_status).toBe("paid");
    expect(await credit(p.owner)).toBe(twdToMicros(p.amt, 32) - p.total);
  });

  it("readForm keeps only the known string fields (no prototype pollution, no non-string crashes)", async () => {
    const b = new Browser();
    await b.me();
    const r = await b.fetch("/api/webhooks/newebpay", { method: "POST", body: JSON.stringify({ __proto__: { polluted: 1 }, TradeInfo: 12, TradeSha: ["x"], constructor: { prototype: { x: 1 } } }), headers: { "content-type": "application/json" } });
    expect(r.status).toBe(400);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
