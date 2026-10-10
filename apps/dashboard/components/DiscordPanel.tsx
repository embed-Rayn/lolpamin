"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { DiscordSettingsStatus } from "@/lib/queries/discord-settings";
import { clearDiscordTokenAction, setDiscordSettingsAction } from "@/app/admins/actions";
import { DiscordSetupGuide } from "./DiscordSetupGuide";

// 토큰 칸은 늘 비어서 시작한다. 저장된 값을 되불러오지 않는 것이 요점이다 —
// getDiscordSettingsStatus가 애초에 토큰 문자열을 주지 않는다. 빈 칸으로 저장하면
// 기존 토큰이 그대로 남고(setDiscordSettings 참고), 지우는 것은 아래 버튼뿐이다.
export function DiscordPanel({
  status,
  updatedLabel,
}: {
  status: DiscordSettingsStatus;
  updatedLabel: string | null;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!formRef.current) return;
    const formData = new FormData(formRef.current);

    setError(null);
    setSaved(false);
    startTransition(async () => {
      const result = await setDiscordSettingsAction(formData);
      if (result.error) {
        setError(result.error);
        return;
      }
      // 토큰 칸만 비운다. 저장된 토큰은 화면에 다시 안 뜨므로, 남겨 두면 다음 저장에서
      // 같은 값을 또 보내게 되고 사람도 "지금 뭐가 들어 있나"를 알 수 없다.
      const tokenField = formRef.current?.elements.namedItem("token");
      if (tokenField instanceof HTMLInputElement) tokenField.value = "";
      setSaved(true);
      router.refresh();
    });
  }

  function clearToken() {
    setError(null);
    startTransition(async () => {
      const result = await clearDiscordTokenAction();
      setConfirmingClear(false);
      if (result.error) {
        setError(result.error);
        return;
      }
      router.refresh();
    });
  }

  return (
    <section className="rounded-xl border border-ink/[.06] bg-surface">
      <div className="flex items-center justify-between border-b border-ink/[.06] px-5 py-3.5">
        <div>
          <h2 className="m-0 text-[14.5px] font-bold">디스코드 연결</h2>
          <p className="m-0 mt-0.5 text-[12.5px] text-faint">
            봇이 붙을 서버와 계정입니다. 저장하면 30초 안에 봇이 다시 접속합니다.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-[12px] text-faint">{updatedLabel ? `마지막 변경 ${updatedLabel}` : "미설정"}</div>
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            className="rounded-md border border-ink/[.09] px-2.5 py-1 text-[12.5px] hover:border-ink/[.2]"
          >
            설정값 받는 법
          </button>
        </div>
      </div>

      <form ref={formRef} onSubmit={handleSubmit} className="flex flex-col gap-4 p-5">
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-bold text-fg-2">앱 ID</span>
          <input
            name="appId"
            defaultValue={status.appId ?? ""}
            placeholder="1234567890123456789"
            className="rounded-lg border border-ink/[.09] bg-inset px-3 py-2 text-[13px]"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-bold text-fg-2">서버 ID</span>
          <input
            name="guildId"
            defaultValue={status.guildId ?? ""}
            placeholder="9876543210987654321"
            className="rounded-lg border border-ink/[.09] bg-inset px-3 py-2 text-[13px]"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-bold text-fg-2">
            봇 토큰{" "}
            <span className="font-normal text-faint">{status.tokenSet ? "· 설정됨 ••••" : "· 미설정"}</span>
          </span>
          <input
            name="token"
            type="password"
            // autoComplete="off"는 크롬이 비밀번호 칸에서 일부러 무시한다. "new-password"가
            // 표준 회피책이고, data-* 둘은 1Password/LastPass용이다. 이게 없으면 관리자가
            // 같은 사이트의 로그인 비밀번호를 이 칸에 자동으로 채워 넣은 채 저장하게 되고
            // — 칸이 ••••라 본인은 모른다 — 봇 토큰이 그 비밀번호로 덮어써진다.
            autoComplete="new-password"
            data-1p-ignore
            data-lpignore="true"
            placeholder={status.tokenSet ? "비워 두면 지금 토큰을 그대로 씁니다" : "포털의 Bot 탭에서 받은 토큰"}
            className="rounded-lg border border-ink/[.09] bg-inset px-3 py-2 text-[13px]"
          />
          <span className="text-[12px] text-faint">
            저장된 토큰은 화면에 다시 표시되지 않습니다. 이 값 하나로 봇을 완전히 조작할 수 있으니 공유하지 마세요.
          </span>
        </label>

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={isPending}
            className="rounded-lg bg-accent px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-60"
          >
            저장
          </button>

          {status.tokenSet &&
            (confirmingClear ? (
              <>
                <button
                  type="button"
                  onClick={clearToken}
                  disabled={isPending}
                  className="rounded-lg border border-danger px-3 py-2 text-[12.5px] font-semibold text-danger-soft disabled:opacity-60"
                >
                  정말 지웁니다 — 봇 연결이 끊깁니다
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingClear(false)}
                  className="text-[12.5px] text-faint underline"
                >
                  취소
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmingClear(true)}
                className="text-[12.5px] text-faint underline"
              >
                토큰 지우기
              </button>
            ))}

          {saved && !error && <span className="text-[12.5px] text-faint">저장했습니다</span>}
        </div>

        {error && <div className="whitespace-pre-line text-[12.5px] text-danger-soft">{error}</div>}
      </form>

      <DiscordSetupGuide open={guideOpen} onClose={() => setGuideOpen(false)} />
    </section>
  );
}
