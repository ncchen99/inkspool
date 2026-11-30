import type { MeDTO } from "../../shared/types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let csrf = "";
export function setCsrf(token: string) {
  csrf = token;
}

export function getCsrf(): string {
  return csrf;
}

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON */
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? "http_error", err?.message ?? (res.status === 0 ? "網路連線中斷，請檢查網路後再試" : `伺服器回應錯誤（${res.status}）`));
  }
  return body as T;
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const method = (init.method ?? (init.json !== undefined ? "POST" : "GET")).toUpperCase();
  if (method !== "GET" && method !== "HEAD" && csrf) headers.set("X-Inkspool-CSRF", csrf);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.json);
  }
  let res: Response;
  try {
    res = await fetch(path, { ...init, method, headers, body, credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "network", "網路連線中斷，請檢查網路後再試");
  }
  return parse<T>(res);
}

export async function fetchMe(): Promise<MeDTO> {
  const me = await api<MeDTO>("/api/me");
  setCsrf(me.csrf);
  return me;
}

/** Translate an error for display: known API codes use the dictionary, otherwise the server message. */
export function errorText(err: unknown, t: (key: string, vars?: Record<string, string | number>) => string): string {
  if (err instanceof ApiError) {
    if (err.code === "network") return t("errors.network");
    if (err.code === "http_error") return t("errors.http", { status: err.status });
    const key = `errors.${err.code}`;
    const translated = t(key, { status: err.status });
    return translated !== key ? translated : err.message;
  }
  return err instanceof Error ? err.message : t("errors.generic");
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "發生未預期的錯誤";
}
