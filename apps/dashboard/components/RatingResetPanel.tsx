"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { RatingResetKind } from "@lolpamin/db";
import { BASE_RATING } from "@lolpamin/core";
import { resetRatingsAction } from "@/app/admins/actions";

interface ResetOption {
  kind: RatingResetKind;
  title: string;
  description: string;
  buttonLabel: string;
  // 되돌릴 수 없는 전체 쓰기라, 눌린 김에 실행되는 일이 없도록 확인을 두 번 받는다.
  firstConfirm: string;
}

const SECOND_CONFIRM = ["정말 실행합니까?", "마지막 확인입니다. 확인을 누르면 즉시 반영됩니다."].join("\n");

// 언랭 인원을 확인창에 넣는 이유: 산정티어를 아직 안 정한 회원은 기준 점수로 계산되므로,
// 되돌릴 수 없는 버튼을 누르기 전에 먼저 정할지 판단할 수 있어야 한다.
const resetOptions = (unrankedCount: number): ResetOption[] => [
  {
    kind: "SOFT",
    title: "분기 소프트 리셋",
    description: "회원마다 MMR을 지금 점수와 산정티어 시작 점수의 중간으로 옮기고, 판/승/패를 0/0/0으로 되돌립니다.",
    buttonLabel: "소프트 리셋",
    firstConfirm: [
      "전체 회원을 소프트 리셋합니다.",
      "회원마다 MMR을 지금 점수와 산정티어 시작 점수의 중간으로 옮깁니다.",
      `산정티어가 언랭인 활성 회원 ${unrankedCount}명은 ${BASE_RATING}점을 시작 점수로 봅니다.`,
      "판/승/패는 모두 0/0/0에서 다시 시작합니다.",
      "되돌릴 수 없습니다.",
    ].join("\n"),
  },
  {
    kind: "HARD",
    title: "하드 리셋",
    description: `회원마다 MMR을 산정티어 시작 점수(${BASE_RATING} 기준)로 되돌리고, 판/승/패를 0/0/0으로 되돌립니다. 지금까지의 순위도 사라집니다.`,
    buttonLabel: "하드 리셋",
    firstConfirm: [
      "전체 회원을 하드 리셋합니다.",
      `회원마다 MMR을 산정티어 시작 점수(${BASE_RATING} 기준)로 되돌립니다.`,
      `산정티어가 언랭인 활성 회원 ${unrankedCount}명은 ${BASE_RATING}점에서 시작합니다.`,
      "판/승/패는 모두 0/0/0에서 다시 시작합니다.",
      "지금까지의 순위도 사라집니다.",
      "되돌릴 수 없습니다.",
    ].join("\n"),
  },
];

export function RatingResetPanel({ unrankedCount }: { unrankedCount: number }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  // 어느 버튼이 돌고 있는지 알아야 다른 하나를 함께 잠글 수 있다. 두 리셋이 겹쳐
  // 실행되면 기준선이 둘 생기고 MMR도 두 번 수축한다.
  const [runningKind, setRunningKind] = useState<RatingResetKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);

  function handleClick(option: ResetOption) {
    if (!window.confirm(option.firstConfirm)) return;
    if (!window.confirm(SECOND_CONFIRM)) return;

    setError(null);
    setDoneMessage(null);
    setRunningKind(option.kind);
    startTransition(async () => {
      const result = await resetRatingsAction(option.kind);
      setRunningKind(null);
      if (result.error) {
        setError(result.error);
        return;
      }
      setDoneMessage(`${option.title} 완료 · ${result.count}명`);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-danger/25 bg-surface px-4 py-3.5">
      <div className="text-[13.5px] font-bold text-danger-soft">시즌 리셋</div>
      <div className="flex flex-col gap-3">
        {resetOptions(unrankedCount).map((option) => (
          <div key={option.kind} className="flex flex-col gap-2">
            <div>
              <div className="text-[13px] font-bold text-fg-2">{option.title}</div>
              <div className="text-[12px] text-faint">{option.description} 되돌릴 수 없습니다.</div>
            </div>
            <button
              type="button"
              onClick={() => handleClick(option)}
              disabled={isPending}
              className={`self-start rounded-md border px-3 py-1.5 text-[12px] font-bold ${
                isPending
                  ? "cursor-not-allowed border-ink/[.06] text-ghost"
                  : "cursor-pointer border-danger/30 text-danger-soft hover:bg-danger/[.12]"
              }`}
            >
              {runningKind === option.kind ? "리셋 중" : option.buttonLabel}
            </button>
          </div>
        ))}
      </div>
      <div className="text-[12px] text-faint">
        경기 기록은 지워지지 않습니다. 리셋 이전 경기는 전적 집계에서만 빠지고, 그 경기는 되돌릴 수 없게 됩니다.
      </div>
      {doneMessage && <span className="text-[12px] text-success-soft">{doneMessage}</span>}
      {error && <span className="text-[12px] text-danger-soft">{error}</span>}
    </div>
  );
}
