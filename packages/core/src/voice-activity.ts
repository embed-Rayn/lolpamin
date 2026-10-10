/**
 * 디스코드 음성 체류로 "이 사람이 모임에 얼굴을 비쳤는가"를 재는 규칙.
 *
 * 합산이 아니라 **연속**이다 — 30분씩 두 번 들어온 것은 활동으로 치지 않는다.
 * 합산을 쓰면 알림만 보고 잠깐씩 들어왔다 나가는 것도 활동이 되는데, 재려는 것은
 * "같이 한 판 했는가"에 가깝고 그 길이가 대략 한 시간이다.
 */
export const VOICE_ACTIVE_SESSION_MINUTES = 60;

const VOICE_ACTIVE_SESSION_MS = VOICE_ACTIVE_SESSION_MINUTES * 60_000;

export interface VoiceSessionWindow {
  joinedAt: Date;
  /** 봇이 5분마다 갱신하는 "아직 거기 있더라" 표시. */
  lastSeenAt: Date;
  /** 퇴장을 실제로 관측했을 때만 값이 있다. */
  endedAt: Date | null;
}

/**
 * 세션이 끝난(또는 마지막으로 확인된) 시각. endedAt이 없는 세션은 접속 중이거나
 * 봇이 놓친 것이고, 어느 쪽이든 우리가 아는 마지막 사실은 lastSeenAt이다.
 */
export function sessionEndedAt(session: VoiceSessionWindow): Date {
  return session.endedAt ?? session.lastSeenAt;
}

/**
 * 체류 길이. 봇이 죽어 닫히지 못한 세션이 영원히 자라지 않는 것이 요점이다 —
 * 그 경우 길이는 마지막 하트비트에서 멈춘다.
 *
 * 음수는 0으로 접는다. 음수 길이는 "짧은 세션"이 아니라 데이터 오류인데, 그대로
 * 흘려보내면 비교식을 조용히 통과한다.
 */
export function sessionDurationMs(session: VoiceSessionWindow): number {
  return Math.max(0, sessionEndedAt(session).getTime() - session.joinedAt.getTime());
}

/**
 * 임계값을 넘긴 체류 중 가장 나중에 끝난 것의 시각. 하나도 없으면 null.
 *
 * 창(최근 7일 등)을 여기서 자르지 않는 이유는 호출자마다 창이 다르기 때문이다 —
 * 조회가 창만큼만 실어 오고, 이 함수는 "그중에 자격을 갖춘 게 있나"만 답한다.
 */
export function lastQualifyingSessionEnd(sessions: VoiceSessionWindow[]): Date | null {
  let latest: Date | null = null;
  for (const session of sessions) {
    if (sessionDurationMs(session) < VOICE_ACTIVE_SESSION_MS) continue;
    const end = sessionEndedAt(session);
    if (latest === null || end.getTime() > latest.getTime()) latest = end;
  }
  return latest;
}
