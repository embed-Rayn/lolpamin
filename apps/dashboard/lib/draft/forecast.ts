import { calculateSkillGame, type DraftSide } from "@lolpamin/core";
import type { Candidate } from "./candidates";

export interface LineupForecast {
  expectedBlueWinRate: number;
  rows: Array<{ key: string; name: string; side: DraftSide; onWin: number; onLoss: number }>; // blue first, members only
}

type RatedCandidate = Candidate & { sigma: number };

function isRated(candidate: Candidate): candidate is RatedCandidate {
  return candidate.sigma !== null;
}

// Runs the same calculation as a save, so guests are left out instead of passed in with their
// typed MMR: a recorded game has no row for them and their seat counts as an outsider.
export function forecastLineup(blue: Candidate[], red: Candidate[]): LineupForecast | null {
  const sides = { blue: blue.filter(isRated), red: red.filter(isRated) };
  if (sides.blue.length === 0 || sides.red.length === 0) return null;

  const rating = (c: RatedCandidate) => ({ mmr: c.mmr, sigma: c.sigma });
  const teams = { blue: sides.blue.map(rating), red: sides.red.map(rating) };
  const blueWins = calculateSkillGame({ ...teams, winner: "BLUE" });
  const redWins = calculateSkillGame({ ...teams, winner: "RED" });

  const rows = (side: DraftSide): LineupForecast["rows"] => {
    const [won, lost] = side === "blue" ? [blueWins, redWins] : [redWins, blueWins];
    return sides[side].map((c, index) => ({
      key: c.key,
      name: c.name,
      side,
      onWin: won[side][index].mmr - c.mmr,
      onLoss: lost[side][index].mmr - c.mmr,
    }));
  };

  return { expectedBlueWinRate: blueWins.expectedBlueWinRate, rows: [...rows("blue"), ...rows("red")] };
}
