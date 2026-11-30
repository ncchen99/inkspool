import { Unzip, UnzipInflate } from "fflate";
import { drawingParagraphs, relationships, resolvePartPath, shapes } from "./xml";
import { sniff } from "./magic";

export interface ExtractedSlide {
  index: number;
  title: string;
  text: string;
  notes: string;
  /** package paths of images placed on this slide */
  images: string[];
}

export interface ExtractedMedia {
  path: string;
  mime: "image/jpeg" | "image/png" | "image/webp";
  bytes: Uint8Array;
}

export interface PptxResult {
  slides: ExtractedSlide[];
  media: ExtractedMedia[];
  warnings: string[];
}

export interface PptxLimits {
  maxXmlBytes: number;
  /** total decompressed XML across all parts (many 8 MB parts would still exhaust 128 MB) */
  maxXmlTotal: number;
  maxMediaFiles: number;
  maxMediaBytesEach: number;
  maxMediaBytesTotal: number;
  maxSlides: number;
}

export const DEFAULT_PPTX_LIMITS: PptxLimits = {
  maxXmlBytes: 8 * 1024 * 1024,
  maxXmlTotal: 24 * 1024 * 1024,
  maxMediaFiles: 60,
  maxMediaBytesEach: 8 * 1024 * 1024,
  maxMediaBytesTotal: 48 * 1024 * 1024,
  maxSlides: 400,
};

const WANT_XML = /^(ppt\/presentation\.xml|ppt\/_rels\/presentation\.xml\.rels|ppt\/slides\/slide\d+\.xml|ppt\/slides\/_rels\/slide\d+\.xml\.rels|ppt\/notesSlides\/notesSlide\d+\.xml|\[Content_Types\]\.xml)$/;
const WANT_MEDIA = /^ppt\/media\/[^/]+\.(png|jpe?g|webp)$/i;

/**
 * Stream a .pptx through fflate, decompressing only slide XML, notes, relationships and raster media.
 * Defends against zip bombs with per-entry and total byte caps (counted on decompressed output).
 */
export async function extractPptx(source: ReadableStream<Uint8Array> | Uint8Array, limits: PptxLimits = DEFAULT_PPTX_LIMITS): Promise<PptxResult> {
  const xml = new Map<string, string>();
  const mediaRaw = new Map<string, Uint8Array>();
  const warnings: string[] = [];
  let mediaTotal = 0;
  let xmlTotal = 0;
  let failure: Error | null = null;
  const pending = new Set<Promise<void>>();

  const unzip = new Unzip((file) => {
    if (failure) return;
    const name = file.name;
    const isXml = WANT_XML.test(name);
    const isMedia = WANT_MEDIA.test(name);
    if (!isXml && !isMedia) return;
    if (name.includes("..") || name.startsWith("/")) return;
    if (isMedia && mediaRaw.size >= limits.maxMediaFiles) return;
    const cap = isXml ? limits.maxXmlBytes : limits.maxMediaBytesEach;
    const chunks: Uint8Array[] = [];
    let size = 0;
    let aborted = false;
    const done = new Promise<void>((resolve) => {
      file.ondata = (err, chunk, final) => {
        if (aborted) return;
        if (err) {
          failure = new Error(`壓縮檔內的 ${name} 讀取失敗`);
          aborted = true;
          resolve();
          return;
        }
        size += chunk.length;
        if (size > cap || (isMedia && mediaTotal + size > limits.maxMediaBytesTotal) || (isXml && xmlTotal + size > limits.maxXmlTotal)) {
          aborted = true;
          if (isXml) failure = new Error("簡報內容過大或可能是壓縮炸彈，已停止解析");
          else warnings.push(`略過過大的圖片 ${name.split("/").pop()}`);
          file.terminate();
          resolve();
          return;
        }
        chunks.push(chunk);
        if (final) {
          const all = new Uint8Array(size);
          let o = 0;
          for (const c of chunks) {
            all.set(c, o);
            o += c.length;
          }
          if (isXml) {
            xmlTotal += size;
            xml.set(name, new TextDecoder().decode(all));
          }
          else {
            mediaTotal += size;
            mediaRaw.set(name, all);
          }
          resolve();
        }
      };
    });
    pending.add(done);
    file.start();
  });
  unzip.register(UnzipInflate);

  if (source instanceof Uint8Array) {
    unzip.push(source, true);
  } else {
    const reader = source.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (failure) {
        await reader.cancel();
        break;
      }
      if (done) {
        unzip.push(new Uint8Array(0), true);
        break;
      }
      unzip.push(value, false);
    }
  }
  await Promise.all(pending);
  if (failure) throw failure;

  if (!xml.has("[Content_Types].xml") || ![...xml.keys()].some((k) => k.startsWith("ppt/slides/slide"))) {
    throw new Error("這不是有效的 PowerPoint (.pptx) 檔案");
  }

  // Slide order from presentation.xml + its relationships; fall back to numeric order.
  let order: string[] = [];
  const pres = xml.get("ppt/presentation.xml");
  const presRels = relationships(xml.get("ppt/_rels/presentation.xml.rels") ?? "");
  if (pres) {
    for (const m of pres.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g)) {
      const rel = presRels.get(m[1]!);
      const path = rel ? resolvePartPath("ppt", rel.target) : null;
      if (path && xml.has(path)) order.push(path);
    }
  }
  if (order.length === 0) {
    order = [...xml.keys()]
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  }
  if (order.length > limits.maxSlides) {
    warnings.push(`只讀取前 ${limits.maxSlides} 頁`);
    order = order.slice(0, limits.maxSlides);
  }

  const slides: ExtractedSlide[] = order.map((path, i) => {
    const slideXml = xml.get(path)!;
    const sh = shapes(slideXml);
    const titleShape = sh.find((s) => s.phType === "title" || s.phType === "ctrTitle");
    const title = titleShape?.paragraphs.join(" ") ?? "";
    const body = sh
      .filter((s) => s !== titleShape && s.phType !== "sldNum" && s.phType !== "dt" && s.phType !== "ftr")
      .flatMap((s) => s.paragraphs);
    // tables and grouped shapes outside <p:sp>
    const tableText = [...slideXml.matchAll(/<a:tbl\b[\s\S]*?<\/a:tbl>/g)].flatMap((t) => drawingParagraphs(t[0]));

    const relsPath = path.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels");
    const rels = relationships(xml.get(relsPath) ?? "");
    let notes = "";
    const images: string[] = [];
    for (const rel of rels.values()) {
      const target = resolvePartPath("ppt/slides", rel.target);
      if (!target) continue;
      if (rel.type.endsWith("/notesSlide")) {
        const notesXml = xml.get(target);
        if (notesXml) {
          notes = shapes(notesXml)
            .filter((s) => s.phType === "body")
            .flatMap((s) => s.paragraphs)
            .join("\n");
        }
      } else if (rel.type.endsWith("/image") && WANT_MEDIA.test(target) && !images.includes(target)) {
        images.push(target);
      }
    }
    return { index: i + 1, title, text: [...body, ...tableText].join("\n"), notes, images };
  });

  const media: ExtractedMedia[] = [];
  for (const [path, bytes] of mediaRaw) {
    const t = sniff(bytes.subarray(0, 64));
    if (t === "image/jpeg" || t === "image/png" || t === "image/webp") media.push({ path, mime: t, bytes });
    else warnings.push(`略過無法辨識的圖片 ${path.split("/").pop()}`);
  }
  return { slides, media, warnings };
}
