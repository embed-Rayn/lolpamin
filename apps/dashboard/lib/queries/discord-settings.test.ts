import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { DISCORD_SETTING_ID, getDiscordCredentials, getDiscordSettingsStatus } from "./discord-settings";

const databaseUrlTest = process.env.DATABASE_URL_TEST;
if (!databaseUrlTest) {
  throw new Error("DATABASE_URL_TEST must be set — refusing to run destructive tests against an unknown database");
}

const prisma = new PrismaClient({ datasourceUrl: databaseUrlTest });

beforeEach(async () => {
  await resetDatabase(prisma);
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function seed(data: { appId?: string | null; guildId?: string | null; token?: string | null }) {
  await prisma.discordSetting.create({
    data: {
      id: DISCORD_SETTING_ID,
      appId: data.appId ?? null,
      guildId: data.guildId ?? null,
      token: data.token ?? null,
    },
  });
}

describe("getDiscordSettingsStatus", () => {
  it("reports an unconfigured install instead of throwing", async () => {
    expect(await getDiscordSettingsStatus(prisma)).toEqual({
      appId: null,
      guildId: null,
      tokenSet: false,
      updatedAt: null,
      updatedById: null,
    });
  });

  it("never returns the token string itself", async () => {
    await seed({ appId: "123", guildId: "456", token: "super-secret-bot-token" });

    const status = await getDiscordSettingsStatus(prisma);

    expect(status.tokenSet).toBe(true);
    expect(JSON.stringify(status)).not.toContain("super-secret-bot-token");
  });

  it("treats an empty-string token as not set", async () => {
    await seed({ appId: "123", guildId: "456", token: "" });

    expect((await getDiscordSettingsStatus(prisma)).tokenSet).toBe(false);
  });
});

describe("getDiscordCredentials", () => {
  it("returns nulls when nothing is configured", async () => {
    expect(await getDiscordCredentials(prisma)).toEqual({ appId: null, guildId: null, token: null });
  });

  it("returns the token for the server-side callers that need it", async () => {
    await seed({ appId: "123", guildId: "456", token: "super-secret-bot-token" });

    expect(await getDiscordCredentials(prisma)).toEqual({
      appId: "123",
      guildId: "456",
      token: "super-secret-bot-token",
    });
  });

  it("normalises an empty-string token to null so callers only check for null", async () => {
    await seed({ appId: "123", guildId: "456", token: "" });

    expect((await getDiscordCredentials(prisma)).token).toBeNull();
  });
});
