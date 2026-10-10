import type { ChatInputCommandInteraction, RESTPostAPIApplicationCommandsJSONBody } from "discord.js";
import * as mmrCommand from "./mmr";
import * as leaderboardCommand from "./leaderboard";
import * as rankingAramCommand from "./ranking-aram";
import * as recordCommand from "./record";
import * as siteCommand from "./site";

export interface BotCommand {
  data: { name: string; toJSON(): RESTPostAPIApplicationCommandsJSONBody };
  execute(interaction: ChatInputCommandInteraction): Promise<void>;
}

/**
 * 봇이 아는 모든 명령어. 명령어를 더할 때 손대는 자리를 하나로 줄이려고 둔다 —
 * 전에는 이 목록이 index.ts와 deploy-commands.ts에 따로 있어서, 한쪽만 고치면
 * 디스코드에는 뜨는데 눌러도 아무 일이 없는(또는 그 반대) 상태가 됐다.
 */
export const ALL_COMMANDS: BotCommand[] = [
  mmrCommand,
  leaderboardCommand,
  rankingAramCommand,
  recordCommand,
  siteCommand,
];

/** 디스코드에 등록할 때 보내는 형태. */
export function commandPayloads(): RESTPostAPIApplicationCommandsJSONBody[] {
  return ALL_COMMANDS.map((command) => command.data.toJSON());
}
