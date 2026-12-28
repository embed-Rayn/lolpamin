import type { PrismaClient, RatingResetKind } from "@lolpamin/db";
import { START_SIGMA, softResetRating, startRating } from "@lolpamin/core";
import { lockRatings } from "./rating-lock";

export interface ResetRatingsResult {
  count: number;
  resetAt: Date;
}

export interface ResetRatingsOptions {
  kind: RatingResetKind;
  adminId: string | null;
}

/**
 * 분기 리셋. SOFT는 활성 회원의 점수를 지금 값과 자기 산정티어 시작 점수의 중간으로
 * 옮기고, HARD는 각자의 시작 점수에 세운다. σ는 어느 쪽이든 처음 값으로 돌아간다 —
 * 새 시즌의 첫 판들이 점수를 크게 움직여야 해서다. 어느 쪽이든 RatingReset 한 행을 남기고, 그 resetAt이 판/승/패
 * 집계의 새 기준선이 된다 — 전적은 저장된 값이 아니라 GameParticipant를 세어 만들므로
 * 「0/0/0」은 참가 기록을 지우는 대신 기준선 이후 경기만 세는 것으로 만든다.
 * (queries/counted-games.ts 참고. 경기 기록 화면에는 과거 경기가 그대로 남는다.)
 *
 * 묘비(mergedIntoId != null)는 건드리지 않는다 — 묘비의 점수는 화면 어디에도 쓰이지
 * 않는 흡수 당시의 잔재이고, 해제할 때 releaseMember가 센 경기가 없는 모드를 시작
 * 점수로 다시 맞춘다.
 * 이미 기록된 GameParticipant의 mmrBefore/mmrAfter도 그대로 둔다: 그건 그 경기
 * 시점의 사실이라 나중에 다시 계산되지 않는다.
 */
export async function resetAllRatings(
  prisma: PrismaClient,
  { kind, adminId }: ResetRatingsOptions
): Promise<ResetRatingsResult> {
  return prisma.$transaction(
    async (tx) => {
      await lockRatings(tx);

      const members = await tx.member.findMany({
        where: { mergedIntoId: null },
        select: { id: true, tier: true, mmr: true, mmrSigma: true, aramMmr: true, aramMmrSigma: true },
      });

      for (const member of members) {
        const next = (rating: number) =>
          kind === "HARD" ? startRating(member.tier) : softResetRating(rating, member.tier);
        const data = {
          mmr: next(member.mmr),
          mmrSigma: START_SIGMA,
          aramMmr: next(member.aramMmr),
          aramMmrSigma: START_SIGMA,
        };
        // 값이 같아도 UPDATE를 내면 Prisma가 @updatedAt을 갱신한다.
        if (
          data.mmr === member.mmr &&
          data.mmrSigma === member.mmrSigma &&
          data.aramMmr === member.aramMmr &&
          data.aramMmrSigma === member.aramMmrSigma
        ) {
          continue;
        }
        await tx.member.update({ where: { id: member.id }, data });
      }

      // 기준선은 이 트랜잭션 시각이다. 뒤에 입력되는 경기만 새 전적에 들어간다.
      const reset = await tx.ratingReset.create({
        data: { kind, memberCount: members.length, createdById: adminId },
        select: { resetAt: true },
      });

      return { count: members.length, resetAt: reset.resetAt };
    },
    // 회원마다 목표값이 달라 한 명씩 쓴다. 기본 5초로는 모자랄 수 있다.
    { timeout: 20000 },
  );
}
