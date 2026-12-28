import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type Prisma } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { getAnalyticsData, parseAnalyticsFilter } from "./analytics";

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

const NOW = new Date("2026-12-28T03:00:00Z"); // noon in Seoul

const member = (realName: string, extra: Prisma.MemberUncheckedCreateInput = {}) =>
  prisma.member.create({ data: { realName, ...extra } });

// playedAt in Seoul time. createdAt follows it unless given.
const game = (memberIds: string[], seoul: string, extra: Partial<Prisma.GameResultUncheckedCreateInput> = {}) => {
  const playedAt = new Date(`${seoul}+09:00`);
  return prisma.gameResult.create({
    data: {
      playedAt,
      createdAt: playedAt,
      winner: "BLUE",
      ...extra,
      participants: { create: memberIds.map((memberId) => ({ memberId, team: "BLUE" as const, mmrBefore: 1000, mmrAfter: 1000 })) },
    },
  });
};

const load = (params: Record<string, string> = {}) => getAnalyticsData(prisma, parseAnalyticsFilter(params), NOW);
const days = async (params: Record<string, string>) => (await load(params)).seats.map((s) => s.day);

describe("parseAnalyticsFilter", () => {
  it("defaults to rift, all time", () => {
    expect(parseAnalyticsFilter({})).toEqual({ mode: "RIFT", season: null, from: null, to: null });
  });
  it.each(["0", "-1", "abc", "1.5", "99999", "all", ""])("reads season %j as all time", (season) => {
    expect(parseAnalyticsFilter({ season }).season).toBeNull();
  });
  it("prefers dates over a season, swaps a reversed range and drops an impossible day", () => {
    expect(parseAnalyticsFilter({ season: "1", from: "2026-12-05", to: "2026-12-01" })).toEqual({
      mode: "RIFT", season: null, from: "2026-12-01", to: "2026-12-05",
    });
    expect(parseAnalyticsFilter({ from: "2026-02-31", to: "2026-12-01" })).toMatchObject({ from: null, to: "2026-12-01" });
  });
  it("ignores repeated parameters", () => {
    expect(parseAnalyticsFilter({ mode: ["ARAM", "RIFT"], from: ["2026-12-01", "x"] })).toMatchObject({ mode: "RIFT", from: null });
  });
});

describe("getAnalyticsData", () => {
  it("counts live internal games of the mode, hand-entered ones included", async () => {
    const a = await member("가");
    await game([a.id], "2026-12-20T21:00:00");
    await game([a.id], "2026-12-20T21:00:00", { cancelledAt: NOW });
    await game([a.id], "2026-12-20T21:00:00", { kind: "TOURNAMENT" });
    await game([a.id], "2026-12-20T21:00:00", { kind: "SCRIM" });
    await game([a.id], "2026-12-20T21:00:00", { mode: "ARAM" });
    const data = await load();
    expect(data.gameCount).toBe(1);
    expect(data.seats).toEqual([expect.objectContaining({ day: "2026-12-20", memberId: a.id, win: true })]);
    expect(data.members).toEqual([expect.objectContaining({ recent: 1, otherRecent: 1, previous: 0, otherPrevious: 0 })]);
  });

  it("reads the ARAM view, a loss and both tiers", async () => {
    const a = await member("가", { tier: "GOLD_1", peakTier: "DIAMOND_4" });
    await game([a.id], "2026-12-20T21:00:00", { mode: "ARAM", winner: "RED" });
    await game([a.id], "2026-12-21T21:00:00");
    await game([a.id], "2026-12-22T21:00:00");
    const data = await load({ mode: "ARAM" });
    expect(data.seats).toEqual([expect.objectContaining({ day: "2026-12-20", team: "BLUE", win: false })]);
    expect(data.members).toEqual([
      expect.objectContaining({ tier: "GOLD_1", peakTier: "DIAMOND_4", recent: 1, otherRecent: 2, lastPlayed: "2026-12-20" }),
    ]);
  });

  it("cuts days at 06:00 Seoul, both ends inclusive", async () => {
    const a = await member("가");
    await game([a.id], "2026-12-01T05:59:00"); // still Nov 30
    await game([a.id], "2026-12-01T06:00:00");
    await game([a.id], "2026-12-03T05:59:00"); // still Dec 2
    await game([a.id], "2026-12-03T06:00:00");
    expect(await days({ from: "2026-12-01", to: "2026-12-02" })).toEqual(["2026-12-01", "2026-12-02"]);
    expect(await days({ from: "2026-12-02" })).toEqual(["2026-12-02", "2026-12-03"]);
  });

  it("cuts seasons by entry time and anchors a past season at its reset", async () => {
    const a = await member("가");
    const resetAt = new Date("2026-09-30T15:00:00Z"); // Oct 1 00:00 Seoul, game day Sep 30
    await prisma.ratingReset.create({ data: { kind: "SOFT", resetAt, memberCount: 1 } });
    await game([a.id], "2026-09-10T21:00:00");
    await game([a.id], "2026-09-29T21:00:00", { createdAt: resetAt });
    await game([a.id], "2026-09-29T22:00:00", { createdAt: new Date(resetAt.getTime() + 1) });
    const first = await load({ season: "1" });
    expect(first.gameCount).toBe(2);
    expect(first.windows).toEqual({
      recent: { from: "2026-09-03", to: "2026-09-30" },
      previous: { from: "2026-08-06", to: "2026-09-02" },
    });
    expect((await load({ season: "2" })).gameCount).toBe(1);
    expect(first.seasons).toEqual([
      { number: 1, from: "2026-09-10", to: "2026-09-30" },
      { number: 2, from: "2026-09-30", to: null },
    ]);
    const missing = await load({ season: "3" });
    expect([missing.filter.season, missing.gameCount]).toEqual([null, 3]);
  });

  it("splits the windows at 28 days and never anchors in the future", async () => {
    const a = await member("가");
    await game([a.id], "2026-12-01T21:00:00"); // first recent day
    await game([a.id], "2026-11-30T21:00:00");
    await game([a.id], "2026-11-03T21:00:00"); // first previous day
    await game([a.id], "2026-11-02T21:00:00");
    const data = await load({ to: "2027-06-01" });
    expect(data.windows.recent).toEqual({ from: "2026-12-01", to: "2026-12-28" });
    expect(data.members[0]).toMatchObject({ recent: 1, previous: 2, lastPlayed: "2026-12-01" });
  });

  it("keeps window members when a new season has no games", async () => {
    const a = await member("가");
    await game([a.id], "2026-12-10T21:00:00");
    await prisma.ratingReset.create({ data: { kind: "HARD", resetAt: new Date("2026-12-27T00:00:00Z"), memberCount: 1 } });
    const data = await load({ season: "2" });
    expect([data.gameCount, data.seats.length, data.members.length]).toEqual([0, 0, 1]);
    expect(data.members[0].recent).toBe(1);
  });

  it("shows only members of the mode, and skips tombstones", async () => {
    const a = await member("가");
    const aramOnly = await member("나");
    const tombstone = await member("다", { mergedIntoId: a.id });
    await game([a.id, tombstone.id], "2026-12-20T21:00:00");
    await game([aramOnly.id], "2026-12-20T21:00:00", { mode: "ARAM" });
    expect((await load()).members.map((m) => m.id)).toEqual([a.id]);
  });

  it("works on an empty database", async () => {
    expect(await load()).toMatchObject({ members: [], seats: [], gameCount: 0, seasons: [{ number: 1, from: null, to: null }] });
  });
});
