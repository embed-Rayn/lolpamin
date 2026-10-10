import { describe, expect, it } from "vitest";
import { validateDiscordSettings } from "./discord-settings";

describe("validateDiscordSettings", () => {
  it("accepts a fully blank form — an install can be reset to unconfigured", () => {
    expect(validateDiscordSettings({ appId: null, guildId: null })).toEqual([]);
  });

  it("accepts plain snowflake ids", () => {
    expect(validateDiscordSettings({ appId: "1234567890123456789", guildId: "9876543210987654321" })).toEqual([]);
  });

  it("rejects an app id that is not all digits", () => {
    expect(validateDiscordSettings({ appId: "abc123", guildId: null })).toEqual([
      "앱 ID는 숫자만 입력해 주세요",
    ]);
  });

  it("rejects a guild id that is not all digits", () => {
    expect(validateDiscordSettings({ appId: null, guildId: "서버-1" })).toEqual([
      "서버 ID는 숫자만 입력해 주세요",
    ]);
  });

  it("reports both problems at once so the admin fixes them in one pass", () => {
    expect(validateDiscordSettings({ appId: "x", guildId: "y" })).toEqual([
      "앱 ID는 숫자만 입력해 주세요",
      "서버 ID는 숫자만 입력해 주세요",
    ]);
  });

  it("rejects an id that is implausibly short for a snowflake", () => {
    expect(validateDiscordSettings({ appId: "123", guildId: null })).toEqual([
      "앱 ID가 너무 짧습니다 — 개발자 포털의 Application ID를 그대로 붙여넣어 주세요",
    ]);
  });

  // 길이 안내는 어디서 값을 가져오는지를 알려주는 문장이라, 두 칸이 같은 문장을 쓰면
  // 서버 ID 칸에서 "Application ID를 붙여넣으라"고 말하게 된다.
  it("points a short guild id at where a guild id actually comes from", () => {
    expect(validateDiscordSettings({ appId: null, guildId: "123" })).toEqual([
      "서버 ID가 너무 짧습니다 — 디스코드에서 서버를 우클릭해 「서버 ID 복사」한 값을 붙여넣어 주세요",
    ]);
  });
});
