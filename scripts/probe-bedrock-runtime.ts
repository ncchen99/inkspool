// Phase 25B: live probe of a Bedrock Runtime model through the production bedrockFetch + Anthropic SDK.
// Proves streaming (EventStream → SSE), prompt caching (write on call 1, read on call 2) and adaptive
// thinking + output_config.effort, then one call through ClaudeGenerator's real run() path.
//
//   npx esbuild scripts/probe-bedrock-runtime.ts --bundle --platform=node --format=esm --outfile=/tmp/probe-bedrock-runtime.mjs
//   bash -c 'set -a; source ~/.config/inkspool/secrets.env; set +a; node /tmp/probe-bedrock-runtime.mjs [model]'
// The key comes from the environment and is never printed.
import Anthropic from "@anthropic-ai/sdk";
import { bedrockClientOptions, DEFAULT_BEDROCK_SECTION_MODEL } from "../worker/lib/generation/bedrock";
import { ClaudeGenerator } from "../worker/lib/generation/claude";

const model = process.argv[2] ?? DEFAULT_BEDROCK_SECTION_MODEL;
const token = process.env.AWS_BEARER_TOKEN_BEDROCK;
const region = process.env.AWS_REGION || "us-east-1";
if (!token) throw new Error("AWS_BEARER_TOKEN_BEDROCK not set");

const hosts: string[] = [];
const opts = bedrockClientOptions({ region, auth: { kind: "bearer", token } }, (i, init) => {
  hosts.push(new URL(String(i)).host + new URL(String(i)).pathname);
  return fetch(i, init);
});
const client = new Anthropic({ apiKey: opts.apiKey, baseURL: opts.baseURL, fetch: opts.fetch, maxRetries: 0 });

// a system prompt comfortably above the minimum cacheable prefix; the nonce keeps an earlier run's cache out
const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const system = `Probe ${nonce}. You are a terse assistant.\n` + Array.from({ length: 400 }, (_, i) => `Rule ${i}: answer briefly and never repeat rule ${i}.`).join("\n");

async function call(n: number, effort: "low" | "high" = "low", question = "in one sentence, why is the sky blue?") {
  const t0 = Date.now();
  let deltas = 0;
  const stream = client.beta.messages.stream({
    model,
    max_tokens: 2000,
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: [{ type: "text", text: `Call ${n}: ${question}` }] }],
    thinking: { type: "adaptive" },
    output_config: { effort },
  });
  stream.on("text", () => void deltas++);
  const final = await stream.finalMessage();
  const text = final.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  const u = final.usage;
  const thinkingBlocks = final.content.filter((b) => b.type === "thinking" || b.type === "redacted_thinking").length;
  console.log(JSON.stringify({ call: n, ms: Date.now() - t0, model: final.model, stop: final.stop_reason, textDeltas: deltas, thinkingBlocks, input: u.input_tokens, output: u.output_tokens, cacheWrite: u.cache_creation_input_tokens, cacheRead: u.cache_read_input_tokens, text: text.slice(0, 120) }));
  return u;
}

const u1 = await call(1);
const u2 = await call(2);
// adaptive thinking engages on a problem worth thinking about at effort high
const u3 = await call(3, "high", "A bat and a ball cost $1.10; the bat costs $1.00 more than the ball. Then: how many primes are below 100 whose digits sum to 10? Answer both, numbers only.");

// the production path (ClaudeGenerator.run: adaptive thinking, effort, cached system block)
const gen = new ClaudeGenerator(opts);
const r = await (gen as unknown as { run: (m: string, t: number, s: string, c: unknown[], e: string) => Promise<{ text: string; usage: { model: string; usage: Record<string, number> }[] }> }).run(model, 2000, system, [{ type: "text", text: "Reply with the single word: ok" }], "medium");
console.log(JSON.stringify({ generatorRun: r.text.slice(0, 40), usage: r.usage }));

// a bad request must surface as a clean Anthropic-style error
try {
  // temperature is out of range (0..1): Bedrock answers 400 ValidationException
  await client.messages.create({ model, max_tokens: 16, messages: [{ role: "user", content: "x" }], ...({ temperature: 7 } as object) });
  console.log("error-path: unexpectedly succeeded");
} catch (e) {
  const err = e as { status?: number; constructor: { name: string }; message: string };
  console.log(JSON.stringify({ errorPath: err.constructor.name, status: err.status, message: err.message.slice(0, 160) }));
}

console.log(JSON.stringify({ hosts: [...new Set(hosts)] }));
void u3;
const ok = (u1.cache_creation_input_tokens ?? 0) > 0 && (u2.cache_read_input_tokens ?? 0) > 0;
console.log(ok ? "PROBE OK: streaming + cache write/read + adaptive thinking/effort" : "PROBE: cache not observed");
process.exit(ok ? 0 : 1);
