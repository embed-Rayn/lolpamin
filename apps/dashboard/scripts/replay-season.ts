// npx tsx --env-file=../../.env scripts/replay-season.ts  (apps/dashboard 에서 실행)
// Replays this season's counted games through the TrueSkill formula, as a check of
// its constants against real games. Read-only, and it prints aggregates only: the
// database holds real members, so no names or ids may reach the output.
import { BASE_RATING, START_SIGMA, TEAM_SIZE, calculateSkillGame, startRating, type SkillRating } from "@lolpamin/core";
import { prisma } from "@lolpamin/db";
import { getCountedGameFilter } from "../lib/queries/counted-games";

// Empty seats count at BASE_RATING, as they do inside calculateSkillGame.
function teamTotal(team: SkillRating[]): number {
  return team.reduce((total, p) => total + p.mmr, (TEAM_SIZE - team.length) * BASE_RATING);
}

async function replay(mode: "RIFT" | "ARAM"): Promise<void> {
  const games = await prisma.gameResult.findMany({
    where: { ...(await getCountedGameFilter(prisma)), mode },
    orderBy: { createdAt: "asc" },
    select: {
      winner: true,
      participants: { select: { memberId: true, team: true, member: { select: { tier: true } } } },
    },
  });

  const ratings = new Map<string, SkillRating>();
  let correct = 0;
  let compared = 0;

  for (const game of games) {
    const side = (team: "BLUE" | "RED") => game.participants.filter((p) => p.team === team);
    const ratingOf = (p: (typeof game.participants)[number]): SkillRating =>
      ratings.get(p.memberId) ?? { mmr: startRating(p.member.tier), sigma: START_SIGMA };
    const blue = side("BLUE");
    const red = side("RED");
    const before = { blue: blue.map(ratingOf), red: red.map(ratingOf) };

    const lead = teamTotal(before.blue) - teamTotal(before.red);
    if (lead !== 0) {
      compared += 1;
      if (lead > 0 === (game.winner === "BLUE")) correct += 1;
    }

    const after = calculateSkillGame({ ...before, winner: game.winner });
    blue.forEach((p, i) => ratings.set(p.memberId, after.blue[i]));
    red.forEach((p, i) => ratings.set(p.memberId, after.red[i]));
  }

  const values = [...ratings.values()].map((r) => r.mmr);
  const mean = values.reduce((total, v) => total + v, 0) / values.length;
  const sd = Math.sqrt(values.reduce((total, v) => total + (v - mean) ** 2, 0) / values.length);
  const within = (values.filter((v) => Math.abs(v - mean) <= sd).length / values.length) * 100;

  console.log(
    `${mode} games=${games.length} members=${values.length} min=${Math.min(...values)} max=${Math.max(...values)} ` +
      `mean=${mean.toFixed(1)} sd=${sd.toFixed(1)} within1sd=${within.toFixed(1)}% correct=${correct}/${compared}`,
  );
}

async function main(): Promise<void> {
  await replay("RIFT");
  await replay("ARAM");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
