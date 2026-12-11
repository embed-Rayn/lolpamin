import { prisma } from "@/lib/prisma";
import type { GameMode, Lane, Member, MemberTier, Prisma } from "@lolpamin/db";
import { displayedRating, INACTIVITY_THRESHOLD_DAYS, type MasteryEntry, tierScore, topMasteries } from "@lolpamin/core";
import { getCountedGameFilter } from "./counted-games";
import { ratingField } from "../rating-field";

type ActivityCounts = { participants: number };
type MemberWithCounts = Member & {
  _count: ActivityCounts;
  riotAccounts: Array<{ masteries: MasteryEntry[] }>;
};

export interface MemberRecord {
  wins: number;
  losses: number;
}

// "played"는 해당 모드에서 집계된 판수가 있는 회원(점수가 보이는 사람), "unranked"는 판수
// 0인 회원(0점으로 보이는 사람). 미활동 필터는 아래 MemberActivityFilter가 맡는다.
export type MemberFilter = "all" | "played" | "unranked";

const MEMBER_FILTERS: MemberFilter[] = ["all", "played", "unranked"];

export function parseMemberFilter(value: string | undefined): MemberFilter {
  return MEMBER_FILTERS.includes(value as MemberFilter) ? (value as MemberFilter) : "all";
}

// 운영진 전용 두 번째 축. "inactive"는 /inactive 화면과 같은 집합(마지막 활동이 7일 이상
// 지난 회원)이고 "active"는 그 나머지다. 판수 필터와 독립이라 겹쳐 쓸 수 있다.
export type MemberActivityFilter = "all" | "active" | "inactive";

const MEMBER_ACTIVITY_FILTERS: MemberActivityFilter[] = ["all", "active", "inactive"];

export function parseMemberActivityFilter(value: string | undefined): MemberActivityFilter {
  return MEMBER_ACTIVITY_FILTERS.includes(value as MemberActivityFilter)
    ? (value as MemberActivityFilter)
    : "all";
}

export type MemberSort = "mmr" | "realName" | "discordName" | "peakTier";
export type SortDirection = "asc" | "desc";

const MEMBER_SORTS: MemberSort[] = ["mmr", "realName", "discordName", "peakTier"];

export function parseMemberSort(value: string | undefined): MemberSort {
  return MEMBER_SORTS.includes(value as MemberSort) ? (value as MemberSort) : "mmr";
}

export function parseSortDirection(value: string | undefined): SortDirection {
  return value === "asc" ? "asc" : "desc";
}

// 값이 비어 있는 행은 방향과 무관하게 마지막에 둔다 — 실명 없는 회원이 목록 맨 위를
// 차지하면 정렬이 쓸모없어진다. id 2차 정렬은 동점일 때 순서를 고정하기 위한 것이다.
//
// MMR은 화면에 띄우는 값(displayedRating — 판수 0이면 0)으로 정렬해야 하므로 DB 정렬은
// 순서만 고정하고 실제 정렬은 조회 뒤 sortByDisplayedMmr가 한다. 저장된 값으로 정렬하면
// 한 판도 안 뛴 회원이 0점을 달고 1000점 사이에 끼어 있게 된다.
function orderByFor(sort: MemberSort, dir: SortDirection): Prisma.MemberOrderByWithRelationInput[] {
  if (sort === "mmr") return [{ id: "asc" }];
  if (sort === "realName") return [{ realName: { sort: dir, nulls: "last" } }, { id: "asc" }];
  // 티어는 점수 순으로 정렬해야 하는데 Postgres는 enum을 선언 순서로 정렬한다. 지금은
  // 두 순서가 우연히 같지만 그 우연에 기대면 enum 순서를 바꾸는 순간 정렬이 조용히
  // 틀어진다. 여기서는 순서를 고정만 하고, 실제 정렬은 조회 뒤 sortByTierScore가 한다.
  if (sort === "peakTier") return [{ id: "asc" }];
  return [{ discordDisplayName: { sort: dir, nulls: "last" } }, { id: "asc" }];
}

function sortByTierScore(rows: MemberRow[], dir: SortDirection): MemberRow[] {
  const sign = dir === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    const byScore = (tierScore(a.peakTier) - tierScore(b.peakTier)) * sign;
    // 동점(아이언·언랭, 그리고 같은 티어)일 때 순서를 고정한다 — 다른 정렬 기준들이
    // id를 2차 키로 쓰는 것과 같다.
    return byScore !== 0 ? byScore : a.id.localeCompare(b.id);
  });
}

function sortByDisplayedMmr(rows: MemberRow[], dir: SortDirection): MemberRow[] {
  const sign = dir === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    const byMmr = (a.mmr - b.mmr) * sign;
    return byMmr !== 0 ? byMmr : a.id.localeCompare(b.id);
  });
}

export interface MemberRow {
  id: string;
  realName: string;
  // 서버 별명. 디스코드가 없는 레거시 행은 "-"다 — displayDiscordName 참고.
  discordName: string;
  // 화면용 점수. 판수가 0이면 저장된 값(기본 1000)과 무관하게 0이다 — displayedRating 참고.
  mmr: number;
  // 이 모드의 MMR 순위(1부터). 정렬·필터·검색과 무관하게 전체 회원 기준이라, 이름순으로
  // 보거나 검색으로 좁혀도 같은 사람에게 같은 순위가 붙어 있다. 0점(판수 0)은 순위 밖(null).
  rank: number | null;
  // 최고티어 — 표의 티어 칸. 산정티어(Member.tier)는 /member-admin에서만 보인다.
  peakTier: MemberTier;
  // /rift의 주라인·부라인 칸. 운영진은 그 자리에서 고친다(MemberLaneCell).
  mainLane: Lane | null;
  subLane: Lane | null;
  riotId: string | null;
  // 회원의 모든 라이엇 계정 숙련도를 합친 상위 10개(topMasteries). /aram은 10개 전부를,
  // /rift는 앞의 5개만 보인다.
  masteries: MasteryEntry[];
  // 되돌린 경기와 마지막 리셋 이전 경기를 뺀 전적. gameCount와 다른 숫자다 — gameCount는
  // 삭제 확인창용이라 실제로 함께 지워지는 기록 수를 세지만, 이쪽은 전적표라 빠져야 한다.
  wins: number;
  losses: number;
  playedCount: number;
  lastActiveLabel: string;
  daysSinceActive: number | null;
  // /inactive 리포트에 오르는 회원인지. 활동/미활동 필터의 기준이다.
  isInactive: boolean;
  // 삭제 확인창에 보여줄 숫자. deleteMember가 실제로 함께 지우는 기록 수다.
  gameCount: number;
}

export interface MemberListData {
  rows: MemberRow[];
}

function daysSince(date: Date | null, now: Date): number | null {
  if (!date) return null;
  return Math.floor((now.getTime() - date.getTime()) / 86_400_000);
}

// 「디코 닉네임」 칸에 띄울 값. 핸들("k._.dj")은 사람을 알아볼 수 없으므로 서버 별명을
// 먼저 본다. 회원은 길드 임포트로만 생기므로 discordUserId가 비는 것은 과거 데이터뿐이다.
function displayDiscordName(m: MemberWithCounts): string {
  if (m.discordUserId === null) return "-";
  return m.discordDisplayName ?? m.discordHandle ?? m.discordUserId;
}

// getInactiveMembers와 같은 규칙. 마지막 활동이 없으면 가입일부터 센다 — 한 번도
// 활동이 잡히지 않은 회원이 영원히 "활동 중"으로 남지 않게.
function isInactiveMember(m: MemberWithCounts, now: Date): boolean {
  return daysSince(m.lastActiveAt ?? m.createdAt, now)! >= INACTIVITY_THRESHOLD_DAYS;
}

function toRow(m: MemberWithCounts, now: Date, record: MemberRecord, mode: GameMode): MemberRow {
  const days = daysSince(m.lastActiveAt, now);
  const gameCount = m._count.participants;
  const playedCount = record.wins + record.losses;
  return {
    id: m.id,
    realName: m.realName ?? "-",
    discordName: displayDiscordName(m),
    mmr: displayedRating(m[ratingField(mode)], playedCount),
    rank: null,
    peakTier: m.peakTier,
    mainLane: m.mainLane,
    subLane: m.subLane,
    riotId: m.riotId,
    masteries: topMasteries(m.riotAccounts.flatMap((a) => a.masteries), 10),
    wins: record.wins,
    losses: record.losses,
    playedCount,
    lastActiveLabel: days === null ? "기록 없음" : days === 0 ? "오늘" : `${days}일 전`,
    daysSinceActive: days,
    isInactive: isInactiveMember(m, now),
    gameCount,
  };
}

/**
 * 회원별 승/패. 되돌린 경기와 마지막 리셋 이전 경기는 제외한다 — MMR은 움직였는데
 * 전적만 남으면 같은 화면 안에서 두 숫자가 어긋난다. getCountedGameFilter가 그 규칙이고,
 * queries/linked-members.ts와 apps/discord-bot도 같은 것을 쓴다.
 */
async function tallyRecords(members: MemberWithCounts[], mode: GameMode): Promise<Map<string, MemberRecord>> {
  const record = new Map<string, MemberRecord>(members.map((m) => [m.id, { wins: 0, losses: 0 }]));
  if (record.size === 0) return record;

  const countedGame = await getCountedGameFilter(prisma);
  const participations = await prisma.gameParticipant.findMany({
    where: { memberId: { in: [...record.keys()] }, gameResult: countedGame },
    select: { memberId: true, team: true, gameResult: { select: { winner: true, mode: true } } },
  });

  for (const p of participations) {
    if (p.gameResult.mode !== mode) continue;
    const tally = record.get(p.memberId);
    if (!tally) continue;
    if (p.team === p.gameResult.winner) tally.wins += 1;
    else tally.losses += 1;
  }

  return record;
}

export async function getMemberListData(
  filter: MemberFilter,
  query: string,
  sort: MemberSort = "mmr",
  dir: SortDirection = "desc",
  mode: GameMode = "RIFT",
  activity: MemberActivityFilter = "all",
): Promise<MemberListData> {
  const now = new Date();
  const allMembers = await prisma.member.findMany({
    orderBy: orderByFor(sort, dir),
    include: {
      _count: { select: { participants: true } },
      riotAccounts: { select: { masteries: { select: { championId: true, level: true, points: true } } } },
    },
  });

  const record = await tallyRecords(allMembers, mode);

  const trimmedQuery = query.trim().toLowerCase();
  // 검색은 화면에 안 띄우는 값까지 훑는다. 실명이 비어 있는 회원은
  // 디스코드 이름으로만 찾을 수 있어서, 표시하는 값만 보면 이 목록에서 아예 찾을 수 없는 회원이 된다.
  function matchesQuery(m: MemberWithCounts, row: MemberRow): boolean {
    if (!trimmedQuery) return true;
    return [row.realName, m.discordDisplayName, m.discordHandle].some(
      (v) => v !== null && v.toLowerCase().includes(trimmedQuery),
    );
  }

  const allRows = allMembers.map((m) => ({
    m,
    row: toRow(m, now, record.get(m.id) ?? { wins: 0, losses: 0 }, mode),
  }));
  // 순위는 필터를 적용하기 전, 전체 회원 위에서 매긴다. 동점은 MMR 정렬과 같은 기준
  // (id)으로 가른다 — 정렬해서 보이는 순서와 순위 번호가 어긋나면 안 된다.
  sortByDisplayedMmr(
    allRows.map(({ row }) => row).filter((row) => row.mmr > 0),
    "desc",
  ).forEach((row, i) => {
    row.rank = i + 1;
  });

  const rows = allRows
    .filter(({ m, row }) => {
      if (filter === "played" && row.playedCount === 0) return false;
      if (filter === "unranked" && row.playedCount > 0) return false;
      if (activity === "active" && row.isInactive) return false;
      if (activity === "inactive" && !row.isInactive) return false;
      return matchesQuery(m, row);
    })
    .map(({ row }) => row);

  const sortedRows =
    sort === "peakTier" ? sortByTierScore(rows, dir) : sort === "mmr" ? sortByDisplayedMmr(rows, dir) : rows;

  return { rows: sortedRows };
}
