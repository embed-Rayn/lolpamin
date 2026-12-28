import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type GameMode, type Prisma } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { getLeaderboard } from "./get-leaderboard";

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

// Ten games today: placed and not resting, so the member is on the board.
async function ranked(data: Prisma.MemberCreateInput, mode: GameMode = "RIFT") {
  const member = await prisma.member.create({ data });
  for (let i = 0; i < 10; i++) {
    await prisma.gameResult.create({
      data: {
        playedAt: new Date(),
        winner: "BLUE",
        mode,
        participants: { create: { memberId: member.id, team: "BLUE", mmrBefore: 1000, mmrAfter: 1000 } },
      },
    });
  }
  return member;
}

describe("getLeaderboard", () => {
  it("returns members ordered by mmr descending with 1-indexed rank", async () => {
    await ranked({ discordUserId: "d-1", realName: "낮음", mmr: 1200 });
    await ranked({ discordUserId: "d-2", realName: "높음", mmr: 1800 });
    await ranked({ discordUserId: "d-3", realName: "중간", mmr: 1500 });

    const result = await getLeaderboard(prisma, 10);

    expect(result).toEqual([
      { rank: 1, name: "높음", mmr: 1800 },
      { rank: 2, name: "중간", mmr: 1500 },
      { rank: 3, name: "낮음", mmr: 1200 },
    ]);
  });

  it("respects the limit", async () => {
    await ranked({ discordUserId: "d-1", realName: "A", mmr: 1000 });
    await ranked({ discordUserId: "d-2", realName: "B", mmr: 1100 });
    await ranked({ discordUserId: "d-3", realName: "C", mmr: 1200 });

    const result = await getLeaderboard(prisma, 2);

    expect(result).toHaveLength(2);
    expect(result[0].name).toBe("C");
    expect(result[1].name).toBe("B");
  });

  it("falls back to discordHandle then kakaoNickname when realName is missing", async () => {
    await ranked({ discordUserId: "d-1", discordHandle: "handle_only", mmr: 1000 });

    const result = await getLeaderboard(prisma, 10);

    expect(result[0].name).toBe("handle_only");
  });

  it("never repeats a rank number between tied members", async () => {
    await ranked({ discordUserId: "d-1", realName: "동점-A", mmr: 1500 });
    await ranked({ discordUserId: "d-2", realName: "동점-B", mmr: 1500 });
    await ranked({ discordUserId: "d-3", realName: "3위", mmr: 1400 });

    const result = await getLeaderboard(prisma, 10);

    expect(result.map((e) => e.rank)).toEqual([1, 2, 3]);
  });

  it("is empty when nobody is ranked", async () => {
    await prisma.member.create({ data: { discordUserId: "d-1", realName: "A", mmr: 1500 } });

    expect(await getLeaderboard(prisma, 10)).toEqual([]);
  });

  it("orders tied members deterministically by id", async () => {
    const a = await ranked({ discordUserId: "d-1", realName: "A", mmr: 1500 });
    const b = await ranked({ discordUserId: "d-2", realName: "B", mmr: 1500 });
    const [first, second] = [a, b].sort((x, y) => (x.id < y.id ? -1 : 1));

    const result = await getLeaderboard(prisma, 10);

    expect(result.map((e) => e.name)).toEqual([first.realName, second.realName]);
  });
});

describe("getLeaderboard (ARAM)", () => {
  it("ranks by aramMmr for ARAM", async () => {
    // Both members have a high rift mmr but a low/mid aram one — if the mode were
    // ignored and mmr used instead, the ordering below would come out reversed.
    await ranked({ discordUserId: "d-1", realName: "낮음", mmr: 5000, aramMmr: 1000 }, "ARAM");
    await ranked({ discordUserId: "d-2", realName: "높음", mmr: 4000, aramMmr: 1500 }, "ARAM");

    const result = await getLeaderboard(prisma, 10, "ARAM");

    expect(result).toEqual([
      { rank: 1, name: "높음", mmr: 1500 },
      { rank: 2, name: "낮음", mmr: 1000 },
    ]);
  });

  it("still defaults to the rift rating when no mode is given", async () => {
    await ranked({ discordUserId: "d-1", realName: "A", mmr: 1000, aramMmr: 2000 });

    const result = await getLeaderboard(prisma, 10);

    expect(result[0].mmr).toBe(1000);
  });
});
