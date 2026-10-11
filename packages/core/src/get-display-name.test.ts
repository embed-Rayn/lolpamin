import { describe, expect, it } from "vitest";
import { getDisplayName } from "./get-display-name";

describe("getDisplayName", () => {
  it("prefers the hand-entered real name", () => {
    expect(getDisplayName({ realName: "박병준", discordDisplayName: "늑구", discordHandle: "k._.dj" })).toBe(
      "박병준",
    );
  });

  // 핸들보다 별명이 먼저다. "k._.dj"로는 누구인지 알 수 없다.
  it("falls back to the server nickname, which a person can actually recognise", () => {
    expect(getDisplayName({ realName: null, discordDisplayName: "늑구", discordHandle: "k._.dj" })).toBe("늑구");
  });

  it("falls back to the handle only when there is no nickname", () => {
    expect(getDisplayName({ realName: null, discordDisplayName: null, discordHandle: "k._.dj" })).toBe("k._.dj");
  });

  it("says so plainly when nothing identifies the member", () => {
    expect(getDisplayName({ realName: null, discordDisplayName: null, discordHandle: null })).toBe("이름 미확인");
  });
});
