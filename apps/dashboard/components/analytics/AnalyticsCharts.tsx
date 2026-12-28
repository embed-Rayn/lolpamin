"use client";

import type { ReactNode } from "react";
import { ANALYTICS_BANDS, type Analytics, type AnalyticsBand, type AnalyticsTierFamily } from "@lolpamin/core";

export const BAND_LABELS: Record<AnalyticsBand, string> = {
  DIAMOND_UP: "다이아 이상",
  EMERALD: "에메랄드",
  PLATINUM: "플래티넘",
  GOLD_DOWN: "골드 이하",
  UNRANKED: "언랭",
};
// Whole class names: Tailwind only finds literal strings.
const BAND_BG: Record<AnalyticsBand, string> = {
  DIAMOND_UP: "bg-tier-4",
  EMERALD: "bg-tier-3",
  PLATINUM: "bg-tier-2",
  GOLD_DOWN: "bg-tier-1",
  UNRANKED: "bg-tier-none",
};
const BAND_TEXT: Record<AnalyticsBand, string> = {
  DIAMOND_UP: "text-tier-on-4",
  EMERALD: "text-tier-on-3",
  PLATINUM: "text-tier-on-2",
  GOLD_DOWN: "text-tier-on-1",
  UNRANKED: "text-tier-on-none",
};
const FAMILY_LABELS: Record<AnalyticsTierFamily, string> = {
  MASTER: "마스터 이상", DIAMOND: "다이아", EMERALD: "에메랄드", PLATINUM: "플래티넘", GOLD: "골드",
  SILVER: "실버", BRONZE: "브론즈", IRON: "아이언", UNRANKED: "언랭",
};
const WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"];
// Below this share a segment is too narrow for its label; the tooltip still has it.
const MIN_LABEL_SHARE = 0.06;

export const formatPercent = (value: number | null, digits = 1) => (value === null ? "-" : `${(value * 100).toFixed(digits)}%`);

export function Card({ title, desc, children }: { title: ReactNode; desc: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-2xl border border-ink/[.06] bg-surface p-5">
      <h2 className="m-0 text-[15px] font-bold text-fg">{title}</h2>
      <p className="mb-4 mt-1 text-[12.5px] text-muted">{desc}</p>
      {children}
    </section>
  );
}

export function LowSample() {
  return <span className="ml-1.5 whitespace-nowrap rounded bg-ink/[.06] px-1.5 py-0.5 text-[11px] font-normal text-muted">표본 적음</span>;
}

export function BandDot({ band }: { band: AnalyticsBand }) {
  return <span className={`inline-block h-2.5 w-2.5 flex-none rounded-[3px] ${BAND_BG[band]}`} />;
}

// Shown on hover and keyboard focus of the nearest `group`.
function Tip({ children }: { children: string }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1.5 hidden -translate-x-1/2 w-max max-w-[180px] rounded-lg bg-fg px-2.5 py-1.5 text-[12px] font-medium text-page shadow-lg group-hover:block group-focus-visible:block"
    >
      {children}
    </span>
  );
}
const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface";

function bucketLabel(key: string, unit: "week" | "month"): string {
  const [year, month, day] = key.split("-");
  return unit === "month" ? `${year.slice(2)}년 ${Number(month)}월` : `${Number(month)}/${Number(day)} 주`;
}

export function TrendChart({
  trend,
  selected,
  onSelect,
}: {
  trend: Analytics["trend"];
  selected: AnalyticsBand | null;
  onSelect: (band: AnalyticsBand) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {trend.buckets.map((bucket) => (
        <div key={bucket.key} className="grid grid-cols-[84px_minmax(0,1fr)_104px] items-center gap-3 text-[13px]">
          <span className="text-fg-2">{bucketLabel(bucket.key, trend.unit)}</span>
          <div className="flex h-6 gap-0.5">
            {bucket.total === 0 && <span className="self-center text-[12px] text-faint">해당 자리 없음</span>}
            {ANALYTICS_BANDS.filter((band) => bucket.bands[band] > 0).map((band) => {
              const share = bucket.bands[band] / bucket.total;
              const text = `${BAND_LABELS[band]} ${bucket.bands[band]}자리 · ${formatPercent(share)}`;
              return (
                <button
                  key={band}
                  type="button"
                  aria-pressed={selected === band}
                  aria-label={`${bucketLabel(bucket.key, trend.unit)} ${text}`}
                  onClick={() => onSelect(band)}
                  style={{ flex: `${bucket.bands[band]} 1 0` }}
                  className={`group relative min-w-0 rounded px-0 text-left text-[11.5px] font-semibold ${BAND_BG[band]} ${BAND_TEXT[band]} ${FOCUS} ${
                    selected !== null && selected !== band ? "opacity-30 hover:opacity-100 focus-visible:opacity-100" : ""
                  }`}
                >
                  {share >= MIN_LABEL_SHARE && <span className="pl-1.5">{formatPercent(share, 0)}</span>}
                  <Tip>{text}</Tip>
                </button>
              );
            })}
          </div>
          <span className="text-[12.5px] tabular-nums text-muted">
            {bucket.total}자리 · {bucket.people}명
          </span>
        </div>
      ))}
    </div>
  );
}

export function HistogramChart({ bins }: { bins: Analytics["histogram"] }) {
  const max = Math.max(1, ...bins.map((b) => b.total));
  return (
    <div>
      <div className="flex h-44 items-end gap-3 border-b border-ink/[.15]">
        {bins.map((bin) => {
          const parts = ANALYTICS_BANDS.filter((band) => bin.bands[band] > 0);
          const text = parts.map((band) => `${BAND_LABELS[band]} ${bin.bands[band]}명 ${formatPercent(bin.bands[band] / bin.total, 0)}`).join(" · ") || "없음";
          return (
            <div
              key={bin.label}
              role="img"
              tabIndex={0}
              aria-label={`${bin.label}판 ${bin.total}명: ${text}`}
              className={`group relative flex h-full flex-1 flex-col items-center justify-end rounded ${FOCUS}`}
            >
              <span className="mb-1 text-[12px] text-muted">{bin.total}</span>
              <div className="flex w-6 flex-col gap-0.5" style={{ height: `${(bin.total / max) * 85}%` }}>
                {parts.map((band) => (
                  <div key={band} className={`min-h-0 rounded-sm ${BAND_BG[band]}`} style={{ flex: `${bin.bands[band]} 1 0` }} />
                ))}
              </div>
              <Tip>{text}</Tip>
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 flex gap-3 text-center text-[12px] text-muted">
        {bins.map((bin) => (
          <span key={bin.label} className="flex-1">
            {bin.label}
          </span>
        ))}
      </div>
    </div>
  );
}

// Plain horizontal bars. The value is printed at the row's end, so no tooltip is needed to read it.
function Bars({ rows, unit }: { rows: Array<{ label: string; value: number; muted?: boolean }>; unit: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const total = rows.reduce((sum, r) => sum + r.value, 0);
  return (
    <div className="flex flex-col gap-1">
      {rows.map((row) => {
        const text = `${row.label} ${row.value}${unit} · ${formatPercent(total === 0 ? null : row.value / total)}`;
        return (
          <div
            key={row.label}
            role="img"
            tabIndex={0}
            aria-label={text}
            className={`group relative grid grid-cols-[84px_minmax(0,1fr)_48px] items-center gap-3 rounded py-0.5 text-[13px] ${FOCUS}`}
          >
            <span className="text-fg-2">{row.label}</span>
            <div
              className={`h-3.5 rounded-r ${row.muted ? "bg-tier-none" : "bg-tier-3"}`}
              style={{ width: `${(row.value / max) * 100}%` }}
            />
            <span className="text-right tabular-nums text-muted">
              {row.value}
              {unit}
            </span>
            <Tip>{text}</Tip>
          </div>
        );
      })}
    </div>
  );
}

export function TierChart({ tiers }: { tiers: Analytics["tiers"] }) {
  return (
    <Bars
      unit="명"
      rows={tiers.map((t) => ({ label: FAMILY_LABELS[t.family], value: t.members, muted: t.family === "UNRANKED" }))}
    />
  );
}

export function WeekdayChart({ weekdays }: { weekdays: number[] }) {
  return <Bars unit="판" rows={weekdays.map((value, i) => ({ label: WEEKDAYS[i], value }))} />;
}

// Win rates grow left or right of a 50% line. The axis always spans 0–100%, so a small
// difference looks small.
export function WinRateChart({
  rows,
}: {
  rows: Array<{ key: string; label: ReactNode; name: string; winRate: number | null; note: string; lowSample: boolean; band?: AnalyticsBand }>;
}) {
  return (
    <div className="flex flex-col gap-1">
      {rows.map((row) => {
        const text = `${row.name} ${formatPercent(row.winRate)} · ${row.note}${row.winRate !== null && row.lowSample ? " · 표본 적음" : ""}`;
        const width = Math.abs((row.winRate ?? 0.5) - 0.5) * 100;
        return (
          <div
            key={row.key}
            role="img"
            tabIndex={0}
            aria-label={text}
            className={`group relative grid grid-cols-[92px_minmax(0,1fr)_132px] items-center gap-3 rounded text-[13px] ${FOCUS}`}
          >
            <span className="text-fg-2">{row.label}</span>
            <div className="relative h-6">
              <div className="absolute inset-y-0 left-1/2 w-px bg-ink/[.3]" />
              <div
                className={`absolute top-[5px] h-3.5 ${row.band ? BAND_BG[row.band] : "bg-tier-3"} ${
                  (row.winRate ?? 0.5) >= 0.5 ? "left-1/2 rounded-r" : "right-1/2 rounded-l"
                }`}
                style={{ width: `${width}%` }}
              />
            </div>
            <span className="tabular-nums text-muted">
              {formatPercent(row.winRate)}
              {row.winRate !== null && row.lowSample && <LowSample />}
            </span>
            <Tip>{text}</Tip>
          </div>
        );
      })}
    </div>
  );
}
