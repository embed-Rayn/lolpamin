export const INACTIVITY_THRESHOLD_DAYS = 7;
export const LONG_INACTIVITY_THRESHOLD_DAYS = 14;

export interface MemberActivity {
  id: string;
  lastActiveAt: Date | null;
  createdAt: Date;
}

export interface InactiveMemberResult {
  id: string;
  daysSinceActive: number;
}

/**
 * 마지막 활동이 임계값을 넘긴 회원. 이제 **모든 회원**이 대상이다 — 전에는 카톡 쪽이
 * 있는 회원만 쟀지만, 신원 축이 디스코드 하나뿐이라 걸러낼 사람이 없다.
 *
 * `lastActiveAt`은 음성 체류(연속 60분)·경기 저장·관리자 수동 입력 셋이 올리는 파생
 * 캐시다. 비어 있으면 가입일부터 센다 — 한 번도 활동이 잡히지 않은 회원이 영원히
 * "활동 중"으로 남지 않게 하면서, 오늘 들어온 회원이 곧바로 미활동이 되지도 않는다.
 */
export function getInactiveMembers(members: MemberActivity[], now: Date): InactiveMemberResult[] {
  return members
    .map((m) => {
      const referenceDate = m.lastActiveAt ?? m.createdAt;
      const daysSinceActive = Math.floor((now.getTime() - referenceDate.getTime()) / 86_400_000);
      return { id: m.id, daysSinceActive };
    })
    .filter((m) => m.daysSinceActive >= INACTIVITY_THRESHOLD_DAYS)
    .sort((a, b) => b.daysSinceActive - a.daysSinceActive);
}
