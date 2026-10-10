import type { Prisma, PrismaClient } from "@lolpamin/db";

// 설정 행은 하나뿐이고 id가 고정이다(MMR_SETTING_ID와 같은 규칙). 다른 id로 들어간
// 행은 설정이 아니므로 읽지 않는다.
//
// 같은 값이 apps/discord-bot/src/lib/discord-settings.ts에도 있다 — 봇은 대시보드의
// lib을 가져다 쓸 수 없어서다(get-game-count.ts가 counted-games.ts를 다시 세우는 것과
// 같은 이유). 한쪽을 바꾸면 다른 쪽도 바꿔야 한다.
export const DISCORD_SETTING_ID = "singleton";

// 저장 트랜잭션 안에서도 읽힐 수 있으므로 트랜잭션 클라이언트를 함께 받는다
// (queries/mmr-config.ts의 MmrSettingReader와 같은 모양).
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
