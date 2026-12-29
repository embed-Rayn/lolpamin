import { calculateSkillGame, type SkillRating } from "@lolpamin/core";

/**
 * The MMR each assigned member would end on if the admin saved right now — the upload
 * preview's stand-in for GameParticipant.mmrBefore/mmrAfter, which do not exist yet.
 * Uses the same calculation the save uses. While one team has no member assigned the
 * change is undefined (the save would refuse too), so members show their current
 * rating with mmrAfter null.
 */
export function previewReplayMmr(input: {
  assignments: Array<{ team: "BLUE" | "RED"; memberId: string | null }>;
  ratingOf: (memberId: string) => SkillRating;
  winner: "BLUE" | "RED";
}): Map<string, { mmrBefore: number; mmrAfter: number | null }> {
  const ids = (team: "BLUE" | "RED") =>
    input.assignments.filter((a) => a.team === team && a.memberId !== null).map((a) => a.memberId!);
  const blue = ids("BLUE");
  const red = ids("RED");

  const result = new Map<string, { mmrBefore: number; mmrAfter: number | null }>();
  if (blue.length === 0 || red.length === 0) {
    for (const id of [...blue, ...red]) result.set(id, { mmrBefore: input.ratingOf(id).mmr, mmrAfter: null });
    return result;
  }

  const game = calculateSkillGame({
    blue: blue.map(input.ratingOf),
    red: red.map(input.ratingOf),
    winner: input.winner,
  });
  blue.forEach((id, i) => result.set(id, { mmrBefore: input.ratingOf(id).mmr, mmrAfter: game.blue[i].mmr }));
  red.forEach((id, i) => result.set(id, { mmrBefore: input.ratingOf(id).mmr, mmrAfter: game.red[i].mmr }));
  return result;
}
