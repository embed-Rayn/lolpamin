/**
 * 두 문자열이 "같은 이름"인지 견주기 위한 정규화. 대소문자·공백과 `#._-`를 접는다 —
 * 사람이 손으로 적는 게임 닉과 Riot ID에서 이 넷만 흔들리기 때문이다.
 *
 * 화면에 띄우거나 저장하는 값이 아니다. 비교할 때만 쓴다.
 */
export function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/[\s#._-]/g, "");
}
