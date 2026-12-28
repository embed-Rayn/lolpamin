import { rankBadges, type RankBadge, type RankStatus } from "@lolpamin/core";

const TONES: Record<RankBadge["kind"], string> = {
  GAMES: "border-accent/30 bg-accent/[.12] text-accent-soft",
  PLACEMENT: "border-ink/[.09] bg-inset text-muted",
  RESTING: "border-orange/30 bg-orange/[.12] text-orange",
};

// The chips beside a member's name on /rift and /aram. Renders nothing when there are none,
// so an empty wrapper never adds height to a row.
export function RankBadges({
  status,
  playedCount,
  className,
}: {
  status: RankStatus;
  playedCount: number;
  className: string;
}) {
  const badges = rankBadges(status, playedCount);
  if (badges.length === 0) return null;
  return (
    <span className={`flex gap-1 ${className}`}>
      {badges.map((badge) => (
        <span
          key={badge.kind}
          className={`whitespace-nowrap rounded-full border px-1.5 text-[11px] font-bold leading-[1.6] ${TONES[badge.kind]}`}
        >
          {badge.label}
        </span>
      ))}
    </span>
  );
}
