import { DEFAULT_BEDROCK_CLAUDE_MODEL, DEFAULT_BEDROCK_SECTION_MODEL, type BedrockConfig } from "./lib/generation/bedrock";
import type { SecondaryEngine } from "../shared/pricing";
import { DEFAULT_RATES, GEMINI_BLUEPRINT, geminiRate, PRO_WRITER_MODELS, isClaudeModel, isGeminiModel, type BlueprintProvider, WRITER_MODELS, ratesFromEnv, type PaymentProvider, type Rates, type WriterEngine } from "../shared/pricing";
import { MOCK_NEWEBPAY_KEYS, NEWEBPAY_GATEWAY, type NewebpayEnv, type NewebpayKeys, type NewebpayMethods } from "./lib/billing/newebpay";

/** Bindings + vars + secrets. Secrets are optional at the type level; `config()` enforces them. */
export interface Env {
  DB: D1Database;
  STORAGE: R2Bucket;
  SHORTLINKS: KVNamespace;
  ASSETS?: Fetcher;
  JOB_WORKFLOW?: Workflow;
  RL_API?: RateLimit;
  RL_IP?: RateLimit;
  RL_AUTH?: RateLimit;
  RL_UPLOAD?: RateLimit;
  RL_SHARE?: RateLimit;
  EMAIL?: { send(message: unknown): Promise<unknown> };

  APP_URL: string;
  INKSPOOL_MOCK_EXTERNAL?: string;
  /** must be "1" to allow mock mode on a non-localhost https APP_URL (preview deployments only) */
  INKSPOOL_ALLOW_MOCK_ON_PUBLIC?: string;
  SECONDARY_STT?: string;
  CLAUDE_MODEL?: string;
  GEMINI_MODEL?: string;
  DEEPGRAM_MODEL?: string;
  SONIOX_MODEL?: string;
  USD_TWD_RATE?: string;
  EMAIL_FROM?: string;

  SESSION_SECRET?: string;
  SONIOX_API_KEY?: string;
  GEMINI_API_KEY?: string;
  /** "0" disables the Gemini manuscript stage (Claude-only generation) */
  HYBRID_WRITER?: string;
  HYBRID_ARCHITECT?: string;
  /** Phase 24B kill switch: "0" forces the single-pass design path (instant rollback); default on */
  HARNESS_SECTIONED?: string;
  PRO_WRITER_MODEL?: string;
  /** comma-separated extra sign-in email domains (e.g. a company domain) */
  EMAIL_ALLOWLIST_EXTRA?: string;
  /** "newebpay" (default) or "stripe" */
  PAYMENT_PROVIDER?: string;
  NEWEBPAY_MERCHANT_ID?: string;
  NEWEBPAY_HASH_KEY?: string;
  NEWEBPAY_HASH_IV?: string;
  /** "sandbox" (default) or "production" */
  NEWEBPAY_ENV?: string;
  NEWEBPAY_ENABLE_CREDIT?: string;
  NEWEBPAY_ENABLE_APPLEPAY?: string;
  NEWEBPAY_ENABLE_GOOGLEPAY?: string;
  NEWEBPAY_ENABLE_SAMSUNGPAY?: string;
  NEWEBPAY_ENABLE_TAIWANPAY?: string;
  NEWEBPAY_ENABLE_LINEPAY?: string;
  NEWEBPAY_ENABLE_ATM?: string;
  /** model for the manuscript stage (default GEMINI_MODEL) */
  WRITER_MODEL?: string;
  /** Phase 26: "gemini" (default) or "claude" — who writes the prose manuscript */
  WRITER_PROVIDER?: string;
  /** Phase 26: the Claude writer's model (default: the section model, Sonnet 5.5; Bedrock ids work too) */
  CLAUDE_WRITER_MODEL?: string;
  /** Phase 26: design system + crafted single pass (default: CLAUDE_MODEL / BEDROCK_CLAUDE_MODEL_ID, Opus) */
  DESIGN_MODEL?: string;
  DEEPGRAM_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  /** Phase 18: "bedrock" routes every Claude call through Amazon Bedrock (bedrock-mantle); default "anthropic" */
  CLAUDE_PROVIDER?: string;
  AWS_REGION?: string;
  /** Bedrock API key (preferred when set) … */
  AWS_BEARER_TOKEN_BEDROCK?: string;
  /** … otherwise SigV4 with these */
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  AWS_SESSION_TOKEN?: string;
  /** default anthropic.claude-opus-5-5 (design system, crafted single pass, editor) */
  BEDROCK_CLAUDE_MODEL_ID?: string;
  /** Phase 25: default anthropic.claude-sonnet-5 (section renders, repairs, clean single pass, blueprint fallback) */
  BEDROCK_SECTION_MODEL_ID?: string;
  /** Phase 25: section model on the direct Anthropic API (default claude-sonnet-5-5) */
  SECTION_MODEL?: string;
  /** Phase 25: "gemini" (Option B default) or "claude" (instant rollback to the Opus blueprint) */
  BLUEPRINT_PROVIDER?: string;
  /**
   * Phase 25: Gemini blueprint model (default gemini-4-neon). Phase 26: a Claude id here (e.g.
   * global.anthropic.claude-sonnet-5-5) runs the blueprint on that Claude model instead.
   */
  BLUEPRINT_MODEL?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_PUBLISHABLE_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  RESEND_API_KEY?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_S3_ENDPOINT?: string;

  /** test-only: D1 migrations injected by the vitest pool */
  TEST_MIGRATIONS?: unknown;
}

export interface Config {
  mock: boolean;
  appUrl: URL;
  /** true when served over plain http on localhost (cookies cannot be Secure / __Host-) */
  insecureLocal: boolean;
  sessionSecret: string;
  secondary: SecondaryEngine;
  /** stage-1 manuscript writer for the two-stage pipeline; "none" = Claude-only */
  writer: WriterEngine;
  /** preferred full-tier Flash model for expanding a blueprint */
  writerModel: string;
  /** preferred Gemini Pro model for writing a whole article from scratch */
  proWriterModel: string;
  /** Claude architect stage (blueprint) on; HYBRID_ARCHITECT=0 turns it off (Pro writes from scratch) */
  architect: boolean;
  /** Phase 24B adaptive sectioned harness (HARNESS_SECTIONED=0 → single pass for every job) */
  sectioned: boolean;
  /** Opus: the design system, the crafted single pass, the transcript index and the editor */
  claudeModel: string;
  /** Phase 26: the design system and the crafted single pass (DESIGN_MODEL, default claudeModel) */
  designModel: string;
  /** Phase 26: the prose writer's Claude model when writer is "claude" */
  claudeWriterModel: string;
  /** Phase 25 Sonnet: section renders and repairs, the clean single pass, the Gemini blueprint's fallback */
  sectionModel: string;
  /** Phase 25: "gemini" needs GEMINI_API_KEY (or mock mode); otherwise the blueprint runs on Claude */
  blueprintProvider: BlueprintProvider;
  /** the blueprint's model: the Gemini id, or the Claude id (Opus on "claude", Sonnet when Gemini is unavailable) */
  blueprintModel: string;
  /** which API serves Claude; "bedrock" only when CLAUDE_PROVIDER=bedrock and AWS region + credentials are set */
  claudeProvider: "anthropic" | "bedrock";
  bedrock: BedrockConfig | null;
  geminiModel: string;
  deepgramModel: string;
  sonioxModel: string;
  usdTwdRate: number;
  rates: Rates;
  emailFrom: string;
  /** true when the active payment provider can take money (named for the original Stripe flag) */
  stripeEnabled: boolean;
  paymentProvider: PaymentProvider;
  newebpay: { keys: NewebpayKeys; env: NewebpayEnv; gatewayUrl: string; methods: NewebpayMethods } | null;
  googleEnabled: boolean;
}

/**
 * Bedrock when explicitly chosen and fully configured; otherwise the direct Anthropic API stays the
 * default (a half-configured Bedrock never silently breaks generation).
 */
export function bedrockConfig(env: Pick<Env, "CLAUDE_PROVIDER" | "AWS_REGION" | "AWS_BEARER_TOKEN_BEDROCK" | "AWS_ACCESS_KEY_ID" | "AWS_SECRET_ACCESS_KEY" | "AWS_SESSION_TOKEN">): BedrockConfig | null {
  if ((env.CLAUDE_PROVIDER ?? "").trim().toLowerCase() !== "bedrock") return null;
  const region = (env.AWS_REGION ?? "").trim();
  if (!region) return null;
  if (env.AWS_BEARER_TOKEN_BEDROCK) return { region, auth: { kind: "bearer", token: env.AWS_BEARER_TOKEN_BEDROCK } };
  if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY)
    return { region, auth: { kind: "sigv4", credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}) } } };
  return null;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const DEV_SECRET = "inkspool-local-mock-secret-not-for-production-0001";
const cache = new WeakMap<object, Config>();

export function config(env: Env): Config {
  const hit = cache.get(env);
  if (hit) return hit;
  const mock = env.INKSPOOL_MOCK_EXTERNAL === "1" || env.INKSPOOL_MOCK_EXTERNAL === "true";
  let appUrl: URL;
  try {
    appUrl = new URL(env.APP_URL || "http://localhost:5173");
  } catch {
    throw new ConfigError("APP_URL is not a valid URL");
  }
  const insecureLocal = appUrl.protocol === "http:" && (appUrl.hostname === "localhost" || appUrl.hostname === "127.0.0.1");
  if (appUrl.protocol !== "https:" && !insecureLocal) throw new ConfigError("APP_URL must be https outside localhost");
  // Mock mode fakes payments (/dev/checkout). Never let it run on a public URL by accident.
  if (mock && !insecureLocal && env.INKSPOOL_ALLOW_MOCK_ON_PUBLIC !== "1") throw new ConfigError("INKSPOOL_MOCK_EXTERNAL=1 is refused on a public APP_URL");
  let sessionSecret = env.SESSION_SECRET ?? "";
  if (sessionSecret.length < 32) {
    if (mock || insecureLocal) sessionSecret = DEV_SECRET;
    else throw new ConfigError("SESSION_SECRET must be set (32+ characters)");
  }
  const requested = (env.SECONDARY_STT ?? "gemini").toLowerCase();
  let secondary: SecondaryEngine = requested === "deepgram" ? "deepgram" : requested === "none" ? "none" : "gemini";
  // Graceful fallback: no key → Soniox-only (and never priced).
  if (!mock && secondary === "gemini" && !env.GEMINI_API_KEY) secondary = env.DEEPGRAM_API_KEY ? "deepgram" : "none";
  if (!mock && secondary === "deepgram" && !env.DEEPGRAM_API_KEY) secondary = env.GEMINI_API_KEY ? "gemini" : "none";
  const rate = Number(env.USD_TWD_RATE ?? "32");
  // Cross-check STT. Flash-Lite cannot find a time range inside a long file (it re-transcribed the opening
  // minutes for every window and stamped them with the window's time), so the default is 4 Hydrogen.
  const sttModel = env.GEMINI_MODEL || "gemini-4-hydrogen";
  const sttRate = geminiRate(sttModel);
  const paymentProvider: PaymentProvider = (env.PAYMENT_PROVIDER ?? "newebpay").toLowerCase() === "stripe" ? "stripe" : "newebpay";
  const nwpEnv: NewebpayEnv = env.NEWEBPAY_ENV === "production" ? "production" : "sandbox";
  const nwpKeys: NewebpayKeys | null = env.NEWEBPAY_MERCHANT_ID && env.NEWEBPAY_HASH_KEY && env.NEWEBPAY_HASH_IV ? { merchantId: env.NEWEBPAY_MERCHANT_ID, hashKey: env.NEWEBPAY_HASH_KEY, hashIv: env.NEWEBPAY_HASH_IV } : mock ? MOCK_NEWEBPAY_KEYS : null;
  const newebpay = nwpKeys
    ? {
        keys: nwpKeys,
        env: nwpEnv,
        // mock mode posts the MPG form to a local page that signs a real notify
        gatewayUrl: mock && !env.NEWEBPAY_MERCHANT_ID ? new URL("/dev/newebpay/mpg", appUrl).toString() : NEWEBPAY_GATEWAY[nwpEnv],
        // only methods enabled on the approved store; card is on unless explicitly turned off
        methods: {
          credit: env.NEWEBPAY_ENABLE_CREDIT !== "0",
          applePay: env.NEWEBPAY_ENABLE_APPLEPAY === "1",
          googlePay: env.NEWEBPAY_ENABLE_GOOGLEPAY === "1",
          samsungPay: env.NEWEBPAY_ENABLE_SAMSUNGPAY === "1",
          taiwanPay: env.NEWEBPAY_ENABLE_TAIWANPAY === "1",
          linePay: env.NEWEBPAY_ENABLE_LINEPAY === "1",
          atm: env.NEWEBPAY_ENABLE_ATM === "1",
        } satisfies NewebpayMethods,
      }
    : null;
  const bedrock = bedrockConfig(env);
  const claudeModel = bedrock ? env.BEDROCK_CLAUDE_MODEL_ID || DEFAULT_BEDROCK_CLAUDE_MODEL : env.CLAUDE_MODEL || "claude-opus-5-5";
  const sectionModel = bedrock ? env.BEDROCK_SECTION_MODEL_ID || DEFAULT_BEDROCK_SECTION_MODEL : env.SECTION_MODEL || "claude-sonnet-5-5";
  // Phase 26: a Claude id in BLUEPRINT_MODEL means the Claude blueprint, whatever BLUEPRINT_PROVIDER says
  const bpOverride = (env.BLUEPRINT_MODEL ?? "").trim();
  const wantsGemini = (env.BLUEPRINT_PROVIDER ?? "gemini").trim().toLowerCase() !== "claude" && !isClaudeModel(bpOverride);
  const blueprintProvider: BlueprintProvider = wantsGemini && (mock || !!env.GEMINI_API_KEY) ? "gemini" : "claude";
  const writerProvider = (env.WRITER_PROVIDER ?? "gemini").trim().toLowerCase();
  const writer: WriterEngine = env.HYBRID_WRITER === "0" ? "none" : writerProvider === "claude" ? "claude" : mock || !!env.GEMINI_API_KEY ? "gemini" : "none";
  const cfg: Config = {
    mock,
    appUrl,
    insecureLocal,
    sessionSecret,
    secondary,
    writer,
    writerModel: env.WRITER_MODEL || WRITER_MODELS[0],
    proWriterModel: env.PRO_WRITER_MODEL || PRO_WRITER_MODELS[0],
    architect: env.HYBRID_ARCHITECT !== "0",
    sectioned: env.HARNESS_SECTIONED !== "0",
    claudeModel,
    designModel: env.DESIGN_MODEL?.trim() || claudeModel,
    claudeWriterModel: env.CLAUDE_WRITER_MODEL?.trim() || sectionModel,
    sectionModel,
    blueprintProvider,
    // no Gemini key: Sonnet stands in (Option B); BLUEPRINT_PROVIDER=claude restores the Opus blueprint;
    // Phase 26: BLUEPRINT_MODEL picks the model on either provider (an id of the other provider is ignored)
    blueprintModel:
      blueprintProvider === "gemini"
        ? (isGeminiModel(bpOverride) ? bpOverride : GEMINI_BLUEPRINT.model)
        : isClaudeModel(bpOverride)
          ? bpOverride
          : wantsGemini
            ? sectionModel
            : claudeModel,
    claudeProvider: bedrock ? "bedrock" : "anthropic",
    bedrock,
    geminiModel: sttModel,
    deepgramModel: env.DEEPGRAM_MODEL || "nova-3",
    sonioxModel: env.SONIOX_MODEL || "stt-async-v6",
    usdTwdRate: Number.isFinite(rate) && rate > 0 ? rate : 32,
    // the cross-check is billed at its own model's rates
    rates: { ...DEFAULT_RATES, ...ratesFromEnv(env as unknown as Record<string, unknown>), geminiAudioPerToken: sttRate.audio, geminiTextPerToken: sttRate.input, geminiOutputPerToken: sttRate.output },
    emailFrom: env.EMAIL_FROM || "Inkspool <noreply@inkspool.app>",
    stripeEnabled: mock || (paymentProvider === "newebpay" ? !!newebpay : !!(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET)),
    paymentProvider,
    newebpay,
    googleEnabled: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
  };
  cache.set(env, cfg);
  return cfg;
}
