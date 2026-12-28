import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { absorbMember } from "./absorb-member";
import { releaseMember } from "./release-member";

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

describe("releaseMember", () => {
  it("makes the tombstone an active member again", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "유대혁/95/유대혁#KR1" } });
    await absorbMember(prisma, loser.id, survivor.id);

    await releaseMember(prisma, loser.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: loser.id } });
    expect(after.mergedIntoId).toBeNull();
    expect(after.kakaoNickname).toBe("유대혁/95/유대혁#KR1");
  });

  it("recomputes both sides' lastActiveAt from their own mention logs", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "닉" } });
    await prisma.mentionLog.create({
      data: { memberId: loser.id, mentionedAt: new Date(2026, 7, 20), rawMessage: "@닉" },
    });
    await absorbMember(prisma, loser.id, survivor.id);
    expect((await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } })).lastActiveAt).toEqual(
      new Date(2026, 7, 20)
    );

    await releaseMember(prisma, loser.id);

    expect((await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } })).lastActiveAt).toBeNull();
    expect((await prisma.member.findUniqueOrThrow({ where: { id: loser.id } })).lastActiveAt).toEqual(
      new Date(2026, 7, 20)
    );
  });

  it("keeps the survivor's activity that came from a tombstone it still holds", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const kept = await prisma.member.create({ data: { kakaoNickname: "남는닉" } });
    const released = await prisma.member.create({ data: { kakaoNickname: "떼는닉" } });
    await prisma.mentionLog.create({
      data: { memberId: kept.id, mentionedAt: new Date(2026, 7, 10), rawMessage: "@남는닉" },
    });
    await prisma.mentionLog.create({
      data: { memberId: released.id, mentionedAt: new Date(2026, 7, 20), rawMessage: "@떼는닉" },
    });
    await absorbMember(prisma, kept.id, survivor.id);
    await absorbMember(prisma, released.id, survivor.id);

    await releaseMember(prisma, released.id);

    // 떼어낸 쪽의 활동은 사라지고, 아직 붙어 있는 묘비의 활동은 남아야 한다.
    expect((await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } })).lastActiveAt).toEqual(
      new Date(2026, 7, 10)
    );
  });

  it("leaves each side's kakao nickname where it was", async () => {
    // 흡수가 생존자에게 닉네임을 복사하지 않으므로 되돌릴 것도 없다. 해제는
    // mergedIntoId(와 그로부터 다시 계산되는 lastActiveAt)만 건드린다.
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "유대혁/95/유대혁#KR1" } });
    await absorbMember(prisma, loser.id, survivor.id);

    await releaseMember(prisma, loser.id);

    expect((await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } })).kakaoNickname).toBeNull();
    expect((await prisma.member.findUniqueOrThrow({ where: { id: loser.id } })).kakaoNickname).toBe(
      "유대혁/95/유대혁#KR1"
    );
  });

  it("keeps the still-attached tombstone's nickname on its own row", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const kept = await prisma.member.create({ data: { kakaoNickname: "남는닉" } });
    const released = await prisma.member.create({ data: { kakaoNickname: "떼는닉" } });
    await absorbMember(prisma, kept.id, survivor.id);
    await absorbMember(prisma, released.id, survivor.id);

    await releaseMember(prisma, released.id);

    // 생존자는 여전히 "남는닉" 묘비를 쥐고 있으므로 연결이 유지되지만, 그 닉네임은
    // 묘비 행에만 있다 — 생존자 행에 복사본이 생기면 임포트 조회가 갈린다.
    expect((await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } })).kakaoNickname).toBeNull();
    expect((await prisma.member.findUniqueOrThrow({ where: { id: kept.id } })).mergedIntoId).toBe(survivor.id);
    expect((await prisma.member.findUniqueOrThrow({ where: { id: kept.id } })).kakaoNickname).toBe("남는닉");
  });

  it("leaves the survivor's own kakao nickname untouched", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1", kakaoNickname: "예전닉" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "새닉" } });
    await absorbMember(prisma, loser.id, survivor.id);

    await releaseMember(prisma, loser.id);

    expect((await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } })).kakaoNickname).toBe("예전닉");
  });

  it("refuses a member that is not a tombstone", async () => {
    const member = await prisma.member.create({ data: { kakaoNickname: "닉" } });

    await expect(releaseMember(prisma, member.id)).rejects.toThrow();
  });

  it("keeps a repointed cluster on the ultimate survivor after releasing the middle tombstone", async () => {
    const top = await prisma.member.create({ data: { discordUserId: "d-1" } });
    const mid = await prisma.member.create({ data: { kakaoNickname: "mid" } });
    const t1 = await prisma.member.create({ data: { kakaoNickname: "t1" } });
    await prisma.mentionLog.create({
      data: { memberId: t1.id, mentionedAt: new Date(2026, 7, 5), rawMessage: "@t1" },
    });
    await absorbMember(prisma, t1.id, mid.id);
    await absorbMember(prisma, mid.id, top.id);

    await releaseMember(prisma, mid.id);

    // t1 was never mid's to take back — the earlier absorb repointed it straight at top.
    const afterT1 = await prisma.member.findUniqueOrThrow({ where: { id: t1.id } });
    expect(afterT1.mergedIntoId).toBe(top.id);

    const afterMid = await prisma.member.findUniqueOrThrow({ where: { id: mid.id } });
    expect(afterMid.mergedIntoId).toBeNull();
    expect(afterMid.lastActiveAt).toBeNull();

    const afterTop = await prisma.member.findUniqueOrThrow({ where: { id: top.id } });
    expect(afterTop.lastActiveAt).toEqual(new Date(2026, 7, 5));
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

  it("gives the game participations and riot accounts back to the tombstone", async () => {
    const loser = await prisma.member.create({ data: { kakaoNickname: "배성민/97/성민탑#KR1" } });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-6" } });
    const game = await recordGame(new Date("2026-09-01T12:00:00Z"), [loser.id]);
    await prisma.riotAccount.create({
      data: { memberId: loser.id, puuid: "p-2", gameName: "ZAMSU", tagLine: "KR1", lastSeenAt: new Date() },
    });
    await absorbMember(prisma, loser.id, survivor.id);

    await releaseMember(prisma, loser.id);

    const participant = await prisma.gameParticipant.findFirstOrThrow({ where: { gameResultId: game.id } });
    expect(participant.memberId).toBe(loser.id);
    expect(participant.absorbedFromId).toBeNull();

    const account = await prisma.riotAccount.findUniqueOrThrow({ where: { puuid: "p-2" } });
    expect(account.memberId).toBe(loser.id);
    expect(account.absorbedFromId).toBeNull();
  });

  it("leaves rows that belong to a different tombstone on the survivor", async () => {
    const first = await prisma.member.create({ data: { kakaoNickname: "박병준/94/늑구#KR1" } });
    const middle = await prisma.member.create({ data: { kakaoNickname: "박병준/94/늑 구#KR1" } });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-7" } });
    const game = await recordGame(new Date("2026-09-01T12:00:00Z"), [first.id]);
    await absorbMember(prisma, first.id, middle.id);
    await absorbMember(prisma, middle.id, survivor.id);

    await releaseMember(prisma, middle.id);

    // first는 여전히 survivor의 묘비다(absorbMember가 재지정했다). 그 경기도 survivor에 남아야 한다.
    const participant = await prisma.gameParticipant.findFirstOrThrow({ where: { gameResultId: game.id } });
    expect(participant.memberId).toBe(survivor.id);
    expect(participant.absorbedFromId).toBe(first.id);
  });

  it("recomputes lastActiveAt from games as well as mentions", async () => {
    const loser = await prisma.member.create({ data: { kakaoNickname: "배성민/97/성민탑#KR1" } });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-8" } });
    await recordGame(new Date("2026-09-05T12:00:00Z"), [loser.id]);
    await absorbMember(prisma, loser.id, survivor.id);

    await releaseMember(prisma, loser.id);

    const refreshedLoser = await prisma.member.findUniqueOrThrow({ where: { id: loser.id } });
    const refreshedSurvivor = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect(refreshedLoser.lastActiveAt).toEqual(new Date("2026-09-05T12:00:00Z"));
    expect(refreshedSurvivor.lastActiveAt).toBeNull();
  });

  // A reset skips tombstones, so without the re-seed the pre-reset 1400 would come back to life.
  it.each(["HARD", "SOFT"] as const)("restarts both sides from their tier after a %s reset", async (kind) => {
    const loser = await prisma.member.create({
      data: { kakaoNickname: "홍길동/90/테스트#KR1", tier: "GOLD_4", mmr: 1400, mmrSigma: 90, aramMmr: 1400, aramMmrSigma: 90 },
    });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-9", tier: "DIAMOND_4", mmr: 1500 } });
    // The game moves to the survivor and back, and stays behind the reset either way.
    await recordGame(new Date("2026-09-05T12:00:00Z"), [loser.id]);
    await absorbMember(prisma, loser.id, survivor.id);
    await prisma.ratingReset.create({ data: { kind, memberCount: 1 } });

    await releaseMember(prisma, loser.id);

    expect(await prisma.member.findUniqueOrThrow({ where: { id: loser.id } })).toMatchObject({
      mmr: 1120, mmrSigma: 250, aramMmr: 1120, aramMmrSigma: 250,
    });
    expect(await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } })).toMatchObject({
      mmr: 1240, mmrSigma: 250, aramMmr: 1240, aramMmrSigma: 250,
    });
  });

  it("gives a tombstone its rating back with its games and restarts the survivor left without any", async () => {
    const loser = await prisma.member.create({
      data: { kakaoNickname: "홍길동/90/테스트#KR1", tier: "GOLD_4", mmr: 1400, mmrSigma: 90 },
    });
    const survivor = await prisma.member.create({ data: { discordUserId: "d-10", tier: "DIAMOND_4", mmr: 1300 } });
    await recordGame(new Date("2026-09-05T12:00:00Z"), [loser.id]);
    await absorbMember(prisma, loser.id, survivor.id);
    expect(await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } })).toMatchObject({
      mmr: 1400, mmrSigma: 90, aramMmr: 1240, aramMmrSigma: 250,
    });

    await releaseMember(prisma, loser.id);

    expect(await prisma.member.findUniqueOrThrow({ where: { id: loser.id } })).toMatchObject({
      mmr: 1400, mmrSigma: 90, aramMmr: 1120,
    });
    expect(await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } })).toMatchObject({
      mmr: 1240, mmrSigma: 250, aramMmr: 1240, aramMmrSigma: 250,
    });
  });
});
