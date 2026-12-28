// `type` keeps the Prisma client from booting — same reason as lane.ts.
import type { MemberTier, Team } from "@lolpamin/db";
import { tierScore } from "./tier";

// /analytics: who plays the internal games, by tier band. The server sends members and one row
// per seat; the browser re-runs buildAnalytics whenever a filter that needs no query changes.

export type AnalyticsBand = "DIAMOND_UP" | "EMERALD" | "PLATINUM" | "GOLD_DOWN" | "UNRANKED";
export type AnalyticsTierBasis = "tier" | "peakTier";

// Highest first — the order every chart and legend uses.
export const ANALYTICS_BANDS: readonly AnalyticsBand[] = ["DIAMOND_UP", "EMERALD", "PLATINUM", "GOLD_DOWN", "UNRANKED"];

export const ANALYTICS_FAMILIES = [
  "MASTER", "DIAMOND", "EMERALD", "PLATINUM", "GOLD", "SILVER", "BRONZE", "IRON", "UNRANKED",
] as const;
export type AnalyticsTierFamily = (typeof ANALYTICS_FAMILIES)[number];

export interface AnalyticsMember {
  id: string;
  name: string;
  tier: MemberTier;
  peakTier: MemberTier;
  // Games in the last 28 days and the 28 before, in the chosen mode and in the other one.
  recent: number;
  previous: number;
  otherRecent: number;
  otherPrevious: number;
  // Game day of the last game in the chosen mode, up to the end of the recent window.
  lastPlayed: string | null;
}

// One member's place in one game of the chosen period.
export interface AnalyticsSeat {
  gameId: string;
  day: string; // game day, "YYYY-MM-DD"
  memberId: string;
  team: Team;
  win: boolean;
}

export interface AnalyticsWatchRow extends AnalyticsMember {
  band: AnalyticsBand;
  winRate: number | null;
  games: number;
}

export interface AnalyticsTrendBucket {
  key: string; // "YYYY-MM", or the week's Monday as "YYYY-MM-DD"
  total: number;
  people: number;
  bands: Record<AnalyticsBand, number>;
}

export interface AnalyticsBandRow {
  band: AnalyticsBand;
  members: number;
  seats: number;
  share: number | null;
  medianGames: number | null;
  winRate: number | null;
  lowSample: boolean;
}

export interface Analytics {
  playerCount: number;
  summary: {
    recentSeats: number;
    previousSeats: number;
    recentGoldShare: number | null;
    previousGoldShare: number | null;
    fewer: number;
    watch: number;
  };
  watch: AnalyticsWatchRow[];
  trend: { unit: "week" | "month"; buckets: AnalyticsTrendBucket[] };
  histogram: Array<{ label: string; total: number; bands: Record<AnalyticsBand, number> }>;
  tiers: Array<{ family: AnalyticsTierFamily; members: number }>;
  bands: AnalyticsBandRow[];
  weekdays: number[]; // Monday first
  tierGap: {
    counted: number;
    skipped: number;
    bins: Array<{ label: string; games: number; higherWinRate: number | null; lowSample: boolean }>;
  };
}

const WATCH_MIN_PREVIOUS = 5;
const LOW_SAMPLE = 30;
const WEEKLY_MAX_SPAN_DAYS = 62;
const MIN_KNOWN_TIERS = 4;
const HISTOGRAM_BINS = [
  { label: "1~9", min: 1 },
  { label: "10~19", min: 10 },
  { label: "20~29", min: 20 },
  { label: "30~49", min: 30 },
  { label: "50~99", min: 50 },
  { label: "100+", min: 100 },
];
const GAP_LABELS = ["0~1", "1~2", "2~3", "3 이상"];

function tierFamily(tier: MemberTier): AnalyticsTierFamily {
  return tier.split("_")[0] as AnalyticsTierFamily;
}

// By tier value, not score: iron and unranked both score 0.
export function tierBand(tier: MemberTier): AnalyticsBand {
  const family = tierFamily(tier);
  if (family === "MASTER" || family === "DIAMOND") return "DIAMOND_UP";
  if (family === "EMERALD" || family === "PLATINUM" || family === "UNRANKED") return family;
  return "GOLD_DOWN";
}

const emptyBands = (): Record<AnalyticsBand, number> => ({
  DIAMOND_UP: 0, EMERALD: 0, PLATINUM: 0, GOLD_DOWN: 0, UNRANKED: 0,
});

const ratio = (part: number, whole: number) => (whole === 0 ? null : part / whole);

// Game days are plain calendar days, so UTC arithmetic on them is exact.
const DAY_MS = 86_400_000;
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const mondayIndex = (day: string) => (new Date(dayMs(day)).getUTCDay() + 6) % 7;
const weekKey = (day: string) => dayKey(dayMs(day) - mondayIndex(day) * DAY_MS);

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Every week or month from the first to the last day, so a quiet one shows as an empty row.
function trendKeys(first: string, last: string, unit: "week" | "month"): string[] {
  const keys: string[] = [];
  if (unit === "week") {
    for (let ms = dayMs(weekKey(first)); ms <= dayMs(last); ms += 7 * DAY_MS) keys.push(dayKey(ms));
    return keys;
  }
  let [year, month] = first.split("-").map(Number);
  for (;;) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    if (key > last.slice(0, 7)) return keys;
    keys.push(key);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
}

function buildTrend(
  allSeats: readonly AnalyticsSeat[],
  seats: readonly AnalyticsSeat[],
  bandOf: (memberId: string) => AnalyticsBand,
): Analytics["trend"] {
  if (allSeats.length === 0) return { unit: "month", buckets: [] };
  // The unit and the rows come from every game of the period: raising the minimum games must
  // not flip the chart between weeks and months.
  let first = allSeats[0].day;
  let last = first;
  for (const { day } of allSeats) {
    if (day < first) first = day;
    if (day > last) last = day;
  }
  const unit = dayMs(last) - dayMs(first) <= WEEKLY_MAX_SPAN_DAYS * DAY_MS ? "week" : "month";
  const buckets = new Map(
    trendKeys(first, last, unit).map((key) => [key, { total: 0, people: new Set<string>(), bands: emptyBands() }]),
  );
  for (const s of seats) {
    const bucket = buckets.get(unit === "week" ? weekKey(s.day) : s.day.slice(0, 7))!;
    bucket.total += 1;
    bucket.people.add(s.memberId);
    bucket.bands[bandOf(s.memberId)] += 1;
  }
  return { unit, buckets: [...buckets].map(([key, b]) => ({ key, total: b.total, people: b.people.size, bands: b.bands })) };
}

function buildTierGap(games: Iterable<AnalyticsSeat[]>, tierOf: (memberId: string) => MemberTier): Analytics["tierGap"] {
  const bins = GAP_LABELS.map(() => ({ games: 0, wins: 0 }));
  let counted = 0;
  let skipped = 0;
  for (const seats of games) {
    const side = (team: Team) => {
      const known = seats.filter((s) => s.team === team && tierOf(s.memberId) !== "UNRANKED");
      if (known.length < MIN_KNOWN_TIERS) return null;
      return { sum: known.reduce((sum, s) => sum + tierScore(tierOf(s.memberId)), 0), n: known.length, win: known[0].win };
    };
    const blue = side("BLUE");
    const red = side("RED");
    // The averages' difference as one integer fraction: 82/5 - 77/5 in floats is 0.99…, which
    // would file a gap of exactly 1 under 0~1.
    const diff = blue && red ? blue.sum * red.n - red.sum * blue.n : 0;
    // No higher team without two readable teams, or on an exact tie.
    if (!blue || !red || diff === 0) {
      skipped += 1;
      continue;
    }
    counted += 1;
    const bin = bins[Math.min(GAP_LABELS.length - 1, Math.floor(Math.abs(diff) / (blue.n * red.n)))];
    bin.games += 1;
    if ((diff > 0 ? blue : red).win) bin.wins += 1;
  }
  return {
    counted,
    skipped,
    bins: bins.map((b, i) => ({
      label: GAP_LABELS[i], games: b.games, higherWinRate: ratio(b.wins, b.games), lowSample: b.games < LOW_SAMPLE,
    })),
  };
}

export function buildAnalytics(input: {
  members: readonly AnalyticsMember[];
  seats: readonly AnalyticsSeat[];
  basis: AnalyticsTierBasis;
  minGames: number;
}): Analytics {
  const memberById = new Map(input.members.map((m) => [m.id, m]));
  const tierOf = (id: string): MemberTier => memberById.get(id)?.[input.basis] ?? "UNRANKED";
  const bandOf = (id: string) => tierBand(tierOf(id));

  const record = new Map<string, { games: number; wins: number }>();
  const games = new Map<string, AnalyticsSeat[]>();
  for (const s of input.seats) {
    const r = record.get(s.memberId) ?? { games: 0, wins: 0 };
    r.games += 1;
    if (s.win) r.wins += 1;
    record.set(s.memberId, r);
    const g = games.get(s.gameId);
    if (g) g.push(s);
    else games.set(s.gameId, [s]);
  }
  const gamesOf = (id: string) => record.get(id)?.games ?? 0;

  // At 0 this keeps members who only played inside the 28-day windows.
  const members = input.members.filter((m) => gamesOf(m.id) >= input.minGames);
  const players = members.filter((m) => gamesOf(m.id) > 0);
  const seats = input.seats.filter((s) => gamesOf(s.memberId) >= input.minGames);

  const watch = members
    .filter((m) => m.previous >= WATCH_MIN_PREVIOUS && m.recent * 2 <= m.previous)
    .map((m) => {
      const r = record.get(m.id) ?? { games: 0, wins: 0 };
      return { ...m, band: bandOf(m.id), games: r.games, winRate: ratio(r.wins, r.games) };
    })
    .sort((a, b) => b.previous - b.recent - (a.previous - a.recent) || a.name.localeCompare(b.name, "ko"));

  const sum = (list: readonly AnalyticsMember[], key: "recent" | "previous") => list.reduce((acc, m) => acc + m[key], 0);
  const gold = members.filter((m) => bandOf(m.id) === "GOLD_DOWN");
  const recentSeats = sum(members, "recent");
  const previousSeats = sum(members, "previous");

  const histogram = HISTOGRAM_BINS.map(({ label }) => ({ label, total: 0, bands: emptyBands() }));
  for (const m of players) {
    const bin = histogram[HISTOGRAM_BINS.filter((b) => gamesOf(m.id) >= b.min).length - 1];
    bin.total += 1;
    bin.bands[bandOf(m.id)] += 1;
  }

  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  for (const [first] of games.values()) weekdays[mondayIndex(first.day)] += 1;

  return {
    playerCount: players.length,
    summary: {
      recentSeats,
      previousSeats,
      recentGoldShare: ratio(sum(gold, "recent"), recentSeats),
      previousGoldShare: ratio(sum(gold, "previous"), previousSeats),
      fewer: members.filter((m) => m.recent < m.previous).length,
      watch: watch.length,
    },
    watch,
    trend: buildTrend(input.seats, seats, bandOf),
    histogram,
    tiers: ANALYTICS_FAMILIES.map((family) => ({
      family,
      members: players.filter((m) => tierFamily(tierOf(m.id)) === family).length,
    })),
    bands: ANALYTICS_BANDS.map((band) => {
      const list = players.filter((m) => bandOf(m.id) === band);
      const count = list.reduce((acc, m) => acc + gamesOf(m.id), 0);
      const wins = list.reduce((acc, m) => acc + (record.get(m.id)?.wins ?? 0), 0);
      return {
        band,
        members: list.length,
        seats: count,
        share: ratio(count, seats.length),
        medianGames: median(list.map((m) => gamesOf(m.id))),
        winRate: ratio(wins, count),
        lowSample: count < LOW_SAMPLE,
      };
    }),
    weekdays,
    tierGap: buildTierGap(games.values(), tierOf),
  };
}
