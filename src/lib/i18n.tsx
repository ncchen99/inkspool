import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import zhTW from "../messages/zh-TW.json";
import en from "../messages/en.json";

export type Locale = "zh-TW" | "en";
export const LOCALES: Locale[] = ["zh-TW", "en"];
const STORAGE_KEY = "inkspool-lang";

type Dict = { [k: string]: string | Dict };
const DICTS: Record<Locale, Dict> = { "zh-TW": zhTW as Dict, en: en as Dict };

/** Flatten nested dictionaries into dotted keys (also used by the parity test). */
export function flatten(d: Dict, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(d)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out[key] = v;
    else flatten(v, key, out);
  }
  return out;
}

const FLAT: Record<Locale, Record<string, string>> = { "zh-TW": flatten(DICTS["zh-TW"]), en: flatten(DICTS.en) };

export function detectLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "zh-TW" || saved === "en") return saved;
  } catch {
    /* storage blocked */
  }
  const langs = typeof navigator !== "undefined" ? (navigator.languages?.length ? navigator.languages : [navigator.language]) : [];
  return langs.some((l) => /^zh/i.test(l)) ? "zh-TW" : "en";
}

export type Vars = Record<string, string | number>;

export function translate(locale: Locale, key: string, vars?: Vars): string {
  const raw = FLAT[locale][key] ?? FLAT["zh-TW"][key] ?? key;
  return vars ? raw.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m)) : raw;
}

export function hasKey(key: string): boolean {
  return key in FLAT["zh-TW"];
}

interface I18nState {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (key: string, vars?: Vars) => string;
}

const Ctx = createContext<I18nState | null>(null);

export function I18nProvider({ children, initial }: { children: ReactNode; initial?: Locale }) {
  const [locale, setLocaleState] = useState<Locale>(() => initial ?? detectLocale());
  useEffect(() => {
    document.documentElement.lang = locale === "zh-TW" ? "zh-Hant-TW" : "en";
  }, [locale]);
  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l);
    try {
      localStorage.setItem(STORAGE_KEY, l);
    } catch {
      /* storage blocked */
    }
  }, []);
  const t = useCallback((key: string, vars?: Vars) => translate(locale, key, vars), [locale]);
  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** For components that may render outside the provider (e.g. static asset export). */
export function useMaybeI18n(): I18nState | null {
  return useContext(Ctx);
}

export function useI18n(): I18nState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useI18n outside I18nProvider");
  return v;
}

/** Locale-aware duration label for minutes (e.g. "2 小時 14 分" / "2 h 14 min"). */
export function formatMinutesL(locale: Locale, minutes: number): string {
  const total = Math.max(minutes > 0 ? 1 : 0, Math.round(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (locale === "en") return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
  return h ? (m ? `${h} 小時 ${m} 分` : `${h} 小時`) : `${m} 分鐘`;
}

export function dateFormatter(locale: Locale, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(locale === "zh-TW" ? "zh-TW" : "en-US", opts);
}
