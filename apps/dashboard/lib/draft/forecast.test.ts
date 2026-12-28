import { describe, expect, it } from "vitest";
import { calculateSkillGame, draftReducer, emptyDraft } from "@lolpamin/core";
import type { DraftPoolMember } from "@/lib/queries/draft-pool";
import { buildCandidates, guestKey, memberKey, seatedCandidates, type Candidate, type Guest } from "./candidates";
import { forecastLineup } from "./forecast";

const member = (id: string, mmr: number): DraftPoolMember => ({
  id, name: id, mmr, mmrSigma: 250, tier: "UNRANKED", peakTier: "UNRANKED", wins: 0, losses: 0,
  mainLane: null, subLane: null, riotId: null, extraAccounts: 0, masteries: [],
});

const ids = (prefix: string) => [1, 2, 3, 4, 5].map((n) => `${prefix}${n}`);
const pool = [...ids("b").map((id) => member(id, 1240)), ...ids("r").map((id) => member(id, 1120))];

function team(prefix: string, guests: Guest[] = []): Candidate[] {
  return buildCandidates(pool, ids(prefix), guests);
}

const guest: Guest = { name: "손님", mmr: 2000, mainLane: null, subLane: null };
const onlyGuest = buildCandidates([], [], [guest]);

describe("forecastLineup", () => {
  it("gives each member the change the save would store", () => {
    // One member a side; the four other seats are outsiders.
    const forecast = forecastLineup(team("b").slice(0, 1), team("r").slice(0, 1))!;

    const saved = (winner: "BLUE" | "RED") =>
      calculateSkillGame({ blue: [{ mmr: 1240, sigma: 250 }], red: [{ mmr: 1120, sigma: 250 }], winner });
    expect(forecast.expectedBlueWinRate).toBe(saved("BLUE").expectedBlueWinRate);
    expect(forecast.rows).toEqual([
      { key: memberKey("b1"), name: "b1", side: "blue", onWin: 28, onLoss: -32 },
      { key: memberKey("r1"), name: "r1", side: "red", onWin: 32, onLoss: -28 },
    ]);
    expect([saved("BLUE").blue[0].mmr, saved("RED").blue[0].mmr]).toEqual([1268, 1208]);
    expect([saved("RED").red[0].mmr, saved("BLUE").red[0].mmr]).toEqual([1152, 1092]);
  });

  it("lists every seated member, blue first", () => {
    const rows = forecastLineup(team("b"), team("r"))!.rows;
    expect(rows.map((r) => r.side)).toEqual([...Array(5).fill("blue"), ...Array(5).fill("red")]);
    expect(rows.map((r) => r.name)).toEqual([...ids("b"), ...ids("r")]);
  });

  it("treats a guest as an outsider whatever MMR was typed", () => {
    const blue = team("b").slice(0, 4);
    expect(forecastLineup([...blue, ...onlyGuest], team("r"))).toEqual(forecastLineup(blue, team("r")));
  });

  it("is null until both teams seat a member", () => {
    expect(forecastLineup([], team("r"))).toBeNull();
    expect(forecastLineup(team("b"), [])).toBeNull();
    expect(forecastLineup(onlyGuest, team("r"))).toBeNull();
  });
});

describe("seatedCandidates", () => {
  it("drops a seat whose member left the pool", () => {
    const prefs = { mainLane: null, subLane: null };
    let state = draftReducer(emptyDraft(), { type: "setCaptain", side: "blue", key: memberKey("b1"), prefs });
    state = draftReducer(state, { type: "setCaptain", side: "red", key: guestKey("gone"), prefs });
    const byKey = new Map(team("b").map((c) => [c.key, c]));
    expect(seatedCandidates(state, "blue", byKey).map((c) => c.key)).toEqual([memberKey("b1")]);
    expect(seatedCandidates(state, "red", byKey)).toEqual([]);
  });
});
