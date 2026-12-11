import type { PrismaClient } from "@lolpamin/db";
import type { LookupRiotAccount, LookupRiotAccountByPuuid } from "@/lib/riot-api/account";
import type { LookupChampionMasteries } from "@/lib/riot-api/mastery";
import type { LookupSoloRank } from "@/lib/riot-api/league";
import { getRiotIdRefreshAvailability, refreshRiotAccountIds } from "@/lib/mutations/refresh-riot-account-ids";
import { getPeakTierRefreshAvailability, refreshPeakTiers } from "@/lib/mutations/refresh-peak-tiers";
import {
  getMasteryRefreshAvailability,
  refreshChampionMasteries,
} from "@/lib/mutations/refresh-champion-masteries";

export interface RiotAutoRefreshLookups {
  byRiotId: LookupRiotAccount;
  byPuuid: LookupRiotAccountByPuuid;
  masteries: LookupChampionMasteries;
  soloRank: LookupSoloRank;
}

export type RiotBatch = "riotIds" | "peakTiers" | "masteries";

/**
 * Runs every Riot batch whose interval has elapsed, one after another. Riot IDs go first: a
 * fresh name is what withApiPuuid looks up when an API PUUID has to be fetched again.
 *
 * A batch with no account to read leaves no timestamp, so it is attempted again on the next
 * tick — which is what lets a dead key heal on its own once it is replaced. Errors are logged
 * per batch so one failing batch does not starve the others.
 */
export async function runDueRiotRefreshes(
  prisma: PrismaClient,
  lookups: RiotAutoRefreshLookups,
  deps: { now?: Date; sleep?: (ms: number) => Promise<void>; log?: (message: string) => void } = {},
): Promise<RiotBatch[]> {
  const now = deps.now ?? new Date();
  const log = deps.log ?? ((message: string) => console.log(message));
  const batchDeps = { now, sleep: deps.sleep };
  const ran: RiotBatch[] = [];

  const steps: Array<{ name: RiotBatch; due: () => Promise<boolean>; run: () => Promise<unknown> }> = [
    {
      name: "riotIds",
      due: async () => (await getRiotIdRefreshAvailability(prisma, now)).allowed,
      run: () => refreshRiotAccountIds(prisma, lookups.byRiotId, lookups.byPuuid, batchDeps),
    },
    {
      name: "peakTiers",
      due: async () => (await getPeakTierRefreshAvailability(prisma, now)).allowed,
      run: () => refreshPeakTiers(prisma, lookups.byRiotId, lookups.soloRank, batchDeps),
    },
    {
      name: "masteries",
      due: async () => (await getMasteryRefreshAvailability(prisma, now)).allowed,
      run: () => refreshChampionMasteries(prisma, lookups.byRiotId, lookups.masteries, batchDeps),
    },
  ];

  for (const step of steps) {
    try {
      if (!(await step.due())) continue;
      const result = await step.run();
      ran.push(step.name);
      log(`[riot-auto-refresh] ${step.name} ${JSON.stringify(result)}`);
    } catch (error) {
      log(`[riot-auto-refresh] ${step.name} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return ran;
}
