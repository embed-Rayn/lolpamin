import { Client, Collection, Events, GatewayIntentBits } from "discord.js";
import { prisma } from "@lolpamin/db";
import { ALL_COMMANDS, commandPayloads, type BotCommand } from "./commands";
import { SETTINGS_POLL_MS, readBotCredentials } from "./lib/discord-settings";
import { createReconciler } from "./lib/reconciler";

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

/**
 * 설정과 실제 연결을 맞추는 일은 전부 createReconciler가 한다. 여기서는 진짜
 * discord.js를 꽂아 주기만 한다 — 재접속 순서·실패 후 재시도·겹침 같은 틀리기 쉬운
 * 부분은 lib/reconciler.ts에 모여 있고 거기서 테스트된다.
 */
const reconciler = createReconciler<Client>({
  read: () => readBotCredentials(prisma),
  connect: async ({ token, guildId }) => {
    const fresh = createClient(guildId);
    try {
      await fresh.login(token);
      return fresh;
    } catch (error) {
      // 로그인에 실패한 클라이언트도 타이머와 소켓을 들고 있다. 던지기 전에 정리한다.
      await fresh.destroy();
      throw error;
    }
  },
  destroy: (client) => client.destroy(),
  isAlive: (client) => client.isReady(),
  now: () => Date.now(),
  onWaiting: () => console.log("디스코드 설정 대기 중 — /admins에서 봇 토큰을 입력해 주세요"),
  onError: (error) => console.error("디스코드에 연결하지 못했습니다 — 토큰과 네트워크를 확인해 주세요:", error),
});

async function main(): Promise<void> {
  await prisma.$connect();
  // 첫 틱도 던지지 않는다(tick이 삼킨다). 대시보드 컨테이너가 마이그레이션을 끝내기
  // 전에 봇이 뜨면 조회가 실패하는데, 거기서 프로세스가 죽으면 크래시 루프가 된다.
  await reconciler.tick();
  setInterval(() => {
    void reconciler.tick();
  }, SETTINGS_POLL_MS);
}

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled rejection:", reason);
});

main().catch((error) => {
  console.error("Bot failed to start:", error);
  process.exit(1);
});
