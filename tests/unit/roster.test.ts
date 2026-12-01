import { describe, expect, it } from "vitest";
import { PHOTO_CAPTION_RULES, parseRoster, rosterLines } from "../../worker/lib/generation/roster";

describe("context.speakers roster", () => {
  it("keeps a plain roster that parseSpeakerMap alone would drop", () => {
    const r = parseRoster("Naval、Garry Tan（Y Combinator）, Daniel Francis，Farbood Nivi");
    expect(r.map.size).toBe(0);
    expect(r.names).toEqual(["Naval", "Garry Tan（Y Combinator）", "Daniel Francis", "Farbood Nivi"]);
    const lines = rosterLines("Naval、Garry Tan").join("\n");
    expect(lines).toContain("與會者名單（使用者提供，以這個寫法為準）：Naval、Garry Tan");
    expect(lines).toContain("沒有對應標籤");
  });

  it("uses the label map when given, without duplicating names", () => {
    const r = parseRoster("1=方方, 2=念誠, 阿哲");
    expect([...r.map]).toEqual([["1", "方方"], ["2", "念誠"]]);
    expect(r.names).toEqual(["方方", "念誠", "阿哲"]);
    expect(rosterLines("1=方方, 2=念誠").join("\n")).toContain("講者標籤對應（使用者確認過）：1=方方、2=念誠");
  });

  it("an empty roster forbids guessing names", () => {
    expect(rosterLines("").join("\n")).toContain("不要自己猜誰是誰");
  });

  it("photo captions must follow the photo's timestamp and never guess identities", () => {
    expect(PHOTO_CAPTION_RULES).toContain("不要替照片裡的人指認身分");
    expect(PHOTO_CAPTION_RULES).toMatch(/那個時間點前後逐字稿裡正在談的內容/);
  });
});
