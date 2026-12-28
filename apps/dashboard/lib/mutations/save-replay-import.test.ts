import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { SAVE_REPLAY_IMPORT_ERRORS, saveReplayImport } from "./save-replay-import";
import { cancelGameResult } from "./cancel-game-result";
import { prepareReplayImport } from "../replay-import/prepare-import";
import { buildRoflFixture, replayInput, tenPlayers } from "../replay-import/test-fixture";
import { parseRoflMetadata } from "@lolpamin/core";
import { previewReplayMmr } from "../replay-import/preview-mmr";
import { SITE_SETTING_ID } from "../queries/site-theme";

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

async function linkedMember(tag: string) {
  return prisma.member.create({
    data: { discordUserId: `d-${tag}`, kakaoNickname: `k-${tag}`, mmr: 1000 },
  });
}

function assignment(puuid: string, team: "BLUE" | "RED", memberId: string | null) {
  return { puuid, gameName: `name-${puuid}`, tagLine: "KR1", team, memberId };
}

describe("saveReplayImport", () => {
  it("saves exactly what the preview showed", async () => {
    const rated = async (tag: string, mmr: number, mmrSigma: number) => {
      const member = await linkedMember(tag);
      return prisma.member.update({ where: { id: member.id }, data: { mmr, mmrSigma } });
    };
    const blues = [await rated("b1", 1340, 90), await rated("b2", 1110, 250)];
    const reds = [await rated("r1", 1275, 143.5), await rated("r2", 1190, 61)];
    const assignments = [
      ...blues.map((m, i) => assignment(`p-b${i}`, "BLUE", m.id)),
      ...reds.map((m, i) => assignment(`p-r${i}`, "RED", m.id)),
    ];

    const prepared = await prepareReplayImport(prisma, buildRoflFixture(tenPlayers()));
    const preview = previewReplayMmr({
      assignments,
      ratingOf: (id) => {
        const m = prepared.members.find((option) => option.id === id)!;
        return { mmr: m.mmr, sigma: m.mmrSigma };
      },
      winner: "RED",
    });
    const { updates } = await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-12-28T12:00:00Z"),
      winner: "RED",
      assignments,
    });

    expect(updates).toHaveLength(4);
    for (const { memberId, mmrBefore, mmrAfter } of updates) {
      expect(preview.get(memberId)).toEqual({ mmrBefore, mmrAfter });
    }
  });

  it("saves the game with the given mode", async () => {
    const blue = await linkedMember("blue2");
    const red = await linkedMember("red2");

    const assignments = [assignment("p-blue2", "BLUE", blue.id), assignment("p-red2", "RED", red.id)];
    const result = await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-16T12:00:00Z"),
      winner: "BLUE",
      assignments,
      mode: "ARAM",
    });

    const game = await prisma.gameResult.findUniqueOrThrow({ where: { id: result.gameResultId } });
    expect(game.mode).toBe("ARAM");

    const refreshed = await prisma.member.findUniqueOrThrow({ where: { id: blue.id } });
    expect(refreshed.aramMmr).not.toBe(1200);
    expect(refreshed.mmr).toBe(1000);
  });

  it("registers a riot account for every assigned slot and records the game", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");

    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-red", "RED", red.id)];
    const result = await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    expect(result.updates).toHaveLength(2);

    const account = await prisma.riotAccount.findUniqueOrThrow({ where: { puuid: "p-blue" } });
    expect(account.memberId).toBe(blue.id);
    expect(account.gameName).toBe("name-p-blue");

    const game = await prisma.gameResult.findUniqueOrThrow({ where: { id: result.gameResultId } });
    expect(game.replayKey).toBe(replayInput(assignments).replayKey);
  });

  it("remembers an outsider so the next upload does not ask again", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");

    const assignments = [
      assignment("p-blue", "BLUE", blue.id),
      assignment("p-red", "RED", red.id),
      assignment("p-outsider", "RED", null),
    ];
    await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    const outsider = await prisma.riotAccount.findUniqueOrThrow({ where: { puuid: "p-outsider" } });
    expect(outsider.memberId).toBeNull();
  });

  it("refreshes the display name of an account that renamed in game", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");
    await prisma.riotAccount.create({
      data: {
        memberId: blue.id,
        puuid: "p-blue",
        gameName: "옛날닉",
        tagLine: "KR9",
        lastSeenAt: new Date("2026-01-01T00:00:00Z"),
      },
    });

    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-red", "RED", red.id)];
    await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    const account = await prisma.riotAccount.findUniqueOrThrow({ where: { puuid: "p-blue" } });
    expect(account.gameName).toBe("name-p-blue");
    expect(account.tagLine).toBe("KR1");
    expect(account.lastSeenAt).toEqual(new Date("2026-09-05T12:00:00Z"));
  });

  it("counts the game as activity for everyone who played", async () => {
    // 같이 게임을 했는데 카톡에 글을 안 썼다고 비활동으로 잡히는 구멍을 메운다.
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");

    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-red", "RED", red.id)];
    await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    const refreshed = await prisma.member.findUniqueOrThrow({ where: { id: blue.id } });
    expect(refreshed.lastActiveAt).toEqual(new Date("2026-09-05T12:00:00Z"));
  });

  it("does not pull lastActiveAt backwards for a backdated game", async () => {
    const blue = await prisma.member.create({
      data: { discordUserId: "d-blue", kakaoNickname: "k-blue", lastActiveAt: new Date("2026-09-09T00:00:00Z") },
    });
    const red = await linkedMember("red");

    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-red", "RED", red.id)];
    await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-01T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    const refreshed = await prisma.member.findUniqueOrThrow({ where: { id: blue.id } });
    expect(refreshed.lastActiveAt).toEqual(new Date("2026-09-09T00:00:00Z"));
  });

  it("refuses the same member in two slots", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");

    const assignments = [
      assignment("p-blue", "BLUE", blue.id),
      assignment("p-blue2", "BLUE", blue.id),
      assignment("p-red", "RED", red.id),
    ];
    await expect(
      saveReplayImport(prisma, {
        ...replayInput(assignments),
        playedAt: new Date("2026-09-05T12:00:00Z"),
        winner: "BLUE",
        assignments,
      }),
    ).rejects.toThrow(SAVE_REPLAY_IMPORT_ERRORS.duplicateMember);
  });

  it("refuses a team with no members at all", async () => {
    // 회원이 0명인 팀은 평균 레이팅이 없어 MMR 계산이 NaN이 된다.
    const blue = await linkedMember("blue");

    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-red", "RED", null)];
    await expect(
      saveReplayImport(prisma, {
        ...replayInput(assignments),
        playedAt: new Date("2026-09-05T12:00:00Z"),
        winner: "BLUE",
        assignments,
      }),
    ).rejects.toThrow(SAVE_REPLAY_IMPORT_ERRORS.emptyTeam);
  });

  it("refuses a replay that was already imported", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");
    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-red", "RED", red.id)];
    const input = {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE" as const,
      assignments,
    };
    await saveReplayImport(prisma, input);

    await expect(saveReplayImport(prisma, input)).rejects.toThrow(SAVE_REPLAY_IMPORT_ERRORS.alreadyImported);
  });

  it("lets a half-linked member through — the replay is the confirmation", async () => {
    // 계정을 먼저 등록하고 경기를 저장하므로, 배정된 회원은 그 순간 RiotAccount를 갖게 되어
    // saveGameResult의 완화 조건을 충족한다. 설계가 노린 동작이다.
    const blue = await linkedMember("blue");
    const half = await prisma.member.create({ data: { kakaoNickname: "배성민/97/성민탑#KR1", mmr: 1000 } });

    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-half", "RED", half.id)];
    const result = await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    expect(result.updates).toHaveLength(2);
  });

  it("leaves nothing behind when the game save fails", async () => {
    // 계정만 등록되고 경기는 없는 상태가 되면 다음 업로드가 조용히 어긋난다.
    // 존재 확인이 쓰기보다 먼저 걸리므로 이 테스트는 에러 메시지만 증명한다 — 롤백은
    // 아래 "rolls back a riot account..." 테스트가 증명한다.
    const blue = await linkedMember("blue");

    const assignments = [
      assignment("p-blue", "BLUE", blue.id),
      assignment("p-ghost", "RED", "00000000-0000-0000-0000-000000000000"),
    ];
    await expect(
      saveReplayImport(prisma, {
        ...replayInput(assignments),
        playedAt: new Date("2026-09-05T12:00:00Z"),
        winner: "BLUE",
        assignments,
      }),
    ).rejects.toThrow(/do not exist/);

    expect(await prisma.riotAccount.count()).toBe(0);
    expect(await prisma.gameResult.count()).toBe(0);
  });

  it("rolls back a riot account that was already written when the game save fails", async () => {
    // 존재 확인을 통과한 뒤에 실패하는 유일한 경로다. 유령 id 테스트는 쓰기 전에 막히므로
    // 롤백을 증명하지 못한다 — 트랜잭션이 없어도 통과한다.
    const blue = await linkedMember("blue");
    const survivor = await linkedMember("survivor");
    const tombstone = await prisma.member.create({
      data: { kakaoNickname: "배성민/97/성민탑#KR1", mergedIntoId: survivor.id },
    });

    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-tomb", "RED", tombstone.id)];
    await expect(
      saveReplayImport(prisma, {
        ...replayInput(assignments),
        playedAt: new Date("2026-09-05T12:00:00Z"),
        winner: "BLUE",
        assignments,
      }),
    ).rejects.toThrow(/absorbed into another member/);

    expect(await prisma.riotAccount.count()).toBe(0);
    expect(await prisma.gameResult.count()).toBe(0);
  });

  it("clears the absorb marker only when the admin changed an account's owner", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");
    const formerOwner = await prisma.member.create({ data: { kakaoNickname: "배성민/97/성민탑#KR1" } });
    // 주인이 바뀌는 계정과 그대로인 계정을 한 번에 저장해 두 갈래를 같이 본다.
    for (const [puuid, memberId] of [["p-blue", blue.id], ["p-red", blue.id]] as const) {
      await prisma.riotAccount.create({
        data: {
          memberId,
          absorbedFromId: formerOwner.id,
          puuid,
          gameName: "옛날닉",
          tagLine: "KR9",
          lastSeenAt: new Date("2026-01-01T00:00:00Z"),
        },
      });
    }

    // p-blue는 red에게 넘어가고(주인 변경), p-red는 blue 그대로다(주인 유지).
    const assignments = [assignment("p-blue", "BLUE", red.id), assignment("p-red", "RED", blue.id)];
    await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    const reassigned = await prisma.riotAccount.findUniqueOrThrow({ where: { puuid: "p-blue" } });
    expect(reassigned.memberId).toBe(red.id);
    expect(reassigned.absorbedFromId).toBeNull();

    const unchanged = await prisma.riotAccount.findUniqueOrThrow({ where: { puuid: "p-red" } });
    expect(unchanged.memberId).toBe(blue.id);
    expect(unchanged.absorbedFromId).toBe(formerOwner.id);
  });

  // 취소해도 GameResult.replayKey의 유니크 제약이 남아 있으면 같은 파일을 다시 올릴 수
  // 없다 — 리플레이를 취소하는 가장 흔한 이유(매칭을 잘못 지정)의 복구 경로가 막힌다.
  it("clears replayKey on cancellation so the same replay can be re-imported", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");
    const bytes = buildRoflFixture(tenPlayers());
    const { replayKey } = await prepareReplayImport(prisma, bytes);
    const meta = parseRoflMetadata(bytes);

    const saved = await saveReplayImport(prisma, {
      replayKey,
      replay: { gameLengthMs: meta.gameLengthMs, players: meta.players },
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments: [assignment("puuid-0", "BLUE", blue.id), assignment("puuid-5", "RED", red.id)],
    });

    await cancelGameResult(prisma, saved.gameResultId, null);

    const cancelled = await prisma.gameResult.findUniqueOrThrow({ where: { id: saved.gameResultId } });
    expect(cancelled.cancelledAt).toBeInstanceOf(Date);
    expect(cancelled.replayKey).toBeNull();

    // 유니크 제약이 더는 막지 않으므로 같은 바이트를 다시 올릴 수 있다.
    const reprepared = await prepareReplayImport(prisma, bytes);
    expect(reprepared.replayKey).toBe(replayKey);
  });

  it("stores every player's stats, outsiders included, and the game length", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");
    const assignments = [
      assignment("p-blue", "BLUE", blue.id),
      assignment("p-red", "RED", red.id),
      assignment("p-outsider", "RED", null),
    ];
    const input = replayInput(assignments, 1743915);

    const result = await saveReplayImport(prisma, {
      ...input,
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    const rows = await prisma.replayPlayerStat.findMany({ where: { gameResultId: result.gameResultId } });
    expect(rows.map((r) => r.puuid).sort()).toEqual(["p-blue", "p-outsider", "p-red"]);
    const outsider = rows.find((r) => r.puuid === "p-outsider")!;
    expect(outsider).toMatchObject({ team: "RED", champion: "Yone", damageDealt: 10000, items: [3047, 0, 0, 0, 0, 0, 3364] });

    const game = await prisma.gameResult.findUniqueOrThrow({ where: { id: result.gameResultId } });
    expect(game.gameLengthMs).toBe(1743915);
  });

  it("records which riot account each member played the game on", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");
    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-red", "RED", red.id)];

    const result = await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    const participants = await prisma.gameParticipant.findMany({ where: { gameResultId: result.gameResultId } });
    expect(Object.fromEntries(participants.map((p) => [p.memberId, p.replayPuuid]))).toEqual({
      [blue.id]: "p-blue",
      [red.id]: "p-red",
    });
  });

  it("refuses stats that do not belong to the replay key and writes nothing", async () => {
    // A stale tab after a re-upload, or a hand-edited request, must not attach another game's stats.
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");
    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-red", "RED", red.id)];
    const { replayKey } = replayInput(assignments);
    const other = replayInput([assignment("p-blue", "BLUE", blue.id), assignment("p-someone", "RED", null)]);

    await expect(
      saveReplayImport(prisma, {
        replayKey,
        replay: other.replay,
        playedAt: new Date("2026-09-05T12:00:00Z"),
        winner: "BLUE",
        assignments,
      }),
    ).rejects.toThrow(SAVE_REPLAY_IMPORT_ERRORS.replayMismatch);

    expect(await prisma.gameResult.count()).toBe(0);
    expect(await prisma.riotAccount.count()).toBe(0);
    expect(await prisma.replayPlayerStat.count()).toBe(0);
  });

  it("refuses an assignment for a puuid the replay does not contain", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");
    const { replayKey, replay } = replayInput([
      assignment("p-blue", "BLUE", blue.id),
      assignment("p-red", "RED", red.id),
    ]);

    await expect(
      saveReplayImport(prisma, {
        replayKey,
        replay,
        playedAt: new Date("2026-09-05T12:00:00Z"),
        winner: "BLUE",
        assignments: [assignment("p-blue", "BLUE", blue.id), assignment("p-intruder", "RED", red.id)],
      }),
    ).rejects.toThrow(SAVE_REPLAY_IMPORT_ERRORS.replayMismatch);
  });
});

describe("saveReplayImport — one row per account across both PUUIDs", () => {
  async function apiRegistered(memberId: string, gameName: string, tagLine: string) {
    const row = await prisma.riotAccount.create({
      data: { puuid: "api-puuid", apiPuuid: "api-puuid", gameName, tagLine, memberId, lastSeenAt: new Date("2026-09-01") },
    });
    await prisma.championMastery.create({ data: { riotAccountId: row.id, championId: 1, level: 7, points: 100000 } });
    return row;
  }

  it("adopts the same member's name#tag row instead of creating a second one", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");
    const registered = await apiRegistered(blue.id, "NAME-P-BLUE", "kr1");

    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-red", "RED", red.id)];
    await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    const rows = await prisma.riotAccount.findMany({ where: { memberId: blue.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(registered.id);
    expect(rows[0].puuid).toBe("p-blue");
    expect(rows[0].apiPuuid).toBe("api-puuid");
    expect(rows[0].gameName).toBe("name-p-blue");
    expect(await prisma.championMastery.count({ where: { riotAccountId: registered.id } })).toBe(1);
  });

  it("adopts a name#tag row whose apiPuuid was re-fetched under another app's key", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");
    // withApiPuuid rewrites apiPuuid on an invalid_id answer; puuid keeps the old app's value.
    const registered = await prisma.riotAccount.create({
      data: { puuid: "api-old-app", apiPuuid: "api-new-app", gameName: "name-p-blue", tagLine: "KR1", memberId: blue.id, lastSeenAt: new Date("2026-09-01") },
    });

    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-red", "RED", red.id)];
    await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    const rows = await prisma.riotAccount.findMany({ where: { memberId: blue.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(registered.id);
    expect(rows[0].puuid).toBe("p-blue");
    expect(rows[0].apiPuuid).toBe("api-new-app");
  });

  it("leaves another member's name#tag row alone", async () => {
    const blue = await linkedMember("blue");
    const red = await linkedMember("red");
    await apiRegistered(red.id, "name-p-blue", "KR1");

    const assignments = [assignment("p-blue", "BLUE", blue.id), assignment("p-red", "RED", red.id)];
    await saveReplayImport(prisma, {
      ...replayInput(assignments),
      playedAt: new Date("2026-09-05T12:00:00Z"),
      winner: "BLUE",
      assignments,
    });

    expect((await prisma.riotAccount.findUniqueOrThrow({ where: { puuid: "api-puuid" } })).memberId).toBe(red.id);
    expect((await prisma.riotAccount.findUniqueOrThrow({ where: { puuid: "p-blue" } })).memberId).toBe(blue.id);
  });
});

describe("saveReplayImport — tournament and scrim games", () => {
  async function pair() {
    const blue = await linkedMember("tblue");
    const red = await linkedMember("tred");
    const assignments = [assignment("p-tblue", "BLUE", blue.id), assignment("p-tred", "RED", red.id)];
    return { blue, red, assignments };
  }
  const base = { playedAt: new Date("2026-09-05T12:00:00Z"), winner: "BLUE" as const };

  it("saves a tournament game without touching any rating", async () => {
    await prisma.siteSetting.create({ data: { id: SITE_SETTING_ID, tournamentEnabled: true } });
    const { blue, red, assignments } = await pair();
    const result = await saveReplayImport(prisma, {
      ...replayInput(assignments),
      ...base,
      assignments,
      kind: "TOURNAMENT",
      blueTeamSlot: 1,
      redTeamSlot: 2,
    });

    const game = await prisma.gameResult.findUniqueOrThrow({ where: { id: result.gameResultId } });
    expect(game.kind).toBe("TOURNAMENT");
    expect(game.blueTeamSlot).toBe(1);
    expect(game.redTeamSlot).toBe(2);
    for (const m of [blue, red]) {
      const row = await prisma.member.findUniqueOrThrow({ where: { id: m.id } });
      expect(row.mmr).toBe(1000);
      expect(row.lastActiveAt).toEqual(base.playedAt);
    }
    const parts = await prisma.gameParticipant.findMany({ where: { gameResultId: result.gameResultId } });
    expect(parts).toHaveLength(2);
    for (const p of parts) expect(p.mmrAfter).toBe(p.mmrBefore);
    // The fixture replay holds only the two assigned players.
    expect(await prisma.replayPlayerStat.count({ where: { gameResultId: result.gameResultId } })).toBe(2);
  });

  it("refuses when the tournament switch is off and writes nothing", async () => {
    const { assignments } = await pair();
    await expect(
      saveReplayImport(prisma, { ...replayInput(assignments), ...base, assignments, kind: "TOURNAMENT", blueTeamSlot: 1, redTeamSlot: 2 }),
    ).rejects.toThrow(SAVE_REPLAY_IMPORT_ERRORS.tournamentDisabled);
    expect(await prisma.gameResult.count()).toBe(0);
  });

  it("refuses the same team on both sides", async () => {
    await prisma.siteSetting.create({ data: { id: SITE_SETTING_ID, tournamentEnabled: true } });
    const { assignments } = await pair();
    await expect(
      saveReplayImport(prisma, { ...replayInput(assignments), ...base, assignments, kind: "SCRIM", blueTeamSlot: 2, redTeamSlot: 2 }),
    ).rejects.toThrow(SAVE_REPLAY_IMPORT_ERRORS.sameTeam);
  });

  it("refuses a missing or out-of-range team", async () => {
    await prisma.siteSetting.create({ data: { id: SITE_SETTING_ID, tournamentEnabled: true } });
    const { assignments } = await pair();
    for (const redTeamSlot of [5, null]) {
      await expect(
        saveReplayImport(prisma, { ...replayInput(assignments), ...base, assignments, kind: "TOURNAMENT", blueTeamSlot: 1, redTeamSlot }),
      ).rejects.toThrow(SAVE_REPLAY_IMPORT_ERRORS.missingTeam);
    }
  });

  it("refuses ARAM for a scrim", async () => {
    await prisma.siteSetting.create({ data: { id: SITE_SETTING_ID, tournamentEnabled: true } });
    const { assignments } = await pair();
    await expect(
      saveReplayImport(prisma, { ...replayInput(assignments), ...base, assignments, kind: "SCRIM", mode: "ARAM", blueTeamSlot: 1, redTeamSlot: 2 }),
    ).rejects.toThrow(SAVE_REPLAY_IMPORT_ERRORS.tournamentMode);
  });

  it("ignores slots on an internal game", async () => {
    const { blue, assignments } = await pair();
    const result = await saveReplayImport(prisma, { ...replayInput(assignments), ...base, assignments, blueTeamSlot: 1, redTeamSlot: 2 });
    const game = await prisma.gameResult.findUniqueOrThrow({ where: { id: result.gameResultId } });
    expect(game.kind).toBe("INTERNAL");
    expect(game.blueTeamSlot).toBeNull();
    expect((await prisma.member.findUniqueOrThrow({ where: { id: blue.id } })).mmr).not.toBe(1000);
  });
});
