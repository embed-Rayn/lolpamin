import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import {
  closeAbsentSessions,
  closeStaleSessions,
  countsAsVoicePresence,
  endSession,
  heartbeat,
  markActiveIfQualified,
  startSession,
} from "./voice-sessions";

const databaseUrlTest = process.env.DATABASE_URL_TEST;
if (!databaseUrlTest) {
  throw new Error("DATABASE_URL_TEST must be set — refusing to run destructive tests against an unknown database");
}

const prisma = new PrismaClient({ datasourceUrl: databaseUrlTest });

beforeEach(async () => {
  await resetDatabase(prisma);
});

afterAll(async () => {
  await prisma.$disconnect();
});

const USER = "discord-user-1";
const AT = (iso: string) => new Date(iso);

async function sessions(discordUserId = USER) {
  return prisma.voiceSession.findMany({ where: { discordUserId }, orderBy: { joinedAt: "asc" } });
}

describe("startSession", () => {
  it("opens a session with lastSeenAt equal to the join time", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));

    const [row] = await sessions();
    expect(row.joinedAt).toEqual(AT("2026-10-01T20:00:00Z"));
    expect(row.lastSeenAt).toEqual(AT("2026-10-01T20:00:00Z"));
    expect(row.endedAt).toBeNull();
  });

  // 채널 이동은 VoiceStateUpdate를 한 번 더 일으킨다. 새 세션을 열면 한 시간짜리
  // 체류가 30분 둘로 쪼개져 활동 판정이 뒤집힌다.
  it("does not open a second session while one is already open", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await startSession(prisma, USER, AT("2026-10-01T20:25:00Z"));

    const rows = await sessions();
    expect(rows).toHaveLength(1);
    expect(rows[0].joinedAt).toEqual(AT("2026-10-01T20:00:00Z"));
  });

  it("opens a new session after the previous one was closed", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T20:30:00Z"));
    await startSession(prisma, USER, AT("2026-10-01T22:00:00Z"));

    expect(await sessions()).toHaveLength(2);
  });

  it("keeps two people's sessions apart", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await startSession(prisma, "discord-user-2", AT("2026-10-01T20:05:00Z"));

    expect(await sessions()).toHaveLength(1);
    expect(await sessions("discord-user-2")).toHaveLength(1);
  });
});

describe("endSession", () => {
  it("closes the open session", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T21:05:00Z"));

    const [row] = await sessions();
    expect(row.endedAt).toEqual(AT("2026-10-01T21:05:00Z"));
  });

  // 봇이 재시작한 직후 퇴장 이벤트만 받는 경우가 있다. 열린 세션이 없으면
  // 조용히 넘어가야지 던지면 게이트웨이 핸들러가 죽는다.
  it("is a no-op when there is no open session", async () => {
    await endSession(prisma, USER, AT("2026-10-01T21:05:00Z"));

    expect(await sessions()).toHaveLength(0);
  });

  it("does not reopen or touch an already closed session", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T20:30:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T23:00:00Z"));

    const [row] = await sessions();
    expect(row.endedAt).toEqual(AT("2026-10-01T20:30:00Z"));
  });
});

describe("heartbeat", () => {
  it("moves lastSeenAt forward for everyone still in voice", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await startSession(prisma, "discord-user-2", AT("2026-10-01T20:00:00Z"));

    await heartbeat(prisma, [USER, "discord-user-2"], AT("2026-10-01T20:05:00Z"));

    for (const id of [USER, "discord-user-2"]) {
      const [row] = await sessions(id);
      expect(row.lastSeenAt).toEqual(AT("2026-10-01T20:05:00Z"));
    }
  });

  it("leaves out whoever is no longer in voice", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await startSession(prisma, "discord-user-2", AT("2026-10-01T20:00:00Z"));

    await heartbeat(prisma, [USER], AT("2026-10-01T20:05:00Z"));

    const [other] = await sessions("discord-user-2");
    expect(other.lastSeenAt).toEqual(AT("2026-10-01T20:00:00Z"));
  });

  it("does nothing when nobody is in voice", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));

    await heartbeat(prisma, [], AT("2026-10-01T20:05:00Z"));

    const [row] = await sessions();
    expect(row.lastSeenAt).toEqual(AT("2026-10-01T20:00:00Z"));
  });

  it("never touches a closed session", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T20:30:00Z"));

    await heartbeat(prisma, [USER], AT("2026-10-01T21:00:00Z"));

    // 퇴장 시각 그대로. endSession이 lastSeenAt도 그때로 올리는 것은 맞는 동작이고
    // (그 순간 분명히 있었다), 하트비트가 닫힌 세션까지 건드렸다면 21:00이 됐을 것이다.
    const [row] = await sessions();
    expect(row.lastSeenAt).toEqual(AT("2026-10-01T20:30:00Z"));
  });
});

describe("closeStaleSessions", () => {
  // 이 테스트가 이 파일의 요점이다. 재시작 뒤 열린 세션을 닫지 않으면 그 세션의
  // 길이가 영원히 자라고 모두가 영원히 "활동 중"이 된다.
  it("closes sessions the bot never saw end, at their last heartbeat", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await heartbeat(prisma, [USER], AT("2026-10-01T20:40:00Z"));

    const closed = await closeStaleSessions(prisma);

    expect(closed).toBe(1);
    const [row] = await sessions();
    expect(row.endedAt).toEqual(AT("2026-10-01T20:40:00Z"));
  });

  it("leaves already closed sessions alone and reports zero", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T20:30:00Z"));

    expect(await closeStaleSessions(prisma)).toBe(0);
    const [row] = await sessions();
    expect(row.endedAt).toEqual(AT("2026-10-01T20:30:00Z"));
  });

  it("closes every open session, not just one", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await startSession(prisma, "discord-user-2", AT("2026-10-01T20:00:00Z"));

    expect(await closeStaleSessions(prisma)).toBe(2);
  });
});

async function member(discordUserId: string, lastActiveAt: Date | null) {
  return prisma.member.create({
    data: { discordUserId, discordHandle: discordUserId, lastActiveAt },
  });
}

async function lastActiveOf(discordUserId: string) {
  const row = await prisma.member.findUniqueOrThrow({ where: { discordUserId } });
  return row.lastActiveAt;
}

describe("markActiveIfQualified", () => {
  it("does nothing while the open session is still short", async () => {
    await member(USER, null);
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await heartbeat(prisma, [USER], AT("2026-10-01T20:30:00Z"));

    expect(await markActiveIfQualified(prisma, USER)).toBe(false);
    expect(await lastActiveOf(USER)).toBeNull();
  });

  it("raises lastActiveAt once the session passes the threshold", async () => {
    await member(USER, null);
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    // heartbeat()로 상황을 만들지 않는다 — 그쪽도 markActiveIfQualified를 부르므로
    // 이 함수가 "처음으로 올리는" 경로를 보지 못하게 된다. 세션만 직접 늘린다.
    await prisma.voiceSession.updateMany({
      where: { discordUserId: USER, endedAt: null },
      data: { lastSeenAt: AT("2026-10-01T21:05:00Z") },
    });

    expect(await markActiveIfQualified(prisma, USER)).toBe(true);
    expect(await lastActiveOf(USER)).toEqual(AT("2026-10-01T21:05:00Z"));
  });

  it("is idempotent — a second call does not claim to have raised anything", async () => {
    await member(USER, null);
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await prisma.voiceSession.updateMany({
      where: { discordUserId: USER, endedAt: null },
      data: { lastSeenAt: AT("2026-10-01T21:05:00Z") },
    });

    expect(await markActiveIfQualified(prisma, USER)).toBe(true);
    expect(await markActiveIfQualified(prisma, USER)).toBe(false);
    expect(await lastActiveOf(USER)).toEqual(AT("2026-10-01T21:05:00Z"));
  });

  // 경기 저장도 lastActiveAt을 올린다. 음성이 그 값을 뒤로 당기면 어제 내전을 뛴
  // 사람이 미활동으로 바뀐다.
  it("never moves lastActiveAt backwards", async () => {
    await member(USER, AT("2026-10-05T00:00:00Z"));
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await heartbeat(prisma, [USER], AT("2026-10-01T21:05:00Z"));

    expect(await markActiveIfQualified(prisma, USER)).toBe(false);
    expect(await lastActiveOf(USER)).toEqual(AT("2026-10-05T00:00:00Z"));
  });

  // 길드 임포트 전에 음성에 들어온 사람. 세션은 이미 기록됐고, 붙일 회원이 없을 뿐이다.
  it("is a no-op for a discord user who is not a member row yet", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await heartbeat(prisma, [USER], AT("2026-10-01T21:05:00Z"));

    expect(await markActiveIfQualified(prisma, USER)).toBe(false);
  });

  it("uses the closed session's end time, not the call time", async () => {
    await member(USER, null);
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T21:30:00Z"));

    expect(await lastActiveOf(USER)).toEqual(AT("2026-10-01T21:30:00Z"));
  });
});

describe("heartbeat marks activity", () => {
  it("raises lastActiveAt for a member whose open session crossed the threshold", async () => {
    await member(USER, null);
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));

    await heartbeat(prisma, [USER], AT("2026-10-01T21:05:00Z"));

    expect(await lastActiveOf(USER)).toEqual(AT("2026-10-01T21:05:00Z"));
  });
});

describe("countsAsVoicePresence", () => {
  it("is false when the person is not in any channel", () => {
    expect(countsAsVoicePresence(null, "afk-1")).toBe(false);
  });

  it("is true for an ordinary voice channel", () => {
    expect(countsAsVoicePresence("general-voice", "afk-1")).toBe(true);
  });

  // 디스코드가 자리를 비운 사람을 AFK 채널로 옮겨 놓은 것이다. 그걸 체류로 세면
  // /inactive가 찾으라고 만든 바로 그 사람이 영원히 목록에 안 뜬다.
  it("is false for the guild's AFK channel", () => {
    expect(countsAsVoicePresence("afk-1", "afk-1")).toBe(false);
  });

  it("is true everywhere when the guild has no AFK channel configured", () => {
    expect(countsAsVoicePresence("general-voice", null)).toBe(true);
  });
});

describe("startSession — concurrency", () => {
  // 리뷰의 C1. findFirst가 await에서 양보하는 사이에 퇴장 이벤트가 끼어들면,
  // endSession은 아직 없는 행을 못 닫고 그 뒤 create가 영원히 열린 행을 남긴다.
  // 그 행 하나가 그 사람의 이후 모든 체류를 기록에서 지우고, 2분 방문을 "연속 60분"
  // 으로 통과시킨다.
  it("leaves no session open when a leave arrives while the join is still being written", async () => {
    const joining = startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T20:00:01Z"));
    await joining;

    const rows = await sessions();
    expect(rows).toHaveLength(1);
    expect(rows[0].endedAt).not.toBeNull();
  });

  it("opens exactly one session when two join events race", async () => {
    await Promise.all([
      startSession(prisma, USER, AT("2026-10-01T20:00:00Z")),
      startSession(prisma, USER, AT("2026-10-01T20:00:00Z")),
    ]);

    expect(await sessions()).toHaveLength(1);
  });

  it("does not serialise two different people against each other", async () => {
    await Promise.all([
      startSession(prisma, USER, AT("2026-10-01T20:00:00Z")),
      startSession(prisma, "discord-user-2", AT("2026-10-01T20:00:00Z")),
    ]);

    expect(await sessions()).toHaveLength(1);
    expect(await sessions("discord-user-2")).toHaveLength(1);
  });
});

describe("closeAbsentSessions", () => {
  // 리뷰의 I1. ClientReady는 클라이언트당 한 번만 오므로, 게이트웨이가 재접속하며
  // 퇴장 이벤트를 흘리면 재시작 전까지 스스로 낫지 않는다. 하트비트는 "지금 누가
  // 있나"를 이미 알고 있으니 그 정보로 고칠 수 있다.
  it("closes an open session for someone who is no longer in voice", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await heartbeat(prisma, [USER], AT("2026-10-01T20:40:00Z"));

    await closeAbsentSessions(prisma, []);

    const [row] = await sessions();
    // 마지막으로 확인된 시각까지만 센다 — 그 뒤로도 있었다는 증거가 없다.
    expect(row.endedAt).toEqual(AT("2026-10-01T20:40:00Z"));
  });

  it("leaves alone the people who are still in voice", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));

    await closeAbsentSessions(prisma, [USER]);

    const [row] = await sessions();
    expect(row.endedAt).toBeNull();
  });

  it("marks activity for a stay that had already passed the threshold", async () => {
    await member(USER, null);
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await prisma.voiceSession.updateMany({
      where: { discordUserId: USER, endedAt: null },
      data: { lastSeenAt: AT("2026-10-01T21:30:00Z") },
    });

    await closeAbsentSessions(prisma, []);

    expect(await lastActiveOf(USER)).toEqual(AT("2026-10-01T21:30:00Z"));
  });
});

describe("closeStaleSessions — marks activity too", () => {
  // 리뷰의 I4. 60분을 넘겼는데 표시만 못 한 체류가 재시작 때 조용히 닫히고, 새로 열린
  // 짧은 세션이 "최신"이 되면 그 체류는 영구히 유실된다.
  it("raises lastActiveAt for a qualifying session it closes", async () => {
    await member(USER, null);
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await prisma.voiceSession.updateMany({
      where: { discordUserId: USER, endedAt: null },
      data: { lastSeenAt: AT("2026-10-01T21:30:00Z") },
    });

    await closeStaleSessions(prisma);

    expect(await lastActiveOf(USER)).toEqual(AT("2026-10-01T21:30:00Z"));
  });
});

describe("heartbeat — one failure must not skip everyone else", () => {
  it("still marks the second person when the first one's lookup throws", async () => {
    await member(USER, null);
    await member("discord-user-2", null);
    for (const id of [USER, "discord-user-2"]) {
      await startSession(prisma, id, AT("2026-10-01T20:00:00Z"));
    }
    await prisma.voiceSession.updateMany({
      where: { endedAt: null },
      data: { lastSeenAt: AT("2026-10-01T21:30:00Z") },
    });

    // 첫 사람의 조회만 던지는 클라이언트. 나머지는 진짜 prisma로 넘긴다.
    const flaky = {
      ...prisma,
      voiceSession: {
        ...prisma.voiceSession,
        updateMany: prisma.voiceSession.updateMany.bind(prisma.voiceSession),
        findFirst: (args: { where: { discordUserId: string } }) => {
          if (args.where.discordUserId === USER) return Promise.reject(new Error("boom"));
          return prisma.voiceSession.findFirst(args as never);
        },
      },
      member: prisma.member,
    } as unknown as typeof prisma;

    await heartbeat(flaky, [USER, "discord-user-2"], AT("2026-10-01T21:35:00Z"));

    expect(await lastActiveOf("discord-user-2")).toEqual(AT("2026-10-01T21:35:00Z"));
  });
});
