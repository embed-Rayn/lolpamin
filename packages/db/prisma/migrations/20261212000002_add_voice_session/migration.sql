-- CreateTable
CREATE TABLE "VoiceSession" (
    "id" TEXT NOT NULL,
    "discordUserId" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "VoiceSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VoiceSession_discordUserId_joinedAt_idx" ON "VoiceSession"("discordUserId", "joinedAt");

-- CreateIndex
CREATE INDEX "VoiceSession_endedAt_idx" ON "VoiceSession"("endedAt");

