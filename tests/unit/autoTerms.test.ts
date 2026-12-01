import { describe, expect, it } from "vitest";
import { autoTerms } from "../../worker/lib/stt/autoTerms";

describe("auto Soniox terms from slides and file names (Phase 17 §2.4)", () => {
  it("keeps names, products, acronyms and quoted CJK names; user terms first; no stop words", () => {
    const t = autoTerms({
      userTerms: ["方方"],
      filenames: ["2026-07-02 Naval Podcast_Live in the Future.m4a", "IMG_0042.jpg", "Cloudflare 遷移計畫 v3.pptx"],
      slidesText: "# deck.pptx\n## 第 1 頁\nGarry Tan at Y Combinator talks about GPT-5 and NewebPay.\nThe agenda: AGI, open source.\n書名『被討厭的勇氣』",
    });
    expect(t[0]).toBe("方方");
    for (const w of ["Naval", "Podcast", "Cloudflare", "遷移計畫", "Garry Tan", "Y Combinator", "GPT-5", "NewebPay", "AGI", "被討厭的勇氣"]) expect(t, w).toContain(w);
    for (const w of ["The", "IMG", "0042", "2026-07-02", "v3", "deck.pptx"]) expect(t, w).not.toContain(w);
  });
  it("dedupes case-insensitively and caps the list", () => {
    const t = autoTerms({ userTerms: ["openai"], slidesText: Array.from({ length: 300 }, (_, i) => `Brand${i} OpenAI`).join(" "), max: 50 });
    expect(t.filter((x) => x.toLowerCase() === "openai")).toHaveLength(1);
    expect(t).toHaveLength(50);
  });
});
