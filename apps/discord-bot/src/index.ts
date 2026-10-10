import { Client, Collection, Events, GatewayIntentBits } from "discord.js";
import { prisma } from "@lolpamin/db";
import { ALL_COMMANDS, commandPayloads, type BotCommand } from "./commands";
import { SETTINGS_POLL_MS, readBotCredentials } from "./lib/discord-settings";
import { createReconciler } from "./lib/reconciler";
import {
  closeAbsentSessions,
  closeStaleSessions,
  countsAsVoicePresence,
  endSession,
  heartbeat,
  startSession,
} from "./lib/voice-sessions";

const commands = new Collection<string, BotCommand>();
for (const command of ALL_COMMANDS) {
  commands.set(command.data.name, command);
}

function createClient(guildId: string | null): Client {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`Logged in as ${readyClient.user.tag}`);

    try {
      // 지난 실행이 닫지 못한 세션부터 닫는다. 닫지 않으면 그 세션의 길이가 영원히
      // 자라 모두가 영원히 "활동 중"이 된다.
      const closed = await closeStaleSessions(prisma);
      if (closed > 0) console.log(`Closed ${closed} voice sessions left open by the previous run`);

      const now = new Date();
      for (const guild of readyClient.guilds.cache.values()) {
        for (const state of guild.voiceStates.cache.values()) {
          if (!countsAsVoicePresence(state.channelId, guild.afkChannelId)) continue;
          try {
            // state.member는 멤버 캐시에 기대지만 state.id는 게이트웨이가 준 user_id
            // 그대로라 항상 있다. 캐시에 없는 한 사람 때문에 그 사람의 체류가
            // 통째로 기록되지 않는 일을 막는다.
            await startSession(prisma, state.id, now);
          } catch (error) {
            console.error(`Failed to open a voice session for ${state.id}:`, error);
          }
        }
      }
    } catch (error) {
      console.error("Failed to reconcile voice sessions on startup:", error);
    }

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

  client.on(Events.VoiceStateUpdate, async (before, after) => {
    // member가 아니라 id를 쓴다 — member는 멤버 캐시 조회라 비어 있을 수 있고,
    // 그러면 퇴장 이벤트가 통째로 버려져 세션이 영원히 열린 채 남는다. id는
    // 게이트웨이가 보낸 user_id 그대로다.
    const discordUserId = after.id ?? before.id;
    if (!discordUserId) return;

    const afkChannelId = (after.guild ?? before.guild)?.afkChannelId ?? null;
    const wasIn = countsAsVoicePresence(before.channelId, afkChannelId);
    const isIn = countsAsVoicePresence(after.channelId, afkChannelId);
    // 채널 이동(둘 다 세는 채널)은 아무것도 하지 않는다 — 재는 것은 "어느 방에
    // 있었나"가 아니라 "음성에 있었나"이고, 여기서 세션을 갈아치우면 한 시간짜리
    // 체류가 둘로 쪼개진다. 음소거 같은 상태 변화도 같은 이유로 걸러진다.
    // AFK 채널로 옮겨지는 것은 "나감"으로 친다.
    if (wasIn === isIn) return;

    try {
      if (isIn) await startSession(prisma, discordUserId, new Date());
      else await endSession(prisma, discordUserId, new Date());
    } catch (error) {
      // 수집 실패로 봇이 죽으면 명령어까지 멈춘다. 한 건을 잃는 쪽이 낫다.
      console.error("Failed to record a voice state change:", error);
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

/**
 * 음성에 있는 사람들의 lastSeenAt을 갱신하는 간격. 이 값이 곧 "봇이 죽었을 때 세션
 * 길이가 얼마나 과소 계상되는가"의 상한이다 — 5분이면 한 시간 판정에 영향이 없다.
 */
const VOICE_HEARTBEAT_MS = 5 * 60_000;

/**
 * 지금 음성 채널에 있는 사람 전원을 훑어 "아직 거기 있더라"를 남긴다.
 * 클라이언트는 리컨실러에게 묻는다 — 수명을 가진 쪽이 하나여야 이미 버린 연결을
 * 읽는 일이 생기지 않는다.
 */
async function runVoiceHeartbeat(): Promise<void> {
  try {
    const client = reconciler.current();
    if (!client || !client.isReady()) return;

    // 길드 캐시가 비어 있으면 명단을 믿을 수 없다. 그대로 쓰면 아래 자가 치유가
    // 음성에 있는 전원의 세션을 닫아 버린다.
    if (client.guilds.cache.size === 0) return;

    const inVoice = new Set<string>();
    for (const guild of client.guilds.cache.values()) {
      for (const state of guild.voiceStates.cache.values()) {
        if (countsAsVoicePresence(state.channelId, guild.afkChannelId)) inVoice.add(state.id);
      }
    }

    const present = [...inVoice];
    await heartbeat(prisma, present, new Date());
    // 기동 시 정리만으로는 못 잡는 것들을 여기서 치운다 — 게이트웨이 재접속으로
    // 흘린 퇴장 이벤트, 그리고 어떤 이유로든 닫히지 못한 행.
    const closed = await closeAbsentSessions(prisma, present);
    if (closed > 0) console.log(`Closed ${closed} voice sessions whose owner is no longer in voice`);
  } catch (error) {
    console.error("Voice heartbeat failed:", error);
  }
}

async function main(): Promise<void> {
  await prisma.$connect();
  // 첫 틱도 던지지 않는다(tick이 삼킨다). 대시보드 컨테이너가 마이그레이션을 끝내기
  // 전에 봇이 뜨면 조회가 실패하는데, 거기서 프로세스가 죽으면 크래시 루프가 된다.
  await reconciler.tick();
  setInterval(() => {
    void reconciler.tick();
  }, SETTINGS_POLL_MS);

  setInterval(() => {
    void runVoiceHeartbeat();
  }, VOICE_HEARTBEAT_MS);
}

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled rejection:", reason);
});

main().catch((error) => {
  console.error("Bot failed to start:", error);
  process.exit(1);
});
