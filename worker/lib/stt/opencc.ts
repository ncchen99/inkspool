type Convert = (s: string) => string;
let converter: Promise<Convert> | null = null;

/** Simplified → Taiwan Traditional with Taiwan phrases (OpenCC `s2twp`). Lazy: the dictionary is ~1 MB. */
export function toTaiwanTraditional(): Promise<Convert> {
  converter ??= import("opencc-js/cn2t").then((m) => m.Converter({ from: "cn", to: "twp" }) as Convert);
  return converter;
}

export async function convertAll(texts: string[]): Promise<string[]> {
  const c = await toTaiwanTraditional();
  return texts.map((t) => c(t));
}
