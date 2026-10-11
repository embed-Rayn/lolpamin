import { prisma } from "@/lib/prisma";
import {
  getInactiveMembers,
  lastQualifyingSessionEnd,
  LONG_INACTIVITY_THRESHOLD_DAYS,
  type VoiceSessionWindow,
} from "@lolpamin/core";
import { getCountedGameFilter } from "./counted-games";
import { toLocalDate } from "@/lib/local-date";

export interface InactiveRow {
  id: string;
  name: string;
  // 디스코드 서버 별명. 핸들("k._.dj")로는 사람을 알아볼 수 없어 별명을 먼저 본다.
  discordName: string;
  daysSinceActive: number;
  lastActiveDate: string;
  // 마지막으로 연속 한 시간을 채운 음성 체류의 끝. 자격을 갖춘 세션이 없으면 null.
  // lastActiveAt은 음성·경기·수동 입력 셋 중 어디서 왔는지 구별되지 않아서, 이 칸이
  // 없으면 운영자가 리포트의 근거를 알 수 없다.
  lastVoiceDate: string | null;
  mmr: number;
  gameCount: number;
}

export interface InactiveReportData {
  rows: InactiveRow[];
  totalInactive: number;
  longInactiveCount: number;
  ratioLabel: string;
}

// 음성 세션을 얼마나 거슬러 볼지. 장기 미활동 경계보다 훨씬 길게 잡아, 14일 넘게 안 온
// 사람에게도 "마지막으로는 언제 왔었는지"를 보여준다.
const VOICE_LOOKBACK_DAYS = 90;

export async function getInactiveReportData(): Promise<InactiveReportData> {
  const now = new Date();
  // 「내전 N회」에 취소한 판과 리셋 이전 판은 넣지 않는다(getCountedGameFilter 참고).
  const countedGame = await getCountedGameFilter(prisma);
  const members = await prisma.member.findMany({
    include: { _count: { select: { participants: { where: { gameResult: countedGame } } } } },
  });

  const inactive = getInactiveMembers(
    members.map((m) => ({ id: m.id, lastActiveAt: m.lastActiveAt, createdAt: m.createdAt })),
    now,
  );

  const byId = new Map(members.map((m) => [m.id, m]));

  // 미활동으로 걸린 회원들의 음성 세션만 실어 온다. 전원을 실어 오면 세션 수가
  // 회원 수의 수백 배라 의미 없이 커진다.
  const discordIds = inactive
    .map(({ id }) => byId.get(id)?.discordUserId)
    .filter((v): v is string => v !== null && v !== undefined);

  const sessions = discordIds.length
    ? await prisma.voiceSession.findMany({
        where: {
          discordUserId: { in: discordIds },
          joinedAt: { gte: new Date(now.getTime() - VOICE_LOOKBACK_DAYS * 86_400_000) },
        },
        select: { discordUserId: true, joinedAt: true, lastSeenAt: true, endedAt: true },
      })
    : [];

  const sessionsByUser = new Map<string, VoiceSessionWindow[]>();
  for (const s of sessions) {
    const list = sessionsByUser.get(s.discordUserId) ?? [];
    list.push({ joinedAt: s.joinedAt, lastSeenAt: s.lastSeenAt, endedAt: s.endedAt });
    sessionsByUser.set(s.discordUserId, list);
  }

  const rows: InactiveRow[] = inactive.map(({ id, daysSinceActive }) => {
    const m = byId.get(id)!;
    const voiceEnd = m.discordUserId
      ? lastQualifyingSessionEnd(sessionsByUser.get(m.discordUserId) ?? [])
      : null;

    return {
      id,
      name: m.realName ?? m.discordDisplayName ?? m.discordHandle ?? "이름 미확인",
      discordName: m.discordDisplayName ?? m.discordHandle ?? "-",
      daysSinceActive,
      // 저장된 날 그대로 — 경과일에서 역산하면 시각에 따라 하루 어긋나고, 관리자가
      // 고친 값이 다르게 보인다. 로컬 날짜로 쓰는 것은 입력이 로컬 시각이기 때문이다.
      lastActiveDate: toLocalDate(m.lastActiveAt ?? m.createdAt),
      lastVoiceDate: voiceEnd ? toLocalDate(voiceEnd) : null,
      mmr: m.mmr,
      gameCount: m._count.participants,
    };
  });

  const totalMembers = members.length || 1;

  return {
    rows,
    totalInactive: rows.length,
    longInactiveCount: rows.filter((r) => r.daysSinceActive >= LONG_INACTIVITY_THRESHOLD_DAYS).length,
    ratioLabel: `${Math.round((rows.length / totalMembers) * 100)}%`,
  };
}
