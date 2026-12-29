# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Management system for a Korean LoL (League of Legends) friend group. Tracks an internal MMR rating per member and detects members who have gone inactive in the group's KakaoTalk open chatroom. Design spec: `docs/superpowers/specs/2026-08-23-discord-kakao-integration-design.md` (Korean).

npm-workspaces monorepo, one shared Postgres:

- `apps/dashboard` — Next.js 14 App Router admin UI. Read-only member roster (`/member-info`), operator roster editor (`/member-admin`), account linking, captain team draft, inactivity report, 대회 league page (`/tournament`), KakaoTalk export upload, admin login and admin management. Writes are gated on an admin session; reads are public. Logging in returns to the page that sent you (`?next=`, accepted only as an on-site path by `safeNextPath`; operator pages redirect with `loginPathFor`); logging out lands on home.
- `apps/discord-bot` — discord.js read-only slash commands: `/mmr` (본인 MMR·칼바람 MMR과 각 순위, 순위권이 아니면 배치·휴식 상태), `/랭킹` (순위권 회원의 MMR TOP 10), `/ranking-aram` (순위권 회원의 칼바람 MMR TOP 10), `/전적` (지정한 디스코드 유저의 MMR과 내전 횟수), `/사이트` (사이트 주소 안내, 유일하게 DB를 보지 않는 명령어). A new command must be added in three places — its own file under `src/commands/`, the `commands` collection in `src/index.ts`, and `commandPayloads` in `src/deploy-commands.ts` — and only takes effect after `npm run deploy-commands --workspace=discord-bot`.
- `apps/draw-offline` — offline build of `/draw/plinko` and `/draw/cannon` (Vite). It renders the dashboard's own `components/draw/*` through an `@` → `../dashboard` alias, so edits there carry over on rebuild. No DB: the roster is names typed on its 회원 명단 tab (localStorage `lolpamin.offline.members.v1`, .txt/.json import/export). `npm run build --workspace=draw-offline` writes `dist/index.html` (JS/CSS inlined, opens from `file://`) plus `dist/bgm/` copied from `dashboard/public/bgm` — the track list is fixed at build time, since a `file://` page cannot list a directory. Ship the whole `dist/` folder.
- `packages/db` — Prisma schema + a single shared `prisma` client singleton.
- `packages/core` — pure domain functions (MMR, inactivity, display name, nickname parsing and normalisation, account-match scoring). No I/O, fully unit-tested.

Workspace packages are consumed as TypeScript source (`main`/`types` point at `src/index.ts`); Next transpiles them via `transpilePackages`. There is no build step for `packages/*`.

A third app, `apps/kakao-bot`, was deleted (commit `7bab687`): the unofficial `node-kakao` library no longer authenticates against KakaoTalk servers. Manual `.txt` export upload replaced it. See `docs/superpowers/reports/2026-08-25-kakao-bot-completion.md`.

## Commands

```bash
cp .env.example .env                              # fill in values first — compose reads POSTGRES_PASSWORD from it
docker compose up -d                              # Postgres 16, published on host port 5434
docker compose exec postgres createdb -U lolpamin lolpamin_test   # once, for the integration tests

npm install
npm run generate --workspace=@lolpamin/db         # prisma generate (after schema edits)
npm run migrate  --workspace=@lolpamin/db         # prisma migrate dev
npm run seed     --workspace=@lolpamin/db

npm test                                          # all workspaces
npm run test --workspace=dashboard                # one workspace
npx vitest run lib/kakao-import/parse-export.test.ts   # single file (cwd = the workspace)
npx vitest run -t "handles a tie"                 # single test by name

npm run dev --workspace=dashboard                 # http://localhost:3000
npm run dev --workspace=discord-bot
npm run deploy-commands --workspace=discord-bot   # register slash commands with the guild
```

There is no lint step configured.

## Testing

Two tiers, both vitest:

- `packages/core` — pure unit tests, no DB.
- `apps/*` — integration tests hit a **real Postgres test database** (`DATABASE_URL_TEST`) and call `resetDatabase()` in `beforeEach`. Create that DB before running them.

Every DB test file starts with a guard that throws if `DATABASE_URL_TEST` is unset — without it Prisma silently falls back to `DATABASE_URL` and `resetDatabase()` wipes the dev data. Keep that guard when adding test files.

`apps/dashboard/vitest.config.ts` sets `fileParallelism: false` because all integration files share one database and their resets would race. Do not turn it back on.

All three env consumers read the single repo-root `.env`: the bots via `--env-file=../../.env`, the dashboard via `process.loadEnvFile()` in `next.config.js`, and vitest via the same call in each `vitest.config.ts`. Nothing loads it implicitly — a new entry point needs its own load.

## Domain model and its non-obvious rules

`Member` is one human, with a Discord side and a KakaoTalk side that arrive independently. A row holding only one side is a "반쪽(half) 회원". Linking is **reversible**: `absorbMember()` points the Kakao-side row at the survivor via `mergedIntoId` instead of deleting it, leaving a tombstone that keeps its own `kakaoNickname` so future imports still match on the raw string; `releaseMember()` undoes it. Queries therefore filter on `mergedIntoId: null` and treat a survivor whose tombstone holds a nickname as linked. `realName`/`age` are parsed out of the `이름/나이/닉네임태그` nickname format by `parseKakaoNickname`, best-effort only.

디스코드 회원 가져오기(`importDiscordMembers`, `/link-accounts`)는 길드 목록을 끝 페이지까지 읽고, 목록에 없는
`discordUserId`(강퇴·탈퇴)를 정리한다 — 그 밖에 아무것도 없는 디코 반쪽 행은 지우고, 경기·멘션·라이엇 계정·묘비·손으로
적은 값이 하나라도 있는 행은 디코 칸만 비운다(회원 삭제는 `/member-admin`의 관리 버튼으로만). 받은 목록에 사람이 0명이면
깨진 응답으로 보고 아무것도 정리하지 않는다.

MMR is a per-member two-team TrueSkill (`packages/core/src/skill-rating.ts`), the same formula for 협곡 and 칼바람 on two
independent tracks. Each track stores a rating (`Member.mmr`/`aramMmr`, whole numbers) and how unsure it still is, σ
(`mmrSigma`/`aramMmrSigma`, floats). σ starts at 250 (`START_SIGMA`) and shrinks as games come in, so a newcomer moves a lot and
a regular a little: +30/−30 when all ten are new, and in the replay of the 2026-09-30 season's 협곡 games an average swing of 29
over a member's first five games and 13 from the 81st on. Teammates therefore get different deltas.
Only games move σ, never time: coming back from a break does not make a rating jumpy again. There is no bonus for
showing up; playing a lot is rewarded with badges instead, which keeps 1200 (`BASE_RATING`) near the group's average all
season. A side recorded with fewer than five members is filled up with outsiders at 1200/σ 250 (`TEAM_SIZE`), in the
arithmetic only, otherwise a 4-member side would read as far weaker than it was; an empty side or more than five throws. The
constants (`TIER_STEP` 10, `BETA` 465, `TAU` 4 and the ones above) live in code and have no `/admins` panel, because changing
one mid-season makes the ratings before and after it incomparable. The save (`saveGameResultTx`), the upload preview
(`previewReplayMmr`) and the `/matches` forecast all call `calculateSkillGame`, so they cannot disagree. Games from before the
switch keep their Elo-era `mmrBefore`/`mmrAfter` and have null `sigmaBefore`/`sigmaAfter`.
`apps/dashboard/scripts/replay-season.ts` replays the season's counted games through the formula to check the constants
against real results; it is read-only and prints aggregates only, never names.

A member starts at `startRating(tier)`: 1200 plus 10 per tier step above 에메랄드 4 (`BASE_TIER_SCORE` 17), so 골드 4 is 1120 and
마스터 1000LP+ is 1330. It reads 산정티어 (`Member.tier`), never 최고티어, and 언랭 starts at 1200, not at 아이언's 1030, although
both score 0: an unranked member is unknown, not weak. As long as a member has no counted game in a mode, that mode's rating
is **kept equal** to the start rating of the current tier, σ 250 (`seedUnplayedRatings`). The writes that can
change a tier or bring a mode back to 0 games call it at the end of their own transaction: a tier edit, both merges
(`absorbMember`, `normalizeKakaoNicknames`), `releaseMember` and `cancelGameResult`. A reset, which also takes everyone to 0
games, does not call it: it writes every active member's ratings itself (below). Every transaction that writes a rating
(those, the reset and both saves) calls `lockRatings` as its first statement, one advisory lock that runs them one at a
time, because each reads ratings and then writes absolute values; a new rating write must do the same.
One counted game, a tombstone's included, and a tier edit no
longer moves that mode. **Linking keeps an earned rating**, again per mode: before the rows are moved, a survivor with no
counted game (its tombstones included) takes the rating and σ of the absorbed row that has some, the one with the most
counted games if there are several, ties by id (`inheritPlayedRatings`). A survivor with a counted game keeps its own, and
with no game on either side the seeding above decides. The tombstone keeps its values, so a release gives them back and
re-seeds a survivor left with 0 games. The exception: after a **soft** reset, members who already existed keep their rating at 0 games,
because it was carried over from last season. A release ignores that exception, since a reset skips tombstones and theirs is
a stale rating, not a carried-over one.

The two dashboards (`/rift`, `/aram`) show **0** for a member whose counted game
count in that mode is 0, whatever `Member.mmr`/`aramMmr` holds (`displayedRating`
in `packages/core`). The stored rating is untouched and still seeds the first game;
the board just refuses to list an untouched start rating above someone who lost. Because
the shown value diverges from the column, the MMR sort happens in JS after the
query (`sortByDisplayedMmr`), not in `orderBy`. The board's only filters are
전체 / 유저만 (counted games > 0) / 언랭만 (0); link state and inactivity live on
their own pages. The Discord bot still shows stored ratings. `/members` is a
permanent redirect to `/rift`. The two boards are read-only and lay out differently (`MemberTable`'s
`mode`): `/rift` shows 주라인·부라인 (editable in place by admins through `MemberLaneCell`) and 최고티어 (`peakTier`, sortable), `/aram` drops
tier altogether and shows the top 10 champions with their summed mastery points (`/rift` the top 5, `/matches` candidates the top 7, `/member-admin` the top 3, all through the same strip; points read 999 / 73k / 1.2M)
(`MasteryChampionStrip`, `formatMasteryPoints`). Neither shows the Discord name or
deletes members — 관리 (`DeleteMemberButton`) lives on `/member-admin`. `/member-info` shows the same displayed rating
per mode beside each 판 column, and its 평균 MMR cards average the **stored**
rating over members with counted games in that mode (`getMemberInfoSummary`),
so an untouched start rating neither drags the mean nor shows up as 0 in it. Both boards and
`/member-info` colour a rating gold from `GOLD_RATING` (1400) up.

A **rank number** is not simply the row's position. `rankStatus` (`packages/core/src/rank-status.ts`) reads one mode's counted
games: 0 is `UNPLAYED`, 1–9 `PLACEMENT`, 10+ `RANKED`, or `RESTING` once the last one is 14 days old. Only `RANKED` members
are numbered (`assignRanks`: unique ranks, ties split by id); the rest keep their place in the MMR order with a `-`.
Placement stops a high-tier member from topping the board on a start rating and one game; resting stops anyone from
holding a rank by not playing. The rating itself never decays, and one game brings the rank back. Resting goes by that
mode's latest `playedAt`, not `lastActiveAt`, which chat activity also moves. `RankBadges` shows the status beside the name on
`/rift` and `/aram`: `배치 3/10`, `휴식`, and `50판` or `100판` (only the higher); ranks 1–3 keep their medals. Everything is computed on
read and nothing is stored, so right after a reset nobody has a rank, by design. The bot follows the same rules
(`apps/discord-bot/src/lib/get-standings.ts`, restated because it cannot import the dashboard's lib): both count the games still
sitting on a member's tombstones, `/랭킹` and `/ranking-aram` list `RANKED` members only, and `/mmr` prints the status when there is
no rank. A rule changed in one place must be changed in the other.

`/member-info` is read-only for everyone, admins included. Every member edit lives on
`/member-admin` (operator, desktop-only; `/members` stays the `/rift` redirect because
browsers cache a 308): 이름, 나이, 최고/산정티어, 주/부라인, 라이엇 계정, 최근 활동 날짜,
비고, plus `RiotAutoRefreshNotice`, which reports the three Riot batches (PUUID → Riot ID and
peak tier weekly, champion masteries twice a week). They have **no manual button**: an hourly
tick started from `instrumentation.ts` (production only, `lib/riot-auto-refresh/`) runs each
batch whose interval has elapsed since its `SiteSetting.*RefreshedAt`, Riot IDs first.
Registering an account by 이름#태그 on `/member-admin` immediately runs masteries and peak tier
for that member alone (`memberId` option: no interval check, no timestamp). 나이 is
`Member.age` (the two-digit birth year imports read from the nickname) when set, else the
nickname's (`fullBirthYear`) — both pages use that rule. 모스트 is `topMasteries` over every
`ChampionMastery` row of the member's accounts, summed at read time.

`/member-info`의 주라인·부라인 헤더만 정렬 링크가 아니라 체크박스 메뉴다(`LaneFilterMenu`)
— 한 헤더가 정렬과 필터 두 제스처를 다 가질 수 없고, 걸러 볼 값이 있는 칸은 이 둘뿐이다.
고른 값은 URL에 `?lane=TOP,JUG` / `?sublane=-`로 실리고 `-`가 미지정을 뜻한다
(`parseLaneFilter`/`serializeLaneFilter`). 빈 선택은 아무도 아닌 전체다 — 아무것도 고르지
않은 필터가 모두를 걸러내면 화면이 이유 없이 빈다. 두 필터는 AND이고, 정렬 링크가 걸어 둔
필터를 같이 들고 간다. 표 칸의 라인 없음은 `laneLabel(null)` = `-`이지만 메뉴에서는
「미지정」이라는 낱말을 쓴다 — 체크박스 옆의 대시는 무엇을 고르는 건지 읽히지 않는다.

Two **quarterly resets** sit at the bottom of `/admins`, both manual admin actions
behind a two-step confirm and neither undoable (`resetAllRatings`). The **soft**
reset (`softResetRating`) pulls every active member's rating halfway back to the start
rating of their own 산정티어, so last season still counts while the gaps compress; the
**hard** reset puts everyone on that start rating (`startRating`) and throws last season's
ordering away. Both put σ back to 250 in both modes, so the first games of a season move
ratings a lot again, and the confirm says how many active members are still 언랭 and count
as 1200. Tombstones and recorded `GameParticipant` deltas are left alone by both.

Both also zero 판/승/패. Those are not stored columns — they are counted from
`GameParticipant`, so the reset writes a `RatingReset` row instead of deleting
anything, and its `resetAt` becomes the **baseline**: only games whose
`GameResult.createdAt` is strictly newer than the newest `resetAt` are counted.
`createdAt`, not `playedAt`, because a play date can be backdated below the
baseline. Games stay in the history screen untouched. The rule lives in
`apps/dashboard/lib/queries/counted-games.ts` (used by the boards, `linked-members`,
`inactive` and `seedUnplayedRatings`) and is restated in
`apps/discord-bot/src/lib/get-game-count.ts`, which cannot import the dashboard's lib.
Deliberately **not** watermarked:
`queries/members.ts`'s `gameCount`, which counts rows the delete-confirm dialog is
about to destroy, not a record.

`/matches` (내전 팀 빌더) is the **team draft**, not result entry — results come in only through
`/replay-import`, so a game without a replay cannot be recorded. It needs no login and
sits in the public nav: it writes nothing to the database. Two captains (agreed
by the players, set on the shared screen) pick the other eight in snake order `B R R B B R R B`,
blue first. The rules live in `packages/core/src/draft.ts`; the turn is derived from
per-team seat counts rather than the pick list, so unchecking a picked participant hands
the turn back, and cross-team moves are refused until the draft completes. Guests exist
only in the browser (name, hand-typed MMR and lanes) and count in the team averages.
Below the lanes `MmrSimulator` forecasts what each seated member would gain by winning and lose by
losing, plus the win chance (`forecastLineup`). To match what a save would store, it treats guests and
empty seats as outsiders at 1200, whatever MMR was typed, and stays empty until each side has a member.
Nothing is saved: state lives in `sessionStorage` (`lolpamin.draft.v1`).

Every participant picker (`/matches`, `/draw/*`, `/player-stats`, `/champion-stats`) shares one search box
(`useMultiNameSearch` + `MultiNameMatchBar`): typing filters by substring, but pasting a
multi-line / `@` / comma list — the chatroom's recruit post as is — filters to the people
it names (`parseParticipantNames`: the part before the first `/` of each mention, list
numbers and `(memo)` dropped; `matchParticipantNames` ignores spaces and case). Unfound
names and 동명이인 are listed, and 「찾은 사람 모두 선택」 adds the matches in one call.

Candidates show combined champion mastery: `ChampionMastery` caches Riot
Champion-Mastery-V4 per `RiotAccount` (cascade on delete), refreshed by
`refreshChampionMasteries` twice a week, automatically (`MASTERY_REFRESH_INTERVAL_MS`,
`SiteSetting.masteryRefreshedAt`, same rules as the Riot ID refresh). Points add up across a member's accounts and the highest level stands for the
champion (`topMasteries`). The API names champions by numeric key, mapped through
`ddragon-map.json`'s `championKeys`.

`/match-history` filters by mode (`?mode=RIFT|ARAM`, default both) and by one game day
(`?date=YYYY-MM-DD`, a GET form, matched on `playedAt`), and pages
20 at a time (`?page=N`, server-side skip/take, out-of-range clamped to the last
page). `canCancel` is decided **per mode** across the whole table, not the
current page or filter, because `cancelGameResult` accepts the newest live game
of the game's own mode — so 협곡 and 칼바람 each have one cancellable row. `playedAt` is entered as a Seoul
date-time (`/replay-import` defaults it to the `.rofl` file's lastModified — replays carry
no wall clock) and shown in Seoul time (`formatPlayedAt`); games imported while only a date
was sent sit at UTC midnight and show their date alone instead of a fake 09:00.

Both `/match-history`'s date filter and `/match-calendar` count in **game days**: a day runs
06:00–06:00 Seoul (`GAME_DAY_START_HOUR`, `gameDayKey`/`gameDayRange`), because a night's 내전
runs past midnight and a replay's `playedAt` is its end time — a midnight boundary filed the
night's last games under the next day. The time shown on a row is still the real `playedAt`.

`/match-calendar` (내전 캘린더, public, for showing outsiders how active the group is) lays
one month of game days (`?month=YYYY-MM`, never a future month) out Sunday-first: each day is
tinted by its game count on an absolute scale (`calendarHeatLevel`, not relative to the
month — a quiet month should look quiet) and dotted one dot per game, 협곡 `bg-rift` blue,
칼바람 `bg-aram` red (own colour tokens, because the pink skin's accent and danger are both
pink); past `CALENDAR_DOT_LIMIT` a day shows per-mode numbers instead. Cancelled games are
not counted, though `/match-history` still lists them. A day with games links to
`/match-history?date=`. The month math is `buildMonthCalendar` in `packages/core`.

`/player-stats` aggregates rift results per member per lane from `ReplayPlayerStat`
only — a hand-entered game has no position or KDA, so its count can be lower than
`/rift`'s. `?period=season` uses the same reset baseline as `counted-games`;
`?period=all` drops it, and `?period=year` (the default and first button, labelled with the Seoul year) keeps games *played* (`playedAt`) this Seoul calendar year, across resets. The math is `aggregatePlayerStats` in `packages/core`; member
selection and block folding are browser memory only.

`/champion-stats` (챔피언 통계) folds the same replay rows per champion, members only
(an outsider has no `GameParticipant`), with 협곡/칼바람 tabs (`?mode=ARAM`, never mixed)
and the `/player-stats` periods (`playerStatsGameFilter`, shared). The server sends
per-(member, champion) **sums** (`getChampionStats`) and the browser folds the selected
members with `aggregateChampionStats` in `packages/core` — sums, because averages cannot be
added across members. Member selection, sort (판수 / KDA 높은·낮은 순, Perfect counts as
highest) and expansion are browser state; sort stays out of the URL because a URL change
remounts the screen and drops the selection. Champion ids are folded through
`canonicalChampionId` (Riot sends `FiddleSticks`). Each member row shows that member's most
played lane on the champion (rift only).

`/analytics` (분석, under 운영 관리 right after 회원 관리, admin-only, desktop-only) shows which tier bands
play fewer internal games and who to reach out to. `getAnalyticsData` counts live `INTERNAL` games,
hand-entered ones included; `?season=N` cuts by `createdAt` between resets, `?from=&to=` by game day,
default all time. The browser folds the seats with `buildAnalytics` (`packages/core`), so 최소 판수,
산정티어/최고티어 and the selected band need no query and survive a mode or period change. The 28-day
windows behind the cards and 챙길 회원 (5+ games before, half or less now) end at the period's last day
but ignore its start, so they still work in a new season's first week. Tiers are always today's: past
tiers were never stored. Bands use the `tier-1..4` / `tier-none` tokens, split by tier value, not score.

A consequence: `cancelGameResult` refuses a game entered at or before the newest
`resetAt`. Its `mmrBefore` is a pre-reset rating, so undoing it would revive one
member's old score. Right after a reset nothing is cancellable, which is correct. A cancel
restores `mmrBefore` and `sigmaBefore` as stored, never recomputed (a null `sigmaBefore` leaves σ
alone), and then a member left with 0 games goes to their current tier's start rating, because
`mmrBefore` would be the old tier's if it was edited in between. A game that `normalizeKakaoNicknames` left on a
tombstone also comes back out of the survivor's rating if that rating was inherited from there. After a soft reset the seeding
exception above applies here too: a member who existed before it keeps the restored values.

`/events` (공지사항, the one item of the 이벤트 sidebar group) is a poster board: admins write, everyone reads. A post is
a title, a plain-text body and two ordered image lists — `MAIN` (shown at once) and
`HIDDEN` (추후 공개). `EventPost.revealedAt` means "visible from this moment" and gates
every `HIDDEN` image of the post at once (`isEventRevealed`): null is hidden, a past time
is revealed, a future time is a **scheduled reveal** that needs no job — every read
compares it with now, so the first request after the time shows the images. Until then
visitors get neither the image nor its id (`getEventPost` drops it) and
`/api/events/images/[id]` answers 404 — not 403, which would admit it exists. A
scheduled post (with hidden images) deliberately shows everyone a countdown captioned
by `revealLabel` (default 추후 공개까지); the client timer refreshes the page at zero.
Revealing puts them at the top of the post and is undoable (숨기기), which is why a
`HIDDEN` response is always `private, no-store` while `MAIN` is immutable: image rows
are never edited, a replacement is a new id. Deleting the last `HIDDEN` image clears
`revealedAt`, so the next surprise uploaded to the same post starts hidden. Images live in Postgres `Bytes` like
`HomeBanner` (5MB, png/jpg/webp/gif, 20 per kind) and are uploaded one per server
action so the 20mb body limit never bites. The rule is `canViewEventImage` in
`packages/core`; the list thumbnail (`pickEventThumbnailId`) shows what a visitor
would see, admins included — an admin-chosen `thumbnailImageId` (FK, `SET NULL` on
image delete) wins unless it is a not-yet-revealed hidden image. Thumbnails are
`object-contain`: a poster is shown whole, never cropped. `EventPost.eventDate` (이벤트일) is optional and doubles as the
**promotion's expiry**: a calendar day stored as UTC midnight (like `meetingDate`); through the
end of that day in Seoul the post is promoted (`eventDaysLeft`/`isEventPromoted`) — pinned atop
the list nearest-first with a D-day badge and an accent ring, and counted in the sidebar badge
on 공지사항 (`countPromotedEventPosts`, accent tone, also shown on the folded 이벤트 group).
After it the post drops back into the newest-first list tagged 종료.

`/tournament` (대회, in the 이벤트 group after 공지사항) is a league page for the four-team 대회 and its 스크림. `GameResult.kind`
is `INTERNAL` (default), `TOURNAMENT` or `SCRIM`, with `blueTeamSlot`/`redTeamSlot` (1..4, no FK; an unnamed slot is
`N팀`, names live in `TournamentTeam`). Tournament and scrim games are saved through `saveReplayImport` with a **zero MMR
delta** (σ untouched, both σ columns null), RIFT only, and only while the switch is on. `counted-games.ts` has two filters: `getBaselineGameFilter` (reset
baseline only, for the stats pages) and `getCountedGameFilter` (= baseline + `kind: INTERNAL`, for 판/승/패; the bot
restates it). Cancel: the internal LIFO chain ignores non-internal games; cancelling a non-internal game never touches
ratings, has no order or reset rule and works while the switch is off. Standings are win +3 / loss −1 over
non-cancelled `TOURNAMENT` games (scrims excluded, **no reset baseline**), ordered points → wins → head-to-head → killDiff →
slot. The switch is `SiteSetting.tournamentEnabled` on `/admins`: off hides the nav entry and 404s the page for
visitors, while the records stay in history and stats. `TournamentImage` rows are `Bytes`, served `private, no-store`.

`/meeting-notes` (회의록, under 운영 관리 right after 분석) is, with `/analytics`, a screen where
**reading** is admin-only too — notes can carry member evaluations, so the pages redirect to
login and `/api/meeting-notes/images/[id]` answers 404 (never 403, never cached) to anyone
without a session. There is no live co-editing: the editor sends the `MeetingNote.version`
it was opened at and `updateMeetingNote` refuses the save if it moved
(`MeetingNoteConflictError`, which carries the note as it now stands).
`version`, not `updatedAt`, because two saves can land in one millisecond. On a refused save
the editor first asks `rebaseMeetingNoteToggles` (`packages/core`) whether only checkboxes
moved since its base; if so it carries those ticks into the typed text and saves again (twice
at most). Otherwise `ConflictPanel` shows both versions side by side: 「내 것으로 덮어쓰기」
saves against the new version, 「상대 것 불러오기」 reopens on theirs and keeps mine in
`localStorage` (`lolpamin.meeting-note.stash.<id>`, the 「보관한 내 글」 panel). The editor
also autosaves a draft per note to `localStorage` (`lolpamin.meeting-note.draft.<id|new>`,
`lib/meeting-notes/draft-storage.ts`) with the base it was written on, offered on reopen and
never sent to the server. It is a split view (text left, live preview right) whose Tab,
Enter-continues-the-list, toolbar and Ctrl+B are pure `TextEdit`s from
`packages/core/src/meeting-note-editing.ts`, applied through `execCommand("insertText")` so
Ctrl+Z undoes each; Enter/Tab do nothing while an IME is composing.

**Tasks** are the body's checkbox items: `- [ ] @담당 내용 ~11/14` — `@name` assignees (grouped
case-insensitively, never matched to the roster), `~M/D` due (year from `meetingDate`, an
earlier month/day means next year), each inherited separately from the nearest ancestor list
item that names one (`extractMeetingNoteTasks`). Computed on read, not stored.
`/meeting-notes/tasks` (tab beside the list) groups open tasks by assignee, 미지정 last,
due-first; overdue is `text-danger-soft`, within 3 days `text-orange`. A tick on the view
page or the board (`toggleMeetingNoteTask`) rewrites that one line with no `version` check —
it verifies the line still holds the same task text instead — and bumps `version`, which
the rebase above absorbs. A checkbox inside a blockquote renders but cannot be ticked. The body is a
standard markdown (GFM, plus `remark-breaks` so one newline is a line break) rendered by
`react-markdown` in `MeetingNoteBody`, with **no raw-HTML plugin** — HTML in a body shows as
text, never as markup. Nesting follows CommonMark: a sub-list must be indented to the parent
item's text (3 spaces under `1. `), or it becomes a sibling list. An image is
`![](imageId)`; ids outside the note's own images render as an empty box, and
`extractMeetingNoteImageIds` (`packages/core`) counts every occurrence, inline ones too. Images upload one per server action into `MeetingNoteImage` with `noteId = null`
before the note exists; a save attaches the unowned ones its body references (never one
owned by another note) and deletes the note's images the body dropped. Unowned images older
than 24h are swept on the next upload. `meetingDate` (회의일) is a calendar day stored as UTC
midnight, separate from `createdAt`.

Beside MMR, each member carries a solo-queue `tier` (`MemberTier`, default
`UNRANKED`, shown as 산정티어) that an admin sets by hand — an operator value, edited on
`/member-admin` and `/team-builder` and also shown in the `/matches` candidate table; `/member-info`
shows just 최고티어 and cannot sort by it.
`Member.peakTier` (최고티어) is a second hand-entered tier, a reference that feeds no score.
The weekly automatic 최고티어 갱신 (`refreshPeakTiers`, own
`SiteSetting.tierRefreshedAt`) also raises it: per account it reads the current solo-queue
rank from League-V4 (`lookupSoloRank`; the API has no past seasons, so history accrues only
from here on), takes each member's highest, and writes it only when above the stored value —
never lowers it. It is separate from the mastery batch so 모스트 refreshes don't pay for a
second call per account. Compare tiers with `isHigherTier` (ladder order), not the score: 아이언 and
언랭 both score 0. Its score comes from a reference table in
`packages/core/src/tier.ts` — 다1 24 down to 브4 1, master split into LP bands above
that (25–30), 아이언 and 언랭 both 0 — and is never stored, so editing the table
moves every score at once (a start rating already stored stays until the next seeding or reset).
It feeds two things: the start rating of a member with no games in a mode (above), and
`/team-builder` (2.3, admin-only), where an admin
picks participants with the `/matches` picker (same `getDraftPool`, guests get a
hand-picked tier) and drags them — or clicks a row, then a seat — into a mirrored
BLUE/RED lineup. Each participant row shows 최고티어 and lets the admin edit 산정티어 in
place (`MemberTierCell`). The footer shows the 산정티어-score **sum** gap
and the **average** MMR gap (`lineupSideStats`). Seating has none
of the draft's rules — `lineupReducer` in `packages/core` swaps two seated players and
bumps an occupant back to the bench. Nothing is saved: state lives in `sessionStorage`
(`lolpamin.team-builder.v1`, apart from the draft's key). `packages/core` imports the `MemberTier` type from `@lolpamin/db` — the
one place it depends on another workspace, and a type-only import.

The rating was called ELO until the rename; the DB columns are `Member.mmr` and `GameParticipant.mmrBefore/mmrAfter`.

Inactivity: >= 7 days since `lastActiveAt` (falling back to `createdAt`); 14+ days is flagged more severely. Only members with a KakaoTalk side are eligible — someone with no chatroom presence cannot be "inactive".

A member is identified across uploads by a **match key**, not by the nickname
string (`packages/core/src/kakao-match-key.ts`). The group's convention is
`실명/출생연도/게임닉#태그`, and the key keeps only the first two segments — the tail
changes every time someone renames in game or appends a memo, the first two do not.
So `박병준/94/늑 구#kr1 (5시)`, `박병준/94/늑구#KR1` and `박병준/94/늑 구#KR1 밥먹고옴`
are one person; before this they were three. Off-convention nicknames (no digits in
the second segment) fall back to the whole string with case, whitespace and `#._-`
folded away — the same `normalizeForMatch` that `score-account-match.ts` uses. The
key is computed, never stored: at ~40 members `processKakaoExport` loads every row
once and builds a key→member map, which is cheaper than a column that four write
paths would have to keep in sync.

The key cannot tell two 동명이인 of the same birth year apart. `normalizeKakaoNicknames`
catches the visible case — it aborts the whole batch when one group holds two
different `discordUserId`s rather than silently discarding a hand-made link.

KakaoTalk import (`apps/dashboard/lib/kakao-import/`) parses a Korean `.txt` export: `--------------- YYYY년 M월 D일 요일 ---------------` date separators plus `[이름] [오전 H:MM] 본문` headers, with continuation lines folded into the preceding message. Only **recruitment posts** are read (`isRecruitmentPost`): a message carrying the
`@태그해서 작성해주세요` header or a numbered `1. @닉네임` sign-up line. A mention in
ordinary chat (`@누구 어디가심?`) is dropped — it says nothing about the mentioned person,
and its trailing chatter used to become a junk nickname and a junk member. Inside a post a
mention is `@` anywhere in a line to end of line, whatever the marker (`1,`, `대기 1`, bare
`@`): the 대기 (waitlist) section counts as activity like any other entry — deliberately,
since writing your name in a post is what inactivity measures. The flip side is that the
`@태그해서 작성해주세요` header line becomes a member too. Idempotency is a **watermark**: only mentions strictly newer than `max(MentionLog.mentionedAt)` are processed, so re-uploading the same file is a no-op. This means the import is append-only in time — a backfill of an older export will be skipped entirely.

`.rofl` 리플레이 임포트(`apps/dashboard/lib/replay-import/`)는 파일 맨 뒤의 **평문 JSON**만
읽는다(`parseRoflMetadata`). 마지막 4바이트가 그 JSON의 길이(u32 LE)이고, `statsJson`은
문자열로 한 번 더 감싸여 있어 두 번 파싱해야 한다. 앞쪽 zstd 청크는 열지 않으므로 압축
의존성도 패치 종속성도 없다. 참가자 값은 전부 문자열이고 `NAME`은 비어 있다 — 신원은
`PUUID`와 `RIOT_ID_GAME_NAME`/`RIOT_ID_TAG_LINE`에서 온다.

`RiotAccount`는 **검증된 PUUID 소스로만** 만든다 — 리플레이 메타데이터, 그리고 Riot
Account-V1 조회 응답(`lib/riot-api/account.ts`). 등록 경로는 셋: 리플레이 업로드,
`/member-info`에서 "이름#태그" 입력(`registerRiotAccount`), `/link-accounts`의 배치
(`registerRiotAccountsFromHints` — 디코 별명·카톡 닉네임(묘비 포함)·`Member.riotId`에 적힌
Riot ID를 **전부** 조회해 찾은 수만큼 계정을 붙인다. 부계정을 서로 다른 닉네임에 나눠 적는
일이 흔해서다. 이미 등록된 계정과 같은 ID는 대소문자를 접어 비교해 조회를 건너뛰므로,
한도에 걸려 중단돼도 다시 돌리면 남은 ID부터 이어서 한다. 첫 `unauthorized`에서 중단). `RIOT_API_KEY`는
`.env`; 개발 키는 24시간 만료라 "키 만료" 안내가 나면 갱신한다. 카톡·디코 닉네임에 적힌 Riot
ID와 `Member.riotId`는 사람이 손으로 적은 값이라 오타·태그 누락이 흔하고, 그대로 저장하면
한 사람의 계정이 표기별로 여러 행이 된다. 그 값들은 계정이 아니라 **조회의 입력이자 매칭
힌트**이며 `scoreRiotAccountMatch`가 셋 중 가장 센 신호 하나만 센다. 그 위에 실명 조각 신호가 따로
더해진다 — 인게임 닉에 "우성정글"처럼 실명 조각이 남는 경우를 잡으려고, 회원 실명(없으면
카톡 닉네임 첫 조각)의 전체와 첫 글자를 뗀 조각 둘 다로 게임 닉을 검사해 하나라도 포함되면
`REAL_NAME_FRAGMENT`(45점)를 더한다 — 성을 빼고 짓는 게임 닉이 흔해서다. 포지션은 가산점
전용이라 ID 힌트와 실명 조각이 둘 다 0이면 후보가 되지 않는다. 자동 배정은
`점수 >= 100 && 1위−2위 >= 40`일 때만 한다 — 100점은 손으로 적은 Riot ID가 정확히
맞아떨어진 경우에만 단독으로 나오고, 실명 조각(45)과 포지션(25)은 그 문턱에 못 미쳐
후보 화면에서 관리자 확인을 거치게 할 뿐 자동 배정을 트리거하지 않는다.
`removeRiotAccount`는 행을 **삭제**한다 — `memberId = null`은 "외부인 확정"이라 잘못 붙인
계정을 뗀 것과 구별되지 않는다.

**PUUID가 두 개다.** `RiotAccount.puuid`는 리플레이 신원(매칭·`replayKey`·`replayPuuid`의
기준)이고, 리플레이에서 온 행은 `.rofl`에 든 **암호화되지 않은 원본 UUID(36자)**라 Riot API가
받지 않는다(400 "Exception decrypting"). API는 호출하는 키의 **앱**으로 암호화한 78자 PUUID만
받고, 그 값은 `RiotAccount.apiPuuid`에 따로 둔다. 같은 앱이면 개발 키를 새로 받아도 값이 같아서
계정마다 한 번만 채우면 된다 — 이름#태그 등록(`registerRiotAccount`)은 응답 PUUID를 바로 쓰고,
리플레이 행은 배치가 처음 돌 때 `withApiPuuid`(`lib/mutations/api-puuid.ts`)가 저장된
`gameName`/`tagLine`으로 받아 쓴다. 저장된 값이 400(`invalid_id`)을 받을 때도 한 번 다시 받는다
(다른 앱의 키로 등록한 계정). 이름#태그로 등록한 행의 `puuid`도 API PUUID라, 같은 계정의 리플레이
행과 절대 일치하지 않는다. 그래서 두 등록 경로는 `puuid` 말고도 서로를 찾는다 — 리플레이
저장은 같은 회원의 이름#태그 행(`puuid`가 36자 리플레이 UUID가 아닌 행, `isReplayPuuid` — `puuid = apiPuuid`로
가리면 `apiPuuid`를 다른 앱 키로 다시 받은 행을 놓쳐 중복이 생긴다)을 Riot ID(대소문자 무시)로 찾아 그 행의
`puuid`를 리플레이 UUID로 바꾼다. 미리보기(`prepareReplayImport`)도 같은 행을 보고, Riot ID가 한 회원의 이름#태그
행과 같으면 그 회원을 자동 배정한다 — 그 계정 말고 힌트가 없는 회원이 후보 0명으로 빠지지 않게. 이름#태그 등록은 같은 `apiPuuid`의 행, 없으면 같은 회원의
`apiPuuid`가 빈 행을 Riot ID로 찾아 채운다. 회원이 다르면 Riot ID가 같아도 잇지 않는다. 그 전에
갈라진 행이 남아 있을 수 있어서, 숙련도 배치는 같은 `apiPuuid`의 두 번째 행 숙련도를 비워 합산이
두 번 되지 않게 한다(`duplicates`).

모든 Riot 호출은 `riotGet` 앞의 프로세스 단위 제한기(`lib/riot-api/rate-limit.ts`, 개발 키 한도
1초 20회·2분 100회)를 거친다 — 배치는 429로 끊기지 않고 느려진다.

저장된 표기는 늙는다 — 인게임에서 이름을 바꿔도 PUUID는 그대로라서다. "PUUID로 라이엇 ID
갱신"(`refreshRiotAccountIds` + `lookupRiotAccountByPuuid`, 자동 실행)이
회원에게 붙은 계정만 골라 `apiPuuid`로 되읽고 달라진 `gameName`/`tagLine`만 고쳐 쓴다. 이 이름이
최신이어야 `apiPuuid`를 다시 받아야 할 때 이름#태그 조회가 맞는다. **주 1회** 자동으로 돌고
(`RIOT_ID_REFRESH_INTERVAL_MS`), 그 근거는 `SiteSetting.riotIdRefreshedAt` — 컨테이너를 다시 띄워도
차례가 이어진다. 한 계정이라도 읽어 낸 실행만 시각을 남긴다 — 대상이 없거나 키가 죽었거나 전부
실패한 실행은 다음 시간 틱에 다시 돈다.

`RiotAccount.memberId`는 FK가 `onDelete: Restrict`다. 이 테이블에서 `memberId = null`은
"연결 안 됨"이 아니라 "우리 회원이 아님을 확인함, 다시 묻지 말 것"이라는 확정 상태라서다.
Prisma가 옵셔널 관계에 기본으로 넣는 `SET NULL`을 그대로 뒀다면, 회원을 지웠을 때 그 계정이
조용히 "회원 아님"으로 뒤바뀐다. 그래서 FK는 막아 두고, `deleteMember`가 `GameParticipant`·
`MentionLog`와 같은 모양으로 해당 회원과 그 묘비들의 `RiotAccount`를 직접 지운다.

멱등성은 `GameResult.replayKey`(정렬한 PUUID 10개 + gameLength의 SHA-256)로 잡는다 —
리플레이에는 시간 축이 없어 카톡 임포트의 워터마크 방식을 쓸 수 없다. 유니크 제약 자체는
취소 여부를 보지 않지만, `cancelGameResult`가 취소할 때 그 행의 `replayKey`를 함께
지운다 — 그러지 않으면 매칭을 잘못 지정해 취소한 경기를 고쳐서 다시 올릴 방법이 없어진다.

리플레이로 저장한 판은 **10명 전원**(외부인 포함)의 스탯을 `ReplayPlayerStat`에 남긴다 —
챔피언·주문·룬·KDA·피해량·와드·CS·골드·아이템·오브젝트 킬. 회원 FK가 없고, 회원과 그 판의
MMR 변화는 같은 경기의 `GameParticipant.replayPuuid`(그 회원이 뛴 계정)로 찾는다. 읽는 시점의
`RiotAccount`를 보지 않으므로 계정 주인을 나중에 바꿔도 과거 경기 표시는 그대로이고, 흡수는
`GameParticipant.memberId`를 옮기므로 생존자 이름이 따라온다. 저장 액션은 파일을 다시 받지 않고
미리보기가 받은 선수 배열을 돌려받는다 — 그래서 `saveReplayImport`가 그 배열로 `replayKey`를
다시 계산해 요청의 키와 다르면 `"리플레이 정보가 일치하지 않습니다."`로 거부한다. 이 기능 이전에
올린 판과 손 입력 판은 스탯이 없어 `/match-history`에 확장 버튼이 붙지 않는다(보강하지 않는다).
`GameResult.gameLengthMs`도 리플레이 판에만 있다.

아이콘은 `apps/dashboard/public/ddragon/`에 커밋된 Data Dragon 일부다. 원본 덤프(`16.18.1/` 같은
버전 폴더, 101MB)는 gitignore이고, `npx tsx scripts/sync-ddragon.ts <덤프>`(apps/dashboard에서)가
보드에 쓰는 이미지만 복사하고 `lib/ddragon/ddragon-map.json`을 만든다. 새 패치의 아이템·챔피언은
덤프를 교체해 스크립트를 다시 돌리기 전까지 빈 칸으로 나온다 — 모르는 id는 예외 없이 빈 칸이다.

`saveGameResult`의 "디코 AND 카톡" 규칙에 "PUUID가 있는 `RiotAccount`가 붙어 있으면 갈음"이
더해져 있다(`getLinkedMembers`도 같다). `saveReplayImport`가 계정을 먼저 등록하고 경기를
저장하므로, 리플레이에 배정된 회원은 그 순간 이 조건을 충족한다 — 리플레이가 그 사람이 그
경기를 뛰었다는 1차 증거라는 설계를 그대로 옮긴 것이다. 계정을 먼저 쓰기 때문에, 존재하지
않는 회원 id가 섞여 있으면 `RiotAccount` 쪽 FK 위반이 먼저 터져 알아보기 힘든 Postgres
에러가 나온다 — `saveReplayImport`는 그래서 계정을 쓰기 전에 배정된 회원이 전부 실재하는지
먼저 확인하고, 실패하면 `saveGameResultTx`가 내는 것과 같은
`"One or more participants do not exist"`로 던진다. 짝으로 `absorbMember`가 흡수 대상의
`GameParticipant`와 `RiotAccount`를 생존자로 옮기고 `releaseMember`가 되돌린다. 되돌리는
근거는 두 테이블의 `absorbedFromId`이고, 값은
**비어 있을 때만** 채운다 — 이미 이관된 행의 원주인이 덮이면 되돌릴 길이 없어진다. 생존자와
흡수 대상이 같은 경기에 둘 다 있으면 `@@unique([gameResultId, memberId])`에 막히므로 병합을
거부한다. 이 표식은 영구히 남지 않는다 — `saveReplayImport`가 이미 알고 있는 PUUID를 다른
회원에게 재배정하면(관리자가 매칭을 고쳐 저장한 경우) 그 `RiotAccount`의 `absorbedFromId`를
지운다. 옛 표식을 남겨 두면 나중에 그 묘비를 해제할 때 이제는 관계없는 계정이 엉뚱하게 그
묘비로 돌아간다.

경기 저장은 참가 회원의 `lastActiveAt`도 경기 날짜로 올린다(뒤로 당기지는 않는다). 그래서
`release-member.ts`의 `recomputeLastActiveAt`은 멘션 로그뿐 아니라 취소되지 않은 경기의
`playedAt`도 함께 본다.

`queries/members.ts`의 `isHalfMember`는 `saveGameResult`·`getLinkedMembers`의 완화 조건
("PUUID가 있는 `RiotAccount`가 붙어 있으면 갈음")을 따르지 않는다 — 둘은 서로 다른 질문이다.
`saveGameResult`는 "이 경기를 뛰어도 되는가"를 묻고 리플레이가 그 증거가 된다. `isHalfMember`는
`/rift` 화면의 반쪽 배지를 위해 "아직 연결할 일이 남았는가"를 묻고, 라이엇 계정은 디스코드
연결의 필요를 없애지 않는다 — 그래서 라이엇 계정으로 경기를 뛰는 회원도 디코나 카톡 한쪽이
비어 있으면 여전히 반쪽으로 집계된다. 의도적인 차이이고 버그가 아니다.

## Skins

Three site-wide skins — `clean` (default, the light blue reference design), `pink`
and `dark` (the original palette). The choice is one row in `SiteSetting`
(`theme`), set from `/admins`, and `app/layout.tsx` puts it on `<html data-theme>`.
Colours in components are **never hex**: `tailwind.config.ts` defines semantic
roles (`bg-surface`, `text-muted`, `border-ink/[.06]`, `text-accent-soft`…) as
`rgb(var(--c-…) / <alpha>)`, and `globals.css` holds the RGB triplets per
`[data-theme]`. `ink` is "the colour lines are drawn in" (white on dark, near-black
on light) and is always used with an opacity, so `border-ink/[.06]` is a faint line
on every skin. Inline styles use `rgb(var(--c-role))`. The two canvas renderers
(`CannonCanvas`, `MarbleRaceCanvas`) keep literal colours: the stage looks the same on
every skin. Both have their own stage skin on top of that, picked above the
canvas and kept per browser (`StageSkinPicker`): 네온 핀볼 (`marble-neon.ts`) on
`/draw/plinko` and 화창한 언덕 (`cannon-sunny.ts`) on `/draw/cannon` are the defaults,
클래식 the other choice. A stage skin only draws, so it cannot affect a result. Team sides on `/matches` and `/team-builder` use `team-blue`/`team-red`
(`-soft` for text), never `accent`/`danger` — on the pink skin both of those are pink and
the two teams looked the same. `text-white` is only allowed on a solid `bg-accent` / semantic button.
Changing the skin `revalidatePath("/", "layout")` so every page re-renders with the
new attribute.

Sidebar groups fold; the fold state is per-browser (`localStorage`
`lolpamin.nav.collapsed`), applied after mount, and the group holding the current
page is always opened on arrival. Icons are inline SVG paths in
`components/nav-icons.tsx` named by string so the nav config survives the
server → client boundary.

## Mobile

Twelve read screens plus `/login` (`/`, `/member-info`, `/rift`, `/aram`,
`/match-history`, `/match-calendar`, `/inactive`, `/player-stats`, `/champion-stats`, `/events`, `/events/[id]`, `/tournament`) work down to a
375px phone; the seventeen operator screens (`analytics`, `matches`, `replay-import`, `team-builder`,
`kakao-import`, `link-accounts`, `member-admin`, `admins`, `draw/cannon`, `draw/plinko`,
`events/new`, `events/[id]/edit`, `meeting-notes`, `meeting-notes/tasks`, `meeting-notes/new`, `meeting-notes/[id]`,
`meeting-notes/[id]/edit`) show a "PC에서
이용해 주세요" notice below `md` via `AppShell`'s `desktopOnly` prop — the real
content stays in the DOM (`hidden md:block`), so a browser's "desktop site"
mode still reaches it.

One breakpoint, Tailwind's default `md` (768px). Every table component renders
both views in the same server component: the desktop grid wrapped in
`hidden md:block`, and a `md:hidden` card list (`MemberCard`, `MemberInfoCard`,
`InactiveCard`) fed the same `rows`. Sorting is a URL param either way, so a
`SortSelect` on mobile (`components/SortSelect.tsx`, a plain `<select>` encoding
`"sort:dir"`) writes the same `sort`/`dir` query params the desktop header links
do — switching viewport width mid-session never loses the current order.

Navigation is `MobileDrawer`: a client component owning only its own open
state, wrapping the unmodified `SidebarNav` so fold state, groups and the
active-item highlight all carry over unchanged. It stays mounted and slides via
`translate-x` + `motion-safe:` classes rather than conditional mounting, so the
transition actually plays.

## Branding

The sidebar/drawer logo tile's glyph, the site name/tagline next to it, and the
home page banners are admin-editable from `/admins` (`BrandingPanel`) and stored
in Postgres — never in `public/`, since this server's deploy replaces the whole
file tree from git each time. Logo and name/tagline live on the same `SiteSetting`
singleton row the skin lives on; all three are nullable, and null means "use the
built-in default" (`gamepad` icon, "롤파민"/"함께라서 더 즐거운 게임").

A pasted logo SVG is denylist-sanitized exactly once, at save time
(`sanitizeSvg` in `packages/core`, strips `<script>`, event-handler attributes,
`javascript:` URIs, `<foreignObject>`/`<iframe>`/`<object>`) and drops everything before the
first `<svg` (the `<?xml …?>`, generator comment and DOCTYPE that Illustrator
exports prepend) — it renders site-wide
to every visitor, logged in or not, so a malicious or careless paste from any
admin account is a stored-XSS risk otherwise. `BrandLogo` trusts the stored
value and never re-sanitizes on render.

Banners are rows of `HomeBanner` — up to four per variant (`DESKTOP`/`MOBILE`,
slot 0–3, an empty slot has no row). `BannerSlotGrid` uploads or deletes one slot
immediately, outside the branding form's 저장. The home page stacks the filled
slots top to bottom in slot order; the fallback is decided by the whole set, not
per slot (`resolveHomeBannerSources`): no desktop banner at all → `/banner.png`,
no mobile banner at all → the desktop set. Both sets are rendered and CSS shows
one; `loading="lazy"` keeps the hidden set from downloading. Images are served by
`/api/branding/banners/{desktop,mobile}/{slot}`, which 404s on an empty slot and
caches as immutable — every page links it with `?v=updatedAt`, so replacing a slot
changes the URL.

## Deployment

The OCI instance runs `docker-compose.prod.yml`: a Postgres container with no
published host port, plus a dashboard and a discord-bot image built from
`apps/*/Dockerfile`. The dashboard's `CMD` runs `prisma migrate deploy` before
`next start` — a schema mismatch keeps the container down rather than serving
against the wrong shape. The bot never migrates.

Server-side `.env` follows `.env.prod.example`, not `.env.example`: it has
`POSTGRES_PASSWORD` and the admin bootstrap pair, no `DATABASE_URL` (compose
composes it), and `COOKIE_SECURE="false"` because the service is plain HTTP.

The server checkout is a plain file copy, not a git clone. Deploying means
syncing the tree and rebuilding, so anything not committed here exists only
there — commit 2026-09-02 `import: production tree as deployed` recovered four
feature tracks that had been in exactly that position.

Access lives in the repo-root `.env` (`OCI_INSTANCE_IP`, `_SSH_PORT`, `_SSH_USER`,
`_SSH_KEY_PATH`, `_SERVICE_PORT`=3200). The deploy is three commands:

```bash
git archive main | ssh -i "$KEY" -p "$PORT" "$USER@$IP" 'tar x -C ~/lolpamin'
ssh ... 'cd ~/lolpamin && sudo docker compose -f docker-compose.prod.yml build'
ssh ... 'cd ~/lolpamin && sudo docker compose -f docker-compose.prod.yml up -d'
```

Every docker command on the server needs `sudo` — `ubuntu` is not in the `docker`
group (`id -nG` gives `ubuntu adm cdrom sudo dip lxd`), and without it the error
is `permission denied while trying to connect to the docker API`. `sudo` is
passwordless. Note `git archive` only overwrites: a file deleted in git stays on
the server until someone removes it by hand.

## Known inconsistencies

## Conventions

- Domain logic goes in `packages/core` as a pure function with a unit test; DB-touching logic goes in `apps/dashboard/lib/{queries,mutations}/` and takes `prisma` as its first argument (so tests can inject a test client). Multi-row writes go inside `prisma.$transaction`.
- UI copy, command names, and report labels are Korean; code, identifiers, comments, and commit messages are English.
- Answer the user in Korean. Chat replies, explanations and questions are Korean; code, identifiers, comments, commit messages and file contents stay English unless they are user-facing UI copy.
- Plans and specs live in `docs/superpowers/`. The checkboxes in those plan files were never ticked during implementation — read git log, not the checkboxes, to judge progress.
- `data/` is gitignored: real chat exports contain members' real names. `.env.example` holds placeholders only — real values go in `.env`.
- Pages that read the DB must declare `export const dynamic = "force-dynamic"`. `AppShell` itself queries Postgres for the sidebar badge, so this applies to every page that renders it, not just the ones with their own query — without it `next build` bakes a snapshot and `next start` serves stale rows.

## Local environment notes

Host port 5434, not 5432: a native Windows `postgresql-x64-18` service already owns 5432 and another project's container owns 5433. Docker still reports a successful `5432:5432` mapping in that situation while the native service actually answers, which surfaces as Prisma `P1000: Authentication failed` — check `Get-NetTCPConnection -LocalPort 5432` before believing the mapping.

Docker Desktop is a per-user install here and is not on PATH; the CLI lives at `%LOCALAPPDATA%/Programs/DockerDesktop/resources/bin`. Docker commands must run from PowerShell.
