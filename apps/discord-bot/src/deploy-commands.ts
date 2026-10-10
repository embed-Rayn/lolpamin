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
