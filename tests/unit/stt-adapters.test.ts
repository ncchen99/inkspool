import { describe, expect, it } from "vitest";
import { SonioxProvider } from "../../worker/lib/stt/soniox";
import { GEMINI_WINDOW_CONCURRENCY, GEMINI_WINDOW_MS, GeminiProvider, geminiWindows, mapLimit, mergeWindowSegments, parseGeminiSegments, thinkingOff, windowPrompt } from "../../worker/lib/stt/gemini";
import { DEFAULT_RATES, finalize, geminiCostMicros } from "../../shared/pricing";
import { DeepgramProvider } from "../../worker/lib/stt/deepgram";
import { MockSTTProvider } from "../../worker/lib/stt/mock";
import { compactLines, mergeTranscripts, parseSpeakerMap, parseTerms, parseTimestamp, formatTimestamp } from "../../worker/lib/stt/segments";
import { streamingMultipart } from "../../worker/lib/stt/multipart";
import { ProviderError, type AudioSource } from "../../worker/lib/stt/types";
import { fetchStub, json } from "../fixtures/fetchStub";
import { streamOf, wav } from "../fixtures/builders";

const audio = wav(1);
const src = (over: Partial<AudioSource> = {}): AudioSource => ({
  uploadId: "up1",
  filename: "會議.wav",
  mimeType: "audio/wav",
  sizeBytes: audio.length,
  durationMs: 1000,
  open: async () => streamOf(audio, 1000),
  ...over,
});
const opts = { languageHints: ["zh", "en"], terms: ["Cloudflare", "念誠"], speakers: ["方方", "念誠"], topic: "讀書會規劃" };
const KEY = "sk-test-secret-value";

describe("multipart body", () => {
  it("streams with exact Content-Length", async () => {
    const mp = streamingMultipart({ field: "file", filename: 'a"b.wav', mimeType: "audio/wav", size: 5, stream: streamOf(new Uint8Array([1, 2, 3, 4, 5])), boundary: "B" });
    const text = await new Response(mp.body).text();
    expect(text.length).toBe(mp.length);
    expect(text).toContain('filename="a_b.wav"');
    expect(mp.contentType).toBe("multipart/form-data; boundary=B");
  });
});

describe("SonioxProvider", () => {
  it("uploads, transcribes with context, polls, collects in Traditional Chinese and cleans up", async () => {
    const stub = fetchStub([
      [/POST https:\/\/api\.soniox\.com\/v1\/files$/, () => json({ id: "file_1" })],
      [/POST .*\/v1\/transcriptions$/, () => json({ id: "tr_1" })],
      [/GET .*\/transcriptions\/tr_1\/transcript$/, () => json({ tokens: [{ text: "软件", start_ms: 0, end_ms: 400, speaker: 1, language: "zh", confidence: 0.9 }, { text: "质量", start_ms: 400, end_ms: 800, speaker: 1 }, { text: "好", start_ms: 900, end_ms: 1000, speaker: 2 }] })],
      [/GET .*\/transcriptions\/tr_1$/, () => json({ status: "completed", audio_duration_ms: 1000 })],
      [/DELETE/, () => new Response(null, { status: 204 })],
    ]);
    const p = new SonioxProvider(KEY, "stt-async-v6", stub.fetch);
    const h = await p.submit(src(), opts);
    expect(h).toEqual({ engine: "soniox", id: "tr_1", data: { fileId: "file_1" } });
    const upload = stub.calls[0]!;
    expect(upload.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(upload.headers["content-length"]).toBe(String(upload.bodyBytes));
    expect(upload.body).toContain('filename="會議.wav"');
    const create = JSON.parse(stub.calls[1]!.body!);
    expect(create).toMatchObject({ model: "stt-async-v6", file_id: "file_1", enable_speaker_diarization: true, enable_language_identification: true, language_hints: ["zh", "en"] });
    expect(create.context.terms).toEqual(["Cloudflare", "念誠"]);
    expect(create.context.general).toContainEqual({ key: "speakers", value: "方方、念誠" });
    expect(await p.poll(h)).toEqual({ state: "ready" });
    const t = await p.collect(h);
    expect(t.segments).toEqual([
      { startMs: 0, endMs: 800, speaker: "1", text: "軟體質量" },
      { startMs: 900, endMs: 1000, speaker: "2", text: "好" },
    ]);
    expect(t.usage).toEqual({ kind: "audio_ms", durationMs: 1000 });
    await p.cleanup(h);
    expect(stub.calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["https://api.soniox.com/v1/transcriptions/tr_1", "https://api.soniox.com/v1/files/file_1"]);
  });

  it("uses audio_url when a signed URL is available and maps errors", async () => {
    const stub = fetchStub([
      [/POST .*\/transcriptions$/, () => json({ id: "tr_2" })],
      [/GET .*\/transcriptions\/tr_2$/, () => json({ status: "error", error_message: "unsupported audio" })],
    ]);
    const p = new SonioxProvider(KEY, undefined, stub.fetch);
    const h = await p.submit(src({ signedUrl: "https://inkspool.example/api/media/x?sig=y" }), opts);
    expect(JSON.parse(stub.calls[0]!.body!).audio_url).toContain("/api/media/");
    expect(await p.poll(h)).toEqual({ state: "error", message: "unsupported audio", retryable: false });

    const failing = new SonioxProvider(KEY, undefined, fetchStub([[/./, () => new Response("busy", { status: 503 })]]).fetch);
    const err = await failing.submit(src(), opts).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.retryable).toBe(true);
    expect(String(err.message)).not.toContain(KEY);
  });
});

describe("GeminiProvider", () => {
  it("resumable-uploads, waits for ACTIVE, transcribes windows with JSON schema, deletes file", async () => {
    const stub = fetchStub([
      [/POST https:\/\/generativelanguage\.googleapis\.com\/upload\/v1beta\/files$/, () => new Response("{}", { headers: { "x-goog-upload-url": "https://generativelanguage.googleapis.com/upload/v1beta/files?upload_id=abc" } })],
      [/upload_id=abc/, () => json({ file: { name: "files/f1", uri: "https://generativelanguage.googleapis.com/v1beta/files/f1", mimeType: "audio/wav" } })],
      [/GET .*\/v1beta\/files\/f1$/, () => json({ state: "ACTIVE" })],
      [/:generateContent$/, () => json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ segments: [{ start: "0:00:00", speaker: "A", text: "网络视频" }, { start: "9:99:99", text: "bad" }] }) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 932, candidatesTokenCount: 40, promptTokensDetails: [{ modality: "AUDIO", tokenCount: 32 }, { modality: "TEXT", tokenCount: 900 }] } })],
      [/DELETE .*files\/f1$/, () => json({})],
    ]);
    const p = new GeminiProvider(KEY, "gemini-2.5-flash", stub.fetch);
    const h = await p.submit(src());
    expect(stub.calls[0]!.headers["x-goog-api-key"]).toBe(KEY);
    expect(stub.calls[0]!.headers["x-goog-upload-header-content-length"]).toBe(String(audio.length));
    expect(stub.calls.every((c) => !c.url.includes(KEY))).toBe(true);
    expect(stub.calls[1]!.bodyBytes).toBe(audio.length);
    expect(await p.poll(h)).toEqual({ state: "ready" });
    const t = await p.collect(h, src(), opts);
    const gen = JSON.parse(stub.calls.find((c) => c.url.endsWith(":generateContent"))!.body!);
    expect(gen.generationConfig).toMatchObject({ responseMimeType: "application/json", temperature: 0 });
    expect(gen.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 }); // 2.5-flash in this test
    expect(gen.contents[0].parts[0].file_data.file_uri).toContain("files/f1");
    expect(t.segments).toEqual([{ startMs: 0, endMs: 1000, speaker: "A", text: "網路影片" }]);
    expect(t.usage).toMatchObject({ kind: "gemini", audioTokens: 32, textTokens: 900, outputTokens: 40 });
    await p.cleanup(h);
  });

  it("splits long audio into 30-minute windows and folds a short tail into the last one", async () => {
    expect(GEMINI_WINDOW_MS).toBe(30 * 60 * 1000);
    expect(geminiWindows(68 * 60_000)).toEqual([[0, 1_800_000], [1_800_000, 3_600_000], [3_600_000, 4_080_000]]);
    // a 9-second tail would bill the whole file's audio again for one line
    expect(geminiWindows(3_609_000)).toEqual([[0, 1_800_000], [1_800_000, 3_609_000]]);
    expect(geminiWindows(2 * 60_000)).toEqual([[0, 120_000]]);
    expect(geminiWindows(0)).toEqual([[0, GEMINI_WINDOW_MS]]);
    let calls = 0;
    const stub = fetchStub([[/:generateContent$/, () => (calls++, json({ candidates: [{ content: { parts: [{ text: '{"segments":[]}' }] } }], usageMetadata: {} }))]]);
    const p = new GeminiProvider(KEY, undefined, stub.fetch);
    await p.collect({ engine: "gemini", id: "files/x", data: { uri: "u", mimeType: "audio/mpeg" } }, src({ durationMs: 4.5 * 3600_000 }), opts);
    expect(calls).toBe(9);
    expect(windowPrompt(1_800_000, 3_600_000, opts)).toContain("從 0:30:00 到 1:00:00");
  });

  it("reuses one file URI for every window, merges in time order, drops boundary duplicates and sums usage", async () => {
    let inFlight = 0;
    let peak = 0;
    const stub = fetchStub([
      [
        /:generateContent$/,
        async (req) => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          await new Promise((r) => setTimeout(r, 5));
          inFlight--;
          const prompt = JSON.parse(req.body!).contents[0].parts[1].text as string;
          const segs = prompt.includes("從 0:00:00")
            ? [{ start: "0:00:05", speaker: "A", text: "開場" }, { start: "0:29:58", speaker: "B", text: "跨過邊界的這一句話" }]
            : prompt.includes("從 0:30:00")
              ? [{ start: "0:30:01", speaker: "B", text: "跨過邊界的這一句話。" }, { start: "0:40:00", speaker: "A", text: "第二段" }]
              : [{ start: "1:01:00", speaker: "A", text: "收尾" }];
          return json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ segments: segs }) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1100, candidatesTokenCount: 50, promptTokensDetails: [{ modality: "AUDIO", tokenCount: 1000 }] } });
        },
      ],
    ]);
    const p = new GeminiProvider(KEY, "gemini-3.5-flash-lite", stub.fetch);
    const t = await p.collect({ engine: "gemini", id: "files/x", data: { uri: "https://g/files/x", mimeType: "audio/mpeg" } }, src({ durationMs: 63 * 60_000 }), opts);
    const gens = stub.calls.filter((c) => c.url.endsWith(":generateContent"));
    expect(gens).toHaveLength(3);
    expect(gens.every((c) => JSON.parse(c.body!).contents[0].parts[0].file_data.file_uri === "https://g/files/x")).toBe(true);
    expect(peak).toBeLessThanOrEqual(GEMINI_WINDOW_CONCURRENCY);
    expect(t.segments.map((x) => x.text)).toEqual(["開場", "跨過邊界的這一句話", "第二段", "收尾"]);
    expect(t.segments.map((x) => x.endMs)).toEqual([1_798_000, 2_400_000, 3_660_000, 3_780_000]);
    // cost accounting: every window bills the whole file's audio; the receipt prices exactly what was used
    expect(t.usage).toMatchObject({ kind: "gemini", audioTokens: 3000, textTokens: 300, outputTokens: 150 });
    const r = finalize({ sonioxDurationsMs: [63 * 60_000], hosted: false, gemini: { audioTokens: 3000, textTokens: 300, outputTokens: 150 }, claude: [] } as never, 10_000_000);
    const line = r.lines.find((l) => l.item === "gemini")!;
    expect(line.amountMicros).toBe(Math.round(3000 * DEFAULT_RATES.geminiAudioPerToken + 300 * DEFAULT_RATES.geminiTextPerToken + 150 * DEFAULT_RATES.geminiOutputPerToken));
  });

  it("quotes the secondary engine per window (whole-file audio on each call)", () => {
    const one = geminiCostMicros(10 * 60_000, DEFAULT_RATES, 0);
    const audio68 = Math.ceil(68 * 60 * DEFAULT_RATES.geminiAudioTokensPerSecond) * DEFAULT_RATES.geminiAudioPerToken;
    expect(geminiCostMicros(68 * 60_000, DEFAULT_RATES, 0)).toBe(Math.round(3 * (audio68 + 600 * DEFAULT_RATES.geminiTextPerToken)));
    expect(one).toBeGreaterThan(0);
  });

  it("mergeWindowSegments keeps distinct lines that merely sound alike and mapLimit keeps order", async () => {
    const m = mergeWindowSegments([[{ startMs: 0, endMs: 0, speaker: "A", text: "好" }], [{ startMs: 2_000, endMs: 0, speaker: "B", text: "好" }, { startMs: 30_000, endMs: 0, speaker: "A", text: "下一題" }]], 60_000);
    expect(m.map((x) => x.text)).toEqual(["好", "下一題"]);
    expect(await mapLimit([30, 10, 20], 2, async (ms, i) => (await new Promise((r) => setTimeout(r, ms)), i))).toEqual([0, 1, 2]);
  });

  it("rejects upload URLs pointing elsewhere (SSRF guard) and parses loose JSON", async () => {
    const stub = fetchStub([[/upload\/v1beta\/files$/, () => new Response("{}", { headers: { "x-goog-upload-url": "https://evil.example/steal" } })]]);
    await expect(new GeminiProvider(KEY, undefined, stub.fetch).submit(src())).rejects.toThrow("上傳網址");
    expect(parseGeminiSegments('```json\n{"segments":[{"start":"00:01:05","text":"hi"}]}\n```', 0, 600_000)).toEqual([{ startMs: 65_000, endMs: 65_000, speaker: null, text: "hi" }]);
    expect(parseGeminiSegments("not json", 0, 1)).toEqual([]);
  });
});

describe("DeepgramProvider", () => {
  it("posts audio with diarization, keyterms and opt-out; maps utterances", async () => {
    const stub = fetchStub([[/api\.deepgram\.com\/v1\/listen/, () => json({ metadata: { duration: 1.0 }, results: { utterances: [{ start: 0, end: 0.9, speaker: 0, transcript: "软件很好" }] } })]]);
    const p = new DeepgramProvider(KEY, "nova-3", stub.fetch);
    const h = await p.submit(src());
    const t = await p.collect(h, src(), opts);
    const call = stub.calls[0]!;
    expect(call.headers.authorization).toBe(`Token ${KEY}`);
    const url = new URL(call.url);
    expect(url.searchParams.get("diarize")).toBe("true");
    expect(url.searchParams.get("mip_opt_out")).toBe("true");
    expect(url.searchParams.getAll("keyterm")).toEqual(["Cloudflare", "念誠"]);
    expect(call.bodyBytes).toBe(audio.length);
    expect(t.segments).toEqual([{ startMs: 0, endMs: 900, speaker: "A", text: "軟體很好" }]);
    expect(t.durationMs).toBe(1000);
  });
});

describe("mock providers & segment helpers", () => {
  it("mock lifecycle reports pending once, then ready", async () => {
    const m = new MockSTTProvider("primary");
    const h = await m.submit(src(), opts);
    expect((await m.poll(h)).state).toBe("pending");
    expect((await m.poll(h)).state).toBe("ready");
    const t = await m.collect(h);
    expect(t.segments.length).toBeGreaterThan(10);
    await m.cleanup(h);
    expect(m.cleaned).toEqual([h.id]);
  });
  it("merges multi-file transcripts with offsets", async () => {
    const m = new MockSTTProvider("primary");
    const a = await m.collect(await m.submit(src({ durationMs: 240_000 }), opts));
    const merged = mergeTranscripts([a, a])!;
    expect(merged.durationMs).toBe(480_000);
    expect(merged.segments[a.segments.length]!.startMs).toBe(a.segments[0]!.startMs + 240_000);
  });
  it("parses speakers, terms, timestamps and builds compact lines", () => {
    expect([...parseSpeakerMap("1=方方, 2：念誠、a=Wendy")]).toEqual([["1", "方方"], ["2", "念誠"], ["A", "Wendy"]]);
    expect(parseTerms("Cloudflare, 共振\n共振，Max")).toEqual(["Cloudflare", "共振", "Max"]);
    expect(parseTimestamp("1:02:03")).toBe(3_723_000);
    expect(parseTimestamp("02:03")).toBe(123_000);
    expect(parseTimestamp("2:61")).toBeNull();
    expect(formatTimestamp(3_723_999)).toBe("1:02:03");
    const lines = compactLines([{ startMs: 0, endMs: 1, speaker: "1", text: "我們開始。" }, { startMs: 1, endMs: 2, speaker: "2", text: "嗯。" }, { startMs: 2, endMs: 3, speaker: "1", text: "第一件事。" }], new Map([["1", "方方"]]));
    expect(lines).toBe("[0:00:00]方方：我們開始。第一件事。");
  });
});

describe("Gemini thinking config", () => {
  it("uses thinkingBudget 0 only on 2.x; 3.x models reject it and take thinkingLevel", () => {
    expect(thinkingOff("gemini-2.5-flash")).toEqual({ thinkingBudget: 0 });
    expect(thinkingOff("gemini-3.5-flash-lite")).toEqual({ thinkingLevel: "minimal" });
    expect(thinkingOff("gemini-3.8-flash")).toEqual({ thinkingLevel: "low" });
  });
});

describe("Gemini resumable upload in chunks (Phase 23: one 169 MB request got HTTP 413)", () => {
  const chunk = 16 * 1024 * 1024;
  const start = () => new Response("{}", { headers: { "x-goog-upload-url": "https://generativelanguage.googleapis.com/upload/v1beta/files?upload_id=big" } });
  const done = () => json({ file: { name: "files/big1", uri: "https://generativelanguage.googleapis.com/v1beta/files/big1", mimeType: "audio/mp4" } });

  it("sends 16 MiB chunks with running offsets, 'upload' then 'upload, finalize', via R2 ranged reads", async () => {
    const size = 2 * chunk + 1234;
    const ranges: [number, number][] = [];
    const stub = fetchStub([[/upload\/v1beta\/files$/, start], [/upload_id=big/, (r) => (r.headers["x-goog-upload-command"] === "upload, finalize" ? done() : new Response("", { headers: { "x-goog-upload-status": "active" } }))]]);
    const h = await new GeminiProvider(KEY, undefined, stub.fetch).submit(src({ sizeBytes: size, mimeType: "audio/mp4", readRange: async (o, l) => (ranges.push([o, l]), new Uint8Array(l)) }));
    const parts = stub.calls.filter((c) => c.url.includes("upload_id=big"));
    expect(parts.map((c) => [c.headers["x-goog-upload-offset"], c.headers["x-goog-upload-command"], c.bodyBytes])).toEqual([
      ["0", "upload", chunk],
      [String(chunk), "upload", chunk],
      [String(2 * chunk), "upload, finalize", 1234],
    ]);
    expect(parts.every((c) => c.headers["content-length"] === String(c.bodyBytes))).toBe(true);
    expect(ranges).toEqual([[0, chunk], [chunk, chunk], [2 * chunk, 1234]]);
    expect(chunk % (256 * 1024)).toBe(0);
    expect(h.id).toBe("files/big1");
  });

  it("without ranged reads, slices one stream in order; small files still go in one 'upload, finalize'", async () => {
    const size = chunk + 10;
    const bytes = new Uint8Array(size).map((_, i) => i % 251);
    const stub = fetchStub([[/upload\/v1beta\/files$/, start], [/upload_id=big/, (r) => (r.headers["x-goog-upload-command"] === "upload, finalize" ? done() : new Response(""))]]);
    await new GeminiProvider(KEY, undefined, stub.fetch).submit(src({ sizeBytes: size, open: async () => streamOf(bytes, 1_000_003) }));
    expect(stub.calls.filter((c) => c.url.includes("upload_id=big")).map((c) => c.bodyBytes)).toEqual([chunk, 10]);
    const small = fetchStub([[/upload\/v1beta\/files$/, start], [/upload_id=big/, done]]);
    await new GeminiProvider(KEY, undefined, small.fetch).submit(src());
    const one = small.calls.filter((c) => c.url.includes("upload_id=big"));
    expect(one.map((c) => [c.headers["x-goog-upload-offset"], c.headers["x-goog-upload-command"]])).toEqual([["0", "upload, finalize"]]);
  });

  it("a failed chunk stops the upload with the provider error", async () => {
    const stub = fetchStub([[/upload\/v1beta\/files$/, start], [/upload_id=big/, () => new Response("too big", { status: 413 })]]);
    await expect(new GeminiProvider(KEY, undefined, stub.fetch).submit(src({ sizeBytes: chunk * 3, readRange: async (_o, l) => new Uint8Array(l) }))).rejects.toThrow(/413/);
    expect(stub.calls.filter((c) => c.url.includes("upload_id=big"))).toHaveLength(1);
  });
});
