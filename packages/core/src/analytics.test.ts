import { describe, expect, it } from "vitest";
import type { MemberTier } from "@lolpamin/db";
import { buildAnalytics, tierBand, type AnalyticsMember, type AnalyticsSeat } from "./analytics";

const member = (id: string, tier: MemberTier = "GOLD_1", extra: Partial<AnalyticsMember> = {}): AnalyticsMember => ({
  id,
  name: id,
  tier,
  peakTier: tier,
  recent: 0,
  previous: 0,
  otherRecent: 0,
  otherPrevious: 0,
  lastPlayed: null,
  ...extra,
});
const seat = (gameId: string, memberId: string, extra: Partial<AnalyticsSeat> = {}): AnalyticsSeat => ({
  gameId,
  day: "2026-12-01",
  memberId,
  team: "BLUE",
  win: true,
  ...extra,
});
const seats = (memberId: string, count: number, extra: Partial<AnalyticsSeat> = {}) =>
  Array.from({ length: count }, (_, i) => seat(`${memberId}-${i}`, memberId, extra));
const build = (members: AnalyticsMember[], rows: AnalyticsSeat[], minGames = 0, basis: "tier" | "peakTier" = "tier") =>
  buildAnalytics({ members, seats: rows, minGames, basis });

describe("tierBand", () => {
  it.each([
    ["MASTER_1000_PLUS", "DIAMOND_UP"],
    ["DIAMOND_4", "DIAMOND_UP"],
    ["EMERALD_1", "EMERALD"],
    ["PLATINUM_4", "PLATINUM"],
    ["GOLD_1", "GOLD_DOWN"],
    ["IRON", "GOLD_DOWN"],
    ["UNRANKED", "UNRANKED"],
  ] as const)("%s → %s", (tier, band) => expect(tierBand(tier)).toBe(band));
});

describe("minimum games", () => {
  const members = [member("a"), member("b"), member("idle", "GOLD_1", { previous: 8 })];
  const rows = [...seats("a", 3), ...seats("b", 2)];

  it("keeps everyone at 0, window-only members included", () => {
    const r = build(members, rows);
    expect(r.playerCount).toBe(2);
    expect(r.watch.map((w) => w.id)).toEqual(["idle"]);
  });
  it("drops members below N from every member section, but not from game counts", () => {
    const r = build(members, rows, 3);
    expect(r.playerCount).toBe(1);
    expect(r.watch).toEqual([]);
    expect(r.trend.buckets[0].total).toBe(3);
    expect(r.weekdays.reduce((a, b) => a + b, 0)).toBe(5);
  });
});

describe("28-day windows", () => {
  it("lists members at half or less of 5+ games, largest drop first", () => {
    const r = build(
      [
        member("four", "GOLD_1", { previous: 4, recent: 0 }),
        member("five", "GOLD_1", { previous: 5, recent: 2 }),
        member("half", "DIAMOND_1", { previous: 20, recent: 10 }),
        member("over", "DIAMOND_1", { previous: 20, recent: 11 }),
      ],
      [],
    );
    expect(r.watch.map((w) => w.id)).toEqual(["half", "five"]);
    expect(r.watch[0]).toMatchObject({ band: "DIAMOND_UP", winRate: null });
    expect(r.summary).toEqual({
      recentSeats: 23,
      previousSeats: 49,
      recentGoldShare: 2 / 23,
      previousGoldShare: 9 / 49,
      fewer: 4,
      watch: 2,
    });
  });
  it("has no share when nobody played", () => {
    expect(build([], []).summary).toMatchObject({ recentGoldShare: null, previousGoldShare: null });
  });
});

describe("trend", () => {
  it("is weekly up to 62 days, Monday first, with empty weeks kept", () => {
    // 2026-12-06 is a Sunday, 2026-12-21 a Monday.
    const r = build([member("a")], [seat("1", "a", { day: "2026-12-06" }), seat("2", "a", { day: "2026-12-21" })]);
    expect(r.trend.unit).toBe("week");
    expect(r.trend.buckets.map((b) => [b.key, b.total])).toEqual([
      ["2026-11-30", 1],
      ["2026-12-07", 0],
      ["2026-12-14", 0],
      ["2026-12-21", 1],
    ]);
  });
  it("switches to months at 63 days and crosses a year", () => {
    const at = (day: string) => build([member("a")], [seat("1", "a", { day: "2026-11-01" }), seat("2", "a", { day })]).trend;
    expect(at("2027-01-02").unit).toBe("week"); // 62 days
    expect(at("2027-01-03").unit).toBe("month"); // 63 days
    expect(at("2027-01-03").buckets.map((b) => [b.key, b.total])).toEqual([["2026-11", 1], ["2026-12", 0], ["2027-01", 1]]);
  });
  it("keeps its unit and rows when minimum games removes the edges", () => {
    const rows = [seat("1", "b", { day: "2026-09-02" }), ...seats("a", 2)];
    const r = build([member("a"), member("b")], rows, 2);
    expect(r.trend.unit).toBe("month");
    expect(r.trend.buckets.map((b) => b.total)).toEqual([0, 0, 0, 2]);
  });
  it("counts seats per band and distinct people", () => {
    const r = build([member("a"), member("d", "DIAMOND_1")], [...seats("a", 2), ...seats("d", 1)]);
    expect(r.trend.buckets[0]).toMatchObject({ total: 3, people: 2, bands: { GOLD_DOWN: 2, DIAMOND_UP: 1, EMERALD: 0 } });
  });
});

it("groups by peak tier when asked", () => {
  const r = build([member("a", "UNRANKED", { peakTier: "EMERALD_2" })], seats("a", 1), 0, "peakTier");
  expect(r.trend.buckets[0].bands.EMERALD).toBe(1);
  expect(r.tiers.find((t) => t.family === "EMERALD")?.members).toBe(1);
});

it("puts game counts in the right histogram bin", () => {
  const counts = [1, 9, 10, 19, 20, 29, 30, 49, 50, 99, 100];
  const r = build(
    counts.map((n) => member(`m${n}`)),
    counts.flatMap((n) => seats(`m${n}`, n)),
  );
  expect(r.histogram.map((b) => [b.label, b.total])).toEqual([
    ["1~9", 2], ["10~19", 2], ["20~29", 2], ["30~49", 2], ["50~99", 2], ["100+", 1],
  ]);
});

it("summarises each band with share, median and win rate", () => {
  const r = build(
    [member("a"), member("b"), member("d", "DIAMOND_1")],
    [...seats("a", 1, { win: false }), ...seats("b", 4), ...seats("d", 5)],
  );
  expect(r.bands.find((b) => b.band === "GOLD_DOWN")).toEqual({
    band: "GOLD_DOWN", members: 2, seats: 5, share: 0.5, medianGames: 2.5, winRate: 0.8, lowSample: true,
  });
  expect(r.bands.find((b) => b.band === "EMERALD")).toMatchObject({ members: 0, medianGames: null, winRate: null });
});

it("marks a win rate as low sample below 30", () => {
  const of = (n: number) => build([member("a")], seats("a", n)).bands.find((b) => b.band === "GOLD_DOWN")?.lowSample;
  expect([of(29), of(30)]).toEqual([true, false]);
});

it("counts each game once per weekday, Monday first", () => {
  const r = build([member("a"), member("b")], [
    seat("1", "a", { day: "2026-12-21" }), seat("1", "b", { day: "2026-12-21" }), seat("2", "a", { day: "2026-12-27" }),
  ]);
  expect(r.weekdays).toEqual([1, 0, 0, 0, 0, 0, 1]);
});

describe("team tier gap", () => {
  const side = (game: string, team: "BLUE" | "RED", tier: MemberTier, n: number, win: boolean) => ({
    members: Array.from({ length: n }, (_, i) => member(`${game}${team}${i}`, tier)),
    seats: Array.from({ length: n }, (_, i) => seat(game, `${game}${team}${i}`, { team, win })),
  });
  const run = (...sides: ReturnType<typeof side>[]) => build(sides.flatMap((s) => s.members), sides.flatMap((s) => s.seats)).tierGap;

  it("needs four known tiers on both teams", () => {
    expect(run(side("g", "BLUE", "GOLD_1", 4, true), side("g", "RED", "GOLD_2", 3, false))).toMatchObject({ counted: 0, skipped: 1 });
  });
  it("puts a gap of exactly 1 in 1~2 and credits the higher team", () => {
    const r = run(side("g", "BLUE", "GOLD_1", 4, false), side("g", "RED", "GOLD_2", 4, true));
    expect(r.bins.map((b) => [b.label, b.games, b.higherWinRate])).toEqual([
      ["0~1", 0, null], ["1~2", 1, 0], ["2~3", 0, null], ["3 이상", 0, null],
    ]);
  });
  it("does not lose a gap of exactly 1 to rounding", () => {
    // Score sums 82 and 77 over five players: 16.4 - 15.4.
    const mixed = (team: "BLUE" | "RED", tiers: MemberTier[], win: boolean) => ({
      members: tiers.map((t, i) => member(`${team}${i}`, t)),
      seats: tiers.map((_, i) => seat("g", `${team}${i}`, { team, win })),
    });
    const r = run(
      mixed("BLUE", ["EMERALD_4", "EMERALD_4", "PLATINUM_1", "PLATINUM_1", "PLATINUM_1"], true),
      mixed("RED", ["PLATINUM_1", "PLATINUM_1", "PLATINUM_2", "PLATINUM_2", "PLATINUM_2"], false),
    );
    expect(r.bins.map((b) => b.games)).toEqual([0, 1, 0, 0]);
  });
  it("leaves out an exact tie", () => {
    expect(run(side("g", "BLUE", "GOLD_1", 4, true), side("g", "RED", "GOLD_1", 4, false))).toMatchObject({ counted: 0, skipped: 1 });
  });
});

it("returns empty sections for a period without games", () => {
  const r = build([member("a", "GOLD_1", { previous: 6 })], []);
  expect(r.trend.buckets).toEqual([]);
  expect(r.playerCount).toBe(0);
  expect(r.watch).toHaveLength(1);
});
