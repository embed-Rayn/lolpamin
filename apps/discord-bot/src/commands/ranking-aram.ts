import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { prisma } from "@lolpamin/db";
import { getLeaderboard } from "../lib/get-leaderboard";

const LEADERBOARD_SIZE = 10;

export const data = new SlashCommandBuilder()
  .setName("ranking-aram")
  .setDescription(`칼바람 MMR 상위 ${LEADERBOARD_SIZE}명을 보여줍니다`);

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const entries = await getLeaderboard(prisma, LEADERBOARD_SIZE, "ARAM");

  if (entries.length === 0) {
    await interaction.reply("지금 순위에 오른 회원이 없습니다. 배치 10판을 마치고 최근 14일 안에 뛰면 올라갑니다.");
    return;
  }

  const lines = entries.map((e) => `${e.rank}. ${e.name} — ${e.mmr}`).join("\n");
  await interaction.reply(`**칼바람 MMR 랭킹 TOP ${entries.length}**\n${lines}`);
}
