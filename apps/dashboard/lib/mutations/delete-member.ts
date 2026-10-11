import type { PrismaClient } from "@lolpamin/db";

export interface DeleteMemberOutput {
  mentionLogs: number;
  gameParticipants: number;
  riotAccounts: number;
}

export async function deleteMember(
  prisma: PrismaClient,
  memberId: string
): Promise<DeleteMemberOutput> {
  return prisma.$transaction(async (tx) => {
    await tx.member.findUniqueOrThrow({ where: { id: memberId } });

    // None of the three relations is ON DELETE CASCADE, so the children have to
    // go first. RiotAccount in particular is onDelete: Restrict, because in that
    // table memberId = null is not "unlinked" but "confirmed not one of us" — had
    // Prisma's default SET NULL stood, deleting a member would silently flip their
    // accounts into that verdict. The GameResult rows themselves stay: a past game
    // keeps the participants it still has, and its recorded mmr deltas are never
    // recalculated.
    const gameParticipants = await tx.gameParticipant.deleteMany({ where: { memberId } });
    const mentionLogs = await tx.mentionLog.deleteMany({ where: { memberId } });
    const riotAccounts = await tx.riotAccount.deleteMany({ where: { memberId } });
    await tx.member.delete({ where: { id: memberId } });

    return { mentionLogs: mentionLogs.count, gameParticipants: gameParticipants.count, riotAccounts: riotAccounts.count };
  });
}
