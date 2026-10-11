/**
 * 카톡 제거 마이그레이션이 무엇을 지울지 미리 세어 본다. **아무것도 쓰지 않는다.**
 *
 * 마이그레이션은 컨테이너 기동 중에 prisma migrate deploy로 돌아서 사람이 보고 멈출
 * 기회가 없다. 그래서 올리기 전에 이것을 운영 DB에 붙여 돌리고 목록을 눈으로 본다.
 *
 *   DATABASE_URL="<운영 DB>" npx tsx scripts/audit-kakao-only.ts
 */
import { PrismaClient } from "@lolpamin/db";

const prisma = new PrismaClient();

async function main() {
  const tombstones = await prisma.member.findMany({
    where: { mergedIntoId: { not: null } },
    select: {
      id: true,
      kakaoNickname: true,
      mergedIntoId: true,
      _count: { select: { participants: true, mentionLogs: true, riotAccounts: true } },
    },
  });

  const discordless = await prisma.member.findMany({
    where: { discordUserId: null, mergedIntoId: null },
    select: {
      id: true,
      realName: true,
      kakaoNickname: true,
      mmr: true,
      _count: { select: { participants: true, mentionLogs: true, riotAccounts: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const affectedGames = await prisma.gameParticipant.findMany({
    where: { member: { discordUserId: null, mergedIntoId: null } },
    select: { gameResultId: true },
    distinct: ["gameResultId"],
  });

  console.log(`\n=== 묘비 ${tombstones.length}개 (생존자로 이관한 뒤 삭제) ===`);
  for (const t of tombstones) {
    console.log(
      `  ${t.kakaoNickname ?? "(닉네임 없음)"} → ${t.mergedIntoId} ` +
        `| 경기 ${t._count.participants} · 멘션 ${t._count.mentionLogs} · 계정 ${t._count.riotAccounts}`,
    );
  }

  console.log(`\n=== 디코 없는 회원 ${discordless.length}명 (전부 삭제) ===`);
  for (const m of discordless) {
    console.log(
      `  ${m.realName ?? "(실명 없음)"} / ${m.kakaoNickname ?? "(카톡 닉 없음)"} ` +
        `| MMR ${m.mmr} · 경기 ${m._count.participants} · 멘션 ${m._count.mentionLogs} · 계정 ${m._count.riotAccounts}`,
    );
  }

  const withGames = discordless.filter((m) => m._count.participants > 0);
  console.log(`\n=== 요약 ===`);
  console.log(`  묘비: ${tombstones.length}개`);
  console.log(`  삭제될 회원: ${discordless.length}명 (그중 경기 기록이 있는 회원 ${withGames.length}명)`);
  console.log(`  인원이 줄어들 경기: ${affectedGames.length}판`);
  console.log(`\n경기 기록이 있는 회원을 지우면 그 판은 /match-history에서 10명 미만으로 보입니다.`);
  console.log(`되돌릴 수 없습니다. 배포 전에 pg_dump 백업을 먼저 뜨세요.\n`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
