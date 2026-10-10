import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@lolpamin/db";
import { resetDatabase } from "@lolpamin/db/src/test-utils";
import { credentialsChanged, readBotCredentials } from "./discord-settings";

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

describe("readBotCredentials", () => {
  it("returns nulls on an install nobody has configured yet", async () => {
    expect(await readBotCredentials(prisma)).toEqual({ appId: null, guildId: null, token: null });
  });

  it("reads the singleton row", async () => {
    await prisma.discordSetting.create({
      data: { id: "singleton", appId: "111", guildId: "222", token: "tok" },
    });

    expect(await readBotCredentials(prisma)).toEqual({ appId: "111", guildId: "222", token: "tok" });
  });

  it("folds a blank token to null so the caller only checks for null", async () => {
    await prisma.discordSetting.create({ data: { id: "singleton", appId: "111", guildId: "222", token: "  " } });

    expect((await readBotCredentials(prisma)).token).toBeNull();
  });
});

describe("credentialsChanged", () => {
  const base = { appId: "111", guildId: "222", token: "tok" };

  it("treats the first read as a change so the bot connects", () => {
    expect(credentialsChanged(null, base)).toBe(true);
  });

  it("is false when nothing moved — the common case, polled every 30s", () => {
    expect(credentialsChanged(base, { ...base })).toBe(false);
  });

  it("is true when the token is rotated", () => {
    expect(credentialsChanged(base, { ...base, token: "tok-2" })).toBe(true);
  });

  it("is true when the guild changes — commands must be re-registered there", () => {
    expect(credentialsChanged(base, { ...base, guildId: "333" })).toBe(true);
  });

  it("is true when the token is cleared", () => {
    expect(credentialsChanged(base, { ...base, token: null })).toBe(true);
  });
});
