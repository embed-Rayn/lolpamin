import type { PrismaClient } from "@prisma/client";

export async function resetDatabase(client: PrismaClient): Promise<void> {
  await client.adminSession.deleteMany();
  await client.admin.deleteMany();
  await client.replayPlayerStat.deleteMany();
  await client.gameParticipant.deleteMany();
  await client.riotAccount.deleteMany();
  await client.gameResult.deleteMany();
  await client.mentionLog.deleteMany();
  await client.member.deleteMany();
  await client.ratingReset.deleteMany();
  await client.siteSetting.deleteMany();
  await client.homeBanner.deleteMany();
  await client.eventImage.deleteMany();
  await client.eventPost.deleteMany();
  await client.meetingNoteImage.deleteMany();
  await client.meetingNote.deleteMany();
  await client.tournamentImage.deleteMany();
  await client.tournamentTeam.deleteMany();
}

/**
 * Lets the clock move past the reset just made. A game counts only when its createdAt is
 * strictly newer than resetAt, and on a fast machine both can land in the same millisecond.
 */
export async function passResetInstant(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 5));
}
