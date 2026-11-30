import { Unzip, UnzipInflate, Zip, ZipDeflate, ZipPassThrough } from "fflate";

export interface ZipEntry {
  path: string;
  /** bytes, string, or a lazily opened stream (large binaries) */
  data: Uint8Array | string | (() => Promise<ReadableStream<Uint8Array>>);
  /** deflate text; store already-compressed media */
  compress?: boolean;
  mtime?: Date;
}

/** Normalise a path inside the archive: no absolute paths, no `..`, forward slashes, bounded length. */
export function safeZipPath(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/").filter((x) => x && x !== "." && x !== "..");
  // eslint-disable-next-line no-control-regex
  return parts.map((x) => x.replace(/[\u0000-\u001f<>:"|?*]/g, "_").slice(0, 120)).join("/").slice(0, 400) || "file";
}

/** Queue ceiling for zipStream: the producer pauses once this many bytes are waiting to be read. */
export const ZIP_HIGH_WATER_BYTES = 4 * 1024 * 1024;

/**
 * Build a ZIP as a ReadableStream. Entries are written sequentially and streamed entries are piped
 * chunk by chunk. The producer honours backpressure: it waits whenever the consumer (an R2 upload or
 * a slow download) has more than ZIP_HIGH_WATER_BYTES queued, so memory stays bounded regardless of
 * archive size or client speed.
 */
export function zipStream(entries: ZipEntry[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
  let failed = false;
  let wake: (() => void) | null = null;
  const zip = new Zip((err, chunk, final) => {
    if (failed) return;
    if (err) {
      failed = true;
      controllerRef.error(err);
      return;
    }
    controllerRef.enqueue(chunk);
    if (final) controllerRef.close();
  });
  /** Resolve once the consumer has drained the queue below the high-water mark. */
  const drained = async () => {
    while (!failed && (controllerRef.desiredSize ?? 1) <= 0) await new Promise<void>((r) => (wake = r));
  };
  const produce = async () => {
    try {
      const seen = new Set<string>();
      for (const e of entries) {
        let path = safeZipPath(e.path);
        for (let n = 2; seen.has(path); n++) path = path.replace(/(\.[^./]+)?$/, `-${n}$1`);
        seen.add(path);
        const file = e.compress === false ? new ZipPassThrough(path) : new ZipDeflate(path, { level: 6 });
        file.mtime = e.mtime ?? new Date("2026-01-01T00:00:00Z");
        zip.add(file);
        await drained();
        if (typeof e.data === "string") file.push(enc.encode(e.data), true);
        else if (e.data instanceof Uint8Array) file.push(e.data, true);
        else {
          const reader = (await e.data()).getReader();
          for (;;) {
            await drained();
            if (failed) {
              await reader.cancel();
              return;
            }
            const { value, done } = await reader.read();
            if (done) {
              file.push(new Uint8Array(0), true);
              break;
            }
            file.push(value, false);
          }
        }
      }
      zip.end();
    } catch (err) {
      if (failed) return;
      failed = true;
      zip.terminate();
      controllerRef.error(err);
    }
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        controllerRef = controller;
        void produce();
      },
      pull() {
        const w = wake;
        wake = null;
        w?.();
      },
      cancel() {
        failed = true;
        zip.terminate();
        const w = wake;
        wake = null;
        w?.();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: ZIP_HIGH_WATER_BYTES }),
  );
}

/**
 * Stream a ZIP and return one small text entry, stopping as soon as it is read. Only that entry is
 * decompressed (capped at `maxBytes`), so a large archive is never held in memory. Returns "" if absent.
 */
export async function findInZip(source: ReadableStream<Uint8Array>, name: string, maxBytes: number): Promise<string> {
  let result: string | null = null;
  let tooBig = false;
  const unzip = new Unzip((file) => {
    if (file.name !== name || result !== null) return;
    const chunks: Uint8Array[] = [];
    let size = 0;
    file.ondata = (err, chunk, final) => {
      if (err || tooBig) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooBig = true;
        file.terminate();
        return;
      }
      chunks.push(chunk);
      if (final) {
        const all = new Uint8Array(size);
        let o = 0;
        for (const c of chunks) all.set(c, (o += c.length) - c.length);
        result = new TextDecoder().decode(all);
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  const reader = source.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        unzip.push(new Uint8Array(0), true);
        break;
      }
      unzip.push(value);
      if (result !== null || tooBig) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return result ?? "";
}
