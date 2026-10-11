export interface DisplayNameSource {
  realName: string | null;
  discordDisplayName: string | null;
  discordHandle: string | null;
}

/**
 * 화면에 띄울 이름. 서버 별명을 핸들보다 먼저 보는 이유는 핸들("k._.dj")로는 사람을
 * 알아볼 수 없기 때문이다 — queries/members.ts의 displayDiscordName과 같은 순서다.
 */
export function getDisplayName(member: DisplayNameSource): string {
  return member.realName ?? member.discordDisplayName ?? member.discordHandle ?? "이름 미확인";
}
