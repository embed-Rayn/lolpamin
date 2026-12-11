import type { PrismaClient } from "@prisma/client";

export async function resetDatabase(client: PrismaClient): Promise<void> {
  await client.adminSession.deleteMany();
  await client.admin.deleteMany();
  await client.replayPlayerStat.deleteMany();
  await client.gameParticipant.deleteMany();
  await client.riotAccount.deleteMany();
  await client.gameResult.deleteMany();
  await client.voiceSession.deleteMany();
  await client.member.deleteMany();
  await client.ratingReset.deleteMany();
  await client.mmrSetting.deleteMany();
  await client.siteSetting.deleteMany();
  await client.homeBanner.deleteMany();
  await client.discordSetting.deleteMany();
  await client.eventImage.deleteMany();
  await client.eventPost.deleteMany();
  await client.meetingNoteImage.deleteMany();
  await client.meetingNote.deleteMany();
  await client.tournamentImage.deleteMany();
  await client.tournamentTeam.deleteMany();
}
