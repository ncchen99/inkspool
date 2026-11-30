import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import zh from "../../src/messages/zh-TW.json";
import en from "../../src/messages/en.json";

type Dict = { [k: string]: string | Dict };

function flatten(d: Dict, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(d)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out[key] = v;
    else flatten(v, key, out);
  }
  return out;
}

const ZH = flatten(zh as Dict);
const EN = flatten(en as Dict);

/** Heading keys: every key whose last segment is `title`, ends in `Title`, or is `heading`/`…Heading`. */
const isHeadingKey = (key: string) => /(^|\.)(title|heading)$|Title$|Heading$/.test(key);

describe("locale dictionaries", () => {
  it("have 100% key parity between zh-TW and en", () => {
    const zhKeys = Object.keys(ZH).sort();
    const enKeys = Object.keys(EN).sort();
    expect(zhKeys.filter((k) => !(k in EN)), "missing in en").toEqual([]);
    expect(enKeys.filter((k) => !(k in ZH)), "missing in zh-TW").toEqual([]);
  });

  it("have no empty values and matching {placeholders}", () => {
    for (const [k, v] of Object.entries(ZH)) {
      expect(v.trim(), `zh-TW ${k} empty`).not.toBe("");
      expect(EN[k]!.trim(), `en ${k} empty`).not.toBe("");
      const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(vars(EN[k]!), `placeholders differ for ${k}`).toEqual(vars(v));
    }
  });

  it("never end a heading with a period (。 or .) in either language", () => {
    const headingKeys = Object.keys(ZH).filter(isHeadingKey);
    expect(headingKeys.length).toBeGreaterThan(30);
    const bad = [
      ...headingKeys.filter((k) => /[。.]\s*$/.test(ZH[k]!)).map((k) => `zh-TW ${k}: ${ZH[k]}`),
      ...headingKeys.filter((k) => /[。.]\s*$/.test(EN[k]!)).map((k) => `en ${k}: ${EN[k]}`),
    ];
    expect(bad).toEqual([]);
  });

  it("zh-TW copy follows house style (full-width punctuation, no em dashes, no AI filler)", () => {
    for (const [k, v] of Object.entries(ZH)) {
      expect(v, `${k} uses an em dash`).not.toMatch(/——/);
      expect(v, `${k} uses AI filler`).not.toMatch(/值得注意的是|不是.{1,12}而是|總而言之|讓我們/);
      expect(v, `${k} mixes half-width comma into Chinese`).not.toMatch(/[一-鿿],[一-鿿]/);
    }
  });
});

describe("UI source", () => {
  const roots = ["src/pages", "src/components"];
  const files = roots.flatMap((r) => readdirSync(r, { recursive: true }).map((f) => path.join(r, String(f)))).filter((f) => /\.tsx?$/.test(f));

  it("contains zero hardcoded Chinese strings (everything goes through t())", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      src.split("\n").forEach((line, i) => {
        if (/\p{Script=Han}/u.test(line)) offenders.push(`${f}:${i + 1}: ${line.trim().slice(0, 80)}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("only references keys that exist", () => {
    const missing: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/\bt\(\s*"([a-zA-Z0-9_.]+)"/g)) if (!(m[1]! in ZH)) missing.push(`${f}: ${m[1]}`);
    }
    expect(missing).toEqual([]);
  });
});
