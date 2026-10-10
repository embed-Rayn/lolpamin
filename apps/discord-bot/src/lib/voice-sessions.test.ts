import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { closeStaleSessions, endSession, heartbeat, startSession } from "./voice-sessions";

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
