import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { prisma } from "@lolpamin/db";
import { getMemberByDiscordId } from "../lib/get-member-by-discord-id";
import { getGameCount } from "../lib/get-game-count";

export const data = new SlashCommandBuilder()
  .setName("전적")
  .setDescription("멤버의 MMR과 내전 참여 횟수를 조회합니다")
  .addUserOption((option) =>
    option.setName("멤버").setDescription("조회할 디스코드 유저").setRequired(true)
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const targetUser = interaction.options.getUser("멤버", true);
  const member = await getMemberByDiscordId(prisma, targetUser.id);

  if (!member) {
    await interaction.reply({
      content: `${targetUser.username}님은 등록되지 않은 회원입니다.`,
      ephemeral: true,
    });
    return;
  }

  const gameCount = await getGameCount(prisma, member.id);
  // Deliberately not getDisplayName: this command exposes another member's identity in
  // a public, non-ephemeral reply, so it never falls through to a server nickname the
  // member may have set for a smaller audience.
  const name = member.realName ?? member.discordHandle ?? "회원";
  await interaction.reply(`**${name}** — MMR ${member.mmr}, 내전 ${gameCount}회`);
}
