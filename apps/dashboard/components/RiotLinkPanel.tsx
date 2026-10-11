"use client";

import { useState } from "react";
import {
  importDiscordMembersAction,
  countRiotLookupTargetsAction,
  registerRiotAccountsFromHintsAction,
} from "@/app/link-accounts/actions";
import { RiotRefreshButton } from "./RiotRefreshButton";

/**
 * The three batches that attach Riot accounts to Discord members: pull the guild
 * roster in, look up the Riot IDs written in nicknames, and re-read stored IDs by
 * PUUID. Each one is an admin action with its own rate limit; none of them is run
 * automatically, because a guild import should not depend on the Riot API.
 */
export function RiotLinkPanel() {
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [riotStatus, setRiotStatus] = useState<string | null>(null);
  const [isLookingUp, setIsLookingUp] = useState(false);

  async function handleImportDiscord() {
    setIsImporting(true);
    setImportStatus(null);
    try {
      const { result, error } = await importDiscordMembersAction();
      setImportStatus(
        error ??
          `가져오기 완료 · 신규 ${result!.created}명 · 갱신 ${result!.updated}명 · 봇 제외 ${result!.skippedBots}개`
      );
    } finally {
      setIsImporting(false);
    }
  }

  async function handleRiotLookup() {
    setIsLookingUp(true);
    setRiotStatus(null);
    try {
      const targetCount = await countRiotLookupTargetsAction();
      if (targetCount === 0) {
        setRiotStatus("새로 조회할 라이엇 ID가 없습니다.");
        return;
      }
      if (
        !window.confirm(
          `회원 ${targetCount}명의 닉네임에 적힌 라이엇 ID를 모두 Riot API로 조회합니다. 계속할까요?`,
        )
      ) {
        return;
      }

      const { result, error } = await registerRiotAccountsFromHintsAction();
      if (error || !result) {
        setRiotStatus(error ?? "조회하지 못했습니다.");
        return;
      }
      const summary = `등록 ${result.registered}개 · 못 찾음 ${result.notFound} · 충돌 ${result.conflicts} · 조회할 ID 없음 ${result.skipped}명`;
      setRiotStatus(
        result.unauthorized
          ? `Riot API 키가 만료됐거나 없습니다 (.env RIOT_API_KEY). 중단 전까지 ${summary}`
          : summary,
      );
    } finally {
      setIsLookingUp(false);
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline gap-2.5">
        <h2 className="m-0 text-[14.5px] font-bold">라이엇 계정 연결</h2>
        <span className="text-[12.5px] text-faint">
          디스코드 회원을 가져온 뒤, 별명과 라이엇 ID 칸에 적힌 계정을 조회해 붙입니다.
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleImportDiscord}
          disabled={isImporting}
          className={`rounded-lg px-3.5 py-2 text-[13px] font-extrabold ${
            isImporting ? "cursor-not-allowed bg-hover text-ghost" : "cursor-pointer bg-discord text-white"
          }`}
        >
          {isImporting ? "가져오는 중..." : "디스코드 회원 가져오기"}
        </button>
        {importStatus && <span className="text-[12.5px] text-muted">{importStatus}</span>}
        <button
          type="button"
          onClick={handleRiotLookup}
          disabled={isLookingUp}
          className={`rounded-lg border px-3.5 py-2 text-[13px] font-extrabold ${
            isLookingUp
              ? "cursor-not-allowed border-ink/[.06] bg-hover text-ghost"
              : "cursor-pointer border-accent/45 bg-accent/[.18] text-accent-soft"
          }`}
        >
          {isLookingUp ? "조회 중..." : "닉네임에서 라이엇 계정 찾기"}
        </button>
        {riotStatus && <span className="text-[12.5px] text-muted">{riotStatus}</span>}
        <RiotRefreshButton kind="riotIds" />
      </div>
    </section>
  );
}
