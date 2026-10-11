-- ---------------------------------------------------------------------------
-- 카톡 제거: 스키마를 깎기 전에 데이터를 정리한다. 순서가 중요하다.
-- ---------------------------------------------------------------------------

-- 1a. 생존자와 묘비가 같은 경기에 둘 다 있는 행은 묘비 쪽을 버린다. 그대로 이관하면
--     GameParticipant의 @@unique([gameResultId, memberId])에 걸려 마이그레이션이 멈춘다.
--     생존자 행이 진짜다.
DELETE FROM "GameParticipant" gp
USING "Member" tomb, "GameParticipant" survivor
WHERE gp."memberId" = tomb."id"
  AND tomb."mergedIntoId" IS NOT NULL
  AND survivor."memberId" = tomb."mergedIntoId"
  AND survivor."gameResultId" = gp."gameResultId";

-- 1b. 남은 묘비의 경기 기록과 라이엇 계정을 생존자에게 옮긴다.
UPDATE "GameParticipant" gp
SET "memberId" = tomb."mergedIntoId"
FROM "Member" tomb
WHERE gp."memberId" = tomb."id" AND tomb."mergedIntoId" IS NOT NULL;

UPDATE "RiotAccount" ra
SET "memberId" = tomb."mergedIntoId"
FROM "Member" tomb
WHERE ra."memberId" = tomb."id" AND tomb."mergedIntoId" IS NOT NULL;

-- 2. 묘비를 지운다. 멘션 로그는 어차피 테이블째 사라지지만, FK 때문에 먼저 지워야 한다.
DELETE FROM "MentionLog"
WHERE "memberId" IN (SELECT "id" FROM "Member" WHERE "mergedIntoId" IS NOT NULL);

DELETE FROM "Member" WHERE "mergedIntoId" IS NOT NULL;

-- 3. 디코 없는 회원을 전부 지운다. 경기 기록이 있어도 지운다 — 합의된 결정이고,
--    그 결과 일부 과거 내전이 /match-history에서 10명 미만으로 보인다.
--    RiotAccount.memberId의 FK가 onDelete: Restrict이므로 계정을 먼저 지워야 한다.
DELETE FROM "ChampionMastery"
WHERE "riotAccountId" IN (
  SELECT ra."id" FROM "RiotAccount" ra
  JOIN "Member" m ON ra."memberId" = m."id"
  WHERE m."discordUserId" IS NULL
);

DELETE FROM "RiotAccount"
WHERE "memberId" IN (SELECT "id" FROM "Member" WHERE "discordUserId" IS NULL);

DELETE FROM "GameParticipant"
WHERE "memberId" IN (SELECT "id" FROM "Member" WHERE "discordUserId" IS NULL);

DELETE FROM "MentionLog"
WHERE "memberId" IN (SELECT "id" FROM "Member" WHERE "discordUserId" IS NULL);

DELETE FROM "Member" WHERE "discordUserId" IS NULL;

-- ---------------------------------------------------------------------------
-- 여기부터는 Prisma가 생성한 스키마 변경이다.
-- ---------------------------------------------------------------------------

-- DropForeignKey
ALTER TABLE "Member" DROP CONSTRAINT "Member_mergedIntoId_fkey";

-- DropForeignKey
ALTER TABLE "MentionLog" DROP CONSTRAINT "MentionLog_memberId_fkey";

-- DropIndex
DROP INDEX "GameParticipant_absorbedFromId_idx";

-- DropIndex
DROP INDEX "Member_kakaoUserId_key";

-- DropIndex
DROP INDEX "Member_mergedIntoId_idx";

-- DropIndex
DROP INDEX "RiotAccount_absorbedFromId_idx";

-- AlterTable
ALTER TABLE "GameParticipant" DROP COLUMN "absorbedFromId";

-- AlterTable
ALTER TABLE "Member" DROP COLUMN "kakaoNickname",
DROP COLUMN "kakaoUserId",
DROP COLUMN "mergedIntoId";

-- AlterTable
ALTER TABLE "RiotAccount" DROP COLUMN "absorbedFromId";

-- DropTable
DROP TABLE "MentionLog";

