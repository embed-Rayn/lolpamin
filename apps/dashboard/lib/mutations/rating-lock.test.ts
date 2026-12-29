import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { startRating } from "@lolpamin/core";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { replayInput, tenPlayers } from "../replay-import/test-fixture";
import { absorbMember } from "./absorb-member";
import { cancelGameResult } from "./cancel-game-result";
import { normalizeKakaoNicknames } from "./normalize-kakao-nicknames";
import { lockRatings } from "./rating-lock";
import { releaseMember } from "./release-member";
import { resetAllRatings } from "./reset-ratings";
import { saveGameResult } from "./save-game-result";
import { saveReplayImport } from "./save-replay-import";
import { updateMemberTier } from "./update-member-tier";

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
async function createLinkedMembers(count: number, mmr = 1200) {
  const members = [];
  for (let i = 0; i < count; i++) {
    seq += 1;
    members.push(await prisma.member.create({ data: { discordUserId: `d-${seq}`, kakaoNickname: `k-${seq}`, mmr } }));
  }
  return members;
}

function play(blue: { id: string }[], red: { id: string }[], winner: "BLUE" | "RED" = "BLUE") {
  return saveGameResult(prisma, {
    playedAt: new Date("2026-09-01T12:00:00Z"),
    blueMemberIds: blue.map((m) => m.id),
    redMemberIds: red.map((m) => m.id),
    winner,
  });
}

interface Waiter {
  pid: number;
  tableLocks: number;
}

// Scoped to this database: pg_locks lists the whole server, and the test shards run side by side.
async function waitingTransactions(): Promise<Waiter[]> {
  return prisma.$queryRaw<Waiter[]>`
    SELECT w.pid,
           (SELECT count(*)::int FROM pg_locks t WHERE t.pid = w.pid AND t.locktype = 'relation') AS "tableLocks"
    FROM pg_locks w
    WHERE w.locktype = 'advisory' AND NOT w.granted
      AND w.database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
}

describe("lockRatings", () => {
  // Each case prepares its rows and returns the write under test.
  const writes: Record<string, () => Promise<() => Promise<unknown>>> = {
    saveGameResult: async () => {
      const [blue, red] = await createLinkedMembers(2);
      return () => play([blue], [red]);
    },
    saveReplayImport: async () => {
      const [blue, red] = await createLinkedMembers(2);
      const { replayKey, replay } = replayInput(tenPlayers());
      const assignments = replay.players.map((p) => ({
        puuid: p.puuid,
        gameName: p.gameName,
        tagLine: p.tagLine,
        team: p.team,
        memberId: null as string | null,
      }));
      assignments.find((a) => a.team === "BLUE")!.memberId = blue.id;
      assignments.find((a) => a.team === "RED")!.memberId = red.id;
      return () =>
        saveReplayImport(prisma, { replayKey, replay, playedAt: new Date(), winner: "BLUE", assignments });
    },
    cancelGameResult: async () => {
      const [blue, red] = await createLinkedMembers(2);
      const game = await play([blue], [red]);
      return () => cancelGameResult(prisma, game.gameResultId, null);
    },
    resetAllRatings: async () => {
      await createLinkedMembers(1);
      return () => resetAllRatings(prisma, { kind: "HARD", adminId: null });
    },
    updateMemberTier: async () => {
      const [member] = await createLinkedMembers(1);
      return () => updateMemberTier(prisma, member.id, "GOLD_4");
    },
    absorbMember: async () => {
      const [survivor] = await createLinkedMembers(1);
      const loser = await prisma.member.create({ data: { kakaoNickname: "닉" } });
      return () => absorbMember(prisma, loser.id, survivor.id);
    },
    normalizeKakaoNicknames: async () => {
      await createLinkedMembers(1);
      return () => normalizeKakaoNicknames(prisma);
    },
    releaseMember: async () => {
      const [survivor] = await createLinkedMembers(1);
      const loser = await prisma.member.create({ data: { kakaoNickname: "닉", mergedIntoId: survivor.id } });
      return () => releaseMember(prisma, loser.id);
    },
  };

  it.each(Object.keys(writes))("%s waits for it before touching any table", async (name) => {
    const write = await writes[name]();
    let settled = false;
    let pending: Promise<unknown> = Promise.resolve();

    const waiters = await prisma.$transaction(async (tx) => {
      await lockRatings(tx);
      pending = write().finally(() => (settled = true));
      pending.catch(() => {}); // awaited below; keeps an early failure from surfacing as unhandled
      let found: Waiter[] = [];
      while (found.length === 0 && !settled) found = await waitingTransactions();
      return found;
    });
    await pending;

    expect(waiters).toEqual([{ pid: expect.any(Number), tableLocks: 0 }]);
  });
});

describe("concurrent rating writes", () => {
  it("applies both of two simultaneous games with shared members", async () => {
    for (let round = 0; round < 5; round++) {
      const [a, b, c, d] = await createLinkedMembers(4);

      await Promise.all([play([a, b], [c, d], "BLUE"), play([c, a], [b, d], "BLUE")]);

      for (const { id } of [a, b, c, d]) {
        const member = await prisma.member.findUniqueOrThrow({ where: { id } });
        const [first, second] = await prisma.gameParticipant.findMany({
          where: { memberId: id },
          orderBy: { gameResult: { createdAt: "asc" } },
        });
        expect([first.mmrBefore, first.sigmaBefore]).toEqual([1200, 250]);
        expect([second.mmrBefore, second.sigmaBefore]).toEqual([first.mmrAfter, first.sigmaAfter]);
        expect([member.mmr, member.mmrSigma]).toEqual([second.mmrAfter, second.sigmaAfter]);
      }
    }
  });

  it("leaves a save racing a HARD reset either entirely before or entirely after it", async () => {
    const start = startRating("UNRANKED");
    for (let round = 0; round < 10; round++) {
      await resetDatabase(prisma);
      const members = await createLinkedMembers(6, 1400);
      const save = () => play(members.slice(0, 3), members.slice(3));
      const reset = () => resetAllRatings(prisma, { kind: "HARD", adminId: null });

      const [{ gameResultId }, { resetAt }] =
        round % 2 === 0
          ? await Promise.all([save(), reset()])
          : await Promise.all([reset(), save()]).then(([r, s]) => [s, r] as const);

      const game = await prisma.gameResult.findUniqueOrThrow({
        where: { id: gameResultId },
        include: { participants: { include: { member: true } } },
      });
      // The baseline decides whether the game counts, so the ratings have to agree with it.
      const savedAfterReset = game.createdAt > resetAt;
      for (const p of game.participants) {
        expect(p.mmrBefore).toBe(savedAfterReset ? start : 1400);
        expect([p.member.mmr, p.member.mmrSigma]).toEqual(
          savedAfterReset ? [p.mmrAfter, p.sigmaAfter] : [start, 250],
        );
      }
    }
  });
});
