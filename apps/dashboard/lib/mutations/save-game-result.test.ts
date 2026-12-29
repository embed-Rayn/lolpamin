import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { absorbMember } from "./absorb-member";
import { saveGameResult } from "./save-game-result";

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

async function createLinkedMember(mmr: number) {
  return prisma.member.create({
    data: { discordUserId: `d-${mmr}-${Math.random()}`, kakaoNickname: `k-${mmr}-${Math.random()}`, mmr },
  });
}

describe("saveGameResult", () => {
  it("updates each participant's mmr and records a GameResult with participants", async () => {
    const blue1 = await createLinkedMember(1500);
    const blue2 = await createLinkedMember(1500);
    const red1 = await createLinkedMember(1500);
    const red2 = await createLinkedMember(1500);

    const result = await saveGameResult(prisma, {
      playedAt: new Date("2026-08-23T12:00:00Z"),
      blueMemberIds: [blue1.id, blue2.id],
      redMemberIds: [red1.id, red2.id],
      winner: "BLUE",
    });

    expect(result.updates).toHaveLength(4);
    const blueUpdate = result.updates.find((u) => u.memberId === blue1.id)!;
    expect(blueUpdate.mmrBefore).toBe(1500);
    expect(blueUpdate.mmrAfter).toBe(1530);

    const refreshed = await prisma.member.findUniqueOrThrow({ where: { id: blue1.id } });
    expect(refreshed.mmr).toBe(1530);

    // Four newcomers against an even side: each moves by the same 30.
    const redUpdate = result.updates.find((u) => u.memberId === red1.id)!;
    expect(redUpdate.mmrAfter).toBe(1470);

    const participants = await prisma.gameParticipant.findMany({ where: { gameResultId: result.gameResultId } });
    expect(participants).toHaveLength(4);
  });

  it("records which admin entered the game", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);

    const result = await saveGameResult(prisma, {
      playedAt: new Date("2026-09-01T12:00:00Z"),
      blueMemberIds: [blue.id],
      redMemberIds: [red.id],
      winner: "BLUE",
      createdById: "admin-3",
    });

    const row = await prisma.gameResult.findUniqueOrThrow({ where: { id: result.gameResultId } });
    expect(row.createdById).toBe("admin-3");
    expect(row.cancelledAt).toBeNull();
  });

  it("rejects a participant who is not fully linked", async () => {
    const halfMember = await prisma.member.create({ data: { discordUserId: "d-half" } });
    const red1 = await createLinkedMember(1500);

    await expect(
      saveGameResult(prisma, {
        playedAt: new Date(),
        blueMemberIds: [halfMember.id],
        redMemberIds: [red1.id],
        winner: "RED",
      })
    ).rejects.toThrow("must be fully linked");
  });

  it("rejects a participant listed on both teams", async () => {
    const dup = await createLinkedMember(1500);
    const red1 = await createLinkedMember(1500);

    await expect(
      saveGameResult(prisma, {
        playedAt: new Date(),
        blueMemberIds: [dup.id],
        redMemberIds: [dup.id, red1.id],
        winner: "BLUE",
      })
    ).rejects.toThrow("cannot be on both teams");
  });

  it("accepts a member linked by discord id and kakao nickname", async () => {
    // kakaoUserId를 채우는 경로가 시스템에 없다. 카톡 봇이 폐기되면서 사라졌고,
    // 연결은 kakaoNickname으로 이뤄진다. 그것을 요구하면 아무도 경기에 못 들어간다.
    const members = await Promise.all(
      Array.from({ length: 2 }, (_, i) =>
        prisma.member.create({
          data: { discordUserId: `d-${i}`, discordHandle: `h-${i}`, kakaoNickname: `닉-${i}` },
        })
      )
    );

    await expect(
      saveGameResult(prisma, {
        playedAt: new Date(2026, 7, 1),
        winner: "BLUE",
        blueMemberIds: [members[0].id],
        redMemberIds: [members[1].id],
      })
    ).resolves.toBeDefined();
  });

  it("accepts the survivor of an absorb as a participant", async () => {
    // 흡수는 "연결 완료"여야 한다. 생존자가 카톡 닉네임을 넘겨받지 못하면 계정 연결을
    // 끝낸 회원이 그대로 내전에서 거부되고, 이 브랜치가 고치려던 "경기 0건"이 남는다.
    const survivor = await prisma.member.create({ data: { discordUserId: "d-a", discordHandle: "h-a" } });
    const loser = await prisma.member.create({ data: { kakaoNickname: "유대혁/95/유대혁#KR1" } });
    await absorbMember(prisma, loser.id, survivor.id);
    const other = await createLinkedMember(1500);

    await expect(
      saveGameResult(prisma, {
        playedAt: new Date(2026, 7, 1),
        winner: "BLUE",
        blueMemberIds: [survivor.id],
        redMemberIds: [other.id],
      })
    ).resolves.toBeDefined();
  });

  it("refuses an absorbed member as a participant", async () => {
    const survivor = await prisma.member.create({
      data: { discordUserId: "d-a", kakaoNickname: "닉-a" },
    });
    const other = await prisma.member.create({
      data: { discordUserId: "d-b", kakaoNickname: "닉-b" },
    });
    const tombstone = await prisma.member.create({
      data: { kakaoNickname: "옛닉", mergedIntoId: survivor.id },
    });

    await expect(
      saveGameResult(prisma, {
        playedAt: new Date(2026, 7, 1),
        winner: "BLUE",
        blueMemberIds: [tombstone.id],
        redMemberIds: [other.id],
      })
    ).rejects.toThrow();
  });

  it("moves each member by their own sigma and stores it", async () => {
    const createRated = async (mmrSigma: number) => {
      const member = await createLinkedMember(1200);
      return prisma.member.update({ where: { id: member.id }, data: { mmrSigma } });
    };
    const newcomer = await createRated(250);
    const winners = [newcomer, ...(await Promise.all([80, 80, 80, 80].map(createRated)))];
    const losers = await Promise.all([80, 80, 80, 80, 80].map(createRated));

    const result = await saveGameResult(prisma, {
      playedAt: new Date("2026-12-28T12:00:00Z"),
      blueMemberIds: winners.map((m) => m.id),
      redMemberIds: losers.map((m) => m.id),
      winner: "BLUE",
    });

    const afterOf = (id: string) => result.updates.find((u) => u.memberId === id)!.mmrAfter;
    expect(afterOf(newcomer.id)).toBe(1233);
    expect(winners.slice(1).map((m) => afterOf(m.id))).toEqual([1203, 1203, 1203, 1203]);
    expect(losers.map((m) => afterOf(m.id))).toEqual([1197, 1197, 1197, 1197, 1197]);

    const row = await prisma.gameParticipant.findFirstOrThrow({
      where: { gameResultId: result.gameResultId, memberId: newcomer.id },
    });
    expect(row.sigmaBefore).toBe(250);
    expect(row.sigmaAfter).toBeCloseTo(247.81, 2);
    const refreshed = await prisma.member.findUniqueOrThrow({ where: { id: newcomer.id } });
    expect(refreshed.mmrSigma).toBe(row.sigmaAfter);
    expect(refreshed.aramMmrSigma).toBe(250);
  });

  it("leaves sigma null and ratings alone for a tournament game", async () => {
    const blue = await createLinkedMember(1500);
    const red = await createLinkedMember(1300);

    const result = await saveGameResult(prisma, {
      playedAt: new Date("2026-12-28T12:00:00Z"),
      blueMemberIds: [blue.id],
      redMemberIds: [red.id],
      winner: "BLUE",
      kind: "TOURNAMENT",
      blueTeamSlot: 1,
      redTeamSlot: 2,
    });

    const rows = await prisma.gameParticipant.findMany({ where: { gameResultId: result.gameResultId } });
    expect(rows.map((r) => [r.sigmaBefore, r.sigmaAfter])).toEqual([
      [null, null],
      [null, null],
    ]);
    for (const member of [blue, red]) {
      const refreshed = await prisma.member.findUniqueOrThrow({ where: { id: member.id } });
      expect(refreshed).toMatchObject({ mmr: member.mmr, mmrSigma: 250, aramMmr: 1200, aramMmrSigma: 250 });
    }
  });

  async function createRiotOnlyMember(mmr: number) {
    const member = await prisma.member.create({ data: { mmr } });
    await prisma.riotAccount.create({
      data: { memberId: member.id, puuid: `p-${Math.random()}`, gameName: "ZAMSU", tagLine: "KR1", lastSeenAt: new Date() },
    });
    return member;
  }

  it("lets a half-linked member play when a replay confirmed their riot account", async () => {
    // RiotAccount는 손으로 만들 수 없다. 리플레이가 그 사람이 그 경기를 뛰었다는 1차
    // 증거이므로, 원래 규칙이 묻던 "확실히 정착한 한 사람인가"를 이미 충족한다.
    const blue = await createRiotOnlyMember(1000);
    const red = await createLinkedMember(1000);

    const result = await saveGameResult(prisma, {
      playedAt: new Date("2026-09-05T12:00:00Z"),
      blueMemberIds: [blue.id],
      redMemberIds: [red.id],
      winner: "BLUE",
    });

    expect(result.updates).toHaveLength(2);
  });

  it("still refuses a half-linked member with no riot account", async () => {
    const blue = await prisma.member.create({ data: { kakaoNickname: "배성민/97/성민탑#KR1", mmr: 1000 } });
    const red = await createLinkedMember(1000);

    await expect(
      saveGameResult(prisma, {
        playedAt: new Date("2026-09-05T12:00:00Z"),
        blueMemberIds: [blue.id],
        redMemberIds: [red.id],
        winner: "BLUE",
      }),
    ).rejects.toThrow(/must be fully linked/);
  });

  it("stores the replay key and refuses the same replay twice", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);
    const input = {
      playedAt: new Date("2026-09-05T12:00:00Z"),
      blueMemberIds: [blue.id],
      redMemberIds: [red.id],
      winner: "BLUE" as const,
      replayKey: "abc123",
    };

    const saved = await saveGameResult(prisma, input);
    const game = await prisma.gameResult.findUniqueOrThrow({ where: { id: saved.gameResultId } });
    expect(game.replayKey).toBe("abc123");

    // 유니크 제약이 최후의 방어선이다. 화면에서 거르는 것과 별개로 DB가 막아야 한다.
    await expect(saveGameResult(prisma, input)).rejects.toThrow();
  });

  it("scores an ARAM game on the ARAM track only", async () => {
    const blue = await createLinkedMember(1500);
    const red = await createLinkedMember(1500);

    const result = await saveGameResult(prisma, {
      playedAt: new Date("2026-09-16T12:00:00Z"),
      blueMemberIds: [blue.id],
      redMemberIds: [red.id],
      winner: "BLUE",
      mode: "ARAM",
    });

    expect(result.updates.find((u) => u.memberId === blue.id)).toMatchObject({ mmrBefore: 1200, mmrAfter: 1230 });

    const refreshedBlue = await prisma.member.findUniqueOrThrow({ where: { id: blue.id } });
    expect(refreshedBlue.aramMmr).toBe(1230);
    expect(refreshedBlue.aramMmrSigma).toBeLessThan(250);
    expect(refreshedBlue.mmr).toBe(1500); // rift mmr untouched
    expect(refreshedBlue.mmrSigma).toBe(250);

    const game = await prisma.gameResult.findUniqueOrThrow({ where: { id: result.gameResultId } });
    expect(game.mode).toBe("ARAM");
  });

  it("defaults to RIFT and leaves aramMmr untouched when mode is omitted", async () => {
    const blue = await createLinkedMember(1500);
    const red = await createLinkedMember(1500);

    await saveGameResult(prisma, {
      playedAt: new Date("2026-09-16T12:00:00Z"),
      blueMemberIds: [blue.id],
      redMemberIds: [red.id],
      winner: "BLUE",
    });

    const refreshed = await prisma.member.findUniqueOrThrow({ where: { id: blue.id } });
    expect(refreshed.aramMmr).toBe(1200);
    expect(refreshed.mmr).not.toBe(1500);

    const game = await prisma.gameResult.findFirstOrThrow();
    expect(game.mode).toBe("RIFT");
  });
});
