import { zipSync, strToU8 } from "fflate";

/** PCM WAV with silence: 16-bit mono at `rate` Hz. */
export function wav(seconds: number, rate = 8000): Uint8Array {
  const dataLen = Math.round(seconds * rate) * 2;
  const b = new Uint8Array(44 + dataLen);
  const v = new DataView(b.buffer);
  const s = (o: number, t: string) => [...t].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
  s(0, "RIFF");
  v.setUint32(4, 36 + dataLen, true);
  s(8, "WAVE");
  s(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  s(36, "data");
  v.setUint32(40, dataLen, true);
  return b;
}

/** CBR MPEG-1 Layer III 128 kbps 44.1 kHz stereo frames (417 bytes each, 1152 samples). */
export function mp3Cbr(frames: number, id3 = false): Uint8Array {
  const frameLen = 417;
  const header = [0xff, 0xfb, 0x90, 0x00];
  const tag = id3 ? [0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 10, ...new Array(10).fill(0)] : [];
  const b = new Uint8Array(tag.length + frames * frameLen);
  b.set(tag, 0);
  for (let i = 0; i < frames; i++) b.set(header, tag.length + i * frameLen);
  return b;
}

/** MP3 with a Xing header declaring `frames` frames (VBR). */
export function mp3Xing(frames: number): Uint8Array {
  const b = new Uint8Array(2000);
  b.set([0xff, 0xfb, 0x90, 0x00], 0);
  const x = 4 + 32;
  b.set([..."Xing"].map((c) => c.charCodeAt(0)), x);
  b.set([0, 0, 0, 1], x + 4);
  new DataView(b.buffer).setUint32(x + 8, frames);
  return b;
}

export function flac(totalSamples: number, rate = 44100): Uint8Array {
  const b = new Uint8Array(42);
  b.set([0x66, 0x4c, 0x61, 0x43], 0); // fLaC
  b.set([0x80, 0, 0, 34], 4); // last-metadata + STREAMINFO length
  const d = 8;
  b[d + 10] = (rate >> 12) & 0xff;
  b[d + 11] = (rate >> 4) & 0xff;
  b[d + 12] = ((rate & 0x0f) << 4) | (1 << 1);
  b[d + 13] = 0x00 | (Math.floor(totalSamples / 2 ** 32) & 0x0f);
  new DataView(b.buffer).setUint32(d + 14, totalSamples >>> 0);
  return b;
}

/** Minimal MP4/M4A: ftyp + moov{mvhd v0} with timescale/duration. */
export function m4a(timescale: number, duration: number, moovAtEnd = false): Uint8Array {
  const ftyp = new Uint8Array(20);
  const fv = new DataView(ftyp.buffer);
  fv.setUint32(0, 20);
  ftyp.set([..."ftypM4A "].map((c) => c.charCodeAt(0)), 4);
  const mvhd = new Uint8Array(108);
  const mv = new DataView(mvhd.buffer);
  mv.setUint32(0, 108);
  mvhd.set([..."mvhd"].map((c) => c.charCodeAt(0)), 4);
  mv.setUint32(20, timescale);
  mv.setUint32(24, duration);
  const moov = new Uint8Array(8 + mvhd.length);
  new DataView(moov.buffer).setUint32(0, moov.length);
  moov.set([..."moov"].map((c) => c.charCodeAt(0)), 4);
  moov.set(mvhd, 8);
  const mdat = new Uint8Array(4096);
  new DataView(mdat.buffer).setUint32(0, mdat.length);
  mdat.set([..."mdat"].map((c) => c.charCodeAt(0)), 4);
  const parts = moovAtEnd ? [ftyp, mdat, moov] : [ftyp, moov, mdat];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Ogg Opus: head page with OpusHead, tail page with granule position. */
export function oggOpus(seconds: number, preSkip = 312): Uint8Array {
  const b = new Uint8Array(400);
  const v = new DataView(b.buffer);
  b.set([..."OggS"].map((c) => c.charCodeAt(0)), 0);
  b.set([..."OpusHead"].map((c) => c.charCodeAt(0)), 28);
  v.setUint16(28 + 10, preSkip, true);
  const tail = 300;
  b.set([..."OggS"].map((c) => c.charCodeAt(0)), tail);
  const granule = seconds * 48000 + preSkip;
  v.setUint32(tail + 6, granule >>> 0, true);
  v.setUint32(tail + 10, Math.floor(granule / 2 ** 32), true);
  return b;
}

/** WebM with EBML header, TimecodeScale 1ms and float64 Duration in ms. */
export function webm(ms: number): Uint8Array {
  const b = new Uint8Array(64);
  b.set([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84, ..."webm"].map((x) => (typeof x === "string" ? x.charCodeAt(0) : x)), 0);
  b.set([0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40], 20); // TimecodeScale = 1_000_000
  b.set([0x44, 0x89, 0x88], 30);
  new DataView(b.buffer).setFloat64(33, ms);
  return b;
}

export const PNG_1x1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

export function jpegHeader(width: number, height: number): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0), 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, ...new Array(10).fill(0)]);
}

const slideXml = (title: string, body: string[]) =>
  `<?xml version="1.0"?><p:sld xmlns:a="a" xmlns:p="p" xmlns:r="r"><p:cSld><p:spTree>` +
  `<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>` +
  `<p:sp><p:nvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:txBody>${body.map((t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>` +
  `<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>9</a:t></a:r></a:p></p:txBody></p:sp>` +
  `</p:spTree></p:cSld></p:sld>`;

/** A 2-slide PPTX where presentation order is slide2 then slide1, with notes and an image. */
export function pptx(): Uint8Array {
  const rels = (items: string) => `<?xml version="1.0"?><Relationships>${items}</Relationships>`;
  return zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types/>'),
    "ppt/presentation.xml": strToU8('<p:presentation xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>'),
    "ppt/_rels/presentation.xml.rels": strToU8(rels('<Relationship Id="rId2" Type="http://x/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="http://x/slide" Target="slides/slide2.xml"/>')),
    "ppt/slides/slide1.xml": strToU8(slideXml("網站搬家", ["Cloudflare Workers", "三月十五號前上線 &amp; 測試"])),
    "ppt/slides/slide2.xml": strToU8(slideXml("議程", ["網站", "主題", "錄音整理"])),
    "ppt/slides/_rels/slide1.xml.rels": strToU8(rels('<Relationship Id="rId1" Type="http://x/notesSlide" Target="../notesSlides/notesSlide1.xml"/><Relationship Id="rId2" Type="http://x/image" Target="../media/image1.png"/><Relationship Id="rId9" Type="http://x/hyperlink" Target="https://example.com" TargetMode="External"/>')),
    "ppt/notesSlides/notesSlide1.xml": strToU8('<p:notes xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>記得提成本</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>'),
    "ppt/media/image1.png": PNG_1x1,
    "ppt/media/movie.mp4": new Uint8Array(100),
  });
}

/** A minimal valid two-page PDF with text on each page. */
export function pdf(pages: string[]): Uint8Array {
  const objs: string[] = [];
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  pages.forEach((text, i) => {
    const stream = `BT /F1 24 Tf 72 720 Td (${text.replace(/[()\\]/g, "\\$&")}) Tj ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

export function streamOf(bytes: Uint8Array, chunk = 7): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i >= bytes.length) return c.close();
      c.enqueue(bytes.slice(i, i + chunk));
      i += chunk;
    },
  });
}

export function rangeReader(bytes: Uint8Array) {
  return async (offset: number, length: number) => bytes.slice(offset, offset + length);
}
