"use client";

import { useEffect } from "react";

// /admins의 디스코드 패널에서 여는 설명 레이어. 이 시스템을 새 모임에 붙이는 사람은
// 디스코드 개발자 포털을 처음 보는 경우가 많아, 어디서 무엇을 복사하는지를 화면
// 안에서 끝내야 한다 — 서버에 들어가지 않고 붙이는 것이 이 기능의 목적이기 때문이다.
//
// 포털 쪽 메뉴 이름은 영문 그대로 적는다. 화면을 보면서 따라가는 안내라, 번역해서
// 적으면 찾을 수 없는 메뉴가 된다(KakaoImportGuide가 카톡 메뉴를 그대로 적은 것과 같다).

const STEPS: Array<{ title: string; body: string }> = [
  {
    title: "애플리케이션 만들기",
    body: "discord.com/developers/applications 에서 New Application을 누르고 이름을 정합니다. 만들어진 화면의 Application ID가 「앱 ID」입니다.",
  },
  {
    title: "봇 토큰 받기",
    body: "왼쪽 Bot 탭 → Reset Token → 나온 문자열이 「봇 토큰」입니다. 이 값은 그 자리에서 한 번만 보이므로 바로 복사해 붙여넣으세요.",
  },
  {
    title: "인텐트 켜기",
    body: "같은 Bot 탭의 Privileged Gateway Intents에서 Server Members Intent를 켭니다. 회원 명단을 불러오는 데 필요합니다.",
  },
  {
    title: "서버에 초대하기",
    body: "OAuth2 → URL Generator에서 scopes의 bot과 applications.commands를 고릅니다. 추가 권한은 필요 없습니다. 아래에 생긴 URL을 열어 모임 서버를 고르면 봇이 들어옵니다.",
  },
  {
    title: "서버 ID 복사하기",
    body: "디스코드 앱의 설정 → 고급 → 개발자 모드를 켠 뒤, 서버 아이콘을 우클릭해 「서버 ID 복사」를 누릅니다. 그 값이 「서버 ID」입니다.",
  },
];

export function DiscordSetupGuide({ open, onClose }: { open: boolean; onClose: () => void }) {
  // 레이어를 띄워 놓고 Esc를 누르는 것은 반사에 가깝다. 마우스로만 닫히는 레이어는
  // 고장 난 것처럼 느껴진다.
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      role="dialog"
      aria-modal="true"
      aria-label="디스코드 설정값 받는 법"
      onClick={onClose}
    >
      <div
        className="max-h-full w-full max-w-xl overflow-y-auto rounded-xl border border-ink/[.06] bg-surface"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-ink/[.06] px-5 py-3.5">
          <h2 className="m-0 text-[14.5px] font-bold">설정값 받는 법</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-ink/[.09] px-2.5 py-1 text-[12.5px] hover:border-ink/[.2]"
          >
            닫기
          </button>
        </div>

        <ol className="m-0 flex list-none flex-col gap-4 p-5">
          {STEPS.map((step, index) => (
            <li key={step.title} className="flex gap-2.5">
              <span className="flex h-5 w-5 flex-none items-center justify-center rounded-md bg-hover font-mono text-[11.5px] font-bold text-accent-soft">
                {index + 1}
              </span>
              <div>
                <div className="text-[13.5px] font-bold">{step.title}</div>
                <p className="m-0 mt-1 text-[12.5px] leading-relaxed text-faint">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>

        <p className="m-0 border-t border-ink/[.06] px-5 py-3.5 text-[12.5px] text-faint">
          저장하면 30초 안에 봇이 접속하고 슬래시 명령어를 등록합니다. 바로 안 되면 토큰을 다시 확인해 주세요.
        </p>
      </div>
    </div>
  );
}
