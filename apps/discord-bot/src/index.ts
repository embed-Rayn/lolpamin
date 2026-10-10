import { Client, Collection, Events, GatewayIntentBits } from "discord.js";
import { prisma } from "@lolpamin/db";
import { ALL_COMMANDS, commandPayloads, type BotCommand } from "./commands";
import {
  SETTINGS_POLL_MS,
  credentialsChanged,
  readBotCredentials,
  type BotCredentials,
} from "./lib/discord-settings";

const commands = new Collection<string, BotCommand>();
for (const command of ALL_COMMANDS) {
  commands.set(command.data.name, command);
}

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
      const registered = await readyClient.application.commands.set(commandPayloads(), guildId);
      console.log(`Registered ${registered.size} guild commands`);
    } catch (error) {
      // 등록에 실패해도 접속은 유지한다 — 이미 등록돼 있던 명령어는 계속 동작한다.
      console.error("슬래시 명령어 등록 실패:", error);
    }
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

  const fresh = createClient(next.guildId);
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
