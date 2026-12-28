# TrueSkill Season Rating Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace team-average Elo with a per-member two-team TrueSkill rating (tier-based start, no participation bonus) and show placement, resting, game-count and top-3 badges on the boards and in the bot.

**Architecture:** The math is one pure module in `packages/core` (`skill-rating.ts`), used by the save, the upload preview and the simulator. Each member stores μ (`mmr`, Int) and σ (Float) per mode, and each internal game stores both before/after so a cancel restores them. Rank status and badges are computed on read by a second pure module (`rank-status.ts`) shared by the dashboard and the bot.

**Tech Stack:** TypeScript, Prisma/Postgres 16, Next.js 14 App Router, discord.js, vitest.

**Spec:** `docs/superpowers/specs/2026-12-28-trueskill-season-design.md`

## Global Constraints

- Constants (exact): `BASE_RATING` 1200, `TIER_STEP` 10, `BASE_TIER_SCORE` 17, `START_SIGMA` 250, `BETA` 465, `TAU` 4, `TEAM_SIZE` 5, `GOLD_RATING` 1400, `PLACEMENT_GAMES` 10, `REST_DAYS` 14, game-count badges 100 and 50. They live in code only; no admin field edits them.
- Start rating uses `Member.tier` (산정티어), never `peakTier`. `UNRANKED` → 1200, checked before the score (`IRON` also scores 0 but starts at 1030).
- μ is stored as an integer (`Math.round` after each game), σ as a float. σ never changes with time.
- Outsiders and empty seats count as (1200, 250) and are never stored.
- Tournament and scrim games (`kind != INTERNAL`) never touch μ or σ and never count for placement, resting or badges.
- Rift and ARAM are independent everywhere, including the "0 games" rule.
- `mmrBefore`/`mmrAfter` of past games are never rewritten. The migrations do not touch existing `mmr` values.
- UI copy Korean; code, comments, commits English. Semantic colour tokens only, no hex. New DB test files keep the `DATABASE_URL_TEST` guard. Mutations take `prisma` first; multi-row writes run in one `$transaction`.
- No member names, DB copies or `.env` values in the repo.
- **Do not merge to `main` before the season switch (2027-01-05, after 23:59 KST).** A push to `main` queues the production deploy (`.github/workflows`, approval gate on the `production` environment). Do not run any production command.
- **Do not run a rating reset on the local dev database** before Task 2's check has passed: it holds this season's games.
- Commit messages end with the session's `Co-Authored-By` trailer.

## Review Focus

1. A game cancelled between the deploy and the reset has `sigmaBefore = null` → μ is restored, σ stays, no crash (Task 4).
2. A replay uploaded late with an old `playedAt` must not push a member back into 휴식; the newest `playedAt` counts, not the last one entered (Tasks 7, 8).
3. A recent tournament or cancelled game must not lift 휴식 or finish placement (Tasks 7, 8).
4. A member with rift games but no ARAM game has their 산정티어 edited → only the ARAM rating moves (Task 4).
5. One team consists of guests only, or a seated member vanished from the pool → the simulator shows its hint, not `NaN` or a crash (Task 6).

## File Structure

| File | Responsibility |
|---|---|
| `packages/core/src/skill-rating.ts` (new) | constants, start rating, one-game update, soft-reset midpoint |
| `packages/core/src/rank-status.ts` (new) | status, badges, unique ranks |
| `apps/dashboard/lib/mutations/seed-rating.ts` (new) | the "0 counted games → start rating" rule |
| `apps/dashboard/lib/draft/forecast.ts` (new) | per-person win/loss deltas for a lineup |
| `apps/dashboard/components/RankBadges.tsx` (new) | badge chips for table and card |
| `apps/dashboard/scripts/replay-season.ts` (new) | read-only check of the formula against real games |
| `apps/discord-bot/src/lib/get-standings.ts` (new) | bot's ranks and status |
| `packages/core/src/mmr.ts`, `MmrConfigPanel`, `mmr-config.ts`, `update-mmr-config.ts`, bot `get-member-rank.ts` | deleted |

Run DB test files for one workspace at a time (they share one database). `packages/core` tests can run alongside.

---

### Task 1: Rating math in core

**Files:**
- Create: `packages/core/src/skill-rating.ts`, `packages/core/src/skill-rating.test.ts`
- Modify: `packages/core/src/index.ts` (export it; keep `./mmr` until Task 9)

**Interfaces — Produces:**

```ts
export interface SkillRating { mmr: number; sigma: number }
export interface SkillGameInput { blue: SkillRating[]; red: SkillRating[]; winner: "BLUE" | "RED" }
export interface SkillGameResult { blue: SkillRating[]; red: SkillRating[]; expectedBlueWinRate: number }
export function startRating(tier: MemberTier): number
export function softResetRating(mmr: number, tier: MemberTier): number   // Math.round((mmr + startRating(tier)) / 2)
export function calculateSkillGame(input: SkillGameInput): SkillGameResult // ratings after the game, same order as the input
```

plus the rating constants from Global Constraints (`BASE_RATING` … `GOLD_RATING`). The placement, rest and badge constants belong to Task 7.

- [ ] **Step 1: Write the failing tests**

```ts
const team = (mmr: number, sigma: number, n = 5) => Array.from({ length: n }, () => ({ mmr, sigma }));

describe("startRating", () => {
  it.each([["IRON", 1030], ["GOLD_4", 1120], ["EMERALD_4", 1200], ["DIAMOND_4", 1240],
    ["MASTER_600_800", 1310], ["MASTER_1000_PLUS", 1330], ["UNRANKED", 1200]] as const)("%s → %i", (tier, r) =>
    expect(startRating(tier)).toBe(r));
});

it("softResetRating is the midpoint to the member's own start", () => {
  expect(softResetRating(1484, "DIAMOND_4")).toBe(1362);
  expect(softResetRating(1000, "UNRANKED")).toBe(1100);
});

describe("calculateSkillGame", () => {
  it("moves even newcomers by 30", () => {
    const r = calculateSkillGame({ blue: team(1200, 250), red: team(1200, 250), winner: "BLUE" });
    expect(r.blue.map((p) => p.mmr)).toEqual([1230, 1230, 1230, 1230, 1230]);
    expect(r.red.map((p) => p.mmr)).toEqual([1170, 1170, 1170, 1170, 1170]);
    expect(r.blue[0].sigma).toBeCloseTo(248.209, 2);
    expect(r.expectedBlueWinRate).toBeCloseTo(0.5, 5);
  });
  it("fills empty seats with outsiders", () => {
    const r = calculateSkillGame({ blue: team(1300, 100, 4), red: team(1300, 100, 5), winner: "BLUE" });
    expect(r.expectedBlueWinRate).toBeCloseTo(0.4738, 3);
    expect([r.blue[0].mmr, r.red[0].mmr]).toEqual([1306, 1294]);
    expect([r.blue.length, r.red.length]).toEqual([4, 5]);
  });
  it("pays an upset more than an expected win", () => {
    const fav = calculateSkillGame({ blue: team(1300, 150), red: team(1100, 150), winner: "BLUE" });
    const dog = calculateSkillGame({ blue: team(1300, 150), red: team(1100, 150), winner: "RED" });
    expect([fav.blue[0].mmr, fav.red[0].mmr]).toEqual([1306, 1094]);
    expect([dog.blue[0].mmr, dog.red[0].mmr]).toEqual([1282, 1118]);
    expect(fav.expectedBlueWinRate).toBeCloseTo(0.7412, 3);
    expect(dog.expectedBlueWinRate).toBeCloseTo(0.7412, 3);
  });
  it("moves an uncertain member more than settled teammates", () => {
    const blue = [{ mmr: 1200, sigma: 250 }, ...team(1200, 80, 4)];
    const r = calculateSkillGame({ blue, red: team(1200, 80), winner: "BLUE" });
    expect(r.blue.map((p) => p.mmr)).toEqual([1233, 1203, 1203, 1203, 1203]);
    expect(r.red[0].mmr).toBe(1197);
  });
  it("never lets sigma pass 250", () => {
    const r = calculateSkillGame({ blue: team(1200, 250), red: team(1200, 250), winner: "BLUE" });
    for (const p of [...r.blue, ...r.red]) expect(p.sigma).toBeLessThan(250);
  });
  it.each([5000, 100000])("stays finite for an upset over a gap of %i", (gap) => {
    const r = calculateSkillGame({ blue: team(0, 250), red: team(gap, 250), winner: "BLUE" });
    for (const p of [...r.blue, ...r.red]) {
      expect(Number.isFinite(p.mmr)).toBe(true);
      expect(p.sigma).toBeGreaterThan(0);
      expect(p.sigma).toBeLessThanOrEqual(250);
    }
  });
  it("rejects an empty team and a team over five", () => {
    expect(() => calculateSkillGame({ blue: [], red: team(1200, 250), winner: "BLUE" })).toThrow("at least one player");
    expect(() => calculateSkillGame({ blue: team(1200, 250, 6), red: team(1200, 250), winner: "BLUE" })).toThrow("at most 5 players");
  });
});
```

- [ ] **Step 2: Run** `npx vitest run src/skill-rating.test.ts` in `packages/core`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the six steps of spec chapter 4 in that order. Two choices the tests do not settle:
  - `Φ(t) = erfc(−t/√2)/2` with the Numerical Recipes Chebyshev `erfc` (relative error < 1.2e-7 everywhere), so `φ/Φ` stays accurate in the tail. For `t < −30` use `v = −t − 1/t`. Clamp `w` to `[0, 1]`.
  - `mmr` in the result is rounded, `sigma` is not.
- [ ] **Step 4: Run** the same command. Expected: PASS. Then `npm test --workspace=@lolpamin/core`: PASS.
- [ ] **Step 5: Commit** `feat(core): add two-team TrueSkill rating`

### Task 2: Check the formula against this season

**Files:**
- Create: `apps/dashboard/scripts/replay-season.ts`

**Interfaces — Consumes:** `calculateSkillGame`, `startRating`, `START_SIGMA`, `BASE_RATING`, `TEAM_SIZE` (Task 1); `getCountedGameFilter(prisma)`.

Read-only script, relative imports like `scripts/normalize-kakao-nicknames.ts`. For each mode it takes the counted games in `createdAt` order, starts every member at `startRating(member.tier)`/250 on first appearance and applies each game. A game counts as predicted when the team with the higher μ sum (empty seats at 1200) won; equal sums are left out. It prints one line per mode and **no names or ids**: `mode games members min max mean sd(population) within1sd% correct/compared`.

- [ ] **Step 1: Write the script.**
- [ ] **Step 2: Run** in `apps/dashboard`: `npx tsx --env-file=../../.env scripts/replay-season.ts`

Expected on the local copy of the production data (computed 2026-12-28 with these constants and integer rounding):

| mode | games | members | min | max | mean | sd | within 1 sd | correct |
|---|---|---|---|---|---|---|---|---|
| RIFT | 217 | 62 | 768 | 1479 | 1190.1 | 135.3 | 67.7% | 126/217 |
| ARAM | 120 | 50 | 786 | 1412 | 1196.2 | 134.2 | 70.0% | 69/120 |

min/max may differ by 1–2 points. Anything larger means the formula or the game order is wrong: stop and find out why. If the game counts differ, the local data changed since; report it instead of adjusting the table.

- [ ] **Step 3: Commit** `chore(dashboard): add read-only season replay check`

### Task 3: Store sigma; save and preview with the new math

**Files:**
- Modify: `packages/db/prisma/schema.prisma` (Member, GameParticipant)
- Create: `packages/db/prisma/migrations/20261228120000_member_rating_sigma/migration.sql`
- Modify: `apps/dashboard/lib/rating-field.ts`, `lib/mutations/save-game-result.ts`, `lib/replay-import/preview-mmr.ts`, `lib/replay-import/prepare-import.ts`, `components/ReplayImportForm.tsx:99-138`, the stale comment at `lib/mutations/save-replay-import.ts:91`
- Test: `lib/rating-field.test.ts`, `lib/mutations/save-game-result.test.ts`, `lib/mutations/save-replay-import.test.ts`, `lib/replay-import/preview-mmr.test.ts`, `lib/replay-import/prepare-import.test.ts`, `lib/queries/game-history.test.ts`, `lib/mutations/import-discord-members.test.ts`

**Interfaces:**
- Consumes: `calculateSkillGame`, `SkillRating`, `BASE_RATING`, `START_SIGMA`.
- Produces:
  - Schema: `Member.mmr`/`aramMmr` default 1200; `Member.mmrSigma`, `Member.aramMmrSigma` `Float @default(250)`; `GameParticipant.sigmaBefore`, `sigmaAfter` `Float?`.
  - `sigmaField(mode: GameMode): "mmrSigma" | "aramMmrSigma"` in `rating-field.ts`.
  - `previewReplayMmr({ assignments, ratingOf: (memberId: string) => SkillRating, winner })` — the `config` argument is gone; the return type is unchanged.
  - `PreparedReplayImport.members[]` gains `mmrSigma`, `aramMmrSigma`; `mmrConfig` is removed.

- [ ] **Step 1: Schema and migration.** SQL:

```sql
ALTER TABLE "Member" ALTER COLUMN "mmr" SET DEFAULT 1200,
ALTER COLUMN "aramMmr" SET DEFAULT 1200,
ADD COLUMN "mmrSigma" DOUBLE PRECISION NOT NULL DEFAULT 250,
ADD COLUMN "aramMmrSigma" DOUBLE PRECISION NOT NULL DEFAULT 250;
ALTER TABLE "GameParticipant" ADD COLUMN "sigmaBefore" DOUBLE PRECISION,
ADD COLUMN "sigmaAfter" DOUBLE PRECISION;
```

Apply with `prisma migrate deploy` (never `migrate dev`, which may offer to reset the local copy of the production data): once with `DATABASE_URL` set to the dev database, once with it set to the value of `DATABASE_URL_TEST`. Stop any running dev server, then `npm run generate --workspace=@lolpamin/db`. Check: `npx prisma migrate status --schema packages/db/prisma/schema.prisma` says the database is up to date, and `npx prisma migrate diff --from-schema-datasource packages/db/prisma/schema.prisma --to-schema-datamodel packages/db/prisma/schema.prisma --exit-code` exits 0 (both need `DATABASE_URL` in the environment; both databases showed no drift on 2026-12-28).

- [ ] **Step 2: Write the failing tests**

`save-game-result.test.ts` — replace "uses the saved MMR config…" with:

```ts
it("moves each member by their own sigma and stores it", async () => {
  // blue: one newcomer (σ 250) and four settled members (σ 80); red: five settled. All 1200, BLUE wins.
  // μ after: newcomer 1233, settled winners 1203, losers 1197.
  // newcomer's participant row: sigmaBefore 250, sigmaAfter ≈ 247.81; Member.mmrSigma equals sigmaAfter.
});
it("scores an ARAM game on the ARAM track only", …);      // aramMmr/aramMmrSigma move, mmr/mmrSigma do not
it("leaves sigma null and ratings alone for a tournament game", …); // sigmaBefore, sigmaAfter null; Member unchanged
```

`save-replay-import.test.ts`: `it("saves exactly what the preview showed")` — two members per side with different μ and σ; compare `previewReplayMmr` built from `prepareReplayImport(...).members` with the `updates` returned by `saveReplayImport`.

`preview-mmr.test.ts`: ratings become `{ a: {1000,250}, b: {1100,250}, c: {1200,250} }`; expected values come from `calculateSkillGame`; keep the "one team empty → `mmrAfter: null`" case.

`prepare-import.test.ts`: the last test expects `mmrSigma`/`aramMmrSigma` on the member and no `mmrConfig`.

`game-history.test.ts:85-98`: expected delta is `calculateSkillGame` for 1000/250 vs 1000/250 (±30).

Literals that change only because the default is now 1200: `import-discord-members.test.ts:42`, `save-replay-import.test.ts:54` (`aramMmr`), `save-game-result.test.ts:274` (`aramMmr`). Elo literals such as `1023` at `save-game-result.test.ts:252` and in the first test of that file become the new values (1000 vs 1000 → 1030/970).

- [ ] **Step 3: Run** `npx vitest run lib/mutations/save-game-result.test.ts lib/replay-import lib/mutations/save-replay-import.test.ts` in `apps/dashboard`. Expected: the new cases FAIL.
- [ ] **Step 4: Implement.** `saveGameResultTx` calls `calculateSkillGame` with `{ mmr: m[ratingField], sigma: m[sigmaField] }` per side and writes both columns in the same `member.update`. The unknown-member fallback in `ReplayImportForm` becomes `{ mmr: BASE_RATING, sigma: START_SIGMA }`; the tournament branch keeps showing the plain rating.
- [ ] **Step 5: Run** the Step 3 files plus `lib/queries/game-history.test.ts lib/mutations/import-discord-members.test.ts lib/rating-field.test.ts`, and `npx tsc --noEmit -p apps/dashboard` from the root. Expected: PASS, no type errors. (`cancel-game-result.test.ts` still passes.)
- [ ] **Step 6: Commit** `feat(rating): rate members individually with stored sigma`

### Task 4: Cancel, and the start rating of members with no games

**Files:**
- Create: `apps/dashboard/lib/mutations/seed-rating.ts`, `lib/mutations/seed-rating.test.ts`
- Modify: `lib/queries/counted-games.ts` (parameter type becomes `PrismaClient | Prisma.TransactionClient`), `lib/mutations/{cancel-game-result,update-member-tier,absorb-member,normalize-kakao-nicknames,release-member}.ts`
- Test: the matching `*.test.ts` files

**Interfaces:**
- Consumes: `startRating`, `START_SIGMA`, `ratingField`, `sigmaField`, `getCountedGameFilter`.
- Produces: `seedUnplayedRatings(tx: Prisma.TransactionClient, memberIds: string[], options?: { evenAfterSoftReset?: boolean }): Promise<void>`

Rule of the helper, per member and per mode: count the counted games (`getCountedGameFilter` + mode) of the member **and of the rows with `mergedIntoId = member.id`**. At 0, set μ to `startRating(member.tier)` and σ to 250; otherwise change nothing. Skip a member when the newest `RatingReset` is `SOFT` and `member.createdAt <= resetAt`, unless `evenAfterSoftReset`. Write only when a value differs, so re-running does not bump `updatedAt`.

- [ ] **Step 1: Write the failing tests**

`seed-rating.test.ts`:

```ts
it("puts a member with no counted game on the tier's start rating in both modes", …);  // DIAMOND_4, mmr 1000 → 1240/250, aram too
it("leaves a played mode alone and seeds the other", …);   // one rift game, GOLD_4: mmr unchanged, aramMmr 1120
it("counts games still held by an absorbed row", …);       // tombstone holds the only game → unchanged
it("ignores cancelled, tournament and pre-reset games", …);// only those exist → seeded
it("keeps the carried-over rating after a SOFT reset", …); // member older than the SOFT reset → unchanged; with evenAfterSoftReset → seeded
it("seeds a member created after the SOFT reset", …);
it("does not touch updatedAt when nothing changes", …);
```

`cancel-game-result.test.ts` (add):

```ts
it("restores μ and σ of a member who still has a game", …); // two games; cancel the 2nd → both equal the values after the 1st
it("restarts a member left with no game from the tier as it is now", …); // play, updateMemberTier(DIAMOND_4), cancel → 1240/250
it("keeps sigma when the game has none recorded", …);  // set sigmaBefore null on a 2nd game, cancel → mmr restored, mmrSigma unchanged
it("leaves the other mode's sigma alone", …);
```

`update-member-tier.test.ts` (add): 0 games → rating follows the tier; one rift game → `mmr` stays while `aramMmr` follows; unknown id still rejects.

`absorb-member.test.ts` and `normalize-kakao-nicknames.test.ts` (add): an UNRANKED survivor with 0 games that inherits DIAMOND_4 gets 1240/250; a survivor with a game keeps μ and σ.

`release-member.test.ts` (add): a row absorbed before a HARD reset (mmr 1400, tier GOLD_4) comes back at 1120/250; same after a SOFT reset; the survivor, left with 0 games, gets its own start rating.

- [ ] **Step 2: Run** `npx vitest run lib/mutations/seed-rating.test.ts lib/mutations/cancel-game-result.test.ts lib/mutations/update-member-tier.test.ts lib/mutations/absorb-member.test.ts lib/mutations/release-member.test.ts lib/mutations/normalize-kakao-nicknames.test.ts` in `apps/dashboard`. Expected: the new cases FAIL.
- [ ] **Step 3: Implement.** Call sites, always inside the existing transaction and after the other writes:
  - `cancelGameResult` (internal branch only): restore `mmrBefore`, and `sigmaBefore` when not null; after marking the game cancelled call the helper for its participants.
  - `updateMemberTier`: wrap in `$transaction`, update the tier, then call the helper.
  - `absorbMember`: survivor. `normalizeKakaoNicknames`: survivor, only for groups that had losers.
  - `releaseMember`: both rows, with `evenAfterSoftReset: true`.
- [ ] **Step 4: Fix old expectations.** In `cancel-game-result.test.ts`, a member whose only game is cancelled now lands on 1200 instead of the fixture's 1000 or 1500; use 1200 in those fixtures and assertions. Tournament-game cancels keep 1234/1111. Survivor fixtures with 1200 in the merge tests already match.
- [ ] **Step 5: Run** the Step 2 command and the type check. Expected: PASS.
- [ ] **Step 6: Commit** `feat(rating): restore sigma on cancel and seed unplayed members by tier`

### Task 5: Season reset

**Files:**
- Modify: `apps/dashboard/lib/mutations/reset-ratings.ts`, `components/RatingResetPanel.tsx`, `app/admins/page.tsx`
- Test: `lib/mutations/reset-ratings.test.ts`

**Interfaces:**
- Consumes: `startRating`, `softResetRating`, `START_SIGMA`.
- Produces: `RatingResetPanel({ unrankedCount }: { unrankedCount: number })`. `resetAllRatings` keeps its signature.

- [ ] **Step 1: Write the failing tests**

```ts
it("HARD puts each member on their own start rating with full sigma", …);
  // DIAMOND_4 (1757, σ 90) → 1240/250; UNRANKED → 1200/250; both modes
it("SOFT moves each member halfway to their own start rating", …);
  // DIAMOND_4 1484 → 1362, σ 250; aramMmr 1000 → 1120
```

Existing cases: UNRANKED fixtures now end at 1200 (HARD) and at the midpoint to 1200 (SOFT: 1300 → 1250, 800 → 1000, ARAM 1400 → 1300; "nothing changes" uses 1200). Tombstones stay untouched, σ included.

- [ ] **Step 2: Run** `npx vitest run lib/mutations/reset-ratings.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both kinds per member inside the transaction, with `{ timeout: 20000 }` as in `absorbMember`. `app/admins/page.tsx` counts `{ mergedIntoId: null, tier: "UNRANKED" }` and passes it. Copy:
  - SOFT description: `회원마다 MMR을 지금 점수와 산정티어 시작 점수의 중간으로 옮기고, 판/승/패를 0/0/0으로 되돌립니다.`
  - HARD description: `회원마다 MMR을 산정티어 시작 점수(1200 기준)로 되돌리고, 판/승/패를 0/0/0으로 되돌립니다. 지금까지의 순위도 사라집니다.`
  - First confirm of both: the title line, the MMR sentence of its description, `산정티어가 언랭인 활성 회원 N명은 1200점에서 시작합니다.`, `판/승/패는 모두 0/0/0에서 다시 시작합니다.`, `되돌릴 수 없습니다.` For SOFT the 언랭 line reads `산정티어가 언랭인 활성 회원 N명은 1200점을 시작 점수로 봅니다.`
- [ ] **Step 4: Run** the test and the type check. Expected: PASS.
- [ ] **Step 5: Commit** `feat(admins): reset ratings to each member's tier start`

### Task 6: Team builder forecast

**Files:**
- Create: `apps/dashboard/lib/draft/forecast.ts`, `lib/draft/forecast.test.ts`
- Modify: `lib/queries/linked-members.ts`, `lib/queries/draft-pool.ts`, `lib/draft/candidates.ts`, `components/MmrSimulator.tsx`, `components/draft/DraftBoard.tsx`, `app/matches/page.tsx`
- Test: also `lib/draft/candidates.test.ts`, `lib/queries/draft-pool.test.ts`, `lib/team-builder/lineup.test.ts` (fixtures gain the new field)

**Interfaces:**
- Consumes: `calculateSkillGame`, `BASE_RATING`.
- Produces:
  - `LinkedMemberOption.mmrSigma: number`, `DraftPoolMember.mmrSigma: number`, `Candidate.sigma: number | null` (null for a guest). `GUEST_DEFAULT_MMR = BASE_RATING`.
  - `forecastLineup(blue: Candidate[], red: Candidate[]): LineupForecast | null` with

```ts
export interface LineupForecast {
  expectedBlueWinRate: number;
  rows: Array<{ key: string; name: string; side: DraftSide; onWin: number; onLoss: number }>; // blue first, members only
}
```

  - `seatedCandidates(state: DraftState, side: DraftSide, byKey: Map<string, Candidate>): Candidate[]` in `candidates.ts`, taken out of `teamAverage`, which now uses it.
  - `MmrSimulator({ blue, red }: { blue: Candidate[]; red: Candidate[] })`; `DraftBoard({ pool })`.

- [ ] **Step 1: Write the failing tests**

```ts
it("gives each member the change the save would store", …);  // 1240 vs 1120, σ 250: blue +28/−32, red +32/−28; check against calculateSkillGame
it("treats a guest as an outsider whatever MMR was typed", …); // adding a guest with mmr 2000 changes nothing and adds no row
it("is null until both teams seat a member", …);              // empty team; guests-only team
it("drops a seat whose member left the pool", …);             // seatedCandidates skips an unknown key
```

- [ ] **Step 2: Run** `npx vitest run lib/draft lib/team-builder lib/queries/draft-pool.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Pass only the members to `calculateSkillGame`; it fills guests' and empty seats itself. The panel shows the win chance line (`블루 52.9% · 레드 47.1%`) and one row per member with columns `이기면` and `지면`, using the existing team-colour and delta-colour styles. The rating inputs and the Elo formula box go away. Copy:
  - title `예상 점수 변화`, subtitle `이겼을 때와 졌을 때 각자의 MMR이 얼마나 움직이는지 보여줍니다. 판을 많이 뛴 회원일수록 적게 움직입니다.`
  - note `게스트와 빈 자리는 적어 둔 MMR과 상관없이 1200점으로 계산합니다.`
  - empty state `두 팀에 회원이 한 명 이상씩 있으면 예상 점수 변화가 나옵니다.`
- [ ] **Step 4: Run** the Step 2 command and the type check. Expected: PASS.
- [ ] **Step 5: Check in the browser** (`npm run dev --workspace=dashboard`, `/matches`): empty state, two captains, a guest captain, a full 5v5. No horizontal scroll, no `NaN`.
- [ ] **Step 6: Commit** `feat(draft): forecast rating changes per member`

### Task 7: Status, badges and ranks on the boards

**Files:**
- Create: `packages/core/src/rank-status.ts`, `packages/core/src/rank-status.test.ts`, `apps/dashboard/components/RankBadges.tsx`
- Modify: `packages/core/src/index.ts`, `apps/dashboard/lib/queries/members.ts`, `components/{MemberTable,MemberCard,MemberInfoTable,MemberInfoCard}.tsx`
- Test: `apps/dashboard/lib/queries/members.test.ts`

**Interfaces — Produces:**

```ts
export const PLACEMENT_GAMES = 10;
export const REST_DAYS = 14;
export type RankStatus = "UNPLAYED" | "PLACEMENT" | "RESTING" | "RANKED";
export function rankStatus(playedCount: number, lastPlayedAt: Date | null, now: Date): RankStatus
export interface RankBadge { kind: "PLACEMENT" | "GAMES" | "RESTING"; label: string }
export function rankBadges(status: RankStatus, playedCount: number): RankBadge[]
/** Unique ranks 1..n over RANKED members only: mmr descending, ties by id. */
export function assignRanks(members: Array<{ id: string; mmr: number; status: RankStatus }>): Map<string, number>
```

`MemberRow` gains `rankStatus: RankStatus`. Name the React component `RankBadges` (the medal image component in `MemberCard.tsx` is already `RankBadge`).

- [ ] **Step 1: Write the failing core tests**

```ts
const now = new Date("2027-02-01T12:00:00Z");
const ago = (days: number, ms = 0) => new Date(now.getTime() - days * 86_400_000 + ms);

it.each([[0, null, "UNPLAYED"], [1, ago(0), "PLACEMENT"], [9, ago(30), "PLACEMENT"], [10, ago(0), "RANKED"],
  [10, ago(13), "RANKED"], [10, ago(14, 1), "RANKED"], [10, ago(14), "RESTING"]] as const)(…rankStatus…);
it.each([["PLACEMENT", 3, ["배치 3/10"]], ["RANKED", 49, []], ["RANKED", 50, ["50판"]], ["RANKED", 99, ["50판"]],
  ["RANKED", 100, ["100판"]], ["RESTING", 61, ["50판", "휴식"]], ["RESTING", 12, ["휴식"]], ["UNPLAYED", 0, []]] as const)(…labels…);
it("ranks only RANKED members and never repeats a number", () => {
  const ranks = assignRanks([
    { id: "b", mmr: 1300, status: "RANKED" }, { id: "a", mmr: 1300, status: "RANKED" },
    { id: "c", mmr: 1500, status: "PLACEMENT" }, { id: "d", mmr: 1400, status: "RESTING" }]);
  expect([...ranks]).toEqual([["a", 1], ["b", 2]]);
});
```

- [ ] **Step 2: Write the failing board tests** in `members.test.ts`. Extend `playGame` with an options argument for `playedAt` and `kind`. Shared fixture for this task and Task 8, called **STANDINGS**: A and B tied at 1300 with 10 games each, 4 of A's 10 still held by an absorbed row; C 1500 with 9 games; D 1400 with 10 games, the newest 20 days ago; E 0 games.

```ts
it("ranks only members past placement who played lately", …); // STANDINGS → A/B get 1 and 2 by id, C, D, E null; statuses PLACEMENT, RESTING, UNPLAYED
it("keeps unranked members in rating order", …);              // sorted by mmr: C, D, then A/B, then E
it("uses the newest playedAt, not the last game entered", …); // D-like member: game played today entered first, one from 20 days ago entered after → RANKED
it("ignores tournament and cancelled games for status", …);   // D plus a tournament game and a cancelled game today → still RESTING, count 10
```

Rewrite the old "ranks played members…" case with members past placement.

- [ ] **Step 3: Run** both files. Expected: FAIL.
- [ ] **Step 4: Implement.** `tallyRecords` also selects `playedAt` and keeps each member's maximum. `getMemberListData` takes ranks from `assignRanks` over all members before filtering; the sort functions stay as they are.
- [ ] **Step 5: UI.** Chips sit under the name in the table (the columns have no spare width) and beside it on the phone card; nothing renders when the list is empty. Tokens: `GAMES` accent, `PLACEMENT` muted, `RESTING` orange. `1600` becomes `GOLD_RATING` in all four components.
- [ ] **Step 6: Run** core tests, `lib/queries/members.test.ts` and the type check. Expected: PASS. Then look at `/rift` and `/aram` at 1440 px and 375 px in all three skins: no clipped names or chips, and medals still on ranks 1–3.
- [ ] **Step 7: Commit** `feat(boards): add placement, resting and game-count badges`

### Task 8: Discord bot

**Files:**
- Create: `apps/discord-bot/src/lib/get-standings.ts`, `get-standings.test.ts`
- Modify: `src/lib/get-leaderboard.ts`, `src/lib/get-game-count.ts`, `src/commands/{mmr,leaderboard,ranking-aram}.ts`, the tests of the two libs
- Delete: `src/lib/get-member-rank.ts`, `src/lib/get-member-rank.test.ts`

**Interfaces:**
- Consumes: `rankStatus`, `assignRanks`, `RankStatus`, `PLACEMENT_GAMES` from core.
- Produces:

```ts
export interface Standing { memberId: string; name: string; mmr: number; playedCount: number; status: RankStatus; rank: number | null }
export function getStandings(prisma: PrismaClient, mode: GameMode, now?: Date): Promise<Standing[]> // active members, mmr desc then id
export function standingLabel(s: Pick<Standing, "status" | "playedCount" | "rank">): string
export function getLeaderboard(prisma: PrismaClient, limit: number, mode?: GameMode): Promise<LeaderboardEntry[]> // RANKED only
```

- [ ] **Step 1: Write the failing tests.** `get-standings.test.ts` builds the STANDINGS fixture of Task 7 with the same literal expectations (that is what keeps bot and board in step), plus the late-upload and the tournament/cancelled cases, plus a member with 10 rift games and no ARAM game (`UNPLAYED` for `"ARAM"`). Labels: `전체 3위`, `배치 중 3/10`, `휴식 중`, `아직 경기 없음`.
  `get-leaderboard.test.ts`: existing fixtures need 10 recent games; the tie case now expects ranks `[1, 2, 3]`; nobody ranked → `[]`.
  `get-game-count.test.ts` (add): a game held by an absorbed row counts for the survivor. The count still covers both modes.
- [ ] **Step 2: Run** `npm run test --workspace=discord-bot`. Expected: FAIL.
- [ ] **Step 3: Implement.** `/mmr` prints `` `**${name}** 님의 MMR: **${mmr}** (${label})\n칼바람 MMR: **${aramMmr}** (${aramLabel})` ``. Both ranking commands reply, when empty: `지금 순위에 오른 회원이 없습니다. 배치 10판을 마치고 최근 14일 안에 뛰면 올라갑니다.` `/전적` keeps its text. No command name or description changes, so `deploy-commands` is not needed.
- [ ] **Step 4: Run** the Step 2 command and `npx tsc --noEmit -p apps/discord-bot`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(bot): rank members by the boards' rules`

### Task 9: Remove Elo, update the docs, check everything

**Files:**
- Delete: `packages/core/src/mmr.ts`, `mmr.test.ts`; `apps/dashboard/components/MmrConfigPanel.tsx`; `lib/queries/mmr-config.ts`, `mmr-config.test.ts`; `lib/mutations/update-mmr-config.ts`, `update-mmr-config.test.ts`
- Modify: `packages/core/src/index.ts`, `packages/db/prisma/schema.prisma` (drop `MmrSetting`), `packages/db/src/test-utils.ts`, `apps/dashboard/app/admins/{actions.ts,page.tsx}`, comments naming 1000 as the default (`displayed-rating.ts`, `lib/queries/members.ts:89,126`, `components/team-builder/LineupBoard.tsx:171`), `CLAUDE.md`
- Create: `packages/db/prisma/migrations/20261228130000_drop_mmr_setting/migration.sql` with `DROP TABLE "MmrSetting";`

- [ ] **Step 1: Delete and unwire.** `/admins` page description becomes `계정, 스킨, 시즌 리셋`. Apply the migration as in Task 3 Step 1 (dev and test databases, then generate).
- [ ] **Step 2: Check nothing is left:** `git grep -nE "MmrConfig|mmrSetting|MmrSetting|calculateTeamMmrChange|SOFT_RESET|applyHardReset|applySoftReset|WIN_POINT|getMemberRank" -- apps packages ':!*.sql'` prints nothing.
- [ ] **Step 3: `CLAUDE.md`.** Rewrite the paragraphs on: the MMR formula (per-member TrueSkill, constants, outsider filling, no bonus, 1200 near the average), stored 1000 → tier start and the seeding rule with its SOFT exception, the two resets, the boards' ranks/status/badges and `GOLD_RATING`, the bot's ranks (same rules, tombstones counted), `/admins` without the K panel, the `/matches` forecast, and `산정티어` now setting the start rating (it "feeds" more than `/team-builder`).
- [ ] **Step 4: Full check.** In parallel: `npm test --workspace=@lolpamin/core`, `npx tsc --noEmit -p apps/dashboard`, `npx tsc --noEmit -p apps/discord-bot`. Then one after another (shared database): `npm run test --workspace=dashboard`, `npm run test --workspace=discord-bot`. Then `npm run build --workspace=dashboard` and `npm run build --workspace=draw-offline` with no dev server running. Expected: all pass.
- [ ] **Step 5: Rehearse the switch on the local database.** Run `replay-season.ts` again (same table as Task 2). Take a `pg_dump` of the local database into `data/db-backups/`, press 하드 리셋 on `/admins`, and check `/rift`: every row shows 0 and no rank. Check with SQL that stored `mmr` follows the tier table and every σ is 250. Restore the dump afterwards.
- [ ] **Step 6: Commit** `refactor(rating): remove the Elo formula and its settings`

---

## Season switch (operators, not a coding task)

**When: after 2027-01-05 23:59 KST** (set by the user). Deploy and HARD reset happen together at that point. Needs the user's go-ahead for each production step.

Steps 1 and 2 are done before that evening. The season is split by the time a game is entered, not played: if the games of the night of 5 January run past midnight, wait until the last one is uploaded, then start step 3. The reset must be done before the first game of the next evening is uploaded.

1. Operators confirm `TIER_STEP` (10) and `START_SIGMA` (250). If either changes: edit the constant, the vectors in Task 1 and the table in Task 2.
2. Fill in 산정티어 for the members still on 언랭, and upload every game of the old season.
3. Back up the production database.
4. Merge to `main` and approve the deploy. The merge can happen earlier on 5 January so that only the approval is left, but nothing else may be deployed from `main` in between. Dashboard and bot ship together; the dashboard applies both migrations on start.
5. Right after the deploy, press 하드 리셋 on `/admins`. No uploads between steps 4 and 5.
6. Files deleted in git stay on the server (`git archive` only overwrites). They are unused; remove them by hand when convenient.

To undo: restore the backup and deploy the previous commit. The reset itself cannot be undone.
