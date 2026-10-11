import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { toLocalDate } from "@/lib/local-date";

const databaseUrlTest = process.env.DATABASE_URL_TEST;
if (!databaseUrlTest) {
  throw new Error("DATABASE_URL_TEST must be set — refusing to run destructive tests against an unknown database");
}

const prisma = new PrismaClient({ datasourceUrl: databaseUrlTest });

// queries/inactive.ts는 앱 싱글턴 prisma를 임포트한다. 테스트에서는 테스트 DB를 보는
// 클라이언트로 바꿔치기한다 — members.test.ts와 같은 방식이다.
vi.mock("@/lib/prisma", async () => {
  const { PrismaClient: Client } = await import("@lolpamin/db");
  return { prisma: new Client({ datasourceUrl: process.env.DATABASE_URL_TEST }) };
});

const { getInactiveReportData } = await import("./inactive");

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

beforeEach(async () => {
  await resetDatabase(prisma);
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function discordMember(overrides: {
  discordUserId: string;
  discordDisplayName?: string | null;
  discordHandle?: string | null;
  realName?: string | null;
  lastActiveAt?: Date | null;
  createdAt?: Date;
  mmr?: number;
}) {
  return prisma.member.create({
    data: {
      discordUserId: overrides.discordUserId,
      discordHandle: overrides.discordHandle ?? "handle",
      discordDisplayName: overrides.discordDisplayName ?? null,
      realName: overrides.realName ?? null,
      lastActiveAt: overrides.lastActiveAt ?? null,
      ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
      ...(overrides.mmr !== undefined ? { mmr: overrides.mmr } : {}),
    },
  });
}

/** 길이를 분 단위로 지정해 끝난 음성 체류 하나를 남긴다. */
async function voiceStay(discordUserId: string, endedAt: Date, minutes: number) {
  return prisma.voiceSession.create({
    data: {
      discordUserId,
      joinedAt: new Date(endedAt.getTime() - minutes * 60_000),
      lastSeenAt: endedAt,
      endedAt,
    },
  });
}

describe("getInactiveReportData", () => {
  // 관리자가 고치는 칸이므로 저장된 날을 그대로 되비춰야 한다 — 경과일에서 역산하면
  // 시각에 따라 하루 어긋난다.
  it("shows the stored last-active day itself", async () => {
    const lastActive = new Date();
    lastActive.setDate(lastActive.getDate() - 20);
    lastActive.setHours(23, 30, 0, 0);
    await discordMember({ discordUserId: "d1", lastActiveAt: lastActive });

    const [row] = (await getInactiveReportData()).rows;

    expect(row.lastActiveDate).toBe(toLocalDate(lastActive));
  });

  it("shows the Discord nickname, since that is the only identity left", async () => {
    await discordMember({ discordUserId: "d1", discordHandle: "k._.dj", discordDisplayName: "늑구", lastActiveAt: daysAgo(30) });

    const data = await getInactiveReportData();

    expect(data.rows).toHaveLength(1);
    expect(data.rows[0].discordName).toBe("늑구");
  });

  it("falls back to the handle when the member has no server nickname", async () => {
    await discordMember({ discordUserId: "d1", discordHandle: "k._.dj", lastActiveAt: daysAgo(30) });

    expect((await getInactiveReportData()).rows[0].discordName).toBe("k._.dj");
  });

  it("includes a member who never had any activity, counted from createdAt", async () => {
    await discordMember({ discordUserId: "d1", lastActiveAt: null, createdAt: daysAgo(30) });

    expect((await getInactiveReportData()).rows).toHaveLength(1);
  });

  it("does not flag a member who joined today", async () => {
    await discordMember({ discordUserId: "d1", lastActiveAt: null, createdAt: daysAgo(1) });

    expect((await getInactiveReportData()).rows).toEqual([]);
  });

  // 이 칸이 없으면 운영자는 lastActiveAt이 음성에서 온 건지 경기에서 온 건지 수동
  // 입력인지 구별할 수 없어 리포트를 믿기 어렵다.
  it("reports the end of the newest hour-long voice session", async () => {
    await discordMember({ discordUserId: "d1", lastActiveAt: daysAgo(30) });
    await voiceStay("d1", daysAgo(30), 90);
    // 더 최근이지만 자격 미달이라 무시돼야 한다.
    await voiceStay("d1", daysAgo(10), 20);

    const [row] = (await getInactiveReportData()).rows;

    expect(row.lastVoiceDate).toBe(toLocalDate(daysAgo(30)));
  });

  it("leaves the voice column empty for a member with no qualifying session", async () => {
    await discordMember({ discordUserId: "d1", lastActiveAt: daysAgo(30) });
    await voiceStay("d1", daysAgo(12), 30);

    expect((await getInactiveReportData()).rows[0].lastVoiceDate).toBeNull();
  });

  it("does not attribute one member's voice session to another", async () => {
    await discordMember({ discordUserId: "d1", lastActiveAt: daysAgo(30) });
    await discordMember({ discordUserId: "d2", lastActiveAt: daysAgo(30) });
    await voiceStay("d2", daysAgo(20), 120);

    const byId = new Map((await getInactiveReportData()).rows.map((r) => [r.id, r]));
    const first = await prisma.member.findUniqueOrThrow({ where: { discordUserId: "d1" } });

    expect(byId.get(first.id)!.lastVoiceDate).toBeNull();
  });

  it("counts the long-inactive separately", async () => {
    await discordMember({ discordUserId: "d1", lastActiveAt: daysAgo(8) });
    await discordMember({ discordUserId: "d2", lastActiveAt: daysAgo(40) });

    const data = await getInactiveReportData();

    expect(data.totalInactive).toBe(2);
    expect(data.longInactiveCount).toBe(1);
  });

  it("reports the share of the whole roster, not of the inactive ones", async () => {
    await discordMember({ discordUserId: "d1", lastActiveAt: daysAgo(40) });
    await discordMember({ discordUserId: "d2", lastActiveAt: new Date() });
    await discordMember({ discordUserId: "d3", lastActiveAt: new Date() });
    await discordMember({ discordUserId: "d4", lastActiveAt: new Date() });

    expect((await getInactiveReportData()).ratioLabel).toBe("25%");
  });
});
