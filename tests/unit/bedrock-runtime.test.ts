import { describe, expect, it } from "vitest";
import { bedrockClientOptions, bedrockFetch, bedrockRuntimeUrl, crc32, decodeEventStreamFrame, eventStreamToSse, isBedrockRuntimeModel, DEFAULT_BEDROCK_SECTION_MODEL } from "../../worker/lib/generation/bedrock";
import { ClaudeGenerator } from "../../worker/lib/generation/claude";
import { claudeRate, DEFAULT_RATES, DEFAULT_SECTION_MODEL } from "../../shared/pricing";
import { fetchStub } from "../fixtures/fetchStub";

const enc = new TextEncoder();

/** Encode one AWS EventStream frame with string headers (the shape Bedrock Runtime sends). */
function frame(headers: Record<string, string>, payload: string | Uint8Array): Uint8Array {
  const h: number[] = [];
  for (const [k, v] of Object.entries(headers)) {
    const name = enc.encode(k);
    const value = enc.encode(v);
    h.push(name.length, ...name, 7, value.length >> 8, value.length & 0xff, ...value);
  }
  const body = typeof payload === "string" ? enc.encode(payload) : payload;
  const total = 12 + h.length + body.length + 4;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, total);
  view.setUint32(4, h.length);
  view.setUint32(8, crc32(out.subarray(0, 8)));
  out.set(h, 12);
  out.set(body, 12 + h.length);
  view.setUint32(total - 4, crc32(out.subarray(0, total - 4)));
  return out;
}

const b64 = (s: string) => btoa(String.fromCharCode(...enc.encode(s)));
const chunk = (event: object) => frame({ ":event-type": "chunk", ":content-type": "application/json", ":message-type": "event" }, JSON.stringify({ bytes: b64(JSON.stringify(event)), p: "abcd" }));
const exception = (type: string, message: string) => frame({ ":exception-type": type, ":content-type": "application/json", ":message-type": "exception" }, JSON.stringify({ message }));

/** a Messages stream as Bedrock Runtime sends it (with the invocation metrics it appends to message_stop) */
function runtimeEvents(text = "<section>ok</section>", model = "claude-sonnet-5-5") {
  return [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 25, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 8831 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "思考" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: text.slice(0, 5) } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: text.slice(5) } },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 42 } },
    { type: "message_stop", "amazon-bedrock-invocationMetrics": { inputTokenCount: 25, outputTokenCount: 42 } },
  ];
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** a ReadableStream that delivers `bytes` in pieces of `size` (frames split across chunks) */
function streamOf(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i >= bytes.length) return c.close();
      c.enqueue(bytes.slice(i, i + size));
      i += size;
    },
  });
}

async function decodeAll(bytes: Uint8Array, size: number): Promise<string> {
  return new Response(streamOf(bytes, size).pipeThrough(eventStreamToSse())).text();
}

function runtimeResponse(bytes: Uint8Array, size = 7) {
  return new Response(streamOf(bytes, size), { headers: { "content-type": "application/vnd.amazon.eventstream", "x-amzn-requestid": "req-123" } });
}

describe("Phase 25B: Bedrock Runtime streaming adapter (AWS EventStream → Anthropic SSE)", () => {
  it("decodes a frame, checks both CRCs, and rejects corruption", () => {
    const f = chunk({ type: "message_stop" });
    const msg = decodeEventStreamFrame(f);
    expect(msg.headers[":event-type"]).toBe("chunk");
    expect(msg.headers[":message-type"]).toBe("event");
    const bad = f.slice();
    bad[bad.length - 6]! ^= 0xff;
    expect(() => decodeEventStreamFrame(bad)).toThrow("message CRC");
    const badPrelude = f.slice();
    badPrelude[9]! ^= 0xff;
    expect(() => decodeEventStreamFrame(badPrelude)).toThrow("prelude CRC");
  });

  it("multi-chunk: every chunk event becomes `event: <type>` SSE carrying the base64-decoded JSON verbatim", async () => {
    const events = runtimeEvents();
    const sse = await decodeAll(concat(events.map(chunk)), 1 << 16);
    const blocks = sse.trim().split("\n\n");
    expect(blocks).toHaveLength(events.length);
    blocks.forEach((b, i) => {
      const [ev, data] = b.split("\n");
      expect(ev).toBe(`event: ${events[i]!.type}`);
      expect(JSON.parse(data!.slice("data: ".length))).toEqual(events[i]);
    });
  });

  it("frames split across (and coalesced within) network chunks decode identically, UTF-8 intact", async () => {
    const bytes = concat(runtimeEvents("<p>中文筆記 ✓</p>").map(chunk));
    const whole = await decodeAll(bytes, bytes.length);
    for (const size of [1, 3, 11, 64, 333]) expect(await decodeAll(bytes, size)).toBe(whole);
    expect(whole).toContain("\"<p>中文\"");
    expect(whole).toContain("\"筆記 ✓</p>\"");
  });

  it("an exception frame mid-stream becomes an Anthropic `error` event; a truncated tail does too", async () => {
    const bytes = concat([chunk(runtimeEvents()[0]!), exception("throttlingException", "Too many tokens, please wait")]);
    const sse = await decodeAll(bytes, 5);
    const err = sse.trim().split("\n\n").at(-1)!;
    expect(err.split("\n")[0]).toBe("event: error");
    expect(JSON.parse(err.split("\n")[1]!.slice(6))).toEqual({ type: "error", error: { type: "rate_limit_error", message: "Bedrock throttlingException: Too many tokens, please wait" } });
    const truncated = await decodeAll(concat([chunk(runtimeEvents()[0]!), chunk({ type: "message_stop" }).slice(0, 20)]), 4);
    expect(truncated).toContain("event: error");
    expect(truncated).toContain("truncated frame");
  });

  it("routing: inference profiles and ARNs go to Bedrock Runtime; anthropic.* stays on mantle", () => {
    for (const m of ["global.anthropic.claude-sonnet-5-5", "us.anthropic.claude-opus-5-5", "eu.anthropic.claude-sonnet-5-5", "apac.anthropic.claude-sonnet-5-5", "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc"]) expect(isBedrockRuntimeModel(m)).toBe(true);
    for (const m of ["anthropic.claude-opus-5-5", "anthropic.claude-sonnet-5", "claude-sonnet-5-5", "global.evil.model", undefined, 42]) expect(isBedrockRuntimeModel(m)).toBe(false);
    expect(bedrockRuntimeUrl("us-east-1", "global.anthropic.claude-sonnet-5-5", true)).toBe("https://bedrock-runtime.us-east-1.amazonaws.com/model/global.anthropic.claude-sonnet-5-5/invoke-with-response-stream");
    expect(bedrockRuntimeUrl("us-east-1", "arn:aws:bedrock:us-east-1:1:x/y", false)).toBe("https://bedrock-runtime.us-east-1.amazonaws.com/model/arn%3Aaws%3Abedrock%3Aus-east-1%3A1%3Ax%2Fy/invoke");
    expect(() => bedrockRuntimeUrl("evil.example/", "global.anthropic.claude-sonnet-5-5", true)).toThrow("invalid AWS region");
  });

  it("bedrockFetch (bearer): Runtime request reshaped — no model/stream, anthropic_version in the body, no Anthropic headers", async () => {
    const stub = fetchStub([[/bedrock-runtime/, () => runtimeResponse(concat(runtimeEvents().map(chunk)))]]);
    const f = bedrockFetch({ region: "us-east-1", auth: { kind: "bearer", token: "tok" } }, stub.fetch);
    const body = JSON.stringify({ model: "global.anthropic.claude-sonnet-5-5", stream: true, max_tokens: 10, system: [{ type: "text", text: "s", cache_control: { type: "ephemeral" } }], messages: [{ role: "user", content: "hi" }], thinking: { type: "adaptive" }, output_config: { effort: "medium" } });
    const res = await f("https://bedrock-mantle.us-east-1.api.aws/anthropic/v1/messages?beta=true", { method: "POST", body, headers: { "x-api-key": "bedrock", "anthropic-version": "2023-06-01", "anthropic-beta": "x", "content-type": "application/json" } });
    const c = stub.calls[0]!;
    expect(c.url).toBe("https://bedrock-runtime.us-east-1.amazonaws.com/model/global.anthropic.claude-sonnet-5-5/invoke-with-response-stream");
    expect(c.headers.authorization).toBe("Bearer tok");
    expect(c.headers.accept).toBe("application/vnd.amazon.eventstream");
    for (const h of ["x-api-key", "anthropic-version", "anthropic-beta"]) expect(c.headers[h]).toBeUndefined();
    const sent = JSON.parse(c.body!);
    expect(sent.model).toBeUndefined();
    expect(sent.stream).toBeUndefined();
    expect(sent).toMatchObject({ anthropic_version: "bedrock-2023-05-31", max_tokens: 10, thinking: { type: "adaptive" }, output_config: { effort: "medium" } });
    expect(sent.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(res.headers.get("request-id")).toBe("req-123");
    expect(await res.text()).toMatch(/^event: message_start\ndata: /);
  });

  it("bedrockFetch (SigV4): Runtime requests sign for service `bedrock`; mantle requests keep `bedrock-mantle` and pass through", async () => {
    const creds = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" };
    const stub = fetchStub([
      [/bedrock-runtime/, () => new Response(JSON.stringify({ id: "msg", type: "message" }), { headers: { "content-type": "application/json" } })],
      [/bedrock-mantle/, () => new Response("{}")],
    ]);
    const f = bedrockFetch({ region: "us-east-1", auth: { kind: "sigv4", credentials: creds } }, stub.fetch, () => new Date("2026-12-04T00:00:00Z"));
    const res = await f("https://bedrock-mantle.us-east-1.api.aws/anthropic/v1/messages", { method: "POST", body: JSON.stringify({ model: "us.anthropic.claude-opus-5-5", max_tokens: 5, messages: [] }), headers: { "content-type": "application/json" } });
    expect(stub.calls[0]!.url).toBe("https://bedrock-runtime.us-east-1.amazonaws.com/model/us.anthropic.claude-opus-5-5/invoke");
    expect(stub.calls[0]!.headers.authorization).toMatch(/Credential=AKIDEXAMPLE\/20261204\/us-east-1\/bedrock\/aws4_request, SignedHeaders=accept;content-type;host;x-amz-content-sha256;x-amz-date,/);
    expect(await res.json()).toEqual({ id: "msg", type: "message" });
    const mantleBody = JSON.stringify({ model: "anthropic.claude-opus-5-5", stream: true, max_tokens: 5 });
    await f("https://bedrock-mantle.us-east-1.api.aws/anthropic/v1/messages", { method: "POST", body: mantleBody, headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" } });
    expect(stub.calls[1]!.url).toBe("https://bedrock-mantle.us-east-1.api.aws/anthropic/v1/messages");
    expect(stub.calls[1]!.headers.authorization).toContain("/us-east-1/bedrock-mantle/aws4_request");
    expect(stub.calls[1]!.body).toBe(mantleBody);
  });

  it("non-2xx from Bedrock Runtime becomes an Anthropic error body, so the SDK throws the right class", async () => {
    const stub = fetchStub([[/bedrock-runtime/, () => new Response(JSON.stringify({ message: "temperature: range: 0..1" }), { status: 400, headers: { "x-amzn-errortype": "ValidationException:http://internal.amazon.com/coral/com.amazon.bedrock/", "x-amzn-requestid": "r1" } })]]);
    const f = bedrockFetch({ region: "us-east-1", auth: { kind: "bearer", token: "tok" } }, stub.fetch);
    const res = await f("https://bedrock-mantle.us-east-1.api.aws/anthropic/v1/messages", { method: "POST", body: JSON.stringify({ model: "global.anthropic.claude-sonnet-5-5", stream: true }) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ type: "error", error: { type: "invalid_request_error", message: "Bedrock ValidationException: temperature: range: 0..1" } });
  });

  it("ClaudeGenerator on global.anthropic.claude-sonnet-5-5: the SDK streams the decoded EventStream transparently", async () => {
    const stub = fetchStub([[/bedrock-runtime\.us-east-1\.amazonaws\.com\/model\/global\.anthropic\.claude-sonnet-5-5\/invoke-with-response-stream$/, () => runtimeResponse(concat(runtimeEvents().map(chunk)), 13)]]);
    const gen = new ClaudeGenerator(bedrockClientOptions({ region: "us-east-1", auth: { kind: "bearer", token: "tok" } }, stub.fetch));
    const out = await (gen as unknown as { run: (m: string, t: number, s: string, c: unknown[], e: string) => Promise<{ text: string; usage: { model: string; usage: { output_tokens: number; cache_read_input_tokens?: number } }[] }> }).run(DEFAULT_BEDROCK_SECTION_MODEL, 1000, "system", [{ type: "text", text: "hi" }], "medium");
    expect(out.text).toBe("<section>ok</section>");
    expect(out.usage[0]!.usage.output_tokens).toBe(42);
    expect(out.usage[0]!.usage.cache_read_input_tokens).toBe(8831);
    expect(stub.calls).toHaveLength(1);
  });

  it("a mid-stream Bedrock exception surfaces as a retryable GenerationError, not a silent short answer", async () => {
    const stub = fetchStub([[/bedrock-runtime/, () => runtimeResponse(concat([chunk(runtimeEvents()[0]!), exception("modelStreamErrorException", "boom")]))]]);
    const gen = new ClaudeGenerator(bedrockClientOptions({ region: "us-east-1", auth: { kind: "bearer", token: "tok" } }, stub.fetch));
    await expect((gen as unknown as { run: (...a: unknown[]) => Promise<unknown> }).run(DEFAULT_BEDROCK_SECTION_MODEL, 1000, "s", [{ type: "text", text: "hi" }], "low")).rejects.toThrow();
  });

  it("Sonnet 5.5 on Bedrock bills the claude-sonnet-5-5 list rate; the quote's default section model matches", () => {
    expect(DEFAULT_BEDROCK_SECTION_MODEL).toBe("global.anthropic.claude-sonnet-5-5");
    expect(DEFAULT_SECTION_MODEL).toBe("claude-sonnet-5-5");
    expect(claudeRate("global.anthropic.claude-sonnet-5-5")).toEqual(DEFAULT_RATES.claude["claude-sonnet-5-5"]);
  });
});
