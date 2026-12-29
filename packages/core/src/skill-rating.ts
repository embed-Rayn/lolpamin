// Two-team TrueSkill. See docs/superpowers/specs/2026-12-28-trueskill-season-design.md, chapter 4.
// The constants live in code on purpose: changing one mid-season would make the
// ratings before and after it incomparable.
import type { MemberTier } from "@lolpamin/db";
import { tierScore } from "./tier";

export const BASE_RATING = 1200;
/** Start rating gap between two adjacent tiers. */
export const TIER_STEP = 10;
/** tierScore of Emerald 4, the tier that starts at BASE_RATING. */
export const BASE_TIER_SCORE = 17;
export const START_SIGMA = 250;
/** How much of a single game is luck. */
export const BETA = 465;
/** Added to sigma every game so a rating never settles completely. */
export const TAU = 4;
export const TEAM_SIZE = 5;
/** The boards colour a rating gold at and above this. */
export const GOLD_RATING = 1400;

export interface SkillRating {
  mmr: number;
  sigma: number;
}

export interface SkillGameInput {
  blue: SkillRating[];
  red: SkillRating[];
  winner: "BLUE" | "RED";
}

export interface SkillGameResult {
  blue: SkillRating[];
  red: SkillRating[];
  expectedBlueWinRate: number;
}

export function startRating(tier: MemberTier): number {
  // UNRANKED comes first: IRON also scores 0, but an unranked member is unknown, not weak.
  if (tier === "UNRANKED") return BASE_RATING;
  return BASE_RATING + TIER_STEP * (tierScore(tier) - BASE_TIER_SCORE);
}

export function softResetRating(mmr: number, tier: MemberTier): number {
  return Math.round((mmr + startRating(tier)) / 2);
}

function normalPdf(x: number): number {
  return Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
}

// Numerical Recipes' Chebyshev fit. Its error is relative (< 1.2e-7), so the tiny
// values in the tail stay usable as a divisor, unlike an absolute-error fit.
function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const ans =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? ans : 2 - ans;
}

function normalCdf(x: number): number {
  return erfc(-x / Math.SQRT2) / 2;
}

// phi/Phi turns into 0/0 far out in the tail; past -30 its asymptote is used instead.
function meanShift(t: number): number {
  return t < -30 ? -t - 1 / t : normalPdf(t) / normalCdf(t);
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** Ratings after the game, in the same order as the input. */
export function calculateSkillGame({ blue, red, winner }: SkillGameInput): SkillGameResult {
  for (const team of [blue, red]) {
    if (team.length === 0) throw new Error("Both teams must have at least one player");
    if (team.length > TEAM_SIZE) throw new Error(`A team can have at most ${TEAM_SIZE} players`);
  }

  const widen = (p: SkillRating) => ({ mmr: p.mmr, sigma: Math.min(START_SIGMA, Math.hypot(p.sigma, TAU)) });
  const blueNow = blue.map(widen);
  const redNow = red.map(widen);

  // Empty seats count as newcomers, otherwise a team recorded with four members
  // reads as far weaker than it was. They only take part in the arithmetic.
  const fill = (team: SkillRating[]) => [
    ...team,
    ...Array.from({ length: TEAM_SIZE - team.length }, () => ({ mmr: BASE_RATING, sigma: START_SIGMA })),
  ];
  const blueSeats = fill(blueNow);
  const redSeats = fill(redNow);

  const c = Math.sqrt(2 * TEAM_SIZE * BETA ** 2 + sum([...blueSeats, ...redSeats].map((p) => p.sigma ** 2)));
  const blueLead = (sum(blueSeats.map((p) => p.mmr)) - sum(redSeats.map((p) => p.mmr))) / c;
  const t = winner === "BLUE" ? blueLead : -blueLead;
  const v = meanShift(t);
  const w = Math.min(1, Math.max(0, v * (v + t)));

  const update = (p: SkillRating, won: boolean): SkillRating => {
    const variance = p.sigma ** 2;
    return {
      mmr: Math.round(p.mmr + (won ? 1 : -1) * (variance / c) * v),
      sigma: p.sigma * Math.sqrt(1 - (variance / c ** 2) * w),
    };
  };

  return {
    blue: blueNow.map((p) => update(p, winner === "BLUE")),
    red: redNow.map((p) => update(p, winner === "RED")),
    expectedBlueWinRate: normalCdf(blueLead),
  };
}
