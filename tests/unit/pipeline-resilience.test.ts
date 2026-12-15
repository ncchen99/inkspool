import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ConfigError } from "../../worker/env";
import { GeminiBlueprintGenerator } from "../../worker/lib/generation/architect";
import { bedrockClientOptions } from "../../worker/lib/generation/bedrock";
import { ClaudeGenerator } from "../../worker/lib/generation/claude";
import { GeminiManuscriptWriter, WriterError } from "../../worker/lib/generation/hybrid";
import { GenerationError, type GenerationInput } from "../../worker/lib/generation/types";
import { decodeStepError, encodeStepError, providerDiagnostic, wrapWorkflowStepError } from "../../worker/lib/jobs/diagnostics";
import { PipelineError, userMessage } from "../../worker/lib/jobs/pipeline";
import { ProviderError } from "../../worker/lib/stt/types";

const GEO_GEMINI_BODY = JSON.stringify({
  error: {
    code: 400,
    message: "User location is not supported for the API use.",
    status: "FAILED_PRECONDITION",
  },
});

const GEO_BEDROCK_BODY = JSON.stringify({
  type: "error",
  request_id: "req_2fdigfnxznnr7v47hwmrtm4quty2ovs2shzrz766lsgzvsg7nsfa",
  error: {
    type: "invalid_request_error",
    message: "Access to Anthropic models is not allowed from unsupported countries, regions, or territories.",
  },
});

const minInput = {
  mode: "editorial",
  options: { depth: "standard", chartDensity: "balanced", language: "zh-TW", useSlides: false, attachTranscript: false, host: false, craftLevel: "crafted" },
  context: { title: "測試", speakers: "", terms: "", notes: "" },
  primary: { engine: "soniox", model: "stt-async-v6", durationMs: 60_000, segments: [{ speaker: "1", startMs: 0, endMs: 5_000, text: "大家好。" }], usage: { kind: "audio_ms", durationMs: 60_000 }, warnings: [] },
  secondary: null,
  report: { agreement: null, counts: { high: 0, medium: 0, low: 0 }, items: [], glossary: [], skippedReason: "single" },
  speakerNames: new Map(),
  slidesText: null,
  images: [],
  model: "anthropic.claude-opus-5-5",
  maxTokens: 16_000,
} as unknown as GenerationInput;

describe("regional placement & US workflow jurisdiction (job_5isxz5dfem9bu79tqvi5)", () => {
  it("pins HTTP Worker placement to aws:us-east-1 and Workflow jurisdiction to us (renamed for immutability)", () => {
    const raw = readFileSync("wrangler.jsonc", "utf8");
    const stripped = raw.replace(/^\s*\/\/.*$/gm, "");
    const cfg = JSON.parse(stripped) as {
      placement?: { region?: string };
      workflows?: { name: string; binding: string; class_name: string; jurisdiction?: string }[];
    };
    expect(cfg.placement).toEqual({ region: "aws:us-east-1" });
    expect(cfg.workflows).toEqual([
      { name: "inkspool-job-workflow-us", binding: "JOB_WORKFLOW", class_name: "JobWorkflow", jurisdiction: "us" },
    ]);
  });

  it("worker/workflow.ts invokes NonRetryableError without overriding its name", () => {
    const src = readFileSync("worker/workflow.ts", "utf8");
    expect(src).toContain("new NonRetryableError(message)");
    expect(src).not.toMatch(/new NonRetryableError\([^,)]+,/);
  });
});

describe("Workflow step error wrapping and serialization across step.do boundaries", () => {
  class FakeNonRetryableError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "NonRetryableError";
    }
  }

  it("preserves NonRetryableError.name on non-retryable 400 errors so Workflows stop retrying immediately", () => {
    const gemini400 = new ProviderError("gemini", `gemini upload start failed (400): ${GEO_GEMINI_BODY}`, 400, false);
    const wrappedStt = wrapWorkflowStepError(gemini400, (m) => new FakeNonRetryableError(m));
    expect(wrappedStt).toBeInstanceOf(FakeNonRetryableError);
    expect(wrappedStt.name).toBe("NonRetryableError");
    expect(decodeStepError(wrappedStt)).toMatchObject({ kind: "ProviderError", code: "gemini" });

    const claude400 = new GenerationError("Claude 拒絕了請求（400）：Access to Anthropic models is not allowed from unsupported countries, regions, or territories.", "api", false);
    const wrappedDesign = wrapWorkflowStepError(claude400, (m) => new FakeNonRetryableError(m));
    expect(wrappedDesign).toBeInstanceOf(FakeNonRetryableError);
    expect(wrappedDesign.name).toBe("NonRetryableError");
    expect(decodeStepError(wrappedDesign)).toMatchObject({ kind: "GenerationError", code: "api" });
  });

  it("keeps retryable errors retryable while still tagging kind/code for post-retry classification", () => {
    const retryable = new GenerationError("Claude 暫時無法連線", "api", true);
    const wrapped = wrapWorkflowStepError(retryable, (m) => new FakeNonRetryableError(m));
    expect(wrapped).not.toBeInstanceOf(FakeNonRetryableError);
    expect(wrapped.name).toBe("GenerationError");
    expect(encodeStepError(wrapped)).toBe(wrapped.message); // idempotent, never double-tagged
  });

  it("userMessage and providerDiagnostic still classify plain Errors serialized out of step.do", () => {
    const simulateRpc = (err: unknown) => {
      const w = wrapWorkflowStepError(err, (m) => new FakeNonRetryableError(m));
      // Cloudflare Workflows hands a plain Error back to runPipeline's catch block
      return new Error(w.message);
    };

    expect(userMessage(simulateRpc(new GenerationError("geo blocked", "api", false)))).toEqual({
      code: "generation_failed",
      message: "排版服務暫時出錯。這次不收費，可以再試一次。",
    });
    expect(userMessage(simulateRpc(new GenerationError("refused", "refusal", false)))).toEqual({
      code: "generation_refused",
      message: "Claude 拒絕處理這段內容。這次不收費。",
    });
    expect(userMessage(simulateRpc(new GenerationError("cut off", "truncated", false)))).toEqual({
      code: "generation_truncated",
      message: "內容太長，排版沒有完成。試試把「篇幅」調成簡要，這次不收費。",
    });
    expect(userMessage(simulateRpc(new ProviderError("soniox", "soniox 400", 400, false)))).toEqual({
      code: "soniox_failed",
      message: "轉錄服務沒有回應或無法處理這個音檔。這次不收費。",
    });
    expect(userMessage(simulateRpc(new PipelineError("mismatch", "duration_mismatch", false)))).toEqual({
      code: "duration_mismatch",
      message: "音檔實際長度和檔案標頭不符，已停止處理。這次不收費。",
    });
    expect(userMessage(simulateRpc(new ConfigError("missing key")))).toEqual({
      code: "config",
      message: "服務設定不完整，請聯絡管理員。這次不收費。",
    });

    const diag = providerDiagnostic("pipeline", "pipeline", simulateRpc(new GenerationError("Claude 拒絕了請求（400）：Access to Anthropic models is not allowed", "api", false)));
    expect(diag.name).toBe("GenerationError");
    expect(diag.message).not.toContain("[inkspool:");
    expect(diag.message).toContain("Access to Anthropic models is not allowed");
  });
});

describe("provider 400 geo-restriction diagnostics stay intact", () => {
  it("GeminiBlueprintGenerator keeps the API error message, model, and HTTP status on 400", async () => {
    const fetch400 = (async () => new Response(GEO_GEMINI_BODY, { status: 400, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const err = (await new GeminiBlueprintGenerator("AIza-test", "gemini-4-neon", fetch400).blueprint(minInput, 32_000).catch((e) => e)) as GenerationError;
    expect(err).toBeInstanceOf(GenerationError);
    expect(err).toMatchObject({ code: "api", retryable: false, model: "gemini-4-neon", status: 400 });
    expect(err.message).toContain("User location is not supported for the API use.");
    expect(providerDiagnostic("blueprint", "gemini", err)).toMatchObject({ model: "gemini-4-neon", status: 400 });
  });

  it("GeminiManuscriptWriter keeps the API error message on 400", async () => {
    const fetch400 = (async () => new Response(GEO_GEMINI_BODY, { status: 400, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const err = (await new GeminiManuscriptWriter("AIza-test", "gemini-4-neon", fetch400, 1000, []).write(minInput, 8_000).catch((e) => e)) as WriterError;
    expect(err).toBeInstanceOf(WriterError);
    expect(err).toMatchObject({ retryable: false, model: "gemini-4-neon", status: 400 });
    expect(err.message).toContain("User location is not supported for the API use.");
  });

  it("ClaudeGenerator extracts Anthropic/Bedrock error.message without truncating after request_id", async () => {
    const baseFetch = (async () => new Response(GEO_BEDROCK_BODY, { status: 400, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const gen = new ClaudeGenerator(bedrockClientOptions({ region: "us-east-1", auth: { kind: "bearer", token: "bedrock-token" } }, baseFetch));
    const err = (await gen.editorial(minInput).catch((e) => e)) as GenerationError;
    expect(err).toBeInstanceOf(GenerationError);
    expect(err).toMatchObject({ code: "api", retryable: false, model: "anthropic.claude-opus-5-5", status: 400 });
    expect(err.message).toContain("Access to Anthropic models is not allowed from unsupported countries, regions, or territories.");
  });
});
