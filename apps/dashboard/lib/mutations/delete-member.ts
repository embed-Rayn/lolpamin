import type { PrismaClient } from "@lolpamin/db";

export interface DeleteMemberOutput {
  gameParticipants: number;
  riotAccounts: number;
}

export async function deleteMember(
  prisma: PrismaClient,
  memberId: string
): Promise<DeleteMemberOutput> {
  return prisma.$transaction(async (tx) => {
    await tx.member.findUniqueOrThrow({ where: { id: memberId } });

    // Neither relation is ON DELETE CASCADE, so the children have to go first.
    // RiotAccount in particular is onDelete: Restrict, because in that
    // table memberId = null is not "unlinked" but "confirmed not one of us" — had
    // Prisma's default SET NULL stood, deleting a member would silently flip their
    // accounts into that verdict. The GameResult rows themselves stay: a past game
    // keeps the participants it still has, and its recorded mmr deltas are never
    // recalculated.
    const gameParticipants = await tx.gameParticipant.deleteMany({ where: { memberId } });
    const riotAccounts = await tx.riotAccount.deleteMany({ where: { memberId } });
    await tx.member.delete({ where: { id: memberId } });

    return { gameParticipants: gameParticipants.count, riotAccounts: riotAccounts.count };
  });
}
