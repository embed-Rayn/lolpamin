import {
  HEIGHT,
  SHOW_MS,
  clamp01,
  loadedCount,
  recoilOffset,
  shotAt,
  statusText,
  type Phase,
  type Scene,
} from "./cannon-stage";

// The 화창한 언덕 stage: blue sky, green hills and a circus cannon.
const BRIGHT = ["#FF4D5E", "#FF9F1C", "#FFD60A", "#2EC4B6", "#3A86FF", "#B14EFF"];
const RAINBOW = ["#FF5D6C", "#FFA94D", "#FFE066", "#69DB7C", "#4DABF7", "#B197FC"];
const GOLD = "#FFC93C";
const INK = "#2B2D6E";
const MAX_AMMO_BALLS = 12;

export interface SunnyFrame {
  poolSize: number;
  phase: Phase;
  // The playback clock, which the speed slider stretches.
  now: number;
  // Wall time for the scenery, so clouds do not race along at 4x.
  sceneryTime: number;
}

export function drawSunny(ctx: CanvasRenderingContext2D, s: Scene, f: SunnyFrame): void {
  ctx.clearRect(0, 0, s.width, HEIGHT);
  drawSky(ctx, s.width, f.sceneryTime);
  drawHills(ctx, s.width);
  drawFlag(ctx, s.width * 0.9, 330, f.sceneryTime);

  const { phase, now } = f;
  const t = phase.kind === "fire" ? clamp01((now - phase.start) / (phase.end - phase.start)) : null;
  if (t !== null) drawTrail(ctx, s, t);
  drawCannon(ctx, s, recoilOffset(phase, now));
  drawAmmo(ctx, s, loadedCount(f.poolSize, phase));
  if (t !== null) {
    drawBlast(ctx, s, t);
    drawBall(ctx, s, t, phase.kind === "fire" ? phase.winner.label : "");
  }

  drawStatus(ctx, s.width, statusText(f.poolSize, phase));
  if (phase.kind === "show") {
    drawReveal(ctx, s.width, phase.label, clamp01(1 - (phase.until - now) / SHOW_MS));
  }
}

function drawSky(ctx: CanvasRenderingContext2D, width: number, time: number): void {
  const sky = ctx.createLinearGradient(0, 0, 0, HEIGHT);
  sky.addColorStop(0, "#2F9BFF");
  sky.addColorStop(0.55, "#86D0FF");
  sky.addColorStop(1, "#E4F7FF");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, HEIGHT);

  drawSun(ctx, 74, 78, time);

  ctx.lineWidth = 9;
  ctx.globalAlpha = 0.5;
  for (const [i, color] of RAINBOW.entries()) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(width * 0.66, HEIGHT - 40, 262 - i * 9, Math.PI, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Clouds wrap around with a margin, so none ever pops in at the edge.
  for (const [i, [start, y, size]] of [
    [0.2, 74, 1],
    [0.48, 126, 0.7],
    [0.72, 58, 1.15],
    [0.95, 150, 0.8],
  ].entries()) {
    const span = width + 240;
    drawCloud(ctx, ((start * width + time * (0.006 + i * 0.002)) % span) - 120, y, size);
  }
}

function drawSun(ctx: CanvasRenderingContext2D, x: number, y: number, time: number): void {
  const halo = ctx.createRadialGradient(x, y, 10, x, y, 120);
  halo.addColorStop(0, "rgba(255,240,150,.85)");
  halo.addColorStop(1, "rgba(255,240,150,0)");
  ctx.fillStyle = halo;
  ctx.fillRect(x - 120, y - 120, 240, 240);

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(time / 9000);
  ctx.fillStyle = "#FFD60A";
  for (let i = 0; i < 12; i++) {
    ctx.rotate(Math.PI / 6);
    ctx.beginPath();
    ctx.moveTo(36, -6);
    ctx.lineTo(52, 0);
    ctx.lineTo(36, 6);
    ctx.fill();
  }
  ctx.restore();
  disc(ctx, x, y, 31, "#FFE45C");
}

function drawCloud(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  for (const [color, drop] of [["#CFE9FB", 5], ["#FFFFFF", 0]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [dx, dy, r] of [[-34, 6, 17], [-12, -6, 24], [16, -2, 21], [38, 7, 15]]) {
      const cx = x + dx * size;
      const cy = y + (dy + drop) * size;
      ctx.moveTo(cx + r * size, cy);
      ctx.arc(cx, cy, r * size, 0, Math.PI * 2);
    }
    ctx.fill();
  }
}

function drawHills(ctx: CanvasRenderingContext2D, width: number): void {
  hill(ctx, width, "#A5E887", "#7FD46B", 330, 0.2, 250, 340);
  hill(ctx, width, "#7EDC62", "#4FBE4A", 372, 0.82, 262, 330);
  for (const [at, y, size] of [[0.56, 348, 0.8], [0.62, 340, 1.05], [0.76, 320, 1], [0.97, 322, 1.2]]) {
    drawTree(ctx, width * at, y, size);
  }
  // Crests right under the cannon wheel.
  hill(ctx, width, "#5FD04A", "#2FA33C", 384, 0.26, 340, 404);

  for (let i = 0; i < 34; i++) {
    const x = (i * 0.618034 * width) % width;
    drawFlower(ctx, x, 398 + ((i * 7) % 18), BRIGHT[i % BRIGHT.length]);
  }
}

function hill(
  ctx: CanvasRenderingContext2D,
  width: number,
  top: string,
  bottom: string,
  leftY: number,
  peakX: number,
  peakY: number,
  rightY: number
): void {
  const grass = ctx.createLinearGradient(0, peakY, 0, HEIGHT);
  grass.addColorStop(0, top);
  grass.addColorStop(1, bottom);
  ctx.fillStyle = grass;
  ctx.beginPath();
  ctx.moveTo(0, leftY);
  ctx.quadraticCurveTo(width * peakX, peakY, width, rightY);
  ctx.lineTo(width, HEIGHT);
  ctx.lineTo(0, HEIGHT);
  ctx.closePath();
  ctx.fill();
}

function drawTree(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  ctx.fillStyle = "#9A5B2E";
  ctx.fillRect(x - 4 * size, y - 18 * size, 8 * size, 22 * size);
  disc(ctx, x, y - 34 * size, 21 * size, "#239B4B");
  disc(ctx, x - 5 * size, y - 39 * size, 14 * size, "#41C463");
  for (const [dx, dy] of [[-9, -30], [8, -42], [9, -26]]) {
    disc(ctx, x + dx * size, y + dy * size, 3 * size, "#FF4D5E");
  }
}

function drawFlower(ctx: CanvasRenderingContext2D, x: number, y: number, color: string): void {
  for (let i = 0; i < 5; i++) {
    const angle = (i * Math.PI * 2) / 5;
    disc(ctx, x + Math.cos(angle) * 3.2, y + Math.sin(angle) * 3.2, 2.4, color);
  }
  disc(ctx, x, y, 2, "#FFFBE0");
}

function drawFlag(ctx: CanvasRenderingContext2D, x: number, y: number, time: number): void {
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(x - 2, y - 86, 4, 86);
  disc(ctx, x, y - 88, 5, GOLD);
  ctx.fillStyle = "#FF4D5E";
  ctx.beginPath();
  ctx.moveTo(x + 2, y - 82);
  for (let i = 0; i <= 10; i++) ctx.lineTo(x + 2 + i * 4, y - 82 + i * 1.3 + wave(i, time));
  for (let i = 10; i >= 0; i--) ctx.lineTo(x + 2 + i * 4, y - 52 - i * 1.3 + wave(i, time));
  ctx.closePath();
  ctx.fill();
}

function wave(i: number, time: number): number {
  return Math.sin(time / 220 - i * 0.6) * i * 0.35;
}

function drawCannon(ctx: CanvasRenderingContext2D, s: Scene, recoil: number): void {
  const { x, y } = s.pivot;
  ctx.fillStyle = "rgba(20,80,30,.28)";
  ctx.beginPath();
  ctx.ellipse(x + 4, y + 42, 58, 9, 0, 0, Math.PI * 2);
  ctx.fill();

  // Carriage behind the barrel.
  ctx.fillStyle = "#7A3FF2";
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x - 52, y + 40);
  ctx.lineTo(x + 34, y + 40);
  ctx.lineTo(x + 14, y - 2);
  ctx.lineTo(x - 14, y - 2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(s.angle);
  ctx.translate(-recoil, 0);

  disc(ctx, -36, 0, 8, GOLD);
  const barrel = ctx.createLinearGradient(0, -25, 0, 25);
  barrel.addColorStop(0, "#FF8A93");
  barrel.addColorStop(0.35, "#FF3347");
  barrel.addColorStop(1, "#B00F3A");
  ctx.fillStyle = barrel;
  ctx.beginPath();
  ctx.moveTo(-10, -25);
  ctx.lineTo(84, -19);
  ctx.lineTo(84, 19);
  ctx.lineTo(-10, 25);
  ctx.arc(-10, 0, 25, Math.PI / 2, -Math.PI / 2);
  ctx.closePath();
  ctx.fill();

  const gold = ctx.createLinearGradient(0, -25, 0, 25);
  gold.addColorStop(0, "#FFF3B0");
  gold.addColorStop(0.45, GOLD);
  gold.addColorStop(1, "#D98A00");
  ctx.fillStyle = gold;
  for (const [bx, w, h] of [[-8, 9, 52], [36, 8, 47], [78, 15, 50]]) {
    ctx.beginPath();
    ctx.roundRect(bx, -h / 2, w, h, 4);
    ctx.fill();
  }
  star(ctx, 18, 0, 11, "#FFE95C");
  star(ctx, 61, 0, 9, "#FFFFFF");
  ctx.restore();

  drawWheel(ctx, x - 6, y + 18, 25);
}

function drawWheel(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  disc(ctx, x, y, r, "#1F6FEB");
  disc(ctx, x, y, r - 5, "#FFF7DB");
  for (let i = 0; i < 6; i++) {
    const angle = (i * Math.PI) / 3 + 0.26;
    ctx.strokeStyle = BRIGHT[i];
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(angle) * (r - 5), y + Math.sin(angle) * (r - 5));
    ctx.stroke();
  }
  disc(ctx, x, y, 7, GOLD);
}

function drawAmmo(ctx: CanvasRenderingContext2D, s: Scene, count: number): void {
  const baseX = s.pivot.x + 66;
  const baseY = HEIGHT - 32;
  for (let i = 0; i < Math.min(count, MAX_AMMO_BALLS); i++) {
    const row = Math.floor(i / 6);
    shinyBall(ctx, baseX + (i % 6) * 18 + row * 9, baseY - row * 15, 9, BRIGHT[i % BRIGHT.length]);
  }
  if (count > MAX_AMMO_BALLS) {
    ctx.textAlign = "left";
    outlined(ctx, `+${count - MAX_AMMO_BALLS}`, baseX + 122, baseY - 6, 14, "#FFFFFF", INK, 4);
  }
}

// The rainbow the ball leaves behind it.
function drawTrail(ctx: CanvasRenderingContext2D, s: Scene, t: number): void {
  const from = Math.max(0, t - 0.4);
  const steps = 14;
  ctx.lineCap = "butt";
  for (let i = 0; i < steps; i++) {
    const a = shotAt(s, from + ((t - from) * i) / steps);
    const b = shotAt(s, from + ((t - from) * (i + 1)) / steps);
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = -(b.y - a.y) / length;
    const ny = (b.x - a.x) / length;
    const band = (b.radius * 1.5) / RAINBOW.length;
    ctx.globalAlpha = (i + 1) / steps;
    ctx.lineWidth = band + 0.6;
    for (const [k, color] of RAINBOW.entries()) {
      const offset = (k - (RAINBOW.length - 1) / 2) * band;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(a.x + nx * offset, a.y + ny * offset);
      ctx.lineTo(b.x + nx * offset, b.y + ny * offset);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

function drawBlast(ctx: CanvasRenderingContext2D, s: Scene, t: number): void {
  const { x, y } = s.muzzle;
  if (t < 0.16) {
    star(ctx, x, y, 62 - t * 120, "#FF9F1C");
    star(ctx, x, y, 38 - t * 80, "#FFF3A0");
  }
  if (t >= 0.6) return;
  const spread = t / 0.6;
  ctx.globalAlpha = 0.9 * (1 - spread);
  for (let i = 0; i < 7; i++) {
    const angle = s.angle + (i - 3) * 0.42;
    const reach = 14 + spread * (44 + (i % 3) * 12);
    disc(ctx, x + Math.cos(angle) * reach, y + Math.sin(angle) * reach, 11 + spread * 13, "#FFFFFF");
  }
  ctx.globalAlpha = 1;
}

function drawBall(ctx: CanvasRenderingContext2D, s: Scene, t: number, label: string): void {
  const { x, y, radius } = shotAt(s, t);
  shinyBall(ctx, x, y, radius, "#FF4D5E");
  star(ctx, x, y, radius * 0.5, "#FFE95C");
  ctx.textAlign = "center";
  outlined(ctx, label, x, y - radius - 15, 17, "#FFFFFF", INK, 5);
}

function drawStatus(ctx: CanvasRenderingContext2D, width: number, text: string): void {
  ctx.font = "800 13px system-ui, sans-serif";
  const w = ctx.measureText(text).width + 32;
  ctx.fillStyle = "rgba(255,255,255,.92)";
  ctx.beginPath();
  ctx.roundRect((width - w) / 2, 10, w, 28, 14);
  ctx.fill();
  ctx.fillStyle = INK;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, width / 2, 24.5);
}

function drawReveal(ctx: CanvasRenderingContext2D, width: number, label: string, t: number): void {
  const x = width / 2;
  const y = HEIGHT / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, HEIGHT);
  ctx.clip();
  ctx.fillStyle = "rgba(255,248,214,.88)";
  ctx.fillRect(0, 0, width, HEIGHT);
  ctx.globalAlpha = 0.28;
  for (let i = 0; i < 18; i++) {
    const angle = (i * Math.PI) / 9 + t * 0.25;
    ctx.fillStyle = RAINBOW[i % RAINBOW.length];
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.arc(x, y, width, angle, angle + Math.PI / 18);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Confetti thrown out from the middle, falling as it goes.
  for (let i = 0; i < 70; i++) {
    const angle = i * 2.39996;
    const reach = (0.25 + ((i * 37) % 100) / 100) * width * 0.5 * Math.sqrt(t);
    ctx.save();
    ctx.translate(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach * 0.55 + t * t * 90);
    ctx.rotate(angle + t * 7);
    ctx.fillStyle = BRIGHT[i % BRIGHT.length];
    ctx.fillRect(-5, -3, 10, 6);
    ctx.restore();
  }

  ctx.textAlign = "center";
  outlined(ctx, label, x, y, 58, "#FF3347", "#FFFFFF", 14, width - 60);
  ctx.restore();
}

function outlined(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  fill: string,
  stroke: string,
  strokeWidth: number,
  maxWidth?: number
): void {
  ctx.font = `900 ${size}px system-ui, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.strokeStyle = stroke;
  ctx.lineWidth = strokeWidth;
  ctx.strokeText(text, x, y, maxWidth);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y, maxWidth);
}

function shinyBall(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  disc(ctx, x, y, r, color);
  const shade = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.05, x, y, r);
  shade.addColorStop(0, "rgba(255,255,255,.95)");
  shade.addColorStop(0.35, "rgba(255,255,255,.15)");
  shade.addColorStop(1, "rgba(60,0,60,.32)");
  ctx.fillStyle = shade;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function star(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const reach = i % 2 === 0 ? r : r * 0.45;
    ctx.lineTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
  }
  ctx.closePath();
  ctx.fill();
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}
