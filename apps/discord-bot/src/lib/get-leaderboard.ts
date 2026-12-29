import type { GameMode, PrismaClient } from "@lolpamin/db";
import { getStandings } from "./get-standings";

export interface LeaderboardEntry {
  rank: number;
  name: string;
  mmr: number;
}

export async function getLeaderboard(
  prisma: PrismaClient,
  limit: number,
  mode: GameMode = "RIFT"
): Promise<LeaderboardEntry[]> {
  const standings = await getStandings(prisma, mode);

  return standings.flatMap(({ rank, name, mmr }) => (rank === null ? [] : [{ rank, name, mmr }])).slice(0, limit);
}
