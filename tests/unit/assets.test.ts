import { describe, expect, it } from "vitest";
import { sniff, validateKind } from "../../worker/lib/assets/magic";
import { audioDurationMs, durationUpperBoundFromSize, parseMp3Frame } from "../../worker/lib/assets/audioDuration";
import { imageSize } from "../../worker/lib/assets/images";
import { extractPptx } from "../../worker/lib/assets/pptx";
import { extractPdfText } from "../../worker/lib/assets/pdf";
import { resolvePartPath, decodeXmlEntities } from "../../worker/lib/assets/xml";
import { PNG_1x1, flac, jpegHeader, m4a, mp3Cbr, mp3Xing, oggOpus, pdf, pptx, rangeReader, streamOf, wav, webm } from "../fixtures/builders";
import { zipSync, strToU8 } from "fflate";

describe("magic-byte sniffing", () => {
  it.each([
    ["wav", wav(0.1), "audio/wav"],
    ["mp3 frame", mp3Cbr(2), "audio/mpeg"],
    ["mp3 id3", mp3Cbr(2, true), "audio/mpeg"],
    ["flac", flac(1000), "audio/flac"],
    ["m4a", m4a(1000, 5000), "audio/mp4"],
    ["ogg", oggOpus(1), "audio/ogg"],
    ["webm", webm(1000), "audio/webm"],
    ["pdf", pdf(["a"]), "application/pdf"],
    ["pptx", pptx(), "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ["png", PNG_1x1, "image/png"],
    ["jpeg", jpegHeader(10, 10), "image/jpeg"],
  ])("detects %s", (_n, bytes, type) => {
    expect(sniff(bytes.subarray(0, 4096))).toBe(type);
  });

  it("rejects disguised and dangerous content", () => {
    const enc = new TextEncoder();
    expect(sniff(enc.encode("<html><script>alert(1)</script>"))).toBeNull();
    expect(sniff(enc.encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniff(Uint8Array.from([0x4d, 0x5a, 0x90, 0x00]))).toBeNull(); // PE executable
    expect(sniff(zipSync({ "evil.exe": strToU8("x") }))).toBeNull(); // generic zip
    expect(sniff(new Uint8Array([0xff, 0xff, 0xff, 0xff]))).toBeNull(); // invalid mp3 header bits
  });

  it("enforces the kind the client claimed", () => {
    expect(validateKind(wav(0.1), "audio")).toMatchObject({ ok: true, extension: "wav" });
    expect(validateKind(wav(0.1), "photo").ok).toBe(false);
    expect(validateKind(PNG_1x1, "slide_image").ok).toBe(true);
    expect(validateKind(pdf(["x"]), "audio").ok).toBe(false);
  });
});

describe("server-side audio duration", () => {
  it("reads WAV", async () => {
    const b = wav(3.5);
    expect(await audioDurationMs("audio/wav", b.length, rangeReader(b))).toBe(3500);
  });
  it("reads FLAC STREAMINFO", async () => {
    const b = flac(44100 * 61);
    expect(await audioDurationMs("audio/flac", b.length, rangeReader(b))).toBe(61000);
  });
  it("reads MP4 mvhd even when moov is at the end", async () => {
    const a = m4a(1000, 5_400_000);
    const b = m4a(44100, 44100 * 90, true);
    expect(await audioDurationMs("audio/mp4", a.length, rangeReader(a))).toBe(5_400_000);
    expect(await audioDurationMs("audio/mp4", b.length, rangeReader(b))).toBe(90_000);
  });
  it("reads Ogg Opus from the last granule position", async () => {
    const b = oggOpus(125);
    expect(await audioDurationMs("audio/ogg", b.length, rangeReader(b))).toBe(125_000);
  });
  it("reads WebM Duration", async () => {
    const b = webm(7_777);
    expect(await audioDurationMs("audio/webm", b.length, rangeReader(b))).toBe(7_777);
  });
  it("reads MP3 Xing frame count and estimates CBR from size", async () => {
    const x = mp3Xing(38_281); // ≈ 1000 s at 1152 samples / 44.1 kHz
    expect(await audioDurationMs("audio/mpeg", x.length, rangeReader(x))).toBe(Math.round((38_281 * 1152 * 1000) / 44100));
    const c = mp3Cbr(100, true);
    const ms = await audioDurationMs("audio/mpeg", c.length, rangeReader(c));
    expect(ms).toBeGreaterThan(2500);
    expect(ms).toBeLessThan(2700);
    expect(parseMp3Frame(Uint8Array.from([0xff, 0xfb, 0x90, 0x00]), 0)).toMatchObject({ bitrateKbps: 128, sampleRate: 44100, layer: 3 });
  });
  it("returns null for garbage and gives a pessimistic size bound", async () => {
    const junk = new Uint8Array(100);
    expect(await audioDurationMs("audio/wav", junk.length, rangeReader(junk))).toBeNull();
    expect(durationUpperBoundFromSize(3_000)).toBe(1000);
  });
});

describe("image dimensions", () => {
  it("reads PNG and JPEG sizes", () => {
    expect(imageSize("image/png", PNG_1x1)).toEqual({ width: 1, height: 1 });
    expect(imageSize("image/jpeg", jpegHeader(1600, 900))).toEqual({ width: 1600, height: 900 });
  });
});

describe("PPTX extraction", () => {
  it("follows presentation order and reads titles, body, notes and images (streamed)", async () => {
    const r = await extractPptx(streamOf(pptx(), 33));
    expect(r.slides.map((s) => s.title)).toEqual(["議程", "網站搬家"]);
    expect(r.slides[1]!.text).toContain("三月十五號前上線 & 測試");
    expect(r.slides[1]!.text).not.toContain("9"); // slide number placeholder skipped
    expect(r.slides[1]!.notes).toBe("記得提成本");
    expect(r.slides[1]!.images).toEqual(["ppt/media/image1.png"]);
    expect(r.media).toHaveLength(1);
    expect(r.media[0]!.mime).toBe("image/png");
  });
  it("rejects non-presentations and zip bombs", async () => {
    await expect(extractPptx(zipSync({ "a.txt": strToU8("x") }))).rejects.toThrow("PowerPoint");
    const bomb = zipSync({ "[Content_Types].xml": strToU8("<x/>"), "ppt/slides/slide1.xml": new Uint8Array(9 * 1024 * 1024) }, { level: 9 });
    await expect(extractPptx(bomb)).rejects.toThrow("壓縮炸彈");
  });
  it("refuses relationship targets that escape the package", () => {
    expect(resolvePartPath("ppt/slides", "../media/a.png")).toBe("ppt/media/a.png");
    expect(resolvePartPath("ppt/slides", "../../../etc/passwd")).toBeNull();
    expect(resolvePartPath("ppt/slides", "https://evil.example/x")).toBeNull();
    expect(decodeXmlEntities("&lt;b&gt; &#x4E2D;&#25991; &amp;")).toBe("<b> 中文 &");
  });
});

describe("PDF extraction", () => {
  it("extracts text per page", async () => {
    const r = await extractPdfText(pdf(["Agenda for March", "Budget 150 per person"]));
    expect(r.totalPages).toBe(2);
    expect(r.pages[0]!.text).toContain("Agenda for March");
    expect(r.pages[1]!.text).toContain("Budget 150");
  });
});
