import type { GameMode, PrismaClient } from "@lolpamin/db";
import { assignRanks, getDisplayName, PLACEMENT_GAMES, rankStatus, type RankStatus } from "@lolpamin/core";
import { getCountedGameFilter } from "./get-game-count";

export interface Standing {
  memberId: string;
  name: string;
  // 저장된 값. 보드는 0판 회원을 0으로 띄우지만 봇은 그대로 보여주고 라벨만 다르다.
  mmr: number;
  playedCount: number;
  status: RankStatus;
  rank: number | null;
}

/**
 * 모드별 전체 활성 회원의 순위표, MMR 내림차순·id 순.
 *
 * 보드와 같은 규칙이어야 두 화면이 같은 순위를 말한다. 봇은 대시보드의 lib을 가져다 쓸 수
 * 없어서 apps/dashboard/lib/queries/members.ts의 tallyRecords·getMemberListData를 여기서
 * 다시 세운다.
 */
export async function getStandings(prisma: PrismaClient, mode: GameMode, now: Date = new Date()): Promise<Standing[]> {
  const members = await prisma.member.findMany({
    where: { mergedIntoId: null },
    include: { absorbed: { select: { id: true } } },
  });
  const participations = await prisma.gameParticipant.findMany({
    where: { gameResult: { ...(await getCountedGameFilter(prisma)), mode } },
    select: { memberId: true, gameResult: { select: { playedAt: true } } },
  });

  const byRow = new Map<string, Date[]>();
  for (const p of participations) {
    const dates = byRow.get(p.memberId);
    if (dates) dates.push(p.gameResult.playedAt);
    else byRow.set(p.memberId, [p.gameResult.playedAt]);
  }

  const standings = members.map((m) => {
    // 흡수한 행에 남은 참가 기록도 생존자의 것이다.
    const playedAt = [m, ...m.absorbed].flatMap((row) => byRow.get(row.id) ?? []);
    // 입력 순서가 아니라 playedAt 중 가장 늦은 것 — 리플레이는 며칠 뒤에 올라올 수 있다.
    const lastPlayedAt = playedAt.reduce<Date | null>((last, date) => (!last || date > last ? date : last), null);
    return {
      memberId: m.id,
      name: getDisplayName(m),
      mmr: mode === "ARAM" ? m.aramMmr : m.mmr,
      playedCount: playedAt.length,
      status: rankStatus(playedAt.length, lastPlayedAt, now),
    };
  });

  const ranks = assignRanks(standings.map((s) => ({ id: s.memberId, mmr: s.mmr, status: s.status })));

  return standings
    .sort((a, b) => b.mmr - a.mmr || a.memberId.localeCompare(b.memberId))
    .map((s) => ({ ...s, rank: ranks.get(s.memberId) ?? null }));
}

export function standingLabel(s: Pick<Standing, "status" | "playedCount" | "rank">): string {
  switch (s.status) {
    case "RANKED":
      return `전체 ${s.rank}위`;
    case "PLACEMENT":
      return `배치 중 ${s.playedCount}/${PLACEMENT_GAMES}`;
    case "RESTING":
      return "휴식 중";
    case "UNPLAYED":
      return "아직 경기 없음";
  }
}
