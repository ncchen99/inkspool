// Render an Inkspool record locally with the production pipeline modules (real providers):
//   Soniox (primary) + Gemini (secondary) → cross-check → Claude blueprint → Gemini prose → Claude design → standalone HTML.
// Used for the landing-page sample (from a synthetic transcript) and the Phase 10 A/B benchmark.
//
//   npx esbuild scripts/render-record.ts --bundle --platform=node --format=esm --outfile=/tmp/render-record.mjs
//   bash -c 'set -a; source ~/.config/soniox/env; source ~/.config/inkspool/secrets.env; set +a; node /tmp/render-record.mjs --audio a.m4a --out benchmarks/x'
//   … --transcript sample-transcript.json --out /tmp/sample      (skip STT)
//   … --no-writer                                                  (Claude-only, for comparison)
//   … --photos <dir>   event photos (*.jpg|*.png|*.webp, already resized); label = file name, or
//                      <dir>/labels.json {"file.jpg": "說明"}
//   … --notes "…" --terms "a,b,c"                                  (same as the Studio's 活動資訊)
// Keys are read from the environment only and never printed. Outputs stay in --out (keep it gitignored).
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SonioxProvider } from "../worker/lib/stt/soniox";
import { GeminiProvider } from "../worker/lib/stt/gemini";
import { reconcile } from "../worker/lib/crossref/reconcile";
import { GeminiManuscriptWriter } from "../worker/lib/generation/hybrid";
import { ClaudeGenerator } from "../worker/lib/generation/claude";
import { sanitizeHtml } from "../worker/lib/generation/sanitize";
import { appendToArticle, transcriptDetails } from "../worker/lib/generation/transcriptHtml";
import { buildStandaloneHtml } from "../worker/lib/generation/standalone";
import { assignBlockIds } from "../worker/lib/editor/blocks";
import { blueprintTokens, finalize, maxTokensFor, writerChain, writerTokens, type ActualUsage } from "../shared/pricing";
import { DEFAULT_JOB_OPTIONS, type JobOptions } from "../shared/types";
import type { AudioSource, Transcript, TranscribeOptions } from "../worker/lib/stt/types";
import type { GenerationImage, GenerationInput } from "../worker/lib/generation/types";

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = arg("out") ?? "/tmp/inkspool-render";
const title = arg("title") ?? "";
const noWriter = args.includes("--no-writer");
const craft = (arg("craft") as JobOptions["craftLevel"]) ?? "crafted";
mkdirSync(out, { recursive: true });
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};
const log = (m: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

async function stt(provider: SonioxProvider | GeminiProvider, src: AudioSource, opts: TranscribeOptions): Promise<Transcript> {
  const h = await provider.submit(src, opts);
  for (;;) {
    const r = await provider.poll(h);
    if (r.state === "ready") break;
    if (r.state === "error") throw new Error(`${provider.engine}: ${r.message}`);
    await new Promise((res) => setTimeout(res, 4000));
  }
  const t = await provider.collect(h, src, opts);
  await provider.cleanup(h).catch(() => undefined);
  return t;
}

const opts: TranscribeOptions = { languageHints: ["zh", "en"], terms: [], speakers: [], topic: title };
let primary: Transcript;
let secondary: Transcript | null = null;
const audio = arg("audio");
if (audio) {
  const bytes = readFileSync(audio);
  const ext = path.extname(audio).toLowerCase();
  const mime = ext === ".m4a" || ext === ".mp4" ? "audio/mp4" : ext === ".mp3" ? "audio/mpeg" : ext === ".wav" ? "audio/wav" : "audio/ogg";
  const src: AudioSource = { uploadId: "local", filename: path.basename(audio), mimeType: mime, sizeBytes: statSync(audio).size, durationMs: null, open: async () => new Response(bytes).body! };
  log(`STT: Soniox + Gemini on ${(bytes.length / 1e6).toFixed(1)} MB`);
  [primary, secondary] = await Promise.all([
    stt(new SonioxProvider(need("SONIOX_API_KEY")), src, opts),
    stt(new GeminiProvider(need("GEMINI_API_KEY"), process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"), src, opts).catch((e) => {
      log(`secondary failed: ${String(e).slice(0, 120)}`);
      return null;
    }),
  ]);
} else {
  const file = arg("transcript");
  if (!file) throw new Error("pass --audio <file> or --transcript <json>");
  // either a bare Transcript or a previous run's transcript.json ({ primary, secondary })
  const t = JSON.parse(readFileSync(file, "utf8")) as Transcript | { primary: Transcript; secondary: Transcript | null };
  if ("primary" in t) {
    primary = t.primary;
    secondary = t.secondary;
  } else primary = t;
}
log(`primary: ${(primary.durationMs / 60000).toFixed(1)} min, ${primary.segments.length} turns`);
writeFileSync(path.join(out, "transcript.json"), JSON.stringify({ primary, secondary }, null, 1));
const names = new Map<string, string>();
const report = reconcile(primary, secondary, { terms: [], speakerNames: names });
writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 1));
log(`cross-check: agreement ${report.agreement != null ? (report.agreement * 100).toFixed(1) + "%" : "n/a"}, high ${report.counts.high}`);

const options: JobOptions = { ...DEFAULT_JOB_OPTIONS, craftLevel: craft, ...(arg("language") ? { language: arg("language") as JobOptions["language"] } : {}) };
const images: GenerationImage[] = [];
const assets: Record<string, string> = {};
const photoDir = arg("photos");
if (photoDir) {
  let labels: Record<string, string> = {};
  try {
    labels = JSON.parse(readFileSync(path.join(photoDir, "labels.json"), "utf8")) as Record<string, string>;
  } catch {
    /* optional */
  }
  const files = readdirSync(photoDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
  files.forEach((f, i) => {
    const ext = path.extname(f).toLowerCase();
    const mime = (ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg") as GenerationImage["mime"];
    const base64 = readFileSync(path.join(photoDir, f)).toString("base64");
    const id = `photo${i + 1}`;
    images.push({ id, kind: "photo", label: labels[f] ?? f, mime, base64 });
    assets[id] = `data:${mime};base64,${base64}`;
  });
  log(`photos: ${images.length}`);
}
const input: GenerationInput = {
  mode: "editorial",
  options,
  context: { title, speakers: arg("speakers") ?? "", terms: arg("terms") ?? "", notes: arg("notes") ?? "", eventDate: arg("date") },
  primary,
  secondary,
  report,
  speakerNames: names,
  slidesText: null,
  images,
  model: process.env.CLAUDE_MODEL || "claude-opus-5-5",
  maxTokens: maxTokensFor("editorial", options.depth, options.chartDensity, craft, primary.durationMs / 60_000),
};

const actual: ActualUsage = { sonioxDurationsMs: [primary.durationMs], hosted: false };
if (secondary?.usage.kind === "gemini") actual.gemini = { audioTokens: secondary.usage.audioTokens, textTokens: secondary.usage.textTokens, outputTokens: secondary.usage.outputTokens };
const claudeGen = new ClaudeGenerator(need("ANTHROPIC_API_KEY"));
if (!noWriter) {
  const q = { audioDurationsMs: [primary.durationMs], mode: "editorial" as const, byoai: false, depth: options.depth, chartDensity: options.chartDensity, useSlides: false, slidePages: 0, slideImages: 0, photoCount: images.length, secondary: (secondary ? "gemini" : "none") as "gemini" | "none", host: false };
  const minutes = primary.durationMs / 60000;
  log("stage 1: Claude architect blueprint");
  const b = await claudeGen.blueprint(input, blueprintTokens(q, minutes).outMax);
  input.blueprint = b.text;
  actual.architect = b.usage.map((u) => ({ model: u.model, usage: u.usage }));
  writeFileSync(path.join(out, "blueprint.md"), b.text);
  log("stage 2: Gemini prose (full-tier Flash, never Lite)");
  const m = await new GeminiManuscriptWriter(need("GEMINI_API_KEY"), writerChain(process.env.WRITER_MODEL, "expand", craft)).write(input, writerTokens(q, minutes).outMax);
  input.manuscript = m.text;
  actual.writer = m.usage;
  writeFileSync(path.join(out, "manuscript.md"), m.text);
  log(`  writer: ${m.usage.model}`);
}
log(`stage ${noWriter ? "1" : "3"}: Claude ${noWriter ? "writing + design" : "design"}`);
const gen = await claudeGen.editorial(input);
actual.claude = gen.usage.map((u) => ({ model: u.model, usage: u.usage }));
// raw Claude output, so sanitizer / CSS changes can be re-applied without paying for generation again
writeFileSync(path.join(out, "raw.json"), JSON.stringify({ meta: gen.meta, style: gen.style, article: gen.article }, null, 1));
let article = sanitizeHtml(gen.article);
if (options.attachTranscript && !args.includes("--no-transcript")) article = appendToArticle(article, transcriptDetails(primary.segments, names, report, "zh-Hant"));
article = assignBlockIds(article);
const html = buildStandaloneHtml({ title: gen.meta.title, description: gen.meta.ogDescription || gen.meta.summary, lang: "zh-Hant", articleHtml: article, extraCss: gen.style, assets, publishedDate: input.context.eventDate ?? null });
writeFileSync(path.join(out, "record.html"), html);
const receipt = finalize(actual, 50_000_000);
writeFileSync(path.join(out, "cost.json"), JSON.stringify({ meta: gen.meta, receipt }, null, 1));
log(`done: "${gen.meta.title}" · US$${(receipt.subtotalMicros / 1e6).toFixed(4)} · ${out}/record.html`);
