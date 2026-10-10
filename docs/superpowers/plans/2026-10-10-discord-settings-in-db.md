# 디스코드 설정의 DB 이전 Implementation Plan (Phase 1/3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 디스코드 앱 ID·서버 ID·봇 토큰을 `.env`에서 빼내 DB 싱글턴에 두고 `/admins`에서 편집할 수 있게 만든다. 서버에 SSH로 들어가지 않고도 이 시스템을 새 디스코드 서버에 붙일 수 있는 것이 목표다.

**Architecture:** `DiscordSetting` 싱글턴 한 행(`MmrSetting`과 같은 모양). 대시보드는 토큰을 돌려주지 않는 조회 함수와 토큰을 포함하는 조회 함수를 **따로** 둬서 토큰이 클라이언트로 새는 길을 구조적으로 막는다. 봇은 기동 시 이 행을 읽고, 비어 있으면 죽지 않고 30초마다 다시 읽다가 값이 들어오면 로그인한다. 로그인 뒤에도 계속 폴링해 값이 바뀌면 재접속한다. 슬래시 명령어는 봇이 `ClientReady`에서 스스로 등록한다.

**Tech Stack:** Next.js 14 App Router (서버 액션), Prisma + Postgres, discord.js v14, vitest (실제 Postgres 테스트 DB).

**Spec:** `docs/superpowers/specs/2026-10-10-discord-only-migration-design.md` (§3)

## Global Constraints

- UI 문구·에러 메시지는 **한글**. 코드·식별자·주석·커밋 메시지는 **영어**.
- DB를 건드리는 로직은 `apps/dashboard/lib/{queries,mutations}/`에 두고 **`prisma`를 첫 인자로 받는다**. 순수 도메인 로직은 `packages/core`에 단위 테스트와 함께 둔다.
- 모든 DB 테스트 파일은 `DATABASE_URL_TEST`가 없으면 던지는 가드로 시작한다. 가드 없이 돌리면 `resetDatabase()`가 개발 DB를 지운다.
- `apps/dashboard/vitest.config.ts`와 `apps/discord-bot/vitest.config.ts`의 `fileParallelism: false`는 건드리지 않는다.
- 봇은 대시보드의 `lib/`를 import할 수 없다(다른 앱). 필요한 조회는 `apps/discord-bot/src/lib/`에 다시 세운다 — `get-game-count.ts`가 그 선례다.
- DB를 읽는 페이지는 `export const dynamic = "force-dynamic"`를 선언한다.
- 싱글턴 행의 id는 문자열 `"singleton"` 고정(`MMR_SETTING_ID` 선례).
- 이 Phase는 **카톡을 전혀 건드리지 않는다.** 카톡 제거는 Phase 3이다.

## Review Focus

- **토큰 칸을 비운 채 서버 ID만 고치고 저장** → 토큰이 지워지면 봇이 죽는다. 빈 입력은 "변경 없음"이어야 하고, 삭제는 별도 버튼으로만. (Task 2)
- **`getDiscordSettingsStatus`가 토큰 문자열을 포함해 돌려주는 것** → `/admins`의 서버 렌더 HTML에 봇 토큰이 그대로 실린다. (Task 1)
- **앱 ID·서버 ID에 공백·줄바꿈이 섞인 붙여넣기** → 포털에서 복사하면 흔하다. trim하고 숫자만 허용해야 한다. (Task 2)
- **틀린 토큰이 저장된 상태** → 봇이 로그인 실패로 크래시 루프에 빠지면 안 되고, 다음 폴링까지 기다려야 한다. (Task 4)
- **설정이 전혀 없는 새 DB에서 봇 기동** → `REQUIRED_ENV_VARS` throw가 사라졌으니 죽지 않고 대기해야 한다. (Task 4)

---

### Task 1: `DiscordSetting` 싱글턴과 읽기 함수 둘

**Files:**
- Modify: `packages/db/prisma/schema.prisma`
- Modify: `packages/db/src/test-utils.ts`
- Create: `apps/dashboard/lib/queries/discord-settings.ts`
- Test: `apps/dashboard/lib/queries/discord-settings.test.ts`

**Interfaces:**
- Consumes: 없음 (첫 태스크)
- Produces:
  - `DISCORD_SETTING_ID: string` (= `"singleton"`)
  - `interface DiscordSettingsStatus { appId: string | null; guildId: string | null; tokenSet: boolean; updatedAt: Date | null; updatedById: string | null }`
  - `interface DiscordCredentials { appId: string | null; guildId: string | null; token: string | null }`
  - `getDiscordSettingsStatus(prisma: DiscordSettingReader): Promise<DiscordSettingsStatus>`
  - `getDiscordCredentials(prisma: DiscordSettingReader): Promise<DiscordCredentials>`
  - `type DiscordSettingReader = PrismaClient | Prisma.TransactionClient`

- [ ] **Step 1: 스키마에 모델을 추가한다**

`packages/db/prisma/schema.prisma`의 `model MmrSetting { ... }` 블록 **바로 뒤**에 붙인다:

```prisma
// 디스코드 연결 설정. MmrSetting과 같은 싱글턴(id는 DISCORD_SETTING_ID로 고정).
// SiteSetting에 합치지 않는 이유는 token 때문이다 — 그 행은 브랜딩·테마 조회가
// 통째로 읽어 가는데 거기에 토큰이 섞이면 언젠가 클라이언트 컴포넌트의 props로
// 흘러나간다. 테이블을 나누면 그 실수가 구조적으로 불가능해진다.
model DiscordSetting {
  id       String  @id
  appId    String?
  guildId  String?
  // 봇 토큰. 평문이다 — 암호화하려면 키가 또 .env에 살아야 하는데 .env를 없애는 것이
  // 이 변경의 목적이라 자기모순이다. 대신 화면으로 되돌려 보내지 않는다
  // (getDiscordSettingsStatus 참고).
  token    String?

  updatedAt   DateTime @updatedAt
  updatedById String?
}
```

- [ ] **Step 2: 마이그레이션과 클라이언트를 생성한다**

```bash
npm run migrate --workspace=@lolpamin/db -- --name add_discord_setting
npm run generate --workspace=@lolpamin/db
```

Expected: `packages/db/prisma/migrations/<timestamp>_add_discord_setting/migration.sql`이 생기고 `CREATE TABLE "DiscordSetting"`을 담고 있다.

- [ ] **Step 3: `resetDatabase`가 새 테이블을 비우게 한다**

`packages/db/src/test-utils.ts`의 `homeBanner.deleteMany()` 줄 다음에 추가:

```ts
  await client.discordSetting.deleteMany();
```

- [ ] **Step 4: 실패하는 테스트를 쓴다**

Create `apps/dashboard/lib/queries/discord-settings.test.ts`:

```ts
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { DISCORD_SETTING_ID, getDiscordCredentials, getDiscordSettingsStatus } from "./discord-settings";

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

async function seed(data: { appId?: string | null; guildId?: string | null; token?: string | null }) {
  await prisma.discordSetting.create({
    data: {
      id: DISCORD_SETTING_ID,
      appId: data.appId ?? null,
      guildId: data.guildId ?? null,
      token: data.token ?? null,
    },
  });
}

describe("getDiscordSettingsStatus", () => {
  it("reports an unconfigured install instead of throwing", async () => {
    expect(await getDiscordSettingsStatus(prisma)).toEqual({
      appId: null,
      guildId: null,
      tokenSet: false,
      updatedAt: null,
      updatedById: null,
    });
  });

  it("never returns the token string itself", async () => {
    await seed({ appId: "123", guildId: "456", token: "super-secret-bot-token" });

    const status = await getDiscordSettingsStatus(prisma);

    expect(status.tokenSet).toBe(true);
    expect(JSON.stringify(status)).not.toContain("super-secret-bot-token");
  });

  it("treats an empty-string token as not set", async () => {
    await seed({ appId: "123", guildId: "456", token: "" });

    expect((await getDiscordSettingsStatus(prisma)).tokenSet).toBe(false);
  });
});

describe("getDiscordCredentials", () => {
  it("returns nulls when nothing is configured", async () => {
    expect(await getDiscordCredentials(prisma)).toEqual({ appId: null, guildId: null, token: null });
  });

  it("returns the token for the server-side callers that need it", async () => {
    await seed({ appId: "123", guildId: "456", token: "super-secret-bot-token" });

    expect(await getDiscordCredentials(prisma)).toEqual({
      appId: "123",
      guildId: "456",
      token: "super-secret-bot-token",
    });
  });

  it("normalises an empty-string token to null so callers only check for null", async () => {
    await seed({ appId: "123", guildId: "456", token: "" });

    expect((await getDiscordCredentials(prisma)).token).toBeNull();
  });
});
```

- [ ] **Step 5: 테스트가 실패하는 것을 확인한다**

```bash
npx vitest run lib/queries/discord-settings.test.ts
```
(cwd = `apps/dashboard`)

Expected: FAIL — `Failed to resolve import "./discord-settings"`.

- [ ] **Step 6: 최소 구현을 쓴다**

Create `apps/dashboard/lib/queries/discord-settings.ts`:

```ts
import type { Prisma, PrismaClient } from "@lolpamin/db";

// 설정 행은 하나뿐이고 id가 고정이다(MMR_SETTING_ID와 같은 규칙). 다른 id로 들어간
// 행은 설정이 아니므로 읽지 않는다.
export const DISCORD_SETTING_ID = "singleton";

export type DiscordSettingReader = PrismaClient | Prisma.TransactionClient;

/** /admins 화면이 보는 모양. token 필드가 아예 없다는 것이 이 타입의 요점이다. */
export interface DiscordSettingsStatus {
  appId: string | null;
  guildId: string | null;
  tokenSet: boolean;
  updatedAt: Date | null;
  updatedById: string | null;
}

/** 실제로 디스코드에 붙는 서버 측 호출자만 쓴다. 클라이언트 컴포넌트로 넘기지 않는다. */
export interface DiscordCredentials {
  appId: string | null;
  guildId: string | null;
  token: string | null;
}

// 빈 문자열은 "설정 안 됨"과 같다. 폼이 빈 칸을 보내거나 사람이 공백만 넣는 일이
// 흔해서, 호출자마다 "null인가 빈 문자열인가"를 따지지 않도록 여기서 null로 접는다.
function orNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/**
 * 설정의 "있는가/없는가"만 돌려준다. **토큰 문자열은 절대 포함하지 않는다** —
 * 이 값은 /admins의 서버 컴포넌트가 클라이언트 패널에 props로 넘기므로, 토큰이
 * 섞이면 그대로 HTML에 실려 나간다.
 */
export async function getDiscordSettingsStatus(prisma: DiscordSettingReader): Promise<DiscordSettingsStatus> {
  const row = await prisma.discordSetting.findUnique({ where: { id: DISCORD_SETTING_ID } });
  if (!row) return { appId: null, guildId: null, tokenSet: false, updatedAt: null, updatedById: null };
  return {
    appId: orNull(row.appId),
    guildId: orNull(row.guildId),
    tokenSet: orNull(row.token) !== null,
    updatedAt: row.updatedAt,
    updatedById: row.updatedById,
  };
}

/** 토큰까지 돌려준다. 디스코드 API를 실제로 부르는 서버 액션·배치만 호출한다. */
export async function getDiscordCredentials(prisma: DiscordSettingReader): Promise<DiscordCredentials> {
  const row = await prisma.discordSetting.findUnique({ where: { id: DISCORD_SETTING_ID } });
  if (!row) return { appId: null, guildId: null, token: null };
  return { appId: orNull(row.appId), guildId: orNull(row.guildId), token: orNull(row.token) };
}
```

- [ ] **Step 7: 테스트가 통과하는 것을 확인한다**

```bash
npx vitest run lib/queries/discord-settings.test.ts
```

Expected: PASS (7 tests).

- [ ] **Step 8: 커밋**

```bash
git add packages/db/prisma/schema.prisma packages/db/prisma/migrations packages/db/src/test-utils.ts apps/dashboard/lib/queries/discord-settings.ts apps/dashboard/lib/queries/discord-settings.test.ts
git commit -m "feat(db): add DiscordSetting singleton and its two readers"
```

---

### Task 2: 설정 검증과 저장

**Files:**
- Create: `packages/core/src/discord-settings.ts`
- Test: `packages/core/src/discord-settings.test.ts`
- Modify: `packages/core/src/index.ts`
- Create: `apps/dashboard/lib/mutations/set-discord-settings.ts`
- Test: `apps/dashboard/lib/mutations/set-discord-settings.test.ts`

**Interfaces:**
- Consumes: `DISCORD_SETTING_ID`, `getDiscordCredentials`, `getDiscordSettingsStatus` (Task 1)
- Produces:
  - `interface DiscordSettingsInput { appId: string | null; guildId: string | null }`
  - `validateDiscordSettings(input: DiscordSettingsInput): string[]` — 한글 에러 메시지 배열, 빈 배열이면 통과
  - `class DiscordSettingsValidationError extends Error { readonly errors: string[] }`
  - `interface SetDiscordSettingsInput { appId: string | null; guildId: string | null; token?: string | null; updatedById?: string | null }`
  - `setDiscordSettings(prisma: PrismaClient, input: SetDiscordSettingsInput): Promise<void>`
  - `clearDiscordToken(prisma: PrismaClient, updatedById: string | null): Promise<void>`

- [ ] **Step 1: 검증기의 실패하는 테스트를 쓴다**

Create `packages/core/src/discord-settings.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { validateDiscordSettings } from "./discord-settings";

describe("validateDiscordSettings", () => {
  it("accepts a fully blank form — an install can be reset to unconfigured", () => {
    expect(validateDiscordSettings({ appId: null, guildId: null })).toEqual([]);
  });

  it("accepts plain snowflake ids", () => {
    expect(validateDiscordSettings({ appId: "1234567890123456789", guildId: "9876543210987654321" })).toEqual([]);
  });

  it("rejects an app id that is not all digits", () => {
    expect(validateDiscordSettings({ appId: "abc123", guildId: null })).toEqual([
      "앱 ID는 숫자만 입력해 주세요",
    ]);
  });

  it("rejects a guild id that is not all digits", () => {
    expect(validateDiscordSettings({ appId: null, guildId: "서버-1" })).toEqual([
      "서버 ID는 숫자만 입력해 주세요",
    ]);
  });

  it("reports both problems at once so the admin fixes them in one pass", () => {
    expect(validateDiscordSettings({ appId: "x", guildId: "y" })).toEqual([
      "앱 ID는 숫자만 입력해 주세요",
      "서버 ID는 숫자만 입력해 주세요",
    ]);
  });

  it("rejects an id that is implausibly short for a snowflake", () => {
    expect(validateDiscordSettings({ appId: "123", guildId: null })).toEqual([
      "앱 ID가 너무 짧습니다 — 개발자 포털의 Application ID를 그대로 붙여넣어 주세요",
    ]);
  });
});
```

- [ ] **Step 2: 테스트가 실패하는 것을 확인한다**

```bash
npx vitest run src/discord-settings.test.ts
```
(cwd = `packages/core`)

Expected: FAIL — `Failed to resolve import "./discord-settings"`.

- [ ] **Step 3: 검증기를 구현한다**

Create `packages/core/src/discord-settings.ts`:

```ts
export interface DiscordSettingsInput {
  appId: string | null;
  guildId: string | null;
}

// 디스코드의 snowflake는 10진수 문자열이고 2015년 이후 생성분은 17자리 이상이다.
// 길이를 보는 이유는 "복사하다 잘린 값"이 숫자 검사만으로는 통과해 버리기 때문이다.
const MIN_SNOWFLAKE_LENGTH = 17;

function checkSnowflake(label: string, value: string | null): string[] {
  if (value === null || value === "") return [];
  if (!/^\d+$/.test(value)) return [`${label}는 숫자만 입력해 주세요`];
  if (value.length < MIN_SNOWFLAKE_LENGTH) {
    return [`${label}가 너무 짧습니다 — 개발자 포털의 Application ID를 그대로 붙여넣어 주세요`];
  }
  return [];
}

/**
 * 저장 전에 거르는 값. 토큰은 검사하지 않는다 — 토큰의 유일한 진짜 검증은 디스코드에
 * 붙어 보는 것이고, 형식을 추측해서 막으면 디스코드가 형식을 바꿀 때 멀쩡한 토큰이
 * 거부된다. 비어 있는 것은 오류가 아니다. 설정을 "아직 안 함"으로 되돌릴 수 있어야 한다.
 */
export function validateDiscordSettings(input: DiscordSettingsInput): string[] {
  return [...checkSnowflake("앱 ID", input.appId), ...checkSnowflake("서버 ID", input.guildId)];
}
```

- [ ] **Step 4: 검증기 테스트가 통과하는 것을 확인한다**

```bash
npx vitest run src/discord-settings.test.ts
```

Expected: PASS (6 tests).

주의: Step 3의 에러 문구 "앱 ID가 너무 짧습니다 — 개발자 포털의 Application ID를 그대로 붙여넣어 주세요"는 `서버 ID`일 때 "서버 ID가 너무 짧습니다 — 개발자 포털의 Application ID를…"가 되어 어색하다. 테스트는 `appId`만 길이를 검사하므로 통과하지만, 문구를 라벨에 맞게 둘로 나눈다:

```ts
function checkSnowflake(label: string, hint: string, value: string | null): string[] {
  if (value === null || value === "") return [];
  if (!/^\d+$/.test(value)) return [`${label}는 숫자만 입력해 주세요`];
  if (value.length < MIN_SNOWFLAKE_LENGTH) return [`${label}가 너무 짧습니다 — ${hint}`];
  return [];
}

export function validateDiscordSettings(input: DiscordSettingsInput): string[] {
  return [
    ...checkSnowflake("앱 ID", "개발자 포털의 Application ID를 그대로 붙여넣어 주세요", input.appId),
    ...checkSnowflake("서버 ID", "디스코드에서 서버를 우클릭해 「서버 ID 복사」한 값을 붙여넣어 주세요", input.guildId),
  ];
}
```

테스트를 다시 돌려 여전히 PASS인지 확인한다.

- [ ] **Step 5: core의 공개 목록에 더한다**

`packages/core/src/index.ts`의 `export * from "./theme";` 줄 다음에 추가:

```ts
export * from "./discord-settings";
```

- [ ] **Step 6: 저장 뮤테이션의 실패하는 테스트를 쓴다**

Create `apps/dashboard/lib/mutations/set-discord-settings.test.ts`:

```ts
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { getDiscordCredentials, getDiscordSettingsStatus } from "../queries/discord-settings";
import { clearDiscordToken, setDiscordSettings } from "./set-discord-settings";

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

const APP_ID = "1234567890123456789";
const GUILD_ID = "9876543210987654321";

describe("setDiscordSettings", () => {
  it("creates the singleton row on the first save", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: "admin-1" });

    expect(await getDiscordCredentials(prisma)).toEqual({ appId: APP_ID, guildId: GUILD_ID, token: "tok-1" });
    expect((await getDiscordSettingsStatus(prisma)).updatedById).toBe("admin-1");
  });

  it("overwrites the same row instead of adding another", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: "admin-1" });
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-2", updatedById: "admin-2" });

    expect(await prisma.discordSetting.count()).toBe(1);
    expect((await getDiscordCredentials(prisma)).token).toBe("tok-2");
  });

  // 이 테스트가 이 파일의 요점이다. 토큰은 화면에 안 보이므로, 빈 칸을 삭제로 치면
  // 서버 ID만 고치려던 관리자가 자기가 무엇을 지웠는지도 모른 채 봇을 죽인다.
  it("keeps the stored token when the token field is left blank", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: "admin-1" });

    await setDiscordSettings(prisma, { appId: APP_ID, guildId: "1111111111111111111", token: "", updatedById: "admin-1" });

    expect(await getDiscordCredentials(prisma)).toEqual({
      appId: APP_ID,
      guildId: "1111111111111111111",
      token: "tok-1",
    });
  });

  it("keeps the stored token when the token field is omitted entirely", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: "admin-1" });

    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, updatedById: "admin-1" });

    expect((await getDiscordCredentials(prisma)).token).toBe("tok-1");
  });

  it("trims whitespace pasted along with the ids", async () => {
    await setDiscordSettings(prisma, {
      appId: `  ${APP_ID}\n`,
      guildId: ` ${GUILD_ID} `,
      token: "  tok-1  ",
      updatedById: null,
    });

    expect(await getDiscordCredentials(prisma)).toEqual({ appId: APP_ID, guildId: GUILD_ID, token: "tok-1" });
  });

  it("rejects an invalid id and writes nothing", async () => {
    await expect(
      setDiscordSettings(prisma, { appId: "not-a-number", guildId: null, token: "tok-1", updatedById: null })
    ).rejects.toThrow("앱 ID는 숫자만 입력해 주세요");

    expect(await prisma.discordSetting.count()).toBe(0);
  });

  it("lets an admin blank the ids to return the install to unconfigured", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: null });

    await setDiscordSettings(prisma, { appId: null, guildId: null, updatedById: null });

    const credentials = await getDiscordCredentials(prisma);
    expect(credentials.appId).toBeNull();
    expect(credentials.guildId).toBeNull();
    // 토큰은 명시적으로 지우는 경로로만 사라진다.
    expect(credentials.token).toBe("tok-1");
  });
});

describe("clearDiscordToken", () => {
  it("removes only the token and leaves the ids alone", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: null });

    await clearDiscordToken(prisma, "admin-9");

    expect(await getDiscordCredentials(prisma)).toEqual({ appId: APP_ID, guildId: GUILD_ID, token: null });
    expect((await getDiscordSettingsStatus(prisma)).updatedById).toBe("admin-9");
  });

  it("is a no-op when nothing has ever been saved", async () => {
    await clearDiscordToken(prisma, "admin-9");

    expect(await prisma.discordSetting.count()).toBe(0);
  });
});
```

- [ ] **Step 7: 테스트가 실패하는 것을 확인한다**

```bash
npx vitest run lib/mutations/set-discord-settings.test.ts
```
(cwd = `apps/dashboard`)

Expected: FAIL — `Failed to resolve import "./set-discord-settings"`.

- [ ] **Step 8: 뮤테이션을 구현한다**

Create `apps/dashboard/lib/mutations/set-discord-settings.ts`:

```ts
import { validateDiscordSettings } from "@lolpamin/core";
import type { PrismaClient } from "@lolpamin/db";
import { DISCORD_SETTING_ID } from "../queries/discord-settings";

/** 검증에서 막힌 경우. 메시지들은 그대로 화면에 보여줘도 되는 한글이다. */
export class DiscordSettingsValidationError extends Error {
  constructor(readonly errors: string[]) {
    super(errors.join("\n"));
    this.name = "DiscordSettingsValidationError";
  }
}

export interface SetDiscordSettingsInput {
  appId: string | null;
  guildId: string | null;
  /**
   * 생략하거나 빈 문자열이면 **저장된 토큰을 그대로 둔다.** 삭제가 아니다 —
   * 토큰은 화면에 안 보이므로, 빈 칸을 삭제로 치면 서버 ID만 고치려던 관리자가
   * 자기가 무엇을 지웠는지도 모른 채 봇을 죽인다. 삭제는 clearDiscordToken으로만 한다.
   */
  token?: string | null;
  updatedById?: string | null;
}

function trimOrNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

export async function setDiscordSettings(prisma: PrismaClient, input: SetDiscordSettingsInput): Promise<void> {
  const appId = trimOrNull(input.appId);
  const guildId = trimOrNull(input.guildId);

  const errors = validateDiscordSettings({ appId, guildId });
  if (errors.length > 0) throw new DiscordSettingsValidationError(errors);

  const token = trimOrNull(input.token);
  const updatedById = input.updatedById ?? null;

  await prisma.discordSetting.upsert({
    where: { id: DISCORD_SETTING_ID },
    create: { id: DISCORD_SETTING_ID, appId, guildId, token, updatedById },
    // token은 새 값이 들어왔을 때만 덮는다. 아래 스프레드가 비어 있으면 기존 값이 남는다.
    update: { appId, guildId, updatedById, ...(token === null ? {} : { token }) },
  });
}

/** 토큰만 지운다. 「토큰 지우기」 버튼의 유일한 경로다. */
export async function clearDiscordToken(prisma: PrismaClient, updatedById: string | null): Promise<void> {
  await prisma.discordSetting.updateMany({
    where: { id: DISCORD_SETTING_ID },
    data: { token: null, updatedById },
  });
}
```

- [ ] **Step 9: 테스트가 통과하는 것을 확인한다**

```bash
npx vitest run lib/mutations/set-discord-settings.test.ts
npx vitest run src/discord-settings.test.ts   # cwd = packages/core
```

Expected: 둘 다 PASS.

- [ ] **Step 10: 커밋**

```bash
git add packages/core/src/discord-settings.ts packages/core/src/discord-settings.test.ts packages/core/src/index.ts apps/dashboard/lib/mutations/set-discord-settings.ts apps/dashboard/lib/mutations/set-discord-settings.test.ts
git commit -m "feat(dashboard): validate and persist Discord settings, keeping a blank token field a no-op"
```

---

### Task 3: `/admins`의 디스코드 패널과 설정 안내 레이어

**Files:**
- Modify: `apps/dashboard/app/admins/actions.ts`
- Create: `apps/dashboard/components/DiscordPanel.tsx`
- Create: `apps/dashboard/components/DiscordSetupGuide.tsx`
- Modify: `apps/dashboard/app/admins/page.tsx`

**Interfaces:**
- Consumes: `getDiscordSettingsStatus`, `DiscordSettingsStatus` (Task 1); `setDiscordSettings`, `clearDiscordToken`, `DiscordSettingsValidationError` (Task 2)
- Produces:
  - `setDiscordSettingsAction(formData: FormData): Promise<{ error: string | null }>`
  - `clearDiscordTokenAction(): Promise<{ error: string | null }>`
  - `DiscordPanel({ status, updatedLabel }: { status: DiscordSettingsStatus; updatedLabel: string | null })`
  - `DiscordSetupGuide({ open, onClose }: { open: boolean; onClose: () => void })`

- [ ] **Step 1: 서버 액션 둘을 더한다**

`apps/dashboard/app/admins/actions.ts`의 import 블록에 추가:

```ts
import {
  DiscordSettingsValidationError,
  clearDiscordToken,
  setDiscordSettings,
} from "@/lib/mutations/set-discord-settings";
```

파일 끝에 추가:

```ts
export async function setDiscordSettingsAction(formData: FormData): Promise<AdminActionResult> {
  const acting = await requireAdmin();

  try {
    await setDiscordSettings(prisma, {
      appId: String(formData.get("appId") ?? ""),
      guildId: String(formData.get("guildId") ?? ""),
      token: String(formData.get("token") ?? ""),
      updatedById: acting.id,
    });
  } catch (error) {
    if (error instanceof DiscordSettingsValidationError) return { error: error.errors.join("\n") };
    return { error: "디스코드 설정을 저장하지 못했습니다" };
  }

  revalidatePath("/admins");
  return { error: null };
}

export async function clearDiscordTokenAction(): Promise<AdminActionResult> {
  const acting = await requireAdmin();

  try {
    await clearDiscordToken(prisma, acting.id);
  } catch {
    return { error: "토큰을 지우지 못했습니다" };
  }

  revalidatePath("/admins");
  return { error: null };
}
```

- [ ] **Step 2: 안내 레이어 컴포넌트를 만든다**

Create `apps/dashboard/components/DiscordSetupGuide.tsx`:

```tsx
"use client";

// /admins의 디스코드 패널에서 여는 설명 레이어. 이 시스템을 새 모임에 붙이는 사람은
// 디스코드 개발자 포털을 처음 보는 경우가 많아, 어디서 무엇을 복사하는지를 화면
// 안에서 끝내야 한다 — 서버에 들어가지 않고 붙이는 것이 이 기능의 목적이기 때문이다.

const STEPS: Array<{ title: string; body: string }> = [
  {
    title: "1. 애플리케이션 만들기",
    body: "discord.com/developers/applications 에서 New Application을 누르고 이름을 정합니다. 만들어진 화면의 Application ID가 「앱 ID」입니다.",
  },
  {
    title: "2. 봇 토큰 받기",
    body: "왼쪽 Bot 탭 → Reset Token → 나온 문자열이 「봇 토큰」입니다. 이 값은 그 자리에서 한 번만 보이므로 바로 복사해 붙여넣으세요.",
  },
  {
    title: "3. 인텐트 켜기",
    body: "같은 Bot 탭의 Privileged Gateway Intents에서 Server Members Intent를 켭니다. 회원 명단을 불러오는 데 필요합니다.",
  },
  {
    title: "4. 서버에 초대하기",
    body: "OAuth2 → URL Generator에서 scopes의 bot과 applications.commands를 고릅니다. 추가 권한은 필요 없습니다. 아래에 생긴 URL을 열어 모임 서버를 고르면 봇이 들어옵니다.",
  },
  {
    title: "5. 서버 ID 복사하기",
    body: "디스코드 앱의 설정 → 고급 → 개발자 모드를 켠 뒤, 서버 아이콘을 우클릭해 「서버 ID 복사」를 누릅니다. 그 값이 「서버 ID」입니다.",
  },
];

export function DiscordSetupGuide({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      role="dialog"
      aria-modal="true"
      aria-label="디스코드 설정값 받는 법"
      onClick={onClose}
    >
      <div
        className="max-h-full w-full max-w-xl overflow-y-auto rounded-xl border border-ink/[.06] bg-surface"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-ink/[.06] px-5 py-3.5">
          <h2 className="m-0 text-[14.5px] font-bold">설정값 받는 법</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-ink/[.09] px-2.5 py-1 text-[12.5px] hover:border-ink/[.2]"
          >
            닫기
          </button>
        </div>
        <ol className="m-0 flex list-none flex-col gap-4 p-5">
          {STEPS.map((step) => (
            <li key={step.title}>
              <div className="text-[13.5px] font-bold">{step.title}</div>
              <p className="m-0 mt-1 text-[12.5px] leading-relaxed text-faint">{step.body}</p>
            </li>
          ))}
        </ol>
        <p className="m-0 border-t border-ink/[.06] px-5 py-3.5 text-[12.5px] text-faint">
          저장하면 30초 안에 봇이 접속하고 슬래시 명령어를 등록합니다. 바로 안 되면 토큰을 다시 확인해 주세요.
        </p>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: 설정 패널 컴포넌트를 만든다**

Create `apps/dashboard/components/DiscordPanel.tsx`:

```tsx
"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { DiscordSettingsStatus } from "@/lib/queries/discord-settings";
import { clearDiscordTokenAction, setDiscordSettingsAction } from "@/app/admins/actions";
import { DiscordSetupGuide } from "./DiscordSetupGuide";

// 토큰 칸은 늘 비어서 시작한다. 저장된 값을 되불러오지 않는 것이 요점이다 —
// getDiscordSettingsStatus가 애초에 토큰 문자열을 주지 않는다. 빈 칸으로 저장하면
// 기존 토큰이 그대로 남고(setDiscordSettings 참고), 지우는 것은 아래 버튼뿐이다.
export function DiscordPanel({
  status,
  updatedLabel,
}: {
  status: DiscordSettingsStatus;
  updatedLabel: string | null;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [isPending, startTransition] = useTransition();

  function save(formData: FormData) {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const result = await setDiscordSettingsAction(formData);
      if (result.error) {
        setError(result.error);
        return;
      }
      setSaved(true);
      router.refresh();
    });
  }

  function clearToken() {
    setError(null);
    startTransition(async () => {
      const result = await clearDiscordTokenAction();
      setConfirmingClear(false);
      if (result.error) {
        setError(result.error);
        return;
      }
      router.refresh();
    });
  }

  return (
    <section className="rounded-xl border border-ink/[.06] bg-surface">
      <div className="flex items-center justify-between border-b border-ink/[.06] px-5 py-3.5">
        <div>
          <h2 className="m-0 text-[14.5px] font-bold">디스코드 연결</h2>
          <p className="m-0 mt-0.5 text-[12.5px] text-faint">
            봇이 붙을 서버와 계정입니다. 저장하면 30초 안에 봇이 다시 접속합니다.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-[12px] text-faint">{updatedLabel ? `마지막 변경 ${updatedLabel}` : "미설정"}</div>
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            className="rounded-md border border-ink/[.09] px-2.5 py-1 text-[12.5px] hover:border-ink/[.2]"
          >
            설정값 받는 법
          </button>
        </div>
      </div>

      <form action={save} className="flex flex-col gap-4 p-5">
        <label className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-semibold">앱 ID</span>
          <input
            name="appId"
            defaultValue={status.appId ?? ""}
            placeholder="1234567890123456789"
            className="rounded-md border border-ink/[.09] bg-surface px-3 py-2 text-[13px]"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-semibold">서버 ID</span>
          <input
            name="guildId"
            defaultValue={status.guildId ?? ""}
            placeholder="9876543210987654321"
            className="rounded-md border border-ink/[.09] bg-surface px-3 py-2 text-[13px]"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[12.5px] font-semibold">
            봇 토큰 <span className="font-normal text-faint">{status.tokenSet ? "· 설정됨 ••••" : "· 미설정"}</span>
          </span>
          <input
            name="token"
            type="password"
            autoComplete="off"
            placeholder={status.tokenSet ? "비워 두면 지금 토큰을 그대로 씁니다" : "포털의 Bot 탭에서 받은 토큰"}
            className="rounded-md border border-ink/[.09] bg-surface px-3 py-2 text-[13px]"
          />
          <span className="text-[12px] text-faint">
            저장된 토큰은 화면에 다시 표시되지 않습니다. 관리자 계정이 있으면 봇을 완전히 조작할 수 있는 값이니 공유하지 마세요.
          </span>
        </label>

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={isPending}
            className="rounded-md bg-accent px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-60"
          >
            저장
          </button>
          {status.tokenSet &&
            (confirmingClear ? (
              <>
                <button
                  type="button"
                  onClick={clearToken}
                  disabled={isPending}
                  className="rounded-md border border-danger px-3 py-2 text-[12.5px] font-semibold text-danger-soft disabled:opacity-60"
                >
                  정말 지웁니다 — 봇 연결이 끊깁니다
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingClear(false)}
                  className="text-[12.5px] text-faint underline"
                >
                  취소
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmingClear(true)}
                className="text-[12.5px] text-faint underline"
              >
                토큰 지우기
              </button>
            ))}
          {saved && !error && <span className="text-[12.5px] text-faint">저장했습니다</span>}
        </div>

        {error && <div className="whitespace-pre-line text-[12.5px] text-danger-soft">{error}</div>}
      </form>

      <DiscordSetupGuide open={guideOpen} onClose={() => setGuideOpen(false)} />
    </section>
  );
}
```

- [ ] **Step 4: `/admins` 페이지에 끼운다**

`apps/dashboard/app/admins/page.tsx`:

import에 추가:
```ts
import { DiscordPanel } from "@/components/DiscordPanel";
import { getDiscordSettingsStatus } from "@/lib/queries/discord-settings";
```

`Promise.all` 배열의 마지막에 `getDiscordSettingsStatus(prisma)`를 더하고 구조분해에 `discordStatus`를 더한다:

```ts
  const [admins, mmrConfig, theme, themeRow, branding, banners, discordStatus] = await Promise.all([
    prisma.admin.findMany({ orderBy: { createdAt: "asc" } }),
    getStoredMmrConfig(prisma),
    getSiteTheme(prisma),
    prisma.siteSetting.findUnique({
      where: { id: SITE_SETTING_ID },
      select: { updatedAt: true, updatedById: true },
    }),
    getBranding(prisma),
    getHomeBanners(prisma),
    getDiscordSettingsStatus(prisma),
  ]);
```

`themeUpdatedLabel` 계산 뒤에 같은 모양으로 추가:

```ts
  const discordUpdatedLabel = discordStatus.updatedAt
    ? `${discordStatus.updatedAt.toISOString().slice(0, 10)} · ${
        discordStatus.updatedById ? byId.get(discordStatus.updatedById) ?? "삭제된 관리자" : "알 수 없음"
      }`
    : null;
```

`<AdminPanel rows={rows} />` 바로 뒤에 넣는다:

```tsx
        <DiscordPanel status={discordStatus} updatedLabel={discordUpdatedLabel} />
```

그리고 `AppShell`의 설명을 고친다:

```tsx
    <AppShell activeNav="admins" pageTitle="관리자 · 설정" pageDesc="계정, 디스코드 연결, 스킨, MMR 계산식, 시즌 리셋" desktopOnly>
```

- [ ] **Step 5: 손으로 확인한다**

```bash
npm run dev --workspace=dashboard
```

`http://localhost:3000/admins`에 로그인해 들어가서 확인한다:

1. 「디스코드 연결」 패널이 보이고 상태가 "미설정"이다.
2. 「설정값 받는 법」을 누르면 다섯 단계 레이어가 뜨고, 바깥을 클릭하거나 닫기를 누르면 닫힌다.
3. 앱 ID에 `abc`를 넣고 저장 → "앱 ID는 숫자만 입력해 주세요"가 뜨고 아무것도 저장되지 않는다.
4. 앱 ID `1234567890123456789`, 서버 ID `9876543210987654321`, 토큰 `test-token-value` 저장 → "저장했습니다"가 뜨고 새로고침 뒤 토큰 라벨이 "설정됨 ••••"이다.
5. **토큰 칸을 비운 채** 서버 ID만 `1111111111111111111`로 고치고 저장 → 새로고침 뒤에도 토큰은 여전히 "설정됨 ••••"이다.
6. 브라우저에서 `/admins` 페이지 소스를 보고 `test-token-value`로 검색 → **하나도 안 나와야 한다.**
7. 「토큰 지우기」 → 확인 버튼 → 토큰 라벨이 "미설정"으로 바뀌고 앱 ID·서버 ID는 그대로다.

- [ ] **Step 6: 커밋**

```bash
git add apps/dashboard/app/admins/actions.ts apps/dashboard/app/admins/page.tsx apps/dashboard/components/DiscordPanel.tsx apps/dashboard/components/DiscordSetupGuide.tsx
git commit -m "feat(dashboard): add the Discord settings panel and setup guide to /admins"
```

---

### Task 4: 봇이 DB에서 설정을 읽고, 없으면 기다리고, 바뀌면 재접속한다

**Files:**
- Create: `apps/discord-bot/src/lib/discord-settings.ts`
- Test: `apps/discord-bot/src/lib/discord-settings.test.ts`
- Modify: `apps/discord-bot/src/index.ts`

**Interfaces:**
- Consumes: `DiscordSetting` 테이블 (Task 1)
- Produces:
  - `interface BotCredentials { appId: string | null; guildId: string | null; token: string | null }`
  - `readBotCredentials(prisma: PrismaClient): Promise<BotCredentials>`
  - `credentialsChanged(a: BotCredentials | null, b: BotCredentials): boolean`
  - `SETTINGS_POLL_MS: number` (= 30_000)

- [ ] **Step 1: 실패하는 테스트를 쓴다**

Create `apps/discord-bot/src/lib/discord-settings.test.ts`:

```ts
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { credentialsChanged, readBotCredentials } from "./discord-settings";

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

describe("readBotCredentials", () => {
  it("returns nulls on an install nobody has configured yet", async () => {
    expect(await readBotCredentials(prisma)).toEqual({ appId: null, guildId: null, token: null });
  });

  it("reads the singleton row", async () => {
    await prisma.discordSetting.create({
      data: { id: "singleton", appId: "111", guildId: "222", token: "tok" },
    });

    expect(await readBotCredentials(prisma)).toEqual({ appId: "111", guildId: "222", token: "tok" });
  });

  it("folds a blank token to null so the caller only checks for null", async () => {
    await prisma.discordSetting.create({ data: { id: "singleton", appId: "111", guildId: "222", token: "  " } });

    expect((await readBotCredentials(prisma)).token).toBeNull();
  });
});

describe("credentialsChanged", () => {
  const base = { appId: "111", guildId: "222", token: "tok" };

  it("treats the first read as a change so the bot connects", () => {
    expect(credentialsChanged(null, base)).toBe(true);
  });

  it("is false when nothing moved — the common case, polled every 30s", () => {
    expect(credentialsChanged(base, { ...base })).toBe(false);
  });

  it("is true when the token is rotated", () => {
    expect(credentialsChanged(base, { ...base, token: "tok-2" })).toBe(true);
  });

  it("is true when the guild changes — commands must be re-registered there", () => {
    expect(credentialsChanged(base, { ...base, guildId: "333" })).toBe(true);
  });

  it("is true when the token is cleared", () => {
    expect(credentialsChanged(base, { ...base, token: null })).toBe(true);
  });
});
```

- [ ] **Step 2: 테스트가 실패하는 것을 확인한다**

```bash
npx vitest run src/lib/discord-settings.test.ts
```
(cwd = `apps/discord-bot`)

Expected: FAIL — `Failed to resolve import "./discord-settings"`.

- [ ] **Step 3: 구현한다**

Create `apps/discord-bot/src/lib/discord-settings.ts`:

```ts
import type { PrismaClient } from "@lolpamin/db";

/**
 * 봇이 붙는 데 필요한 값. 봇은 대시보드의 lib을 가져다 쓸 수 없어서
 * (apps/dashboard/lib/queries/discord-settings.ts와 같은 규칙을) 여기서 다시 세운다 —
 * get-game-count.ts가 counted-games.ts를 다시 세우는 것과 같은 이유다.
 */
export interface BotCredentials {
  appId: string | null;
  guildId: string | null;
  token: string | null;
}

// 설정 행의 고정 id. 대시보드의 DISCORD_SETTING_ID와 같은 값이어야 한다.
const DISCORD_SETTING_ID = "singleton";

/** 설정이 비어 있을 때 다시 읽기까지의 간격. 사람이 /admins에서 저장한 뒤 기다리는 시간이다. */
export const SETTINGS_POLL_MS = 30_000;

function orNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

export async function readBotCredentials(prisma: PrismaClient): Promise<BotCredentials> {
  const row = await prisma.discordSetting.findUnique({ where: { id: DISCORD_SETTING_ID } });
  if (!row) return { appId: null, guildId: null, token: null };
  return { appId: orNull(row.appId), guildId: orNull(row.guildId), token: orNull(row.token) };
}

/**
 * 재접속이 필요한가. appId까지 보는 이유는 명령어 등록이 appId + guildId로 가기 때문이다 —
 * 셋 중 하나라도 움직이면 지금 붙어 있는 연결은 틀린 연결이다.
 */
export function credentialsChanged(previous: BotCredentials | null, next: BotCredentials): boolean {
  if (previous === null) return true;
  return (
    previous.appId !== next.appId || previous.guildId !== next.guildId || previous.token !== next.token
  );
}
```

- [ ] **Step 4: 테스트가 통과하는 것을 확인한다**

```bash
npx vitest run src/lib/discord-settings.test.ts
```

Expected: PASS (8 tests).

- [ ] **Step 5: `index.ts`를 env 검사에서 폴링 루프로 바꾼다**

`apps/discord-bot/src/index.ts`를 통째로 아래로 바꾼다. (명령어 등록은 Task 5에서 더한다 — 지금은 접속까지만.)

```ts
import { Client, Collection, Events, GatewayIntentBits, type ChatInputCommandInteraction } from "discord.js";
import { prisma } from "@lolpamin/db";
import * as mmrCommand from "./commands/mmr";
import * as leaderboardCommand from "./commands/leaderboard";
import * as rankingAramCommand from "./commands/ranking-aram";
import * as recordCommand from "./commands/record";
import * as siteCommand from "./commands/site";
import { SETTINGS_POLL_MS, credentialsChanged, readBotCredentials, type BotCredentials } from "./lib/discord-settings";

interface Command {
  data: { name: string };
  execute(interaction: ChatInputCommandInteraction): Promise<void>;
}

const commands = new Collection<string, Command>();
for (const command of [
  mmrCommand,
  leaderboardCommand,
  rankingAramCommand,
  recordCommand,
  siteCommand,
]) {
  commands.set(command.data.name, command);
}

function createClient(): Client {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.once(Events.ClientReady, (readyClient) => {
    console.log(`Logged in as ${readyClient.user.tag}`);
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;

    const command = commands.get(interaction.commandName);
    if (!command) return;

    try {
      await command.execute(interaction);
    } catch (error) {
      console.error(`Error executing ${interaction.commandName}:`, error);
      try {
        const errorReply = { content: "명령어 실행 중 오류가 발생했습니다.", ephemeral: true };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errorReply);
        } else {
          await interaction.reply(errorReply);
        }
      } catch (replyError) {
        console.error(`Failed to send error reply for ${interaction.commandName}:`, replyError);
      }
    }
  });

  client.on(Events.Error, console.error);
  return client;
}

// 지금 붙어 있는 연결과 그것이 쓴 설정. 설정이 바뀌면 이 둘을 버리고 새로 만든다.
let client: Client | null = null;
let active: BotCredentials | null = null;

async function reconcile(): Promise<void> {
  const next = await readBotCredentials(prisma);
  if (!credentialsChanged(active, next)) return;

  if (client) {
    console.log("Discord settings changed — reconnecting");
    client.destroy();
    client = null;
  }
  // 설정이 바뀐 것은 확정이므로, 이번 토큰으로 못 붙더라도 같은 값으로 다시 시도하지
  // 않게 여기서 기록한다. 다음 재시도는 사람이 /admins에서 값을 고칠 때 일어난다.
  active = next;

  if (!next.token) {
    console.log("디스코드 설정 대기 중 — /admins에서 봇 토큰을 입력해 주세요");
    return;
  }

  const fresh = createClient();
  try {
    await fresh.login(next.token);
    client = fresh;
  } catch (error) {
    // 던지지 않는다. 틀린 토큰으로 프로세스가 죽으면 컨테이너가 크래시 루프에 빠지고,
    // 고칠 화면(/admins)은 대시보드에 있어서 봇이 살아 있든 말든 상관이 없다.
    console.error("디스코드 로그인 실패 — 토큰을 확인해 주세요:", error);
    fresh.destroy();
  }
}

async function main(): Promise<void> {
  await prisma.$connect();
  await reconcile();
  setInterval(() => {
    reconcile().catch((error) => console.error("Failed to reconcile Discord settings:", error));
  }, SETTINGS_POLL_MS);
}

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled rejection:", reason);
});

main().catch((error) => {
  console.error("Bot failed to start:", error);
  process.exit(1);
});
```

- [ ] **Step 6: 손으로 확인한다**

먼저 DB의 설정을 비운다(psql 또는 `/admins`의 토큰 지우기):

```bash
npm run dev --workspace=discord-bot
```

1. 로그에 `디스코드 설정 대기 중 — /admins에서 봇 토큰을 입력해 주세요`가 뜨고 **프로세스가 살아 있다.**
2. 틀린 토큰(`not-a-real-token`)을 `/admins`에서 저장 → 30초 안에 `디스코드 로그인 실패 — 토큰을 확인해 주세요`가 뜨고 **프로세스는 여전히 살아 있다.**
3. 진짜 토큰으로 바꿔 저장 → 30초 안에 `Logged in as ...`가 뜬다.
4. 그대로 2~3분 둔다 → 추가 로그가 없다(설정이 안 바뀌면 재접속하지 않는다).

- [ ] **Step 7: 커밋**

```bash
git add apps/discord-bot/src/lib/discord-settings.ts apps/discord-bot/src/lib/discord-settings.test.ts apps/discord-bot/src/index.ts
git commit -m "feat(bot): read Discord credentials from the database and reconnect when they change"
```

---

### Task 5: 명령어를 한 곳에서 정의하고 봇이 스스로 등록한다

**Files:**
- Create: `apps/discord-bot/src/commands/index.ts`
- Modify: `apps/discord-bot/src/index.ts`
- Modify: `apps/discord-bot/src/deploy-commands.ts`

**Interfaces:**
- Consumes: `readBotCredentials`, `BotCredentials` (Task 4)
- Produces:
  - `interface BotCommand { data: { name: string; toJSON(): unknown }; execute(interaction: ChatInputCommandInteraction): Promise<void> }`
  - `ALL_COMMANDS: BotCommand[]`
  - `commandPayloads(): unknown[]`

- [ ] **Step 1: 명령어 목록을 한 파일로 모은다**

Create `apps/discord-bot/src/commands/index.ts`:

```ts
import type { ChatInputCommandInteraction } from "discord.js";
import * as mmrCommand from "./mmr";
import * as leaderboardCommand from "./leaderboard";
import * as rankingAramCommand from "./ranking-aram";
import * as recordCommand from "./record";
import * as siteCommand from "./site";

export interface BotCommand {
  data: { name: string; toJSON(): unknown };
  execute(interaction: ChatInputCommandInteraction): Promise<void>;
}

/**
 * 봇이 아는 모든 명령어. 명령어를 더할 때 손대는 자리를 하나로 줄이려고 둔다 —
 * 전에는 이 목록이 index.ts와 deploy-commands.ts에 따로 있어서, 한쪽만 고치면
 * 디스코드에는 뜨는데 눌러도 아무 일이 없는(또는 그 반대) 상태가 됐다.
 */
export const ALL_COMMANDS: BotCommand[] = [
  mmrCommand,
  leaderboardCommand,
  rankingAramCommand,
  recordCommand,
  siteCommand,
];

/** 디스코드에 등록할 때 보내는 형태. */
export function commandPayloads(): unknown[] {
  return ALL_COMMANDS.map((command) => command.data.toJSON());
}
```

- [ ] **Step 2: `index.ts`가 그 목록을 쓰고 `ClientReady`에서 등록하게 한다**

`apps/discord-bot/src/index.ts`에서 개별 명령어 import 다섯 줄을 지우고 대신:

```ts
import { ALL_COMMANDS, commandPayloads } from "./commands";
```

`commands` 컬렉션을 만드는 블록과 `Command` 인터페이스를 지우고 대신:

```ts
const commands = new Collection<string, (typeof ALL_COMMANDS)[number]>();
for (const command of ALL_COMMANDS) {
  commands.set(command.data.name, command);
}
```

`createClient()`가 `guildId`를 받게 바꾸고, `ClientReady`에서 등록한다:

```ts
function createClient(guildId: string | null): Client {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`Logged in as ${readyClient.user.tag}`);
    if (!guildId) {
      console.warn("서버 ID가 설정되지 않아 슬래시 명령어를 등록하지 않았습니다");
      return;
    }
    try {
      // 등록은 배포한 코드와 디스코드의 명령어 목록을 맞추는 일이라, 붙을 때마다
      // 다시 한다. 멱등이고(PUT) 하루 한도에 비해 재시작 횟수는 무시할 만하다.
      const registered = await readyClient.application.commands.set(commandPayloads() as never, guildId);
      console.log(`Registered ${registered.size} guild commands`);
    } catch (error) {
      // 등록에 실패해도 접속은 유지한다 — 이미 등록돼 있던 명령어는 계속 동작한다.
      console.error("슬래시 명령어 등록 실패:", error);
    }
  });

  // ... InteractionCreate 핸들러와 Error 핸들러는 그대로 ...
  return client;
}
```

`reconcile()`의 `createClient()` 호출을 고친다:

```ts
  const fresh = createClient(next.guildId);
```

- [ ] **Step 3: `deploy-commands.ts`가 DB를 읽게 한다**

`apps/discord-bot/src/deploy-commands.ts`를 통째로 바꾼다:

```ts
import { REST, Routes } from "discord.js";
import { prisma } from "@lolpamin/db";
import { commandPayloads } from "./commands";
import { readBotCredentials } from "./lib/discord-settings";

/**
 * 수동 등록용 스크립트. 평소에는 봇이 접속할 때 스스로 등록하므로 쓸 일이 없고,
 * "봇을 띄우지 않고 명령어만 밀어 넣고 싶을 때"를 위해 남긴다. 설정은 .env가 아니라
 * DB에서 읽는다 — 설정의 진실의 원천은 /admins 하나뿐이다.
 */
async function main() {
  const { appId, guildId, token } = await readBotCredentials(prisma);

  const missing = [
    appId === null ? "앱 ID" : null,
    guildId === null ? "서버 ID" : null,
    token === null ? "봇 토큰" : null,
  ].filter((v): v is string => v !== null);

  if (missing.length > 0) {
    throw new Error(`디스코드 설정이 비어 있습니다 (${missing.join(", ")}). /admins에서 입력해 주세요.`);
  }

  const payloads = commandPayloads();
  const rest = new REST().setToken(token!);
  const result = await rest.put(Routes.applicationGuildCommands(appId!, guildId!), { body: payloads });

  console.log(`Registered ${(result as unknown[]).length} guild commands`);
}

main()
  .catch((error) => {
    console.error("Failed to register commands:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
```

- [ ] **Step 4: 기존 봇 테스트가 여전히 통과하는지 확인한다**

```bash
npm run test --workspace=discord-bot
```

Expected: PASS. (명령어 모듈 자체는 바뀌지 않았고 import 경로만 모였다.)

- [ ] **Step 5: 손으로 확인한다**

```bash
npm run dev --workspace=discord-bot
```

1. 진짜 토큰·앱 ID·서버 ID가 `/admins`에 들어 있는 상태에서 기동 → `Logged in as ...` 다음 줄에 `Registered 5 guild commands`가 뜬다.
2. 디스코드 서버에서 `/`를 치면 `/mmr`, `/랭킹`, `/ranking-aram`, `/전적`, `/사이트`가 보인다.
3. `/사이트`를 실행해 응답이 오는지 본다.
4. `/admins`에서 서버 ID를 지우고 저장 → 30초 뒤 `서버 ID가 설정되지 않아 슬래시 명령어를 등록하지 않았습니다`가 뜨고 프로세스는 살아 있다. 원래 값으로 되돌린다.
5. `npm run deploy-commands --workspace=discord-bot` → `Registered 5 guild commands`.

- [ ] **Step 6: 커밋**

```bash
git add apps/discord-bot/src/commands/index.ts apps/discord-bot/src/index.ts apps/discord-bot/src/deploy-commands.ts
git commit -m "feat(bot): register slash commands on ready from one shared command list"
```

---

### Task 6: 대시보드의 길드 임포트도 DB를 읽고, `.env`에서 `DISCORD_*`를 지운다

**Files:**
- Modify: `apps/dashboard/app/link-accounts/actions.ts:80-83`
- Modify: `.env.example`
- Modify: `.env.prod.example`
- Modify: `apps/discord-bot/package.json`
- Modify: `CLAUDE.md`

**Interfaces:**
- Consumes: `getDiscordCredentials` (Task 1)
- Produces: 없음 (마무리 태스크)

- [ ] **Step 1: 임포트 액션이 DB 자격증명을 쓰게 한다**

`apps/dashboard/app/link-accounts/actions.ts`에서 현재 모습을 확인한다:

```bash
sed -n '70,95p' apps/dashboard/app/link-accounts/actions.ts
```

`process.env.DISCORD_TOKEN` / `process.env.DISCORD_GUILD_ID`를 읽는 두 줄과 그 아래 에러 분기를 아래로 바꾼다. import에 추가:

```ts
import { getDiscordCredentials } from "@/lib/queries/discord-settings";
```

본문:

```ts
  const { token, guildId } = await getDiscordCredentials(prisma);
  if (!token || !guildId) {
    return { result: null, error: "디스코드 설정이 비어 있습니다. /admins에서 봇 토큰과 서버 ID를 입력해 주세요." };
  }
```

(아래쪽에서 `token`과 `guildId`를 쓰는 코드는 변수 이름이 같으므로 그대로 둔다.)

- [ ] **Step 2: env 템플릿에서 네 줄을 지운다**

`.env.example`에서 지운다:

```
# Discord bot (apps/discord-bot) — get these from https://discord.com/developers/applications
DISCORD_APP_ID=""
DISCORD_PUBLIC_KEY=""
DISCORD_TOKEN=""
DISCORD_GUILD_ID=""
```

같은 자리에 넣는다:

```
# 디스코드 봇 설정(앱 ID·서버 ID·토큰)은 더 이상 여기 없다 — DB에 있고 /admins에서 넣는다.
# 처음 띄울 때는 비어 있는 것이 정상이고, 봇은 값이 들어올 때까지 기다린다.
```

`.env.prod.example`에서도 같은 네 줄(`# 디스코드 봇 — 로컬 .env의 값과 동일하다.` 주석 포함)을 지우고 같은 안내로 바꾼다.

- [ ] **Step 3: 로컬 `.env`에서도 네 줄을 지운다**

```bash
grep -n "^DISCORD_" .env
```

나온 줄들을 지운다. (이 값들은 `/admins`에 이미 넣어 두었어야 한다 — Task 3 Step 5에서 넣었다.)

- [ ] **Step 4: 봇 스크립트가 여전히 `--env-file`을 쓰는지 확인한다**

`apps/discord-bot/package.json`의 `dev`/`start`/`deploy-commands`는 `--env-file=../../.env`를 그대로 둔다 — `DATABASE_URL`이 아직 거기서 온다. 바꾸지 않는다. 이 스텝은 확인만 한다:

```bash
grep -n "env-file" apps/discord-bot/package.json
```

Expected: 세 줄이 그대로 있다.

- [ ] **Step 5: 전체 테스트를 돌린다**

```bash
npm test
```

Expected: 모든 워크스페이스 PASS.

- [ ] **Step 6: `CLAUDE.md`를 고친다**

`## Deployment` 절의 `Server-side .env follows .env.prod.example...` 문단 뒤에 추가:

```markdown
디스코드 설정(앱 ID·서버 ID·봇 토큰)은 `.env`에 없다 — `DiscordSetting` 싱글턴 행에
있고 `/admins`의 「디스코드 연결」 패널에서 넣는다. 봇은 토큰이 비어 있으면 죽지 않고
30초마다 다시 읽다가 값이 들어오면 접속하고, 값이 바뀌면 스스로 재접속한다. 그래서
새 서버에 올리는 순서는 **컨테이너 기동 → `ADMIN_BOOTSTRAP_*`로 최초 관리자 → 로그인
→ `/admins`에서 디스코드 세 값 입력 → 30초 뒤 봇 접속**이다. 슬래시 명령어는 봇이
접속할 때 스스로 등록하므로 `deploy-commands`를 따로 돌릴 필요가 없다.
```

그리고 `apps/discord-bot` 설명의 "A new command must be added in three places" 문장을 고친다:

```markdown
A new command must be added in two places — its own file under `src/commands/`, and
`ALL_COMMANDS` in `src/commands/index.ts` — and takes effect the next time the bot
connects (it registers its own commands on `ClientReady`).
```

- [ ] **Step 7: 커밋**

```bash
git add apps/dashboard/app/link-accounts/actions.ts .env.example .env.prod.example CLAUDE.md
git commit -m "feat: make the database the only source of Discord credentials"
```

---

## 완료 기준

- `npm test`가 모든 워크스페이스에서 통과한다.
- 저장소 어디에도 `process.env.DISCORD_`가 남아 있지 않다: `grep -rn "process.env.DISCORD_" --include="*.ts" apps packages` → 결과 없음.
- 토큰이 든 `.env` 없이 컨테이너를 띄워도 봇이 죽지 않고, `/admins`에서 값을 넣으면 30초 안에 붙는다.
- `/admins` 페이지 소스에 봇 토큰 문자열이 들어 있지 않다.
