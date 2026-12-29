import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { passResetInstant, resetDatabase } from "@lolpamin/db/src/test-utils";
import { saveGameResult } from "./save-game-result";
import { absorbMember } from "./absorb-member";
import { releaseMember } from "./release-member";
import { updateMemberTier } from "./update-member-tier";
import { normalizeKakaoNicknames } from "./normalize-kakao-nicknames";
import { CANCEL_GAME_RESULT_ERRORS, cancelGameResult } from "./cancel-game-result";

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

let seq = 0;
async function createLinkedMember(mmr: number) {
  seq += 1;
  return prisma.member.create({
    data: { discordUserId: `d-${seq}`, kakaoNickname: `k-${seq}`, mmr },
  });
}

async function playGame(
  blue: { id: string }[],
  red: { id: string }[],
  winner: "BLUE" | "RED",
  playedAt = new Date("2026-09-01T12:00:00Z"),
) {
  return saveGameResult(prisma, {
    playedAt,
    blueMemberIds: blue.map((m) => m.id),
    redMemberIds: red.map((m) => m.id),
    winner,
  });
}

async function mmrOf(id: string): Promise<number> {
  const m = await prisma.member.findUniqueOrThrow({ where: { id } });
  return m.mmr;
}

async function playAramGame(
  blue: { id: string }[],
  red: { id: string }[],
  winner: "BLUE" | "RED",
  playedAt = new Date("2026-09-01T12:00:00Z"),
) {
  return saveGameResult(prisma, {
    playedAt,
    blueMemberIds: blue.map((m) => m.id),
    redMemberIds: red.map((m) => m.id),
    winner,
    mode: "ARAM",
  });
}

async function aramMmrOf(id: string): Promise<number> {
  const m = await prisma.member.findUniqueOrThrow({ where: { id } });
  return m.aramMmr;
}

async function ratingsOf(id: string) {
  return prisma.member.findUniqueOrThrow({
    where: { id },
    select: { mmr: true, mmrSigma: true, aramMmr: true, aramMmrSigma: true },
  });
}

describe("cancelGameResult", () => {
  it("puts every participant's mmr back to what it was before the game", async () => {
    const blue = await createLinkedMember(1200);
    const red = await createLinkedMember(1200);
    const game = await playGame([blue], [red], "BLUE");
    expect(await mmrOf(blue.id)).not.toBe(1200);

    await cancelGameResult(prisma, game.gameResultId, null);

    expect(await mmrOf(blue.id)).toBe(1200);
    expect(await mmrOf(red.id)).toBe(1200);
  });

  // 스택에서 하나씩 빼는 것과 같다: 한 판을 물리면 그 앞 판이 대상이 된다.
  it("unwinds two games back to the starting point when cancelled in reverse order", async () => {
    const blue = await createLinkedMember(1200);
    const red = await createLinkedMember(1200);
    const first = await playGame([blue], [red], "BLUE");
    const second = await playGame([blue], [red], "RED");

    await cancelGameResult(prisma, second.gameResultId, null);
    await cancelGameResult(prisma, first.gameResultId, null);

    expect(await mmrOf(blue.id)).toBe(1200);
    expect(await mmrOf(red.id)).toBe(1200);
  });

  it("refuses anything but the latest live game and leaves the data untouched", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);
    const first = await playGame([blue], [red], "BLUE");
    await playGame([blue], [red], "RED");
    const before = await mmrOf(blue.id);

    await expect(cancelGameResult(prisma, first.gameResultId, null)).rejects.toThrow(
      CANCEL_GAME_RESULT_ERRORS.notLatest,
    );

    expect(await mmrOf(blue.id)).toBe(before);
    const untouched = await prisma.gameResult.findUniqueOrThrow({ where: { id: first.gameResultId } });
    expect(untouched.cancelledAt).toBeNull();
  });

  it("refuses a game that is already cancelled", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);
    const game = await playGame([blue], [red], "BLUE");
    await cancelGameResult(prisma, game.gameResultId, null);

    await expect(cancelGameResult(prisma, game.gameResultId, null)).rejects.toThrow(
      CANCEL_GAME_RESULT_ERRORS.alreadyCancelled,
    );
  });

  it("refuses a game id that does not exist", async () => {
    await expect(
      cancelGameResult(prisma, "00000000-0000-0000-0000-000000000000", null),
    ).rejects.toThrow(CANCEL_GAME_RESULT_ERRORS.notFound);
  });

  // 「최근」은 playedAt이 아니라 createdAt이다. MMR은 입력한 순서대로 쌓이므로,
  // 경기 날짜를 과거로 적어 나중에 입력한 판이 먼저 빠져야 계산이 맞는다.
  it("treats the last game entered as the latest even when its playedAt is older", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);
    await playGame([blue], [red], "BLUE", new Date("2026-09-02T12:00:00Z"));
    const backdated = await playGame([blue], [red], "RED", new Date("2026-08-01T12:00:00Z"));

    await cancelGameResult(prisma, backdated.gameResultId, null);

    const row = await prisma.gameResult.findUniqueOrThrow({ where: { id: backdated.gameResultId } });
    expect(row.cancelledAt).not.toBeNull();
  });

  // 참가자가 겹치지 않아도 LIFO를 지킨다. 겹치지 않으면 되돌려도 안전해 보이지만,
  // 예외를 두면 "무엇이 되돌릴 수 있는 판인가"가 사람마다 달라진다.
  it("keeps the LIFO rule even when two games share no participants", async () => {
    const a1 = await createLinkedMember(1000);
    const a2 = await createLinkedMember(1000);
    const b1 = await createLinkedMember(1000);
    const b2 = await createLinkedMember(1000);
    const first = await playGame([a1], [a2], "BLUE");
    await playGame([b1], [b2], "BLUE");

    await expect(cancelGameResult(prisma, first.gameResultId, null)).rejects.toThrow(
      CANCEL_GAME_RESULT_ERRORS.notLatest,
    );
  });

  it("keeps the participation rows so a cancelled game still shows who played", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);
    const game = await playGame([blue], [red], "BLUE");

    await cancelGameResult(prisma, game.gameResultId, null);

    const participants = await prisma.gameParticipant.findMany({
      where: { gameResultId: game.gameResultId },
    });
    expect(participants).toHaveLength(2);
  });

  it("records who cancelled it and when", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);
    const game = await playGame([blue], [red], "BLUE");

    await cancelGameResult(prisma, game.gameResultId, "admin-7");

    const row = await prisma.gameResult.findUniqueOrThrow({ where: { id: game.gameResultId } });
    expect(row.cancelledById).toBe("admin-7");
    expect(row.cancelledAt).toBeInstanceOf(Date);
  });

  // 리셋 이전 판의 mmrBefore는 리셋 전 값이다. 되돌리면 참가자만 옛 점수로 되살아난다.
  it("refuses a game entered before the last reset", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);
    const game = await playGame([blue], [red], "BLUE");

    const { resetAllRatings } = await import("./reset-ratings");
    await resetAllRatings(prisma, { kind: "HARD", adminId: null });

    await expect(cancelGameResult(prisma, game.gameResultId, null)).rejects.toThrow(
      CANCEL_GAME_RESULT_ERRORS.beforeReset,
    );
    expect(await mmrOf(blue.id)).toBe(1200);
  });

  it("still allows a game entered after the last reset", async () => {
    const blue = await createLinkedMember(1200);
    const red = await createLinkedMember(1200);

    const { resetAllRatings } = await import("./reset-ratings");
    await resetAllRatings(prisma, { kind: "HARD", adminId: null });
    await passResetInstant();

    const game = await playGame([blue], [red], "BLUE");
    await cancelGameResult(prisma, game.gameResultId, null);

    expect(await mmrOf(blue.id)).toBe(1200);
    const row = await prisma.gameResult.findUniqueOrThrow({ where: { id: game.gameResultId } });
    expect(row.cancelledAt).toBeInstanceOf(Date);
  });

  // GameParticipant.memberId가 흡수로 생존자를 가리키게 되면 mmrBefore는 더 이상 그
  // 행의 주인 것이 아니다 — 원주인(흡수당한 회원)의 그 시점 값이다. 되돌리면 생존자의
  // 점수가 남의 값으로 덮인다. cancel-game-result.ts의 absorbedParticipant 가드가 이를 막는다.
  it("refuses to cancel a game whose participation was transferred by absorbMember, and restores it once released", async () => {
    // 카톡만 있는 회원도 리플레이로 확인된 RiotAccount가 있으면 뛸 수 있다(완화된 규칙).
    const kakaoOnly = await prisma.member.create({
      data: { kakaoNickname: "홍길동/90/테스트#KR1", mmr: 1200 },
    });
    await prisma.riotAccount.create({
      data: { memberId: kakaoOnly.id, puuid: "puuid-absorb", gameName: "늑구", tagLine: "KR1", lastSeenAt: new Date() },
    });
    const opponent = await createLinkedMember(1200);

    const game = await playGame([kakaoOnly], [opponent], "BLUE");
    const kakaoOnlyMmrAfterGame = await mmrOf(kakaoOnly.id);
    expect(kakaoOnlyMmrAfterGame).not.toBe(1200);

    // 나중에 같은 사람으로 밝혀진 디스코드 쪽 회원에게 흡수시킨다. 참가 기록이
    // survivor에게 옮겨 가지만 mmrBefore/mmrAfter는 kakaoOnly 시절 값 그대로다.
    const survivor = await prisma.member.create({ data: { discordUserId: "d-survivor", mmr: 1200 } });
    await absorbMember(prisma, kakaoOnly.id, survivor.id);
    const survivorMmrAfterAbsorb = await mmrOf(survivor.id);

    await expect(cancelGameResult(prisma, game.gameResultId, null)).rejects.toThrow(
      CANCEL_GAME_RESULT_ERRORS.absorbedParticipant,
    );
    // 거부됐으므로 survivor의 mmr은 남의 값(kakaoOnly의 mmrBefore)으로 덮이지 않는다.
    expect(await mmrOf(survivor.id)).toBe(survivorMmrAfterAbsorb);
    const untouched = await prisma.gameResult.findUniqueOrThrow({ where: { id: game.gameResultId } });
    expect(untouched.cancelledAt).toBeNull();

    // 안내대로 연결을 먼저 끊으면 참가 기록이 원주인에게 돌아가고, 그때는 되돌릴 수 있다 —
    // 이것이 문서화된 복구 경로이고, 실제로 되는지가 이 테스트의 두 번째 절반이다.
    await releaseMember(prisma, kakaoOnly.id);

    await cancelGameResult(prisma, game.gameResultId, null);
    expect(await mmrOf(kakaoOnly.id)).toBe(1200);
    const cancelled = await prisma.gameResult.findUniqueOrThrow({ where: { id: game.gameResultId } });
    expect(cancelled.cancelledAt).toBeInstanceOf(Date);
  });

  it("reverts aramMmr, not mmr, when cancelling an ARAM game", async () => {
    const blue = await createLinkedMember(1200);
    const red = await createLinkedMember(1200);
    await playGame([blue], [red], "BLUE"); // a live rift game, so the rift track is not a start rating
    const riftMmr = await mmrOf(blue.id);
    expect(riftMmr).not.toBe(1200);
    const game = await playAramGame([blue], [red], "BLUE");
    expect(await aramMmrOf(blue.id)).not.toBe(1200);

    await cancelGameResult(prisma, game.gameResultId, null);

    expect(await aramMmrOf(blue.id)).toBe(1200);
    expect(await mmrOf(blue.id)).toBe(riftMmr); // untouched rift track
  });

  // 협곡과 칼바람은 서로 다른 레이팅 트랙이다. 더 최근 칼바람 경기가 있다고 해서
  // 더 오래된 협곡 경기를 못 되돌릴 이유가 없다 — 서로의 mmr에 관여하지 않기 때문이다.
  it("does not let a newer game in the other mode block cancelling the latest one in this mode", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);
    const riftGame = await playGame([blue], [red], "BLUE");
    await playAramGame([blue], [red], "RED"); // newer overall, but a different track

    await cancelGameResult(prisma, riftGame.gameResultId, null);

    const row = await prisma.gameResult.findUniqueOrThrow({ where: { id: riftGame.gameResultId } });
    expect(row.cancelledAt).not.toBeNull();
  });

  it("still enforces per-mode LIFO — a newer ARAM game must be cancelled before an older one", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);
    const first = await playAramGame([blue], [red], "BLUE");
    await playAramGame([blue], [red], "RED");

    await expect(cancelGameResult(prisma, first.gameResultId, null)).rejects.toThrow(
      CANCEL_GAME_RESULT_ERRORS.notLatest,
    );
  });

  it("restores μ and σ of a member who still has a game", async () => {
    const blue = await createLinkedMember(1300);
    const red = await createLinkedMember(1250);
    await playGame([blue], [red], "BLUE");
    const [blueAfterFirst, redAfterFirst] = [await ratingsOf(blue.id), await ratingsOf(red.id)];
    const second = await playGame([blue], [red], "RED");
    expect((await ratingsOf(blue.id)).mmrSigma).not.toBe(blueAfterFirst.mmrSigma);

    await cancelGameResult(prisma, second.gameResultId, null);

    // The ARAM track has no game, but both sit on the UNRANKED start already.
    expect(await ratingsOf(blue.id)).toEqual(blueAfterFirst);
    expect(await ratingsOf(red.id)).toEqual(redAfterFirst);
  });

  it("restarts a member left with no game from the tier as it is now", async () => {
    const blue = await createLinkedMember(1200);
    const red = await createLinkedMember(1200);
    const game = await playGame([blue], [red], "BLUE");
    const afterGame = await mmrOf(blue.id);
    await updateMemberTier(prisma, blue.id, "DIAMOND_4");
    expect(await mmrOf(blue.id)).toBe(afterGame);

    await cancelGameResult(prisma, game.gameResultId, null);

    expect(await ratingsOf(blue.id)).toEqual({ mmr: 1240, mmrSigma: 250, aramMmr: 1240, aramMmrSigma: 250 });
    expect(await ratingsOf(red.id)).toEqual({ mmr: 1200, mmrSigma: 250, aramMmr: 1200, aramMmrSigma: 250 });
  });

  it("gives back the rating carried over a SOFT reset, not the start rating", async () => {
    const blue = await createLinkedMember(1320);
    const red = await createLinkedMember(1200);
    await prisma.ratingReset.create({ data: { kind: "SOFT", memberCount: 2 } });
    await passResetInstant();
    const game = await playGame([blue], [red], "BLUE");

    await cancelGameResult(prisma, game.gameResultId, null);

    expect(await ratingsOf(blue.id)).toMatchObject({ mmr: 1320, mmrSigma: 250 });
  });

  // Games entered before the sigma columns existed carry none.
  it("keeps sigma when the game has none recorded", async () => {
    const blue = await createLinkedMember(1300);
    const red = await createLinkedMember(1200);
    await playGame([blue], [red], "BLUE");
    const mmrAfterFirst = await mmrOf(blue.id);
    const second = await playGame([blue], [red], "RED");
    await prisma.gameParticipant.updateMany({
      where: { gameResultId: second.gameResultId },
      data: { sigmaBefore: null, sigmaAfter: null },
    });
    const { mmrSigma } = await ratingsOf(blue.id);

    await cancelGameResult(prisma, second.gameResultId, null);

    expect(await ratingsOf(blue.id)).toMatchObject({ mmr: mmrAfterFirst, mmrSigma });
  });

  it("leaves the other mode's sigma alone", async () => {
    const blue = await createLinkedMember(1200);
    const red = await createLinkedMember(1200);
    await playGame([blue], [red], "BLUE");
    const rift = await ratingsOf(blue.id);
    await playAramGame([blue], [red], "BLUE");
    const aramAfterFirst = await ratingsOf(blue.id);
    const second = await playAramGame([blue], [red], "BLUE");

    await cancelGameResult(prisma, second.gameResultId, null);

    const after = await ratingsOf(blue.id);
    expect(after.mmrSigma).toBe(rift.mmrSigma);
    expect(after.mmr).toBe(rift.mmr);
    expect(after.aramMmr).toBe(aramAfterFirst.aramMmr);
    expect(after.aramMmrSigma).toBe(aramAfterFirst.aramMmrSigma);
  });

  // normalizeKakaoNicknames leaves the game on the tombstone, so the participant is not the
  // member whose game count the cancel brings down to 0.
  it("restarts the survivor when the cancelled game was still on its tombstone", async () => {
    const survivor = await prisma.member.create({
      data: { discordUserId: "d-owner", kakaoNickname: "홍길동/90/테스트#KR1" },
    });
    const duplicate = await prisma.member.create({
      data: { kakaoNickname: "홍길동/90/테 스트#KR1", tier: "DIAMOND_4" },
    });
    await prisma.riotAccount.create({
      data: { memberId: duplicate.id, puuid: "puuid-dup", gameName: "테스트", tagLine: "KR1", lastSeenAt: new Date() },
    });
    const opponent = await createLinkedMember(1200);
    const game = await playGame([duplicate], [opponent], "BLUE");
    const { mmr, mmrSigma } = await ratingsOf(duplicate.id);
    expect(mmr).toBeGreaterThan(1200);
    await normalizeKakaoNicknames(prisma);
    // The tombstone's game counts, so the survivor holds the rating it earned.
    expect(await ratingsOf(survivor.id)).toMatchObject({ mmr, mmrSigma });

    await cancelGameResult(prisma, game.gameResultId, null);

    expect(await ratingsOf(survivor.id)).toMatchObject({ mmr: 1240, mmrSigma: 250 });
  });

  async function createDuplicates() {
    const survivor = await createLinkedMember(1200);
    await prisma.member.update({ where: { id: survivor.id }, data: { kakaoNickname: "홍길동/90/테스트#KR1" } });
    const duplicate = await prisma.member.create({ data: { kakaoNickname: "홍길동/90/테 스트#KR1" } });
    await prisma.riotAccount.create({
      data: { memberId: duplicate.id, puuid: "puuid-dup", gameName: "테스트", tagLine: "KR1", lastSeenAt: new Date() },
    });
    return { survivor, duplicate, opponent: await createLinkedMember(1200) };
  }

  it("takes a cancelled tombstone game back out of the rating the survivor inherited", async () => {
    const { survivor, duplicate, opponent } = await createDuplicates();
    await playGame([duplicate], [opponent], "BLUE");
    const afterFirst = await ratingsOf(duplicate.id);
    const second = await playGame([duplicate], [opponent], "BLUE");
    const afterSecond = await ratingsOf(duplicate.id);
    await normalizeKakaoNicknames(prisma);
    expect(await ratingsOf(survivor.id)).toEqual(afterSecond);

    await cancelGameResult(prisma, second.gameResultId, null);

    expect(await ratingsOf(survivor.id)).toEqual(afterFirst);
    expect(await ratingsOf(duplicate.id)).toEqual(afterFirst);
  });

  // Both won one game as newcomers against an unrated side, so their ratings are identical.
  it("leaves a survivor's own rating alone when a tombstone game is cancelled", async () => {
    const { survivor, duplicate, opponent } = await createDuplicates();
    const other = await createLinkedMember(1200);
    await playGame([survivor], [other], "BLUE");
    const own = await ratingsOf(survivor.id);
    const game = await playGame([duplicate], [opponent], "BLUE");
    expect(await ratingsOf(duplicate.id)).toEqual(own);
    await normalizeKakaoNicknames(prisma);

    await cancelGameResult(prisma, game.gameResultId, null);

    expect(await ratingsOf(survivor.id)).toEqual(own);
  });

  it("unwinds a moved game once the link is released", async () => {
    const kakaoOnly = await prisma.member.create({ data: { kakaoNickname: "홍길동/90/테스트#KR1", tier: "GOLD_4", mmr: 1120 } });
    await prisma.riotAccount.create({
      data: { memberId: kakaoOnly.id, puuid: "puuid-moved", gameName: "테스트", tagLine: "KR1", lastSeenAt: new Date() },
    });
    const opponent = await createLinkedMember(1200);
    const survivor = await prisma.member.create({ data: { discordUserId: "d-late", tier: "DIAMOND_4", mmr: 1240 } });
    const moved = await playGame([kakaoOnly], [opponent], "BLUE");
    const earned = await ratingsOf(kakaoOnly.id);
    await absorbMember(prisma, kakaoOnly.id, survivor.id);
    const later = await playGame([survivor], [opponent], "BLUE");

    await cancelGameResult(prisma, later.gameResultId, null);
    expect(await ratingsOf(survivor.id)).toMatchObject({ mmr: earned.mmr, mmrSigma: earned.mmrSigma });
    await expect(cancelGameResult(prisma, moved.gameResultId, null)).rejects.toThrow(
      CANCEL_GAME_RESULT_ERRORS.absorbedParticipant,
    );

    await releaseMember(prisma, kakaoOnly.id);
    expect(await ratingsOf(kakaoOnly.id)).toMatchObject({ mmr: earned.mmr, mmrSigma: earned.mmrSigma });
    expect(await ratingsOf(survivor.id)).toMatchObject({ mmr: 1240, mmrSigma: 250 });
    await cancelGameResult(prisma, moved.gameResultId, null);
    expect(await ratingsOf(kakaoOnly.id)).toMatchObject({ mmr: 1120, mmrSigma: 250 });
  });
});

async function createTournamentGame(
  blue: { id: string }[],
  red: { id: string }[],
  kind: "TOURNAMENT" | "SCRIM" = "TOURNAMENT",
) {
  return prisma.gameResult.create({
    data: {
      playedAt: new Date("2026-09-01T12:00:00Z"),
      winner: "BLUE",
      mode: "RIFT",
      kind,
      blueTeamSlot: 1,
      redTeamSlot: 2,
      replayKey: `rk-${Math.random()}`,
      participants: {
        create: [
          ...blue.map((m) => ({ memberId: m.id, team: "BLUE" as const, mmrBefore: 1000, mmrAfter: 1000 })),
          ...red.map((m) => ({ memberId: m.id, team: "RED" as const, mmrBefore: 1000, mmrAfter: 1000 })),
        ],
      },
    },
  });
}

describe("cancelGameResult with tournament games", () => {
  it("still cancels the latest internal game after a tournament game was entered", async () => {
    const blue = await createLinkedMember(1200);
    const red = await createLinkedMember(1200);
    const a = await playGame([blue], [red], "BLUE");
    await createTournamentGame([blue], [red]);

    await cancelGameResult(prisma, a.gameResultId, null);

    expect(await mmrOf(blue.id)).toBe(1200);
  });

  it("cancels a tournament game without touching ratings and frees its replay key", async () => {
    const blue = await createLinkedMember(1234);
    const red = await createLinkedMember(1111);
    const t = await createTournamentGame([blue], [red]);

    await cancelGameResult(prisma, t.id, "admin-1");

    expect(await mmrOf(blue.id)).toBe(1234);
    expect(await mmrOf(red.id)).toBe(1111);
    const after = await prisma.gameResult.findUniqueOrThrow({ where: { id: t.id } });
    expect(after.cancelledAt).not.toBeNull();
    expect(after.cancelledById).toBe("admin-1");
    expect(after.replayKey).toBeNull();
  });

  it("cancels a tournament game entered before a rating reset", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);
    const t = await createTournamentGame([blue], [red], "SCRIM");
    await prisma.ratingReset.create({ data: { kind: "HARD", memberCount: 2 } });

    await cancelGameResult(prisma, t.id, null);

    const after = await prisma.gameResult.findUniqueOrThrow({ where: { id: t.id } });
    expect(after.cancelledAt).not.toBeNull();
  });

  it("refuses an already cancelled tournament game", async () => {
    const blue = await createLinkedMember(1000);
    const red = await createLinkedMember(1000);
    const t = await createTournamentGame([blue], [red]);
    await cancelGameResult(prisma, t.id, null);
    await expect(cancelGameResult(prisma, t.id, null)).rejects.toThrow(CANCEL_GAME_RESULT_ERRORS.alreadyCancelled);
  });
});
