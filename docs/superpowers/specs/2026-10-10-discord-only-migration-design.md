# 디스코드 전용 전환 설계

작성일: 2026-10-10

## 배경과 목적

지금 `Member`는 디스코드 쪽과 카카오톡 쪽이 따로 도착해 나중에 합쳐지는 두 축의
신원이다. 카톡은 두 가지 역할을 한다 — 신원의 두 번째 축(반쪽 회원, 흡수·해제,
`/link-accounts`의 후보 매칭, 닉네임에서 긁어낸 실명·나이), 그리고 유일한 활동
신호(`MentionLog` → `/inactive`).

목적은 **이 코드 한 벌을 디스코드만 쓰는 다른 모임에도 올릴 수 있게 만드는 것**이다.
그 목적에 카톡은 두 가지로 걸린다. 첫째, 카톡 축이 있으면 그 축이 비어 있는 모임에서
회원이 영원히 "반쪽"으로 남는다. 둘째, 디스코드 접속 정보가 서버의 `.env`에 박혀 있어
새 모임에 붙이려면 서버에 SSH로 들어가야 한다.

그래서 **토글이나 선택지를 두지 않고 카톡을 완전히 들어낸다.** 조건부로 남기면
"카톡이 있는 경우"와 "없는 경우" 두 벌의 동작을 영원히 들고 가게 되고, 어느 쪽도
제대로 테스트되지 않는다.

## 결정 요약

| 항목 | 결정 |
|---|---|
| 카톡 지원 | 토글 없이 완전 제거 |
| 신원 축 | 디스코드 단일. 회원 = 디스코드 유저 |
| 흡수·해제(묘비) 구조 | 제거 |
| 실명·나이 | `/member-admin` 손 입력만 (닉네임 파싱 없음) |
| 미활동 판정 | 디스코드 **음성 채널 연속 60분 이상** 체류 유무 |
| 미활동 기간 | 기존 그대로 7일 / 14일 |
| 디스코드 설정 | `.env` 제거, DB 싱글턴 + `/admins` 편집 (env 폴백 없음) |
| 슬래시 명령어 등록 | 봇이 `ClientReady`에서 자동 등록 |
| 카톡 전용 회원(디코 없음) | 경기 기록 유무와 무관하게 **전부 삭제** |

## 범위 밖

- MMR 계산식, 리셋, 리플레이 임포트, 팀 빌더, 추첨, 브랜딩·스킨은 건드리지 않는다.
- 라이엇 계정 등록·매칭은 남는다. 카톡 닉네임이 매칭 힌트의 소스 중 하나였던 부분만
  빠진다.
- 음성 체류 데이터로 통계 화면을 만들지 않는다. 이번에는 수집과 미활동 판정까지다.

---

## 1. 도메인 모델

### 사라지는 컬럼·테이블

| 대상 | 비고 |
|---|---|
| `Member.kakaoUserId`, `Member.kakaoNickname` | 컬럼 드롭 |
| `Member.mergedIntoId` + `mergedInto`/`absorbed` 관계 | 묘비 구조 전체 |
| `GameParticipant.absorbedFromId` | 흡수 되돌리기 근거 |
| `RiotAccount.absorbedFromId` | 같음 |
| `MentionLog` 모델 + `Member.mentionLogs` | 테이블 드롭 |

### 남기는 것과 그 이유

`Member.discordUserId`는 **nullable 그대로 둔다.** 쓰는 쪽은 "회원 = 디코 유저"로
바뀌지만, 컬럼을 `NOT NULL`로 조이면 마이그레이션이 레거시 행 하나에 걸려 멈춘다.
불변식은 타입이 아니라 **생성 경로가 하나뿐이라는 사실**이 지킨다 — 회원은
`importDiscordMembers`로만 생기고, 손으로 회원을 만드는 뮤테이션은 지금도 없으며
추가하지 않는다.

`Member.realName` / `Member.age`는 컬럼 그대로 남고 `/member-admin` 손 입력이 유일한
소스가 된다. 지금 DB에 들어 있는 값(카톡 닉네임에서 파싱돼 저장된 것)은 살아남는다 —
파싱 코드가 없어지는 것이지 값이 없어지는 것이 아니다.

### 연쇄 효과

거의 모든 쿼리에서 `where: { mergedIntoId: null }`과 묘비 합산(`absorbed.reduce(...)`)이
사라진다. `queries/members.ts`의 `hasKakao` / `displayKakaoNickname` / `isHalfMember`,
`tallyRecords`의 `ownerOf` 맵, `queries/inactive.ts`의 `effectiveKakaoNickname`,
`AppShell`의 사이드바 배지 쿼리가 각각 한 단계씩 단순해진다.

`getDisplayName`은 다음으로 바뀐다:

```
realName ?? discordDisplayName ?? discordHandle ?? "이름 미확인"
```

지금은 `discordHandle`(`k._.dj` 같은 값)을 먼저 보는데 서버 별명이 사람을 알아보기
훨씬 쉽고, `queries/members.ts`의 `displayDiscordName`은 이미 그 순서를 쓴다.

---

## 2. 음성 체류 수집과 미활동 판정

### 새 모델

```prisma
// 한 사람의 음성 채널 체류 한 번. 회원 FK가 없다 — 길드 임포트 전에 음성에 들어온
// 사람도 기록돼야 하고, 회원 삭제가 수집을 막아서는 안 된다. 회원과는 읽을 때
// Member.discordUserId로 잇는다(ReplayPlayerStat이 puuid로 잇는 것과 같은 모양).
model VoiceSession {
  id            String    @id @default(uuid())
  discordUserId String
  joinedAt      DateTime
  // 봇이 5분마다 갱신하는 "아직 거기 있더라" 표시. 봇이 죽거나 재배포돼도 이 값이
  // 세션의 마지막 확인 시각으로 남아, 끊긴 세션의 길이를 과대 계상하지 않는다.
  lastSeenAt    DateTime
  // 퇴장을 실제로 관측했을 때만 채운다. null이면 접속 중이거나 봇이 놓친 세션이다.
  endedAt       DateTime?

  @@index([discordUserId, joinedAt])
}
```

체류 시간은 `(endedAt ?? lastSeenAt) - joinedAt`이다. **끊긴 세션이 영원히 자라지
않는 것**이 이 설계의 핵심이다. 봇이 죽은 채로 사흘이 지나도 그 세션은 마지막
하트비트에서 멈춘다.

### 봇이 하는 일

이 변경으로 봇이 **처음으로 DB에 쓰기를 한다.** 지금까지는 읽기 전용이었다.

- 인텐트에 `GatewayIntentBits.GuildVoiceStates`를 추가한다. 특권 인텐트가 아니라
  포털에서 따로 켤 필요가 없다.
- `Events.VoiceStateUpdate`:
  - 채널 없음 → 있음: 세션 시작 (`joinedAt = lastSeenAt = now`)
  - 있음 → 없음: 열린 세션에 `endedAt = now`
  - 채널 이동(있음 → 다른 있음): **같은 세션으로 본다.** 재는 것은 "어느 방에
    있었나"가 아니라 "음성에 있었나"다.
- 5분마다 현재 음성에 있는 전원의 `lastSeenAt`을 `now`로 갱신한다.
- 기동 직후: 열린 세션을 전부 `endedAt = lastSeenAt`으로 닫고, 지금 음성에 있는
  사람들로 새 세션을 연다.

재시작이 한 시간짜리 세션을 30분 두 개로 쪼갤 수 있다. 이건 받아들인다 — 재시작은
드물고, 대안(세션 이어붙이기)은 "봇이 꺼져 있던 동안 나갔다 들어온 사람"을 구별할
방법이 없어 더 틀린다.

### 판정 규칙

`packages/core`에 순수 함수로 둔다. 두 파일로 나눈다 — 체류 길이와 "자격을 갖춘 세션이
있는가"는 `voice-activity.ts`(`VOICE_ACTIVE_SESSION_MINUTES`도 여기 산다), 경과일 계산과
임계값 비교는 기존 `inactivity.ts`가 그대로 맡는다. 아래 "lastActiveAt의 운명"대로
`/inactive`의 날짜 계산은 바뀌지 않으므로, `inactivity.ts`에서 빠지는 것은 카톡 자격
필터 하나뿐이다.

> 최근 **7일** 안에 끝난 체류 중 **끊김 없이 60분 이상**인 것이 하나라도 있으면 활동.
> 없으면 미활동이고, **14일**까지 없으면 심각(장기 미활동).

창(window)의 기준 시각은 세션의 끝(`endedAt ?? lastSeenAt`)이다. 기존의
`kakaoUserId`/`kakaoNickname` 자격 필터는 사라진다 — 이제 모든 회원이 판정 대상이다.

상수는 기존 이름을 그대로 쓴다: `INACTIVITY_THRESHOLD_DAYS = 7`,
`LONG_INACTIVITY_THRESHOLD_DAYS = 14`. 새로 `VOICE_ACTIVE_SESSION_MINUTES = 60`.

### `lastActiveAt`의 운명

컬럼을 남기고 **파생 캐시**로 쓴다. 봇이 어떤 세션의 체류가 60분을 넘기는 순간 그
회원의 `lastActiveAt`을 그때로 올린다(뒤로 당기지 않는다). 경기 저장이 올리는 기존
동작과 `/member-admin`의 수동 날짜 입력도 그대로 살아남는다.

이렇게 두면 `/inactive`의 "마지막 활동 N일 전" 계산과 `queries/members.ts`의 활동
필터가 **지금 코드 그대로** 돌아가고, 음성은 신호가 하나 더 붙은 것이 된다.
`release-member.ts`의 `recomputeLastActiveAt`은 그 파일과 함께 사라진다.

### 보존

`VoiceSession` 행은 지우지 않는다. 40명 규모에서 하루 수십 행이라 몇 년을 둬도 작고,
나중에 "누가 얼마나 같이 노는가"를 보고 싶어질 때 이것이 유일한 원본이다.

---

## 3. 디스코드 설정의 DB 이전

### 새 모델

```prisma
// 디스코드 연결 설정. MmrSetting과 같은 싱글턴(id는 SINGLETON_ID 고정).
// SiteSetting에 합치지 않는 이유는 토큰 때문이다 — 그 행은 브랜딩·테마 조회가
// 통째로 읽어 가는데, 거기에 토큰이 섞이면 언젠가 클라이언트 컴포넌트의 props로
// 흘러나간다. 테이블을 나누면 그 실수가 구조적으로 불가능해진다.
model DiscordSetting {
  id          String   @id
  appId       String?
  guildId     String?
  token       String?
  updatedAt   DateTime @updatedAt
  updatedById String?
}
```

`DISCORD_PUBLIC_KEY`는 옮기지 않고 버린다. HTTP 인터랙션 엔드포인트용인데 이 봇은
게이트웨이로 붙어서 어디에서도 읽지 않는다.

### 읽는 함수를 둘로 나눈다

`apps/dashboard/lib/queries/discord-settings.ts`:

- `getDiscordSettingsStatus()` → `{ appId, guildId, tokenSet: boolean }`.
  `/admins` 화면이 쓴다. **토큰 문자열은 절대 돌려주지 않는다.**
- `getDiscordCredentials()` → 토큰 포함. 서버 액션(길드 회원 임포트)만 호출한다.

### 토큰을 평문으로 둔다

암호화하려면 그 키가 또 어딘가 살아야 하는데 그 자리는 `.env`이고, env를 없애려는
것이 목적이라 자기모순이다. 지금도 `.env` 평문이었고 DB 컨테이너는 호스트 포트를 열지
않으므로 노출면이 늘지는 않는다. 다만 **"관리자 계정이 털리면 봇 토큰이 털린다"는
것은 새로 생기는 사실**이다. 완화책은 입력란을 쓰기 전용으로 두는 것뿐이다 —
조회할 때는 `설정됨 ••••`만 보인다.

**빈 토큰 입력은 "변경 없음"이다, 삭제가 아니다.** 삭제는 별도의 「토큰 지우기」
버튼으로만 한다. 빈 값을 삭제로 치면 서버 ID만 고치려고 저장을 누른 관리자가 봇을
죽이게 되고, 토큰은 화면에 안 보이므로 본인은 무엇을 지웠는지도 모른다.

### `/admins`의 디스코드 패널

`AdminPanel` · `ThemePanel` · `BrandingPanel` 옆에 `DiscordPanel` 하나를 더한다.
앱 ID / 서버 ID / 봇 토큰 세 칸과 저장 버튼, 그리고 **「설정값 받는 법」 버튼**이
모달 레이어(`DiscordSetupGuide`)를 연다. `KakaoImportGuide`가 쓰던 패턴을 그대로
잇는다. 레이어 내용:

1. Discord Developer Portal → New Application → **Application ID** 복사
2. Bot 탭 → Reset Token → **토큰** 복사 (한 번만 보인다)
3. Bot 탭 → Privileged Gateway Intents → **Server Members Intent** 켜기
   (길드 회원 임포트에 필요하다)
4. OAuth2 → URL Generator → `bot` + `applications.commands` 선택, 추가 권한 없이
   초대 URL 생성 → 서버에 초대
5. 디스코드 설정 → 고급 → 개발자 모드 켜기 → 서버 우클릭 → **서버 ID 복사**

### 봇의 기동 흐름

`process.env` 검사(`REQUIRED_ENV_VARS`)를 지우고 다음으로 바꾼다:

1. `DiscordSetting`을 읽는다. 토큰이 비어 있으면 로그에 "디스코드 설정 대기 중"을
   남기고 **죽지 않고** 30초마다 다시 읽는다.
2. 토큰이 들어오면 로그인한다.
3. 로그인 뒤에도 30초마다 다시 읽어, 토큰이나 서버 ID가 바뀌었으면 클라이언트를
   내리고 새 값으로 다시 붙는다.

이 세 줄이 "서버 접근 없이 새 모임에 붙인다"를 실제로 성립시킨다. 2번이 없으면 새
배포에서 봇이 부팅 루프에 빠지고, 3번이 없으면 화면에서 값을 고쳐도 SSH로 들어가
컨테이너를 재시작해야 해서 `/admins`에 둔 의미가 없어진다.

### 슬래시 명령어 등록

봇이 `ClientReady`에서 **스스로 등록한다**(서버 ID가 바뀔 때도). 새 모임에 붙는 순간
명령어가 자동으로 생기고, `deploy-commands`를 깜빡해 명령어가 안 뜨는 기존 함정도
같이 사라진다. `npm run deploy-commands`는 로컬 수동 실행용으로 남기되 `.env` 대신
DB를 읽게 바꾼다.

명령어를 새로 추가할 때 손대야 하는 자리는 셋에서 둘로 준다 — `src/commands/`의 파일과
`src/index.ts`의 `commands` 컬렉션. `deploy-commands.ts`의 `commandPayloads`는 그
컬렉션에서 파생시킨다.

### env 파일

`.env.example`과 `.env.prod.example`에서 `DISCORD_APP_ID` / `DISCORD_PUBLIC_KEY` /
`DISCORD_TOKEN` / `DISCORD_GUILD_ID` 네 줄을 지운다. 폴백은 두지 않는다 — DB가
유일한 소스다.

---

## 4. 화면 변화

| 화면 | 변화 |
|---|---|
| `/kakao-import` | 삭제. 내비에서도 「카톡 불러오기」 제거 |
| `/rift`, `/aram` | 「카톡 닉네임」 칸 → **디코 별명**. 반쪽 배지와 연결 상태 필터 제거. 정렬 키 `kakaoNickname` → `discordName` |
| `/member-info` | 카톡 닉네임 칸 → 디코 별명 |
| `/member-admin` | 카톡 닉네임 표시 제거. 이름·나이는 손 입력만 |
| `/inactive` | 카톡 닉네임 칸 → 디코 별명. **「마지막 1시간 세션」 날짜 칸 추가** |
| `/link-accounts` | **경로 유지**, 제목만 「라이엇 계정 연결」. 카톡↔디코 후보 매칭 패널 제거, 라이엇 배치와 갱신 버튼은 유지 |
| `/admins` | `DiscordPanel` + `DiscordSetupGuide` 추가 |

`/link-accounts`의 경로를 바꾸지 않는 이유는 브라우저가 308을 캐시하기 때문이다 —
`/members` → `/rift` 때 겪은 것과 같은 문제를 또 만들 이유가 없다.

`/inactive`에 「마지막 1시간 세션」 칸을 더하는 이유: `lastActiveAt`이 경기에서 온
것인지 음성에서 온 것인지 수동 입력인지 구별되지 않으면 운영자가 리포트를 믿기 어렵다.

기존 URL의 `?sort=kakaoNickname`은 알 수 없는 값이므로 기본 정렬로 떨어진다
(`parseMemberSort`의 기존 동작). 따로 처리하지 않는다.

---

## 5. 제거 목록

### 통째로 지우는 파일 (각각의 `.test.ts` 동반)

```
apps/dashboard/app/kakao-import/                 (actions.ts, page.tsx)
apps/dashboard/components/KakaoImportForm.tsx
apps/dashboard/components/KakaoImportGuide.tsx   → DiscordSetupGuide로 패턴만 이어짐
apps/dashboard/components/AccountMappingPanel.tsx
apps/dashboard/lib/kakao-import/                 (parse-export, process-export)
apps/dashboard/lib/mutations/absorb-member.ts
apps/dashboard/lib/mutations/release-member.ts
apps/dashboard/lib/mutations/normalize-kakao-nicknames.ts
apps/dashboard/lib/queries/link-candidates.ts
apps/dashboard/scripts/normalize-kakao-nicknames.ts
packages/core/src/parse-kakao-nickname.ts
packages/core/src/normalize-kakao-nickname.ts
packages/core/src/kakao-match-key.ts
packages/core/src/score-account-match.ts
```

### 고치는 파일

- `packages/core`: `inactivity.ts`(새 규칙) · `get-display-name.ts` ·
  `riot-hint.ts`(카톡 힌트 소스 제거) ·
  `score-riot-account-match.ts`(실명 조각이 `realName`만 봄) · `index.ts`
- `apps/dashboard/lib/queries/`: `members` · `inactive` · `linked-members` ·
  `member-info` · `member-admin` · `game-history` · `player-stats` · `draft-pool` ·
  `pending-accounts`
- `apps/dashboard/lib/mutations/`: `delete-member` · `save-game-result` ·
  `save-replay-import` · `register-riot-accounts-from-hints`
- `apps/dashboard/components/`: `MemberTable` · `MemberCard` · `MemberFilters` ·
  `MemberInfoTable` · `MemberInfoCard` · `MemberAdminTable` · `InactiveTable` ·
  `InactiveCard` · `ReplayImportForm` · `AppShell`(내비)
- `apps/discord-bot/src/`: `index.ts` · `deploy-commands.ts` · `commands/record.ts`
- `packages/db/prisma/schema.prisma` · `seed.ts`

### 새로 만드는 파일

```
apps/dashboard/lib/queries/discord-settings.ts
apps/dashboard/lib/mutations/set-discord-settings.ts
apps/dashboard/components/DiscordPanel.tsx
apps/dashboard/components/DiscordSetupGuide.tsx
apps/dashboard/scripts/audit-kakao-only.ts
apps/discord-bot/src/lib/voice-sessions.ts
apps/discord-bot/src/lib/discord-settings.ts
packages/core/src/voice-activity.ts
packages/core/src/normalize-for-match.ts
```

`normalize-for-match.ts`는 새 기능이 아니라 이사다. `normalizeForMatch`는 지금
`kakao-match-key.ts`에 사는데 카톡과 무관한 범용 비교 함수라, 그 파일이 사라질 때 같이
사라지면 `score-riot-account-match.ts`가 깨진다. 같은 이유로 `AccountMatchScore` 타입은
`score-account-match.ts`에서 `score-riot-account-match.ts`로 옮긴다.

봇은 대시보드의 `lib/`를 import할 수 없으므로(다른 앱이다) 설정 읽기를
`apps/discord-bot/src/lib/discord-settings.ts`에 따로 둔다 —
`apps/discord-bot/src/lib/get-game-count.ts`가 대시보드의 `counted-games.ts`를 다시
쓰는 것과 같은 모양이다.

---

## 6. 데이터 마이그레이션

한 마이그레이션 파일에 데이터 이동과 스키마 변경을 이 순서로 쓴다. Prisma가 생성한
`DROP` 문 **앞에** 손으로 쓴 SQL을 넣는다.

1. **묘비 정리.** `mergedIntoId IS NOT NULL`인 회원의 `GameParticipant`와
   `RiotAccount`를 생존자로 옮긴다. 같은 경기에 생존자와 묘비가 둘 다 있어
   `@@unique([gameResultId, memberId])`에 걸리는 행은 **묘비 쪽을 버린다**(생존자 행이
   진짜다). 그 다음 묘비의 `MentionLog`를 지우고 묘비 행을 지운다.
2. **디코 없는 회원 삭제.** `discordUserId IS NULL`인 회원을 **전부** 지운다. 그
   회원의 `GameParticipant` · `RiotAccount`(와 `ChampionMastery` cascade) ·
   `MentionLog`를 먼저 지운다. **경기 기록이 있어도 지운다.**
3. **드롭.** `MentionLog` 테이블, `Member.kakaoUserId` · `kakaoNickname` ·
   `mergedIntoId`, `GameParticipant.absorbedFromId`, `RiotAccount.absorbedFromId`.
4. **생성.** `VoiceSession`, `DiscordSetting`.

순서가 중요하다. 1번을 먼저 해야 묘비가 들고 있던 경기·계정이 생존자에게 남는다.
생존자 자신이 디코가 없는 회원이면 1번이 옮긴 기록이 2번에서 함께 지워지는데, 이는
"디코 없는 회원은 전부 삭제"라는 결정과 일치한다.

### 2번이 남기는 흔적

디코 없는 회원이 뛴 과거 내전은 `/match-history`에서 10명 미만으로 보이게 된다. 남은
참가자들의 MMR 변화는 그대로 남는다. 리플레이로 올린 판이면 `ReplayPlayerStat`은 10명
전원이 남아 있으므로 상세 화면은 멀쩡하고 요약 줄의 인원만 준다. 이것을 알고 받아들인
결정이다.

### 안전망

2번은 되돌릴 수 없고, 대시보드 컨테이너가 기동 중에 `prisma migrate deploy`를 돌리므로
사람이 보고 멈출 기회가 없다. 그래서 둘을 둔다:

- **사전 점검 스크립트** — 지우지 않고 세기만 하는 조회(`scripts/audit-kakao-only.ts`).
  삭제 대상 회원 목록(이름, 카톡 닉네임, 경기 수)과 영향받는 경기 수를 출력한다.
  배포 전에 로컬에서 운영 DB에 붙여 돌린다.
- **배포 직전 `pg_dump` 백업.** 이것이 유일한 실제 복구 수단이다.

---

## 7. 배포 순서

1. 서버에서 `pg_dump`로 백업을 뜬다.
2. 로컬에서 사전 점검 스크립트를 운영 DB에 붙여 돌리고 삭제 목록을 눈으로 확인한다.
3. 현재 `.env`의 `DISCORD_APP_ID` / `DISCORD_TOKEN` / `DISCORD_GUILD_ID` 세 값을
   따로 복사해 둔다.
4. `git archive` + 재빌드 + `up -d`.
5. 대시보드 컨테이너가 기동하며 마이그레이션을 수행한다.
6. 봇은 「디스코드 설정 대기 중」 상태로 뜬다. **이 시점부터 봇은 응답하지 않는다.**
7. `/admins`에 들어가 3번에서 복사한 세 값을 입력하고 저장한다.
8. 30초 안에 봇이 접속하고 슬래시 명령어를 자동 등록한다.

7번 전까지 봇이 몇 분간 응답하지 않는 것은 받아들인 비용이다. env 폴백을 두면 피할 수
있지만, 그러면 "봇이 안 붙을 때 원인이 DB인지 env인지" 헷갈리는 상황을 영구히
만든다.

`CLAUDE.md`의 배포 절차 항목을 이 순서로 고친다.

---

## 8. 테스트 전략

### `packages/core` — 순수 단위 테스트

새 미활동 규칙:

- 연속 59분 세션 하나 → 미활동
- 연속 60분 세션 하나 → 활동
- 30분 세션 두 개 → **미활동**(합산이 아니라 연속이다)
- 8일 전에 끝난 60분 세션 → 미활동
- 15일 전이 마지막 → 장기 미활동
- `endedAt`이 null이고 `lastSeenAt`이 `joinedAt + 70분` → 70분으로 센다
- 세션이 하나도 없는 회원 → 미활동

지우는 네 모듈(`parse-kakao-nickname`, `normalize-kakao-nickname`, `kakao-match-key`,
`score-account-match`)의 테스트는 파일과 함께 삭제한다.

### `apps/discord-bot` — 테스트 DB 통합 테스트

게이트웨이 배선은 테스트하기 어려우므로, 결정을 `src/lib/voice-sessions.ts`의 얇은
함수 넷으로 빼고 `index.ts`에는 배선만 남긴다. 지금 `src/lib/get-*.ts`가 테스트되는
방식 그대로다.

- `startSession` — 이미 열린 세션이 있으면 새로 만들지 않는다(채널 이동)
- `endSession` — 열린 세션이 없으면 아무것도 하지 않는다
- `heartbeat` — 열린 세션들의 `lastSeenAt`만 올린다
- `closeStaleSessions` — 기동 시 열린 세션을 `lastSeenAt`으로 닫는다
- 60분을 넘긴 세션이 `Member.lastActiveAt`을 올리고, 뒤로 당기지는 않는다

`src/lib/discord-settings.ts`의 폴링·재접속 판단(값이 바뀌었는가)도 순수 비교
함수로 빼서 테스트한다.

### `apps/dashboard` — 기존 통합 테스트 정리

- 모든 테스트 픽스처에서 `kakaoUserId` / `kakaoNickname` / `mergedIntoId`를 걷어낸다.
- `DiscordSetting` 읽기/쓰기 테스트. 특히 **`getDiscordSettingsStatus`가 토큰
  문자열을 돌려주지 않는 것**을 명시적으로 검증한다.
- `getInactiveReportData`가 `VoiceSession`을 기준으로 올바른 집합을 내는지.

`fileParallelism: false`는 그대로 둔다.

---

## 9. 받아들인 트레이드오프

| 트레이드오프 | 판단 |
|---|---|
| 디코 계정 둘을 쓰는 한 사람을 합칠 방법이 없어진다 | 회원 생성 경로가 길드 임포트 하나뿐이라 중복 행이 생길 수 없다. 실제로 겪은 적 없는 경우를 위해 네 테이블에 걸친 가역 병합을 떠안지 않는다 |
| 카톡 전용 회원의 과거 경기가 10명 미만으로 보인다 | 합의된 결정. 리플레이 판의 상세 화면은 멀쩡하다 |
| 봇 재시작이 1시간 세션을 30분 둘로 쪼갤 수 있다 | 재시작은 드물고, 세션 이어붙이기는 그 사이 나갔다 들어온 사람을 구별할 수 없어 더 틀린다 |
| 음성에 들어가 놓고 자리를 비운 사람이 활동으로 잡힌다 | 어떤 체류 기반 규칙도 같다. 측정하는 것은 "모임에 얼굴을 비치는가"이고 그 근사로 충분하다 |
| 봇 토큰이 DB에 평문으로 저장된다 | 키를 둘 자리가 `.env`뿐이라 암호화가 자기모순이다. 관리자 계정 탈취 = 토큰 탈취라는 사실을 명시하고, 화면으로는 되돌려 보내지 않는 것으로 완화한다 |
| 배포 직후 봇이 몇 분간 응답하지 않는다 | env 폴백의 영구적 혼란보다 1회성 공백이 낫다 |
| 실명·나이가 자동으로 채워지지 않는다 | 다른 모임이 `이름/나이/닉네임` 작명 규칙을 쓸 보장이 없다. 라이엇 매칭의 실명 조각 신호는 손 입력된 `realName`이 있을 때만 작동한다 |
