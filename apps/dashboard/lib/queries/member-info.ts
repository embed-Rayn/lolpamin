import { prisma } from "@/lib/prisma";
import type { Lane, Member, MemberTier } from "@lolpamin/db";
import {
  displayedRating,
  fullBirthYear,
  isLane,
  tierScore,
  topMasteries,
  type MasteryEntry,
} from "@lolpamin/core";
import { getCountedGameFilter } from "./counted-games";

export interface MemberInfoRiotAccount {
  id: string;
  gameName: string;
  tagLine: string;
}

type MemberWithAccounts = Member & {
  // getMemberInfoSummary는 싣지 않는다 — 집계에 필요 없다.
  riotAccounts?: Array<MemberInfoRiotAccount & { masteries?: MasteryEntry[] }>;
};

export type MemberInfoSort =
  | "realName"
  | "age"
  | "tier"
  | "peakTier"
  | "riftMmr"
  | "riftGames"
  | "riftWinRate"
  | "aramMmr"
  | "aramGames"
  | "aramWinRate";
export type SortDirection = "asc" | "desc";

const MEMBER_INFO_SORTS: MemberInfoSort[] = [
  "realName",
  "age",
  "tier",
  "peakTier",
  "riftMmr",
  "riftGames",
  "riftWinRate",
  "aramMmr",
  "aramGames",
  "aramWinRate",
];

export function parseMemberInfoSort(value: string | undefined): MemberInfoSort {
  return MEMBER_INFO_SORTS.includes(value as MemberInfoSort) ? (value as MemberInfoSort) : "realName";
}

export function parseSortDirection(value: string | undefined): SortDirection {
  return value === "desc" ? "desc" : "asc";
}

// 라인 필터는 체크박스 다중 선택이라 URL에 "TOP,JUG"처럼 실린다. `null`은 미지정
// 회원을 고른 것이고(빈 값 `-`로 들어온다), 아무것도 고르지 않으면 빈 배열 = 전체다.
export type LaneFilter = Array<Lane | null>;

export const UNSET_LANE_PARAM = "-";

export function parseLaneFilter(value: string | undefined): LaneFilter {
  if (!value) return [];
  const seen = new Set<string>();
  const lanes: LaneFilter = [];
  for (const raw of value.split(",")) {
    const token = raw.trim();
    if (token === "" || seen.has(token)) continue;
    seen.add(token);
    if (token === UNSET_LANE_PARAM) lanes.push(null);
    else if (isLane(token)) lanes.push(token);
  }
  return lanes;
}

export function serializeLaneFilter(lanes: LaneFilter): string {
  return lanes.map((lane) => lane ?? UNSET_LANE_PARAM).join(",");
}

export interface ModeRecord {
  // 화면용 점수. 판이 0이면 저장값(기본 1000)과 무관하게 0 — /rift, /aram과 같은 규칙
  // (displayedRating).
  mmr: number;
  games: number;
  wins: number;
  losses: number;
  // 판이 0이면 승률은 없다 — 0%과 구분해야 정렬에서 "기록 없음"을 항상 뒤로 보낼 수 있다.
  winRate: number | null;
}

export interface MemberInfoRow {
  id: string;
  realName: string;
  // 디스코드 서버 별명. 핸들로는 사람을 알아볼 수 없어 별명을 먼저 본다.
  discordName: string;
  // 관리자가 /member-admin에서 손으로 적는 출생연도 두 자리. 카톡 닉네임에서 읽던
  // 폴백은 카톡과 함께 사라졌다. 화면은 두 자리로 줄여 보여준다.
  birthYear: number | null;
  // 산정티어 — 팀빌더 점수의 근거.
  tier: MemberTier;
  // 최고티어 — 참고값.
  peakTier: MemberTier;
  // null은 「모름」.
  mainLane: Lane | null;
  subLane: Lane | null;
  rift: ModeRecord;
  aram: ModeRecord;
  // 검증된 PUUID로 등록된 라이엇 계정. 묘비의 계정은 absorbMember가 생존자로 옮기므로
  // 자기 것만 보면 된다. 최근 관측순.
  riotAccounts: MemberInfoRiotAccount[];
  // 모든 라이엇 계정의 숙련도를 합산한 상위 3개. 계정이 없거나 아직 갱신 전이면 빈 배열.
  masteries: MasteryEntry[];
}

/** 모임이 닉네임에 적는 대로 두 자리("94", "01")로 보여준다. */
export { birthYearLabel } from "@lolpamin/core";

// 「디코 별명」 칸에 띄울 값. 회원은 길드 임포트로만 생기므로 discordUserId가 비는 것은
// 과거 데이터뿐이고, 그 행은 "-"가 된다.
function displayDiscordName(m: MemberWithAccounts): string {
  return m.discordDisplayName ?? m.discordHandle ?? "-";
}

function toModeRecord(rating: number, wins: number, losses: number): ModeRecord {
  const games = wins + losses;
  return {
    mmr: displayedRating(rating, games),
    games,
    wins,
    losses,
    winRate: games === 0 ? null : Math.round((wins / games) * 100),
  };
}

export interface MemberInfoSummary {
  totalCount: number;
  // 그 모드에서 집계된 판이 있는 회원의 저장 점수 평균. 한 판도 안 뛴 회원은 화면에서
  // 0점이라 평균에 넣으면(0으로든 1000으로든) 숫자가 실제 판 뛴 사람들과 어긋난다.
  // 판 뛴 회원이 없으면 0.
  averageRiftMmr: number;
  averageAramMmr: number;
}

function averageOf(values: number[]): number {
  if (values.length === 0) return 0;
  return Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
}

/** 상단 카드용 집계. 검색어와 무관하게 전체 회원을 본다. */
export async function getMemberInfoSummary(): Promise<MemberInfoSummary> {
  const members = await prisma.member.findMany();
  const records = await tallyByMode(members);

  const played = (pick: (r: { rift: ModeRecord; aram: ModeRecord }) => ModeRecord, field: "mmr" | "aramMmr") =>
    members.filter((m) => (pick(records.get(m.id)!)?.games ?? 0) > 0).map((m) => m[field]);

  return {
    totalCount: members.length,
    averageRiftMmr: averageOf(played((r) => r.rift, "mmr")),
    averageAramMmr: averageOf(played((r) => r.aram, "aramMmr")),
  };
}

/**
 * 회원별 협곡·칼바람 판/승/패. queries/members.ts의 tallyRecords와 같은 규칙(되돌린
 * 경기·리셋 이전 경기 제외)을 두 모드 모두에 대해 한 번에 낸다.
 */
async function tallyByMode(
  members: MemberWithAccounts[],
): Promise<Map<string, { rift: ModeRecord; aram: ModeRecord }>> {
  const tallies = new Map<string, { rift: { wins: number; losses: number }; aram: { wins: number; losses: number } }>(
    members.map((m) => [m.id, { rift: { wins: 0, losses: 0 }, aram: { wins: 0, losses: 0 } }]),
  );
  const ratingOf = new Map(members.map((m) => [m.id, { rift: m.mmr, aram: m.aramMmr }]));
  if (tallies.size === 0) return new Map();

  const countedGame = await getCountedGameFilter(prisma);
  const participations = await prisma.gameParticipant.findMany({
    where: { memberId: { in: [...tallies.keys()] }, gameResult: countedGame },
    select: { memberId: true, team: true, gameResult: { select: { winner: true, mode: true } } },
  });

  for (const p of participations) {
    const tally = tallies.get(p.memberId);
    if (!tally) continue;
    const bucket = p.gameResult.mode === "ARAM" ? tally.aram : tally.rift;
    if (p.team === p.gameResult.winner) bucket.wins += 1;
    else bucket.losses += 1;
  }

  return new Map(
    [...tallies].map(([id, t]) => {
      const rating = ratingOf.get(id)!;
      return [
        id,
        {
          rift: toModeRecord(rating.rift, t.rift.wins, t.rift.losses),
          aram: toModeRecord(rating.aram, t.aram.wins, t.aram.losses),
        },
      ];
    }),
  );
}

function compareWinRate(a: number | null, b: number | null, sign: number, aId: string, bId: string): number {
  if (a === null && b === null) return aId.localeCompare(bId);
  if (a === null) return 1;
  if (b === null) return -1;
  return (a - b) * sign || aId.localeCompare(bId);
}

function compareNullableString(a: string, b: string, sign: number, aId: string, bId: string): number {
  const an = a === "-" ? null : a;
  const bn = b === "-" ? null : b;
  if (an === null && bn === null) return aId.localeCompare(bId);
  if (an === null) return 1;
  if (bn === null) return -1;
  return an.localeCompare(bn) * sign || aId.localeCompare(bId);
}

// Postgres는 MemberTier enum을 선언 순서로 정렬한다. 점수 순으로 보이려면 조회 뒤
// JS에서 다시 정렬해야 한다 — queries/members.ts의 sortByTierScore와 같은 이유.
function compareRows(a: MemberInfoRow, b: MemberInfoRow, sort: MemberInfoSort, dir: SortDirection): number {
  const sign = dir === "desc" ? -1 : 1;
  switch (sort) {
    case "realName":
      return compareNullableString(a.realName, b.realName, sign, a.id, b.id);
    case "age":
      // 나이를 모르는 회원은 방향과 무관하게 뒤로 보낸다 — 승률의 "기록 없음"과 같은 규칙.
      return compareWinRate(a.birthYear, b.birthYear, sign, a.id, b.id);
    case "tier": {
      const byScore = (tierScore(a.tier) - tierScore(b.tier)) * sign;
      return byScore !== 0 ? byScore : a.id.localeCompare(b.id);
    }
    case "peakTier": {
      const byScore = (tierScore(a.peakTier) - tierScore(b.peakTier)) * sign;
      return byScore !== 0 ? byScore : a.id.localeCompare(b.id);
    }
    case "riftMmr":
      return (a.rift.mmr - b.rift.mmr) * sign || a.id.localeCompare(b.id);
    case "aramMmr":
      return (a.aram.mmr - b.aram.mmr) * sign || a.id.localeCompare(b.id);
    case "riftGames":
      return (a.rift.games - b.rift.games) * sign || a.id.localeCompare(b.id);
    case "aramGames":
      return (a.aram.games - b.aram.games) * sign || a.id.localeCompare(b.id);
    case "riftWinRate":
      return compareWinRate(a.rift.winRate, b.rift.winRate, sign, a.id, b.id);
    case "aramWinRate":
      return compareWinRate(a.aram.winRate, b.aram.winRate, sign, a.id, b.id);
    default:
      return 0;
  }
}

export async function getMemberInfoListData(
  query: string,
  sort: MemberInfoSort = "realName",
  dir: SortDirection = "asc",
  mainLanes: LaneFilter = [],
  subLanes: LaneFilter = [],
): Promise<MemberInfoRow[]> {
  const members = await prisma.member.findMany({
    include: {
      riotAccounts: {
        select: {
          id: true,
          gameName: true,
          tagLine: true,
          masteries: { select: { championId: true, level: true, points: true } },
        },
        orderBy: { lastSeenAt: "desc" },
      },
    },
  });

  const records = await tallyByMode(members);

  const trimmedQuery = query.trim().toLowerCase();
  function matchesQuery(m: MemberWithAccounts, realName: string): boolean {
    if (!trimmedQuery) return true;
    return [realName, m.discordDisplayName, m.discordHandle].some(
      (v) => v !== null && v !== "-" && v.toLowerCase().includes(trimmedQuery),
    );
  }

  // 빈 목록은 "고른 것이 없다" = 전체다. 아무것도 고르지 않은 필터가 모두를 걸러내면
  // 화면이 이유 없이 비어 보인다.
  function matchesLane(lane: Lane | null, selected: LaneFilter): boolean {
    return selected.length === 0 || selected.includes(lane);
  }

  const rows: MemberInfoRow[] = members
    .map((m) => {
      const realName = m.realName ?? "-";
      const discordName = displayDiscordName(m);
      const accounts = m.riotAccounts ?? [];
      const record = records.get(m.id) ?? {
        rift: toModeRecord(m.mmr, 0, 0),
        aram: toModeRecord(m.aramMmr, 0, 0),
      };
      return {
        m,
        realName,
        row: {
          id: m.id,
          realName,
          discordName,
          // 읽을 수 없는 저장값(옛 연결 때 들어간 150 같은 수)은 null이 된다.
          birthYear: m.age !== null ? fullBirthYear(m.age) : null,
          tier: m.tier,
          peakTier: m.peakTier,
          mainLane: m.mainLane,
          subLane: m.subLane,
          rift: record.rift,
          aram: record.aram,
          riotAccounts: accounts.map(({ id, gameName, tagLine }) => ({ id, gameName, tagLine })),
          masteries: topMasteries(accounts.flatMap((a) => a.masteries ?? [])),
        },
      };
    })
    .filter(({ m, realName, row }) => {
      if (!matchesLane(row.mainLane, mainLanes)) return false;
      if (!matchesLane(row.subLane, subLanes)) return false;
      return matchesQuery(m, realName);
    })
    .map(({ row }) => row);

  return rows.sort((a, b) => compareRows(a, b, sort, dir));
}
