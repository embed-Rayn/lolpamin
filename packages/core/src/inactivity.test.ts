import { describe, expect, it } from "vitest";
import { getInactiveMembers, INACTIVITY_THRESHOLD_DAYS } from "./inactivity";

const NOW = new Date("2026-10-10T00:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

describe("getInactiveMembers", () => {
  it("measures every member now that Discord is the only identity", () => {
    expect(getInactiveMembers([{ id: "1", lastActiveAt: daysAgo(20), createdAt: daysAgo(60) }], NOW)).toEqual([
      { id: "1", daysSinceActive: 20 },
    ]);
  });

  it("leaves out anyone inside the threshold", () => {
    expect(
      getInactiveMembers(
        [{ id: "1", lastActiveAt: daysAgo(INACTIVITY_THRESHOLD_DAYS - 1), createdAt: daysAgo(60) }],
        NOW,
      ),
    ).toEqual([]);
  });

  it("includes someone exactly at the threshold", () => {
    expect(
      getInactiveMembers([{ id: "1", lastActiveAt: daysAgo(INACTIVITY_THRESHOLD_DAYS), createdAt: daysAgo(60) }], NOW),
    ).toEqual([{ id: "1", daysSinceActive: INACTIVITY_THRESHOLD_DAYS }]);
  });

  // 음성 수집이 막 시작된 배포에서는 대부분의 회원이 여기 해당한다. 가입일부터 세지
  // 않으면 한 번도 음성에 안 들어온 사람이 영원히 "활동 중"이 된다.
  it("counts from createdAt when nothing has ever marked the member active", () => {
    expect(getInactiveMembers([{ id: "1", lastActiveAt: null, createdAt: daysAgo(30) }], NOW)).toEqual([
      { id: "1", daysSinceActive: 30 },
    ]);
  });

  // 오늘 길드 임포트로 들어온 회원. 곧바로 미활동 리포트에 오르면 리포트를 못 믿는다.
  it("does not flag a member who just joined", () => {
    expect(getInactiveMembers([{ id: "1", lastActiveAt: null, createdAt: daysAgo(1) }], NOW)).toEqual([]);
  });

  it("sorts the longest-absent first", () => {
    expect(
      getInactiveMembers(
        [
          { id: "a", lastActiveAt: daysAgo(10), createdAt: daysAgo(60) },
          { id: "b", lastActiveAt: daysAgo(40), createdAt: daysAgo(60) },
        ],
        NOW,
      ),
    ).toEqual([
      { id: "b", daysSinceActive: 40 },
      { id: "a", daysSinceActive: 10 },
    ]);
  });
});
