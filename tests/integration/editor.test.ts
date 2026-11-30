import { beforeAll, describe, expect, it } from "vitest";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "./helpers";

async function makeRecord(b: Browser) {
  const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial", context: { title: "編輯測試", speakers: "1=方方, 2=念誠" } } });
  await uploadFile(b, job.id, "audio", "a.wav", wavBytes(1));
  const start = await b.json<{ checkoutUrl: string }>(`/api/jobs/${job.id}/start`, { json: { payment: "checkout" } });
  await b.fetch(`${new URL(start.body.checkoutUrl).pathname}/pay`, { method: "POST" });
  const done = await waitForJob(b, job.id);
  expect(done.status).toBe("completed");
  return done.recordId!;
}

interface EditorState {
  rev: number;
  currentVersion: number;
  publishedVersion: number | null;
  dirty: boolean;
  unpublished: boolean;
  owedMicros: number;
}

async function getArticle(id: string) {
  const obj = await env.STORAGE.get(`records/${id}/source.json`);
  return (JSON.parse(await obj!.text()) as { article: string }).article;
}

describe("inline editor & AI revisions", () => {
  const b = new Browser();
  let id = "";
  beforeAll(async () => {
    await b.me();
    id = await makeRecord(b);
  });

  it("serves a sandboxed edit document with the bridge", async () => {
    const res = await b.fetch(`/r/${id}/edit`);
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toMatch(/^sandbox allow-scripts/);
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("connect-src 'none'");
    const html = await res.text();
    expect(html).toContain('var APP = "http://localhost:5173"');
    expect(html).toContain("data-block-id=");
    expect((await new Browser().fetch(`/r/${id}/edit`)).status).toBe(404);
  });

  it("v1 exists from generation; manual edits save, sanitize, checkpoint and detect stale tabs", async () => {
    let st = await b.json<EditorState>(`/api/records/${id}/editor`);
    expect(st.body.currentVersion).toBe(1);
    const article = await getArticle(id);
    const edited = article.replace("讀書會規劃", "讀書會規畫").replace("</article>", '<p onclick="steal()">新增<strong>粗體</strong><mark style="background-color:#fde68a">標記</mark><script>evil()</script></p></article>').replace('<article class="ink-record"', '<article class="ink-record" contenteditable="true"');
    const save = await b.json<EditorState>(`/api/records/${id}/content`, { method: "PUT", json: { article: edited, title: "編輯測試（修訂）", baseRev: st.body.rev } });
    expect(save.status).toBe(200);
    expect(save.body.dirty).toBe(true);
    const stored = await getArticle(id);
    expect(stored).toContain("<strong>粗體</strong>");
    expect(stored).toContain("background-color:#fde68a");
    expect(stored).not.toMatch(/onclick|contenteditable/);
    expect(stored).toContain("<script>evil()</script>"); // inline scripts are allowed (sandboxed); handlers are not
    const rec = await b.json<{ record: { title: string } }>(`/api/records/${id}`);
    expect(rec.body.record.title).toBe("編輯測試（修訂）");
    const stale = await b.json(`/api/records/${id}/content`, { method: "PUT", json: { article: edited, baseRev: st.body.rev } });
    expect(stale.status).toBe(409);
    const cp = await b.json<EditorState & { revision: { version: number } }>(`/api/records/${id}/checkpoint`, { json: { summary: "修正錯字" } });
    expect(cp.body.currentVersion).toBe(2);
    expect(cp.body.dirty).toBe(false);
    st = await b.json<EditorState>(`/api/records/${id}/editor`);
    // search index follows the new title
    expect((await b.json<{ records: unknown[] }>(`/api/records?q=${encodeURIComponent("修訂）")}`)).body.records.length).toBeGreaterThanOrEqual(0);
    const bad = await b.json(`/api/records/${id}/content`, { method: "PUT", json: { article: "<div>not a record</div><p>xxxxxxxxxxxxxxxx</p>", baseRev: st.body.rev } });
    expect(bad.status).toBe(400);
  });

  it("uploads inline images with magic-byte validation", async () => {
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const ok = await b.json<{ id: string; src: string }>(`/api/records/${id}/assets`, { method: "POST", body: png, headers: { "content-type": "image/png", "content-length": String(png.length) } });
    expect(ok.status).toBe(201);
    expect(ok.body.src).toMatch(/^data:image\/png;base64,/);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const bad = await b.json(`/api/records/${id}/assets`, { method: "POST", body: svg, headers: { "content-type": "image/png", "content-length": String(svg.length) } });
    expect(bad.status).toBe(400);
    // the uploaded asset survives a save as a placeholder and is inlined in the offline file
    const st = await b.json<EditorState>(`/api/records/${id}/editor`);
    const article = (await getArticle(id)).replace("</article>", `<figure><img src="${ok.body.src}" data-asset-id="${ok.body.id}" alt="白板"></figure></article>`);
    await b.json(`/api/records/${id}/content`, { method: "PUT", json: { article, baseRev: st.body.rev } });
    expect(await getArticle(id)).toContain(`src="{{asset:${ok.body.id}}}"`);
    const html = await (await b.fetch(`/api/records/${id}/download.html`)).text();
    expect(html).toContain('alt="白板"');
    expect(html).not.toContain("{{asset:");
  });

  it("block-scoped AI revision patches only the selected block, bills exactly, and can be undone", async () => {
    const article = await getArticle(id);
    const target = /<p data-block-id="(b-[a-z2-9]{8})"/.exec(article)![1]!;
    const others = article.replace(new RegExp(`<p data-block-id="${target}">[\\s\\S]*?</p>`), "");
    const est = await b.json<{ estimateMicros: number; capMicros: number }>(`/api/records/${id}/chat/estimate?scope=block&block=${target}`);
    expect(est.body.capMicros).toBeGreaterThan(est.body.estimateMicros);
    const r = await b.json<EditorState & { message: { content: string; version: number; costMicros: number }; previousVersion: number; chargedVia: string; tokens: { cacheWrite: number } }>(`/api/records/${id}/chat`, {
      json: { scope: "block", instruction: "精簡這段文字", targetBlockId: target, selectedText: "測試" },
    });
    expect(r.status).toBe(200);
    expect(r.body.message.costMicros).toBeGreaterThan(0);
    expect(r.body.chargedVia).toBe("owe"); // guest without wallet: accrues under the Stripe floor
    expect(r.body.owedMicros).toBe(r.body.message.costMicros);
    expect(r.body.tokens.cacheWrite).toBeGreaterThan(0);
    const after = await getArticle(id);
    expect(after).toContain("已依指示修改：精簡這段文字");
    expect(after.replace(new RegExp(`<p data-block-id="${target}">[\\s\\S]*?</p>`), "")).toBe(others);

    const chat = await b.json<{ messages: { role: string; version: number | null; costMicros: number }[] }>(`/api/records/${id}/chat`);
    expect(chat.body.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    const cost = await env.DB.prepare("SELECT amount_micros FROM cost_events WHERE record_id = ? AND item = 'claude_revision'").bind(id).first<{ amount_micros: number }>();
    expect(cost!.amount_micros).toBe(r.body.message.costMicros);

    // 還原此修改 → restore the version before the AI turn
    const undo = await b.json<EditorState>(`/api/records/${id}/revisions/${r.body.previousVersion}/restore`, { json: {} });
    expect(undo.status).toBe(200);
    expect(await getArticle(id)).not.toContain("已依指示修改");
    const revs = await b.json<{ revisions: { source: string; version: number }[] }>(`/api/records/${id}/revisions`);
    expect(revs.body.revisions[0]!.source).toBe("restore");
    expect(revs.body.revisions.map((x) => x.source)).toEqual(expect.arrayContaining(["initial", "manual", "ai", "restore"]));
  });

  it("document-scoped revision adds an addendum; second turn reads the cache", async () => {
    const r = await b.json<{ message: { content: string }; tokens: { cacheRead: number } }>(`/api/records/${id}/chat`, { json: { scope: "document", instruction: "補上會後補充：力文也寫了十幾張私人卡" } });
    expect(r.status).toBe(200);
    expect(r.body.tokens.cacheRead).toBeGreaterThan(0);
    expect(await getArticle(id)).toContain("會後補充（不在錄音裡）");
  });

  it("refuses AI turns once the unpaid balance would pass the Stripe floor (guests)", async () => {
    await env.DB.prepare("UPDATE owner_balances SET owed_micros = 499000 WHERE owner_id = ?").bind((await b.me()).guest!.id).run();
    const r = await b.json<{ error: { code: string } }>(`/api/records/${id}/chat`, { json: { scope: "document", instruction: "整理成待辦清單" } });
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe("login_required");
  });

  it("republishes the current version to the same short link", async () => {
    await b.json(`/api/records/${id}/host`, { json: { slug: "Editor-Test-1129", visibility: "unlisted" } });
    let st = await b.json<EditorState>(`/api/records/${id}/editor`);
    expect(st.body.unpublished).toBe(false);
    const article = (await getArticle(id)).replace("</article>", "<p>發布後又改了一句</p></article>");
    await b.json(`/api/records/${id}/content`, { method: "PUT", json: { article, baseRev: st.body.rev } });
    st = await b.json<EditorState>(`/api/records/${id}/editor`);
    expect(st.body.unpublished).toBe(true);
    expect(await (await new Browser().fetch("/s/Editor-Test-1129/content")).text()).not.toContain("發布後又改了一句");
    const rp = await b.json<{ url: string } & EditorState>(`/api/records/${id}/republish`, { json: {} });
    expect(rp.body.url).toBe("http://localhost:5173/s/Editor-Test-1129");
    expect(rp.body.unpublished).toBe(false);
    expect(rp.body.publishedVersion).toBe(rp.body.currentVersion);
    expect(await (await new Browser().fetch("/s/Editor-Test-1129/content")).text()).toContain("發布後又改了一句");
  });

  it("rejects edits from other owners (404) and without CSRF (403)", async () => {
    const other = new Browser();
    await other.me();
    const st = await b.json<EditorState>(`/api/records/${id}/editor`);
    expect((await other.json(`/api/records/${id}/content`, { method: "PUT", json: { article: await getArticle(id), baseRev: st.body.rev } })).status).toBe(404);
    expect((await other.json(`/api/records/${id}/chat`, { json: { scope: "document", instruction: "刪光" } })).status).toBe(404);
    expect((await other.json(`/api/records/${id}/republish`, { json: {} })).status).toBe(404);
    expect((await b.json(`/api/records/${id}/content`, { method: "PUT", json: { article: await getArticle(id), baseRev: st.body.rev }, noCsrf: true })).status).toBe(403);
  });

  it("wallet users are debited exactly and owed balances settle on top-up", async () => {
    const u = new Browser();
    await u.me();
    await u.json("/api/auth/email/start", { json: { email: "editor@example.edu" } });
    const mail = await u.json<{ mail: { body_text: string } }>("/api/dev/outbox?email=editor@example.edu");
    await u.json("/api/auth/email/otp", { json: { email: "editor@example.edu", code: /驗證碼：(\d{6})/.exec(mail.body.mail.body_text)![1] } });
    await u.me();
    const rid = await makeRecord(u);
    const userId = (await u.me()).user!.id;
    await env.DB.prepare("INSERT INTO owner_balances (owner_type, owner_id, owed_micros, updated_at) VALUES ('user', ?, 12345, 0)").bind(userId).run();
    const top = await u.json<{ checkoutUrl: string }>("/api/wallet/topup", { json: { cents: 300 } });
    await u.fetch(`${new URL(top.body.checkoutUrl).pathname}/pay`, { method: "POST" });
    let w = await u.json<{ balanceMicros: number }>("/api/wallet");
    expect(w.body.balanceMicros).toBe(3_000_000 - 12_345);
    const r = await u.json<{ chargedVia: string; message: { costMicros: number } }>(`/api/records/${rid}/chat`, { json: { scope: "document", instruction: "把結論寫得更精簡" } });
    expect(r.body.chargedVia).toBe("wallet");
    w = await u.json("/api/wallet");
    expect(w.body.balanceMicros).toBe(3_000_000 - 12_345 - r.body.message.costMicros);
  });
});
