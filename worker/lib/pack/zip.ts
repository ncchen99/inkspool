import { Zip, ZipDeflate, ZipPassThrough } from "fflate";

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

/**
 * Build a ZIP as a ReadableStream. Entries are written sequentially; streamed entries are piped in
 * chunks, so memory stays bounded regardless of archive size.
 */
export function zipStream(entries: ZipEntry[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let controllerRef: ReadableStreamDefaultController<Uint8Array>;
  let failed = false;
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
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      controllerRef = controller;
      try {
        const seen = new Set<string>();
        for (const e of entries) {
          let path = safeZipPath(e.path);
          for (let n = 2; seen.has(path); n++) path = path.replace(/(\.[^./]+)?$/, `-${n}$1`);
          seen.add(path);
          const file = e.compress === false ? new ZipPassThrough(path) : new ZipDeflate(path, { level: 6 });
          file.mtime = e.mtime ?? new Date("2026-01-01T00:00:00Z");
          zip.add(file);
          if (typeof e.data === "string") file.push(enc.encode(e.data), true);
          else if (e.data instanceof Uint8Array) file.push(e.data, true);
          else {
            const reader = (await e.data()).getReader();
            for (;;) {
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
        failed = true;
        zip.terminate();
        controller.error(err);
      }
    },
  });
}
