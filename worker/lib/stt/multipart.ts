/**
 * Build a multipart/form-data body that streams a file without buffering it, with an exact
 * Content-Length (some APIs reject chunked uploads).
 */
export interface StreamingMultipart {
  body: ReadableStream<Uint8Array>;
  length: number;
  contentType: string;
}

export function streamingMultipart(opts: {
  field: string;
  filename: string;
  mimeType: string;
  size: number;
  stream: ReadableStream<Uint8Array>;
  boundary?: string;
}): StreamingMultipart {
  const boundary = opts.boundary ?? `----inkspool${crypto.randomUUID().replace(/-/g, "")}`;
  const enc = new TextEncoder();
  const safeName = opts.filename.replace(/["\r\n\\]/g, "_");
  const head = enc.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="${opts.field}"; filename="${safeName}"\r\nContent-Type: ${opts.mimeType}\r\n\r\n`,
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const length = head.length + opts.size + tail.length;
  const source = opts.stream.getReader();
  let stage = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (stage === 0) {
        controller.enqueue(head);
        stage = 1;
        return;
      }
      if (stage === 1) {
        const { value, done } = await source.read();
        if (!done) {
          controller.enqueue(value);
          return;
        }
        stage = 2;
      }
      controller.enqueue(tail);
      controller.close();
    },
    cancel(reason) {
      return source.cancel(reason);
    },
  });
  return { body: fixedLength(body, length), length, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** In workerd, wrap in FixedLengthStream so fetch sends Content-Length instead of chunked encoding. */
export function fixedLength(stream: ReadableStream<Uint8Array>, length: number): ReadableStream<Uint8Array> {
  const FLS = (globalThis as unknown as { FixedLengthStream?: new (n: number) => TransformStream<Uint8Array, Uint8Array> }).FixedLengthStream;
  if (!FLS) return stream;
  const t = new FLS(length);
  void stream.pipeTo(t.writable).catch(() => undefined);
  return t.readable;
}
