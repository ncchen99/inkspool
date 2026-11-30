import { describe, expect, it } from "vitest";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "./helpers";

/** Phase 8 security re-audit (docs/PERF_AND_SEC_AUDIT_R2.md): one regression test per fix. */

async function mailFor(b: Browser, email: string) {
  const mail = await b.json<{ mail: { body_text: string } }>(`/api/dev/outbox?email=${encodeURIComponent(email)}`);
  const code = /驗證碼：(\d{6})/.exec(mail.body.mail.body_text)![1]!;
  const link = /(http:\/\/localhost:5173\/api\/auth\/email\/verify\?token=[A-Za-z0-9_%-]+)/.exec(mail.body.mail.body_text)![1]!;
  return { code, path: new URL(link).pathname + new URL(link).search };
}

async function makeRecord(b: Browser, title: string) {
  const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title } } });
  await uploadFile(b, job.id, "audio", "a.wav", wavBytes(1));
  const start = await b.json<{ checkoutUrl: string }>(`/api/jobs/${job.id}/start`, { json: { payment: "checkout" } });
  await b.fetch(`${new URL(start.body.checkoutUrl).pathname}/pay`, { method: "POST" });
  const done = await waitForJob(b, job.id);
  expect(done.status, done.errorMessage ?? "").toBe("completed");
  return done.recordId!;
}

describe("security re-audit R2", () => {
  it("H1: a magic link opened in another browser neither logs it in nor claims its guest work", async () => {
    const attacker = new Browser();
    await attacker.me();
    await attacker.json("/api/auth/email/start", { json: { email: "attacker@example.edu" } });
    const { path } = await mailFor(attacker, "attacker@example.edu");

    const victim = new Browser();
    const victimGuest = (await victim.me()).guest!.id;
    const { body: job } = await victim.json<{ id: string }>("/api/jobs", { json: { mode: "editorial" } });
    const res = await victim.fetch(path);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?error=other_browser");
    expect((await victim.me()).user).toBeNull();
    const owned = await env.DB.prepare("SELECT owner_type, owner_id FROM jobs WHERE id = ?").bind(job.id).first<{ owner_type: string; owner_id: string }>();
    expect(owned).toEqual({ owner_type: "guest", owner_id: victimGuest });
    // the browser that asked for the link still can use it
    const ok = await attacker.fetch(path);
    expect(ok.headers.get("location")).toBe("/library");
  });

  it("H3: parallel wrong OTP guesses are counted atomically; the right code is refused after 5", async () => {
    const b = new Browser();
    await b.me();
    await b.json("/api/auth/email/start", { json: { email: "otp-race@example.edu" } });
    const { code } = await mailFor(b, "otp-race@example.edu");
    const wrong = code === "000000" ? "111111" : "000000";
    await Promise.all(Array.from({ length: 12 }, () => b.json("/api/auth/email/otp", { json: { email: "otp-race@example.edu", code: wrong } })));
    const row = await env.DB.prepare("SELECT attempts FROM auth_challenges WHERE email = ? ORDER BY created_at DESC LIMIT 1").bind("otp-race@example.edu").first<{ attempts: number }>();
    expect(row!.attempts).toBe(5);
    // refused either way: the challenge is exhausted (400) and/or the per-IP limit tripped (429)
    expect([400, 429]).toContain((await b.json("/api/auth/email/otp", { json: { email: "otp-race@example.edu", code } })).status);
    expect((await b.me()).user).toBeNull();
  });

  it("H2: a WAV header with a forged byte rate cannot shrink the quote", async () => {
    const b = new Browser();
    await b.me();
    const bytes = wavBytes(2);
    new DataView(bytes.buffer).setUint32(28, 0xfffffff0, true); // byteRate: claims ~0 ms of audio
    const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial" } });
    const up = await uploadFile(b, job.id, "audio", "forged.wav", bytes);
    expect(up.status).toBe(200);
    const row = await env.DB.prepare("SELECT duration_ms FROM uploads WHERE id = ?").bind(up.uploadId).first<{ duration_ms: number | null }>();
    // inconsistent PCM header → no metadata duration → the quote falls back to the size-based bound
    expect(row!.duration_ms).toBeNull();
    const q = await b.json<{ quote: { audioMinutes: number } }>(`/api/jobs/${job.id}/quote`);
    expect(q.body.quote.audioMinutes).toBeGreaterThan(0);
  });

  it("M1: suggested share slugs end in a 10-character random suffix; slug checks are rate limited", async () => {
    const b = new Browser();
    await b.me();
    const rec = await makeRecord(b, "Book Club");
    const s = await b.json<{ slug: string }>(`/api/records/${rec}/slug-suggestion`);
    expect(s.body.slug).toMatch(/^Book-Club-\d{4}-[a-z2-9]{10}$/);
    let limited = false;
    for (let i = 0; i < 70 && !limited; i++) limited = (await b.fetch(`/s/not-a-slug-${i}`)).status === 429;
    expect(limited).toBe(true);
  });

  it("L1: two owners racing for one new slug: exactly one wins", async () => {
    const a = new Browser();
    const c = new Browser();
    await a.me();
    await c.me();
    const [ra, rc] = await Promise.all([makeRecord(a, "Race A"), makeRecord(c, "Race C")]);
    const results = await Promise.all([
      a.json(`/api/records/${ra}/host`, { json: { slug: "Race-Slug-1130", visibility: "unlisted" } }),
      c.json(`/api/records/${rc}/host`, { json: { slug: "Race-Slug-1130", visibility: "unlisted" } }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const link = await env.DB.prepare("SELECT record_id FROM short_links WHERE slug_lower = 'race-slug-1130'").first<{ record_id: string }>();
    const winner = results[0]!.status === 200 ? ra : rc;
    expect(link!.record_id).toBe(winner);
  });
});

describe("sign-in email policy (server)", () => {
  it("rejects disposable and unlisted domains with 400 before creating a challenge or sending mail", async () => {
    const b = new Browser();
    await b.me();
    for (const email of ["burner@mailinator.com", "someone@unlisted-company.io"]) {
      const r = await b.json<{ error: { code: string } }>("/api/auth/email/start", { json: { email } });
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe("email_not_allowed");
      const ch = await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_challenges WHERE email = ?").bind(email).first<{ n: number }>();
      expect(ch!.n).toBe(0);
      const mail = await env.DB.prepare("SELECT COUNT(*) AS n FROM dev_outbox WHERE to_email = ?").bind(email).first<{ n: number }>();
      expect(mail!.n).toBe(0);
    }
    expect((await b.json("/api/auth/email/start", { json: { email: "student@gs.ncku.edu.tw" } })).status).toBe(200);
  });
});
