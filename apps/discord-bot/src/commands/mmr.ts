import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { prisma } from "@lolpamin/db";
import { getDisplayName } from "@lolpamin/core";
import { getMemberByDiscordId } from "../lib/get-member-by-discord-id";
import { getStandings, standingLabel } from "../lib/get-standings";

export const data = new SlashCommandBuilder()
  .setName("mmr")
  .setDescription("내 MMR과 칼바람 MMR, 순위를 조회합니다");

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const member = await getMemberByDiscordId(prisma, interaction.user.id);

  if (!member) {
    await interaction.reply({
      content: "아직 계정이 연결되지 않았습니다. 관리자에게 문의해주세요.",
      ephemeral: true,
    });
    return;
  }

  // Only rows without a Discord account can be absorbed, so this member is always listed.
  const own = (await getStandings(prisma, "RIFT")).find((s) => s.memberId === member.id)!;
  const aram = (await getStandings(prisma, "ARAM")).find((s) => s.memberId === member.id)!;
  const name = getDisplayName(member);
  await interaction.reply(
    `**${name}** 님의 MMR: **${member.mmr}** (${standingLabel(own)})\n칼바람 MMR: **${member.aramMmr}** (${standingLabel(aram)})`
  );
}
