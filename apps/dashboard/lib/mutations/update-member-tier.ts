import type { MemberTier, PrismaClient } from "@lolpamin/db";
import { lockRatings } from "./rating-lock";
import { seedUnplayedRatings } from "./seed-rating";

/**
 * 회원의 산정티어를 저장한다. 팀 빌더의 티어 점수는 저장하지 않고 티어에서 계산한다. MMR은
 * 아직 뛰지 않은 모드만 새 티어의 시작 점수로 옮긴다 — 한 판이라도 뛴 모드의 MMR은 경기가
 * 정한 값이라 그대로 둔다.
 */
export async function updateMemberTier(
  prisma: PrismaClient,
  memberId: string,
  tier: MemberTier,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockRatings(tx);
    await tx.member.update({ where: { id: memberId }, data: { tier } });
    await seedUnplayedRatings(tx, [memberId]);
  });
}
