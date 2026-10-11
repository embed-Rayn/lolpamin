import { describe, expect, it } from "vitest";
import { discordRiotHint } from "./riot-hint";


describe("discordRiotHint", () => {
  it("takes the second segment as the riot id", () => {
    expect(discordRiotHint("김우성/우성정글#KR1/정글").riotId).toBe("우성정글#KR1");
  });

  it("maps the korean position words onto replay positions", () => {
    expect(discordRiotHint("김우성/우성정글#KR1/정글").positions).toEqual(["JUNGLE"]);
    expect(discordRiotHint("박병준/늑구#KR1/탑,미드").positions).toEqual(["TOP", "MIDDLE"]);
    expect(discordRiotHint("이수민/수민#KR1/원딜 서폿").positions).toEqual(["BOTTOM", "UTILITY"]);
  });

  it("treats 올포지션 as every position", () => {
    expect(discordRiotHint("김민준/민준#KR1/올").positions).toEqual([
      "TOP",
      "JUNGLE",
      "MIDDLE",
      "BOTTOM",
      "UTILITY",
    ]);
  });

  it("returns no hint when the display name has no segments", () => {
    expect(discordRiotHint("dohyun_kr")).toEqual({ riotId: null, positions: [] });
  });

  it("ignores a position segment it does not recognise", () => {
    expect(discordRiotHint("김민준/민준#KR1/아무거나").positions).toEqual([]);
  });
});
