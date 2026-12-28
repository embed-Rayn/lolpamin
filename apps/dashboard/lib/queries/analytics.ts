import type { GameMode, PrismaClient } from "@lolpamin/db";
import { gameDayKey, getDisplayName, parseDateKey, type AnalyticsMember, type AnalyticsSeat } from "@lolpamin/core";

// The /analytics URL. A date range wins over a season; null everywhere means all time.
export interface AnalyticsFilter {
  mode: GameMode;
  season: number | null; // 1-based, oldest first
  from: string | null; // game days, both inclusive
  to: string | null;
}

export interface AnalyticsSeason {
  number: number;
  from: string | null; // null before any game was recorded
  to: string | null; // null while it is running
}

export interface AnalyticsData {
  members: AnalyticsMember[];
  seats: AnalyticsSeat[];
  gameCount: number;
  seasons: AnalyticsSeason[];
  // The filter as applied: a season that does not exist falls back to all time.
  filter: AnalyticsFilter;
  windows: { recent: { from: string; to: string }; previous: { from: string; to: string } };
}

const WINDOW_DAYS = 28;

export function parseAnalyticsFilter(params: Record<string, string | string[] | undefined>): AnalyticsFilter {
  const one = (key: string) => {
    const value = params[key];
    return typeof value === "string" ? value : undefined;
  };
  const mode: GameMode = one("mode") === "ARAM" ? "ARAM" : "RIFT";
  let from = parseDateKey(one("from"));
  let to = parseDateKey(one("to"));
  if (from !== null && to !== null && from > to) [from, to] = [to, from];
  if (from !== null || to !== null) return { mode, season: null, from, to };
  const season = one("season");
  return { mode, season: season !== undefined && /^[1-9]\d{0,3}$/.test(season) ? Number(season) : null, from, to };
}

function addDays(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Live internal games as seats of the chosen period, plus each member's game counts in the
 * last 28 days and the 28 before. The windows end at the period's last day but ignore its
 * start, so a season's first week still has something to compare with.
 *
 * A season is cut by createdAt like every other record (counted-games.ts); dates and windows
 * by the game day of playedAt. Every game is read once and sorted out here — a few hundred
 * rows — because the period, both windows and the other mode all need overlapping slices.
 */
export async function getAnalyticsData(
  prisma: PrismaClient,
  requested: AnalyticsFilter,
  now: Date = new Date(),
): Promise<AnalyticsData> {
  const [resets, games] = await Promise.all([
    prisma.ratingReset.findMany({ orderBy: { resetAt: "asc" }, select: { resetAt: true } }),
    prisma.gameResult.findMany({
      where: { cancelledAt: null, kind: "INTERNAL" },
      orderBy: { playedAt: "asc" },
      select: {
        id: true,
        mode: true,
        winner: true,
        playedAt: true,
        createdAt: true,
        participants: {
          select: {
            memberId: true,
            team: true,
            member: {
              select: {
                realName: true, discordHandle: true, kakaoNickname: true, tier: true, peakTier: true, mergedIntoId: true,
              },
            },
          },
        },
      },
    }),
  ]);

  const today = gameDayKey(now);
  const firstDay = games.length > 0 ? gameDayKey(games[0].playedAt) : null;
  const seasons: AnalyticsSeason[] = Array.from({ length: resets.length + 1 }, (_, i) => ({
    number: i + 1,
    from: i === 0 ? firstDay : gameDayKey(resets[i - 1].resetAt),
    to: i < resets.length ? gameDayKey(resets[i].resetAt) : null,
  }));

  const season = requested.season !== null && requested.season <= seasons.length ? requested.season : null;
  const filter = { ...requested, season };
  const after = season !== null && season > 1 ? resets[season - 2].resetAt : null;
  const until = season !== null && season <= resets.length ? resets[season - 1].resetAt : null;

  let anchor = today;
  if (until) anchor = gameDayKey(until);
  else if (filter.to !== null && filter.to < today) anchor = filter.to;
  const recentFrom = addDays(anchor, 1 - WINDOW_DAYS);
  const previousFrom = addDays(recentFrom, -WINDOW_DAYS);

  const members = new Map<string, AnalyticsMember>();
  const seats: AnalyticsSeat[] = [];
  const periodGames = new Set<string>();
  const shown = new Set<string>();
  for (const game of games) {
    const day = gameDayKey(game.playedAt);
    const sameMode = game.mode === filter.mode;
    const inPeriod =
      sameMode &&
      (after === null || game.createdAt > after) &&
      (until === null || game.createdAt <= until) &&
      (filter.from === null || day >= filter.from) &&
      (filter.to === null || day <= filter.to);
    const inRecent = day >= recentFrom && day <= anchor;
    const inPrevious = day >= previousFrom && day < recentFrom;
    if (inPeriod) periodGames.add(game.id);

    for (const p of game.participants) {
      if (p.member.mergedIntoId !== null) continue;
      const m = members.get(p.memberId) ?? {
        id: p.memberId,
        name: getDisplayName(p.member),
        tier: p.member.tier,
        peakTier: p.member.peakTier,
        recent: 0,
        previous: 0,
        otherRecent: 0,
        otherPrevious: 0,
        lastPlayed: null,
      };
      members.set(m.id, m);
      if (inRecent) m[sameMode ? "recent" : "otherRecent"] += 1;
      if (inPrevious) m[sameMode ? "previous" : "otherPrevious"] += 1;
      // Games come oldest first, so the last one written is the latest.
      if (sameMode && day <= anchor) m.lastPlayed = day;
      if (inPeriod) seats.push({ gameId: game.id, day, memberId: m.id, team: p.team, win: p.team === game.winner });
      if (inPeriod || (sameMode && (inRecent || inPrevious))) shown.add(m.id);
    }
  }

  return {
    members: [...members.values()].filter((m) => shown.has(m.id)).sort((a, b) => a.name.localeCompare(b.name, "ko")),
    seats,
    gameCount: periodGames.size,
    seasons,
    filter,
    windows: {
      recent: { from: recentFrom, to: anchor },
      previous: { from: previousFrom, to: addDays(recentFrom, -1) },
    },
  };
}
