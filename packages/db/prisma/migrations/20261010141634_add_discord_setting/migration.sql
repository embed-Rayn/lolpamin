-- CreateTable
CREATE TABLE "DiscordSetting" (
    "id" TEXT NOT NULL,
    "appId" TEXT,
    "guildId" TEXT,
    "token" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "DiscordSetting_pkey" PRIMARY KEY ("id")
);
