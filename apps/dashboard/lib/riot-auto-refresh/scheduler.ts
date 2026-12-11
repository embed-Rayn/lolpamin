import { prisma } from "@/lib/prisma";
import { lookupRiotAccount, lookupRiotAccountByPuuid } from "@/lib/riot-api/account";
import { lookupChampionMasteries } from "@/lib/riot-api/mastery";
import { lookupSoloRank } from "@/lib/riot-api/league";
import { runDueRiotRefreshes } from "./run-due";

// The tick only asks "is any batch due?" — the intervals themselves (weekly / twice a week)
// live next to each batch. An hourly tick means a batch runs at most an hour late, and a
// container restart loses nothing because the last run is read from SiteSetting.
const TICK_MS = 60 * 60 * 1000;
// Let `prisma migrate deploy` and the first requests settle before the first tick.
const FIRST_TICK_DELAY_MS = 60 * 1000;

let started = false;
let running = false;

async function tick() {
  if (running) return;
  running = true;
  try {
    await runDueRiotRefreshes(prisma, {
      byRiotId: lookupRiotAccount,
      byPuuid: lookupRiotAccountByPuuid,
      masteries: lookupChampionMasteries,
      soloRank: lookupSoloRank,
    });
  } catch (error) {
    console.error("[riot-auto-refresh] tick failed", error);
  } finally {
    running = false;
  }
}

export function startRiotAutoRefresh() {
  if (started) return;
  started = true;
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), TICK_MS);
  }, FIRST_TICK_DELAY_MS);
}
