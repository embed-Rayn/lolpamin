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
