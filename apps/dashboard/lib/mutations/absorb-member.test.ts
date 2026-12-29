import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type Prisma } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { absorbMember, ABSORB_MEMBER_ERRORS } from "./absorb-member";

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

describe("absorbMember", () => {
  it("marks the loser as merged without deleting it", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1", discordHandle: "daehyeok_" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "유대혁/95/유대혁#KR1" } });

    await absorbMember(prisma, loser.id, survivor.id);

    const after = await prisma.member.findUnique({ where: { id: loser.id } });
    expect(after?.mergedIntoId).toBe(survivor.id);
    expect(after?.kakaoNickname).toBe("유대혁/95/유대혁#KR1");
  });

  it("leaves the loser's mention logs on the loser", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "유대혁/95/유대혁#KR1" } });
    await prisma.mentionLog.create({
      data: { memberId: loser.id, mentionedAt: new Date(2026, 7, 1), rawMessage: "@유대혁" },
    });

    await absorbMember(prisma, loser.id, survivor.id);

    expect(await prisma.mentionLog.count({ where: { memberId: loser.id } })).toBe(1);
    expect(await prisma.mentionLog.count({ where: { memberId: survivor.id } })).toBe(0);
  });

  it("fills the survivor's blank fields and keeps its mmr", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1", mmr: 1200 } });
    const loser = await prisma.member.create({
      data: { kakaoNickname: "유대혁/95/유대혁#KR1", realName: "유대혁", age: 95, riotId: "유대혁#KR1", mmr: 900 },
    });

    await absorbMember(prisma, loser.id, survivor.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect(after.realName).toBe("유대혁");
    expect(after.age).toBe(95);
    expect(after.riotId).toBe("유대혁#KR1");
    expect(after.mmr).toBe(1200);
  });

  it("does not overwrite a field the survivor already has", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1", realName: "사람이 고친 이름" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "유대혁/95/유대혁#KR1", realName: "유대혁" } });

    await absorbMember(prisma, loser.id, survivor.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect(after.realName).toBe("사람이 고친 이름");
  });

  it("takes the loser's tier when the survivor is UNRANKED", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const loser = await prisma.member.create({
      data: { kakaoNickname: "유대혁/95/유대혁#KR1", tier: "DIAMOND_2" },
    });

    await absorbMember(prisma, loser.id, survivor.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect(after.tier).toBe("DIAMOND_2");
  });

  it("keeps the survivor's own tier when it already has one", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1", tier: "GOLD_1" } });
    const loser = await prisma.member.create({
      data: { kakaoNickname: "유대혁/95/유대혁#KR1", tier: "DIAMOND_2" },
    });

    await absorbMember(prisma, loser.id, survivor.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect(after.tier).toBe("GOLD_1");
  });

  it("carries the loser's peak tier, lanes and note onto a survivor that has none", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const loser = await prisma.member.create({
      data: {
        kakaoNickname: "유대혁/95/유대혁#KR1",
        peakTier: "MASTER_0_200",
        mainLane: "JUG",
        subLane: "TOP",
        note: "카톡 쪽에 적은 메모",
      },
    });

    await absorbMember(prisma, loser.id, survivor.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect([after.peakTier, after.mainLane, after.subLane, after.note]).toEqual([
      "MASTER_0_200",
      "JUG",
      "TOP",
      "카톡 쪽에 적은 메모",
    ]);
  });

  it("keeps the survivor's own peak tier, lanes and note", async () => {
    const survivor = await prisma.member.create({
      data: { discordUserId: "d-1", peakTier: "GOLD_1", mainLane: "MID", subLane: "SUP", note: "디코 쪽 메모" },
    });
    const loser = await prisma.member.create({
      data: {
        kakaoNickname: "유대혁/95/유대혁#KR1",
        peakTier: "MASTER_0_200",
        mainLane: "JUG",
        subLane: "TOP",
        note: "카톡 쪽에 적은 메모",
      },
    });

    await absorbMember(prisma, loser.id, survivor.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect([after.peakTier, after.mainLane, after.subLane, after.note]).toEqual(["GOLD_1", "MID", "SUP", "디코 쪽 메모"]);
  });

  it("moves the survivor's lastActiveAt forward to the later of the two", async () => {
    const survivor = await prisma.member.create({
      data: { discordUserId: "d-1", lastActiveAt: new Date(2026, 7, 1) },
    });
    const loser = await prisma.member.create({
      data: { kakaoNickname: "유대혁/95/유대혁#KR1", lastActiveAt: new Date(2026, 7, 20) },
    });

    await absorbMember(prisma, loser.id, survivor.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect(after.lastActiveAt).toEqual(new Date(2026, 7, 20));
  });

  it("leaves the kakao nickname on the tombstone alone", async () => {
    // 과거 닉네임은 단 한 행만 들고 있어야 한다. 생존자에게 복사하면 processKakaoExport의
    // 닉네임 조회가 두 행 사이에서 갈려 생존자를 집고, 멘션 로그가 묘비가 아니라 생존자에
    // 쌓여 해제가 활동을 되돌려주지 못하게 된다. "연결 완료" 판정은 묘비까지 보는 쪽에서 한다.
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "유대혁/95/유대혁#KR1" } });

    await absorbMember(prisma, loser.id, survivor.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect(after.kakaoNickname).toBeNull();
    const loserAfter = await prisma.member.findUniqueOrThrow({ where: { id: loser.id } });
    expect(loserAfter.kakaoNickname).toBe("유대혁/95/유대혁#KR1");
  });

  it("keeps the survivor's own kakao nickname when it already has one", async () => {
    // 개명 경로: 이미 연결된 회원이 새 닉네임 행을 흡수해도 생존자의 kakaoNickname은
    // 그대로다. absorb는 이 컬럼을 아예 건드리지 않는다.
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1", kakaoNickname: "예전닉" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "새닉" } });

    await absorbMember(prisma, loser.id, survivor.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect(after.kakaoNickname).toBe("예전닉");
  });

  it("points at the ultimate survivor when the target is itself a tombstone", async () => {
    const top = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const middle = await prisma.member.create({ data: { kakaoNickname: "옛닉" } });
    await absorbMember(prisma, middle.id, top.id);

    const newest = await prisma.member.create({ data: { kakaoNickname: "새닉" } });
    await absorbMember(prisma, newest.id, middle.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: newest.id } });
    expect(after.mergedIntoId).toBe(top.id);
  });

  it("refuses a loser that is already a tombstone", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "옛닉" } });
    await absorbMember(prisma, loser.id, survivor.id);

    await expect(absorbMember(prisma, loser.id, survivor.id)).rejects.toThrow();
  });

  it("refuses a loser that holds a discord account", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const loser = await prisma.member.create({ data: { discordUserId: "d-2", kakaoNickname: "닉" } });

    await expect(absorbMember(prisma, loser.id, survivor.id)).rejects.toThrow();

    const after = await prisma.member.findUniqueOrThrow({ where: { id: loser.id } });
    expect(after.mergedIntoId).toBeNull();
  });

  it("refuses to absorb a member into itself", async () => {
    const member = await prisma.member.create({ data: { kakaoNickname: "닉" } });

    await expect(absorbMember(prisma, member.id, member.id)).rejects.toThrow();
  });

  it("repoints tombstones already held by the loser to the new survivor", async () => {
    const top = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const mid = await prisma.member.create({ data: { kakaoNickname: "mid" } });
    const t1 = await prisma.member.create({ data: { kakaoNickname: "t1" } });
    await absorbMember(prisma, t1.id, mid.id);

    await absorbMember(prisma, mid.id, top.id);

    const afterT1 = await prisma.member.findUniqueOrThrow({ where: { id: t1.id } });
    const afterMid = await prisma.member.findUniqueOrThrow({ where: { id: mid.id } });
    expect(afterT1.mergedIntoId).toBe(top.id);
    expect(afterMid.mergedIntoId).toBe(top.id);

    const active = await prisma.member.findMany({ where: { mergedIntoId: null } });
    expect(active.map((m) => m.id)).toEqual([top.id]);
  });

  // saveGameResult를 거치지 않는다 — 이관 자체를 보는 테스트라 MMR 경로를 끌어들이면
  // 연결 조건 때문에 준비 코드가 커진다.
  async function recordGame(playedAt: Date, memberIds: string[]) {
    const game = await prisma.gameResult.create({ data: { playedAt, winner: "BLUE" } });
    for (const memberId of memberIds) {
      await prisma.gameParticipant.create({
        data: { gameResultId: game.id, memberId, team: "BLUE", mmrBefore: 1000, mmrAfter: 1023 },
      });
    }
    return game;
  }

  it("moves the loser's game participations onto the survivor", async () => {
    const loser = await prisma.member.create({ data: { kakaoNickname: "배성민/97/성민탑#KR1" } });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const game = await recordGame(new Date("2026-09-01T12:00:00Z"), [loser.id]);

    await absorbMember(prisma, loser.id, survivor.id);

    const participant = await prisma.gameParticipant.findFirstOrThrow({ where: { gameResultId: game.id } });
    expect(participant.memberId).toBe(survivor.id);
    expect(participant.absorbedFromId).toBe(loser.id);
  });

  it("moves the loser's riot accounts onto the survivor", async () => {
    const loser = await prisma.member.create({ data: { kakaoNickname: "배성민/97/성민탑#KR1" } });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-2" } });
    await prisma.riotAccount.create({
      data: { memberId: loser.id, puuid: "p-1", gameName: "ZAMSU", tagLine: "KR1", lastSeenAt: new Date() },
    });

    await absorbMember(prisma, loser.id, survivor.id);

    const account = await prisma.riotAccount.findUniqueOrThrow({ where: { puuid: "p-1" } });
    expect(account.memberId).toBe(survivor.id);
    expect(account.absorbedFromId).toBe(loser.id);
  });

  it("refuses the merge when both rows played in the same game", async () => {
    // 옮기면 @@unique([gameResultId, memberId])에 걸린다. normalizeKakaoNicknames가 한
    // 그룹에 두 discordUserId가 있을 때 배치를 멈추는 것과 같은 방어다.
    const loser = await prisma.member.create({ data: { kakaoNickname: "배성민/97/성민탑#KR1" } });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-3" } });
    await recordGame(new Date("2026-09-01T12:00:00Z"), [loser.id, survivor.id]);

    await expect(absorbMember(prisma, loser.id, survivor.id)).rejects.toThrow(ABSORB_MEMBER_ERRORS.sharedGame);

    const untouched = await prisma.gameParticipant.findFirstOrThrow({ where: { memberId: loser.id } });
    expect(untouched.absorbedFromId).toBeNull();
  });

  it("keeps the original owner when an already-absorbed row is absorbed again", async () => {
    const first = await prisma.member.create({ data: { kakaoNickname: "박병준/94/늑구#KR1" } });
    const middle = await prisma.member.create({ data: { kakaoNickname: "박병준/94/늑 구#KR1" } });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-4" } });
    const game = await recordGame(new Date("2026-09-01T12:00:00Z"), [first.id]);

    await absorbMember(prisma, first.id, middle.id);
    await absorbMember(prisma, middle.id, survivor.id);

    const participant = await prisma.gameParticipant.findFirstOrThrow({ where: { gameResultId: game.id } });
    expect(participant.memberId).toBe(survivor.id);
    // middle로 덮이면 first로 되돌릴 길이 없어진다.
    expect(participant.absorbedFromId).toBe(first.id);
  });

  it("counts a game as activity when the loser has no mention log", async () => {
    const loser = await prisma.member.create({ data: { kakaoNickname: "배성민/97/성민탑#KR1" } });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-5" } });
    await recordGame(new Date("2026-09-05T12:00:00Z"), [loser.id]);

    await absorbMember(prisma, loser.id, survivor.id);

    const refreshed = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect(refreshed.lastActiveAt).toEqual(new Date("2026-09-05T12:00:00Z"));
  });

  it("restarts a survivor with no game from the tier it inherits", async () => {
    const loser = await prisma.member.create({ data: { kakaoNickname: "홍길동/90/테스트#KR1", tier: "DIAMOND_4" } });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-7" } });

    await absorbMember(prisma, loser.id, survivor.id);

    expect(await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } })).toMatchObject({
      mmr: 1240, mmrSigma: 250, aramMmr: 1240, aramMmrSigma: 250,
    });
  });

  it("keeps the rating and sigma of a survivor that has played", async () => {
    const loser = await prisma.member.create({ data: { kakaoNickname: "홍길동/90/테스트#KR1", tier: "DIAMOND_4" } });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-8", mmr: 1333, mmrSigma: 90 } });
    await recordGame(new Date("2026-09-05T12:00:00Z"), [survivor.id]);

    await absorbMember(prisma, loser.id, survivor.id);

    expect(await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } })).toMatchObject({
      tier: "DIAMOND_4", mmr: 1333, mmrSigma: 90,
    });
  });

  describe("earned rating", () => {
    const EARNED = { mmr: 1290, mmrSigma: 180.5, aramMmr: 1130, aramMmrSigma: 210.25 };

    async function recordCounted(memberId: string, game: Partial<Prisma.GameResultUncheckedCreateInput> = {}) {
      await prisma.gameResult.create({
        data: {
          playedAt: new Date("2026-09-05T12:00:00Z"),
          winner: "BLUE",
          ...game,
          participants: { create: { memberId, team: "BLUE", mmrBefore: 1200, mmrAfter: 1230 } },
        },
      });
    }

    async function createPair() {
      const loser = await prisma.member.create({
        data: { kakaoNickname: "홍길동/90/테스트#KR1", tier: "DIAMOND_4", ...EARNED },
      });
      const survivor = await prisma.member.create({ data: { discordUserId: "d-earned" } });
      return { loser, survivor };
    }

    async function ratingsOf(id: string) {
      return prisma.member.findUniqueOrThrow({
        where: { id },
        select: { mmr: true, mmrSigma: true, aramMmr: true, aramMmrSigma: true },
      });
    }

    it.each([
      ["RIFT", { mmr: 1290, mmrSigma: 180.5, aramMmr: 1240, aramMmrSigma: 250 }],
      ["ARAM", { mmr: 1240, mmrSigma: 250, aramMmr: 1130, aramMmrSigma: 210.25 }],
    ] as const)("takes over the loser's %s rating and starts the other mode from the tier", async (mode, expected) => {
      const { loser, survivor } = await createPair();
      await recordCounted(loser.id, { mode });

      await absorbMember(prisma, loser.id, survivor.id);

      expect(await ratingsOf(survivor.id)).toEqual(expected);
      expect(await ratingsOf(loser.id)).toEqual(EARNED);
    });

    it("keeps the survivor's own rating even when the loser has more games", async () => {
      const { loser, survivor } = await createPair();
      const own = { mmr: 1170, mmrSigma: 240.5, aramMmr: 1215, aramMmrSigma: 245.5 };
      await prisma.member.update({ where: { id: survivor.id }, data: own });
      for (const mode of ["RIFT", "ARAM"] as const) {
        await recordCounted(survivor.id, { mode });
        await recordCounted(loser.id, { mode });
        await recordCounted(loser.id, { mode });
      }

      await absorbMember(prisma, loser.id, survivor.id);

      expect(await ratingsOf(survivor.id)).toEqual(own);
    });

    it("counts games on the survivor's tombstones as the survivor's own", async () => {
      const { loser, survivor } = await createPair();
      const tombstone = await prisma.member.create({ data: { kakaoNickname: "옛닉", mergedIntoId: survivor.id } });
      await prisma.member.update({ where: { id: survivor.id }, data: { mmr: 1170, mmrSigma: 240.5 } });
      await recordCounted(tombstone.id);
      await recordCounted(loser.id);

      await absorbMember(prisma, loser.id, survivor.id);

      expect(await ratingsOf(survivor.id)).toMatchObject({ mmr: 1170, mmrSigma: 240.5 });
    });

    it("counts games on the loser's tombstones as the loser's", async () => {
      const { loser, survivor } = await createPair();
      const tombstone = await prisma.member.create({ data: { kakaoNickname: "옛닉", mergedIntoId: loser.id } });
      await recordCounted(tombstone.id);

      await absorbMember(prisma, loser.id, survivor.id);

      expect(await ratingsOf(survivor.id)).toMatchObject({ mmr: 1290, mmrSigma: 180.5 });
    });

    it("starts from the tier when none of the loser's games count", async () => {
      const { loser, survivor } = await createPair();
      await prisma.ratingReset.create({
        data: { kind: "HARD", memberCount: 2, resetAt: new Date("2026-10-01T00:00:00Z") },
      });
      await recordCounted(loser.id, { createdAt: new Date("2026-09-06T00:00:00Z") });
      await recordCounted(loser.id, { kind: "TOURNAMENT" });
      await recordCounted(loser.id, { cancelledAt: new Date() });

      await absorbMember(prisma, loser.id, survivor.id);

      expect(await ratingsOf(survivor.id)).toEqual({ mmr: 1240, mmrSigma: 250, aramMmr: 1240, aramMmrSigma: 250 });
    });

    it("prefers a played rating over one carried through a SOFT reset", async () => {
      const { loser, survivor } = await createPair();
      await prisma.member.update({ where: { id: survivor.id }, data: { mmr: 1111, aramMmr: 1111 } });
      await prisma.ratingReset.create({ data: { kind: "SOFT", memberCount: 2 } });
      await recordCounted(loser.id, { createdAt: new Date(Date.now() + 1000) });

      await absorbMember(prisma, loser.id, survivor.id);

      expect(await ratingsOf(survivor.id)).toEqual({ mmr: 1290, mmrSigma: 180.5, aramMmr: 1111, aramMmrSigma: 250 });
    });
  });
});
