import { prisma } from "@/lib/prisma";
import { SITE_SETTING_ID } from "@/lib/queries/site-theme";
import { RIOT_ID_REFRESH_INTERVAL_MS } from "@/lib/mutations/refresh-riot-account-ids";
import { PEAK_TIER_REFRESH_INTERVAL_MS } from "@/lib/mutations/refresh-peak-tiers";
import { MASTERY_REFRESH_INTERVAL_MS } from "@/lib/mutations/refresh-champion-masteries";

const SEOUL = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function describe(last: Date | null, intervalMs: number, now: Date): string {
  if (!last) return "아직 실행 전 · 곧 자동 실행";
  const next = new Date(last.getTime() + intervalMs);
  const nextText = next.getTime() <= now.getTime() ? "곧 자동 실행" : `다음 ${SEOUL.format(next)} 이후`;
  return `최근 ${SEOUL.format(last)} · ${nextText}`;
}

// The three Riot batches run on their own (lib/riot-auto-refresh); there is no button. This
// tells the operator when each last ran and roughly when it runs next.
export async function RiotAutoRefreshNotice() {
  const row = await prisma.siteSetting.findUnique({
    where: { id: SITE_SETTING_ID },
    select: { riotIdRefreshedAt: true, tierRefreshedAt: true, masteryRefreshedAt: true },
  });
  const now = new Date();
  const items = [
    { label: "PUUID로 라이엇 ID 갱신", cadence: "주 1회", text: describe(row?.riotIdRefreshedAt ?? null, RIOT_ID_REFRESH_INTERVAL_MS, now) },
    { label: "최고티어 갱신", cadence: "주 1회", text: describe(row?.tierRefreshedAt ?? null, PEAK_TIER_REFRESH_INTERVAL_MS, now) },
    { label: "모스트 챔피언 갱신", cadence: "주 2회", text: describe(row?.masteryRefreshedAt ?? null, MASTERY_REFRESH_INTERVAL_MS, now) },
  ];

  return (
    <section className="rounded-xl border border-ink/[.06] bg-surface px-4 py-3 text-[12.5px] text-muted">
      <p className="font-bold text-fg-2">라이엇 정보는 자동으로 갱신됩니다 (수동 실행 없음)</p>
      <ul className="mt-1.5 flex flex-col gap-0.5">
        {items.map((item) => (
          <li key={item.label}>
            <span className="font-semibold text-fg-2">{item.label}</span> · {item.cadence} — {item.text}
          </li>
        ))}
      </ul>
      <p className="mt-1.5">라이엇 계정을 등록하면 그 회원의 모스트 챔피언과 최고티어를 바로 받아옵니다.</p>
    </section>
  );
}
