import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { getDiscordCredentials, getDiscordSettingsStatus } from "../queries/discord-settings";
import { clearDiscordToken, setDiscordSettings } from "./set-discord-settings";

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

const APP_ID = "1234567890123456789";
const GUILD_ID = "9876543210987654321";

describe("setDiscordSettings", () => {
  it("creates the singleton row on the first save", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: "admin-1" });

    expect(await getDiscordCredentials(prisma)).toEqual({ appId: APP_ID, guildId: GUILD_ID, token: "tok-1" });
    expect((await getDiscordSettingsStatus(prisma)).updatedById).toBe("admin-1");
  });

  it("overwrites the same row instead of adding another", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: "admin-1" });
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-2", updatedById: "admin-2" });

    expect(await prisma.discordSetting.count()).toBe(1);
    expect((await getDiscordCredentials(prisma)).token).toBe("tok-2");
  });

  // 이 테스트가 이 파일의 요점이다. 토큰은 화면에 안 보이므로, 빈 칸을 삭제로 치면
  // 서버 ID만 고치려던 관리자가 자기가 무엇을 지웠는지도 모른 채 봇을 죽인다.
  it("keeps the stored token when the token field is left blank", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: "admin-1" });

    await setDiscordSettings(prisma, {
      appId: APP_ID,
      guildId: "1111111111111111111",
      token: "",
      updatedById: "admin-1",
    });

    expect(await getDiscordCredentials(prisma)).toEqual({
      appId: APP_ID,
      guildId: "1111111111111111111",
      token: "tok-1",
    });
  });

  it("keeps the stored token when the token field is omitted entirely", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: "admin-1" });

    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, updatedById: "admin-1" });

    expect((await getDiscordCredentials(prisma)).token).toBe("tok-1");
  });

  it("trims whitespace pasted along with the ids", async () => {
    await setDiscordSettings(prisma, {
      appId: `  ${APP_ID}\n`,
      guildId: ` ${GUILD_ID} `,
      token: "  tok-1  ",
      updatedById: null,
    });

    expect(await getDiscordCredentials(prisma)).toEqual({ appId: APP_ID, guildId: GUILD_ID, token: "tok-1" });
  });

  it("rejects an invalid id and writes nothing", async () => {
    await expect(
      setDiscordSettings(prisma, { appId: "not-a-number", guildId: null, token: "tok-1", updatedById: null })
    ).rejects.toThrow("앱 ID는 숫자만 입력해 주세요");

    expect(await prisma.discordSetting.count()).toBe(0);
  });

  it("lets an admin blank the ids to return the install to unconfigured", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: null });

    await setDiscordSettings(prisma, { appId: null, guildId: null, updatedById: null });

    const credentials = await getDiscordCredentials(prisma);
    expect(credentials.appId).toBeNull();
    expect(credentials.guildId).toBeNull();
    // 토큰은 명시적으로 지우는 경로로만 사라진다.
    expect(credentials.token).toBe("tok-1");
  });
});

describe("clearDiscordToken", () => {
  it("removes only the token and leaves the ids alone", async () => {
    await setDiscordSettings(prisma, { appId: APP_ID, guildId: GUILD_ID, token: "tok-1", updatedById: null });

    await clearDiscordToken(prisma, "admin-9");

    expect(await getDiscordCredentials(prisma)).toEqual({ appId: APP_ID, guildId: GUILD_ID, token: null });
    expect((await getDiscordSettingsStatus(prisma)).updatedById).toBe("admin-9");
  });

  it("is a no-op when nothing has ever been saved", async () => {
    await clearDiscordToken(prisma, "admin-9");

    expect(await prisma.discordSetting.count()).toBe(0);
  });
});
