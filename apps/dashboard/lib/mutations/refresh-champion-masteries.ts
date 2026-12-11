import type { PrismaClient } from "@lolpamin/db";
import type { LookupRiotAccount } from "@/lib/riot-api/account";
import type { LookupChampionMasteries } from "@/lib/riot-api/mastery";
import { withApiPuuid } from "./api-puuid";
import { SITE_SETTING_ID } from "../queries/site-theme";

export interface MasteryRefreshResult {
  // 새 목록으로 교체한 계정.
  refreshed: number;
  // 404 — 이름#태그로 API PUUID를 못 찾았거나 계정이 사라졌다. 옛 숙련도를 그대로 둔다.
  notFound: number;
  // 다시 받아도 복호화되지 않는 PUUID, 라이엇 쪽 일시 오류. 옛 숙련도를 그대로 둔다.
  failed: number;
  // 앞선 행과 같은 라이엇 계정(API PUUID가 같다) — 리플레이 행과 이름#태그 조회 행이 한 계정을
  // 둘로 들고 있는 경우다. 합산이 두 번 되지 않게 이 행의 숙련도는 비운다.
  duplicates: number;
  // 키 만료·부재로 중단됐다. 위 숫자는 중단 전까지의 집계다.
  unauthorized: boolean;
}

export const REFRESH_MASTERIES_ERRORS = {
  tooSoon: "아직 모스트 챔피언 자동 갱신 주기가 돌아오지 않았습니다.",
} as const;

// 주 2회 자동 실행(lib/riot-auto-refresh). 손으로 돌리는 버튼은 없다.
export const MASTERY_REFRESH_INTERVAL_MS = 3.5 * 24 * 60 * 60 * 1000;

const RATE_LIMIT_BACKOFF_MS = 2000;

export interface MasteryRefreshAvailability {
  allowed: boolean;
  lastRefreshedAt: Date | null;
  accountCount: number;
}

export async function getMasteryRefreshAvailability(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<MasteryRefreshAvailability> {
  const [row, accountCount] = await Promise.all([
    prisma.siteSetting.findUnique({ where: { id: SITE_SETTING_ID }, select: { masteryRefreshedAt: true } }),
    prisma.riotAccount.count({ where: { memberId: { not: null } } }),
  ]);
  const lastRefreshedAt = row?.masteryRefreshedAt ?? null;
  const allowed = lastRefreshedAt === null || now.getTime() - lastRefreshedAt.getTime() >= MASTERY_REFRESH_INTERVAL_MS;
  return { allowed, lastRefreshedAt, accountCount };
}

/**
 * 회원에게 붙은 계정마다 숙련도 목록을 새로 받아 통째로 바꾼다. 외부인 계정은 화면에 나갈
 * 일이 없어 호출 한도를 쓰지 않는다. API PUUID가 없거나 복호화되지 않으면 withApiPuuid가
 * 이름#태그로 다시 받는다. 주기·시각 기록 규칙은 refreshRiotAccountIds와 같다 — 한 계정이라도
 * 갱신한 실행만 시각을 남긴다.
 *
 * `memberId`를 주면 그 회원의 계정만 받는다 — 라이엇 계정을 막 등록했을 때 쓴다. 이 실행은
 * 주기를 보지도, 시각을 남기지도 않는다: 한 사람 몫이라 전체 배치의 차례와 상관이 없다.
 */
export async function refreshChampionMasteries(
  prisma: PrismaClient,
  lookupByRiotId: LookupRiotAccount,
  lookup: LookupChampionMasteries,
  deps: { now?: Date; sleep?: (ms: number) => Promise<void>; memberId?: string } = {},
): Promise<MasteryRefreshResult> {
  const now = deps.now ?? new Date();
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const scoped = deps.memberId !== undefined;

  if (!scoped) {
    const { allowed } = await getMasteryRefreshAvailability(prisma, now);
    if (!allowed) throw new Error(REFRESH_MASTERIES_ERRORS.tooSoon);
  }

  const result: MasteryRefreshResult = { refreshed: 0, notFound: 0, failed: 0, duplicates: 0, unauthorized: false };
  const accounts = await prisma.riotAccount.findMany({
    where: { memberId: scoped ? deps.memberId : { not: null } },
    select: { id: true, apiPuuid: true, gameName: true, tagLine: true },
    orderBy: { firstSeenAt: "asc" },
  });

  const seenApiPuuids = new Set<string>();

  for (const account of accounts) {
    let outcome = await withApiPuuid(prisma, account, lookupByRiotId, lookup);
    if (!outcome.ok && outcome.reason === "rate_limited") {
      await sleep(RATE_LIMIT_BACKOFF_MS);
      outcome = await withApiPuuid(prisma, account, lookupByRiotId, lookup);
    }

    if (!outcome.ok) {
      if (outcome.reason === "unauthorized") {
        result.unauthorized = true;
        return result;
      }
      if (outcome.reason === "rate_limited") break;
      if (outcome.reason === "not_found") result.notFound += 1;
      else result.failed += 1;
      continue;
    }

    // withApiPuuid가 성공했다면 account.apiPuuid는 채워져 있다.
    const apiPuuid = account.apiPuuid!;
    if (seenApiPuuids.has(apiPuuid)) {
      await prisma.championMastery.deleteMany({ where: { riotAccountId: account.id } });
      result.duplicates += 1;
      continue;
    }
    seenApiPuuids.add(apiPuuid);

    await prisma.$transaction([
      prisma.championMastery.deleteMany({ where: { riotAccountId: account.id } }),
      prisma.championMastery.createMany({
        data: outcome.masteries.map((m) => ({ riotAccountId: account.id, ...m })),
      }),
    ]);
    result.refreshed += 1;
  }

  // 한 계정도 갱신하지 못한 실행은 시각을 남기지 않는다 — 다음 자동 실행이 곧바로 다시 돈다.
  if (result.refreshed > 0 && !scoped) {
    await prisma.siteSetting.upsert({
      where: { id: SITE_SETTING_ID },
      create: { id: SITE_SETTING_ID, masteryRefreshedAt: now },
      update: { masteryRefreshedAt: now },
    });
  }

  return result;
}
