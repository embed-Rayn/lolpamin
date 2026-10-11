import { describe, expect, it } from "vitest";
import { normalizeForMatch } from "./normalize-for-match";

describe("normalizeForMatch", () => {
  it("folds case so two spellings of one Riot ID compare equal", () => {
    expect(normalizeForMatch("PinkTaricBoy")).toBe(normalizeForMatch("pinktaricboy"));
  });

  it("drops whitespace and the punctuation people sprinkle into nicknames", () => {
    expect(normalizeForMatch("Pink Taric Boy#KR2")).toBe("pinktaricboykr2");
    expect(normalizeForMatch("늑_구.1#kr1")).toBe("늑구1kr1");
  });

  it("leaves an already-normal value alone", () => {
    expect(normalizeForMatch("abc123")).toBe("abc123");
  });

  it("returns an empty string for an all-punctuation value", () => {
    expect(normalizeForMatch(" #._- ")).toBe("");
  });
});
