import { prisma } from "@/lib/prisma";
import { getCountedGameFilter } from "./counted-games";
import { getDisplayName } from "@lolpamin/core";
import type { MemberTier } from "@lolpamin/db";

export interface LinkedMemberOption {
  id: string;
  name: string;
  // 서버 별명. 핸들("dohyun_kr")은 디코 아이디라 사람을 알아볼 수 없으므로 별명을 먼저
  // 본다 — queries/members.ts의 displayDiscordName과 같은 규칙이다. 리플레이로만 확인된
  // 회원은 디코가 아예 없어 "(디코 없음)"이 된다.
  discordName: string;
  mmr: number;
  wins: number;
  losses: number;
  // 팀짜기 화면이 쓰는 값. 점수는 저장하지 않고 tierScore로 계산한다.
  tier: MemberTier;
  riotId: string | null;
  // 칼바람 트랙. 추첨 화면 등이 모드에 따라 이쪽과 협곡 값을 오간다.
  aramMmr: number;
  aramWins: number;
  aramLosses: number;
}

export async function getLinkedMembers(): Promise<LinkedMemberOption[]> {
  const members = await prisma.member.findMany({
    where: {
      OR: [
        // 회원은 길드 임포트로만 생기므로 보통 이쪽이다.
        { discordUserId: { not: null } },
        // saveGameResult와 같은 완화다. 리플레이가 "그 사람이 그 경기를 뛰었다"는 1차
        // 증거라서, 라이엇 계정이 붙은 회원은 수동 입력 화면에도 보여야 한다.
        { riotAccounts: { some: {} } },
      ],
    },
    orderBy: { mmr: "desc" },
  });

  // 되돌린 판과 리셋 이전 판은 승/패에 넣지 않는다(getCountedGameFilter 참고). 빼지
  // 않으면 MMR만 움직이고 전적은 그대로여서 같은 화면 안에서 두 숫자가 어긋난다.
  const countedGame = await getCountedGameFilter(prisma);
  const participations = await prisma.gameParticipant.findMany({
    where: { memberId: { in: members.map((m) => m.id) }, gameResult: countedGame },
    select: { memberId: true, team: true, gameResult: { select: { winner: true, mode: true } } },
  });

  const record = new Map(
    members.map((m) => [m.id, { wins: 0, losses: 0, aramWins: 0, aramLosses: 0 }]),
  );
  for (const p of participations) {
    const tally = record.get(p.memberId);
    if (!tally) continue;
    const isWin = p.team === p.gameResult.winner;
    if (p.gameResult.mode === "ARAM") {
      if (isWin) tally.aramWins += 1; else tally.aramLosses += 1;
    } else {
      if (isWin) tally.wins += 1; else tally.losses += 1;
    }
  }

  return members.map((m) => ({
    id: m.id,
    name: getDisplayName(m),
    discordName: m.discordDisplayName ?? m.discordHandle ?? m.discordUserId ?? "(디코 없음)",
    mmr: m.mmr,
    tier: m.tier,
    riotId: m.riotId,
    aramMmr: m.aramMmr,
    ...record.get(m.id)!,
  }));
}
