import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export class HttpError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const badRequest = (message: string, code = "bad_request") => new HttpError(400, code, message);
export const unauthorized = (message = "請先登入", code = "unauthorized") => new HttpError(401, code, message);
export const forbidden = (message = "沒有權限", code = "forbidden") => new HttpError(403, code, message);
export const notFound = (message = "找不到這個項目", code = "not_found") => new HttpError(404, code, message);
export const conflict = (message: string, code = "conflict") => new HttpError(409, code, message);
export const tooLarge = (message: string) => new HttpError(413, "too_large", message);
export const tooMany = (message = "操作太頻繁，請稍後再試") => new HttpError(429, "rate_limited", message);
export const unavailable = (message: string, code = "unavailable") => new HttpError(503, code, message);

export function errorJson(c: Context, status: ContentfulStatusCode, code: string, message: string) {
  return c.json({ error: { code, message } }, status);
}

/** Parse a JSON body with a hard size cap and a zod-like schema. */
export async function readJson<T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }, maxBytes = 64 * 1024): Promise<T> {
  const len = Number(c.req.header("content-length") ?? "0");
  if (len > maxBytes) throw tooLarge("請求內容太大");
  const ct = c.req.header("content-type") ?? "";
  if (!ct.toLowerCase().startsWith("application/json")) throw badRequest("Content-Type 必須是 application/json", "bad_content_type");
  const text = await c.req.text();
  if (text.length > maxBytes) throw tooLarge("請求內容太大");
  let raw: unknown;
  try {
    raw = text ? JSON.parse(text) : {};
  } catch {
    throw badRequest("JSON 格式錯誤", "bad_json");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw badRequest(`欄位 ${issue?.path.join(".") || "(root)"} 不正確：${issue?.message ?? ""}`, "validation");
  }
  return parsed.data;
}
