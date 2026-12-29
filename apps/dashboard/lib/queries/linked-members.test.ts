import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { passResetInstant, resetDatabase } from "@lolpamin/db/src/test-utils";
import { absorbMember } from "@/lib/mutations/absorb-member";
import { releaseMember } from "@/lib/mutations/release-member";

const databaseUrlTest = process.env.DATABASE_URL_TEST;
if (!databaseUrlTest) {
  throw new Error("DATABASE_URL_TEST must be set — refusing to run destructive tests against an unknown database");
}

const prisma = new PrismaClient({ datasourceUrl: databaseUrlTest });

// queries/linked-members.ts는 앱 싱글턴 prisma를 임포트한다. 테스트에서는 테스트 DB를 보는
// 클라이언트로 바꿔치기한다 — members.test.ts와 같은 방식이다.
vi.mock("@/lib/prisma", async () => {
  const { PrismaClient: Client } = await import("@lolpamin/db");
  return { prisma: new Client({ datasourceUrl: process.env.DATABASE_URL_TEST }) };
});

const { getLinkedMembers } = await import("./linked-members");

beforeEach(async () => {
  await resetDatabase(prisma);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("getLinkedMembers", () => {
  it("leaves a discord-only member out of the match pool", async () => {
    await prisma.member.create({ data: { discordUserId: "d-1", discordHandle: "daehyeok_" } });

    expect(await getLinkedMembers()).toEqual([]);
  });

  // 이 브랜치의 존재 이유: 흡수는 "연결 완료"여야 하고, 연결된 회원만 내전에 나갈 수 있다.
  it("puts the survivor into the match pool right after an absorb", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1", discordHandle: "daehyeok_" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "유대혁/95/유대혁#KR1" } });

    await absorbMember(prisma, loser.id, survivor.id);

    const pool = await getLinkedMembers();
    expect(pool.map((m) => m.id)).toEqual([survivor.id]);
  });

  it("exposes a zero record for a member who has never played", async () => {
    await prisma.member.create({
      data: { realName: "김도현", discordUserId: "d-1", discordHandle: "dohyun_kr", kakaoUserId: "k-1" },
    });

    const [option] = await getLinkedMembers();

    expect(option).toMatchObject({ wins: 0, losses: 0 });
  });

  // 참석 명단은 사람을 눈으로 알아보는 화면이다. 핸들("dohyun_kr")은 디코 아이디라
  // 누군지 알 수 없으므로 서버 별명을 먼저 쓴다 — queries/members.ts와 같은 규칙.
  it("names a member by the discord server nickname, not the handle", async () => {
    await prisma.member.create({
      data: {
        realName: "김도현",
        discordUserId: "d-1",
        discordHandle: "dohyun_kr",
        discordDisplayName: "김도현/95/도현#KR1",
        kakaoUserId: "k-1",
      },
    });

    const [option] = await getLinkedMembers();

    expect(option.discordName).toBe("김도현/95/도현#KR1");
  });

  it("falls back to the handle when a member has no server nickname", async () => {
    await prisma.member.create({
      data: { realName: "김도현", discordUserId: "d-1", discordHandle: "dohyun_kr", kakaoUserId: "k-1" },
    });

    const [option] = await getLinkedMembers();

    expect(option.discordName).toBe("dohyun_kr");
  });

  it("counts a win for the side that matches the game winner and a loss for the other", async () => {
    const blue = await prisma.member.create({
      data: { realName: "승자", discordUserId: "d-1", discordHandle: "winner", kakaoUserId: "k-1" },
    });
    const red = await prisma.member.create({
      data: { realName: "패자", discordUserId: "d-2", discordHandle: "loser", kakaoUserId: "k-2" },
    });
    const game = await prisma.gameResult.create({ data: { playedAt: new Date(), winner: "BLUE" } });
    await prisma.gameParticipant.createMany({
      data: [
        { gameResultId: game.id, memberId: blue.id, team: "BLUE", mmrBefore: 1000, mmrAfter: 1017 },
        { gameResultId: game.id, memberId: red.id, team: "RED", mmrBefore: 1000, mmrAfter: 985 },
      ],
    });

    const byName = new Map((await getLinkedMembers()).map((o) => [o.name, o]));

    expect(byName.get("승자")).toMatchObject({ wins: 1, losses: 0 });
    expect(byName.get("패자")).toMatchObject({ wins: 0, losses: 1 });
  });

  it("takes the survivor back out of the pool when the link is released", async () => {
    const survivor = await prisma.member.create({ data: { discordUserId: "d-1", discordHandle: "daehyeok_" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "유대혁/95/유대혁#KR1" } });
    await absorbMember(prisma, loser.id, survivor.id);

    await releaseMember(prisma, loser.id);

    expect(await getLinkedMembers()).toEqual([]);
    const survivorAfter = await prisma.member.findUniqueOrThrow({ where: { id: survivor.id } });
    expect(survivorAfter.kakaoNickname).toBeNull();
    const loserAfter = await prisma.member.findUniqueOrThrow({ where: { id: loser.id } });
    expect(loserAfter.mergedIntoId).toBeNull();
    expect(loserAfter.kakaoNickname).toBe("유대혁/95/유대혁#KR1");
  });

  // 되돌린 경기는 없던 일이다. 빼지 않으면 참가 기록이 남아 있다는 이유로 승/패가
  // 그대로 보이고, MMR만 되돌아가 화면이 서로 어긋난다.
  it("leaves a cancelled game out of the win/loss record", async () => {
    const { cancelGameResult } = await import("@/lib/mutations/cancel-game-result");
    const { saveGameResult } = await import("@/lib/mutations/save-game-result");
    // saveGameResult는 kakaoUserId가 아니라 kakaoNickname을 연결의 근거로 본다.
    const blue = await prisma.member.create({
      data: { realName: "승자", discordUserId: "d-1", discordHandle: "winner", kakaoNickname: "승자/95/w#KR1" },
    });
    const red = await prisma.member.create({
      data: { realName: "패자", discordUserId: "d-2", discordHandle: "loser", kakaoNickname: "패자/95/l#KR1" },
    });
    const game = await saveGameResult(prisma, {
      playedAt: new Date("2026-09-01T12:00:00Z"),
      blueMemberIds: [blue.id],
      redMemberIds: [red.id],
      winner: "BLUE",
    });

    await cancelGameResult(prisma, game.gameResultId, null);

    const byName = new Map((await getLinkedMembers()).map((o) => [o.name, o]));
    expect(byName.get("승자")).toMatchObject({ wins: 0, losses: 0 });
    expect(byName.get("패자")).toMatchObject({ wins: 0, losses: 0 });
  });

  it("carries the tier and the riot id", async () => {
    await prisma.member.create({
      data: {
        realName: "유대혁",
        discordUserId: "d-tier",
        discordHandle: "daehyeok_",
        kakaoNickname: "유대혁/95/유대혁#KR1",
        tier: "EMERALD_2",
        riotId: "늑 구#1003",
      },
    });

    const pool = await getLinkedMembers();

    const row = pool.find((p) => p.name === "유대혁");
    expect(row?.tier).toBe("EMERALD_2");
    expect(row?.riotId).toBe("늑 구#1003");
  });

  it("defaults an untouched member to unranked with no riot id", async () => {
    await prisma.member.create({
      data: {
        realName: "박시형",
        discordUserId: "d-plain",
        discordHandle: "sihyeong",
        kakaoNickname: "박시형/97/시형#KR1",
      },
    });

    const pool = await getLinkedMembers();

    const row = pool.find((p) => p.name === "박시형");
    expect(row?.tier).toBe("UNRANKED");
    expect(row?.riotId).toBeNull();
  });

  // 리셋은 전적을 0/0/0으로 되돌린다. 경기는 지우지 않으므로 세는 쪽이 기준선을 봐야 한다.
  it("drops a game played before the last reset out of the record", async () => {
    const blue = await prisma.member.create({
      data: { realName: "승자", discordUserId: "d-1", discordHandle: "winner", kakaoUserId: "k-1" },
    });
    const game = await prisma.gameResult.create({ data: { playedAt: new Date(), winner: "BLUE" } });
    await prisma.gameParticipant.create({
      data: { gameResultId: game.id, memberId: blue.id, team: "BLUE", mmrBefore: 1000, mmrAfter: 1017 },
    });

    const { resetAllRatings } = await import("@/lib/mutations/reset-ratings");
    await resetAllRatings(prisma, { kind: "SOFT", adminId: null });

    const [option] = await getLinkedMembers();
    expect(option).toMatchObject({ wins: 0, losses: 0 });
    // 경기 자체는 기록으로 남는다.
    expect(await prisma.gameResult.count()).toBe(1);
  });

  it("counts a game entered after the reset", async () => {
    const blue = await prisma.member.create({
      data: { realName: "승자", discordUserId: "d-1", discordHandle: "winner", kakaoUserId: "k-1" },
    });

    const { resetAllRatings } = await import("@/lib/mutations/reset-ratings");
    await resetAllRatings(prisma, { kind: "HARD", adminId: null });
    await passResetInstant();

    const game = await prisma.gameResult.create({ data: { playedAt: new Date(), winner: "RED" } });
    await prisma.gameParticipant.create({
      data: { gameResultId: game.id, memberId: blue.id, team: "BLUE", mmrBefore: 1000, mmrAfter: 981 },
    });

    const [option] = await getLinkedMembers();
    expect(option).toMatchObject({ wins: 0, losses: 1 });
  });

  // 경기 날짜는 과거로 적을 수 있다. 기준선은 입력 시각(createdAt)으로 잘라야 리셋 뒤에
  // 입력한 판이 날짜 때문에 사라지지 않는다.
  it("counts a game entered after the reset even when its play date is backdated", async () => {
    const blue = await prisma.member.create({
      data: { realName: "승자", discordUserId: "d-1", discordHandle: "winner", kakaoUserId: "k-1" },
    });

    const { resetAllRatings } = await import("@/lib/mutations/reset-ratings");
    await resetAllRatings(prisma, { kind: "SOFT", adminId: null });
    await passResetInstant();

    const game = await prisma.gameResult.create({
      data: { playedAt: new Date("2026-01-01T12:00:00Z"), winner: "BLUE" },
    });
    await prisma.gameParticipant.create({
      data: { gameResultId: game.id, memberId: blue.id, team: "BLUE", mmrBefore: 1000, mmrAfter: 1017 },
    });

    const [option] = await getLinkedMembers();
    expect(option).toMatchObject({ wins: 1, losses: 0 });
  });

  it("includes a member whose only link is a replay-confirmed riot account", async () => {
    // 리플레이로 확인된 사람이 수동 입력 화면에서는 못 뜨는 것이 더 놀랍다.
    const member = await prisma.member.create({ data: { kakaoNickname: "배성민/97/성민탑#KR1" } });
    await prisma.riotAccount.create({
      data: { memberId: member.id, puuid: "p-linked", gameName: "ZAMSU", tagLine: "KR1", lastSeenAt: new Date() },
    });

    const pool = await getLinkedMembers();

    const found = pool.find((m) => m.id === member.id);
    expect(found).toBeDefined();
    expect(found!.discordName).toBe("(디코 없음)");
  });

  it("still leaves out a member with neither a discord side nor a riot account", async () => {
    const member = await prisma.member.create({ data: { kakaoNickname: "박병준/94/늑구#KR1" } });

    const pool = await getLinkedMembers();

    expect(pool.some((m) => m.id === member.id)).toBe(false);
  });

  it("carries the aram rating and record alongside the rift ones", async () => {
    const blue = await prisma.member.create({
      data: {
        realName: "승자", discordUserId: "d-1", discordHandle: "winner", kakaoUserId: "k-1",
        mmr: 1000, aramMmr: 1200,
      },
    });
    const red = await prisma.member.create({
      data: {
        realName: "패자", discordUserId: "d-2", discordHandle: "loser", kakaoUserId: "k-2",
        mmr: 1000, aramMmr: 1100,
      },
    });
    const riftGame = await prisma.gameResult.create({ data: { playedAt: new Date(), winner: "BLUE", mode: "RIFT" } });
    await prisma.gameParticipant.createMany({
      data: [
        { gameResultId: riftGame.id, memberId: blue.id, team: "BLUE", mmrBefore: 1000, mmrAfter: 1017 },
        { gameResultId: riftGame.id, memberId: red.id, team: "RED", mmrBefore: 1000, mmrAfter: 985 },
      ],
    });
    const aramGame = await prisma.gameResult.create({ data: { playedAt: new Date(), winner: "RED", mode: "ARAM" } });
    await prisma.gameParticipant.createMany({
      data: [
        { gameResultId: aramGame.id, memberId: blue.id, team: "BLUE", mmrBefore: 1200, mmrAfter: 1181 },
        { gameResultId: aramGame.id, memberId: red.id, team: "RED", mmrBefore: 1100, mmrAfter: 1123 },
      ],
    });

    const byName = new Map((await getLinkedMembers()).map((o) => [o.name, o]));

    expect(byName.get("승자")).toMatchObject({ wins: 1, losses: 0, aramMmr: 1200, aramWins: 0, aramLosses: 1 });
    expect(byName.get("패자")).toMatchObject({ wins: 0, losses: 1, aramMmr: 1100, aramWins: 1, aramLosses: 0 });
  });
});
