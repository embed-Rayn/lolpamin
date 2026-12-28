import type { DrawCandidate } from "@lolpamin/core";
import { GOAL_Y, leader, type RaceMarble } from "@/lib/draw/marble-course";

// What the race hands its renderers. Both stage skins draw from this and nothing
// else, so a skin can never influence who wins.
export interface Race {
  marbles: RaceMarble[];
  elapsed: number;
  // "first" ends at the first crossing; "all" records every crossing and ends
  // once the field is home (or the time cap ranks the stragglers).
  until: "first" | "all";
  finished: string[];
  onFinish?: (order: DrawCandidate[]) => void;
  resolve: (order: DrawCandidate[]) => void;
}

export interface Flash {
  until: number;
  label: string;
  dim: boolean;
}

// The marbles still on the course — in an "all" race the ones already home sit
// below the goal and must not count as the leader.
export function racing(race: Race): RaceMarble[] {
  if (race.until === "first") return race.marbles;
  const done = new Set(race.finished);
  return race.marbles.filter((m) => !done.has(m.id));
}

export function statusText(race: Race | null, poolSize: number): string {
  if (!race) return `대기 중 ${poolSize}명 · 뽑기를 누르면 출발`;
  const front = leader(racing(race));
  const progress = front ? Math.round((front.body.position.y / GOAL_Y) * 100) : 0;
  const home = race.until === "all" ? ` · 통과 ${race.finished.length}/${race.marbles.length}` : "";
  return `선두 ${front?.label ?? "-"} · ${clamp(progress, 0, 100)}%${home}`;
}

export function hueOf(id: string): number {
  let hash = 7;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
