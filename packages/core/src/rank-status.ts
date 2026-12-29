// Who gets a rank number on the boards. See
// docs/superpowers/specs/2026-12-28-trueskill-season-design.md, chapter 7.
// Computed on every read and never stored, so `now` is always passed in.

/** Fewer counted games than this and the rating is too uncertain to rank. */
export const PLACEMENT_GAMES = 10;
/** A rank cannot be held by sitting out: this long without a game takes it away. */
export const REST_DAYS = 14;

const DAY_MS = 86_400_000;

export type RankStatus = "UNPLAYED" | "PLACEMENT" | "RESTING" | "RANKED";

/** `playedCount` and `lastPlayedAt` are of one mode's counted games. */
export function rankStatus(playedCount: number, lastPlayedAt: Date | null, now: Date): RankStatus {
  if (playedCount === 0 || lastPlayedAt === null) return "UNPLAYED";
  if (playedCount < PLACEMENT_GAMES) return "PLACEMENT";
  return now.getTime() - lastPlayedAt.getTime() >= REST_DAYS * DAY_MS ? "RESTING" : "RANKED";
}

export interface RankBadge {
  kind: "PLACEMENT" | "GAMES" | "RESTING";
  label: string;
}

export function rankBadges(status: RankStatus, playedCount: number): RankBadge[] {
  if (status === "UNPLAYED") return [];
  if (status === "PLACEMENT") return [{ kind: "PLACEMENT", label: `배치 ${playedCount}/${PLACEMENT_GAMES}` }];
  const badges: RankBadge[] = [];
  // Only the higher milestone is shown.
  const milestone = [100, 50].find((games) => playedCount >= games);
  if (milestone) badges.push({ kind: "GAMES", label: `${milestone}판` });
  if (status === "RESTING") badges.push({ kind: "RESTING", label: "휴식" });
  return badges;
}

/** Unique ranks 1..n over RANKED members only: mmr descending, ties by id. */
export function assignRanks(members: Array<{ id: string; mmr: number; status: RankStatus }>): Map<string, number> {
  const ranked = members
    .filter((member) => member.status === "RANKED")
    .sort((a, b) => b.mmr - a.mmr || a.id.localeCompare(b.id));
  return new Map(ranked.map((member, index) => [member.id, index + 1]));
}
