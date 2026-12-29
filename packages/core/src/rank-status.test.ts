import { describe, expect, it } from "vitest";
import { assignRanks, PLACEMENT_GAMES, rankBadges, rankStatus, REST_DAYS } from "./rank-status";

const now = new Date("2027-02-01T12:00:00Z");
const ago = (days: number, ms = 0) => new Date(now.getTime() - days * 86_400_000 + ms);

describe("rankStatus", () => {
  it("uses the agreed thresholds", () => {
    expect(PLACEMENT_GAMES).toBe(10);
    expect(REST_DAYS).toBe(14);
  });

  it.each([
    [0, null, "UNPLAYED"],
    [1, ago(0), "PLACEMENT"],
    [9, ago(30), "PLACEMENT"],
    [10, ago(0), "RANKED"],
    [10, ago(13), "RANKED"],
    [10, ago(14, 1), "RANKED"],
    [10, ago(14), "RESTING"],
  ] as const)("%i games, last played %s is %s", (playedCount, lastPlayedAt, status) => {
    expect(rankStatus(playedCount, lastPlayedAt, now)).toBe(status);
  });
});

describe("rankBadges", () => {
  it.each([
    ["PLACEMENT", 3, ["배치 3/10"]],
    ["RANKED", 49, []],
    ["RANKED", 50, ["50판"]],
    ["RANKED", 99, ["50판"]],
    ["RANKED", 100, ["100판"]],
    ["RESTING", 61, ["50판", "휴식"]],
    ["RESTING", 12, ["휴식"]],
    ["UNPLAYED", 0, []],
  ] as const)("%s with %i games", (status, playedCount, labels) => {
    expect(rankBadges(status, playedCount).map((badge) => badge.label)).toEqual(labels);
  });
});

describe("assignRanks", () => {
  it("ranks only RANKED members and never repeats a number", () => {
    const ranks = assignRanks([
      { id: "b", mmr: 1300, status: "RANKED" },
      { id: "a", mmr: 1300, status: "RANKED" },
      { id: "c", mmr: 1500, status: "PLACEMENT" },
      { id: "d", mmr: 1400, status: "RESTING" },
    ]);
    expect([...ranks]).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });
});
