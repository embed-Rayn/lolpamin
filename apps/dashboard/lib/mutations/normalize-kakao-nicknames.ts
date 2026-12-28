import type { Member, PrismaClient } from "@lolpamin/db";
import { kakaoMatchKey, normalizeKakaoNickname, realNameFromKakaoNickname } from "@lolpamin/core";
import { inheritPlayedRatings } from "./inherit-rating";
import { lockRatings } from "./rating-lock";
import { seedUnplayedRatings } from "./seed-rating";

export interface MergedPair {
  survivorId: string;
  survivorNickname: string;
  loserId: string;
  loserNickname: string;
  loserMentionLogs: number;
  loserGameParticipants: number;
}

export interface SkippedGroup {
  matchKey: string;
  memberIds: string[];
  reason: string;
}

export interface NormalizeResult {
  normalized: number;
  merged: number;
  realNamesFilled: number;
  mergedPairs: MergedPair[];
  skippedGroups: SkippedGroup[];
}

// 유니크 컬럼을 가진 쪽이 앞선다(0), 없는 쪽이 뒤(1).
function holdsFirst(value: string | null): number {
  return value !== null ? 0 : 1;
}

// 병합에서 살아남을 회원: 디스코드까지 연결된 쪽, 그다음 카톡 계정 ID를 쥔 쪽, 그다음
// 먼저 만들어진 쪽. 연결된 레코드를 지우면 계정 연결 작업을 다시 해야 하므로 그쪽을
// 남긴다. discordUserId·kakaoUserId는 둘 다 @unique라서, 그 값을 쥔 채 묘비가 되면
// 같은 계정을 다시 가져올 때 제약에 막힌다(불변식 1) — 그래서 정렬 기준에 함께 넣는다.
function pickSurvivor(members: Member[]): Member {
  const sorted = [...members].sort((a, b) => {
    const byDiscord = holdsFirst(a.discordUserId) - holdsFirst(b.discordUserId);
    if (byDiscord !== 0) return byDiscord;
    const byKakao = holdsFirst(a.kakaoUserId) - holdsFirst(b.kakaoUserId);
    if (byKakao !== 0) return byKakao;
    return a.createdAt.getTime() - b.createdAt.getTime();
  });
  return sorted[0];
}

function latest(dates: Array<Date | null>): Date | null {
  const present = dates.filter((d): d is Date => d !== null);
  if (present.length === 0) return null;
  return present.reduce((a, b) => (a.getTime() >= b.getTime() ? a : b));
}

function datesDiffer(a: Date | null, b: Date | null): boolean {
  if (a === null || b === null) return a !== b;
  return a.getTime() !== b.getTime();
}

export async function normalizeKakaoNicknames(prisma: PrismaClient): Promise<NormalizeResult> {
  return prisma.$transaction(
    async (tx) => {
      await lockRatings(tx);

      // createdAt으로 정렬해 그룹핑·pickSurvivor의 tie-break가 결정적이도록 한다.
      // Postgres는 findMany의 행 순서를 보장하지 않으므로 명시하지 않으면 3자 이상
      // 충돌에서 어느 값이 승계될지가 실행마다 달라질 수 있다.
      const members = await tx.member.findMany({
        where: { mergedIntoId: null, kakaoNickname: { not: null } },
        orderBy: { createdAt: "asc" },
      });

      // 그룹은 닉네임 문자열이 아니라 매칭 키로 묶는다(kakaoMatchKey 참고). "늑 구#kr1"과
      // "늑구#KR1"과 "늑 구#KR1 밥먹고옴"은 문자열로는 셋이지만 같은 사람이다.
      const groups = new Map<string, Member[]>();
      let normalized = 0;
      for (const member of members) {
        const normalizedNickname = normalizeKakaoNickname(member.kakaoNickname!);
        if (normalizedNickname.length === 0) continue;
        if (normalizedNickname !== member.kakaoNickname) normalized++;
        const key = kakaoMatchKey(member.kakaoNickname!);
        const group = groups.get(key);
        if (group) group.push(member);
        else groups.set(key, [member]);
      }

      let merged = 0;
      const mergedPairs: MergedPair[] = [];
      const skippedGroups: SkippedGroup[] = [];

      for (const [matchKey, group] of groups) {
        // 같은 사람으로 묶인 회원 중 디스코드가 연결된 게 둘 이상이면, 그중 하나를
        // 자동으로 버리는 건 관리자가 손으로 한 계정 연결을 조용히 지우는 것과 같다.
        // 매칭 키를 "실명/출생연도"로 좁힌 뒤로는 동명이인·동갑이 여기에 걸린다 —
        // 서로 다른 디스코드 계정을 가진 두 사람이 한 그룹에 들어오기 때문이다.
        // 스펙에 없는 상황이므로 사람이 판단하도록 트랜잭션을 통째로 롤백시킨다.
        const linkedMembers = group.filter((m) => m.discordUserId !== null);
        if (linkedMembers.length > 1) {
          throw new Error(
            `카톡 닉네임 "${matchKey}"로 같은 사람이 되는 회원 중 디스코드 연동이 2명 이상입니다: ` +
              linkedMembers.map((m) => `id=${m.id}(discordUserId=${m.discordUserId})`).join(", ") +
              " — 자동 병합을 중단합니다. 어느 쪽을 남길지 수동으로 정리한 뒤 다시 실행하세요.",
          );
        }

        const survivor = pickSurvivor(group);
        const losers = group.filter((m) => m.id !== survivor.id);

        // 묘비는 discordUserId·kakaoUserId를 모두 비워야 한다(불변식 1). 정렬로도 피할 수
        // 없는 조합(예: 디스코드는 A가, 카톡 계정 ID는 B가 쥔 경우)은 어느 쪽을 남겨도
        // 유니크 컬럼을 쥔 묘비가 생기므로, 자동으로 망가뜨리지 않고 그룹을 건너뛰고
        // 보고한다. absorbMember도 같은 상황을 거부한다.
        const blocked = losers.filter((l) => l.discordUserId !== null || l.kakaoUserId !== null);
        if (blocked.length > 0) {
          skippedGroups.push({
            matchKey,
            memberIds: group.map((m) => m.id),
            reason:
              `플랫폼 계정 ID를 가진 회원이 묘비가 되어야 하는 조합입니다: ` +
              blocked
                .map((m) => `id=${m.id}(discordUserId=${m.discordUserId}, kakaoUserId=${m.kakaoUserId})`)
                .join(", ") +
              " — 자동 병합을 건너뛰었습니다. 수동으로 정리한 뒤 다시 실행하세요.",
          });
          continue;
        }

        // 그룹 키는 매칭용이라 화면에 띄울 값이 아니다. 생존자는 자기 닉네임의 정규화된
        // 형태(괄호 메모를 뗀 것)를 그대로 들고 간다.
        const survivorNickname = normalizeKakaoNickname(survivor.kakaoNickname!);

        // 묘비가 되기 전의 판수로 판단해야 해서 먼저 부른다.
        await inheritPlayedRatings(tx, survivor.id, losers.map((l) => l.id));

        for (const loser of losers) {
          // 활동기록을 옮기지 않고 묘비에 남긴다 — 연결을 끊으면 기록도 함께
          // 돌아가야 하고, 그래야 되돌리기가 mergedIntoId 한 줄로 끝난다.
          const loserMentionLogs = await tx.mentionLog.count({ where: { memberId: loser.id } });
          const loserGameParticipants = await tx.gameParticipant.count({ where: { memberId: loser.id } });
          await tx.member.update({ where: { id: loser.id }, data: { mergedIntoId: survivor.id } });
          merged++;
          mergedPairs.push({
            survivorId: survivor.id,
            survivorNickname,
            loserId: loser.id,
            loserNickname: loser.kakaoNickname!,
            loserMentionLogs,
            loserGameParticipants,
          });
        }

        // mmr과 σ는 여기서 쓰지 않는다. 뛴 적이 있는 생존자는 자기 값을 지키고, 아니면 위에서
        // 흡수 대상의 값을 받았거나 아래 seedUnplayedRatings가 물려받은 티어에 맞춘다.
        const nextLastActiveAt = latest([survivor.lastActiveAt, ...losers.map((l) => l.lastActiveAt)]);
        const nextRealName = survivor.realName ?? losers.find((l) => l.realName !== null)?.realName ?? null;
        const nextAge = survivor.age ?? losers.find((l) => l.age !== null)?.age ?? null;
        const nextRiotId = survivor.riotId ?? losers.find((l) => l.riotId !== null)?.riotId ?? null;
        // tier는 not-null이라 ??가 통하지 않는다 — UNRANKED를 "값 없음"으로 취급한다.
        const nextTier =
          survivor.tier !== "UNRANKED"
            ? survivor.tier
            : (losers.find((l) => l.tier !== "UNRANKED")?.tier ?? "UNRANKED");
        const nextPeakTier =
          survivor.peakTier !== "UNRANKED"
            ? survivor.peakTier
            : (losers.find((l) => l.peakTier !== "UNRANKED")?.peakTier ?? "UNRANKED");
        // absorbMember와 같은 이유로 손으로 적은 라인·비고도 옮긴다.
        const nextMainLane = survivor.mainLane ?? losers.find((l) => l.mainLane !== null)?.mainLane ?? null;
        const nextSubLane = survivor.subLane ?? losers.find((l) => l.subLane !== null)?.subLane ?? null;
        const nextNote = survivor.note ?? losers.find((l) => l.note !== null)?.note ?? null;

        // 아무 값도 바뀌지 않는 no-op UPDATE라도 Prisma는 @updatedAt을 갱신한다.
        // 재실행이 진짜 아무것도 안 건드리도록, 실제로 달라지는 그룹에서만 UPDATE를 낸다.
        const survivorChanged =
          losers.length > 0 ||
          survivorNickname !== survivor.kakaoNickname ||
          datesDiffer(nextLastActiveAt, survivor.lastActiveAt) ||
          nextRealName !== survivor.realName ||
          nextAge !== survivor.age ||
          nextRiotId !== survivor.riotId ||
          nextTier !== survivor.tier ||
          nextPeakTier !== survivor.peakTier ||
          nextMainLane !== survivor.mainLane ||
          nextSubLane !== survivor.subLane ||
          nextNote !== survivor.note;

        if (survivorChanged) {
          await tx.member.update({
            where: { id: survivor.id },
            data: {
              kakaoNickname: survivorNickname,
              lastActiveAt: nextLastActiveAt,
              realName: nextRealName,
              age: nextAge,
              riotId: nextRiotId,
              tier: nextTier,
              peakTier: nextPeakTier,
              mainLane: nextMainLane,
              subLane: nextSubLane,
              note: nextNote,
            },
          });
        }

        // 합친 것이 없는 그룹은 티어도 판수도 그대로라 맞출 것이 없다.
        if (losers.length > 0) await seedUnplayedRatings(tx, [survivor.id]);
      }

      const blankRealNames = await tx.member.findMany({
        where: { mergedIntoId: null, realName: null, kakaoNickname: { not: null } },
      });
      let realNamesFilled = 0;
      for (const member of blankRealNames) {
        // 정규화를 거치지 않은 원본을 넘기면, 닉네임 전체가 "(8시 도착)"처럼 메모뿐인
        // 회원의 경우 슬래시가 없어 문자열 전체가 realName으로 저장돼 버린다.
        // 먼저 정규화해야 그런 닉네임은 빈 문자열이 되어 realNameFromKakaoNickname이
        // null을 반환하고 자동으로 건너뛴다.
        const realName = realNameFromKakaoNickname(normalizeKakaoNickname(member.kakaoNickname!));
        if (realName === null) continue;
        await tx.member.update({ where: { id: member.id }, data: { realName } });
        realNamesFilled++;
      }

      return { normalized, merged, realNamesFilled, mergedPairs, skippedGroups };
    },
    { timeout: 20000 },
  );
}
