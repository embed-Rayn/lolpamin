"use client";

import type { DraftSide } from "@lolpamin/core";
import type { Candidate } from "@/lib/draft/candidates";
import { forecastLineup } from "@/lib/draft/forecast";

const SIDE_TEXT: Record<DraftSide, string> = { blue: "text-team-blue-soft", red: "text-team-red-soft" };

function signed(delta: number): string {
  return delta > 0 ? `+${delta}` : String(delta);
}

function deltaColor(delta: number): string {
  if (delta > 0) return "rgb(var(--c-success-soft))";
  if (delta < 0) return "rgb(var(--c-danger-soft))";
  return "rgb(var(--c-muted))";
}

export function MmrSimulator({ blue, red }: { blue: Candidate[]; red: Candidate[] }) {
  const forecast = forecastLineup(blue, red);

  return (
    <div className="flex flex-col gap-3.5 rounded-xl border border-ink/[.06] bg-surface px-4 py-3.5">
      <div>
        <div className="text-[13.5px] font-bold">예상 점수 변화</div>
        <div className="text-[12px] text-faint">
          이겼을 때와 졌을 때 각자의 MMR이 얼마나 움직이는지 보여줍니다. 판을 많이 뛴 회원일수록 적게 움직입니다.
        </div>
      </div>

      {forecast === null ? (
        <div className="text-[12px] text-faint">두 팀에 회원이 한 명 이상씩 있으면 예상 점수 변화가 나옵니다.</div>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-bold text-muted">기대 승률</span>
            <span className="text-[13px] text-fg">
              블루 <span className="font-mono">{(forecast.expectedBlueWinRate * 100).toFixed(1)}%</span> · 레드{" "}
              <span className="font-mono">{((1 - forecast.expectedBlueWinRate) * 100).toFixed(1)}%</span>
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[320px] border-collapse text-[13px]">
              <thead>
                <tr className="text-[12px] text-faint">
                  <th className="py-1.5 text-left font-bold"> </th>
                  <th className="w-[90px] py-1.5 text-right font-bold">이기면</th>
                  <th className="w-[90px] py-1.5 text-right font-bold">지면</th>
                </tr>
              </thead>
              <tbody>
                {forecast.rows.map((row) => (
                  <tr key={row.key} className="border-t border-ink/[.06]">
                    <td className={`py-2 text-[12.5px] font-extrabold ${SIDE_TEXT[row.side]}`}>{row.name}</td>
                    {[row.onWin, row.onLoss].map((delta, index) => (
                      <td
                        key={index}
                        className="py-2 text-right font-mono text-[14px] font-bold"
                        style={{ color: deltaColor(delta) }}
                      >
                        {signed(delta)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="text-[11.5px] text-ghost">게스트와 빈 자리는 적어 둔 MMR과 상관없이 1200점으로 계산합니다.</div>
    </div>
  );
}
