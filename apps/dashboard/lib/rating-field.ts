import type { GameMode } from "@lolpamin/db";

export const RATING_MODES: GameMode[] = ["RIFT", "ARAM"];

export function ratingField(mode: GameMode): "mmr" | "aramMmr" {
  return mode === "ARAM" ? "aramMmr" : "mmr";
}

export function sigmaField(mode: GameMode): "mmrSigma" | "aramMmrSigma" {
  return mode === "ARAM" ? "aramMmrSigma" : "mmrSigma";
}
