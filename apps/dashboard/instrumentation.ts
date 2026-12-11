// Runs once when the Next server boots. Starts the in-process scheduler for the Riot batches
// (Riot ID / peak tier weekly, champion mastery twice a week) — there is no cron on the
// server, and the dashboard is the one long-lived process that already holds the Riot key.
// Production only: `next dev` against a local database should not spend the API key.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NODE_ENV !== "production") return;
  const { startRiotAutoRefresh } = await import("./lib/riot-auto-refresh/scheduler");
  startRiotAutoRefresh();
}
