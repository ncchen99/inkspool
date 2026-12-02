import { describe, expect, it } from "vitest";
import { bedrockBaseUrl, bedrockClientOptions, bedrockFetch, signV4, DEFAULT_BEDROCK_CLAUDE_MODEL } from "../../worker/lib/generation/bedrock";
import { ClaudeGenerator } from "../../worker/lib/generation/claude";
import { ClaudeReviser } from "../../worker/lib/editor/reviser";
import { bedrockConfig, config, type Env } from "../../worker/env";
import { claudeClientOptions } from "../../worker/lib/providers";
import { canonicalClaudeModel, claudeCostMicros, claudeRate } from "../../shared/pricing";
import { fetchStub } from "../fixtures/fetchStub";

const creds = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };
const body = '{"model":"anthropic.claude-opus-5-5","max_tokens":8}';
const at = new Date("2026-12-02T08:00:00Z");

/** SSE stream of one short Messages response, as bedrock-mantle (and the Claude API) send it. */
function sse(model = "anthropic.claude-opus-5-5", text = "<blueprint>ok</blueprint>") {
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  return new Response(
    ev("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 3000 } } }) +
      ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
      ev("content_block_delta", { index: 0, delta: { type: "text_delta", text } }) +
      ev("content_block_stop", { index: 0 }) +
      ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 42 } }) +
      ev("message_stop", {}),
    { headers: { "content-type": "text/event-stream" } },
  );
}

describe("Phase 18 §3: Claude on Amazon Bedrock (bedrock-mantle), Workers-native", () => {
  it("SigV4 matches botocore's reference signer (with session token)", async () => {
    const h = await signV4({ method: "POST", url: "https://bedrock-mantle.us-east-1.api.aws/anthropic/v1/messages", headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" }, body, region: "us-east-1", service: "bedrock-mantle", credentials: { ...creds, sessionToken: "session-tok" }, now: at, contentSha256Header: false });
    expect(h.authorization).toBe("AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261202/us-east-1/bedrock-mantle/aws4_request, SignedHeaders=anthropic-version;content-type;host;x-amz-date;x-amz-security-token, Signature=b91ff2bd17a1309f7b60932bbe0f14426089f4715f01630f8a65b01cdcb54f4e");
    expect(h["x-amz-date"]).toBe("20261202T080000Z");
    expect(h["x-amz-security-token"]).toBe("session-tok");
  });

  it("SigV4 canonicalises and sorts the query string like botocore", async () => {
    const h = await signV4({ method: "POST", url: "https://bedrock-mantle.ap-northeast-1.api.aws/anthropic/v1/messages?z=1&a=b%20c", headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" }, body, region: "ap-northeast-1", service: "bedrock-mantle", credentials: creds, now: at, contentSha256Header: false });
    expect(h.authorization).toContain("Signature=839b2be72d9c9b89392603d70d5cd16f06ff9754922caf58caacb0014658e8e4");
  });

  it("bedrockFetch: SigV4 path signs, strips ?beta=true, x-api-key and anthropic-beta", async () => {
    const stub = fetchStub([[/bedrock-mantle/, () => new Response("{}")]]);
    const f = bedrockFetch({ region: "us-east-1", auth: { kind: "sigv4", credentials: creds } }, stub.fetch, () => at);
    await f("https://bedrock-mantle.us-east-1.api.aws/anthropic/v1/messages?beta=true", { method: "POST", body, headers: { "x-api-key": "sk-ant-should-not-leave", "anthropic-beta": "server-side-fallback-2026-07-01", "content-type": "application/json", "anthropic-version": "2023-06-01" } });
    const c = stub.calls[0]!;
    expect(c.url).toBe("https://bedrock-mantle.us-east-1.api.aws/anthropic/v1/messages");
    expect(c.headers["x-api-key"]).toBeUndefined();
    expect(c.headers["anthropic-beta"]).toBeUndefined();
    expect(c.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261202\/us-east-1\/bedrock-mantle\/aws4_request, SignedHeaders=anthropic-version;content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    expect(c.headers["x-amz-content-sha256"]).toMatch(/^[0-9a-f]{64}$/);
    expect(c.body).toBe(body);
  });

  it("bedrockFetch: Bedrock API key goes out as Authorization: Bearer, no SigV4, refuses non-AWS hosts", async () => {
    const stub = fetchStub([[/bedrock-mantle/, () => new Response("{}")]]);
    const f = bedrockFetch({ region: "us-west-2", auth: { kind: "bearer", token: "bedrock-api-key-test" } }, stub.fetch);
    await f("https://bedrock-mantle.us-west-2.api.aws/anthropic/v1/messages", { method: "POST", body, headers: { "x-api-key": "bedrock" } });
    expect(stub.calls[0]!.headers.authorization).toBe("Bearer bedrock-api-key-test");
    expect(stub.calls[0]!.headers["x-api-key"]).toBeUndefined();
    expect(stub.calls[0]!.headers["x-amz-date"]).toBeUndefined();
    await expect(f("https://evil.example/steal", { method: "POST", body })).rejects.toThrow("non-AWS");
    expect(bedrockBaseUrl("us-east-1")).toBe("https://bedrock-mantle.us-east-1.api.aws/anthropic");
    expect(() => bedrockBaseUrl("us-east-1/../x")).toThrow();
  });

  it("ClaudeGenerator over Bedrock: streams SSE through the SDK, keeps cache_control, drops server-side fallbacks", async () => {
    const stub = fetchStub([[/bedrock-mantle\.us-east-1\.api\.aws\/anthropic\/v1\/messages$/, () => sse()]]);
    const gen = new ClaudeGenerator(bedrockClientOptions({ region: "us-east-1", auth: { kind: "bearer", token: "tok" } }, stub.fetch));
    const out = await (gen as unknown as { run: (m: string, t: number, s: string, c: unknown[], e: string) => Promise<{ text: string; usage: { model: string; usage: { output_tokens: number; cache_read_input_tokens?: number } }[] }> }).run(DEFAULT_BEDROCK_CLAUDE_MODEL, 1000, "system", [{ type: "text", text: "hi" }], "medium");
    expect(out.text).toBe("<blueprint>ok</blueprint>");
    expect(out.usage[0]!.usage.output_tokens).toBe(42);
    expect(out.usage[0]!.usage.cache_read_input_tokens).toBe(3000);
    const req = JSON.parse(stub.calls[0]!.body!);
    expect(req.model).toBe("anthropic.claude-opus-5-5");
    expect(req.stream).toBe(true);
    expect(req.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(req.thinking).toEqual({ type: "adaptive" });
    expect(req.output_config).toEqual({ effort: "medium" });
    expect(req.fallbacks).toBeUndefined();
    expect(stub.calls[0]!.headers.authorization).toBe("Bearer tok");
    expect(stub.calls[0]!.headers["anthropic-beta"]).toBeUndefined();
    expect(stub.calls[0]!.url).not.toContain("beta=true");
  });

  it("the direct Anthropic path is unchanged (Anthropic key, server-side fallbacks on)", async () => {
    const stub = fetchStub([[/api\.anthropic\.com\/v1\/messages/, () => sse("claude-opus-5-5")]]);
    const gen = new ClaudeGenerator("sk-ant-test", stub.fetch);
    await (gen as unknown as { run: (...a: unknown[]) => Promise<unknown> }).run("claude-opus-5-5", 1000, "s", [{ type: "text", text: "hi" }], "low");
    const req = JSON.parse(stub.calls[0]!.body!);
    expect(req.fallbacks).toBe("default");
    // SDK 1.14 sends the Anthropic key as a bearer token; the Bedrock path replaces it (see above)
    expect(stub.calls[0]!.headers.authorization).toBe("Bearer sk-ant-test");
    expect(stub.calls[0]!.headers["anthropic-beta"]).toBe("server-side-fallback-2026-07-01");
    expect(new ClaudeReviser("sk-ant-test")).toBeInstanceOf(ClaudeReviser);
  });

  it("provider selection: Bedrock only when chosen AND fully configured; otherwise Anthropic stays the default", () => {
    expect(bedrockConfig({})).toBeNull();
    expect(bedrockConfig({ CLAUDE_PROVIDER: "bedrock", AWS_BEARER_TOKEN_BEDROCK: "t" })).toBeNull(); // no region
    expect(bedrockConfig({ CLAUDE_PROVIDER: "bedrock", AWS_REGION: "us-east-1" })).toBeNull(); // no credentials
    expect(bedrockConfig({ CLAUDE_PROVIDER: "anthropic", AWS_REGION: "us-east-1", AWS_BEARER_TOKEN_BEDROCK: "t" })).toBeNull();
    expect(bedrockConfig({ CLAUDE_PROVIDER: "bedrock", AWS_REGION: "us-east-1", AWS_BEARER_TOKEN_BEDROCK: "t", AWS_ACCESS_KEY_ID: "a", AWS_SECRET_ACCESS_KEY: "s" })!.auth).toEqual({ kind: "bearer", token: "t" });
    expect(bedrockConfig({ CLAUDE_PROVIDER: "Bedrock", AWS_REGION: "eu-west-1", AWS_ACCESS_KEY_ID: "a", AWS_SECRET_ACCESS_KEY: "s", AWS_SESSION_TOKEN: "x" })).toEqual({ region: "eu-west-1", auth: { kind: "sigv4", credentials: { accessKeyId: "a", secretAccessKey: "s", sessionToken: "x" } } });
    const base = { APP_URL: "http://localhost:5173", SESSION_SECRET: "x".repeat(40), INKSPOOL_MOCK_EXTERNAL: "0", ANTHROPIC_API_KEY: "sk-ant-x" } as unknown as Env;
    expect(config(base).claudeProvider).toBe("anthropic");
    expect(config(base).claudeModel).toBe("claude-opus-5-5");
    expect(claudeClientOptions(base)!.provider).toBe("anthropic");
    const bed = { ...base, CLAUDE_PROVIDER: "bedrock", AWS_REGION: "us-east-1", AWS_BEARER_TOKEN_BEDROCK: "t" } as unknown as Env;
    expect(config(bed).claudeProvider).toBe("bedrock");
    expect(config(bed).claudeModel).toBe("anthropic.claude-opus-5-5");
    expect(config({ ...bed, BEDROCK_CLAUDE_MODEL_ID: "global.anthropic.claude-opus-5-5" } as unknown as Env).claudeModel).toBe("global.anthropic.claude-opus-5-5");
    expect(claudeClientOptions(bed)).toMatchObject({ provider: "bedrock", baseURL: "https://bedrock-mantle.us-east-1.api.aws/anthropic" });
    expect(claudeClientOptions({ ...base, ANTHROPIC_API_KEY: undefined } as unknown as Env)).toBeNull();
  });

  it("receipts bill Bedrock model ids at the underlying model's rate", () => {
    for (const id of ["anthropic.claude-opus-5-5", "global.anthropic.claude-opus-5-5", "us.anthropic.claude-opus-5-5-v1:0"]) {
      expect(canonicalClaudeModel(id)).toBe("claude-opus-5-5");
      expect(claudeRate(id)).toEqual(claudeRate("claude-opus-5-5"));
    }
    expect(claudeCostMicros({ input_tokens: 1_000_000, output_tokens: 0 }, "anthropic.claude-opus-5-5")).toBe(4_000_000);
  });
});
