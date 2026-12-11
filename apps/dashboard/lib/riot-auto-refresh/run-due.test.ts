import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import type { LookupResult } from "@/lib/riot-api/account";
import { SITE_SETTING_ID } from "@/lib/queries/site-theme";
import { runDueRiotRefreshes, type RiotAutoRefreshLookups } from "./run-due";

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

const DAY = 24 * 60 * 60 * 1000;
const quiet = { sleep: async () => {}, log: () => {} };

function lookups(): RiotAutoRefreshLookups {
  return {
    byRiotId: vi.fn(async (): Promise<LookupResult> => ({ ok: false, reason: "not_found" })),
    byPuuid: vi.fn(
      async (puuid: string): Promise<LookupResult> => ({ ok: true, account: { puuid, gameName: "이름", tagLine: "KR1" } }),
    ),
    masteries: vi.fn(async () => ({ ok: true as const, masteries: [{ championId: 1, level: 5, points: 100 }] })),
    soloRank: vi.fn(async () => ({ ok: true as const, tier: null })),
  };
}

async function seedAccount() {
  const m = await prisma.member.create({ data: { realName: "가" } });
  await prisma.riotAccount.create({
    data: { puuid: "p-1", apiPuuid: "p-1", memberId: m.id, gameName: "이름", tagLine: "KR1", lastSeenAt: new Date() },
  });
}

describe("runDueRiotRefreshes", () => {
  it("runs every batch the first time, then none until one is due", async () => {
    await seedAccount();
    const start = new Date("2026-12-01T00:00:00Z");

    expect(await runDueRiotRefreshes(prisma, lookups(), { ...quiet, now: start })).toEqual([
      "riotIds",
      "peakTiers",
      "masteries",
    ]);
    expect(await runDueRiotRefreshes(prisma, lookups(), { ...quiet, now: new Date(start.getTime() + DAY) })).toEqual(
      [],
    );
  });

  it("runs masteries twice a week and the other two once a week", async () => {
    await seedAccount();
    const start = new Date("2026-12-01T00:00:00Z");
    await runDueRiotRefreshes(prisma, lookups(), { ...quiet, now: start });

    const halfWeek = new Date(start.getTime() + 3.5 * DAY);
    expect(await runDueRiotRefreshes(prisma, lookups(), { ...quiet, now: halfWeek })).toEqual(["masteries"]);

    const week = new Date(start.getTime() + 7 * DAY);
    expect(await runDueRiotRefreshes(prisma, lookups(), { ...quiet, now: week })).toEqual([
      "riotIds",
      "peakTiers",
      "masteries",
    ]);
    const row = await prisma.siteSetting.findUniqueOrThrow({ where: { id: SITE_SETTING_ID } });
    expect(row.riotIdRefreshedAt).toEqual(week);
    expect(row.masteryRefreshedAt).toEqual(week);
  });

  it("keeps going when one batch throws", async () => {
    await seedAccount();
    const failing = lookups();
    failing.byPuuid = vi.fn(async () => {
      throw new Error("boom");
    });
    const log = vi.fn();

    const ran = await runDueRiotRefreshes(prisma, failing, { sleep: async () => {}, log });

    expect(ran).toEqual(["peakTiers", "masteries"]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("riotIds failed: boom"));
  });
});
