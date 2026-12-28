import type { Prisma } from "@lolpamin/db";

// 이 DB에서 advisory lock을 쓰는 곳은 여기뿐이라 값 자체에 뜻은 없다. Prisma가 마이그레이션에
// 쓰는 72707369만 피하면 된다.
const RATING_LOCK_KEY = 20270105;

/**
 * 점수를 쓰는 트랜잭션을 한 번에 하나씩만 돌게 한다. 트랜잭션이 끝나면 저절로 풀린다.
 *
 * 저장·취소·리셋·티어 수정·병합·해제는 모두 점수를 읽어 계산한 뒤 절댓값을 쓴다. 겹쳐 돌면
 * 나중에 쓴 쪽이 먼저 쓴 쪽을 모르는 채 덮어, 리셋 도중에 저장한 판이 옛 점수를 되살리거나
 * 동시에 올린 두 판 중 하나의 증감이 사라진다.
 *
 * 반드시 트랜잭션의 첫 문장으로 부른다. 먼저 읽은 값은 기다리는 사이에 낡고, 먼저 쓴 행을 쥔
 * 채 기다리면 교착이 된다. GameResult.createdAt과 RatingReset.resetAt은 Prisma가 INSERT를
 * 보내는 순간의 시각이라, 잠금을 얻은 순서와 어긋나지 않는다.
 *
 * 같은 트랜잭션에서 두 번 불러도 막히지 않는다(saveReplayImport → saveGameResultTx).
 */
export async function lockRatings(tx: Prisma.TransactionClient): Promise<void> {
  // $queryRaw는 void를 돌려주는 함수를 읽지 못한다.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${RATING_LOCK_KEY})`;
}
