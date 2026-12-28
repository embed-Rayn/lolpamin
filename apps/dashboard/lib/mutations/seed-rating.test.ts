import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type GameKind, type GameMode, type Prisma } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { seedUnplayedRatings } from "./seed-rating";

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

const BEFORE_RESET = new Date("2026-09-01T00:00:00Z");
const RESET_AT = new Date("2026-10-01T00:00:00Z");
const AFTER_RESET = new Date("2026-11-01T00:00:00Z");

// Ratings no tier starts on, so an untouched member is told apart from a seeded one.
const ODD_RATINGS = { mmr: 1333, mmrSigma: 91.5, aramMmr: 1077, aramMmrSigma: 82.5 };

async function createMember(data: Prisma.MemberUncheckedCreateInput = {}) {
  return prisma.member.create({ data: { ...ODD_RATINGS, ...data } });
}

// Written straight to the table: the rule only reads who played what, not the ratings of the game.
async function recordGame(
  memberId: string,
  game: { mode?: GameMode; kind?: GameKind; cancelledAt?: Date; createdAt?: Date } = {},
) {
  await prisma.gameResult.create({
    data: {
      playedAt: new Date("2026-09-01T12:00:00Z"),
      winner: "BLUE",
      ...game,
      participants: { create: { memberId, team: "BLUE", mmrBefore: 1200, mmrAfter: 1230 } },
    },
  });
}

async function seed(memberIds: string[], options?: { evenAfterSoftReset?: boolean }) {
  await prisma.$transaction((tx) => seedUnplayedRatings(tx, memberIds, options));
}

async function ratingsOf(id: string) {
  return prisma.member.findUniqueOrThrow({
    where: { id },
    select: { mmr: true, mmrSigma: true, aramMmr: true, aramMmrSigma: true },
  });
}

describe("seedUnplayedRatings", () => {
  it("puts a member with no counted game on the tier's start rating in both modes", async () => {
    const member = await createMember({ tier: "DIAMOND_4", mmr: 1000 });

    await seed([member.id]);

    expect(await ratingsOf(member.id)).toEqual({ mmr: 1240, mmrSigma: 250, aramMmr: 1240, aramMmrSigma: 250 });
  });

  it("leaves a played mode alone and seeds the other", async () => {
    const member = await createMember({ tier: "GOLD_4" });
    await recordGame(member.id, { mode: "RIFT" });

    await seed([member.id]);

    expect(await ratingsOf(member.id)).toEqual({ mmr: 1333, mmrSigma: 91.5, aramMmr: 1120, aramMmrSigma: 250 });
  });

  it("judges each member of one call separately", async () => {
    const played = await createMember({ tier: "GOLD_4" });
    const unplayed = await createMember({ tier: "GOLD_4" });
    const notNamed = await createMember({ tier: "GOLD_4" });
    await recordGame(played.id, { mode: "ARAM" });

    await seed([played.id, unplayed.id]);

    expect(await ratingsOf(played.id)).toEqual({ mmr: 1120, mmrSigma: 250, aramMmr: 1077, aramMmrSigma: 82.5 });
    expect(await ratingsOf(unplayed.id)).toEqual({ mmr: 1120, mmrSigma: 250, aramMmr: 1120, aramMmrSigma: 250 });
    expect(await ratingsOf(notNamed.id)).toEqual(ODD_RATINGS);
  });

  // normalizeKakaoNicknames leaves the loser's games on the tombstone.
  it("counts games still held by an absorbed row", async () => {
    const survivor = await createMember({ tier: "DIAMOND_4" });
    const tombstone = await createMember({ mergedIntoId: survivor.id });
    await recordGame(tombstone.id, { mode: "RIFT" });
    await recordGame(tombstone.id, { mode: "ARAM" });

    await seed([survivor.id]);

    expect(await ratingsOf(survivor.id)).toEqual(ODD_RATINGS);
  });

  it("ignores cancelled, tournament and pre-reset games", async () => {
    const member = await createMember({ tier: "DIAMOND_4" });
    await prisma.ratingReset.create({ data: { kind: "HARD", memberCount: 1, resetAt: RESET_AT } });
    await recordGame(member.id, { createdAt: AFTER_RESET, cancelledAt: AFTER_RESET });
    await recordGame(member.id, { createdAt: AFTER_RESET, kind: "TOURNAMENT" });
    await recordGame(member.id, { createdAt: AFTER_RESET, kind: "SCRIM" });
    await recordGame(member.id, { createdAt: BEFORE_RESET });

    await seed([member.id]);

    expect(await ratingsOf(member.id)).toEqual({ mmr: 1240, mmrSigma: 250, aramMmr: 1240, aramMmrSigma: 250 });
  });

  it("keeps the carried-over rating after a SOFT reset", async () => {
    const member = await createMember({ tier: "DIAMOND_4", createdAt: BEFORE_RESET });
    await prisma.ratingReset.create({ data: { kind: "SOFT", memberCount: 1, resetAt: RESET_AT } });

    await seed([member.id]);
    expect(await ratingsOf(member.id)).toEqual(ODD_RATINGS);

    await seed([member.id], { evenAfterSoftReset: true });
    expect(await ratingsOf(member.id)).toEqual({ mmr: 1240, mmrSigma: 250, aramMmr: 1240, aramMmrSigma: 250 });
  });

  it("seeds a member created after the SOFT reset", async () => {
    const member = await createMember({ tier: "DIAMOND_4", createdAt: AFTER_RESET });
    await prisma.ratingReset.create({ data: { kind: "SOFT", memberCount: 1, resetAt: RESET_AT } });

    await seed([member.id]);

    expect(await ratingsOf(member.id)).toEqual({ mmr: 1240, mmrSigma: 250, aramMmr: 1240, aramMmrSigma: 250 });
  });

  it("looks only at the newest reset, so a HARD one ends the SOFT exception", async () => {
    const member = await createMember({ tier: "DIAMOND_4", createdAt: BEFORE_RESET });
    await prisma.ratingReset.create({ data: { kind: "HARD", memberCount: 1, resetAt: AFTER_RESET } });
    await prisma.ratingReset.create({ data: { kind: "SOFT", memberCount: 1, resetAt: RESET_AT } });

    await seed([member.id]);

    expect(await ratingsOf(member.id)).toEqual({ mmr: 1240, mmrSigma: 250, aramMmr: 1240, aramMmrSigma: 250 });
  });

  it("does not touch updatedAt when nothing changes", async () => {
    const member = await createMember({ tier: "DIAMOND_4" });
    await seed([member.id]);
    const { updatedAt } = await prisma.member.findUniqueOrThrow({ where: { id: member.id } });

    await seed([member.id]);

    expect((await prisma.member.findUniqueOrThrow({ where: { id: member.id } })).updatedAt).toEqual(updatedAt);
  });
});
