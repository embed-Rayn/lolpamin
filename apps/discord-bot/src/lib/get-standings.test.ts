import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type GameKind, type GameMode } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { getStandings, standingLabel } from "./get-standings";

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

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

// One-sided games: the status rules only look at one member's rows, and a shared opponent
// would itself climb onto the standings.
async function playAlone(
  memberId: string,
  count: number,
  playedAt: Date,
  options: { mode?: GameMode; kind?: GameKind; cancelled?: boolean } = {},
) {
  for (let i = 0; i < count; i++) {
    await prisma.gameResult.create({
      data: {
        playedAt,
        winner: "BLUE",
        mode: options.mode,
        kind: options.kind,
        cancelledAt: options.cancelled ? new Date() : null,
        participants: { create: { memberId, team: "BLUE", mmrBefore: 1000, mmrAfter: 1000 } },
      },
    });
  }
}

const member = (realName: string, mmr: number) =>
  prisma.member.create({ data: { realName, discordUserId: `d-${realName}`, mmr } });

// The same STANDINGS fixture and expectations as the board's test
// (apps/dashboard/lib/queries/members.test.ts), which keeps the two in step.
async function seedStandings() {
  const a = await member("A", 1300);
  const b = await member("B", 1300);
  const c = await member("C", 1500);
  const d = await member("D", 1400);
  const e = await member("E", 1200);
  const tombstone = await prisma.member.create({ data: { kakaoNickname: "A-old", mergedIntoId: a.id } });
  await playAlone(a.id, 6, daysAgo(1));
  await playAlone(tombstone.id, 4, daysAgo(1));
  await playAlone(b.id, 10, daysAgo(1));
  await playAlone(c.id, 9, daysAgo(1));
  await playAlone(d.id, 10, daysAgo(20));
  return { a, b, c, d, e };
}

describe("getStandings", () => {
  it("ranks only members who are placed and not resting, without repeating a number", async () => {
    const { a, b, c, d, e } = await seedStandings();

    const standings = await getStandings(prisma, "RIFT");

    const [first, second] = [a, b].sort((x, y) => x.id.localeCompare(y.id));
    expect(standings.map((s) => [s.memberId, s.name, s.mmr, s.playedCount, s.status, s.rank])).toEqual([
      [c.id, "C", 1500, 9, "PLACEMENT", null],
      [d.id, "D", 1400, 10, "RESTING", null],
      [first.id, first.realName, 1300, 10, "RANKED", 1],
      [second.id, second.realName, 1300, 10, "RANKED", 2],
      [e.id, "E", 1200, 0, "UNPLAYED", null],
    ]);
  });

  // A replay can be uploaded days late, so entry order says nothing about the last game.
  it("uses the newest playedAt, not the last game entered", async () => {
    const { id } = await member("A", 1300);
    await playAlone(id, 1, daysAgo(0));
    await playAlone(id, 9, daysAgo(20));

    expect(await getStandings(prisma, "RIFT")).toMatchObject([{ status: "RANKED", rank: 1 }]);
  });

  it("ignores tournament and cancelled games for status", async () => {
    const { id } = await member("D", 1400);
    await playAlone(id, 10, daysAgo(20));
    await playAlone(id, 1, daysAgo(0), { kind: "TOURNAMENT" });
    await playAlone(id, 1, daysAgo(0), { cancelled: true });

    expect(await getStandings(prisma, "RIFT")).toMatchObject([{ status: "RESTING", rank: null, playedCount: 10 }]);
  });

  it("ignores games entered before the last reset", async () => {
    const { id } = await member("A", 1300);
    await playAlone(id, 10, daysAgo(1));
    await prisma.ratingReset.create({
      data: { kind: "SOFT", memberCount: 1, resetAt: new Date(Date.now() + 60_000) },
    });

    expect(await getStandings(prisma, "RIFT")).toMatchObject([{ status: "UNPLAYED", playedCount: 0 }]);
  });

  it("judges each mode on its own games and rating", async () => {
    const { id } = await prisma.member.create({ data: { realName: "A", mmr: 1300, aramMmr: 1100 } });
    await playAlone(id, 10, daysAgo(1));

    expect(await getStandings(prisma, "ARAM")).toMatchObject([
      { mmr: 1100, status: "UNPLAYED", playedCount: 0, rank: null },
    ]);
  });

  it("leaves out absorbed rows", async () => {
    const { id } = await member("A", 1300);
    await prisma.member.create({ data: { kakaoNickname: "A-old", mergedIntoId: id } });

    expect(await getStandings(prisma, "RIFT")).toHaveLength(1);
  });

  it("judges resting against the given time", async () => {
    const { id } = await member("A", 1300);
    await playAlone(id, 10, daysAgo(1));

    expect(await getStandings(prisma, "RIFT", daysAgo(-30))).toMatchObject([{ status: "RESTING" }]);
  });
});

describe("standingLabel", () => {
  it.each([
    [{ status: "RANKED", playedCount: 12, rank: 3 }, "전체 3위"],
    [{ status: "PLACEMENT", playedCount: 3, rank: null }, "배치 중 3/10"],
    [{ status: "RESTING", playedCount: 12, rank: null }, "휴식 중"],
    [{ status: "UNPLAYED", playedCount: 0, rank: null }, "아직 경기 없음"],
  ] as const)("describes %o as %s", (standing, label) => {
    expect(standingLabel(standing)).toBe(label);
  });
});
