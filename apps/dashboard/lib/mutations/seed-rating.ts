import type { GameMode, Prisma } from "@lolpamin/db";
import { START_SIGMA, startRating } from "@lolpamin/core";
import { getCountedGameFilter } from "../queries/counted-games";
import { ratingField, sigmaField } from "../rating-field";

const MODES: GameMode[] = ["RIFT", "ARAM"];

/**
 * 센 경기가 0판인 모드의 점수를 지금 산정티어의 시작 점수(σ 250)에 맞춘다. 한 판이라도
 * 뛴 모드는 건드리지 않는다. 티어·병합·해제·취소처럼 티어나 판수를 바꾸는 쓰기는 같은
 * 트랜잭션 안에서, 자기 쓰기를 모두 끝낸 뒤에 이것을 부른다 — 여기서 읽는 티어와 판수가
 * 바뀐 뒤의 값이어야 한다.
 *
 * 판수에는 흡수한 묘비가 아직 들고 있는 경기도 넣는다. normalizeKakaoNicknames는 참가
 * 기록을 옮기지 않고 묘비에 남기기 때문이다.
 *
 * 마지막 리셋이 SOFT이고 회원이 그 전부터 있었으면 0판이어도 그대로 둔다 — 그 점수는
 * 시작 점수가 아니라 지난 시즌에서 이어받은 것이다. 해제만 evenAfterSoftReset으로 이
 * 예외를 끈다. 리셋은 묘비를 건너뛰므로 묘비의 점수는 이어받은 것이 아니라 옛 값이다.
 */
export async function seedUnplayedRatings(
  tx: Prisma.TransactionClient,
  memberIds: string[],
  { evenAfterSoftReset = false }: { evenAfterSoftReset?: boolean } = {},
): Promise<void> {
  if (memberIds.length === 0) return;

  const latestReset = await tx.ratingReset.findFirst({
    orderBy: { resetAt: "desc" },
    select: { kind: true, resetAt: true },
  });
  const carriedOverSince = latestReset?.kind === "SOFT" && !evenAfterSoftReset ? latestReset.resetAt : null;

  const members = await tx.member.findMany({
    where: { id: { in: memberIds } },
    select: {
      id: true,
      tier: true,
      createdAt: true,
      mmr: true,
      mmrSigma: true,
      aramMmr: true,
      aramMmrSigma: true,
      absorbed: { select: { id: true } },
    },
  });
  const targets = members.filter((m) => carriedOverSince === null || m.createdAt > carriedOverSince);
  if (targets.length === 0) return;

  const countedGame = await getCountedGameFilter(tx);
  const rowIds = targets.flatMap((m) => [m.id, ...m.absorbed.map((a) => a.id)]);
  const playedIds = new Map<GameMode, Set<string>>();
  for (const mode of MODES) {
    const rows = await tx.gameParticipant.findMany({
      where: { memberId: { in: rowIds }, gameResult: { ...countedGame, mode } },
      distinct: ["memberId"],
      select: { memberId: true },
    });
    playedIds.set(mode, new Set(rows.map((r) => r.memberId)));
  }

  for (const member of targets) {
    const start = startRating(member.tier);
    const data: Prisma.MemberUpdateInput = {};
    for (const mode of MODES) {
      const played = playedIds.get(mode)!;
      if (played.has(member.id) || member.absorbed.some((a) => played.has(a.id))) continue;
      if (member[ratingField(mode)] !== start) data[ratingField(mode)] = start;
      if (member[sigmaField(mode)] !== START_SIGMA) data[sigmaField(mode)] = START_SIGMA;
    }
    // 값이 같아도 UPDATE를 내면 Prisma가 @updatedAt을 갱신한다.
    if (Object.keys(data).length > 0) await tx.member.update({ where: { id: member.id }, data });
  }
}
