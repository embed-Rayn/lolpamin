# Analytics Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin-only `/analytics` page that shows which tier bands play fewer internal games and which members to reach out to.

**Architecture:** The server reads mode and period from the URL and returns members plus one row per seat (`getAnalyticsData`). One pure function (`buildAnalytics` in `packages/core`) folds those into every section, and the browser re-runs it when the minimum games, tier basis or selected band changes.

**Tech Stack:** TypeScript, Next.js 14 App Router, Prisma/Postgres 16, Tailwind, vitest.

**Spec:** `docs/superpowers/specs/2026-12-28-analytics-design.md`

## Global Constraints

- Games: `cancelledAt = null`, `kind = INTERNAL`; hand-entered games count. No schema change.
- Season = `GameResult.createdAt` between resets; date range and windows = game days of `playedAt` (06:00 Seoul).
- Bands: 다이아 이상, 에메랄드, 플래티넘, 골드 이하, 언랭. Split by tier value, never by score.
- Fewer = recent < previous. Watch list = previous >= 5 and recent * 2 <= previous. Low sample < 30. Weekly trend when the span is <= 62 days.
- Colours are semantic tokens only; on every skin the highest band contrasts most with the surface.
- UI copy Korean, code and comments English. No member names in the repo. Never touch the TrueSkill branches.

## Review Focus

1. A new season with no games yet: cards and the watch list stay, other sections show the empty message (Tasks 1, 3).
2. Hostile or half-typed URL values (`season=99`, `from=2026-02-31`, `from > to`) fall back or swap, never crash (Task 2).
3. Changing the minimum games must not flip the trend between weeks and months (Task 1).
4. A `to` in the future must not produce an all-zero recent window (Task 2).
5. Switching mode or period keeps minimum games, tier basis and band (Task 3).

### Task 1: Core aggregation

**Files:** Create `packages/core/src/analytics.ts`, `packages/core/src/analytics.test.ts`; modify `packages/core/src/index.ts`.

**Produces:** `tierBand(tier)`, `ANALYTICS_BANDS`, `AnalyticsMember`, `AnalyticsSeat`, `buildAnalytics({ members, seats, basis: "tier" | "peakTier", minGames }): Analytics`.

- [ ] Write tests for: band edges, minimum games 0 and N, watch-list edges (4/5 games, exactly half), 62 and 63 days, empty weeks and months, histogram edges, win rates, tier gap with 3 and 4 known members and gap 0, empty period.
- [ ] Run `npx vitest run src/analytics.test.ts` in `packages/core`; expect a missing-module failure. Implement; expect PASS. Commit.

### Task 2: Query

**Files:** Create `apps/dashboard/lib/queries/analytics.ts`, `apps/dashboard/lib/queries/analytics.test.ts`.

**Produces:** `parseAnalyticsFilter(params): AnalyticsFilter`, `getAnalyticsData(prisma, filter, now): Promise<AnalyticsData>` with `members`, `seats`, `gameCount`, `seasons`, `season`, `windows`.

- [ ] Write DB tests for: cancelled/tournament/scrim excluded, season edge by `createdAt`, 06:00 day edge, past-season anchor, future `to`, other-mode counts, tombstones skipped, bad URL values.
- [ ] Run, see them fail, implement, see them pass. Commit.

### Task 3: Page

**Files:** Create `apps/dashboard/app/analytics/page.tsx`, `apps/dashboard/components/analytics/AnalyticsScreen.tsx`, `AnalyticsFilters.tsx`, `AnalyticsCharts.tsx`; modify `AppShell.tsx` (nav), `tailwind.config.ts`, `app/globals.css`, `CLAUDE.md`.

- [ ] Add the tier tokens for three skins, the page in the spec's order, the nav item after 회원 관리, and the docs.
- [ ] Run all tests, `tsc --noEmit` and `next build`. Open the page on the local data: the September and December shares match chapter 1 of the spec; check all three skins, keyboard focus and an empty season. Commit.

### Task 4: Review and ship

- [ ] Independent whole-branch review; fix real findings and re-run the checks.
- [ ] Push, open a PR, wait for CI, merge, follow the deploy and check the live page answers.
