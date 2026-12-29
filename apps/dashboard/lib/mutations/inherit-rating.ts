import type { GameMode, Prisma } from "@lolpamin/db";
import { getCountedGameFilter } from "../queries/counted-games";
import { RATING_MODES, ratingField, sigmaField } from "../rating-field";

/**
 * 병합에서 센 경기가 없는 생존자에게, 뛴 적이 있는 흡수 대상의 점수와 σ를 넘긴다. 두 모드를
 * 따로 판단한다. 한 판이라도 뛴 생존자는 자기 점수를 지킨다. 흡수 대상이 여럿이면 그 모드를
 * 가장 많이 뛴 쪽의 것을 쓰고, 같으면 id가 앞선 쪽이다. 묘비의 값은 그대로 두어 해제하면
 * 자기 점수로 돌아간다.
 *
 * 판수는 양쪽 모두 이미 흡수해 둔 묘비의 경기까지 센다. 그래서 mergedIntoId나 참가 기록을
 * 옮기기 전에 불러야 한다 — 옮긴 뒤에는 누가 뛴 판인지 가를 수 없다. 아무도 뛰지 않은 모드는
 * 건드리지 않고, 옮긴 뒤에 부르는 seedUnplayedRatings에 맡긴다.
 */
export async function inheritPlayedRatings(
  tx: Prisma.TransactionClient,
  survivorId: string,
  loserIds: string[],
): Promise<void> {
  if (loserIds.length === 0) return;

  const select = {
    id: true,
    mmr: true,
    mmrSigma: true,
    aramMmr: true,
    aramMmrSigma: true,
    absorbed: { select: { id: true } },
  } satisfies Prisma.MemberSelect;
  const survivor = await tx.member.findUniqueOrThrow({ where: { id: survivorId }, select });
  const losers = await tx.member.findMany({ where: { id: { in: loserIds } }, orderBy: { id: "asc" }, select });

  const countedGame = await getCountedGameFilter(tx);
  const rowIds = [survivor, ...losers].flatMap((m) => [m.id, ...m.absorbed.map((a) => a.id)]);

  const data: Prisma.MemberUpdateInput = {};
  for (const mode of RATING_MODES) {
    const gamesOf = await countGames(tx, rowIds, { ...countedGame, mode });
    if (gamesOf(survivor) > 0) continue;

    // 엄격한 비교라 판수가 같으면 id 순으로 앞선 쪽이 남는다.
    const source = losers.reduce((best, m) => (gamesOf(m) > gamesOf(best) ? m : best));
    if (gamesOf(source) === 0) continue;
    data[ratingField(mode)] = source[ratingField(mode)];
    data[sigmaField(mode)] = source[sigmaField(mode)];
  }
  if (Object.keys(data).length > 0) await tx.member.update({ where: { id: survivorId }, data });
}

async function countGames(
  tx: Prisma.TransactionClient,
  rowIds: string[],
  gameResult: Prisma.GameResultWhereInput & { mode: GameMode },
): Promise<(member: { id: string; absorbed: { id: string }[] }) => number> {
  const rows = await tx.gameParticipant.groupBy({
    by: ["memberId"],
    where: { memberId: { in: rowIds }, gameResult },
    _count: { _all: true },
  });
  const byRow = new Map(rows.map((r) => [r.memberId, r._count._all]));
  return (member) => [member, ...member.absorbed].reduce((sum, row) => sum + (byRow.get(row.id) ?? 0), 0);
}
