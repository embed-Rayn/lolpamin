import type { PrismaClient } from "@lolpamin/db";

/**
 * 음성 채널 체류 기록. 봇이 DB에 쓰는 유일한 곳이다 — 그 전까지 봇은 읽기 전용이었다.
 *
 * 게이트웨이 이벤트 핸들러는 얇게 두고 결정은 전부 여기에 모은다. 디스코드 클라이언트를
 * 띄우지 않고 테스트 DB에 붙여 검증할 수 있어야 해서다.
 */

/**
 * 음성에 들어왔다. 이미 열린 세션이 있으면 아무것도 하지 않는다 — 채널을 옮기면
 * VoiceStateUpdate가 한 번 더 오는데, 거기서 새 세션을 열면 한 시간짜리 체류가
 * 30분 둘로 쪼개져 활동 판정이 뒤집힌다. 재는 것은 "어느 방에 있었나"가 아니라
 * "음성에 있었나"다.
 */
export async function startSession(prisma: PrismaClient, discordUserId: string, at: Date): Promise<void> {
  const open = await prisma.voiceSession.findFirst({
    where: { discordUserId, endedAt: null },
    select: { id: true },
  });
  if (open) return;

  await prisma.voiceSession.create({ data: { discordUserId, joinedAt: at, lastSeenAt: at } });
}

/**
 * 음성에서 나갔다. 열린 세션이 없으면 조용히 넘어간다 — 봇이 재시작한 직후
 * 퇴장 이벤트만 받는 경우가 있고, 거기서 던지면 게이트웨이 핸들러가 죽는다.
 */
export async function endSession(prisma: PrismaClient, discordUserId: string, at: Date): Promise<void> {
  await prisma.voiceSession.updateMany({
    where: { discordUserId, endedAt: null },
    data: { endedAt: at, lastSeenAt: at },
  });
}

/**
 * 지금 음성에 있는 사람들의 "아직 거기 있더라" 표시를 갱신한다. 봇이 죽어도
 * 세션의 길이가 여기서 멈추게 하는 것이 이 함수의 전부다.
 */
export async function heartbeat(prisma: PrismaClient, discordUserIds: string[], at: Date): Promise<void> {
  if (discordUserIds.length === 0) return;

  await prisma.voiceSession.updateMany({
    where: { discordUserId: { in: discordUserIds }, endedAt: null },
    data: { lastSeenAt: at },
  });
}

/**
 * 기동 시 한 번. 지난 실행이 닫지 못한 세션을 마지막 하트비트 시각으로 닫는다.
 * 닫지 않으면 그 세션의 길이가 영원히 자라 모두가 영원히 "활동 중"이 된다.
 *
 * 지금 음성에 있는 사람들의 세션은 이 뒤에 index.ts가 새로 연다. 한 시간짜리
 * 체류가 재시작 때문에 둘로 쪼개질 수 있지만, 대안(이어붙이기)은 봇이 꺼져 있던
 * 동안 나갔다 들어온 사람을 구별할 수 없어 더 틀린다.
 *
 * 돌려주는 값은 닫은 세션 수 — 로그에 찍어 재시작의 흔적을 남긴다.
 */
export async function closeStaleSessions(prisma: PrismaClient): Promise<number> {
  const open = await prisma.voiceSession.findMany({
    where: { endedAt: null },
    select: { id: true, lastSeenAt: true },
  });

  for (const session of open) {
    await prisma.voiceSession.update({ where: { id: session.id }, data: { endedAt: session.lastSeenAt } });
  }

  return open.length;
}
