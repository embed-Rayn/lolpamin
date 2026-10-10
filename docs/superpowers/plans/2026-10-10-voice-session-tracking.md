# 디스코드 음성 체류 수집 Implementation Plan (Phase 2/3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 봇이 디스코드 음성 채널 체류를 `VoiceSession`에 기록하고, 연속 60분을 넘긴 체류가 회원의 `lastActiveAt`을 올리게 한다. 미활동 판정에 쓸 순수 함수도 함께 만든다 — 화면에 붙이는 것은 Phase 3이다.

**Architecture:** 세션 한 줄에 `joinedAt` · `lastSeenAt` · `endedAt`. 봇이 5분마다 하트비트로 `lastSeenAt`을 올리므로, 봇이 죽어 `endedAt`을 못 남긴 세션도 길이가 무한히 자라지 않는다. 길이는 `(endedAt ?? lastSeenAt) - joinedAt`. 게이트웨이 이벤트 핸들러는 얇게 두고 결정은 전부 `src/lib/voice-sessions.ts`의 함수 넷에 담아 테스트 DB에 붙여 검증한다.

**Tech Stack:** Prisma + Postgres, discord.js v14 (`GatewayIntentBits.GuildVoiceStates`), vitest.

**Spec:** `docs/superpowers/specs/2026-10-10-discord-only-migration-design.md` (§2)

**선행:** Phase 1(`2026-10-10-discord-settings-in-db.md`)이 끝나 있어야 한다. 이 계획은 Phase 1이 만든 `createClient(guildId)` 구조와 `reconcile()` 폴링 루프 위에 올라간다.

## Global Constraints

- UI 문구·로그 메시지 중 사람이 읽는 것은 **한글**. 코드·식별자·주석·커밋 메시지는 **영어**.
- 순수 도메인 로직은 `packages/core`에 단위 테스트와 함께. DB를 건드리는 로직은 `prisma`를 첫 인자로 받는다.
- 모든 DB 테스트 파일은 `DATABASE_URL_TEST` 가드로 시작한다.
- `fileParallelism: false`는 건드리지 않는다.
- 봇은 대시보드의 `lib/`를 import할 수 없다.
- 이 Phase는 **카톡을 전혀 건드리지 않는다.** `/inactive`는 아직 `MentionLog` 기반으로 돈다. 여기서 만드는 것은 수집과 순수 함수뿐이고, 화면을 갈아끼우는 것은 Phase 3이다. 그 사이 며칠 동안 음성 데이터가 쌓여, Phase 3을 올릴 때 `/inactive`가 빈 화면으로 시작하지 않는다.

## Review Focus

- **봇 재시작 중 열려 있던 세션** → 다시 떴을 때 닫지 않으면 길이가 영원히 자라고 모두가 "활동 중"이 된다. (Task 2)
- **채널 이동** (`VoiceStateUpdate`에서 이전·이후 둘 다 채널 있음) → 새 세션을 만들면 한 시간짜리 체류가 30분 둘로 쪼개져 활동 판정이 뒤집힌다. (Task 2, Task 4)
- **길드 임포트 전에 음성에 들어온 사람** → `Member` 행이 없다. 세션은 기록돼야 하고 `lastActiveAt` 갱신은 조용히 넘어가야 한다. (Task 3)
- **이미 더 최근 활동이 있는 회원** → 60분 세션이 `lastActiveAt`을 **뒤로 당기면** 안 된다. (Task 3)
- **시작과 끝이 같은 시각인 세션**(즉시 나감) → 길이 0으로 다뤄져야 하고 음수가 되면 안 된다. (Task 1, Task 2)

---

### Task 1: 체류 길이와 활동 판정의 순수 함수

**Files:**
- Create: `packages/core/src/voice-activity.ts`
- Test: `packages/core/src/voice-activity.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Consumes: 없음
- Produces:
  - `VOICE_ACTIVE_SESSION_MINUTES: number` (= 60)
  - `interface VoiceSessionWindow { joinedAt: Date; lastSeenAt: Date; endedAt: Date | null }`
  - `sessionDurationMs(session: VoiceSessionWindow): number`
  - `sessionEndedAt(session: VoiceSessionWindow): Date`
  - `lastQualifyingSessionEnd(sessions: VoiceSessionWindow[]): Date | null`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

Create `packages/core/src/voice-activity.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  VOICE_ACTIVE_SESSION_MINUTES,
  lastQualifyingSessionEnd,
  sessionDurationMs,
  sessionEndedAt,
} from "./voice-activity";

const AT = (iso: string) => new Date(iso);
const minutes = (n: number) => n * 60_000;

describe("sessionDurationMs", () => {
  it("measures a closed session from join to end", () => {
    expect(
      sessionDurationMs({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T20:55:00Z"),
        endedAt: AT("2026-10-01T21:10:00Z"),
      })
    ).toBe(minutes(70));
  });

  // 봇이 죽어 endedAt을 못 남긴 세션. lastSeenAt에서 멈추지 않으면 길이가 영원히
  // 자라고 아무도 미활동이 되지 않는다.
  it("stops an unclosed session at its last heartbeat", () => {
    expect(
      sessionDurationMs({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T20:40:00Z"),
        endedAt: null,
      })
    ).toBe(minutes(40));
  });

  it("is zero for someone who joined and left in the same instant", () => {
    expect(
      sessionDurationMs({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T20:00:00Z"),
        endedAt: AT("2026-10-01T20:00:00Z"),
      })
    ).toBe(0);
  });

  // 시계가 뒤로 가거나 잘못된 행이 들어와도 음수 길이를 내보내지 않는다 —
  // 음수는 "짧은 세션"이 아니라 데이터 오류이고, 비교식에서 조용히 통과한다.
  it("clamps a backwards session to zero instead of returning a negative length", () => {
    expect(
      sessionDurationMs({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T19:50:00Z"),
        endedAt: null,
      })
    ).toBe(0);
  });
});

describe("sessionEndedAt", () => {
  it("uses endedAt when the leave was observed", () => {
    expect(
      sessionEndedAt({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T20:55:00Z"),
        endedAt: AT("2026-10-01T21:10:00Z"),
      })
    ).toEqual(AT("2026-10-01T21:10:00Z"));
  });

  it("falls back to the last heartbeat when it was not", () => {
    expect(
      sessionEndedAt({
        joinedAt: AT("2026-10-01T20:00:00Z"),
        lastSeenAt: AT("2026-10-01T20:55:00Z"),
        endedAt: null,
      })
    ).toEqual(AT("2026-10-01T20:55:00Z"));
  });
});

describe("lastQualifyingSessionEnd", () => {
  it("is null when there are no sessions at all", () => {
    expect(lastQualifyingSessionEnd([])).toBeNull();
  });

  it("is null when every session is shorter than the threshold", () => {
    expect(
      lastQualifyingSessionEnd([
        { joinedAt: AT("2026-10-01T20:00:00Z"), lastSeenAt: AT("2026-10-01T20:59:00Z"), endedAt: AT("2026-10-01T20:59:00Z") },
        { joinedAt: AT("2026-10-02T20:00:00Z"), lastSeenAt: AT("2026-10-02T20:30:00Z"), endedAt: AT("2026-10-02T20:30:00Z") },
      ])
    ).toBeNull();
  });

  // 합산이 아니라 연속이다. 30분 두 번은 활동이 아니다.
  it("does not add two short sessions together", () => {
    expect(
      lastQualifyingSessionEnd([
        { joinedAt: AT("2026-10-01T20:00:00Z"), lastSeenAt: AT("2026-10-01T20:30:00Z"), endedAt: AT("2026-10-01T20:30:00Z") },
        { joinedAt: AT("2026-10-01T21:00:00Z"), lastSeenAt: AT("2026-10-01T21:30:00Z"), endedAt: AT("2026-10-01T21:30:00Z") },
      ])
    ).toBeNull();
  });

  it("accepts a session exactly at the threshold", () => {
    expect(
      lastQualifyingSessionEnd([
        { joinedAt: AT("2026-10-01T20:00:00Z"), lastSeenAt: AT("2026-10-01T21:00:00Z"), endedAt: AT("2026-10-01T21:00:00Z") },
      ])
    ).toEqual(AT("2026-10-01T21:00:00Z"));
  });

  it("returns the newest qualifying end, ignoring newer short sessions", () => {
    expect(
      lastQualifyingSessionEnd([
        { joinedAt: AT("2026-10-01T20:00:00Z"), lastSeenAt: AT("2026-10-01T21:30:00Z"), endedAt: AT("2026-10-01T21:30:00Z") },
        { joinedAt: AT("2026-10-05T20:00:00Z"), lastSeenAt: AT("2026-10-05T20:10:00Z"), endedAt: AT("2026-10-05T20:10:00Z") },
        { joinedAt: AT("2026-10-03T20:00:00Z"), lastSeenAt: AT("2026-10-03T22:00:00Z"), endedAt: AT("2026-10-03T22:00:00Z") },
      ])
    ).toEqual(AT("2026-10-03T22:00:00Z"));
  });

  it("counts a still-open session that has already passed the threshold", () => {
    expect(
      lastQualifyingSessionEnd([
        { joinedAt: AT("2026-10-01T20:00:00Z"), lastSeenAt: AT("2026-10-01T21:05:00Z"), endedAt: null },
      ])
    ).toEqual(AT("2026-10-01T21:05:00Z"));
  });

  it("exports the threshold so callers and copy agree on the number", () => {
    expect(VOICE_ACTIVE_SESSION_MINUTES).toBe(60);
  });
});
```

- [ ] **Step 2: 테스트가 실패하는 것을 확인한다**

```bash
npx vitest run src/voice-activity.test.ts
```
(cwd = `packages/core`)

Expected: FAIL — `Failed to resolve import "./voice-activity"`.

- [ ] **Step 3: 구현한다**

Create `packages/core/src/voice-activity.ts`:

```ts
/**
 * 디스코드 음성 체류로 "이 사람이 모임에 얼굴을 비쳤는가"를 재는 규칙.
 *
 * 합산이 아니라 **연속**이다 — 30분씩 두 번 들어온 것은 활동으로 치지 않는다.
 * 합산을 쓰면 알림만 보고 잠깐씩 들어왔다 나가는 것도 활동이 되는데, 재려는 것은
 * "같이 한 판 했는가"에 가깝고 그 길이가 대략 한 시간이다.
 */
export const VOICE_ACTIVE_SESSION_MINUTES = 60;

const VOICE_ACTIVE_SESSION_MS = VOICE_ACTIVE_SESSION_MINUTES * 60_000;

export interface VoiceSessionWindow {
  joinedAt: Date;
  /** 봇이 5분마다 갱신하는 "아직 거기 있더라" 표시. */
  lastSeenAt: Date;
  /** 퇴장을 실제로 관측했을 때만 값이 있다. */
  endedAt: Date | null;
}

/**
 * 세션이 끝난(또는 마지막으로 확인된) 시각. endedAt이 없는 세션은 접속 중이거나
 * 봇이 놓친 것이고, 어느 쪽이든 우리가 아는 마지막 사실은 lastSeenAt이다.
 */
export function sessionEndedAt(session: VoiceSessionWindow): Date {
  return session.endedAt ?? session.lastSeenAt;
}

/**
 * 체류 길이. 봇이 죽어 닫히지 못한 세션이 영원히 자라지 않는 것이 요점이다 —
 * 그 경우 길이는 마지막 하트비트에서 멈춘다.
 *
 * 음수는 0으로 접는다. 음수 길이는 "짧은 세션"이 아니라 데이터 오류인데, 그대로
 * 흘려보내면 비교식을 조용히 통과한다.
 */
export function sessionDurationMs(session: VoiceSessionWindow): number {
  return Math.max(0, sessionEndedAt(session).getTime() - session.joinedAt.getTime());
}

/**
 * 임계값을 넘긴 체류 중 가장 나중에 끝난 것의 시각. 하나도 없으면 null.
 *
 * 창(최근 7일 등)을 여기서 자르지 않는 이유는 호출자마다 창이 다르기 때문이다 —
 * 조회가 창만큼만 실어 오고, 이 함수는 "그중에 자격을 갖춘 게 있나"만 답한다.
 */
export function lastQualifyingSessionEnd(sessions: VoiceSessionWindow[]): Date | null {
  let latest: Date | null = null;
  for (const session of sessions) {
    if (sessionDurationMs(session) < VOICE_ACTIVE_SESSION_MS) continue;
    const end = sessionEndedAt(session);
    if (latest === null || end.getTime() > latest.getTime()) latest = end;
  }
  return latest;
}
```

- [ ] **Step 4: 테스트가 통과하는 것을 확인한다**

```bash
npx vitest run src/voice-activity.test.ts
```

Expected: PASS (13 tests).

- [ ] **Step 5: core의 공개 목록에 더한다**

`packages/core/src/index.ts`의 `export * from "./inactivity";` 줄 다음에 추가:

```ts
export * from "./voice-activity";
```

- [ ] **Step 6: 커밋**

```bash
git add packages/core/src/voice-activity.ts packages/core/src/voice-activity.test.ts packages/core/src/index.ts
git commit -m "feat(core): measure voice session length and find the newest qualifying session"
```

---

### Task 2: `VoiceSession` 테이블과 세션 함수 넷

**Files:**
- Modify: `packages/db/prisma/schema.prisma`
- Modify: `packages/db/src/test-utils.ts`
- Create: `apps/discord-bot/src/lib/voice-sessions.ts`
- Test: `apps/discord-bot/src/lib/voice-sessions.test.ts`

**Interfaces:**
- Consumes: `sessionEndedAt` (Task 1)
- Produces:
  - `startSession(prisma: PrismaClient, discordUserId: string, at: Date): Promise<void>`
  - `endSession(prisma: PrismaClient, discordUserId: string, at: Date): Promise<void>`
  - `heartbeat(prisma: PrismaClient, discordUserIds: string[], at: Date): Promise<void>`
  - `closeStaleSessions(prisma: PrismaClient): Promise<number>`

- [ ] **Step 1: 스키마에 모델을 추가한다**

`packages/db/prisma/schema.prisma`의 `model MentionLog { ... }` 블록 **바로 뒤**에 붙인다:

```prisma
// 한 사람의 음성 채널 체류 한 번. 회원 FK가 없다 — 길드 임포트 전에 음성에 들어온
// 사람도 기록돼야 하고, 회원 삭제가 수집을 막아서는 안 된다. 회원과는 읽을 때
// Member.discordUserId로 잇는다(ReplayPlayerStat이 puuid로 잇는 것과 같은 모양).
//
// 길이는 (endedAt ?? lastSeenAt) - joinedAt이다. 봇이 5분마다 lastSeenAt을 갱신하므로
// 봇이 죽어 endedAt을 못 남긴 세션도 길이가 무한히 자라지 않는다.
model VoiceSession {
  id            String    @id @default(uuid())
  discordUserId String
  joinedAt      DateTime
  lastSeenAt    DateTime
  endedAt       DateTime?

  @@index([discordUserId, joinedAt])
  // 기동 시 "아직 안 닫힌 세션"을 훑는 조회가 이 인덱스를 탄다.
  @@index([endedAt])
}
```

- [ ] **Step 2: 마이그레이션과 클라이언트를 생성한다**

```bash
npm run migrate --workspace=@lolpamin/db -- --name add_voice_session
npm run generate --workspace=@lolpamin/db
```

Expected: `CREATE TABLE "VoiceSession"`을 담은 마이그레이션이 생긴다.

- [ ] **Step 3: `resetDatabase`가 새 테이블을 비우게 한다**

`packages/db/src/test-utils.ts`의 `mentionLog.deleteMany()` 줄 다음에 추가:

```ts
  await client.voiceSession.deleteMany();
```

- [ ] **Step 4: 실패하는 테스트를 쓴다**

Create `apps/discord-bot/src/lib/voice-sessions.test.ts`:

```ts
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { closeStaleSessions, endSession, heartbeat, startSession } from "./voice-sessions";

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

const USER = "discord-user-1";
const AT = (iso: string) => new Date(iso);

async function sessions(discordUserId = USER) {
  return prisma.voiceSession.findMany({ where: { discordUserId }, orderBy: { joinedAt: "asc" } });
}

describe("startSession", () => {
  it("opens a session with lastSeenAt equal to the join time", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));

    const [row] = await sessions();
    expect(row.joinedAt).toEqual(AT("2026-10-01T20:00:00Z"));
    expect(row.lastSeenAt).toEqual(AT("2026-10-01T20:00:00Z"));
    expect(row.endedAt).toBeNull();
  });

  // 채널 이동은 VoiceStateUpdate를 한 번 더 일으킨다. 새 세션을 열면 한 시간짜리
  // 체류가 30분 둘로 쪼개져 활동 판정이 뒤집힌다.
  it("does not open a second session while one is already open", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await startSession(prisma, USER, AT("2026-10-01T20:25:00Z"));

    const rows = await sessions();
    expect(rows).toHaveLength(1);
    expect(rows[0].joinedAt).toEqual(AT("2026-10-01T20:00:00Z"));
  });

  it("opens a new session after the previous one was closed", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T20:30:00Z"));
    await startSession(prisma, USER, AT("2026-10-01T22:00:00Z"));

    expect(await sessions()).toHaveLength(2);
  });

  it("keeps two people's sessions apart", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await startSession(prisma, "discord-user-2", AT("2026-10-01T20:05:00Z"));

    expect(await sessions()).toHaveLength(1);
    expect(await sessions("discord-user-2")).toHaveLength(1);
  });
});

describe("endSession", () => {
  it("closes the open session", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T21:05:00Z"));

    const [row] = await sessions();
    expect(row.endedAt).toEqual(AT("2026-10-01T21:05:00Z"));
  });

  // 봇이 재시작한 직후 퇴장 이벤트만 받는 경우가 있다. 열린 세션이 없으면
  // 조용히 넘어가야지 던지면 게이트웨이 핸들러가 죽는다.
  it("is a no-op when there is no open session", async () => {
    await endSession(prisma, USER, AT("2026-10-01T21:05:00Z"));

    expect(await sessions()).toHaveLength(0);
  });

  it("does not reopen or touch an already closed session", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T20:30:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T23:00:00Z"));

    const [row] = await sessions();
    expect(row.endedAt).toEqual(AT("2026-10-01T20:30:00Z"));
  });
});

describe("heartbeat", () => {
  it("moves lastSeenAt forward for everyone still in voice", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await startSession(prisma, "discord-user-2", AT("2026-10-01T20:00:00Z"));

    await heartbeat(prisma, [USER, "discord-user-2"], AT("2026-10-01T20:05:00Z"));

    for (const id of [USER, "discord-user-2"]) {
      const [row] = await sessions(id);
      expect(row.lastSeenAt).toEqual(AT("2026-10-01T20:05:00Z"));
    }
  });

  it("leaves out whoever is no longer in voice", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await startSession(prisma, "discord-user-2", AT("2026-10-01T20:00:00Z"));

    await heartbeat(prisma, [USER], AT("2026-10-01T20:05:00Z"));

    const [other] = await sessions("discord-user-2");
    expect(other.lastSeenAt).toEqual(AT("2026-10-01T20:00:00Z"));
  });

  it("does nothing when nobody is in voice", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));

    await heartbeat(prisma, [], AT("2026-10-01T20:05:00Z"));

    const [row] = await sessions();
    expect(row.lastSeenAt).toEqual(AT("2026-10-01T20:00:00Z"));
  });

  it("never touches a closed session", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T20:30:00Z"));

    await heartbeat(prisma, [USER], AT("2026-10-01T21:00:00Z"));

    const [row] = await sessions();
    expect(row.lastSeenAt).toEqual(AT("2026-10-01T20:00:00Z"));
  });
});

describe("closeStaleSessions", () => {
  // 이 테스트가 이 파일의 요점이다. 재시작 뒤 열린 세션을 닫지 않으면 그 세션의
  // 길이가 영원히 자라고 모두가 영원히 "활동 중"이 된다.
  it("closes sessions the bot never saw end, at their last heartbeat", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await heartbeat(prisma, [USER], AT("2026-10-01T20:40:00Z"));

    const closed = await closeStaleSessions(prisma);

    expect(closed).toBe(1);
    const [row] = await sessions();
    expect(row.endedAt).toEqual(AT("2026-10-01T20:40:00Z"));
  });

  it("leaves already closed sessions alone and reports zero", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T20:30:00Z"));

    expect(await closeStaleSessions(prisma)).toBe(0);
    const [row] = await sessions();
    expect(row.endedAt).toEqual(AT("2026-10-01T20:30:00Z"));
  });

  it("closes every open session, not just one", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await startSession(prisma, "discord-user-2", AT("2026-10-01T20:00:00Z"));

    expect(await closeStaleSessions(prisma)).toBe(2);
  });
});
```

- [ ] **Step 5: 테스트가 실패하는 것을 확인한다**

```bash
npx vitest run src/lib/voice-sessions.test.ts
```
(cwd = `apps/discord-bot`)

Expected: FAIL — `Failed to resolve import "./voice-sessions"`.

- [ ] **Step 6: 구현한다**

Create `apps/discord-bot/src/lib/voice-sessions.ts`:

```ts
import type { PrismaClient } from "@lolpamin/db";

/**
 * 음성 채널 체류 기록. 봇이 DB에 쓰는 유일한 곳이다.
 *
 * 게이트웨이 이벤트 핸들러는 얇게 두고 결정은 전부 여기에 모은다 — 디스코드
 * 클라이언트를 띄우지 않고 테스트 DB에 붙여 검증할 수 있어야 해서다.
 */

/**
 * 음성에 들어왔다. 이미 열린 세션이 있으면 아무것도 하지 않는다 — 채널을 옮기면
 * VoiceStateUpdate가 한 번 더 오는데, 거기서 새 세션을 열면 한 시간짜리 체류가
 * 30분 둘로 쪼개져 활동 판정이 뒤집힌다. 재는 것은 "어느 방에 있었나"가 아니라
 * "음성에 있었나"다.
 */
export async function startSession(prisma: PrismaClient, discordUserId: string, at: Date): Promise<void> {
  const open = await prisma.voiceSession.findFirst({
    where: { discordUserId, endedAt: null },
    select: { id: true },
  });
  if (open) return;

  await prisma.voiceSession.create({ data: { discordUserId, joinedAt: at, lastSeenAt: at } });
}

/**
 * 음성에서 나갔다. 열린 세션이 없으면 조용히 넘어간다 — 봇이 재시작한 직후
 * 퇴장 이벤트만 받는 경우가 있고, 거기서 던지면 게이트웨이 핸들러가 죽는다.
 */
export async function endSession(prisma: PrismaClient, discordUserId: string, at: Date): Promise<void> {
  await prisma.voiceSession.updateMany({
    where: { discordUserId, endedAt: null },
    data: { endedAt: at, lastSeenAt: at },
  });
}

/**
 * 지금 음성에 있는 사람들의 "아직 거기 있더라" 표시를 갱신한다. 봇이 죽어도
 * 세션의 길이가 여기서 멈추게 하는 것이 이 함수의 전부다.
 */
export async function heartbeat(prisma: PrismaClient, discordUserIds: string[], at: Date): Promise<void> {
  if (discordUserIds.length === 0) return;

  await prisma.voiceSession.updateMany({
    where: { discordUserId: { in: discordUserIds }, endedAt: null },
    data: { lastSeenAt: at },
  });
}

/**
 * 기동 시 한 번. 지난 실행이 닫지 못한 세션을 마지막 하트비트 시각으로 닫는다.
 * 닫지 않으면 그 세션의 길이가 영원히 자라 모두가 영원히 "활동 중"이 된다.
 *
 * 지금 음성에 있는 사람들의 세션은 이 뒤에 index.ts가 새로 연다. 한 시간짜리
 * 체류가 재시작 때문에 둘로 쪼개질 수 있지만, 대안(이어붙이기)은 봇이 꺼져 있던
 * 동안 나갔다 들어온 사람을 구별할 수 없어 더 틀린다.
 *
 * 돌려주는 값은 닫은 세션 수 — 로그에 찍어 재시작의 흔적을 남긴다.
 */
export async function closeStaleSessions(prisma: PrismaClient): Promise<number> {
  const open = await prisma.voiceSession.findMany({
    where: { endedAt: null },
    select: { id: true, lastSeenAt: true },
  });

  for (const session of open) {
    await prisma.voiceSession.update({ where: { id: session.id }, data: { endedAt: session.lastSeenAt } });
  }

  return open.length;
}
```

- [ ] **Step 7: 테스트가 통과하는 것을 확인한다**

```bash
npx vitest run src/lib/voice-sessions.test.ts
```

Expected: PASS (14 tests).

- [ ] **Step 8: 커밋**

```bash
git add packages/db/prisma/schema.prisma packages/db/prisma/migrations packages/db/src/test-utils.ts apps/discord-bot/src/lib/voice-sessions.ts apps/discord-bot/src/lib/voice-sessions.test.ts
git commit -m "feat(bot): record voice sessions with a heartbeat that bounds unclosed ones"
```

---

### Task 3: 60분을 넘긴 체류가 `lastActiveAt`을 올린다

**Files:**
- Modify: `apps/discord-bot/src/lib/voice-sessions.ts`
- Modify: `apps/discord-bot/src/lib/voice-sessions.test.ts`

**Interfaces:**
- Consumes: `sessionDurationMs`, `sessionEndedAt`, `VOICE_ACTIVE_SESSION_MINUTES` (Task 1); `startSession`/`endSession`/`heartbeat` (Task 2)
- Produces:
  - `markActiveIfQualified(prisma: PrismaClient, discordUserId: string): Promise<boolean>` — 올렸으면 `true`
  - `endSession`과 `heartbeat`가 내부적으로 이것을 부른다 (시그니처 변화 없음)

- [ ] **Step 1: 실패하는 테스트를 더한다**

`apps/discord-bot/src/lib/voice-sessions.test.ts`의 import에 `markActiveIfQualified`를 더하고, 파일 끝에 붙인다:

```ts
async function member(discordUserId: string, lastActiveAt: Date | null) {
  return prisma.member.create({
    data: { discordUserId, discordHandle: discordUserId, lastActiveAt },
  });
}

async function lastActiveOf(discordUserId: string) {
  const row = await prisma.member.findUniqueOrThrow({ where: { discordUserId } });
  return row.lastActiveAt;
}

describe("markActiveIfQualified", () => {
  it("does nothing while the open session is still short", async () => {
    await member(USER, null);
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await heartbeat(prisma, [USER], AT("2026-10-01T20:30:00Z"));

    expect(await markActiveIfQualified(prisma, USER)).toBe(false);
    expect(await lastActiveOf(USER)).toBeNull();
  });

  it("raises lastActiveAt once the session passes the threshold", async () => {
    await member(USER, null);
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await heartbeat(prisma, [USER], AT("2026-10-01T21:05:00Z"));

    expect(await markActiveIfQualified(prisma, USER)).toBe(true);
    expect(await lastActiveOf(USER)).toEqual(AT("2026-10-01T21:05:00Z"));
  });

  // 경기 저장도 lastActiveAt을 올린다. 음성이 그 값을 뒤로 당기면 어제 내전을 뛴
  // 사람이 미활동으로 바뀐다.
  it("never moves lastActiveAt backwards", async () => {
    await member(USER, AT("2026-10-05T00:00:00Z"));
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await heartbeat(prisma, [USER], AT("2026-10-01T21:05:00Z"));

    expect(await markActiveIfQualified(prisma, USER)).toBe(false);
    expect(await lastActiveOf(USER)).toEqual(AT("2026-10-05T00:00:00Z"));
  });

  // 길드 임포트 전에 음성에 들어온 사람. 세션은 이미 기록됐고, 붙일 회원이 없을 뿐이다.
  it("is a no-op for a discord user who is not a member row yet", async () => {
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await heartbeat(prisma, [USER], AT("2026-10-01T21:05:00Z"));

    expect(await markActiveIfQualified(prisma, USER)).toBe(false);
  });

  it("uses the closed session's end time, not the call time", async () => {
    await member(USER, null);
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));
    await endSession(prisma, USER, AT("2026-10-01T21:30:00Z"));

    expect(await lastActiveOf(USER)).toEqual(AT("2026-10-01T21:30:00Z"));
  });
});

describe("heartbeat marks activity", () => {
  it("raises lastActiveAt for a member whose open session crossed the threshold", async () => {
    await member(USER, null);
    await startSession(prisma, USER, AT("2026-10-01T20:00:00Z"));

    await heartbeat(prisma, [USER], AT("2026-10-01T21:05:00Z"));

    expect(await lastActiveOf(USER)).toEqual(AT("2026-10-01T21:05:00Z"));
  });
});
```

- [ ] **Step 2: 테스트가 실패하는 것을 확인한다**

```bash
npx vitest run src/lib/voice-sessions.test.ts
```

Expected: FAIL — `markActiveIfQualified is not exported` / 새 테스트들이 떨어진다.

- [ ] **Step 3: 구현한다**

`apps/discord-bot/src/lib/voice-sessions.ts`의 import에 더한다:

```ts
import { sessionDurationMs, sessionEndedAt, VOICE_ACTIVE_SESSION_MINUTES } from "@lolpamin/core";
```

`startSession` 앞에 붙인다:

```ts
const VOICE_ACTIVE_SESSION_MS = VOICE_ACTIVE_SESSION_MINUTES * 60_000;

/**
 * 이 사람의 가장 최근 세션이 임계값을 넘겼으면 회원의 lastActiveAt을 그 세션의 끝으로
 * 올린다. 올렸으면 true.
 *
 * lastActiveAt을 **뒤로 당기지 않는다** — 경기 저장도 같은 컬럼을 올리므로, 어제
 * 내전을 뛴 사람이 지지난 주 음성 때문에 미활동으로 바뀌면 안 된다.
 *
 * 회원 행이 없으면 조용히 넘어간다. 길드 임포트 전에 음성에 들어온 사람이고, 세션은
 * 이미 기록됐다 — 나중에 임포트가 그 회원을 만들면 그때부터 이 갱신이 붙는다.
 */
export async function markActiveIfQualified(prisma: PrismaClient, discordUserId: string): Promise<boolean> {
  const session = await prisma.voiceSession.findFirst({
    where: { discordUserId },
    orderBy: { joinedAt: "desc" },
    select: { joinedAt: true, lastSeenAt: true, endedAt: true },
  });
  if (!session) return false;
  if (sessionDurationMs(session) < VOICE_ACTIVE_SESSION_MS) return false;

  const activeAt = sessionEndedAt(session);
  const result = await prisma.member.updateMany({
    where: {
      discordUserId,
      // 뒤로 당기지 않는다. lastActiveAt이 비어 있는 회원은 OR의 두 번째 가지로 잡는다.
      OR: [{ lastActiveAt: null }, { lastActiveAt: { lt: activeAt } }],
    },
    data: { lastActiveAt: activeAt },
  });

  return result.count > 0;
}
```

호출 시각을 인자로 받지 않는 것이 의도다 — 판단의 근거는 DB에 적힌 세션의 값이어야 하고, 핸들러가 들고 있는 시각과 어긋날 때 DB를 믿는다.

`endSession`과 `heartbeat` 끝에 호출을 더한다:

```ts
export async function endSession(prisma: PrismaClient, discordUserId: string, at: Date): Promise<void> {
  await prisma.voiceSession.updateMany({
    where: { discordUserId, endedAt: null },
    data: { endedAt: at, lastSeenAt: at },
  });

  await markActiveIfQualified(prisma, discordUserId);
}

export async function heartbeat(prisma: PrismaClient, discordUserIds: string[], at: Date): Promise<void> {
  if (discordUserIds.length === 0) return;

  await prisma.voiceSession.updateMany({
    where: { discordUserId: { in: discordUserIds }, endedAt: null },
    data: { lastSeenAt: at },
  });

  // 5분마다 한 번, 음성에 있는 사람 수만큼. 40명 모임에서 많아야 수십 건이다.
  for (const discordUserId of discordUserIds) {
    await markActiveIfQualified(prisma, discordUserId);
  }
}
```

- [ ] **Step 4: 테스트가 통과하는 것을 확인한다**

```bash
npx vitest run src/lib/voice-sessions.test.ts
```

Expected: PASS (20 tests).

주의: Task 2의 `endSession` 테스트 `"is a no-op when there is no open session"`은 이제 `markActiveIfQualified`도 거치지만 세션이 없어 `false`를 돌려주고 끝난다 — 여전히 통과해야 한다. 떨어지면 `markActiveIfQualified`의 `if (!session) return false;`를 확인한다.

- [ ] **Step 5: 커밋**

```bash
git add apps/discord-bot/src/lib/voice-sessions.ts apps/discord-bot/src/lib/voice-sessions.test.ts
git commit -m "feat(bot): raise lastActiveAt when a voice session passes the one-hour mark"
```

---

### Task 4: 봇 배선 — 인텐트, 음성 이벤트, 5분 하트비트, 기동 시 정리

**Files:**
- Modify: `apps/discord-bot/src/index.ts`

**Interfaces:**
- Consumes: `startSession`, `endSession`, `heartbeat`, `closeStaleSessions` (Task 2·3); `createClient(guildId)`, `reconcile()`, `SETTINGS_POLL_MS` (Phase 1 Task 4·5)
- Produces: 없음 (마무리 태스크)

- [ ] **Step 1: 인텐트를 더한다**

`apps/discord-bot/src/index.ts`의 `createClient`에서:

```ts
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
```

`GuildVoiceStates`는 특권 인텐트가 아니라 개발자 포털에서 따로 켤 필요가 없다.

- [ ] **Step 2: 음성 이벤트를 받는다**

import에 더한다:

```ts
import { closeStaleSessions, endSession, heartbeat, startSession } from "./lib/voice-sessions";
```

`createClient` 안, `Events.InteractionCreate` 핸들러 **앞**에 넣는다:

```ts
  client.on(Events.VoiceStateUpdate, async (before, after) => {
    const discordUserId = after.member?.id ?? before.member?.id;
    if (!discordUserId) return;

    const wasIn = before.channelId !== null;
    const isIn = after.channelId !== null;
    // 채널 이동(둘 다 채널 있음)은 아무것도 하지 않는다 — 재는 것은 "어느 방에
    // 있었나"가 아니라 "음성에 있었나"이고, 여기서 세션을 갈아치우면 한 시간짜리
    // 체류가 둘로 쪼개진다.
    if (wasIn === isIn) return;

    try {
      if (isIn) await startSession(prisma, discordUserId, new Date());
      else await endSession(prisma, discordUserId, new Date());
    } catch (error) {
      // 수집 실패로 봇이 죽으면 명령어까지 멈춘다. 한 건을 잃는 쪽이 낫다.
      console.error("Failed to record a voice state change:", error);
    }
  });
```

- [ ] **Step 3: 기동 시 열린 세션을 닫고 지금 음성에 있는 사람들로 새로 연다**

`createClient`의 `Events.ClientReady` 핸들러 안, 명령어 등록 **앞**에 넣는다:

```ts
    try {
      const closed = await closeStaleSessions(prisma);
      if (closed > 0) console.log(`Closed ${closed} voice sessions left open by the previous run`);

      const now = new Date();
      for (const guild of readyClient.guilds.cache.values()) {
        for (const state of guild.voiceStates.cache.values()) {
          if (state.channelId && state.member) await startSession(prisma, state.member.id, now);
        }
      }
    } catch (error) {
      console.error("Failed to reconcile voice sessions on startup:", error);
    }
```

- [ ] **Step 4: 5분 하트비트를 돌린다**

파일 위쪽, `SETTINGS_POLL_MS` import 근처에 상수를 둔다:

```ts
// 음성에 있는 사람들의 lastSeenAt을 갱신하는 간격. 이 값이 곧 "봇이 죽었을 때
// 세션 길이가 얼마나 과소 계상되는가"의 상한이다 — 5분이면 한 시간 판정에 영향이 없다.
const VOICE_HEARTBEAT_MS = 5 * 60_000;
```

`main()`의 `setInterval` 아래에 하나 더 둔다:

```ts
  setInterval(() => {
    void (async () => {
      try {
        if (!client || !client.isReady()) return;
        const now = new Date();
        const inVoice = new Set<string>();
        for (const guild of client.guilds.cache.values()) {
          for (const state of guild.voiceStates.cache.values()) {
            if (state.channelId && state.member) inVoice.add(state.member.id);
          }
        }
        await heartbeat(prisma, [...inVoice], now);
      } catch (error) {
        console.error("Voice heartbeat failed:", error);
      }
    })();
  }, VOICE_HEARTBEAT_MS);
```

- [ ] **Step 5: 봇 테스트가 여전히 통과하는지 확인한다**

```bash
npm run test --workspace=discord-bot
```

Expected: PASS.

- [ ] **Step 6: 손으로 확인한다**

```bash
npm run dev --workspace=discord-bot
```

디스코드 서버에서 직접 음성 채널에 들어갔다 나오며 DB를 본다:

```bash
docker compose exec postgres psql -U lolpamin lolpamin -c 'select "discordUserId", "joinedAt", "lastSeenAt", "endedAt" from "VoiceSession" order by "joinedAt" desc limit 10;'
```

1. **입장** → `endedAt`이 null인 행이 하나 생기고 `joinedAt = lastSeenAt`이다.
2. **다른 음성 채널로 이동** → 행이 늘지 않고 `joinedAt`도 그대로다.
3. **5분 기다린다** → `lastSeenAt`만 앞으로 간다.
4. **퇴장** → `endedAt`이 채워진다.
5. **다시 입장한 채로 봇을 Ctrl+C로 죽이고 다시 띄운다** → 로그에 `Closed 1 voice sessions left open by the previous run`이 뜨고, 옛 행은 `endedAt = lastSeenAt`으로 닫히며 새 행이 하나 열린다.
6. **한 시간 이상 머무른 뒤** `Member.lastActiveAt`을 본다:

```bash
docker compose exec postgres psql -U lolpamin lolpamin -c 'select "discordHandle", "lastActiveAt" from "Member" where "discordUserId" is not null order by "lastActiveAt" desc nulls last limit 5;'
```

→ 그 회원의 `lastActiveAt`이 오늘로 올라와 있다. (한 시간을 기다리기 어려우면 5번까지만 확인하고, `VOICE_ACTIVE_SESSION_MINUTES`를 잠깐 `1`로 바꿔 확인한 뒤 되돌린다 — 되돌리는 것을 잊지 말 것.)

- [ ] **Step 7: 커밋**

```bash
git add apps/discord-bot/src/index.ts
git commit -m "feat(bot): collect voice sessions from the gateway with a five-minute heartbeat"
```

---

### Task 5: 배포하고 데이터가 쌓이기 시작하는지 확인한다

**Files:** 없음 (운영 작업)

**Interfaces:**
- Consumes: Task 1~4 전부
- Produces: Phase 3이 올라갈 때 참고할 실제 음성 데이터

- [ ] **Step 1: 전체 테스트를 돌린다**

```bash
npm test
```

Expected: 모든 워크스페이스 PASS.

- [ ] **Step 2: 배포한다**

`CLAUDE.md`의 배포 절차대로:

```bash
git archive main | ssh -i "$KEY" -p "$PORT" "$USER@$IP" 'tar x -C ~/lolpamin'
ssh ... 'cd ~/lolpamin && sudo docker compose -f docker-compose.prod.yml build'
ssh ... 'cd ~/lolpamin && sudo docker compose -f docker-compose.prod.yml up -d'
```

(대시보드 컨테이너의 `CMD`가 `prisma migrate deploy`를 돌려 `VoiceSession` 테이블을 만든다.)

- [ ] **Step 3: 봇 로그를 확인한다**

```bash
ssh ... 'cd ~/lolpamin && sudo docker compose -f docker-compose.prod.yml logs --tail=50 discord-bot'
```

Expected: `Logged in as ...`와 `Registered 5 guild commands`. 음성 관련 에러가 없어야 한다.

- [ ] **Step 4: 하루 뒤 수집 상태를 확인한다**

```bash
ssh ... 'cd ~/lolpamin && sudo docker compose -f docker-compose.prod.yml exec -T postgres psql -U lolpamin lolpamin -c "select count(*) as sessions, count(*) filter (where \"endedAt\" is null) as still_open, count(distinct \"discordUserId\") as people from \"VoiceSession\";"'
```

Expected: `sessions`가 0보다 크고, `still_open`이 지금 음성에 있는 사람 수와 맞는다.

**Phase 3은 여기서 며칠 더 지나 음성 데이터가 쌓인 뒤에 올린다.** 그래야 카톡을 들어내는 순간 `/inactive`가 "전원 미활동"으로 시작하지 않는다.

- [ ] **Step 5: `CLAUDE.md`에 수집을 기록한다**

`## Domain model and its non-obvious rules` 절 끝에 추가:

```markdown
봇은 디스코드 음성 채널 체류를 `VoiceSession`에 기록한다 — 읽기 전용이던 봇이 DB에
쓰는 유일한 곳이다. 한 행이 체류 한 번이고 길이는 `(endedAt ?? lastSeenAt) - joinedAt`.
봇이 5분마다 `lastSeenAt`을 갱신하므로 봇이 죽어 `endedAt`을 못 남긴 세션도 길이가
무한히 자라지 않고, 기동할 때 `closeStaleSessions`가 그런 세션을 마지막 하트비트로
닫는다. 채널 이동은 같은 세션으로 본다 — 재는 것은 "어느 방"이 아니라 "음성에
있었는가"다. 연속 `VOICE_ACTIVE_SESSION_MINUTES`(60분)를 넘긴 체류는 그 회원의
`lastActiveAt`을 세션의 끝으로 올린다(뒤로 당기지는 않는다 — 경기 저장도 같은 컬럼을
올린다). 회원 FK가 없어서, 길드 임포트 전에 음성에 들어온 사람의 세션도 남는다.
```

- [ ] **Step 6: 커밋**

```bash
git add CLAUDE.md
git commit -m "docs: record how voice sessions are collected and bounded"
```

---

## 완료 기준

- `npm test`가 모든 워크스페이스에서 통과한다.
- 운영 봇이 음성 입·퇴장과 5분 하트비트를 `VoiceSession`에 남기고 있다.
- 봇을 재시작해도 열린 세션이 마지막 하트비트에서 닫힌다.
- 연속 한 시간을 머문 회원의 `Member.lastActiveAt`이 올라간다.
- `/inactive`는 아직 `MentionLog` 기반으로 그대로 돈다 — 이 Phase는 화면을 바꾸지 않는다.
