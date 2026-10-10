import { Client, Collection, Events, GatewayIntentBits, type ChatInputCommandInteraction } from "discord.js";
import { prisma } from "@lolpamin/db";
import * as mmrCommand from "./commands/mmr";
import * as leaderboardCommand from "./commands/leaderboard";
import * as rankingAramCommand from "./commands/ranking-aram";
import * as recordCommand from "./commands/record";
import * as siteCommand from "./commands/site";
import {
  SETTINGS_POLL_MS,
  credentialsChanged,
  readBotCredentials,
  type BotCredentials,
} from "./lib/discord-settings";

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
