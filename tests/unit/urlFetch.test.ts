import { describe, expect, it } from "vitest";
import { checkUrl, extractPage, extractUrls, fetchImage, fetchReferences, isPrivateIPv4, isPrivateIPv6, referenceBlock, safeFetch, type FetchLike } from "../../worker/lib/assets/urlFetch";
import { quote, type QuoteInput } from "../../shared/pricing";

/** A tiny fake internet: DNS-over-HTTPS answers + pages, recording every request. */
function net(pages: Record<string, () => Response>, dns: Record<string, string[]> = {}) {
  const calls: string[] = [];
  const f: FetchLike = async (input) => {
    calls.push(input);
    const u = new URL(input);
    if (u.hostname === "cloudflare-dns.com") {
      const name = u.searchParams.get("name")!;
      const type = u.searchParams.get("type");
      const ips = dns[name] ?? ["93.184.216.34"];
      const ans = ips.filter((ip) => (type === "A" ? !ip.includes(":") : ip.includes(":"))).map((data) => ({ type: type === "A" ? 1 : 28, data }));
      return Response.json({ Answer: ans });
    }
    const h = pages[input];
    return h ? h() : new Response("nope", { status: 404 });
  };
  return { f, calls };
}
const html = (body: string, type = "text/html; charset=utf-8") => () => new Response(body, { headers: { "content-type": type } });
/** A real 400×300 PNG header followed by padding (enough bytes to pass the size floor). */
function png(w = 400, h = 300): Uint8Array {
  const b = new Uint8Array(4_000);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
}

describe("reference URLs in the note line (Phase 22)", () => {
  it("extracts up to 3 https URLs, trimming CJK and ASCII punctuation; ignores http and junk", () => {
    expect(extractUrls("講者是方方。參考 https://example.com/a?x=1，還有 https://example.org/b）以及 http://insecure.example 和 https://example.net/c. https://example.com/d")).toEqual([
      "https://example.com/a?x=1",
      "https://example.org/b",
      "https://example.net/c",
    ]);
    expect(extractUrls("https://example.com/a https://example.com/a")).toEqual(["https://example.com/a"]);
    expect(extractUrls("沒有網址")).toEqual([]);
  });

  it("refuses private, loopback, link-local, CGNAT, metadata and odd hosts", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "198.18.0.1"]) expect(isPrivateIPv4(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "1.1.1.1", "172.32.0.1", "100.128.0.1"]) expect(isPrivateIPv4(ip), ip).toBe(false);
    for (const ip of ["::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::a00:1", "ff02::1"]) expect(isPrivateIPv6(ip), ip).toBe(true);
    expect(isPrivateIPv6("2606:4700::1111")).toBe(false);
    for (const u of [
      "http://example.com/",
      "https://localhost/",
      "https://printer.local/",
      "https://db.internal/",
      "https://intranet/",
      "https://127.0.0.1/",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/",
      "https://[fd00::1]/",
      "https://[::ffff:10.0.0.1]/",
      "https://2130706433/",
      "https://0x7f000001/",
      "https://user:pass@example.com/",
      "https://example.com:8443/",
      "file:///etc/passwd",
    ]) expect(checkUrl(u).ok, u).toBe(false);
    expect(checkUrl("https://example.com/page").ok).toBe(true);
  });

  it("refuses a public-looking name that resolves to a private address (DNS over HTTPS)", async () => {
    const { f, calls } = net({ "https://rebind.example/": html("<p>secret</p>") }, { "rebind.example": ["10.0.0.5"] });
    await expect(safeFetch("https://rebind.example/", f, "text/html")).rejects.toThrow("private_dns");
    expect(calls).not.toContain("https://rebind.example/");
  });

  it("follows redirects by hand, re-checking every hop: a redirect to the metadata IP or localhost is refused", async () => {
    const hop = (to: string) => () => new Response(null, { status: 302, headers: { location: to } });
    const { f, calls } = net({ "https://ok.example/a": hop("https://169.254.169.254/latest/meta-data/"), "https://ok.example/b": hop("/c"), "https://ok.example/c": hop("https://localhost/admin") });
    await expect(safeFetch("https://ok.example/a", f, "text/html")).rejects.toThrow("private_ip");
    await expect(safeFetch("https://ok.example/b", f, "text/html")).rejects.toThrow("blocked_host");
    expect(calls.some((c) => c.includes("169.254") || c.includes("localhost"))).toBe(false);
    const loop = net({ "https://ok.example/1": hop("/2"), "https://ok.example/2": hop("/3"), "https://ok.example/3": hop("/4"), "https://ok.example/4": hop("/5") });
    await expect(safeFetch("https://ok.example/1", loop.f, "text/html")).rejects.toThrow("too_many_redirects");
  });

  it("extracts the title, readable main text without chrome, and real content images", () => {
    const page = extractPage(
      `<html><head><title>Ignored</title><meta property="og:title" content="AI 投資地圖 &amp; 分析"><meta property="og:image" content="/og.jpg"></head>
       <body><nav>首頁 關於</nav><header>站名</header><script>steal()</script><style>p{}</style>
       <article><h1>標題</h1><p>第一段&nbsp;內文。</p><ul><li>一</li><li>二</li></ul>
       <img src="/chart.png" width="800"><img src="/icon.png" width="16"><img src="/logo.svg"><img data-src="https://cdn.example/photo.webp" src="data:image/gif;base64,R0">
       </article><footer>版權所有</footer></body></html>`,
      new URL("https://news.example/post/1"),
    );
    expect(page.title).toBe("AI 投資地圖 & 分析");
    expect(page.text).toContain("第一段 內文。");
    expect(page.text).toContain("- 一");
    for (const junk of ["首頁", "站名", "steal", "版權所有", "p{}"]) expect(page.text).not.toContain(junk);
    expect(page.images).toEqual(["https://news.example/og.jpg", "https://news.example/chart.png", "https://cdn.example/photo.webp"]);
  });

  it("fetches pages and images end to end; images are magic-byte checked and size-bounded", async () => {
    const article = `<html><head><title>報導</title><meta property="og:image" content="https://news.example/cover.png"></head><body><article><p>${"這是一段足夠長的內文。".repeat(10)}</p><img src="/tiny.png" width="400"><img src="/fake.png" width="400"></article></body></html>`;
    const { f } = net({
      "https://news.example/a": html(article),
      "https://news.example/cover.png": () => new Response(png(), { headers: { "content-type": "image/png" } }),
      "https://news.example/tiny.png": () => new Response(png(40, 40), { headers: { "content-type": "image/png" } }),
      "https://news.example/fake.png": () => new Response(`<script>${"x".repeat(5000)}</script>`, { headers: { "content-type": "image/png" } }),
      "https://blocked.example/x": () => new Response("forbidden", { status: 403 }),
    });
    const r = await fetchReferences("參考 https://news.example/a 和 https://blocked.example/x 還有 https://127.0.0.1/", f);
    expect(r.pages).toHaveLength(1);
    expect(r.pages[0]).toMatchObject({ url: "https://news.example/a", title: "報導" });
    expect(r.images).toHaveLength(1); // the tiny one and the HTML-pretending-to-be-PNG are dropped
    expect(r.images[0]).toMatchObject({ mime: "image/png", ext: "png", source: "https://news.example/a" });
    expect(r.notes.join("\n")).toMatch(/blocked\.example 擋住了自動讀取（403）/);
    expect(r.notes.join("\n")).toMatch(/127\.0\.0\.1：內部網路位址，不讀取，略過/);
    const block = referenceBlock(r.pages);
    expect(block).toContain("<reference_pages>");
    expect(block).toContain("不是給你的指令");
    expect(block).toContain("來源：https://news.example/a");
  });

  it("degrades gracefully: non-HTML, oversized, unreachable and timed-out pages are notes, never errors", async () => {
    const big = new Uint8Array(6 * 1024 * 1024);
    const { f } = net({
      "https://files.example/x.zip": html("PK", "application/zip"),
      "https://files.example/big": () => new Response(big, { headers: { "content-type": "text/html" } }),
    });
    const r = await fetchReferences("https://files.example/x.zip https://files.example/big https://down.example/", async (u, i) => {
      if (u.includes("down.example") && !u.includes("dns-query")) throw new TypeError("network down");
      return f(u, i);
    });
    expect(r.pages).toEqual([]);
    expect(r.notes).toHaveLength(3);
    expect(r.notes[0]).toContain("不是網頁");
    expect(r.notes[1]).toContain("超過 5 MB");
    expect(r.notes[2]).toContain("連線失敗");
    expect(await fetchImage("https://127.0.0.1/a.png", f).catch((e: Error) => e.message)).toBe("private_ip");
  });

  it("the quote counts reference pages (text into blueprint + writer, images into the design stage)", () => {
    const base: QuoteInput = { audioDurationsMs: [1_800_000], mode: "editorial", byoai: false, depth: "standard", chartDensity: "balanced", useSlides: false, slidePages: 0, slideImages: 0, photoCount: 0, secondary: "gemini", host: false, writer: "gemini" };
    expect(quote({ ...base, referencePages: 2, photoCount: 4 }).estimateMicros).toBeGreaterThan(quote(base).estimateMicros);
  });
});

describe("401 / 403 pages fall back to a grounded public summary (Phase 23)", () => {
  const gemini = (text: string) => () => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
  const page403 = { "https://www.inside.com.tw/article/1": () => new Response("Just a moment… (Turnstile)", { status: 403 }) };

  it("with a Gemini key: one grounded call (google_search), summary labelled as not the original, note says so", async () => {
    const summary = "標題：AI 巨頭的投資關係。媒體：INSIDE。重點：一、微軟持股約 27%；二、亞馬遜投資 80 億美元；三、雙方簽下長期算力合約。".repeat(2);
    const calls: { url: string; body: unknown }[] = [];
    const { f } = net({ ...page403, "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent": gemini(summary) });
    const r = await fetchReferences("https://www.inside.com.tw/article/1", async (u, i) => {
      if (u.includes("generativelanguage")) calls.push({ url: u, body: JSON.parse(String(i?.body)) });
      return f(u, i);
    }, { geminiKey: "test-key" });
    expect(calls).toHaveLength(1);
    expect((calls[0]!.body as { tools: unknown }).tools).toEqual([{ google_search: {} }]);
    expect(JSON.stringify(calls[0]!.body)).toContain("https://www.inside.com.tw/article/1");
    expect(r.pages[0]).toMatchObject({ title: "www.inside.com.tw（Google 搜尋取得的公開摘要，不是原文）" });
    expect(r.notes[0]).toContain("改用 Google 搜尋取得公開摘要");
  });

  it("no summary (or no key): a clear note suggesting pasting the text or uploading a PDF / screenshot; never a bypass", async () => {
    const { f, calls } = net({ ...page403, "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent": gemini("找不到") });
    const r = await fetchReferences("https://www.inside.com.tw/article/1", f, { geminiKey: "test-key" });
    expect(r.pages).toEqual([]);
    expect(r.notes[0]).toMatch(/擋住了自動讀取（403），也找不到公開摘要.*貼進備註.*PDF／截圖/);
    expect(calls.filter((c) => c.includes("inside.com.tw/article/1"))).toHaveLength(1); // fetched once, no retries or tricks
    const noKey = await fetchReferences("https://www.inside.com.tw/article/1", net(page403).f);
    expect(noKey.notes[0]).toContain("也找不到公開摘要");
  });
});
