import type { DrawCandidate } from "@lolpamin/core";

// Timeline and geometry shared by the cannon's stage skins, so switching skins never
// moves the muzzle or the flight path.
export const HEIGHT = 420;
export const AIM_MS = 320;
export const FIRE_MS = 900;
export const SHOW_MS = 800;
export const FLASH_MS = 130;
const BALL_RADIUS = 34;

export type Phase =
  | { kind: "idle" }
  | { kind: "aim"; start: number; end: number; winner: DrawCandidate }
  | { kind: "fire"; start: number; end: number; winner: DrawCandidate }
  | { kind: "show"; until: number; label: string };

export interface Scene {
  width: number;
  muzzle: { x: number; y: number };
  pivot: { x: number; y: number };
  angle: number;
}

// The cannon sits on the left hill and fires up and to the right, so the ball
// has the whole sky to shrink into.
export function scene(width: number): Scene {
  const angle = -Math.PI / 3.4;
  const pivot = { x: width * 0.26, y: HEIGHT - 88 };
  const barrelLength = 92;
  return {
    width,
    pivot,
    angle,
    muzzle: {
      x: pivot.x + Math.cos(angle) * barrelLength,
      y: pivot.y + Math.sin(angle) * barrelLength,
    },
  };
}

// The shot follows a shallow arc to the upper right and shrinks as it goes, the
// way the reference shrinks its ball to simulate distance.
export function shotAt(s: Scene, t: number): { x: number; y: number; radius: number } {
  return {
    x: lerp(s.muzzle.x, s.width * 0.82, t),
    y: lerp(s.muzzle.y, 74, t) - Math.sin(t * Math.PI) * 46,
    radius: BALL_RADIUS * (1 - 0.62 * t),
  };
}

// The screen commits a pick only after its name has been shown, so the ball in
// flight is still in the pool until then.
export function loadedCount(poolSize: number, phase: Phase): number {
  return poolSize - (phase.kind === "fire" || phase.kind === "show" ? 1 : 0);
}

export function statusText(poolSize: number, phase: Phase): string {
  return phase.kind === "idle" ? `장전 ${poolSize}발 · 뽑기를 누르면 발사` : "발사!";
}

export function recoilOffset(phase: Phase, now: number): number {
  if (phase.kind === "aim") {
    return 10 * clamp01((now - phase.start) / (phase.end - phase.start));
  }
  if (phase.kind === "fire") {
    // Snap forward on the shot, then ease back over the first third of the flight.
    const t = clamp01((now - phase.start) / (phase.end - phase.start));
    return 10 * Math.max(0, 1 - t * 3);
  }
  return 0;
}

export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
