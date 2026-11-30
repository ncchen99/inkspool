import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { zipStream, ZIP_HIGH_WATER_BYTES } from "../../worker/lib/pack/zip";

/** A lazily-produced stream of `total` bytes that counts how much the zip writer pulled from it. */
function countingSource(total: number, chunk = 256 * 1024) {
  const state = { produced: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (state.produced >= total) return c.close();
      const n = Math.min(chunk, total - state.produced);
      state.produced += n;
      c.enqueue(new Uint8Array(n));
    },
  });
  return { state, stream };
}

describe("Phase 8 performance regressions", () => {
  it("zipStream honours backpressure: a stalled consumer does not buffer the whole archive", async () => {
    const total = 96 * 1024 * 1024;
    const src = countingSource(total);
    const zip = zipStream([{ path: "big.bin", data: async () => src.stream, compress: false }]);
    const reader = zip.getReader();
    await reader.read(); // consumer reads one chunk, then stalls
    await new Promise((r) => setTimeout(r, 200));
    // before the fix the producer pulled all 96 MB; now it stops near the 4 MB high-water mark
    expect(src.state.produced).toBeLessThan(ZIP_HIGH_WATER_BYTES * 3);
    await reader.cancel();
  });

  it("zipStream still produces a valid archive end to end", async () => {
    const src = countingSource(3 * 1024 * 1024);
    const zip = zipStream([
      { path: "a.txt", data: "hello" },
      { path: "b.bin", data: async () => src.stream, compress: false },
    ]);
    const bytes = new Uint8Array(await new Response(zip).arrayBuffer());
    const files = unzipSync(bytes);
    expect(new TextDecoder().decode(files["a.txt"])).toBe("hello");
    expect(files["b.bin"]!.length).toBe(3 * 1024 * 1024);
  });
});

describe("findInZip", () => {
  it("returns one entry from a streamed archive and stops early", async () => {
    const { findInZip } = await import("../../worker/lib/pack/zip");
    const big = countingSource(64 * 1024 * 1024);
    const zip = zipStream([
      { path: "PROMPT.md", data: "# 提示詞\nhello" },
      { path: "photos/big.bin", data: async () => big.stream, compress: false },
    ]);
    expect(await findInZip(zip, "PROMPT.md", 64 * 1024)).toBe("# 提示詞\nhello");
    expect(big.state.produced).toBeLessThan(ZIP_HIGH_WATER_BYTES * 3); // the 64 MB entry was never read
    const again = zipStream([{ path: "a.txt", data: "x" }]);
    expect(await findInZip(again, "PROMPT.md", 1024)).toBe("");
  });
});

describe("Claude image budget", () => {
  it("never selects more than the byte budget, skips oversized images, keeps order", async () => {
    const { pickWithinBudget, CLAUDE_IMAGE_BUDGET_BYTES } = await import("../../worker/lib/jobs/pipeline");
    const MB = 1024 * 1024;
    // 24 slides at 4.4 MB each used to mean ~106 MB raw (~141 MB base64) held at once
    const items = Array.from({ length: 24 }, (_, i) => ({ id: `s${i}`, size: 4.4 * MB }));
    const picked = pickWithinBudget(items);
    expect(picked.reduce((a, x) => a + x.size, 0)).toBeLessThanOrEqual(CLAUDE_IMAGE_BUDGET_BYTES);
    expect(picked.map((p) => p.id)).toEqual(["s0", "s1", "s2", "s3"]);
    expect(pickWithinBudget([{ id: "huge", size: 9 * MB }, { id: "ok", size: MB }]).map((p) => p.id)).toEqual(["ok"]);
  });
});

describe("cross-reference long segments", () => {
  it("splits a monologue-length secondary segment instead of truncating it to the window cap", async () => {
    const { splitLongSegments, MAX_SEGMENT_UNITS } = await import("../../worker/lib/crossref/reconcile");
    const text = "讀書會網站搬到雲端".repeat(4500); // 40,500 CJK units in ONE segment
    const parts = splitLongSegments([{ text, startMs: 0, endMs: 3_600_000, speaker: "1" }]);
    expect(parts.length).toBe(Math.ceil(40_500 / MAX_SEGMENT_UNITS));
    expect(parts.map((p) => p.text).join("")).toBe(text); // nothing dropped (was: only the first 1,400 units compared)
    expect(parts[0]!.startMs).toBe(0);
    expect(parts.at(-1)!.endMs).toBe(3_600_000);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.startMs).toBe(parts[i - 1]!.endMs);
    const short = { text: "短句", startMs: 0, endMs: 900 };
    expect(splitLongSegments([short])[0]).toBe(short);
  });
});

describe("utf8Length", () => {
  it("matches TextEncoder for CJK, emoji and ASCII", async () => {
    const { utf8Length } = await import("../../worker/lib/records/store");
    for (const s of ["", "abc", "墨軸 Inkspool", "🎉 照片 ✓", "x".repeat(1000) + "讀書會"]) expect(utf8Length(s)).toBe(new TextEncoder().encode(s).length);
  });
});
