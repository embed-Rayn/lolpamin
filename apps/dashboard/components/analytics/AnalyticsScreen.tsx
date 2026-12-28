"use client";

import { useMemo, useState } from "react";
import { ANALYTICS_BANDS, buildAnalytics, tierLabel, type AnalyticsBand, type AnalyticsTierBasis } from "@lolpamin/core";
import type { AnalyticsData } from "@/lib/queries/analytics";
import { AnalyticsFilters } from "./AnalyticsFilters";
import {
  BAND_LABELS, BandDot, Card, formatPercent, HistogramChart, LowSample, TierChart, TrendChart, WeekdayChart, WinRateChart,
} from "./AnalyticsCharts";

const TH = "px-2 py-2 text-[12px] font-semibold text-muted";
const TD = "border-t border-ink/[.06] px-2 py-2.5";
const NUM = "text-right tabular-nums";
const shortDay = (day: string) => day.slice(5).replace("-", "/");

function SummaryCard({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-2xl border border-ink/[.06] bg-surface px-5 py-4">
      <div className="text-[12.5px] text-muted">{label}</div>
      <div className="mt-1 text-[26px] font-bold tracking-tight text-fg">{value}</div>
      <div className="mt-0.5 text-[12.5px] text-muted">{note}</div>
    </div>
  );
}

function Empty() {
  return (
    <div className="rounded-xl bg-surface-3 px-3 py-10 text-center text-[13px] text-muted">이 조건에 맞는 경기가 없습니다.</div>
  );
}

export function AnalyticsScreen({ data }: { data: AnalyticsData }) {
  const [basis, setBasis] = useState<AnalyticsTierBasis>("tier");
  const [minGames, setMinGames] = useState(0);
  const [band, setBand] = useState<AnalyticsBand | null>(null);
  const result = useMemo(
    () => buildAnalytics({ members: data.members, seats: data.seats, basis, minGames }),
    [data, basis, minGames],
  );
  const selectBand = (next: AnalyticsBand) => setBand(band === next ? null : next);

  const { summary, tierGap } = result;
  const { recent, previous } = data.windows;
  const watch = band === null ? result.watch : result.watch.filter((m) => m.band === band);
  const otherMode = data.filter.mode === "RIFT" ? "칼바람" : "협곡";
  const basisName = basis === "tier" ? "산정티어" : "최고티어";
  const hasPlayers = result.playerCount > 0;

  return (
    <div className="flex flex-col gap-4 px-7 pb-10 pt-6">
      <AnalyticsFilters
        filter={data.filter}
        seasons={data.seasons}
        basis={basis}
        onBasis={setBasis}
        minGames={minGames}
        onMinGames={setMinGames}
        gameCount={data.gameCount}
        playerCount={result.playerCount}
      />

      <div>
        <p className="mb-2 text-[12.5px] text-muted">
          최근 28일 {shortDay(recent.from)}~{shortDay(recent.to)} · 직전 28일 {shortDay(previous.from)}~{shortDay(previous.to)}
        </p>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <SummaryCard
            label="골드 이하 자리 비율"
            value={formatPercent(summary.recentGoldShare)}
            note={`직전 28일 ${formatPercent(summary.previousGoldShare)}`}
          />
          <SummaryCard label="참가 자리" value={`${summary.recentSeats}`} note={`직전 28일 ${summary.previousSeats}`} />
          <SummaryCard label="판수 줄어든 회원" value={`${summary.fewer}명`} note="직전 28일보다 적게 뜀" />
          <SummaryCard label="챙길 회원" value={`${summary.watch}명`} note="5판 이상 뛰다가 절반 이하로 줄어듦" />
        </div>
      </div>

      <Card
        title="티어대별 참가 비율"
        desc={`${result.trend.unit === "week" ? "주" : "달"}마다 회원이 채운 자리 중 각 티어대의 비율. 티어대를 누르면 아래 명단이 바뀝니다. 과거 경기도 지금의 ${basisName}로 묶습니다.`}
      >
        <div className="mb-3 flex flex-wrap gap-1.5">
          {[null, ...ANALYTICS_BANDS].map((b) => (
            <button
              key={b ?? "all"}
              type="button"
              aria-pressed={band === b}
              onClick={() => (b === null ? setBand(null) : selectBand(b))}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] ${
                band === b ? "border-accent bg-accent-tint font-semibold text-fg" : "border-ink/[.1] text-fg-2 hover:bg-hover"
              }`}
            >
              {b !== null && <BandDot band={b} />}
              {b === null ? "전체" : BAND_LABELS[b]}
            </button>
          ))}
        </div>
        {hasPlayers ? <TrendChart trend={result.trend} selected={band} onSelect={selectBand} /> : <Empty />}
      </Card>

      <Card
        title={`챙길 회원 · ${band === null ? "전체" : BAND_LABELS[band]} ${watch.length}명`}
        desc={`직전 28일에 5판 이상 뛰었고 최근 28일은 그 절반 이하인 회원. ${otherMode} 판수가 있으면 쉬는 것이 아니라 옮겨 간 것일 수 있습니다.`}
      >
        {watch.length === 0 ? (
          <div className="rounded-xl bg-surface-3 px-3 py-8 text-center text-[13px] text-muted">해당하는 회원이 없습니다.</div>
        ) : (
          <table className="w-full border-collapse text-[13.5px] text-fg">
            <thead>
              <tr>
                <th className={`${TH} text-left`}>회원</th>
                <th className={`${TH} text-left`}>{basisName}</th>
                <th className={`${TH} text-right`}>직전 28일</th>
                <th className={`${TH} text-right`}>최근 28일</th>
                <th className={`${TH} text-right`}>{otherMode} 직전 → 최근</th>
                <th className={`${TH} text-right`}>기간 승률</th>
                <th className={`${TH} text-right`}>마지막 경기</th>
              </tr>
            </thead>
            <tbody>
              {watch.map((m) => (
                <tr key={m.id}>
                  <td className={`${TD} font-semibold`}>{m.name}</td>
                  <td className={TD}>
                    <span className="flex items-center gap-1.5">
                      <BandDot band={m.band} />
                      {tierLabel(m[basis])}
                    </span>
                  </td>
                  <td className={`${TD} ${NUM}`}>{m.previous}판</td>
                  <td className={`${TD} ${NUM}`}>{m.recent}판</td>
                  <td className={`${TD} ${NUM}`}>
                    {m.otherPrevious} → {m.otherRecent}판
                  </td>
                  <td className={`${TD} ${NUM}`}>
                    {formatPercent(m.winRate, 0)}
                    {m.winRate !== null && m.games < 30 && <LowSample />}
                  </td>
                  <td className={`${TD} ${NUM}`}>{m.lastPlayed ? shortDay(m.lastPlayed) : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="판수 분포" desc="고른 기간에 뛴 판수별 회원 수. 색은 위의 티어대와 같습니다.">
          {hasPlayers ? <HistogramChart bins={result.histogram} /> : <Empty />}
        </Card>
        <Card title="티어 분포" desc={`고른 기간에 뛴 회원의 ${basisName}`}>
          {hasPlayers ? <TierChart tiers={result.tiers} /> : <Empty />}
        </Card>
        <Card title="티어대별 승률" desc="가운데 선이 50%입니다.">
          {hasPlayers ? (
            <WinRateChart
              rows={result.bands.map((b) => ({
                key: b.band,
                label: BAND_LABELS[b.band],
                name: BAND_LABELS[b.band],
                winRate: b.winRate,
                note: `${b.seats}자리`,
                lowSample: b.lowSample,
                band: b.band,
              }))}
            />
          ) : (
            <Empty />
          )}
        </Card>
        <Card title="요일별 경기 수" desc="하루는 오전 6시에 바뀝니다. 최소 판수는 적용하지 않습니다.">
          {data.gameCount > 0 ? <WeekdayChart weekdays={result.weekdays} /> : <Empty />}
        </Card>
      </div>

      <Card
        title="팀 티어 차이와 결과"
        desc={`양 팀 ${basisName} 점수 평균의 차이별로, 평균이 높은 팀이 이긴 비율. 티어를 아는 회원이 양 팀에 4명 이상인 ${tierGap.counted}판만 셌고 ${tierGap.skipped}판은 뺐습니다. 최소 판수는 적용하지 않습니다.`}
      >
        {tierGap.counted > 0 ? (
          <WinRateChart
            rows={tierGap.bins.map((b) => ({
              key: b.label,
              label: `${b.label} (${b.games}판)`,
              name: `차이 ${b.label}`,
              winRate: b.higherWinRate,
              note: `${b.games}판`,
              lowSample: b.lowSample,
            }))}
          />
        ) : (
          <Empty />
        )}
      </Card>

      <Card title="티어대별 표" desc="고른 기간 기준. 위 그래프의 숫자를 한곳에 모았습니다.">
        {hasPlayers ? (
          <table className="w-full border-collapse text-[13.5px] text-fg">
            <thead>
              <tr>
                <th className={`${TH} text-left`}>티어대</th>
                <th className={`${TH} text-right`}>회원</th>
                <th className={`${TH} text-right`}>자리</th>
                <th className={`${TH} text-right`}>자리 비율</th>
                <th className={`${TH} text-right`}>판수 중앙값</th>
                <th className={`${TH} text-right`}>승률</th>
              </tr>
            </thead>
            <tbody>
              {result.bands.map((b) => (
                <tr key={b.band}>
                  <td className={TD}>
                    <span className="flex items-center gap-1.5">
                      <BandDot band={b.band} />
                      {BAND_LABELS[b.band]}
                    </span>
                  </td>
                  <td className={`${TD} ${NUM}`}>{b.members}명</td>
                  <td className={`${TD} ${NUM}`}>{b.seats}</td>
                  <td className={`${TD} ${NUM}`}>{formatPercent(b.share)}</td>
                  <td className={`${TD} ${NUM}`}>{b.medianGames === null ? "-" : `${b.medianGames}판`}</td>
                  <td className={`${TD} ${NUM}`}>
                    {formatPercent(b.winRate)}
                    {b.winRate !== null && b.lowSample && <LowSample />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty />
        )}
      </Card>
    </div>
  );
}
