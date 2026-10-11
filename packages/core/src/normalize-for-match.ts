/**
 * 두 문자열이 "같은 이름"인지 견주기 위한 정규화. 대소문자·공백과 `#._-`를 접는다 —
 * 사람이 손으로 적는 게임 닉과 Riot ID에서 이 넷만 흔들리기 때문이다.
 *
 * 화면에 띄우거나 저장하는 값이 아니다. 비교할 때만 쓴다.
 *
 * (원래 kakao-match-key.ts에 있었다. 카톡과 무관한 범용 함수라 카톡이 사라질 때
 *  같이 사라지면 안 돼서 옮겼다.)
 */
export function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/[\s#._-]/g, "");
}
