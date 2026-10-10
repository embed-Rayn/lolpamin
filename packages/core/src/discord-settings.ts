export interface DiscordSettingsInput {
  appId: string | null;
  guildId: string | null;
}

// 디스코드의 snowflake는 10진수 문자열이고 2015년 이후 생성분은 17자리 이상이다.
// 길이를 보는 이유는 "복사하다 잘린 값"이 숫자 검사만으로는 통과해 버리기 때문이다.
const MIN_SNOWFLAKE_LENGTH = 17;

// 안내 문구가 칸마다 다른 이유는, 길이 경고가 "어디서 이 값을 가져오는가"를 알려주는
// 문장이기 때문이다. 하나로 합치면 서버 ID 칸에서 Application ID를 붙여넣으라고 말하게 된다.
function checkSnowflake(label: string, hint: string, value: string | null): string[] {
  if (value === null || value === "") return [];
  if (!/^\d+$/.test(value)) return [`${label}는 숫자만 입력해 주세요`];
  if (value.length < MIN_SNOWFLAKE_LENGTH) return [`${label}가 너무 짧습니다 — ${hint}`];
  return [];
}

/**
 * 저장 전에 거르는 값. 토큰은 검사하지 않는다 — 토큰의 유일한 진짜 검증은 디스코드에
 * 붙어 보는 것이고, 형식을 추측해서 막으면 디스코드가 형식을 바꿀 때 멀쩡한 토큰이
 * 거부된다. 비어 있는 것은 오류가 아니다. 설정을 "아직 안 함"으로 되돌릴 수 있어야 한다.
 */
export function validateDiscordSettings(input: DiscordSettingsInput): string[] {
  return [
    ...checkSnowflake("앱 ID", "개발자 포털의 Application ID를 그대로 붙여넣어 주세요", input.appId),
    ...checkSnowflake(
      "서버 ID",
      "디스코드에서 서버를 우클릭해 「서버 ID 복사」한 값을 붙여넣어 주세요",
      input.guildId,
    ),
  ];
}
