import { AwsClient } from "aws4fetch";
import type { Env } from "../../env";

/**
 * Optional direct-to-R2 uploads through the S3-compatible API (only when R2_ACCESS_KEY_ID,
 * R2_SECRET_ACCESS_KEY and R2_S3_ENDPOINT are set, plus a bucket CORS rule exposing ETag).
 * Otherwise parts stream through the Worker into the R2 binding — also never buffered in memory.
 */
export interface S3Config {
  client: AwsClient;
  endpoint: string;
  bucket: string;
}

export function s3Config(env: Env, bucket = "inkspool-storage"): S3Config | null {
  if (!env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY || !env.R2_S3_ENDPOINT) return null;
  if (!/^https:\/\/[a-z0-9]+\.r2\.cloudflarestorage\.com$/.test(env.R2_S3_ENDPOINT.replace(/\/$/, ""))) return null;
  return {
    client: new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" }),
    endpoint: env.R2_S3_ENDPOINT.replace(/\/$/, ""),
    bucket,
  };
}

const objectUrl = (s: S3Config, key: string) => `${s.endpoint}/${s.bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;

export async function s3CreateMultipart(s: S3Config, key: string, contentType: string): Promise<string> {
  const res = await s.client.fetch(`${objectUrl(s, key)}?uploads`, { method: "POST", headers: { "Content-Type": contentType } });
  if (!res.ok) throw new Error(`CreateMultipartUpload failed (${res.status})`);
  const id = /<UploadId>([^<]+)<\/UploadId>/.exec(await res.text())?.[1];
  if (!id) throw new Error("no UploadId");
  return id;
}

export async function s3PresignPart(s: S3Config, key: string, uploadId: string, partNumber: number, expiresSeconds = 3600): Promise<string> {
  const url = new URL(objectUrl(s, key));
  url.searchParams.set("partNumber", String(partNumber));
  url.searchParams.set("uploadId", uploadId);
  url.searchParams.set("X-Amz-Expires", String(expiresSeconds));
  const signed = await s.client.sign(new Request(url, { method: "PUT" }), { aws: { signQuery: true } });
  return signed.url;
}

export async function s3CompleteMultipart(s: S3Config, key: string, uploadId: string, parts: { partNumber: number; etag: string }[]): Promise<void> {
  const xml = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag.replace(/[<>&]/g, "")}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
  const res = await s.client.fetch(`${objectUrl(s, key)}?uploadId=${encodeURIComponent(uploadId)}`, { method: "POST", body: xml, headers: { "Content-Type": "application/xml" } });
  if (!res.ok) throw new Error(`CompleteMultipartUpload failed (${res.status})`);
}

export async function s3AbortMultipart(s: S3Config, key: string, uploadId: string): Promise<void> {
  await s.client.fetch(`${objectUrl(s, key)}?uploadId=${encodeURIComponent(uploadId)}`, { method: "DELETE" });
}
