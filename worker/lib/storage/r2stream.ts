/**
 * Stream an unknown-length ReadableStream into R2 using multipart upload (R2 `put` needs a known
 * length). Parts are 10 MiB (R2 minimum 5 MiB except the last). Aborts the upload on failure.
 */
export const R2_PART_BYTES = 10 * 1024 * 1024;

export interface StreamPutResult {
  key: string;
  size: number;
}

export async function putStreamMultipart(
  bucket: R2Bucket,
  key: string,
  stream: ReadableStream<Uint8Array>,
  options: R2MultipartOptions = {},
): Promise<StreamPutResult> {
  const reader = stream.getReader();
  let buffer = new Uint8Array(R2_PART_BYTES);
  let filled = 0;
  let size = 0;
  const parts: R2UploadedPart[] = [];
  let upload: R2MultipartUpload | null = null;

  const flush = async (final: boolean) => {
    if (!upload) {
      if (final && parts.length === 0) {
        // small object: single put
        await bucket.put(key, buffer.subarray(0, filled), options);
        return;
      }
      upload = await bucket.createMultipartUpload(key, options);
    }
    if (filled > 0 || parts.length === 0) {
      // the buffer is replaced right below, so a view is enough (no 10 MB copy per part)
      parts.push(await upload.uploadPart(parts.length + 1, buffer.subarray(0, filled)));
    }
    buffer = new Uint8Array(R2_PART_BYTES);
    filled = 0;
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let offset = 0;
      size += value.length;
      while (offset < value.length) {
        const n = Math.min(R2_PART_BYTES - filled, value.length - offset);
        buffer.set(value.subarray(offset, offset + n), filled);
        filled += n;
        offset += n;
        if (filled === R2_PART_BYTES) await flush(false);
      }
    }
    await flush(true);
    if (upload) await (upload as R2MultipartUpload).complete(parts);
    return { key, size };
  } catch (err) {
    if (upload) await (upload as R2MultipartUpload).abort().catch(() => undefined);
    throw err;
  }
}

export async function readAll(stream: ReadableStream<Uint8Array>, limit = 64 * 1024 * 1024): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error("object too large to buffer");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export async function readRange(bucket: R2Bucket, key: string, offset: number, length: number): Promise<Uint8Array> {
  if (length <= 0) return new Uint8Array(0);
  const obj = await bucket.get(key, { range: { offset, length } });
  if (!obj) throw new Error(`object missing: ${key}`);
  return new Uint8Array(await obj.arrayBuffer());
}
