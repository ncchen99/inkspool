import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { config } from "../../env";
import type { AppEnv } from "../../app";

/**
 * Cookie names use the __Host- prefix in production (Secure, Path=/, no Domain — cannot be set or
 * shadowed by subdomains). On http://localhost the prefix is impossible, so plain names are used.
 */
export function cookieName(c: Context<AppEnv>, base: "session" | "guest" | "oauth"): string {
  return config(c.env).insecureLocal ? `inkspool_${base}` : `__Host-inkspool_${base}`;
}

export function readCookie(c: Context<AppEnv>, base: "session" | "guest" | "oauth"): string | undefined {
  return getCookie(c, cookieName(c, base));
}

export function writeCookie(c: Context<AppEnv>, base: "session" | "guest" | "oauth", value: string, maxAgeSeconds: number): void {
  setCookie(c, cookieName(c, base), value, {
    httpOnly: true,
    secure: !config(c.env).insecureLocal,
    sameSite: "Lax",
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

export function clearCookie(c: Context<AppEnv>, base: "session" | "guest" | "oauth"): void {
  deleteCookie(c, cookieName(c, base), { path: "/", secure: !config(c.env).insecureLocal });
}
