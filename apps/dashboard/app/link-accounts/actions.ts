"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/auth/current-admin";
import { fetchGuildMembers } from "@/lib/discord/fetch-guild-members";
import { importDiscordMembers, type ImportDiscordMembersResult } from "@/lib/mutations/import-discord-members";
import { lookupRiotAccount, lookupRiotAccountByPuuid } from "@/lib/riot-api/account";
import {
  countRiotLookupTargets,
  registerRiotAccountsFromHints,
  type HintRegistrationResult,
} from "@/lib/mutations/register-riot-accounts-from-hints";
import {
  getRiotIdRefreshAvailability,
  refreshRiotAccountIds,
  REFRESH_RIOT_IDS_ERRORS,
  type RiotIdRefreshResult,
} from "@/lib/mutations/refresh-riot-account-ids";
import { getDiscordCredentials } from "@/lib/queries/discord-settings";

export interface ImportDiscordMembersActionResult {
  result: ImportDiscordMembersResult | null;
  error: string | null;
}

export async function importDiscordMembersAction(): Promise<ImportDiscordMembersActionResult> {
  await requireAdmin();

  const { token, guildId } = await getDiscordCredentials(prisma);
  if (!token || !guildId) {
    return { result: null, error: "디스코드 설정이 비어 있습니다. /admins에서 봇 토큰과 서버 ID를 입력해 주세요." };
  }

  try {
    const members = await fetchGuildMembers(token, guildId);
    const result = await importDiscordMembers(prisma, members);
    revalidatePath("/link-accounts");
    revalidatePath("/rift");
    revalidatePath("/member-admin");
    revalidatePath("/member-info");
    return { result, error: null };
  } catch (error) {
    return { result: null, error: error instanceof Error ? error.message : "디스코드 회원을 가져오지 못했습니다." };
  }
}

/** 확인창의 "N명"용. 배치가 조회할 회원 수와 같은 조건이다. */
export async function countRiotLookupTargetsAction(): Promise<number> {
  await requireAdmin();
  return countRiotLookupTargets(prisma);
}

export interface RegisterRiotAccountsFromHintsActionResult {
  result: HintRegistrationResult | null;
  error: string | null;
}

export async function registerRiotAccountsFromHintsAction(): Promise<RegisterRiotAccountsFromHintsActionResult> {
  await requireAdmin();

  try {
    const result = await registerRiotAccountsFromHints(prisma, lookupRiotAccount);
    revalidatePath("/link-accounts");
    revalidatePath("/member-info");
    revalidatePath("/matches");
    return { result, error: null };
  } catch (error) {
    console.error(error);
    return { result: null, error: "라이엇 계정 조회 중 오류가 났습니다." };
  }
}

export interface RiotIdRefreshStatus {
  allowed: boolean;
  // 직렬화해 클라이언트로 넘기려고 ISO 문자열로 준다.
  lastRefreshedAt: string | null;
  accountCount: number;
}

/** 버튼을 누르기 전에 보여 줄 상태 — 남은 하루 제한과 갱신 대상 수. */
export async function riotIdRefreshStatusAction(): Promise<RiotIdRefreshStatus> {
  await requireAdmin();
  const { allowed, lastRefreshedAt, accountCount } = await getRiotIdRefreshAvailability(prisma);
  return { allowed, lastRefreshedAt: lastRefreshedAt?.toISOString() ?? null, accountCount };
}

export interface RefreshRiotIdsActionResult {
  result: RiotIdRefreshResult | null;
  error: string | null;
}

export async function refreshRiotIdsAction(): Promise<RefreshRiotIdsActionResult> {
  await requireAdmin();

  try {
    const result = await refreshRiotAccountIds(prisma, lookupRiotAccount, lookupRiotAccountByPuuid);
    revalidatePath("/link-accounts");
    revalidatePath("/member-info");
    revalidatePath("/member-admin");
    return { result, error: null };
  } catch (error) {
    // 하루 제한은 일부러 던진 안내다 — 그대로 보여 준다.
    if (error instanceof Error && error.message === REFRESH_RIOT_IDS_ERRORS.tooSoon) {
      return { result: null, error: error.message };
    }
    console.error(error);
    return { result: null, error: "라이엇 ID 갱신 중 오류가 났습니다." };
  }
}
