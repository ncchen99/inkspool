import { describe, expect, it } from "vitest";
import { classify, withExtension } from "../../src/lib/upload";

const bytes = (...parts: (string | number[])[]) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
const m4a = bytes([0, 0, 0, 20], "ftypM4A ", [0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 8], "moov");
const file = (b: Uint8Array, name: string, type = "") => new File([b as BlobPart], name, { type });

describe("browser classification of phone picks (Phase 22)", () => {
  it("a Voice Memo with an extension, without one (MIME only), and without either (bytes only)", async () => {
    expect(await classify(file(m4a, "New Recording 3.m4a", "audio/x-m4a"))).toMatchObject({ kind: "audio", problem: null, ext: "m4a" });
    expect(await classify(file(m4a, "Recording", "audio/mp4"))).toMatchObject({ kind: "audio", problem: null, ext: "m4a" });
    expect(await classify(file(m4a, "audio"))).toMatchObject({ kind: "audio", problem: null, ext: "m4a" });
    expect(withExtension("Recording", "m4a")).toBe("Recording.m4a");
    expect(withExtension("talk.m4a", "m4a")).toBe("talk.m4a");
  });
  it("AMR and AAC from Android recorders; CAF must be converted in the browser", async () => {
    expect(await classify(file(bytes("#!AMR\n", [0x3c, ...new Array(31).fill(0)]), "rec.amr"))).toMatchObject({ kind: "audio", problem: null, ext: "amr" });
    expect(await classify(file(bytes([0xff, 0xf1, 0x50, 0x80, 0x2e, 0x7f, 0xfc]), "rec.aac"))).toMatchObject({ kind: "audio", ext: "aac" });
    expect(await classify(file(bytes("caff", [0, 1, 0, 0]), "memo.caf"))).toMatchObject({ kind: "audio", problem: null, mustConvert: true });
  });
  it("HEIC photos are accepted for conversion; a disguised file is still refused", async () => {
    expect(await classify(file(bytes([0, 0, 0, 24], "ftypheic"), "IMG_0001.HEIC", "image/heic"))).toMatchObject({ kind: "photo", problem: null, mustConvert: true });
    expect(await classify(file(bytes("<html><script>"), "talk.m4a", "audio/mp4"))).toMatchObject({ kind: "audio", problem: { key: "studio.mismatch" } });
    expect(await classify(file(bytes("<html>"), "page", "text/html"))).toMatchObject({ kind: null });
  });
});
