// Phase 24D: real-provider benchmark of the sectioned harness on an existing transcript.
// Phase 26: providers are picked by the Worker's config(env) (wrangler.jsonc vars + environment), so the
// same script measures production routing or the all-Claude switch (WRITER_PROVIDER, BLUEPRINT_MODEL, DESIGN_MODEL).
// Runs the production modules step by step (no D1/R2): blueprint → verify-entities → plan →
// write-sections (Gemini) → design-system (Claude) → render-sections (warm-then-fan-out, cached
// prefix) → per-section QA → ≤ 2 repairs → standalone HTML, timing every step and keeping every
// model usage. Each step is checkpointed in --out/steps/, so a re-run resumes instead of paying again.
//
//   npx esbuild scripts/bench-harness.ts --bundle --platform=node --format=esm --outfile=/tmp/bench-harness.mjs
//   bash -c 'set -a; source ~/.config/inkspool/secrets.env; set +a; node /tmp/bench-harness.mjs \
//     --transcript benchmarks/2026-12-01-naval-demo/transcript.json --photos /tmp/inkspool-naval-demo/photos \
//     --out benchmarks/2026-12-04-harness-24d'
//   … --gemini-smoke <audio>   only: 2-chunk resumable upload to the Gemini Files API, then delete it
// Keys come from the environment and are never printed. Outputs stay in --out (keep it gitignored).
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { reconcile } from "../worker/lib/crossref/reconcile";
import type { ClaudeGenerator } from "../worker/lib/generation/claude";
import { addWriterUsage } from "../worker/lib/generation/hybrid";
import { architect, generator, manuscriptWriter } from "../worker/lib/providers";
import { config, type Env } from "../worker/env";
import { parseUncertainEntities, spellingBlock, verifyEntities } from "../worker/lib/generation/verifyEntities";
import { normalizeChapterClocks } from "../worker/lib/generation/blueprint";
import { designSystemBlueprint, planSections, sectionBlueprint, sectionWriterNote, sliceReport, sliceTranscript } from "../worker/lib/generation/plan";
import { sharedSectionBlock, type DesignSystemOutput } from "../worker/lib/generation/sections";
import { qaSections, repairTargets, sectionTask, type SectionRender } from "../worker/lib/generation/harness";
import { sanitizeHtml } from "../worker/lib/generation/sanitize";
import { appendToArticle, transcriptDetails } from "../worker/lib/generation/transcriptHtml";
import { buildStandaloneHtml } from "../worker/lib/generation/standalone";
import { assignBlockIds } from "../worker/lib/editor/blocks";
import { compactLines } from "../worker/lib/stt/segments";
import { GeminiProvider, GEMINI_UPLOAD_CHUNK } from "../worker/lib/stt/gemini";
import {
  blueprintTokens,
  designModels,
  DESIGN_SYSTEM_MAX_TOKENS,
  finalize,
  maxTokensFor,
  planGeneration,
  quote,
  SECTION_CONCURRENCY,
  SECTION_REPAIR_CAP,
  sectionWriterMaxTokens,
  usesProWriter,
  writerTokens,
  type ActualUsage,
  type QuoteInput,
} from "../shared/pricing";
import { DEFAULT_JOB_OPTIONS, type JobOptions } from "../shared/types";
import type { Transcript } from "../worker/lib/stt/types";
import type { GenerationImage, GenerationInput, ModelUsage } from "../worker/lib/generation/types";
import type { WriterUsage } from "../worker/lib/generation/hybrid";

const args = process.argv.slice(2);
const arg = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${m}`);

/* ---------- Gemini chunked upload smoke ---------- */
const smoke = arg("gemini-smoke");
if (smoke) {
  const size = statSync(smoke).size;
  const bytes = readFileSync(smoke);
  const gp = new GeminiProvider(need("GEMINI_API_KEY"));
  log(`gemini smoke: ${(size / 1048576).toFixed(1)} MiB → ${Math.ceil(size / GEMINI_UPLOAD_CHUNK)} chunk(s) of ≤ ${GEMINI_UPLOAD_CHUNK / 1048576} MiB`);
  const s0 = Date.now();
  const h = await gp.submit({ uploadId: "bench24d", filename: path.basename(smoke), mimeType: "audio/mp4", sizeBytes: size, durationMs: null, open: async () => new Response(bytes).body! });
  const uploadMs = Date.now() - s0;
  let state = "pending";
  for (let i = 0; i < 30 && state === "pending"; i++) {
    const r = await gp.poll(h);
    state = r.state;
    if (state === "pending") await new Promise((res) => setTimeout(res, 2000));
  }
  await gp.cleanup(h);
  const after = await fetch(`https://generativelanguage.googleapis.com/v1beta/${h.id}`, { headers: { "x-goog-api-key": need("GEMINI_API_KEY") } });
  const result = { sizeBytes: size, chunks: Math.ceil(size / GEMINI_UPLOAD_CHUNK), uploadMs, fileState: state, deleted: after.status === 404 || after.status === 403, statusAfterDelete: after.status };
  log(`gemini smoke: ${JSON.stringify(result)}`);
  const out = arg("out");
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(path.join(out, "gemini-smoke.json"), JSON.stringify(result, null, 1));
  }
  process.exit(0);
}

/* ---------- harness benchmark ---------- */
const out = arg("out")!;
mkdirSync(path.join(out, "steps"), { recursive: true });
const timings: { step: string; ms: number; cached: boolean }[] = [];
async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const file = path.join(out, "steps", `${name}.json`);
  if (existsSync(file)) {
    timings.push({ step: name, ms: 0, cached: true });
    log(`${name}: checkpoint`);
    return JSON.parse(readFileSync(file, "utf8")) as T;
  }
  const s = Date.now();
  log(`${name} …`);
  const v = await fn();
  const ms = Date.now() - s;
  writeFileSync(file, JSON.stringify(v, null, 1));
  timings.push({ step: name, ms, cached: false });
  log(`${name}: ${(ms / 1000).toFixed(1)} s`);
  return v;
}
async function boundedAll<T>(items: T[], limit: number, fn: (x: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!);
  }));
}

// Phase 26: providers come from the Worker's own config(env): wrangler.jsonc vars, then the process
// environment on top (keys, and WRITER_PROVIDER / BLUEPRINT_MODEL / DESIGN_MODEL for the all-Claude run).
// APP_URL is localhost so no SESSION_SECRET is needed; nothing here touches D1, R2 or payments.
const wranglerVars = JSON.parse(readFileSync("wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, "")).vars as Record<string, string>;
const env = { ...wranglerVars, ...process.env, APP_URL: "http://localhost:5173", INKSPOOL_MOCK_EXTERNAL: "0" } as unknown as Env;
const cfg = config(env);
const tr = JSON.parse(readFileSync(arg("transcript")!, "utf8")) as { primary: Transcript; secondary: Transcript | null };
const { primary, secondary } = tr;
const names = new Map<string, string>();
const report = reconcile(primary, secondary, { terms: [], speakerNames: names });
const craft = (arg("craft") as JobOptions["craftLevel"]) ?? "crafted";
const options: JobOptions = { ...DEFAULT_JOB_OPTIONS, craftLevel: craft };
const minutes = primary.durationMs / 60_000;
const endMs = Math.max(primary.durationMs, ...primary.segments.map((x) => x.endMs));
log(`transcript: ${minutes.toFixed(1)} min, ${primary.segments.length} turns; secondary ${secondary ? "yes" : "no"}; high ${report.counts.high}`);

const images: GenerationImage[] = [];
const assets: Record<string, string> = {};
const photoDir = arg("photos");
if (photoDir) {
  const labels = existsSync(path.join(photoDir, "labels.json")) ? (JSON.parse(readFileSync(path.join(photoDir, "labels.json"), "utf8")) as Record<string, string>) : {};
  readdirSync(photoDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort().forEach((f, i) => {
    const mime = (/\.png$/i.test(f) ? "image/png" : /\.webp$/i.test(f) ? "image/webp" : "image/jpeg") as GenerationImage["mime"];
    const base64 = readFileSync(path.join(photoDir, f)).toString("base64");
    images.push({ id: `p${i + 1}`, kind: "photo", label: labels[f] ?? f, mime, base64 });
    assets[`p${i + 1}`] = `data:${mime};base64,${base64}`;
  });
}
const photos = images.map((i) => ({ id: i.id, label: i.label }));

// priced exactly as worker/routes/jobs.ts computeQuote
const q: QuoteInput = { audioDurationsMs: [primary.durationMs], mode: "editorial", byoai: false, depth: options.depth, chartDensity: options.chartDensity, useSlides: false, slidePages: 0, slideImages: 0, photoCount: images.length, secondary: secondary ? "gemini" : "none", host: false, model: cfg.claudeModel, sectionModel: cfg.sectionModel, blueprintProvider: cfg.blueprintProvider, blueprintModel: cfg.blueprintModel, craftLevel: craft, writer: cfg.writer, architect: true, sectioned: true, writerModel: usesProWriter("expand", craft) ? cfg.proWriterModel : cfg.writerModel, claudeWriterModel: cfg.claudeWriterModel, designModel: cfg.designModel };
const dm = designModels({ model: cfg.claudeModel, sectionModel: cfg.sectionModel, designModel: cfg.designModel, craftLevel: craft });
log(`routing: blueprint ${cfg.blueprintProvider}/${cfg.blueprintModel} · writer ${cfg.writer}/${cfg.writer === "claude" ? cfg.claudeWriterModel : q.writerModel} · design system ${dm.designSystem} · sections ${dm.section} · claude via ${env.CLAUDE_PROVIDER}`);
const qt = quote(q);
const plan0 = planGeneration({ mode: "editorial", depth: options.depth, chartDensity: options.chartDensity, craftLevel: craft, minutes, writer: cfg.writer, byoai: false });
log(`plan: ${plan0.path} (${plan0.sections} sections est., design ${plan0.designOutputEstimate} tok); quote est US$${(qt.estimateMicros / 1e6).toFixed(2)} cap US$${(qt.capMicros / 1e6).toFixed(2)}`);

const input: GenerationInput = {
  mode: "editorial",
  options,
  context: { title: arg("title") ?? "", speakers: arg("speakers") ?? "", terms: arg("terms") ?? "", notes: arg("notes") ?? "" },
  primary,
  secondary,
  report,
  speakerNames: names,
  slidesText: null,
  images: [],
  model: dm.section,
  maxTokens: maxTokensFor("editorial", options.depth, options.chartDensity, craft, minutes),
};
const claude = generator(env) as ClaudeGenerator;
const blueprinter = architect(env, (stage, err) => log(`  blueprint fallback (${stage}): ${String(err).slice(0, 160)}`));
const total0 = Date.now();

// 1. blueprint (single call at 68 min: below the 24C window threshold)
const bp = await step("blueprint", async () => blueprinter.blueprint({ ...input, images }, blueprintTokens(q, minutes).outMax));
// same repair as the pipeline (Phase 26): `0:02–0:06` read as h:mm when that is the only reading that fits
const clocks = normalizeChapterClocks(bp.text, endMs);
if (clocks.rewritten) {
  log(`blueprint clocks: rewrote ${clocks.rewritten} chapter ranges as H:MM:SS`);
  bp.text = clocks.text;
}
writeFileSync(path.join(out, "blueprint.md"), bp.text);
input.blueprint = bp.text;

// 2. verify-entities
const ver = await step("verify-entities", async () => {
  const items = parseUncertainEntities(bp.text);
  const v = items.length ? await verifyEntities(need("GEMINI_API_KEY"), items) : null;
  return { asked: items.length, spellings: v?.spellings ?? [], usage: v?.usage ?? null };
});
input.spellings = spellingBlock(ver.spellings) || null;

// 3. plan
const sections = await step("plan", async () => planSections(bp.text, endMs / 1000));
log(`sections: ${sections.length} → ${sections.map((s) => `${s.chapters.length}ch ${Math.round((s.endS - s.startS) / 60)}m`).join(", ")}`);
if (sections.length < 2) throw new Error("plan produced fewer than 2 sections");

// 4. write-sections (≤ 3 in flight)
const writer = manuscriptWriter(env, "expand", craft);
if (!writer) throw new Error("no prose writer configured");
const secMax = sectionWriterMaxTokens(writerTokens(q, minutes, "expand").outMax, sections.length);
const writesP = step("write-sections", async () => {
  const res: { index: number; text: string; usage: WriterUsage | null; ms: number; error?: string }[] = [];
  await boundedAll(sections, SECTION_CONCURRENCY, async (sec) => {
    const s = Date.now();
    try {
      const m = await writer.write({ ...input, primary: sliceTranscript(primary, sec), secondary: null, report: sliceReport(report, sec), blueprint: sectionBlueprint(bp.text, sections, sec.index), sectionNote: sectionWriterNote(sections, sec.index) }, secMax);
      res.push({ index: sec.index, text: m.text, usage: m.usage, ms: Date.now() - s });
      log(`  writer s${sec.index}: ${((Date.now() - s) / 1000).toFixed(1)} s, ${m.usage.model}, out ${m.usage.outputTokens}`);
    } catch (e) {
      res.push({ index: sec.index, text: "", usage: null, ms: Date.now() - s, error: String(e).slice(0, 300) });
      log(`  writer s${sec.index} FAILED: ${String(e).slice(0, 160)}`);
    }
  });
  return res.sort((a, b) => a.index - b.index);
});
// 5. design-system, in parallel with the writer (pipeline.ts runs stageWriteSections ‖ stageDesignSystem)
const dsP = step("design-system", async () => claude.designSystem!({ ...input, model: dm.designSystem, blueprint: designSystemBlueprint(bp.text, sections) }, { sections, photos, maxTokens: DESIGN_SYSTEM_MAX_TOKENS }));
const [writes, ds] = await Promise.all([writesP, dsP]);
const manuscripts = writes.map((w) => w.text || null);
mkdirSync(path.join(out, "manuscript"), { recursive: true });
writes.forEach((w) => writeFileSync(path.join(out, "manuscript", `s${w.index}.md`), w.text));

const layout = ds.layout ?? {};
const shared = sharedSectionBlock({ style: ds.style, layout }, sections);

// 6. render-sections: warm (s0 alone) then fan-out ≤ 3
const renderTimes: { index: number; startMs: number; endMs: number; repair: boolean }[] = [];
async function renderOne(i: number, repair: { notes: string; truncated: boolean } | null): Promise<SectionRender & { index: number }> {
  const sec = sections[i]!;
  const task = sectionTask({ index: i, sections, shared, layout, blueprint: bp.text, manuscript: manuscripts[i] ?? null, transcriptExcerpt: compactLines(sliceTranscript(primary, sec).segments, names), photos, images, repair });
  const s = Date.now();
  try {
    const r = await claude.renderSection!(input, task);
    renderTimes.push({ index: i, startMs: s - total0, endMs: Date.now() - total0, repair: !!repair });
    const u = r.usage[0]?.usage;
    log(`  ${repair ? "repair" : "render"} s${i}: ${((Date.now() - s) / 1000).toFixed(1)} s, stop ${r.stopReason}, in ${u?.input_tokens} cw ${u?.cache_creation_input_tokens} cr ${u?.cache_read_input_tokens} out ${u?.output_tokens}`);
    return { index: i, html: r.html, usage: r.usage, stopReason: r.stopReason };
  } catch (e) {
    renderTimes.push({ index: i, startMs: s - total0, endMs: Date.now() - total0, repair: !!repair });
    log(`  ${repair ? "repair" : "render"} s${i} FAILED: ${String(e).slice(0, 160)}`);
    return { index: i, usage: [], failed: true };
  }
}
const renders = await step("render-sections", async () => {
  const res: (SectionRender & { index: number })[] = [await renderOne(0, null)];
  await boundedAll(sections.slice(1).map((s) => s.index), SECTION_CONCURRENCY, async (i) => {
    res.push(await renderOne(i, null));
  });
  return { sections: res.sort((a, b) => a.index - b.index), times: renderTimes.splice(0) };
});

// 7. assemble-and-qa (pass 1) → repair (≤ 2) → pass 2
const assetIds = Object.keys(assets);
const qa1 = qaSections({ sections, header: ds.header, style: ds.style, layout, renders: renders.sections, repairs: [], manuscripts, endMs, assetIds, pass: 1 });
log(`qa pass 1: hard ${JSON.stringify(qa1.summaries.filter((x) => x.hard.length).map((x) => [x.index, x.hard]))}; soft ${JSON.stringify([...new Set(qa1.summaries.flatMap((x) => x.soft))])}; art ${qa1.artWarnings.length}`);
let finalQa = qa1;
let repairs: (SectionRender & { index: number })[] = [];
const targets = repairTargets(qa1.summaries, qa1.defects, SECTION_REPAIR_CAP);
if (targets.length) {
  const rep = await step("repair-sections", async () => {
    const res: (SectionRender & { index: number })[] = [];
    await boundedAll(targets, SECTION_REPAIR_CAP, async (t) => {
      res.push(await renderOne(t.index, { notes: t.notes, truncated: t.truncated }));
    });
    return { sections: res, times: renderTimes.splice(0) };
  });
  repairs = rep.sections;
  const byIndex: (SectionRender | null)[] = sections.map((s) => repairs.find((r) => r.index === s.index) ?? null);
  finalQa = qaSections({ sections, header: ds.header, style: ds.style, layout, renders: renders.sections, repairs: byIndex, manuscripts, endMs, assetIds, pass: 2 });
  log(`qa pass 2: fallbacks ${JSON.stringify(finalQa.fallbacks)}; repaired ${JSON.stringify(finalQa.summaries.filter((x) => x.repaired).map((x) => x.index))}`);
}
let article = sanitizeHtml(finalQa.body);
article = appendToArticle(article, transcriptDetails(primary.segments, names, report, "zh-Hant"));
article = assignBlockIds(article);
const html = buildStandaloneHtml({ title: ds.meta.title, description: ds.meta.ogDescription || ds.meta.summary, lang: "zh-Hant", articleHtml: article, extraCss: ds.style, assets, publishedDate: null });
writeFileSync(path.join(out, "record.html"), html);
const totalMs = Date.now() - total0;

/* ---------- telemetry ---------- */
const mergeByModel = (list: ModelUsage[]) => {
  const by = new Map<string, ModelUsage>();
  for (const u of list) {
    const m = by.get(u.model);
    if (!m) by.set(u.model, { model: u.model, usage: { ...u.usage } });
    else m.usage = { input_tokens: m.usage.input_tokens + u.usage.input_tokens, output_tokens: m.usage.output_tokens + u.usage.output_tokens, cache_creation_input_tokens: (m.usage.cache_creation_input_tokens ?? 0) + (u.usage.cache_creation_input_tokens ?? 0), cache_read_input_tokens: (m.usage.cache_read_input_tokens ?? 0) + (u.usage.cache_read_input_tokens ?? 0) };
  }
  return [...by.values()];
};
const designUsage = [...ds.usage, ...renders.sections.flatMap((r) => r.usage), ...repairs.flatMap((r) => r.usage)];
const writerUsage = writes.filter((w) => w.usage).reduce<WriterUsage | undefined>((a, w) => addWriterUsage(a, w.usage!), undefined);
const actual: ActualUsage = { sonioxDurationsMs: [primary.durationMs], hosted: false, claude: mergeByModel(designUsage), architect: mergeByModel(bp.usage), ...(writerUsage ? { writer: writerUsage } : {}), ...(ver.usage ? { verify: ver.usage } : {}) };
const receipt = finalize(actual, qt.capMicros);
const line = (r: { lines: { item: string; estimateMicros?: number; capMicros?: number; amountMicros?: number }[] }, item: string, k: "estimateMicros" | "capMicros" | "amountMicros") => r.lines.filter((l) => l.item === item).reduce((a, l) => a + (l[k] ?? 0), 0) / 1e6;
const items = ["architect", "verify", "writer", "claude"];
const compare = items.map((it) => ({ item: it, actual: +line(receipt, it, "amountMicros").toFixed(4), estimate: +line(qt, it, "estimateMicros").toFixed(4), cap: +line(qt, it, "capMicros").toFixed(4) }));
const cacheRows = renders.sections.map((r) => ({ index: r.index, cacheWrite: r.usage[0]?.usage.cache_creation_input_tokens ?? 0, cacheRead: r.usage[0]?.usage.cache_read_input_tokens ?? 0, input: r.usage[0]?.usage.input_tokens ?? 0, output: r.usage[0]?.usage.output_tokens ?? 0, stop: r.stopReason }));
const later = cacheRows.slice(1);
const telemetry = {
  minutes: +minutes.toFixed(1),
  sections: sections.map((s) => ({ index: s.index, chapters: s.chapters.map((c) => c.title), minutes: +((s.endS - s.startS) / 60).toFixed(1) })),
  timings,
  totalMs,
  writer: writes.map((w) => ({ index: w.index, ms: w.ms, model: w.usage?.model, in: w.usage?.inputTokens, out: w.usage?.outputTokens, chars: w.text.length, error: w.error })),
  designSystem: { usage: ds.usage, stop: ds.stopReason, styleChars: ds.style.length, layout },
  renders: { cache: cacheRows, times: renders.times, cacheHitRate: later.length ? later.filter((r) => r.cacheRead > 0).length / later.length : null },
  qa: { pass1: qa1.summaries, art: qa1.artWarnings, final: finalQa.summaries, fallbacks: finalQa.fallbacks, repairs: repairs.map((r) => r.index) },
  cost: { compare, actualModelTotal: +compare.reduce((a, c) => a + c.actual, 0).toFixed(4), estimateModelTotal: +compare.reduce((a, c) => a + c.estimate, 0).toFixed(4), capModelTotal: +compare.reduce((a, c) => a + c.cap, 0).toFixed(4), receipt, quotePlan: qt.plan },
};
writeFileSync(path.join(out, "telemetry.json"), JSON.stringify(telemetry, null, 1));
writeFileSync(path.join(out, "design-system.json"), JSON.stringify({ meta: ds.meta, style: ds.style, layout, header: ds.header } satisfies Omit<DesignSystemOutput, "usage">, null, 1));
log(`done: "${ds.meta.title}" · total ${(totalMs / 1000).toFixed(0)} s · model spend US$${telemetry.cost.actualModelTotal} vs estimate US$${telemetry.cost.estimateModelTotal} (cap US$${telemetry.cost.capModelTotal}) · cache hits ${later.filter((r) => r.cacheRead > 0).length}/${later.length}`);
