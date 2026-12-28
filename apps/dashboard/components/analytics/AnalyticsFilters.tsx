"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import type { AnalyticsTierBasis } from "@lolpamin/core";
import type { AnalyticsFilter, AnalyticsSeason } from "@/lib/queries/analytics";

const SEGMENT = "inline-flex rounded-lg bg-ink/[.05] p-0.5 text-[13px]";
const FIELD = "rounded-lg border border-ink/[.12] bg-surface px-2.5 py-1.5 text-[13px] text-fg";
const segmentItem = (active: boolean) =>
  `rounded-md px-3 py-1.5 ${active ? "bg-surface font-semibold text-fg shadow-sm" : "text-muted"}`;

// Defaults (rift, all time) stay out of the URL.
function href(filter: AnalyticsFilter): string {
  const params = new URLSearchParams();
  if (filter.mode !== "RIFT") params.set("mode", filter.mode);
  if (filter.season !== null) params.set("season", String(filter.season));
  if (filter.from) params.set("from", filter.from);
  if (filter.to) params.set("to", filter.to);
  const query = params.toString();
  return query ? `/analytics?${query}` : "/analytics";
}

export function AnalyticsFilters({
  filter,
  seasons,
  basis,
  onBasis,
  minGames,
  onMinGames,
  gameCount,
  playerCount,
}: {
  filter: AnalyticsFilter;
  seasons: AnalyticsSeason[];
  basis: AnalyticsTierBasis;
  onBasis: (basis: AnalyticsTierBasis) => void;
  minGames: number;
  onMinGames: (value: number) => void;
  gameCount: number;
  playerCount: number;
}) {
  const router = useRouter();
  const hasRange = filter.from !== null || filter.to !== null;
  const [byDate, setByDate] = useState(hasRange);
  const [from, setFrom] = useState(filter.from ?? "");
  const [to, setTo] = useState(filter.to ?? "");
  // Back/forward changes the URL without remounting this form.
  useEffect(() => {
    setByDate(hasRange);
    setFrom(filter.from ?? "");
    setTo(filter.to ?? "");
  }, [hasRange, filter.from, filter.to]);

  function applyRange(event: FormEvent) {
    event.preventDefault();
    router.push(href({ mode: filter.mode, season: null, from: from || null, to: to || null }));
  }

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-ink/[.06] bg-surface px-4 py-3">
      <div className={SEGMENT}>
        <Link href={href({ ...filter, mode: "RIFT" })} aria-current={filter.mode === "RIFT"} className={segmentItem(filter.mode === "RIFT")}>
          협곡
        </Link>
        <Link href={href({ ...filter, mode: "ARAM" })} aria-current={filter.mode === "ARAM"} className={segmentItem(filter.mode === "ARAM")}>
          칼바람
        </Link>
      </div>

      <div className={SEGMENT}>
        <button type="button" aria-pressed={!byDate} onClick={() => setByDate(false)} className={segmentItem(!byDate)}>
          시즌
        </button>
        <button type="button" aria-pressed={byDate} onClick={() => setByDate(true)} className={segmentItem(byDate)}>
          날짜 구간
        </button>
      </div>
      {byDate ? (
        <form onSubmit={applyRange} className="flex items-center gap-1.5 text-[13px] text-muted">
          <input type="date" aria-label="시작일" value={from} onChange={(e) => setFrom(e.target.value)} className={FIELD} />
          ~
          <input type="date" aria-label="종료일" value={to} onChange={(e) => setTo(e.target.value)} className={FIELD} />
          <button type="submit" className="rounded-lg bg-accent px-3 py-1.5 font-semibold text-white hover:bg-accent-hover">
            적용
          </button>
        </form>
      ) : (
        <select
          aria-label="시즌"
          // While a date range is still applied no season is; "all" would claim otherwise.
          value={hasRange ? "" : (filter.season ?? "all")}
          onChange={(e) => {
            const season = e.target.value === "all" ? null : Number(e.target.value);
            router.push(href({ mode: filter.mode, season, from: null, to: null }));
          }}
          className={FIELD}
        >
          {hasRange && (
            <option value="" disabled>
              시즌 선택
            </option>
          )}
          <option value="all">전체 기간</option>
          {[...seasons].reverse().map((s) => (
            <option key={s.number} value={s.number}>
              시즌 {s.number} ({s.from ?? "시작 전"} ~ {s.to ?? "진행 중"})
            </option>
          ))}
        </select>
      )}

      <label className="flex items-center gap-1.5 text-[13px] text-muted">
        최소
        <input
          type="number"
          min={0}
          max={9999}
          value={minGames}
          onFocus={(e) => e.target.select()}
          onChange={(e) => onMinGames(Math.min(9999, Math.max(0, Math.floor(Number(e.target.value) || 0))))}
          className={`${FIELD} w-[72px]`}
        />
        판 이상
      </label>

      <div className={SEGMENT}>
        <button type="button" aria-pressed={basis === "tier"} onClick={() => onBasis("tier")} className={segmentItem(basis === "tier")}>
          산정티어
        </button>
        <button type="button" aria-pressed={basis === "peakTier"} onClick={() => onBasis("peakTier")} className={segmentItem(basis === "peakTier")}>
          최고티어
        </button>
      </div>

      <span className="ml-auto text-[13px] text-muted">
        경기 {gameCount}판 · 회원 {playerCount}명
      </span>
    </div>
  );
}
