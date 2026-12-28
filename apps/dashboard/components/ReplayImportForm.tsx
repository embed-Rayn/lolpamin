"use client";

import { useMemo, useRef, useState } from "react";
import type { GameMode } from "@lolpamin/db";
import { BASE_RATING, START_SIGMA, toSeoulDateTimeInput, type SkillRating } from "@lolpamin/core";
import { prepareReplayImportAction, saveReplayImportAction } from "@/app/replay-import/actions";
import { isMemberOfferable } from "@/lib/replay-import/offerable";
import type { ImportSlot, PreparedReplayImport } from "@/lib/replay-import/prepare-import";
import { GameDetailBoard } from "@/components/GameDetailBoard";
import type { GameDetail } from "@/lib/game-detail/types";
import { previewReplayMmr } from "@/lib/replay-import/preview-mmr";

// 화면이 관리하는 상태. manual은 관리자가 직접 고른 것이라 확정(녹색)으로 친다.
type Resolution = "confirmed" | "auto" | "outsider" | "manual" | "unresolved";

interface SlotState {
  memberId: string | null;
  resolution: Resolution;
}

const STRIPE: Record<Resolution, string> = {
  confirmed: "rgb(var(--c-success))",
  manual: "rgb(var(--c-success))",
  auto: "rgb(var(--c-accent))",
  outsider: "rgb(var(--c-ghost))",
  unresolved: "rgb(var(--c-gold-deep))",
};

const STATUS_LABEL: Record<Resolution, string> = {
  confirmed: "확정",
  manual: "직접 선택",
  auto: "자동",
  outsider: "회원 아님",
  unresolved: "미해결",
};

// 블루/레드 진영 색. 카드 배경 틴트와 헤더 글자에만 쓰고, 좌측 줄무늬는 매칭 상태 색으로 남긴다.
const TEAM_COLOR = { BLUE: "rgb(var(--c-accent))", RED: "rgb(var(--c-danger))" } as const;
const TEAM_TINT = { BLUE: "rgba(74,144,226,.06)", RED: "rgba(224,90,90,.06)" } as const;

const POSITION_LABEL: Record<string, string> = {
  TOP: "탑",
  JUNGLE: "정글",
  MIDDLE: "미드",
  BOTTOM: "원딜",
  UTILITY: "서폿",
};

function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}분 ${String(total % 60).padStart(2, "0")}초`;
}

function initialState(slots: ImportSlot[]): Record<string, SlotState> {
  return Object.fromEntries(
    slots.map((s) => [s.puuid, { memberId: s.memberId, resolution: s.status as Resolution }]),
  );
}

type TournamentKind = "TOURNAMENT" | "SCRIM";

export function ReplayImportForm({
  isAdmin,
  tournament,
}: {
  isAdmin: boolean;
  // Set on /tournament: the game is a 대회/스크림 between two of the four teams. The mode
  // is always RIFT and no MMR moves, so the preview shows plain ratings without a delta.
  tournament?: { teams: Record<number, string> };
}) {
  const [file, setFile] = useState<File | null>(null);
  const [prepared, setPrepared] = useState<PreparedReplayImport | null>(null);
  const [state, setState] = useState<Record<string, SlotState>>({});
  const [playedAt, setPlayedAt] = useState<string>(toSeoulDateTimeInput(new Date()));
  const [selectedMode, setMode] = useState<GameMode>("RIFT");
  const mode: GameMode = tournament ? "RIFT" : selectedMode;
  const [tournamentKind, setTournamentKind] = useState<TournamentKind>("TOURNAMENT");
  const [blueTeamSlot, setBlueTeamSlot] = useState<number | null>(null);
  const [redTeamSlot, setRedTeamSlot] = useState<number | null>(null);
  const teamsReady = !tournament || (blueTeamSlot !== null && redTeamSlot !== null && blueTeamSlot !== redTeamSlot);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // dragleave는 자식 요소로 들어갈 때도 올라온다 — KakaoImportForm과 같은 이유로 깊이를 센다.
  const dragDepth = useRef(0);

  const unresolved = useMemo(
    () => Object.values(state).filter((s) => s.resolution === "unresolved").length,
    [state],
  );
  const takenMemberIds = useMemo(
    () => new Set(Object.values(state).map((s) => s.memberId).filter((id): id is string => id !== null)),
    [state],
  );
  const labelOf = (memberId: string) => prepared?.members.find((m) => m.id === memberId)?.label ?? memberId;

  // 미리보기 보드. 배정·모드를 바꿀 때마다 예상 MMR을 다시 계산한다.
  const previewDetail = useMemo<GameDetail | null>(() => {
    if (!prepared) return null;
    const ratingOf = (memberId: string): SkillRating => {
      const m = prepared.members.find((option) => option.id === memberId);
      if (!m) return { mmr: BASE_RATING, sigma: START_SIGMA };
      return mode === "ARAM" ? { mmr: m.aramMmr, sigma: m.aramMmrSigma } : { mmr: m.mmr, sigma: m.mmrSigma };
    };
    if (tournament) {
      // No MMR moves in a tournament/scrim game: mmrAfter null makes the board show the
      // current rating alone, with no delta.
      return {
        winner: prepared.winner,
        mode,
        gameLengthMs: prepared.gameLengthMs,
        players: prepared.players.map((p) => {
          const memberId = state[p.puuid]?.memberId ?? null;
          return {
            ...p,
            member: memberId ? { name: labelOf(memberId), mmrBefore: ratingOf(memberId).mmr, mmrAfter: null } : null,
          };
        }),
      };
    }
    const preview = previewReplayMmr({
      assignments: prepared.slots.map((s) => ({ team: s.team, memberId: state[s.puuid]?.memberId ?? null })),
      ratingOf,
      winner: prepared.winner,
    });
    return {
      winner: prepared.winner,
      mode,
      gameLengthMs: prepared.gameLengthMs,
      players: prepared.players.map((p) => {
        const memberId = state[p.puuid]?.memberId ?? null;
        const mmr = memberId ? preview.get(memberId) : undefined;
        return { ...p, member: memberId && mmr ? { name: labelOf(memberId), ...mmr } : null };
      }),
    };
  }, [prepared, state, mode, tournament]);

  async function accept(picked: File | null | undefined) {
    if (!picked) return;
    setSavedCount(null);
    if (!picked.name.toLowerCase().endsWith(".rofl")) {
      setFile(null);
      setError("rofl 파일만 올릴 수 있습니다.");
      return;
    }
    setError(null);
    setFile(picked);
    // 파일에 벽시계 시각이 없다. 리플레이는 게임이 끝날 때 저장되므로 수정 시각이 종료 시각에 가깝다.
    setPlayedAt(toSeoulDateTimeInput(new Date(picked.lastModified)));

    setIsBusy(true);
    try {
      const form = new FormData();
      form.append("replay", picked);
      const result = await prepareReplayImportAction(form);
      if (!result.ok) {
        setPrepared(null);
        setError(result.error);
        return;
      }
      setPrepared(result.data);
      setState(initialState(result.data.slots));
    } catch {
      setPrepared(null);
      setError("리플레이를 읽는 중 오류가 발생했습니다.");
    } finally {
      setIsBusy(false);
    }
  }

  function assign(puuid: string, memberId: string | null, resolution: Resolution) {
    setState((prev) => ({ ...prev, [puuid]: { memberId, resolution } }));
  }

  async function handleSave() {
    if (!prepared || unresolved > 0 || !teamsReady) return;
    setIsBusy(true);
    setError(null);
    try {
      const result = await saveReplayImportAction({
        replayKey: prepared.replayKey,
        replay: { gameLengthMs: prepared.gameLengthMs, players: prepared.players },
        playedAt,
        winner: prepared.winner,
        assignments: prepared.slots.map((s) => ({
          puuid: s.puuid,
          gameName: s.gameName,
          tagLine: s.tagLine,
          team: s.team,
          memberId: state[s.puuid].memberId,
        })),
        mode,
        ...(tournament ? { kind: tournamentKind, blueTeamSlot, redTeamSlot } : {}),
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSavedCount(result.data.updates.length);
      setPrepared(null);
      setFile(null);
    } catch {
      setError("저장 중 오류가 발생했습니다.");
    } finally {
      setIsBusy(false);
    }
  }

  function renderSlot(slot: ImportSlot) {
    const current = state[slot.puuid];
    const isOpen = current.resolution === "unresolved";
    // 칩과 선택 목록이 같은 판정을 쓰게 한다. 서버가 준 후보 목록은 정적이라, 관리자가
    // 다른 슬롯에 앉힌 회원이 여기 남아 있을 수 있다 — 그대로 두면 두 슬롯이 같은 회원을
    // 들고 초록으로 바뀌고, 저장이 서버에서 거부된 뒤에야 알게 된다.
    const isOfferable = (memberId: string) => isMemberOfferable(memberId, takenMemberIds, current.memberId);
    const candidates = slot.candidates.filter((c) => isOfferable(c.memberId));
    const others = prepared!.members.filter((m) => isOfferable(m.id));

    return (
      <div
        key={slot.puuid}
        className="flex gap-2.5 rounded-lg border border-ink/[.06] p-2.5"
        style={{ borderLeft: `3px solid ${STRIPE[current.resolution]}`, background: TEAM_TINT[slot.team] }}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {/* 매칭은 사람을 확인하는 일이라 Riot ID가 첫 줄이다. */}
          <div className="truncate text-[14px] font-bold text-fg">
            {slot.gameName}#{slot.tagLine}
            {slot.wasAfk && <span className="ml-1.5 text-[12px] font-normal text-danger-soft">AFK</span>}
            {slot.wasLeaver && <span className="ml-1.5 text-[12px] font-normal text-danger-soft">탈주</span>}
          </div>
          {/* 이름 매칭이 실패해도 "Warwick 15/2/4 탑"을 보면 사람은 누구인지 안다. */}
          <div className="flex items-baseline gap-2 text-[12px] text-muted">
            <span>{slot.champion}</span>
            <span className="font-mono">
              {slot.kills}/{slot.deaths}/{slot.assists}
            </span>
            <span className="text-faint">
              {POSITION_LABEL[slot.position] ?? slot.position} · {slot.cs}CS · Lv{slot.level}
            </span>
          </div>

          {!isOpen ? (
            <div className="flex items-center gap-2">
              <span className="text-[12.5px] font-bold text-fg">
                {current.memberId ? labelOf(current.memberId) : "회원 아님"}
              </span>
              <span className="text-[11.5px]" style={{ color: STRIPE[current.resolution] }}>
                {STATUS_LABEL[current.resolution]}
              </span>
              <button
                type="button"
                onClick={() => assign(slot.puuid, null, "unresolved")}
                className="cursor-pointer text-[11.5px] text-faint underline"
              >
                바꾸기
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {/* 후보를 드롭다운에 숨기지 않는다. 근거와 점수가 보여야 관리자가 잘못된 매칭을 잡아낸다. */}
              <div className="flex flex-wrap gap-1.5">
                {candidates.map((c) => (
                  <button
                    key={c.memberId}
                    type="button"
                    onClick={() => assign(slot.puuid, c.memberId, "manual")}
                    className="cursor-pointer rounded-md border border-accent/40 bg-accent/[.12] px-2 py-1 text-left"
                  >
                    <span className="text-[12.5px] font-bold text-accent-soft">{c.label}</span>
                    <span className="ml-1.5 font-mono text-[11px] text-faint">{c.score}</span>
                    <span className="ml-1.5 text-[11px] text-faint">{c.reasons.join(" · ")}</span>
                  </button>
                ))}
                {candidates.length === 0 && (
                  <span className="text-[11.5px] text-faint">후보 없음 — 직접 고르거나 회원 아님으로 두세요</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value=""
                  onChange={(e) => e.target.value && assign(slot.puuid, e.target.value, "manual")}
                  className="rounded-md border border-ink/[.12] bg-surface px-2 py-1 text-[12.5px]"
                >
                  <option value="">회원 직접 선택…</option>
                  {others.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => assign(slot.puuid, null, "outsider")}
                  className="cursor-pointer rounded-md border border-ink/[.12] px-2 py-1 text-[12.5px] text-muted"
                >
                  회원 아님
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 rounded-xl border border-ink/[.06] bg-surface p-5">
        <div className="flex flex-col gap-1.5">
          <span className="text-[13.5px] font-bold">리플레이 파일 (.rofl) 업로드</span>
          <span className="text-[12px] text-faint">
            롤 클라이언트 &gt; 내 기록에서 내려받은 파일입니다. 같은 경기를 두 번 올리면 거부됩니다.
          </span>
        </div>
        {tournament ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-bold text-faint">경기 종류</span>
              <div className="flex overflow-hidden rounded-lg border border-ink/[.12]">
                {(["TOURNAMENT", "SCRIM"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setTournamentKind(k)}
                    className={`px-3 py-1.5 text-[12.5px] font-bold ${
                      tournamentKind === k
                        ? "cursor-pointer bg-accent text-white"
                        : "cursor-pointer bg-transparent text-faint"
                    }`}
                  >
                    {k === "TOURNAMENT" ? "대회" : "스크림"}
                  </button>
                ))}
              </div>
            </div>
            {(
              [
                ["블루 측 팀", blueTeamSlot, setBlueTeamSlot],
                ["레드 측 팀", redTeamSlot, setRedTeamSlot],
              ] as const
            ).map(([label, value, setValue]) => (
              <label key={label} className="flex items-center gap-2 text-[12px] font-bold text-faint">
                {label}
                <select
                  value={value ?? ""}
                  onChange={(e) => setValue(e.target.value === "" ? null : Number(e.target.value))}
                  className="rounded-md border border-ink/[.12] bg-surface px-2 py-1 text-[12.5px] font-normal text-fg"
                >
                  <option value="">팀 선택</option>
                  {Object.entries(tournament.teams).map(([slot, name]) => (
                    <option key={slot} value={slot}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {blueTeamSlot !== null && blueTeamSlot === redTeamSlot && (
              <span className="text-[12px] text-danger-soft">블루와 레드에 같은 팀을 고를 수 없습니다.</span>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="text-[12px] font-bold text-faint">게임 모드</span>
            <div className="flex overflow-hidden rounded-lg border border-ink/[.12]">
              {(["RIFT", "ARAM"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`px-3 py-1.5 text-[12.5px] font-bold ${
                    mode === m ? "cursor-pointer bg-accent text-white" : "cursor-pointer bg-transparent text-faint"
                  }`}
                >
                  {m === "RIFT" ? "협곡" : "칼바람"}
                </button>
              ))}
            </div>
          </div>
        )}
        {isAdmin ? (
          <>
            <input
              ref={inputRef}
              type="file"
              accept=".rofl"
              onChange={(e) => accept(e.target.files?.[0])}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              onDragEnter={(e) => {
                e.preventDefault();
                dragDepth.current += 1;
                setIsDragging(true);
              }}
              onDragOver={(e) => e.preventDefault()}
              onDragLeave={(e) => {
                e.preventDefault();
                dragDepth.current -= 1;
                if (dragDepth.current <= 0) setIsDragging(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                dragDepth.current = 0;
                setIsDragging(false);
                if (!isBusy) accept(e.dataTransfer.files?.[0]);
              }}
              disabled={isBusy}
              className={`flex w-full cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed px-4 py-8 text-center transition-colors ${
                isDragging
                  ? "border-success bg-success/[.10]"
                  : "border-ink/[.14] bg-inset hover:border-ink/[.24] hover:bg-inset"
              }`}
            >
              <span className="text-[13.5px] font-bold text-fg-2">
                {isDragging ? "여기에 놓으세요" : "rofl 파일을 끌어다 놓거나 클릭해서 선택"}
              </span>
              <span className="text-[12px] text-faint">{file ? file.name : "리플레이 파일 하나"}</span>
            </button>
          </>
        ) : (
          <div className="rounded-lg border border-ink/[.06] bg-inset p-3 text-[12.5px] text-muted">
            변경하려면 관리자 로그인이 필요합니다.
          </div>
        )}
        {error && (
          <div className="rounded-lg border border-danger/30 bg-danger/[.12] p-2.5 text-[12px] text-danger-soft">
            {error}
          </div>
        )}
        {savedCount !== null && (
          <div className="rounded-lg border border-success/30 bg-success/[.12] p-2.5 text-[12px] text-success-soft">
            {tournament ? "저장했습니다." : `저장했습니다. ${savedCount}명의 MMR이 갱신됐습니다.`}
          </div>
        )}
      </div>

      {prepared && (
        <div className="flex flex-col gap-4 rounded-xl border border-ink/[.06] bg-surface p-5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[13.5px] font-bold" style={{ color: TEAM_COLOR[prepared.winner] }}>
              {prepared.winner === "BLUE" ? "블루 승" : "레드 승"}
            </span>
            <span className="text-[12px] text-faint">
              패치 {prepared.gameVersion} · {formatDuration(prepared.gameLengthMs)}
            </span>
            {/* 검증 칩. AFK·탈주가 있어도 막지 않는다 — 판단은 관리자 몫이다. */}
            {prepared.slots.some((s) => s.wasAfk) ? (
              <span className="rounded-md bg-gold-deep/[.15] px-2 py-0.5 text-[11.5px] text-gold-deep">AFK 있음</span>
            ) : (
              <span className="rounded-md bg-success/[.12] px-2 py-0.5 text-[11.5px] text-success-soft">AFK 없음</span>
            )}
            {prepared.slots.some((s) => s.wasLeaver) && (
              <span className="rounded-md bg-gold-deep/[.15] px-2 py-0.5 text-[11.5px] text-gold-deep">탈주 있음</span>
            )}
            {prepared.endedInSurrender && (
              <span className="rounded-md bg-ink/[.06] px-2 py-0.5 text-[11.5px] text-muted">항복 종료</span>
            )}
            <span
              className="ml-auto rounded-md px-2 py-0.5 text-[11.5px] font-bold"
              style={{
                color: unresolved > 0 ? "rgb(var(--c-gold-deep))" : "rgb(var(--c-success-soft))",
                background: unresolved > 0 ? "rgba(201,162,39,.15)" : "rgba(112,173,71,.12)",
              }}
            >
              미해결 {unresolved}
            </span>
          </div>

          <label className="flex w-fit items-center gap-2 text-[12.5px] text-muted">
            경기 시각
            {/* 리플레이에 벽시계 시각이 없다. 파일의 lastModified를 기본값으로 두고 고치게 한다.
                날짜만 보내면 UTC 자정으로 저장돼 한국 시간 09:00으로 보였다 — 시각까지 보낸다. */}
            <input
              type="datetime-local"
              value={playedAt}
              onChange={(e) => setPlayedAt(e.target.value)}
              className="rounded-md border border-ink/[.12] bg-inset px-2 py-1 text-[12.5px] text-fg"
            />
          </label>

          {previewDetail && <GameDetailBoard detail={previewDetail} />}

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {(["BLUE", "RED"] as const).map((team) => (
              <div key={team} className="flex flex-col gap-2">
                <div className="text-[12.5px] font-bold" style={{ color: TEAM_COLOR[team] }}>
                  {team === "BLUE" ? "블루팀" : "레드팀"}
                  {prepared.winner === team && <span className="ml-1.5 text-success-soft">승</span>}
                </div>
                {prepared.slots.filter((s) => s.team === team).map(renderSlot)}
              </div>
            ))}
          </div>

          <button
            onClick={handleSave}
            disabled={!isAdmin || isBusy || unresolved > 0 || !teamsReady}
            className={`w-fit rounded-lg px-4 py-2 text-[13.5px] font-extrabold ${
              isAdmin && !isBusy && unresolved === 0 && teamsReady
                ? "cursor-pointer bg-success text-page"
                : "cursor-not-allowed bg-hover text-ghost"
            }`}
          >
            {isBusy
              ? "처리 중..."
              : unresolved > 0
                ? `미해결 ${unresolved}명을 먼저 처리하세요`
                : !teamsReady
                  ? "블루·레드 팀을 먼저 고르세요"
                  : "경기 저장"}
          </button>
        </div>
      )}
    </div>
  );
}
