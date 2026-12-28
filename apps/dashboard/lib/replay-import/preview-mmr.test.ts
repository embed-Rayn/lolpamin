import { describe, expect, it } from "vitest";
import { calculateSkillGame } from "@lolpamin/core";
import { previewReplayMmr } from "./preview-mmr";

const ratings = {
  a: { mmr: 1000, sigma: 250 },
  b: { mmr: 1100, sigma: 250 },
  c: { mmr: 1200, sigma: 250 },
};
const ratingOf = (id: string) => ratings[id as keyof typeof ratings];

describe("previewReplayMmr", () => {
  it("applies the same per-member change the save will", () => {
    const preview = previewReplayMmr({
      assignments: [
        { team: "BLUE", memberId: "a" },
        { team: "BLUE", memberId: "b" },
        { team: "RED", memberId: "c" },
        { team: "RED", memberId: null },
      ],
      ratingOf,
      winner: "RED",
    });

    const game = calculateSkillGame({ blue: [ratings.a, ratings.b], red: [ratings.c], winner: "RED" });
    expect(preview.get("a")).toEqual({ mmrBefore: 1000, mmrAfter: game.blue[0].mmr });
    expect(preview.get("b")).toEqual({ mmrBefore: 1100, mmrAfter: game.blue[1].mmr });
    expect(preview.get("c")).toEqual({ mmrBefore: 1200, mmrAfter: game.red[0].mmr });
    expect(preview.size).toBe(3);
  });

  it("shows current mmr without a change while one team has no member yet", () => {
    // calculateSkillGame throws on an empty team; the form must not crash mid-assignment.
    const preview = previewReplayMmr({
      assignments: [
        { team: "BLUE", memberId: "a" },
        { team: "RED", memberId: null },
      ],
      ratingOf,
      winner: "BLUE",
    });

    expect(preview.get("a")).toEqual({ mmrBefore: 1000, mmrAfter: null });
  });
});
