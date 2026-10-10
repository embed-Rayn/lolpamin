import type { PrismaClient } from "@lolpamin/db";

/**
 * 봇이 붙는 데 필요한 값. 봇은 대시보드의 lib을 가져다 쓸 수 없어서
 * apps/dashboard/lib/queries/discord-settings.ts와 같은 규칙을 여기서 다시 세운다 —
 * get-game-count.ts가 counted-games.ts를 다시 세우는 것과 같은 이유다.
 */
export interface BotCredentials {
  appId: string | null;
  guildId: string | null;
  token: string | null;
}

// 설정 행의 고정 id. 대시보드의 DISCORD_SETTING_ID와 **같은 값이어야 한다** —
// 한쪽을 바꾸면 봇이 조용히 아무 설정도 못 읽는다.
const DISCORD_SETTING_ID = "singleton";

/** 설정을 다시 읽기까지의 간격. 사람이 /admins에서 저장한 뒤 기다리는 시간이다. */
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
  return previous.appId !== next.appId || previous.guildId !== next.guildId || previous.token !== next.token;
}
