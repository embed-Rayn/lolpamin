# 카카오톡 제거 Implementation Plan (Phase 3/3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 카카오톡을 신원 축과 활동 소스에서 완전히 들어낸다. 회원은 디스코드 유저 하나로 정의되고, 흡수·해제(묘비) 구조와 멘션 로그가 사라지며, 미활동은 Phase 2가 모으기 시작한 음성 체류로 판정된다.

**Architecture:** 코드가 먼저 카톡 컬럼을 안 보게 만들고(Task 2~7), 그 다음 데이터와 스키마를 지운다(Task 8). 순서가 반대면 타입이 깨져 중간 커밋이 하나도 안 돌아간다. 파괴적 마이그레이션은 손으로 쓴 SQL을 Prisma가 생성한 `DROP` 앞에 끼워 한 파일에 담고, 그 전에 무엇이 지워질지 세는 점검 스크립트를 따로 둔다.

**Tech Stack:** Next.js 14 App Router, Prisma + Postgres(손으로 쓴 마이그레이션 SQL 포함), discord.js v14, vitest.

**Spec:** `docs/superpowers/specs/2026-10-10-discord-only-migration-design.md`

**선행:** Phase 1(`2026-10-10-discord-settings-in-db.md`)과 Phase 2(`2026-10-10-voice-session-tracking.md`)가 **배포까지** 끝나 있어야 한다. 특히 Phase 2가 운영에서 며칠 돌아 `VoiceSession`에 데이터가 쌓여 있어야 한다 — 그러지 않으면 이 Phase를 올리는 순간 `/inactive`가 전원 미활동으로 시작한다.

## Global Constraints

- UI 문구·에러 메시지는 **한글**. 코드·식별자·주석·커밋 메시지는 **영어**.
- 순수 도메인 로직은 `packages/core`에 단위 테스트와 함께. DB 로직은 `prisma`를 첫 인자로 받고, 다중 행 쓰기는 `prisma.$transaction` 안에서.
- 모든 DB 테스트 파일은 `DATABASE_URL_TEST` 가드로 시작한다. `fileParallelism: false`는 건드리지 않는다.
- DB를 읽는 페이지는 `export const dynamic = "force-dynamic"`.
- **Task 8 전까지는 스키마를 건드리지 않는다.** 컬럼이 살아 있어야 Task 2~7의 각 커밋이 독립적으로 빌드되고 테스트가 돈다.
- 미활동 임계값은 그대로 7일 / 14일(`INACTIVITY_THRESHOLD_DAYS`, `LONG_INACTIVITY_THRESHOLD_DAYS`).
- 삭제하는 파일은 짝이 되는 `.test.ts`도 함께 지운다.

## Review Focus

- **묘비 이관 중 `@@unique([gameResultId, memberId])` 충돌** → 생존자와 묘비가 같은 경기에 둘 다 있는 옛 병합분. 이관 전에 묘비 쪽 행을 버려야 마이그레이션이 통째로 멈추지 않는다. (Task 8)
- **`RiotAccount.memberId`의 `onDelete: Restrict`** → 회원을 먼저 지우면 FK가 막는다. 계정·숙련도를 먼저 지우는 순서여야 한다. (Task 8)
- **실명이 비어 있는 회원의 라이엇 매칭** → 카톡 닉네임 폴백이 사라지면 `realNameOf`가 빈 문자열이 된다. 빈 조각으로 포함 검사를 하면 **모든** 게임 닉이 걸려 45점이 전원에게 붙는다. (Task 2)
- **음성 세션이 아직 없는 회원** → `lastActiveAt`이 null이면 `createdAt`부터 센다. 오늘 길드 임포트로 들어온 회원이 곧바로 미활동으로 뜨면 안 된다. (Task 3)
- **옛 URL `?sort=kakaoNickname`** → 모르는 정렬 값은 기본값으로 떨어져야 하고 500이 나면 안 된다. (Task 4)

---

### Task 1: 무엇이 지워질지 먼저 세는 점검 스크립트

**Files:**
- Create: `apps/dashboard/scripts/audit-kakao-only.ts`

**Interfaces:**
- Consumes: 아직 살아 있는 `Member.kakaoNickname` / `mergedIntoId` 컬럼
- Produces: 없음 (운영 도구)

- [ ] **Step 1: 스크립트를 쓴다**

Create `apps/dashboard/scripts/audit-kakao-only.ts`:

```ts
/**
 * 카톡 제거 마이그레이션이 무엇을 지울지 미리 세어 본다. **아무것도 쓰지 않는다.**
 *
 * 마이그레이션은 컨테이너 기동 중에 prisma migrate deploy로 돌아서 사람이 보고 멈출
 * 기회가 없다. 그래서 올리기 전에 이것을 운영 DB에 붙여 돌리고 목록을 눈으로 본다.
 *
 *   DATABASE_URL="<운영 DB>" npx tsx scripts/audit-kakao-only.ts
 */
import { PrismaClient } from "@lolpamin/db";

const prisma = new PrismaClient();

async function main() {
  const tombstones = await prisma.member.findMany({
    where: { mergedIntoId: { not: null } },
    select: {
      id: true,
      kakaoNickname: true,
      mergedIntoId: true,
      _count: { select: { participants: true, mentionLogs: true, riotAccounts: true } },
    },
  });

  const discordless = await prisma.member.findMany({
    where: { discordUserId: null, mergedIntoId: null },
    select: {
      id: true,
      realName: true,
      kakaoNickname: true,
      mmr: true,
      _count: { select: { participants: true, mentionLogs: true, riotAccounts: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const affectedGames = await prisma.gameParticipant.findMany({
    where: { member: { discordUserId: null, mergedIntoId: null } },
    select: { gameResultId: true },
    distinct: ["gameResultId"],
  });

  console.log(`\n=== 묘비 ${tombstones.length}개 (생존자로 이관한 뒤 삭제) ===`);
  for (const t of tombstones) {
    console.log(
      `  ${t.kakaoNickname ?? "(닉네임 없음)"} → ${t.mergedIntoId} ` +
        `| 경기 ${t._count.participants} · 멘션 ${t._count.mentionLogs} · 계정 ${t._count.riotAccounts}`,
    );
  }

  console.log(`\n=== 디코 없는 회원 ${discordless.length}명 (전부 삭제) ===`);
  for (const m of discordless) {
    console.log(
      `  ${m.realName ?? "(실명 없음)"} / ${m.kakaoNickname ?? "(카톡 닉 없음)"} ` +
        `| MMR ${m.mmr} · 경기 ${m._count.participants} · 멘션 ${m._count.mentionLogs} · 계정 ${m._count.riotAccounts}`,
    );
  }

  const withGames = discordless.filter((m) => m._count.participants > 0);
  console.log(`\n=== 요약 ===`);
  console.log(`  묘비: ${tombstones.length}개`);
  console.log(`  삭제될 회원: ${discordless.length}명 (그중 경기 기록이 있는 회원 ${withGames.length}명)`);
  console.log(`  인원이 줄어들 경기: ${affectedGames.length}판`);
  console.log(`\n경기 기록이 있는 회원을 지우면 그 판은 /match-history에서 10명 미만으로 보입니다.`);
  console.log(`되돌릴 수 없습니다. 배포 전에 pg_dump 백업을 먼저 뜨세요.\n`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
```

- [ ] **Step 2: 로컬 개발 DB에 돌려 본다**

```bash
cd apps/dashboard && npx tsx scripts/audit-kakao-only.ts
```

Expected: 세 절(묘비 / 디코 없는 회원 / 요약)이 출력되고 아무것도 쓰이지 않는다. 숫자가 0이어도 정상이다.

- [ ] **Step 3: 운영 DB에 돌려 결과를 남긴다**

서버에서 (혹은 서버 DB로 터널을 열어):

```bash
ssh ... 'cd ~/lolpamin && sudo docker compose -f docker-compose.prod.yml exec -T dashboard npx tsx scripts/audit-kakao-only.ts'
```

출력을 그대로 복사해 사람이 확인한다. **여기서 "지워도 되는가"를 판단하고, 아니면 이 계획을 멈춘다.**

- [ ] **Step 4: 커밋**

```bash
git add apps/dashboard/scripts/audit-kakao-only.ts
git commit -m "chore: add a read-only audit of what the Kakao removal will delete"
```

---

### Task 2: `packages/core`에서 카톡을 들어낸다

**Files:**
- Create: `packages/core/src/normalize-for-match.ts`
- Test: `packages/core/src/normalize-for-match.test.ts`
- Modify: `packages/core/src/score-riot-account-match.ts`
- Modify: `packages/core/src/score-riot-account-match.test.ts`
- Modify: `packages/core/src/riot-hint.ts`, `riot-hint.test.ts`
- Modify: `packages/core/src/get-display-name.ts`, `get-display-name.test.ts`
- Modify: `packages/core/src/inactivity.ts`, `inactivity.test.ts`
- Modify: `packages/core/src/index.ts`
- Delete: `packages/core/src/parse-kakao-nickname.ts` (+test)
- Delete: `packages/core/src/normalize-kakao-nickname.ts` (+test)
- Delete: `packages/core/src/kakao-match-key.ts` (+test)
- Delete: `packages/core/src/score-account-match.ts` (+test)

**Interfaces:**
- Consumes: 없음
- Produces:
  - `normalizeForMatch(value: string): string` (새 파일에서 export, 동작 동일)
  - `interface AccountMatchScore { score: number; reasons: string[] }` — `score-riot-account-match.ts`로 이사
  - `interface RiotMatchMember { realName: string | null; discordDisplayName: string | null; riotId: string | null }` — `kakaoNickname` 제거
  - `discordRiotHint(displayName)` 변화 없음. `kakaoRiotHint` 삭제
  - `getDisplayName({ realName, discordDisplayName, discordHandle })`
  - `getInactiveMembers(members: MemberActivity[], now: Date)` — `MemberActivity`에서 `kakaoUserId`/`kakaoNickname` 제거

- [ ] **Step 1: `normalizeForMatch`를 자기 파일로 옮기는 테스트를 쓴다**

Create `packages/core/src/normalize-for-match.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { normalizeForMatch } from "./normalize-for-match";

describe("normalizeForMatch", () => {
  it("folds case so two spellings of one Riot ID compare equal", () => {
    expect(normalizeForMatch("PinkTaricBoy")).toBe(normalizeForMatch("pinktaricboy"));
  });

  it("drops whitespace and the punctuation people sprinkle into nicknames", () => {
    expect(normalizeForMatch("Pink Taric Boy#KR2")).toBe("pinktaricboykr2");
    expect(normalizeForMatch("늑_구.1#kr1")).toBe("늑구1kr1");
  });

  it("leaves an already-normal value alone", () => {
    expect(normalizeForMatch("abc123")).toBe("abc123");
  });

  it("returns an empty string for an all-punctuation value", () => {
    expect(normalizeForMatch(" #._- ")).toBe("");
  });
});
```

- [ ] **Step 2: 테스트가 실패하는 것을 확인한다**

```bash
npx vitest run src/normalize-for-match.test.ts
```
(cwd = `packages/core`)

Expected: FAIL — `Failed to resolve import "./normalize-for-match"`.

- [ ] **Step 3: 파일을 만든다**

Create `packages/core/src/normalize-for-match.ts`:

```ts
/**
 * 두 문자열이 "같은 이름"인지 견주기 위한 정규화. 대소문자·공백과 `#._-`를 접는다 —
 * 사람이 손으로 적는 게임 닉과 Riot ID에서 이 넷만 흔들리기 때문이다.
 *
 * 화면에 띄우거나 저장하는 값이 아니다. 비교할 때만 쓴다.
 *
 * (원래 kakao-match-key.ts에 있었다. 카톡과 무관한 범용 함수라 카톡이 사라질 때
 *  같이 사라지면 안 돼서 옮겼다.)
 */
export function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/[\s#._-]/g, "");
}
```

- [ ] **Step 4: 테스트가 통과하는 것을 확인한다**

```bash
npx vitest run src/normalize-for-match.test.ts
```

Expected: PASS (4 tests).

- [ ] **Step 5: `score-riot-account-match.ts`에서 카톡을 떼는 테스트를 고친다**

`packages/core/src/score-riot-account-match.test.ts`를 연다. 회원 객체를 만드는 모든 자리에서 `kakaoNickname` 속성을 지운다:

```bash
grep -n "kakaoNickname" packages/core/src/score-riot-account-match.test.ts
```

각 줄에서 `kakaoNickname: "…",` 또는 `kakaoNickname: null,`을 삭제한다. 카톡 닉네임**만**으로 실명 조각이 붙는 것을 검증하던 테스트가 있으면, `realName`에 그 실명을 넣는 형태로 바꾼다.

그리고 Review Focus의 빈 실명 케이스를 새로 더한다 — 파일 끝의 `describe` 안에 붙인다:

```ts
  // 실명이 비어 있으면 포함 검사의 바늘이 빈 문자열이 된다. 빈 문자열은 모든
  // 문자열에 포함되므로, 거르지 않으면 REAL_NAME_FRAGMENT 45점이 전원에게 붙어
  // 후보 화면이 쓸모없어진다.
  it("gives no real-name credit when the member has no real name at all", () => {
    const result = scoreRiotAccountMatch(
      { gameName: "우성정글", tagLine: "KR1", position: "JUNGLE" },
      { realName: null, discordDisplayName: null, riotId: null },
    );

    expect(result.score).toBe(0);
    expect(result.reasons).toEqual([]);
  });
```

- [ ] **Step 6: `score-riot-account-match.ts`를 고친다**

import 세 줄을 바꾼다:

```ts
import { normalizeForMatch as normalize } from "./normalize-for-match";
import { discordRiotHint } from "./riot-hint";
```

(`./kakao-match-key`, `./normalize-kakao-nickname`, `./score-account-match`에서 오는 import를 전부 지운다.)

`AccountMatchScore`가 `score-account-match.ts`에서 오던 것을 이 파일에서 정의한다 — 다른 import 아래에 붙인다:

```ts
/** 후보 한 명의 점수와 그 근거. 화면이 근거를 그대로 띄운다. */
export interface AccountMatchScore {
  score: number;
  reasons: string[];
}
```

`RiotMatchMember`에서 `kakaoNickname` 줄을 지운다:

```ts
export interface RiotMatchMember {
  realName: string | null;
  discordDisplayName: string | null;
  riotId: string | null;
}
```

`realNameOf`를 바꾼다:

```ts
/**
 * 회원의 실명. 손으로 적은 Member.realName이 유일한 소스다 — 카톡 닉네임의 첫 조각을
 * 쓰던 폴백은 카톡과 함께 사라졌다.
 *
 * 빈 문자열을 돌려줄 수 있고, 호출하는 쪽이 MIN_FRAGMENT_LENGTH로 거른다. 거르지 않으면
 * 빈 조각이 모든 게임 닉에 "포함"되어 45점이 전원에게 붙는다.
 */
function realNameOf(member: RiotMatchMember): string {
  const raw = member.realName;
  if (!raw) return "";
  return raw.replace(/\s+(\d{2}|19\d{2}|20\d{2})$/, "").trim();
}
```

`scoreRiotAccountMatch` 본문에서 `kakaoRiotHint(member.kakaoNickname)`를 쓰는 힌트 후보를 지운다 — 남는 힌트는 `discordRiotHint(member.discordDisplayName ?? "").riotId`와 `member.riotId` 둘이다. 셋 중 가장 센 하나만 세던 규칙은 그대로 유지하고, 후보 배열에서 카톡 항목만 뺀다.

`realNameOf`가 돌려준 값이 `MIN_FRAGMENT_LENGTH` 미만이면 조각 신호를 아예 건너뛰는지 확인한다. 없으면 더한다:

```ts
  const realName = normalize(realNameOf(member));
  if (realName.length >= MIN_FRAGMENT_LENGTH) {
    // 성을 떼고 짓는 게임 닉이 흔해서 전체와 첫 글자를 뗀 조각 둘 다로 검사한다.
    const fragments = [realName, realName.slice(1)].filter((f) => f.length >= MIN_FRAGMENT_LENGTH);
    if (fragments.some((f) => normalize(player.gameName).includes(f))) {
      score += REAL_NAME_FRAGMENT;
      reasons.push("실명 조각");
    }
  }
```

- [ ] **Step 7: `riot-hint.ts`에서 `kakaoRiotHint`를 지운다**

파일 맨 위의 두 import를 지운다:

```ts
import { normalizeKakaoNickname } from "./normalize-kakao-nickname";
import { readKakaoConvention } from "./kakao-match-key";
```

`kakaoRiotHint` 함수와 그 JSDoc 블록을 통째로 지운다. `riot-hint.test.ts`에서 `kakaoRiotHint`를 다루는 `describe` 블록도 지운다.

- [ ] **Step 8: `get-display-name.ts`를 고친다**

```ts
export interface DisplayNameSource {
  realName: string | null;
  discordDisplayName: string | null;
  discordHandle: string | null;
}

/**
 * 화면에 띄울 이름. 서버 별명을 핸들보다 먼저 보는 이유는 핸들("k._.dj")로는 사람을
 * 알아볼 수 없기 때문이다 — queries/members.ts의 displayDiscordName과 같은 순서다.
 */
export function getDisplayName(member: DisplayNameSource): string {
  return member.realName ?? member.discordDisplayName ?? member.discordHandle ?? "이름 미확인";
}
```

`get-display-name.test.ts`를 고쳐 쓴다:

```ts
import { describe, expect, it } from "vitest";
import { getDisplayName } from "./get-display-name";

describe("getDisplayName", () => {
  it("prefers the hand-entered real name", () => {
    expect(
      getDisplayName({ realName: "박병준", discordDisplayName: "늑구", discordHandle: "k._.dj" })
    ).toBe("박병준");
  });

  it("falls back to the server nickname, which a person can actually recognise", () => {
    expect(getDisplayName({ realName: null, discordDisplayName: "늑구", discordHandle: "k._.dj" })).toBe("늑구");
  });

  it("falls back to the handle only when there is no nickname", () => {
    expect(getDisplayName({ realName: null, discordDisplayName: null, discordHandle: "k._.dj" })).toBe("k._.dj");
  });

  it("says so plainly when nothing identifies the member", () => {
    expect(getDisplayName({ realName: null, discordDisplayName: null, discordHandle: null })).toBe("이름 미확인");
  });
});
```

- [ ] **Step 9: `inactivity.ts`에서 자격 필터를 뺀다**

```ts
export const INACTIVITY_THRESHOLD_DAYS = 7;
export const LONG_INACTIVITY_THRESHOLD_DAYS = 14;

export interface MemberActivity {
  id: string;
  lastActiveAt: Date | null;
  createdAt: Date;
}

export interface InactiveMemberResult {
  id: string;
  daysSinceActive: number;
}

/**
 * 마지막 활동이 임계값을 넘긴 회원. 이제 모든 회원이 대상이다 — 전에는 카톡 쪽이 있는
 * 회원만 쟀지만, 신원 축이 디스코드 하나뿐이라 걸러낼 사람이 없다.
 *
 * lastActiveAt이 비어 있으면 가입일부터 센다. 한 번도 활동이 잡히지 않은 회원이 영원히
 * "활동 중"으로 남지 않게 하면서, 오늘 들어온 회원이 곧바로 미활동이 되지도 않는다.
 */
export function getInactiveMembers(members: MemberActivity[], now: Date): InactiveMemberResult[] {
  return members
    .map((m) => {
      const referenceDate = m.lastActiveAt ?? m.createdAt;
      const daysSinceActive = Math.floor((now.getTime() - referenceDate.getTime()) / 86_400_000);
      return { id: m.id, daysSinceActive };
    })
    .filter((m) => m.daysSinceActive >= INACTIVITY_THRESHOLD_DAYS)
    .sort((a, b) => b.daysSinceActive - a.daysSinceActive);
}
```

`inactivity.test.ts`를 고쳐 쓴다:

```ts
import { describe, expect, it } from "vitest";
import { getInactiveMembers, INACTIVITY_THRESHOLD_DAYS } from "./inactivity";

const NOW = new Date("2026-10-10T00:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

describe("getInactiveMembers", () => {
  it("measures every member now that Discord is the only identity", () => {
    expect(
      getInactiveMembers([{ id: "1", lastActiveAt: daysAgo(20), createdAt: daysAgo(60) }], NOW)
    ).toEqual([{ id: "1", daysSinceActive: 20 }]);
  });

  it("leaves out anyone inside the threshold", () => {
    expect(
      getInactiveMembers(
        [{ id: "1", lastActiveAt: daysAgo(INACTIVITY_THRESHOLD_DAYS - 1), createdAt: daysAgo(60) }],
        NOW
      )
    ).toEqual([]);
  });

  it("includes someone exactly at the threshold", () => {
    expect(
      getInactiveMembers(
        [{ id: "1", lastActiveAt: daysAgo(INACTIVITY_THRESHOLD_DAYS), createdAt: daysAgo(60) }],
        NOW
      )
    ).toEqual([{ id: "1", daysSinceActive: INACTIVITY_THRESHOLD_DAYS }]);
  });

  // 음성 수집이 막 시작된 배포에서 대부분의 회원이 여기 해당한다. 가입일부터 세지
  // 않으면 한 번도 음성에 안 들어온 사람이 영원히 "활동 중"이 된다.
  it("counts from createdAt when nothing has ever marked the member active", () => {
    expect(getInactiveMembers([{ id: "1", lastActiveAt: null, createdAt: daysAgo(30) }], NOW)).toEqual([
      { id: "1", daysSinceActive: 30 },
    ]);
  });

  // 오늘 길드 임포트로 들어온 회원. 곧바로 미활동 리포트에 오르면 리포트를 못 믿는다.
  it("does not flag a member who just joined", () => {
    expect(getInactiveMembers([{ id: "1", lastActiveAt: null, createdAt: daysAgo(1) }], NOW)).toEqual([]);
  });

  it("sorts the longest-absent first", () => {
    expect(
      getInactiveMembers(
        [
          { id: "a", lastActiveAt: daysAgo(10), createdAt: daysAgo(60) },
          { id: "b", lastActiveAt: daysAgo(40), createdAt: daysAgo(60) },
        ],
        NOW
      )
    ).toEqual([
      { id: "b", daysSinceActive: 40 },
      { id: "a", daysSinceActive: 10 },
    ]);
  });
});
```

- [ ] **Step 10: 카톡 모듈 넷을 지우고 `index.ts`를 고친다**

```bash
cd packages/core
rm src/parse-kakao-nickname.ts src/parse-kakao-nickname.test.ts
rm src/normalize-kakao-nickname.ts src/normalize-kakao-nickname.test.ts
rm src/kakao-match-key.ts src/kakao-match-key.test.ts
rm src/score-account-match.ts src/score-account-match.test.ts
```

`src/index.ts`에서 네 줄을 지우고 한 줄을 더한다:

```ts
// 지운다
export * from "./parse-kakao-nickname";
export * from "./normalize-kakao-nickname";
export * from "./kakao-match-key";
export * from "./score-account-match";

// 더한다 (./get-display-name 다음 줄)
export * from "./normalize-for-match";
```

- [ ] **Step 11: core 테스트를 전부 돌린다**

```bash
npm run test --workspace=@lolpamin/core
```

Expected: PASS. 떨어지면 남은 참조를 찾는다:

```bash
grep -rn "kakao\|Kakao" packages/core/src
```
Expected: 결과 없음.

- [ ] **Step 12: 커밋**

```bash
git add packages/core
git commit -m "refactor(core): drop the Kakao modules and make real name the only name hint"
```

(이 시점에 `apps/dashboard`와 `apps/discord-bot`은 아직 빌드되지 않는다 — 지운 export를 참조하고 있다. Task 3~7이 그것을 고친다.)

---

### Task 3: `/inactive`를 음성 체류 기준으로 바꾼다

**Files:**
- Modify: `apps/dashboard/lib/queries/inactive.ts`
- Modify: `apps/dashboard/lib/queries/inactive.test.ts`
- Modify: `apps/dashboard/components/InactiveTable.tsx`
- Modify: `apps/dashboard/components/InactiveCard.tsx`

**Interfaces:**
- Consumes: `getInactiveMembers`, `lastQualifyingSessionEnd`, `VoiceSessionWindow`, `LONG_INACTIVITY_THRESHOLD_DAYS` (Task 2, Phase 2 Task 1)
- Produces:
  - `interface InactiveRow { id; name; discordName; daysSinceActive; lastActiveDate; lastVoiceDate: string | null; mmr; gameCount }`
  - `getInactiveReportData(): Promise<InactiveReportData>` (시그니처 불변)
  - `effectiveKakaoNickname` 삭제

- [ ] **Step 1: 테스트를 고쳐 쓴다**

`apps/dashboard/lib/queries/inactive.test.ts`를 연다. `kakaoNickname` / `kakaoUserId` / `absorbed` / `mergedIntoId`를 쓰는 픽스처와 `effectiveKakaoNickname`를 다루는 `describe`를 지운다. 그 자리에 더한다:

```ts
  it("shows the Discord nickname, since that is the only identity left", async () => {
    await prisma.member.create({
      data: { discordUserId: "d1", discordHandle: "k._.dj", discordDisplayName: "늑구", lastActiveAt: daysAgo(30) },
    });

    const data = await getInactiveReportData();

    expect(data.rows).toHaveLength(1);
    expect(data.rows[0].discordName).toBe("늑구");
  });

  it("includes a member who never had any activity, counted from createdAt", async () => {
    await prisma.member.create({
      data: { discordUserId: "d1", discordHandle: "k._.dj", lastActiveAt: null, createdAt: daysAgo(30) },
    });

    expect((await getInactiveReportData()).rows).toHaveLength(1);
  });

  it("does not flag a member who joined today", async () => {
    await prisma.member.create({
      data: { discordUserId: "d1", discordHandle: "k._.dj", lastActiveAt: null, createdAt: daysAgo(1) },
    });

    expect((await getInactiveReportData()).rows).toEqual([]);
  });

  // 「마지막 1시간 세션」 칸. 이게 없으면 운영자는 lastActiveAt이 음성에서 온 건지
  // 경기에서 온 건지 수동 입력인지 구별할 수 없어 리포트를 믿기 어렵다.
  it("reports the end of the newest hour-long voice session", async () => {
    await prisma.member.create({
      data: { discordUserId: "d1", discordHandle: "k._.dj", lastActiveAt: daysAgo(30) },
    });
    // 90분 — 자격을 갖춘 세션
    await prisma.voiceSession.create({
      data: {
        discordUserId: "d1",
        joinedAt: new Date(daysAgo(30).getTime() - 90 * 60_000),
        lastSeenAt: daysAgo(30),
        endedAt: daysAgo(30),
      },
    });
    // 20분 — 더 최근이지만 자격 미달이라 무시돼야 한다
    await prisma.voiceSession.create({
      data: {
        discordUserId: "d1",
        joinedAt: new Date(daysAgo(10).getTime() - 20 * 60_000),
        lastSeenAt: daysAgo(10),
        endedAt: daysAgo(10),
      },
    });

    const [row] = (await getInactiveReportData()).rows;
    expect(row.lastVoiceDate).toBe(toLocalDate(daysAgo(30)));
  });

  it("leaves the voice column empty for a member with no qualifying session", async () => {
    await prisma.member.create({
      data: { discordUserId: "d1", discordHandle: "k._.dj", lastActiveAt: daysAgo(30) },
    });

    const [row] = (await getInactiveReportData()).rows;
    expect(row.lastVoiceDate).toBeNull();
  });
```

(파일 위쪽에 `import { toLocalDate } from "@/lib/local-date";`와 `const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);`가 없으면 더한다.)

- [ ] **Step 2: 테스트가 실패하는 것을 확인한다**

```bash
npx vitest run lib/queries/inactive.test.ts
```
(cwd = `apps/dashboard`)

Expected: FAIL — `lastVoiceDate`가 없고, `effectiveKakaoNickname` import가 깨진다.

- [ ] **Step 3: 쿼리를 고쳐 쓴다**

`apps/dashboard/lib/queries/inactive.ts`를 통째로 바꾼다:

```ts
import { prisma } from "@/lib/prisma";
import {
  getInactiveMembers,
  lastQualifyingSessionEnd,
  LONG_INACTIVITY_THRESHOLD_DAYS,
  type VoiceSessionWindow,
} from "@lolpamin/core";
import { getCountedGameFilter } from "./counted-games";
import { toLocalDate } from "@/lib/local-date";

export interface InactiveRow {
  id: string;
  name: string;
  // 디스코드 서버 별명. 핸들로는 사람을 알아볼 수 없어 별명을 먼저 본다.
  discordName: string;
  daysSinceActive: number;
  lastActiveDate: string;
  // 마지막으로 연속 한 시간을 채운 음성 체류의 끝. 자격을 갖춘 세션이 없으면 null.
  // lastActiveAt은 음성·경기·수동 입력 셋 중 어디서 왔는지 구별되지 않아서, 이 칸이
  // 없으면 운영자가 리포트의 근거를 알 수 없다.
  lastVoiceDate: string | null;
  mmr: number;
  gameCount: number;
}

export interface InactiveReportData {
  rows: InactiveRow[];
  totalInactive: number;
  longInactiveCount: number;
  ratioLabel: string;
}

// 음성 세션을 얼마나 거슬러 볼지. 장기 미활동 경계보다 길게 잡아, 14일 넘게 안 온
// 사람에게도 "마지막으로는 언제 왔었는지"를 보여준다.
const VOICE_LOOKBACK_DAYS = 90;

export async function getInactiveReportData(): Promise<InactiveReportData> {
  const now = new Date();
  // 「내전 N회」에 취소한 판과 리셋 이전 판은 넣지 않는다(getCountedGameFilter 참고).
  const countedGame = await getCountedGameFilter(prisma);
  const members = await prisma.member.findMany({
    include: { _count: { select: { participants: { where: { gameResult: countedGame } } } } },
  });

  const inactive = getInactiveMembers(
    members.map((m) => ({ id: m.id, lastActiveAt: m.lastActiveAt, createdAt: m.createdAt })),
    now
  );

  const byId = new Map(members.map((m) => [m.id, m]));

  // 미활동으로 걸린 회원들의 음성 세션만 실어 온다. 전원을 실어 오면 세션 수가
  // 회원 수의 수백 배라 의미 없이 커진다.
  const discordIds = inactive
    .map(({ id }) => byId.get(id)?.discordUserId)
    .filter((v): v is string => v !== null && v !== undefined);

  const sessions = discordIds.length
    ? await prisma.voiceSession.findMany({
        where: {
          discordUserId: { in: discordIds },
          joinedAt: { gte: new Date(now.getTime() - VOICE_LOOKBACK_DAYS * 86_400_000) },
        },
        select: { discordUserId: true, joinedAt: true, lastSeenAt: true, endedAt: true },
      })
    : [];

  const sessionsByUser = new Map<string, VoiceSessionWindow[]>();
  for (const s of sessions) {
    const list = sessionsByUser.get(s.discordUserId) ?? [];
    list.push({ joinedAt: s.joinedAt, lastSeenAt: s.lastSeenAt, endedAt: s.endedAt });
    sessionsByUser.set(s.discordUserId, list);
  }

  const rows: InactiveRow[] = inactive.map(({ id, daysSinceActive }) => {
    const m = byId.get(id)!;
    const voiceEnd = m.discordUserId
      ? lastQualifyingSessionEnd(sessionsByUser.get(m.discordUserId) ?? [])
      : null;

    return {
      id,
      name: m.realName ?? m.discordDisplayName ?? m.discordHandle ?? "이름 미확인",
      discordName: m.discordDisplayName ?? m.discordHandle ?? "-",
      daysSinceActive,
      // 저장된 날 그대로 — 경과일에서 역산하면 시각에 따라 하루 어긋나고, 관리자가
      // 고친 값이 다르게 보인다.
      lastActiveDate: toLocalDate(m.lastActiveAt ?? m.createdAt),
      lastVoiceDate: voiceEnd ? toLocalDate(voiceEnd) : null,
      mmr: m.mmr,
      gameCount: m._count.participants,
    };
  });

  const totalMembers = members.length || 1;

  return {
    rows,
    totalInactive: rows.length,
    longInactiveCount: rows.filter((r) => r.daysSinceActive >= LONG_INACTIVITY_THRESHOLD_DAYS).length,
    ratioLabel: `${Math.round((rows.length / totalMembers) * 100)}%`,
  };
}
```

- [ ] **Step 4: 테스트가 통과하는 것을 확인한다**

```bash
npx vitest run lib/queries/inactive.test.ts
```

Expected: PASS.

- [ ] **Step 5: 표와 카드의 칸을 바꾼다**

`apps/dashboard/components/InactiveTable.tsx`:
- 「카톡 닉네임」 헤더를 「디코 별명」으로, `row.kakaoNickname`을 `row.discordName`으로 바꾼다.
- 그 오른쪽에 칸을 하나 더한다. 헤더는 「마지막 음성 1시간」, 값은 `row.lastVoiceDate ?? "기록 없음"`.
- 헤더 `<th>`와 본문 `<td>`의 개수가 맞는지, grid 레이아웃이면 열 수(`grid-cols-*`)를 하나 늘렸는지 확인한다.

`apps/dashboard/components/InactiveCard.tsx`:
- 같은 교체를 하고, 카드 본문에 한 줄 더한다:

```tsx
        <div className="flex justify-between">
          <span className="text-faint">마지막 음성 1시간</span>
          <span>{row.lastVoiceDate ?? "기록 없음"}</span>
        </div>
```

- [ ] **Step 6: 커밋**

```bash
git add apps/dashboard/lib/queries/inactive.ts apps/dashboard/lib/queries/inactive.test.ts apps/dashboard/components/InactiveTable.tsx apps/dashboard/components/InactiveCard.tsx
git commit -m "feat(dashboard): base the inactivity report on Discord identity and voice sessions"
```

---

### Task 4: 대시보드 조회에서 묘비와 카톡을 걷어낸다

**Files:**
- Modify: `apps/dashboard/lib/queries/members.ts` (+test)
- Modify: `apps/dashboard/lib/queries/linked-members.ts` (+test)
- Modify: `apps/dashboard/lib/queries/member-info.ts` (+test)
- Modify: `apps/dashboard/lib/queries/member-admin.ts` (+test)
- Modify: `apps/dashboard/lib/queries/game-history.ts` (+test)
- Modify: `apps/dashboard/lib/queries/player-stats.ts` (+test)
- Modify: `apps/dashboard/lib/queries/draft-pool.test.ts`
- Modify: `apps/dashboard/lib/queries/pending-accounts.ts`
- Delete: `apps/dashboard/lib/queries/link-candidates.ts` (+test)

**Interfaces:**
- Consumes: `getDisplayName` (Task 2)
- Produces:
  - `MemberSort`에서 `"kakaoNickname"` → `"discordName"`
  - `MemberRow`에서 `kakaoNickname` → 삭제, `hasKakao` → 삭제, `isHalf` → 삭제
  - `getLinkedMembers()` 시그니처 불변

- [ ] **Step 1: 어디를 고쳐야 하는지 센다**

```bash
grep -rn "kakao\|Kakao\|mergedIntoId\|absorbed" apps/dashboard/lib/queries
```

이 목록이 이 태스크의 작업 범위다. 끝나면 결과가 비어야 한다.

- [ ] **Step 2: `members.ts`를 고친다**

`MemberWithCounts`에서 `absorbed` 필드를 지운다:

```ts
type MemberWithCounts = Member & { _count: ActivityCounts };
```

`hasKakao` · `isHalfMember` · `displayKakaoNickname` 세 함수를 통째로 지운다.

`MemberSort`를 바꾼다:

```ts
export type MemberSort = "mmr" | "realName" | "discordName" | "tier";

const MEMBER_SORTS: MemberSort[] = ["mmr", "realName", "discordName", "tier"];
```

`orderByFor`의 마지막 줄을 바꾼다:

```ts
  return [{ discordDisplayName: { sort: dir, nulls: "last" } }, { id: "asc" }];
```

`MemberRow`에서 `kakaoNickname` · `isHalf` · `hasKakao` · `hasDiscord` · `aliasCount` 다섯 필드를 지운다. (`hasDiscord`는 "디코만/카톡만" 필터용이었고 그 필터가 사라진다. `aliasCount`는 묘비 수다.)

`isInactiveMember`에서 카톡 조건을 뺀다:

```ts
// getInactiveMembers와 같은 규칙. 마지막 활동이 없으면 가입일부터 센다.
function isInactiveMember(m: MemberWithCounts, now: Date): boolean {
  return daysSince(m.lastActiveAt ?? m.createdAt, now)! >= INACTIVITY_THRESHOLD_DAYS;
}
```

`toRow`에서 묘비 합산을 지운다:

```ts
  const mentionCount = m._count.mentionLogs;   // Task 8에서 이 줄과 필드가 함께 사라진다
  const gameCount = m._count.participants;
```

그리고 `kakaoNickname` · `isHalf` · `hasKakao` · `hasDiscord` · `aliasCount` 반환을 지운다.

`tallyRecords`에서 `ownerOf` 맵을 없앤다 — 묘비가 없으니 회원 id가 곧 주인이다:

```ts
async function tallyRecords(members: MemberWithCounts[], mode: GameMode): Promise<Map<string, MemberRecord>> {
  const record = new Map<string, MemberRecord>(members.map((m) => [m.id, { wins: 0, losses: 0 }]));
  if (record.size === 0) return record;

  const countedGame = await getCountedGameFilter(prisma);
  const participations = await prisma.gameParticipant.findMany({
    where: { memberId: { in: [...record.keys()] }, gameResult: countedGame },
    select: { memberId: true, team: true, gameResult: { select: { winner: true, mode: true } } },
  });

  for (const p of participations) {
    if (p.gameResult.mode !== mode) continue;
    const tally = record.get(p.memberId);
    if (!tally) continue;
    if (p.team === p.gameResult.winner) tally.wins += 1;
    else tally.losses += 1;
  }

  return record;
}
```

`getMemberListData`의 `findMany`에서 `where: { mergedIntoId: null }`과 `absorbed` include를 지운다:

```ts
  const allMembers = await prisma.member.findMany({
    orderBy: orderByFor(sort, dir),
    include: { _count: { select: { mentionLogs: true, participants: true } } },
  });
```

`matchesQuery`에서 묘비 닉네임과 카톡 닉네임을 뺀다:

```ts
    return [row.realName, m.discordDisplayName, m.discordHandle].some(
      (v) => v !== null && v.toLowerCase().includes(trimmedQuery)
    );
```

- [ ] **Step 3: `members.test.ts`를 고친다**

`kakaoUserId` / `kakaoNickname` / `mergedIntoId` / `absorbed`를 쓰는 픽스처와, 반쪽 배지·연결 상태 필터·묘비 합산을 검증하던 테스트를 지운다. 그리고 Review Focus의 옛 URL 케이스를 더한다:

```ts
  it("falls back to the default sort for a query string from before the rename", () => {
    expect(parseMemberSort("kakaoNickname")).toBe("mmr");
  });

  it("accepts the new discordName sort", () => {
    expect(parseMemberSort("discordName")).toBe("discordName");
  });
```

- [ ] **Step 4: `linked-members.ts`를 고친다**

`where` 절을 통째로 바꾼다:

```ts
  const members = await prisma.member.findMany({
    where: {
      OR: [
        // 회원은 길드 임포트로만 생기므로 보통 이쪽이다.
        { discordUserId: { not: null } },
        // saveGameResult와 같은 완화. 리플레이가 "그 사람이 그 경기를 뛰었다"는 1차
        // 증거라서, 라이엇 계정이 붙은 회원은 수동 입력 화면에도 보여야 한다.
        { riotAccounts: { some: {} } },
      ],
    },
    orderBy: { mmr: "desc" },
  });
```

`getDisplayName(m)`은 Task 2에서 인터페이스가 바뀌었으니 그대로 넘겨도 되는지 확인한다 — `Member`는 `realName`/`discordDisplayName`/`discordHandle`를 다 갖고 있으므로 그대로 둔다.

- [ ] **Step 5: 나머지 조회들을 고친다**

Step 1의 grep 목록을 따라 하나씩:

- `member-info.ts` · `member-admin.ts` — `where: { mergedIntoId: null }` 삭제, `absorbed` include 삭제, 카톡 닉네임을 내보내던 필드를 `discordName`(`discordDisplayName ?? discordHandle ?? "-"`)으로 바꾼다.
- `game-history.ts` — 참가자 이름에 쓰던 카톡 폴백을 지우고 `getDisplayName`에 맡긴다.
- `player-stats.ts` · `draft-pool.ts` — `mergedIntoId: null` 필터만 지운다.
- `pending-accounts.ts` — 후보 회원을 고를 때 쓰던 `kakaoNickname`을 `RiotMatchMember`의 새 모양(`realName`/`discordDisplayName`/`riotId`)에 맞춰 지운다.

각 파일의 `.test.ts`에서도 같은 픽스처를 걷어낸다.

- [ ] **Step 6: `link-candidates`를 지운다**

```bash
rm apps/dashboard/lib/queries/link-candidates.ts apps/dashboard/lib/queries/link-candidates.test.ts
```

(쓰는 쪽은 `AccountMappingPanel`과 `/link-accounts` 페이지다 — Task 6에서 지운다. 지금은 타입 에러가 남아 있어도 된다.)

- [ ] **Step 7: 조회 테스트를 돌린다**

```bash
npx vitest run lib/queries
```
(cwd = `apps/dashboard`)

Expected: PASS. (Task 6에서 지울 페이지들은 테스트가 없으므로 여기에 영향을 주지 않는다.)

- [ ] **Step 8: 커밋**

```bash
git add apps/dashboard/lib/queries
git commit -m "refactor(dashboard): drop tombstone and Kakao handling from every query"
```

---

### Task 5: 뮤테이션에서 흡수·해제를 들어낸다

**Files:**
- Delete: `apps/dashboard/lib/mutations/absorb-member.ts` (+test)
- Delete: `apps/dashboard/lib/mutations/release-member.ts` (+test)
- Delete: `apps/dashboard/lib/mutations/normalize-kakao-nicknames.ts` (+test)
- Delete: `apps/dashboard/scripts/normalize-kakao-nicknames.ts`
- Delete: `apps/dashboard/lib/kakao-import/` (디렉터리 전체)
- Modify: `apps/dashboard/lib/mutations/delete-member.ts` (+test)
- Modify: `apps/dashboard/lib/mutations/save-game-result.ts` (+test)
- Modify: `apps/dashboard/lib/mutations/save-replay-import.ts` (+test)
- Modify: `apps/dashboard/lib/mutations/register-riot-accounts-from-hints.ts` (+test)

**Interfaces:**
- Consumes: Task 2·4의 결과
- Produces: `deleteMember` / `saveGameResult` / `saveReplayImport` / `registerRiotAccountsFromHints` 시그니처 불변

- [ ] **Step 1: 파일들을 지운다**

```bash
cd apps/dashboard
rm lib/mutations/absorb-member.ts lib/mutations/absorb-member.test.ts
rm lib/mutations/release-member.ts lib/mutations/release-member.test.ts
rm lib/mutations/normalize-kakao-nicknames.ts lib/mutations/normalize-kakao-nicknames.test.ts
rm scripts/normalize-kakao-nicknames.ts
rm -r lib/kakao-import
```

- [ ] **Step 2: `delete-member.ts`를 고친다**

묘비를 함께 지우던 로직을 들어낸다. 남는 것은 "이 회원의 참가 기록·멘션 로그·라이엇 계정을 지우고 회원을 지운다"뿐이다:

```ts
/**
 * 회원 하나와 그에 딸린 기록을 지운다.
 *
 * RiotAccount를 명시적으로 지우는 이유는 FK가 onDelete: Restrict이기 때문이다. 이
 * 테이블에서 memberId = null은 "연결 안 됨"이 아니라 "우리 회원이 아님을 확인함"이라는
 * 확정 상태라, Prisma 기본값인 SET NULL을 그대로 뒀다면 회원을 지울 때 그 계정이
 * 조용히 "회원 아님"으로 뒤바뀐다. 그래서 FK는 막아 두고 여기서 직접 지운다.
 */
export async function deleteMember(prisma: PrismaClient, memberId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.gameParticipant.deleteMany({ where: { memberId } });
    await tx.mentionLog.deleteMany({ where: { memberId } });   // Task 8에서 이 줄이 사라진다
    await tx.riotAccount.deleteMany({ where: { memberId } });
    await tx.member.delete({ where: { id: memberId } });
  });
}
```

`delete-member.test.ts`에서 묘비를 만들어 함께 지워지는지 보던 테스트를 지우고, 나머지는 그대로 둔다.

- [ ] **Step 3: `save-game-result.ts`의 "연결된 회원" 조건을 고친다**

`"디코 AND 카톡" 또는 "PUUID가 있는 RiotAccount"`였던 조건에서 카톡 쪽을 뺀다:

```ts
      // 경기를 뛸 자격. 디스코드가 있거나, 리플레이로 확인된 라이엇 계정이 붙어 있으면
      // 된다 — 리플레이가 "그 사람이 그 경기를 뛰었다"는 1차 증거다.
      OR: [{ discordUserId: { not: null } }, { riotAccounts: { some: {} } }],
```

`mergedIntoId: null` 필터도 지운다. 그리고 `lastActiveAt`을 경기 날짜로 올리는 기존 동작(뒤로 당기지 않음)은 **그대로 둔다** — 음성과 함께 두 신호가 같은 컬럼을 올린다.

`save-game-result.test.ts`에서 "카톡이 없어서 거부된다"를 검증하던 테스트를 지우고, 대신 더한다:

```ts
  it("accepts a Discord-only member — there is no second identity to wait for", async () => {
    const member = await prisma.member.create({
      data: { discordUserId: "d1", discordHandle: "k._.dj" },
    });

    await expect(
      saveGameResult(prisma, {
        playedAt: new Date("2026-10-01"),
        winner: "BLUE",
        mode: "RIFT",
        participants: [{ memberId: member.id, team: "BLUE" }],
      })
    ).resolves.toBeDefined();
  });
```

(기존 테스트의 `saveGameResult` 호출 형태를 그대로 베껴 참가자 수를 맞춘다 — 이 저장소의 테스트가 10명을 요구하면 10명을 만든다.)

- [ ] **Step 4: `save-replay-import.ts`에서 `absorbedFromId` 정리를 뺀다**

"이미 알고 있는 PUUID를 다른 회원에게 재배정하면 그 `RiotAccount`의 `absorbedFromId`를 지운다"는 블록을 통째로 지운다. 묘비가 없으니 지울 표식도 없다. 배정된 회원이 전부 실재하는지 먼저 확인하는 블록은 **그대로 둔다** — 그게 없으면 FK 위반이 알아보기 힘든 Postgres 에러로 터진다.

- [ ] **Step 5: `register-riot-accounts-from-hints.ts`에서 카톡 힌트를 뺀다**

힌트를 모으는 자리에서 카톡 닉네임(묘비 포함)을 지운다. 남는 소스는 **디코 서버 별명**과 **`Member.riotId`** 둘이다. `kakaoRiotHint` import를 지우고, 묘비를 훑던 `absorbed` include도 지운다.

테스트에서 "카톡 닉네임에 적힌 Riot ID로도 찾는다"를 검증하던 케이스를 지운다. 디코 별명과 `riotId`로 찾는 케이스는 그대로 둔다.

- [ ] **Step 6: 뮤테이션 테스트를 돌린다**

```bash
npx vitest run lib/mutations
```

Expected: PASS.

- [ ] **Step 7: 커밋**

```bash
git add apps/dashboard/lib apps/dashboard/scripts
git commit -m "refactor(dashboard): remove absorb/release and the Kakao import pipeline"
```

---

### Task 6: 화면에서 카톡을 지운다

**Files:**
- Delete: `apps/dashboard/app/kakao-import/` (디렉터리 전체)
- Delete: `apps/dashboard/components/KakaoImportForm.tsx`
- Delete: `apps/dashboard/components/KakaoImportGuide.tsx`
- Delete: `apps/dashboard/components/AccountMappingPanel.tsx`
- Modify: `apps/dashboard/app/link-accounts/page.tsx`
- Modify: `apps/dashboard/app/link-accounts/actions.ts`
- Modify: `apps/dashboard/components/AppShell.tsx`
- Modify: `apps/dashboard/components/MemberTable.tsx`, `MemberCard.tsx`, `MemberFilters.tsx`
- Modify: `apps/dashboard/components/MemberInfoTable.tsx`, `MemberInfoCard.tsx`, `MemberAdminTable.tsx`
- Modify: `apps/dashboard/components/ReplayImportForm.tsx`

**Interfaces:**
- Consumes: Task 3·4의 새 행 모양
- Produces: 없음

- [ ] **Step 1: 카톡 화면과 패널을 지운다**

```bash
cd apps/dashboard
rm -r app/kakao-import
rm components/KakaoImportForm.tsx components/KakaoImportGuide.tsx components/AccountMappingPanel.tsx
```

- [ ] **Step 2: 내비에서 「카톡 불러오기」를 뺀다**

`apps/dashboard/components/AppShell.tsx`:
- `activeNav` 유니온에서 `| "kakao-import"`를 지운다.
- 내비 항목 `{ key: "kakao-import", href: "/kakao-import", label: "카톡 불러오기", icon: "message" },` 줄을 지운다.
- `desktopOnly` 설명 주석에서 "카톡 불러오기"를 뺀다.
- 사이드바 배지용 미활동 쿼리에서 `kakaoUserId`/`kakaoNickname`/`absorbed`/`mergedIntoId`를 지우고 `getInactiveMembers`의 새 입력(`id`/`lastActiveAt`/`createdAt`)에 맞춘다:

```tsx
  const allMembersForInactivity = await prisma.member.findMany({
    select: { id: true, lastActiveAt: true, createdAt: true },
  });
  const inactiveCount = getInactiveMembers(allMembersForInactivity, new Date()).length;
```

- [ ] **Step 3: `/link-accounts`를 라이엇 전용으로 만든다**

`apps/dashboard/app/link-accounts/page.tsx`:
- `AccountMappingPanel` import와 그것을 쓰는 JSX를 지운다.
- `Promise.all`에서 `kakaoAccounts`와 `membersWithAliases`를 지운다. 남는 것은 라이엇 후보·갱신 버튼에 필요한 것들뿐이다.
- `AppShell`의 제목을 바꾼다: `pageTitle="라이엇 계정 연결"`, `pageDesc="디스코드 회원에게 라이엇 계정을 붙입니다"`.
- **경로는 `/link-accounts` 그대로 둔다** — 바꾸면 브라우저가 308을 캐시해 `/members` → `/rift` 때와 같은 문제가 난다.

`apps/dashboard/app/link-accounts/actions.ts`:
- `absorbMember` / `releaseMember`를 부르는 서버 액션을 지운다.
- 길드 임포트 액션은 Phase 1에서 이미 DB 자격증명을 읽도록 고쳤다 — 건드리지 않는다.

`AppShell`의 내비 라벨도 「계정 연결」 → 「라이엇 계정」으로 바꾼다.

- [ ] **Step 4: 회원 표와 카드의 칸을 바꾼다**

`MemberTable.tsx` / `MemberCard.tsx`:
- 「카톡 닉네임」 헤더와 `row.kakaoNickname`을 지우고, 이미 있는 「디코 닉네임」 칸만 남긴다.
- 정렬 링크의 `sort=kakaoNickname`을 `sort=discordName`으로 바꾼다.
- 반쪽 배지(`row.isHalf`)를 그리는 JSX를 지운다.

`MemberFilters.tsx`:
- 연결 상태 필터(전체 / 카톡만 / 디코만)를 통째로 지운다. 판수 필터(전체 / 유저만 / 언랭만)와 활동 필터는 그대로 둔다.
- 모바일 `SortSelect`의 옵션에서 `"kakaoNickname:asc"` 같은 값을 `"discordName:asc"`로 바꾼다.

`MemberInfoTable.tsx` / `MemberInfoCard.tsx` / `MemberAdminTable.tsx`:
- 카톡 닉네임 칸을 디코 별명으로 바꾼다. `/member-admin`은 카톡 관련 편집 칸이 있으면 지운다.

`ReplayImportForm.tsx`:
- 후보 회원을 고르는 목록에서 카톡 닉네임을 띄우던 자리를 디코 별명으로 바꾼다.

- [ ] **Step 5: 남은 참조가 없는지 확인한다**

```bash
grep -rn "kakao\|Kakao\|카톡\|mergedIntoId\|absorbed\|isHalf" apps/dashboard --include="*.ts" --include="*.tsx" | grep -v node_modules | grep -v ".next"
```

Expected: `scripts/audit-kakao-only.ts`(Task 1, 마이그레이션 전까지만 산다)와 Task 8에서 지울 `mentionLog` 참조 말고는 결과가 없어야 한다.

- [ ] **Step 6: 빌드하고 손으로 확인한다**

```bash
npm run build --workspace=dashboard
```

Expected: 타입 에러 없이 빌드 성공.

```bash
npm run dev --workspace=dashboard
```

1. `/rift` — 표에 카톡 칸과 반쪽 배지가 없고, 「디코 닉네임」 헤더를 누르면 정렬된다. 연결 상태 필터가 사라졌다.
2. `/rift?sort=kakaoNickname` — 500이 아니라 기본(MMR) 정렬로 뜬다.
3. 브라우저 폭을 375px로 줄여 `SortSelect`에 「디코 닉네임」이 있는지 본다.
4. `/member-info`, `/member-admin`, `/inactive`, `/match-history`, `/player-stats` — 전부 뜨고 카톡 칸이 없다.
5. `/inactive` — 「디코 별명」과 「마지막 음성 1시간」 칸이 보인다.
6. 사이드바에 「카톡 불러오기」가 없고, `/kakao-import`로 직접 가면 404다.
7. `/link-accounts` — 제목이 「라이엇 계정 연결」이고 후보 매칭 패널이 없으며, 라이엇 갱신 버튼은 그대로다.

- [ ] **Step 7: 커밋**

```bash
git add apps/dashboard
git commit -m "feat(dashboard): drop the Kakao screens, columns and half-member badge"
```

---

### Task 7: 봇에서 카톡 참조를 뺀다

**Files:**
- Modify: `apps/discord-bot/src/commands/record.ts`
- Modify: `apps/discord-bot/src/lib/get-leaderboard.test.ts`
- Modify: `apps/discord-bot/src/lib/get-member-by-discord-id.test.ts`

**Interfaces:**
- Consumes: `getDisplayName` (Task 2)
- Produces: 없음

- [ ] **Step 1: 참조를 찾는다**

```bash
grep -rn "kakao\|Kakao\|mergedIntoId\|absorbed" apps/discord-bot/src
```

- [ ] **Step 2: `record.ts`를 고친다**

이름을 만들 때 카톡 닉네임을 보던 자리를 `getDisplayName`에 맡기거나 `discordDisplayName ?? discordHandle`로 바꾼다. `mergedIntoId: null` 필터가 있으면 지운다.

- [ ] **Step 3: 테스트 픽스처를 고친다**

`get-leaderboard.test.ts`와 `get-member-by-discord-id.test.ts`에서 `kakaoUserId` / `kakaoNickname`을 쓰는 `member.create` 호출의 그 속성만 지운다. 기대값이 카톡 닉네임이던 곳은 디코 별명으로 바꾼다.

- [ ] **Step 4: 봇 테스트를 돌린다**

```bash
npm run test --workspace=discord-bot
```

Expected: PASS.

- [ ] **Step 5: 커밋**

```bash
git add apps/discord-bot
git commit -m "refactor(bot): identify members by Discord alone"
```

---

### Task 8: 파괴적 마이그레이션과 스키마 드롭

**Files:**
- Modify: `packages/db/prisma/schema.prisma`
- Create: `packages/db/prisma/migrations/<timestamp>_remove_kakao/migration.sql` (손으로 편집)
- Modify: `packages/db/src/test-utils.ts`
- Modify: `packages/db/prisma/seed.ts`
- Modify: `apps/dashboard/lib/mutations/delete-member.ts`
- Modify: `apps/dashboard/lib/queries/members.ts`
- Delete: `apps/dashboard/scripts/audit-kakao-only.ts`

**Interfaces:**
- Consumes: Task 1~7 전부
- Produces: 카톡 컬럼이 없는 스키마

> **이 태스크는 되돌릴 수 없다.** 시작하기 전에 운영 DB의 `pg_dump` 백업이 있어야 하고, Task 1의 점검 결과를 사람이 확인했어야 한다.

- [ ] **Step 1: 스키마에서 카톡을 지운다**

`packages/db/prisma/schema.prisma`:

`model Member`에서 지운다:
```prisma
  kakaoUserId        String?  @unique
  kakaoNickname      String?

  mergedIntoId String?
  mergedInto   Member?  @relation("MemberMerge", fields: [mergedIntoId], references: [id])
  absorbed     Member[] @relation("MemberMerge")

  mentionLogs  MentionLog[]

  @@index([mergedIntoId])
```

`model GameParticipant`에서 지운다 (주석 포함):
```prisma
  absorbedFromId String?
  @@index([absorbedFromId])
```

`model RiotAccount`에서도 같은 두 줄을 지운다.

`model MentionLog { ... }` 블록을 통째로 지운다.

`model Member`의 머리 주석에 한 줄 더한다:

```prisma
// 회원 하나는 디스코드 유저 하나다. 행은 importDiscordMembers로만 생기므로
// discordUserId가 비어 있는 행은 새로 생기지 않는다 — 컬럼이 nullable인 것은 과거
// 데이터 때문이지 "디코 없는 회원"을 허용해서가 아니다.
```

- [ ] **Step 2: 마이그레이션을 생성하되 적용하지는 않는다**

```bash
npm run migrate --workspace=@lolpamin/db -- --create-only --name remove_kakao
```

Expected: `packages/db/prisma/migrations/<timestamp>_remove_kakao/migration.sql`이 생기고 `DROP TABLE "MentionLog"` · `ALTER TABLE "Member" DROP COLUMN "kakaoUserId"` 등을 담고 있다. **아직 DB에 적용되지 않았다.**

- [ ] **Step 3: 생성된 SQL 앞에 데이터 이동을 손으로 끼운다**

`migration.sql`을 열어 **맨 위에** 붙인다 (Prisma가 생성한 문장들은 그대로 아래에 남긴다):

```sql
-- ---------------------------------------------------------------------------
-- 카톡 제거: 스키마를 깎기 전에 데이터를 정리한다. 순서가 중요하다.
-- ---------------------------------------------------------------------------

-- 1a. 생존자와 묘비가 같은 경기에 둘 다 있는 행은 묘비 쪽을 버린다. 그대로 이관하면
--     GameParticipant의 @@unique([gameResultId, memberId])에 걸려 마이그레이션이 멈춘다.
--     생존자 행이 진짜다.
DELETE FROM "GameParticipant" gp
USING "Member" tomb, "GameParticipant" survivor
WHERE gp."memberId" = tomb."id"
  AND tomb."mergedIntoId" IS NOT NULL
  AND survivor."memberId" = tomb."mergedIntoId"
  AND survivor."gameResultId" = gp."gameResultId";

-- 1b. 남은 묘비의 경기 기록과 라이엇 계정을 생존자에게 옮긴다.
UPDATE "GameParticipant" gp
SET "memberId" = tomb."mergedIntoId"
FROM "Member" tomb
WHERE gp."memberId" = tomb."id" AND tomb."mergedIntoId" IS NOT NULL;

UPDATE "RiotAccount" ra
SET "memberId" = tomb."mergedIntoId"
FROM "Member" tomb
WHERE ra."memberId" = tomb."id" AND tomb."mergedIntoId" IS NOT NULL;

-- 2. 묘비를 지운다. 멘션 로그는 어차피 테이블째 사라지지만, FK 때문에 먼저 지워야 한다.
DELETE FROM "MentionLog"
WHERE "memberId" IN (SELECT "id" FROM "Member" WHERE "mergedIntoId" IS NOT NULL);

DELETE FROM "Member" WHERE "mergedIntoId" IS NOT NULL;

-- 3. 디코 없는 회원을 전부 지운다. 경기 기록이 있어도 지운다 — 합의된 결정이고,
--    그 결과 일부 과거 내전이 /match-history에서 10명 미만으로 보인다.
--    RiotAccount.memberId의 FK가 onDelete: Restrict이므로 계정을 먼저 지워야 한다.
DELETE FROM "ChampionMastery"
WHERE "riotAccountId" IN (
  SELECT ra."id" FROM "RiotAccount" ra
  JOIN "Member" m ON ra."memberId" = m."id"
  WHERE m."discordUserId" IS NULL
);

DELETE FROM "RiotAccount"
WHERE "memberId" IN (SELECT "id" FROM "Member" WHERE "discordUserId" IS NULL);

DELETE FROM "GameParticipant"
WHERE "memberId" IN (SELECT "id" FROM "Member" WHERE "discordUserId" IS NULL);

DELETE FROM "MentionLog"
WHERE "memberId" IN (SELECT "id" FROM "Member" WHERE "discordUserId" IS NULL);

DELETE FROM "Member" WHERE "discordUserId" IS NULL;

-- ---------------------------------------------------------------------------
-- 여기부터는 Prisma가 생성한 스키마 변경이다.
-- ---------------------------------------------------------------------------
```

- [ ] **Step 4: 로컬에 적용한다**

```bash
npm run migrate --workspace=@lolpamin/db
npm run generate --workspace=@lolpamin/db
```

Expected: 마이그레이션이 에러 없이 적용된다. 실패하면 **되돌리지 말고** 에러를 읽는다 — FK 순서 문제라면 Step 3의 DELETE 순서를 고치고 로컬 DB를 리셋한 뒤 다시 돌린다.

- [ ] **Step 5: `test-utils.ts`와 `seed.ts`를 고친다**

`packages/db/src/test-utils.ts`에서 `await client.mentionLog.deleteMany();` 줄을 지운다.

`packages/db/prisma/seed.ts`에서 `kakaoUserId` / `kakaoNickname` / `mentionLog`를 쓰는 부분을 지운다. 시드 회원은 `discordUserId` + `discordHandle` + `discordDisplayName`만 갖는다.

- [ ] **Step 6: 남은 타입 에러를 고친다**

```bash
npm run build --workspace=dashboard
```

이제 `mentionLogs` / `mentionLog` / `kakaoNickname`을 참조하는 코드가 전부 타입 에러로 드러난다. 둘을 고친다:

`apps/dashboard/lib/mutations/delete-member.ts` — `mentionLog.deleteMany` 줄을 지운다.

`apps/dashboard/lib/queries/members.ts` — `_count`에서 `mentionLogs`를 지우고, `MemberRow`의 `mentionCount` 필드와 `toRow`의 계산도 지운다. 삭제 확인창(`DeleteMemberButton`)이 그 숫자를 쓰고 있으면 문구에서 멘션 항목을 뺀다.

빌드가 깨끗해질 때까지 반복한다.

- [ ] **Step 7: 점검 스크립트를 지운다**

컬럼이 사라졌으니 더 이상 컴파일되지 않고, 할 일도 끝났다:

```bash
rm apps/dashboard/scripts/audit-kakao-only.ts
```

- [ ] **Step 8: 전체 테스트를 돌린다**

```bash
npm test
```

Expected: 모든 워크스페이스 PASS. 테스트 픽스처에 남은 카톡 속성이 있으면 여기서 전부 드러난다 — 하나씩 지운다.

- [ ] **Step 9: 마지막 확인**

```bash
grep -rn "kakao\|Kakao\|mergedIntoId\|absorbedFromId\|mentionLog\|MentionLog" apps packages --include="*.ts" --include="*.tsx" --include="*.prisma" | grep -v node_modules | grep -v ".next" | grep -v "/migrations/"
```

Expected: 결과 없음. (마이그레이션 SQL은 역사 기록이라 남는다.)

- [ ] **Step 10: 커밋**

```bash
git add packages apps
git commit -m "feat!: remove KakaoTalk from the schema and delete Discord-less members"
```

---

### Task 9: 문서와 배포

**Files:**
- Modify: `CLAUDE.md`
- Modify: `README.md` (있으면)

**Interfaces:**
- Consumes: Task 1~8 전부
- Produces: 없음

- [ ] **Step 1: `CLAUDE.md`를 고친다**

고칠 곳:

1. **"What this is"** — "detects members who have gone inactive in the group's KakaoTalk open chatroom"을 "detects members who have stopped showing up in the group's Discord voice channels"로 바꾼다. 세 번째 앱 `apps/kakao-bot` 문단과 수동 `.txt` 업로드 설명을 지운다(삭제된 앱의 역사는 남기되, "manual .txt export upload replaced it"은 더 이상 사실이 아니므로 한 줄로 줄인다).
2. **"Domain model and its non-obvious rules"** — 반쪽 회원·흡수·해제·매치 키·카톡 임포트 문단을 전부 지운다. 그 자리에:

```markdown
`Member`는 디스코드 유저 하나다. 행은 길드 임포트(`importDiscordMembers`)로만 생기고
손으로 회원을 만드는 뮤테이션은 없다 — `discordUserId`가 nullable인 것은 과거 데이터
때문이지 "디코 없는 회원"을 허용해서가 아니다. `realName`/`age`는 `/member-admin`에서
손으로 넣는 값이고 어디서도 자동으로 채워지지 않는다.

미활동은 디스코드 음성 체류로 잰다 — 최근 7일 안에 **끊김 없이 60분 이상** 머문 적이
없으면 미활동, 14일까지 없으면 더 심각하다(`INACTIVITY_THRESHOLD_DAYS`,
`LONG_INACTIVITY_THRESHOLD_DAYS`, `VOICE_ACTIVE_SESSION_MINUTES`). 합산이 아니라 연속인
이유는 재려는 것이 "같이 한 판 했는가"에 가깝기 때문이다. `/inactive`의 날짜 계산은
`Member.lastActiveAt`을 보는데, 그 값은 음성(봇)·경기 저장·관리자 수동 입력 셋이
올리는 파생 캐시다 — 셋 다 뒤로 당기지는 않는다. 어느 신호에서 왔는지 구별되지 않아서
`/inactive`에 「마지막 음성 1시간」 칸을 따로 둔다.
```

3. **라이엇 매칭 문단** — "카톡 닉네임"을 힌트 소스에서 빼고, 실명 조각 신호가 손으로 넣은 `Member.realName`에만 기댄다고 고친다. 실명이 비어 있으면 그 신호가 0이라는 점을 적는다.
4. **Mobile 절** — 화면 목록에서 `kakao-import`를 뺀다.
5. **"Known inconsistencies"** — `isHalfMember`가 `saveGameResult`와 다르다는 항목이 있으면 지운다. 반쪽 개념이 없어졌다.

- [ ] **Step 2: 커밋**

```bash
git add CLAUDE.md
git commit -m "docs: describe the Discord-only domain and voice-based inactivity"
```

- [ ] **Step 3: 배포 전 백업을 확인한다**

```bash
ssh ... 'cd ~/lolpamin && sudo docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U lolpamin lolpamin' > ~/lolpamin-backup-$(date +%Y%m%d).sql
ls -la ~/lolpamin-backup-*.sql
```

Expected: 파일이 생기고 크기가 0이 아니다. **이 파일이 유일한 복구 수단이다.**

- [ ] **Step 4: 배포한다**

```bash
git archive main | ssh -i "$KEY" -p "$PORT" "$USER@$IP" 'tar x -C ~/lolpamin'
ssh ... 'cd ~/lolpamin && sudo docker compose -f docker-compose.prod.yml build'
ssh ... 'cd ~/lolpamin && sudo docker compose -f docker-compose.prod.yml up -d'
```

주의: `git archive`는 덮어쓰기만 한다. 삭제된 파일은 서버에 남으므로 손으로 지운다:

```bash
ssh ... 'cd ~/lolpamin && rm -rf apps/dashboard/app/kakao-import apps/dashboard/lib/kakao-import apps/dashboard/components/KakaoImportForm.tsx apps/dashboard/components/KakaoImportGuide.tsx apps/dashboard/components/AccountMappingPanel.tsx'
```

(남아 있어도 빌드가 참조하지 않으면 무해하지만, 다음 사람이 읽고 혼동한다.)

- [ ] **Step 5: 마이그레이션이 적용됐는지 확인한다**

```bash
ssh ... 'cd ~/lolpamin && sudo docker compose -f docker-compose.prod.yml logs --tail=80 dashboard'
```

Expected: `prisma migrate deploy`가 `remove_kakao`를 적용한 로그가 보이고 컨테이너가 살아 있다. 실패했다면 컨테이너가 안 뜬다 — 그 경우 백업에서 복구하고 원인을 찾는다.

- [ ] **Step 6: 화면을 확인한다**

브라우저로 `http://<서버>:3200`에 들어가:

1. `/rift`, `/aram` — 목록이 뜨고 카톡 칸이 없다.
2. `/inactive` — 미활동 목록이 뜨고, 「마지막 음성 1시간」에 Phase 2가 모은 날짜가 **실제로 들어 있다**. 전부 "기록 없음"이면 Phase 2가 충분히 안 돌았다는 뜻이다.
3. `/match-history` — 뜬다. 인원이 줄어든 판이 Task 1 점검에서 센 수만큼 있다.
4. `/member-info`, `/member-admin`, `/player-stats`, `/matches` — 전부 뜬다.
5. 디스코드에서 `/mmr`, `/랭킹`, `/전적` — 응답이 온다.

- [ ] **Step 7: 커밋할 것이 남았으면 커밋한다**

(보통 없다. Step 1에서 이미 커밋했다.)

---

## 완료 기준

- `npm test`가 모든 워크스페이스에서 통과한다.
- 저장소에 `kakao` / `mergedIntoId` / `absorbedFromId` / `MentionLog` 참조가 남아 있지 않다(마이그레이션 SQL 제외).
- 운영 DB에 `discordUserId`가 null인 회원이 없다:
  `select count(*) from "Member" where "discordUserId" is null;` → 0
- `/inactive`가 음성 체류를 근거로 목록을 내고 「마지막 음성 1시간」 칸에 실제 날짜가 들어 있다.
- 디스코드 슬래시 명령어가 전부 응답한다.
- `pg_dump` 백업 파일이 손이 닿는 곳에 보관돼 있다.
