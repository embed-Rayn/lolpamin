import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { updateMemberTier } from "./update-member-tier";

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

describe("updateMemberTier", () => {
  it("starts every member at unranked", async () => {
    const member = await prisma.member.create({ data: { kakaoNickname: "유대혁/95/유대혁#KR1" } });
    expect(member.tier).toBe("UNRANKED");
  });

  it("stores the chosen tier", async () => {
    const member = await prisma.member.create({ data: { kakaoNickname: "유대혁/95/유대혁#KR1" } });

    await updateMemberTier(prisma, member.id, "EMERALD_2");

    const after = await prisma.member.findUniqueOrThrow({ where: { id: member.id } });
    expect(after.tier).toBe("EMERALD_2");
  });

  it("can be moved back down to unranked", async () => {
    const member = await prisma.member.create({
      data: { kakaoNickname: "유대혁/95/유대혁#KR1", tier: "DIAMOND_1" },
    });

    await updateMemberTier(prisma, member.id, "UNRANKED");

    const after = await prisma.member.findUniqueOrThrow({ where: { id: member.id } });
    expect(after.tier).toBe("UNRANKED");
  });

  it("throws when the member does not exist", async () => {
    await expect(
      updateMemberTier(prisma, "00000000-0000-0000-0000-000000000000", "GOLD_3"),
    ).rejects.toThrow();
  });

  async function recordRiftGame(memberId: string) {
    await prisma.gameResult.create({
      data: {
        playedAt: new Date("2026-09-01T12:00:00Z"),
        winner: "BLUE",
        participants: { create: { memberId, team: "BLUE", mmrBefore: 1200, mmrAfter: 1333 } },
      },
    });
  }

  it("moves the rating of a member with no game along with the tier", async () => {
    const member = await prisma.member.create({ data: { kakaoNickname: "홍길동/90/테스트#KR1" } });

    await updateMemberTier(prisma, member.id, "DIAMOND_4");
    expect(await prisma.member.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({
      mmr: 1240, mmrSigma: 250, aramMmr: 1240, aramMmrSigma: 250,
    });

    await updateMemberTier(prisma, member.id, "GOLD_4");
    expect(await prisma.member.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({
      mmr: 1120, mmrSigma: 250, aramMmr: 1120, aramMmrSigma: 250,
    });
  });

  it("keeps the rating of a played mode and moves only the unplayed one", async () => {
    const member = await prisma.member.create({
      data: { kakaoNickname: "홍길동/90/테스트#KR1", mmr: 1333, mmrSigma: 90 },
    });
    await recordRiftGame(member.id);

    await updateMemberTier(prisma, member.id, "DIAMOND_4");

    expect(await prisma.member.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({
      tier: "DIAMOND_4", mmr: 1333, mmrSigma: 90, aramMmr: 1240, aramMmrSigma: 250,
    });
  });
});
