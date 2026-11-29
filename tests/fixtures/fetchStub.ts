export interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
  bodyBytes: number;
}

type Handler = (req: Recorded) => Response | Promise<Response>;

/** Route-table fetch stub that records every request (bodies drained, including streams). */
export function fetchStub(routes: [RegExp | string, Handler][]) {
  const calls: Recorded[] = [];
  const fn = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined)).forEach((v, k) => (headers[k] = v));
    let body: string | null = null;
    let bodyBytes = 0;
    const b = init.body ?? (input instanceof Request ? input.body : null);
    if (typeof b === "string") {
      body = b;
      bodyBytes = new TextEncoder().encode(b).length;
    } else if (b instanceof ReadableStream) {
      const reader = b.getReader();
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value as Uint8Array);
        bodyBytes += (value as Uint8Array).length;
      }
      const all = new Uint8Array(bodyBytes);
      let o = 0;
      for (const c of chunks) {
        all.set(c, o);
        o += c.length;
      }
      body = new TextDecoder().decode(all);
    } else if (b instanceof Uint8Array || b instanceof ArrayBuffer) {
      bodyBytes = b.byteLength;
      body = new TextDecoder().decode(b);
    }
    const rec = { url, method, headers, body, bodyBytes };
    calls.push(rec);
    for (const [pattern, handler] of routes) {
      const hit = typeof pattern === "string" ? url.includes(pattern) && (pattern.startsWith(method + " ") ? true : true) : pattern.test(`${method} ${url}`);
      if (hit) return handler(rec);
    }
    return new Response(`no route for ${method} ${url}`, { status: 599 });
  };
  return { fetch: fn, calls };
}

export const json = (v: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", ...headers } });

/** Build an Anthropic SSE stream body for a final message. */
export function anthropicSse(opts: { text: string; model?: string; stop_reason?: string; usage?: Record<string, unknown> }): Response {
  const model = opts.model ?? "claude-opus-5-5";
  const usage = { input_tokens: 1200, output_tokens: 3400, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...(opts.usage ?? {}) };
  const events: [string, unknown][] = [
    ["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
  ];
  for (let i = 0; i < opts.text.length; i += 400) events.push(["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: opts.text.slice(i, i + 400) } }]);
  events.push(["content_block_stop", { type: "content_block_stop", index: 0 }]);
  events.push(["message_delta", { type: "message_delta", delta: { stop_reason: opts.stop_reason ?? "end_turn", stop_sequence: null }, usage }]);
  events.push(["message_stop", { type: "message_stop" }]);
  const body = events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}
