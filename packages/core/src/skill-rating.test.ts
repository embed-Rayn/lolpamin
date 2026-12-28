import { describe, expect, it } from "vitest";
import { calculateSkillGame, softResetRating, startRating } from "./skill-rating";

const team = (mmr: number, sigma: number, n = 5) => Array.from({ length: n }, () => ({ mmr, sigma }));

describe("startRating", () => {
  it.each([["IRON", 1030], ["GOLD_4", 1120], ["EMERALD_4", 1200], ["DIAMOND_4", 1240],
    ["MASTER_600_800", 1310], ["MASTER_1000_PLUS", 1330], ["UNRANKED", 1200]] as const)("%s → %i", (tier, r) =>
    expect(startRating(tier)).toBe(r));
});

it("softResetRating is the midpoint to the member's own start", () => {
  expect(softResetRating(1484, "DIAMOND_4")).toBe(1362);
  expect(softResetRating(1000, "UNRANKED")).toBe(1100);
});

describe("calculateSkillGame", () => {
  it("moves even newcomers by 30", () => {
    const r = calculateSkillGame({ blue: team(1200, 250), red: team(1200, 250), winner: "BLUE" });
    expect(r.blue.map((p) => p.mmr)).toEqual([1230, 1230, 1230, 1230, 1230]);
    expect(r.red.map((p) => p.mmr)).toEqual([1170, 1170, 1170, 1170, 1170]);
    expect(r.blue[0].sigma).toBeCloseTo(248.209, 2);
    expect(r.expectedBlueWinRate).toBeCloseTo(0.5, 5);
  });
  it("fills empty seats with outsiders", () => {
    const r = calculateSkillGame({ blue: team(1300, 100, 4), red: team(1300, 100, 5), winner: "BLUE" });
    expect(r.expectedBlueWinRate).toBeCloseTo(0.4738, 3);
    expect([r.blue[0].mmr, r.red[0].mmr]).toEqual([1306, 1294]);
    expect([r.blue.length, r.red.length]).toEqual([4, 5]);
  });
  it("pays an upset more than an expected win", () => {
    const fav = calculateSkillGame({ blue: team(1300, 150), red: team(1100, 150), winner: "BLUE" });
    const dog = calculateSkillGame({ blue: team(1300, 150), red: team(1100, 150), winner: "RED" });
    expect([fav.blue[0].mmr, fav.red[0].mmr]).toEqual([1306, 1094]);
    expect([dog.blue[0].mmr, dog.red[0].mmr]).toEqual([1282, 1118]);
    expect(fav.expectedBlueWinRate).toBeCloseTo(0.7412, 3);
    expect(dog.expectedBlueWinRate).toBeCloseTo(0.7412, 3);
  });
  it("moves an uncertain member more than settled teammates", () => {
    const blue = [{ mmr: 1200, sigma: 250 }, ...team(1200, 80, 4)];
    const r = calculateSkillGame({ blue, red: team(1200, 80), winner: "BLUE" });
    expect(r.blue.map((p) => p.mmr)).toEqual([1233, 1203, 1203, 1203, 1203]);
    expect(r.red[0].mmr).toBe(1197);
  });
  it("never lets sigma pass 250", () => {
    const r = calculateSkillGame({ blue: team(1200, 250), red: team(1200, 250), winner: "BLUE" });
    for (const p of [...r.blue, ...r.red]) expect(p.sigma).toBeLessThan(250);
  });
  it.each([5000, 100000])("stays finite for an upset over a gap of %i", (gap) => {
    const r = calculateSkillGame({ blue: team(0, 250), red: team(gap, 250), winner: "BLUE" });
    for (const p of [...r.blue, ...r.red]) {
      expect(Number.isFinite(p.mmr)).toBe(true);
      expect(p.sigma).toBeGreaterThan(0);
      expect(p.sigma).toBeLessThanOrEqual(250);
    }
  });
  it("rejects an empty team and a team over five", () => {
    expect(() => calculateSkillGame({ blue: [], red: team(1200, 250), winner: "BLUE" })).toThrow("at least one player");
    expect(() => calculateSkillGame({ blue: team(1200, 250, 6), red: team(1200, 250), winner: "BLUE" })).toThrow("at most 5 players");
  });
});
