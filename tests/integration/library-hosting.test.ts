import { describe, expect, it, beforeAll } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { Browser, env, uploadFile, waitForJob, wavBytes } from "./helpers";
import { sweep } from "../../worker/lib/jobs/sweep";

async function makeRecord(b: Browser, opts: { mode?: string; byoai?: boolean; title?: string } = {}) {
  const { body: job } = await b.json<{ id: string }>("/api/jobs", { json: { mode: opts.mode ?? "editorial", byoai: opts.byoai ?? false, context: { title: opts.title ?? "科技讀書會第三次聚會", speakers: "1=方方, 2=念誠" } } });
  await uploadFile(b, job.id, "audio", "a.wav", wavBytes(1));
  const start = await b.json<{ checkoutUrl: string }>(`/api/jobs/${job.id}/start`, { json: { payment: "checkout" } });
  await b.fetch(`${new URL(start.body.checkoutUrl).pathname}/pay`, { method: "POST" });
  const done = await waitForJob(b, job.id);
  expect(done.status, done.errorMessage ?? "").toBe("completed");
  return done.recordId!;
}

describe("library, hosting and short links", () => {
  const b = new Browser();
  let recordId = "";
  beforeAll(async () => {
    await b.me();
    recordId = await makeRecord(b);
  });

  it("hosts at a custom Title-Case slug with sandbox CSP, OG tags and noindex", async () => {
    const taken = await b.json<{ ok: boolean }>(`/api/slugs/check?slug=Tech-Book-Club-1129`);
    expect(taken.body.ok).toBe(true);
    expect((await b.json<{ ok: boolean }>(`/api/slugs/check?slug=api`)).body.ok).toBe(false);
    const host = await b.json<{ slug: string; url: string }>(`/api/records/${recordId}/host`, { json: { slug: "Tech-Book-Club-1129", visibility: "unlisted" } });
    expect(host.status).toBe(200);
    expect(host.body.url).toBe("http://localhost:5173/s/Tech-Book-Club-1129");

    const anon = new Browser();
    // /s/:slug is the trusted wrapper (link-preview tags + sandboxed frame) …
    const page = await anon.fetch("/s/tech-book-club-1129");
    expect(page.status).toBe(200);
    const wcsp = page.headers.get("content-security-policy")!;
    expect(wcsp).toContain("frame-src 'self'");
    expect(wcsp).toContain("frame-ancestors 'none'");
    expect(wcsp).not.toContain("script-src");
    expect(page.headers.get("x-robots-tag")).toContain("noindex");
    const html = await page.text();
    expect(html).toMatch(/<iframe src="\/s\/Tech-Book-Club-1129\/content"[^>]*sandbox="allow-scripts allow-popups/);
    expect(html).not.toContain("allow-top-navigation");
    expect(html).not.toContain("allow-same-origin");
    // … and the user HTML lives at /content under the sandbox CSP, frameable only by Inkspool
    const content = await anon.fetch("/s/Tech-Book-Club-1129/content");
    const csp = content.headers.get("content-security-policy")!;
    expect(csp).toMatch(/^sandbox allow-scripts/);
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(await content.text()).toContain("<article");
    expect(html).toContain('<meta property="og:title" content="科技讀書會第三次聚會">');
    expect(html).toContain('<meta property="og:url" content="http://localhost:5173/s/Tech-Book-Club-1129">');
    expect(html).toContain("og-default.png");

    // another owner can't take the slug
    const other = new Browser();
    await other.me();
    const otherRec = await makeRecord(other, { title: "別人的記錄" });
    const clash = await other.json<{ error: { code: string } }>(`/api/records/${otherRec}/host`, { json: { slug: "TECH-book-club-1129" } });
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe("slug_taken");
  });

  it("uploads an OG card, switches to public, renames the slug and unhosts", async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(200).fill(1)]);
    const og = btoa(String.fromCharCode(...jpeg)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const r = await b.json<{ slug: string }>(`/api/records/${recordId}/host`, { json: { slug: "Book-Club-Renamed", visibility: "public", ogJpeg: og } });
    expect(r.status).toBe(200);
    const anon = new Browser();
    expect((await anon.fetch("/s/Tech-Book-Club-1129")).status).toBe(404);
    const page = await anon.fetch("/s/Book-Club-Renamed");
    expect(page.headers.get("x-robots-tag")).toBeNull();
    expect(await page.text()).toContain("/s/Book-Club-Renamed/og.jpg");
    const img = await anon.fetch("/s/Book-Club-Renamed/og.jpg");
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    const bad = await b.json(`/api/records/${recordId}/host`, { json: { ogJpeg: btoa("<svg></svg>") } });
    expect(bad.status).toBe(400);
    expect((await b.json(`/api/records/${recordId}/host`, { method: "DELETE" })).status).toBe(200);
    expect((await anon.fetch("/s/Book-Club-Renamed")).status).toBe(404);
    expect(await env.SHORTLINKS.get("slug:book-club-renamed")).toBeNull();
  });

  it("organises folders, searches CJK titles, exports everything", async () => {
    const f = await b.json<{ folder: { id: string } }>("/api/folders", { json: { name: "科技讀書會 <script>", color: "cobalt" } });
    expect(f.status).toBe(201);
    const list = await b.json<{ folders: { name: string }[] }>("/api/folders");
    expect(list.body.folders[0]!.name).toBe("科技讀書會 <script>"); // stored as text, escaped at render
    expect((await b.json(`/api/records/${recordId}`, { method: "PATCH", json: { folderId: f.body.folder.id, tags: ["讀書會", "三月"] } })).status).toBe(200);
    const inFolder = await b.json<{ records: { id: string }[] }>(`/api/records?folder=${f.body.folder.id}`);
    expect(inFolder.body.records.map((r) => r.id)).toEqual([recordId]);
    expect((await b.json<{ records: unknown[] }>(`/api/records?q=${encodeURIComponent("讀書會")}`)).body.records).toHaveLength(1);
    expect((await b.json<{ records: unknown[] }>(`/api/records?q=${encodeURIComponent("聚會")}`)).body.records).toHaveLength(1);
    expect((await b.json<{ records: unknown[] }>(`/api/records?q=${encodeURIComponent("不存在的字")}`)).body.records).toHaveLength(0);
    expect((await b.json<{ records: unknown[] }>(`/api/records?q=${encodeURIComponent('" OR 1')}`)).status).toBe(200);

    const exp = await b.fetch("/api/library/export.zip");
    expect(exp.headers.get("content-type")).toBe("application/zip");
    const files = unzipSync(new Uint8Array(await exp.arrayBuffer()));
    const names = Object.keys(files);
    expect(names).toContain("README.txt");
    expect(names.some((n) => n.endsWith("/index.html") && n.startsWith("科技讀書會"))).toBe(true);
    expect(names.some((n) => n.endsWith("/transcript.md"))).toBe(true);
    expect(JSON.parse(strFromU8(files["index.json"]!))).toHaveLength(1);

    expect((await b.json(`/api/folders/${f.body.folder.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await b.json<{ records: unknown[] }>(`/api/records?folder=none`)).body.records).toHaveLength(1);
  });

  it("BYOAI mode produces a downloadable pack and its prompt", async () => {
    const id = await makeRecord(b, { byoai: true, title: "素材包測試" });
    const rec = await b.json<{ record: { kind: string } }>(`/api/records/${id}`);
    expect(rec.body.record.kind).toBe("pack");
    const zip = await b.fetch(`/api/records/${id}/pack.zip`);
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(["PROMPT.md", "transcript-primary.md", "discrepancy-report.md"]));
    const prompt = await b.json<{ prompt: string }>(`/api/records/${id}/prompt`);
    expect(prompt.body.prompt).toContain("<inkspool-meta>");
    expect((await b.json(`/api/records/${id}/host`, { json: {} })).status).toBe(400);
  });

  it("transcript mode renders a deterministic transcript with uncertainty marks", async () => {
    const id = await makeRecord(b, { mode: "transcript", title: "逐字稿模式" });
    const html = await (await b.fetch(`/r/${id}/view`)).text();
    expect(html).toContain('class="ink-transcript"');
    expect(html).toContain('<mark class="unsure"');
  });

  it("deletes a record with its objects, and the sweep cancels abandoned drafts", async () => {
    const id = await makeRecord(b, { title: "要刪除的" });
    expect((await b.json(`/api/records/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await b.json(`/api/records/${id}`)).status).toBe(404);
    expect((await env.STORAGE.list({ prefix: `records/${id}/` })).objects).toHaveLength(0);

    const { body: draft } = await b.json<{ id: string }>("/api/jobs", { json: { mode: "editorial" } });
    await uploadFile(b, draft.id, "audio", "a.wav", wavBytes(1));
    await env.DB.prepare("UPDATE jobs SET updated_at = 0 WHERE id = ?").bind(draft.id).run();
    const stats = await sweep(env);
    expect(stats.drafts).toBeGreaterThanOrEqual(1);
    expect((await env.STORAGE.list({ prefix: `tmp-audio/${draft.id}/` })).objects).toHaveLength(0);
    expect((await b.json<{ status: string }>(`/api/jobs/${draft.id}`)).body.status).toBe("cancelled");
  });

  it("serves signed media URLs only with a valid signature", async () => {
    const r = await new Browser().fetch("/api/media/up_aaaaaaaaaaaaaaaaaaaa?exp=9999999999&sig=bad");
    expect(r.status).toBe(403);
  });
});
