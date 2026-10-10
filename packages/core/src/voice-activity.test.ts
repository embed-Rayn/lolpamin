import { describe, expect, it } from "vitest";
import {
  VOICE_ACTIVE_SESSION_MINUTES,
  lastQualifyingSessionEnd,
  sessionDurationMs,
  sessionEndedAt,
} from "./voice-activity";

const AT = (iso: string) => new Date(iso);
const minutes = (n: number) => n * 60_000;

describe("sessionDurationMs", () => {
  it("measures a closed session from join to end", () => {
    expect(
      sessionDurationMs({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T20:55:00Z"),
        endedAt: AT("2026-10-01T21:10:00Z"),
      })
    ).toBe(minutes(70));
  });

  // 봇이 죽어 endedAt을 못 남긴 세션. lastSeenAt에서 멈추지 않으면 길이가 영원히
  // 자라고 아무도 미활동이 되지 않는다.
  it("stops an unclosed session at its last heartbeat", () => {
    expect(
      sessionDurationMs({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T20:40:00Z"),
        endedAt: null,
      })
    ).toBe(minutes(40));
  });

  it("is zero for someone who joined and left in the same instant", () => {
    expect(
      sessionDurationMs({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T20:00:00Z"),
        endedAt: AT("2026-10-01T20:00:00Z"),
      })
    ).toBe(0);
  });

  // 시계가 뒤로 가거나 잘못된 행이 들어와도 음수 길이를 내보내지 않는다 —
  // 음수는 "짧은 세션"이 아니라 데이터 오류이고, 비교식에서 조용히 통과한다.
  it("clamps a backwards session to zero instead of returning a negative length", () => {
    expect(
      sessionDurationMs({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T19:50:00Z"),
        endedAt: null,
      })
    ).toBe(0);
  });
});

describe("sessionEndedAt", () => {
  it("uses endedAt when the leave was observed", () => {
    expect(
      sessionEndedAt({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T20:55:00Z"),
        endedAt: AT("2026-10-01T21:10:00Z"),
      })
    ).toEqual(AT("2026-10-01T21:10:00Z"));
  });

  it("falls back to the last heartbeat when it was not", () => {
    expect(
      sessionEndedAt({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T20:55:00Z"),
        endedAt: null,
      })
    ).toEqual(AT("2026-10-01T20:55:00Z"));
  });
});

describe("lastQualifyingSessionEnd", () => {
  it("is null when there are no sessions at all", () => {
    expect(lastQualifyingSessionEnd([])).toBeNull();
  });

  it("is null when every session is shorter than the threshold", () => {
    expect(
      lastQualifyingSessionEnd([
        { joinedAt: AT("2026-10-01T20:00:00Z"), lastSeenAt: AT("2026-10-01T20:59:00Z"), endedAt: AT("2026-10-01T20:59:00Z") },
        { joinedAt: AT("2026-10-02T20:00:00Z"), lastSeenAt: AT("2026-10-02T20:30:00Z"), endedAt: AT("2026-10-02T20:30:00Z") },
      ])
    ).toBeNull();
  });

  // 합산이 아니라 연속이다. 30분 두 번은 활동이 아니다.
  it("does not add two short sessions together", () => {
    expect(
      lastQualifyingSessionEnd([
        { joinedAt: AT("2026-10-01T20:00:00Z"), lastSeenAt: AT("2026-10-01T20:30:00Z"), endedAt: AT("2026-10-01T20:30:00Z") },
        { joinedAt: AT("2026-10-01T21:00:00Z"), lastSeenAt: AT("2026-10-01T21:30:00Z"), endedAt: AT("2026-10-01T21:30:00Z") },
      ])
    ).toBeNull();
  });

  it("accepts a session exactly at the threshold", () => {
    expect(
      lastQualifyingSessionEnd([
        { joinedAt: AT("2026-10-01T20:00:00Z"), lastSeenAt: AT("2026-10-01T21:00:00Z"), endedAt: AT("2026-10-01T21:00:00Z") },
      ])
    ).toEqual(AT("2026-10-01T21:00:00Z"));
  });

  it("returns the newest qualifying end, ignoring newer short sessions", () => {
    expect(
      lastQualifyingSessionEnd([
        { joinedAt: AT("2026-10-01T20:00:00Z"), lastSeenAt: AT("2026-10-01T21:30:00Z"), endedAt: AT("2026-10-01T21:30:00Z") },
        { joinedAt: AT("2026-10-05T20:00:00Z"), lastSeenAt: AT("2026-10-05T20:10:00Z"), endedAt: AT("2026-10-05T20:10:00Z") },
        { joinedAt: AT("2026-10-03T20:00:00Z"), lastSeenAt: AT("2026-10-03T22:00:00Z"), endedAt: AT("2026-10-03T22:00:00Z") },
      ])
    ).toEqual(AT("2026-10-03T22:00:00Z"));
  });

  it("counts a still-open session that has already passed the threshold", () => {
    expect(
      lastQualifyingSessionEnd([
        { joinedAt: AT("2026-10-01T20:00:00Z"), lastSeenAt: AT("2026-10-01T21:05:00Z"), endedAt: null },
      ])
    ).toEqual(AT("2026-10-01T21:05:00Z"));
  });

  it("exports the threshold so callers and copy agree on the number", () => {
    expect(VOICE_ACTIVE_SESSION_MINUTES).toBe(60);
  });
});
