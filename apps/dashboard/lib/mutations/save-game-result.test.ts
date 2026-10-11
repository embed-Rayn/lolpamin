import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { MMR_SETTING_ID } from "../queries/mmr-config";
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
    data: { discordUserId: `d-${mmr}-${Math.random()}`, mmr },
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
    expect(blueUpdate.mmrAfter).toBe(1523);

    const refreshed = await prisma.member.findUniqueOrThrow({ where: { id: blue1.id } });
    expect(refreshed.mmr).toBe(1523);

    // 승리 팀은 +3, 패배 팀도 +1을 받는다 — +20이 +23, -20이 -19가 된다.
    const redUpdate = result.updates.find((u) => u.memberId === red1.id)!;
    expect(redUpdate.mmrAfter).toBe(1481);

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

  // 자격은 디스코드 아니면 리플레이로 확인된 라이엇 계정이다. 둘 다 없는 회원은
  // 손으로 만든 이름뿐이라 그 사람이 그 경기를 뛰었다는 근거가 없다.
  it("rejects a participant with neither a discord id nor a riot account", async () => {
    const halfMember = await prisma.member.create({ data: { realName: "이름뿐" } });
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

  it("accepts a Discord-only member — there is no second identity to wait for", async () => {
    const members = await Promise.all(
      Array.from({ length: 2 }, (_, i) =>
        prisma.member.create({
          data: { discordUserId: `d-${i}`, discordHandle: `h-${i}` },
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

  // 저장된 설정이 있으면 상수 대신 그것으로 계산해야 한다 — 어드민이 바꿔 둔 K값이
  // 프리뷰에만 반영되고 실제 저장은 40으로 되면 화면과 기록이 어긋난다.
  it("uses the saved MMR config instead of the built-in constants", async () => {
    await prisma.mmrSetting.create({ data: { id: MMR_SETTING_ID, k: 20, winPoint: 10, lossPoint: 0 } });
    const blue = await createLinkedMember(1500);
    const red = await createLinkedMember(1500);

    const result = await saveGameResult(prisma, {
      playedAt: new Date("2026-08-23T12:00:00Z"),
      blueMemberIds: [blue.id],
      redMemberIds: [red.id],
      winner: "BLUE",
    });

    // round(20 * 0.5) + 10 = 20, round(20 * -0.5) + 0 = -10
    expect(result.updates.find((u) => u.memberId === blue.id)).toMatchObject({ mmrBefore: 1500, mmrAfter: 1520 });
    expect(result.updates.find((u) => u.memberId === red.id)).toMatchObject({ mmrBefore: 1500, mmrAfter: 1490 });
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

  it("updates aramMmr instead of mmr when the game mode is ARAM", async () => {
    const blue = await createLinkedMember(1500);
    const red = await createLinkedMember(1500);

    const result = await saveGameResult(prisma, {
      playedAt: new Date("2026-09-16T12:00:00Z"),
      blueMemberIds: [blue.id],
      redMemberIds: [red.id],
      winner: "BLUE",
      mode: "ARAM",
    });

    expect(result.updates.find((u) => u.memberId === blue.id)).toMatchObject({ mmrBefore: 1000, mmrAfter: 1023 });

    const refreshedBlue = await prisma.member.findUniqueOrThrow({ where: { id: blue.id } });
    expect(refreshedBlue.aramMmr).toBe(1023);
    expect(refreshedBlue.mmr).toBe(1500); // rift mmr untouched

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
    expect(refreshed.aramMmr).toBe(1000);
    expect(refreshed.mmr).not.toBe(1500);

    const game = await prisma.gameResult.findFirstOrThrow();
    expect(game.mode).toBe("RIFT");
  });
});
