import { Composite, type Body, type Engine } from "matter-js";
import {
  COURSE_HEIGHT,
  GOAL_Y,
  MARBLE_RADIUS,
  VIEW_HEIGHT,
  WIDTH_UNITS,
  leader,
  type RaceMarble,
} from "@/lib/draw/marble-course";
import { clamp, racing, statusText, type Flash, type Race } from "./marble-race";

// The 네온 핀볼 stage: a 90s space pinball table under black light. Glow is built
// from stacked translucent strokes instead of shadowBlur, which is far too slow to
// apply to every obstacle on every frame.
const HIT_MS = 380;
const DEPTH = 6;
const PALETTE = ["#22E6FF", "#FF4FD8", "#FFD83D", "#5CFF8F", "#FF8A3D"];
const LED = "#FFB02E";

export interface NeonFrame {
  engine: Engine;
  poolSize: number;
  race: Race | null;
  flash: Flash | null;
  cameraY: number;
  railWidth: number;
  now: number;
  // Obstacle body id -> when a marble last struck it.
  hits: Map<number, number>;
  // prefers-reduced-motion: lamps stay lit instead of chasing.
  still: boolean;
}

interface Point {
  x: number;
  y: number;
}

export function drawNeon(ctx: CanvasRenderingContext2D, f: NeonFrame): void {
  const fullWidth = WIDTH_UNITS + f.railWidth;
  const time = f.still ? 0 : f.now;
  ctx.clearRect(0, 0, fullWidth, VIEW_HEIGHT);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, WIDTH_UNITS, VIEW_HEIGHT);
  ctx.clip();
  drawSpace(ctx, f.cameraY, time);
  ctx.translate(0, -f.cameraY);
  drawFloorLamps(ctx, f.cameraY, time);

  for (const body of Composite.allBodies(f.engine.world)) {
    if (body.label === "marble") continue;
    if (body.bounds.max.y < f.cameraY - 40 || body.bounds.min.y > f.cameraY + VIEW_HEIGHT + 40) continue;
    const struck = f.hits.get(body.id);
    const hit = struck === undefined ? 0 : clamp(1 - (f.now - struck) / HIT_MS, 0, 1);
    drawObstacle(ctx, body, hit);
  }
  drawWalls(ctx, f.cameraY);
  drawGoal(ctx, time);
  if (f.race) drawMarbles(ctx, f.race, f.cameraY);
  ctx.restore();

  drawRail(ctx, f.race, f.railWidth);
  drawLedPanel(ctx, statusText(f.race, f.poolSize));
  if (f.flash) drawFlash(ctx, f.flash, fullWidth, time);
}

function drawSpace(ctx: CanvasRenderingContext2D, cameraY: number, time: number): void {
  // The sky changes colour on the way down, so the drop reads as progress.
  const sky = ctx.createLinearGradient(0, -cameraY, 0, COURSE_HEIGHT - cameraY);
  sky.addColorStop(0, "#2A1FA8");
  sky.addColorStop(0.25, "#6A1FB8");
  sky.addColorStop(0.5, "#A81F8E");
  sky.addColorStop(0.75, "#3B2BC4");
  sky.addColorStop(1, "#0B6FB8");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, WIDTH_UNITS, VIEW_HEIGHT);

  // Background layers scroll slower than the table, which is what gives it depth.
  const clouds = ["80,170,255", "255,90,210", "120,255,220", "255,150,90"];
  for (let i = 0; i < 8; i++) {
    const y = i * 230 + 90 - cameraY * 0.55;
    if (y < -200 || y > VIEW_HEIGHT + 200) continue;
    glow(ctx, i % 2 === 0 ? 70 : 330, y, 190, clouds[i % clouds.length], 0.34);
  }
  drawPlanet(ctx, 322, 300 - cameraY * 0.4, 46, "#FFD98A", "#E0457B");
  drawPlanet(ctx, 78, 800 - cameraY * 0.4, 58, "#9CF6FF", "#4A3BE0");
  drawPlanet(ctx, 310, 1250 - cameraY * 0.4, 40, "#C9FFB0", "#0E9C8A");

  ctx.fillStyle = "#FFFFFF";
  for (let i = 0; i < 90; i++) {
    const x = (i * 137.5) % WIDTH_UNITS;
    const y = (((i * 71.3 - cameraY * 0.3) % VIEW_HEIGHT) + VIEW_HEIGHT) % VIEW_HEIGHT;
    ctx.globalAlpha = 0.35 + 0.3 * Math.sin(time / 600 + i);
    const size = i % 7 === 0 ? 2.2 : 1.2;
    ctx.fillRect(x, y, size, size);
  }
  ctx.globalAlpha = 1;
}

function drawPlanet(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  light: string,
  dark: string
): void {
  if (y < -r * 2 || y > VIEW_HEIGHT + r * 2) return;
  ctx.save();
  ctx.globalAlpha = 0.6;
  const ball = ctx.createRadialGradient(x - r * 0.4, y - r * 0.45, r * 0.1, x, y, r);
  ball.addColorStop(0, light);
  ball.addColorStop(1, dark);
  ctx.fillStyle = ball;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = light;
  ctx.lineWidth = 4;
  ctx.beginPath();
  // The front half of the ring only — the back half is hidden behind the planet.
  ctx.ellipse(x, y, r * 1.6, r * 0.38, -0.35, -0.15, Math.PI + 0.15);
  ctx.stroke();
  ctx.restore();
}

// Arrow inserts under the glass, lit in a chase toward the goal. They sit in the
// gaps between obstacle sections.
function drawFloorLamps(ctx: CanvasRenderingContext2D, cameraY: number, time: number): void {
  for (const [group, top] of [660, 905, 1275, 1755, 2165].entries()) {
    if (top > cameraY + VIEW_HEIGHT || top + 70 < cameraY) continue;
    for (let i = 0; i < 3; i++) {
      const lit = time === 0 || Math.floor(time / 170) % 4 === i;
      const y = top + i * 18;
      ctx.beginPath();
      ctx.moveTo(WIDTH_UNITS / 2 - 20, y);
      ctx.lineTo(WIDTH_UNITS / 2, y + 12);
      ctx.lineTo(WIDTH_UNITS / 2 + 20, y);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.globalAlpha = lit ? 0.85 : 0.22;
      ctx.strokeStyle = PALETTE[group % PALETTE.length];
      ctx.lineWidth = 5;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

function drawObstacle(ctx: CanvasRenderingContext2D, body: Body, hit: number): void {
  const { x, y } = body.position;
  if (body.label === "bumper") {
    drawBumper(ctx, x, y, body.circleRadius ?? 16, hit);
    return;
  }
  const color = PALETTE[Math.floor(y / 45) % PALETTE.length];
  if (body.circleRadius) {
    drawPeg(ctx, x, y, body.circleRadius, color, hit);
    return;
  }
  const bars = body.parts.length > 1 ? body.parts.slice(1) : body.parts;
  // Shadows first: the crossed bars of one spinner must not shade each other.
  for (const bar of bars) drawTubeShadow(ctx, bar);
  for (const bar of bars) drawTube(ctx, bar, color, hit);
  if (bars.length > 1) drawPeg(ctx, x, y, 11, "#FFFFFF", hit);
}

// A bar's four vertices reduced to a centre line and a thickness, inset so round
// caps end exactly where the physical bar does.
function centreLine(bar: Body): { from: Point; to: Point; thickness: number } {
  const [a, b, c, d] = bar.vertices;
  const ab = Math.hypot(b.x - a.x, b.y - a.y);
  const bc = Math.hypot(c.x - b.x, c.y - b.y);
  const [from, to] = ab >= bc ? [mid(a, d), mid(b, c)] : [mid(a, b), mid(d, c)];
  const thickness = Math.min(ab, bc);
  const inset = thickness / 2 / Math.max(ab, bc);
  return {
    from: { x: from.x + (to.x - from.x) * inset, y: from.y + (to.y - from.y) * inset },
    to: { x: to.x - (to.x - from.x) * inset, y: to.y - (to.y - from.y) * inset },
    thickness,
  };
}

function drawTubeShadow(ctx: CanvasRenderingContext2D, bar: Body): void {
  const { from, to, thickness } = centreLine(bar);
  line(ctx, { x: from.x, y: from.y + DEPTH }, { x: to.x, y: to.y + DEPTH }, thickness, "#14083F", 0.7);
}

function drawTube(ctx: CanvasRenderingContext2D, bar: Body, color: string, hit: number): void {
  const { from, to, thickness } = centreLine(bar);
  line(ctx, from, to, thickness + 16 + hit * 8, color, 0.14 + hit * 0.16);
  line(ctx, from, to, thickness + 7, color, 0.28 + hit * 0.25);
  line(ctx, from, to, thickness, color, 1);
  // The hot core sits above centre, as if lit from the top of the table.
  const lift = thickness * 0.14;
  line(
    ctx,
    { x: from.x, y: from.y - lift },
    { x: to.x, y: to.y - lift },
    thickness * 0.34,
    "#FFFFFF",
    0.85
  );
}

function drawPeg(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
  hit: number
): void {
  disc(ctx, x, y + DEPTH * 0.7, r, "#14083F", 0.65);
  disc(ctx, x, y, r + 8 + hit * 8, color, 0.16 + hit * 0.25);
  disc(ctx, x, y, r + 3.5, color, 0.32 + hit * 0.3);
  disc(ctx, x, y, r, color, 1);
  disc(ctx, x - r * 0.25, y - r * 0.3, r * 0.45, "#FFFFFF", 0.95);
}

// A mushroom bumper: chrome skirt, lit ring, domed cap. A strike lights the whole
// thing and throws a ring outward.
function drawBumper(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, hit: number): void {
  glow(ctx, x, y, r * (2.1 + hit * 0.9), "255,70,120", 0.5 + hit * 0.45);
  disc(ctx, x, y + DEPTH + 2, r, "#14083F", 0.7);

  const chrome = ctx.createLinearGradient(x, y - r, x, y + r);
  chrome.addColorStop(0, "#FFFFFF");
  chrome.addColorStop(0.45, "#8FA2D8");
  chrome.addColorStop(0.55, "#4A5590");
  chrome.addColorStop(1, "#E8EEFF");
  ctx.fillStyle = chrome;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();

  disc(ctx, x, y, r * 0.84, hit > 0 ? "#FFFFFF" : "#FFE14D", 1);
  const capY = y - r * 0.08;
  const cap = ctx.createRadialGradient(x - r * 0.25, capY - r * 0.3, r * 0.05, x, capY, r * 0.7);
  cap.addColorStop(0, "#FFD0DC");
  cap.addColorStop(0.35, hit > 0 ? "#FF7A9C" : "#FF3B6B");
  cap.addColorStop(1, hit > 0 ? "#FF3B6B" : "#B3104A");
  ctx.fillStyle = cap;
  ctx.beginPath();
  ctx.arc(x, capY, r * 0.68, 0, Math.PI * 2);
  ctx.fill();
  drawStar(ctx, x, capY, r * 0.36);

  if (hit > 0) {
    ctx.globalAlpha = hit;
    ctx.strokeStyle = "#FFF3A0";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, r + (1 - hit) * 30, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

function drawStar(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.fillStyle = "#FFF3A0";
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const reach = i % 2 === 0 ? r : r * 0.45;
    ctx.lineTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
  }
  ctx.closePath();
  ctx.fill();
}

function drawWalls(ctx: CanvasRenderingContext2D, cameraY: number): void {
  for (const x of [0, WIDTH_UNITS]) {
    const top = { x, y: cameraY - 10 };
    const bottom = { x, y: cameraY + VIEW_HEIGHT + 10 };
    line(ctx, top, bottom, 18, "#22E6FF", 0.16);
    line(ctx, top, bottom, 9, "#22E6FF", 0.4);
    line(ctx, top, bottom, 4, "#D8FBFF", 1);
  }
}

function drawGoal(ctx: CanvasRenderingContext2D, time: number): void {
  const pulse = 0.5 + 0.5 * Math.sin(time / 260);
  const from = { x: 0, y: GOAL_Y };
  const to = { x: WIDTH_UNITS, y: GOAL_Y };
  line(ctx, from, to, 26, "#FFD83D", 0.14 + pulse * 0.12);
  line(ctx, from, to, 12, "#FFD83D", 0.4);
  line(ctx, from, to, 4, "#FFFFFF", 1);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "900 20px system-ui, sans-serif";
  ctx.fillStyle = "#FFF3A0";
  ctx.fillText("★ G O A L ★", WIDTH_UNITS / 2, GOAL_Y + 21);
}

function drawMarbles(ctx: CanvasRenderingContext2D, race: Race, cameraY: number): void {
  const front = leader(racing(race));
  const visible = race.marbles.filter((m) => {
    const y = m.body.position.y;
    return y >= cameraY - 30 && y <= cameraY + VIEW_HEIGHT + 30;
  });
  const hues = marbleHues(race);
  for (const marble of visible) {
    drawMarble(ctx, marble, hues.get(marble.id) ?? 0, marble.id === front?.id);
  }

  // Names after every ball, so a pack never buries them.
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  for (const marble of visible) {
    const isLeader = marble.id === front?.id;
    const { x, y } = marble.body.position;
    ctx.font = `800 ${isLeader ? 11.5 : 10}px system-ui, sans-serif`;
    ctx.strokeStyle = "rgba(20,8,63,.9)";
    ctx.lineWidth = 3.5;
    ctx.strokeText(marble.label, x, y - MARBLE_RADIUS - 8);
    ctx.fillStyle = isLeader ? "#FFE14D" : "#FFFFFF";
    ctx.fillText(marble.label, x, y - MARBLE_RADIUS - 8);
  }
}

// Golden-angle steps keep neighbours in the line-up far apart in colour; hashing the
// id gives number draws ("1".."10") almost the same hue.
function marbleHues(race: Race): Map<string, number> {
  return new Map(race.marbles.map((m, i) => [m.id, (i * 137.5) % 360]));
}

function drawMarble(
  ctx: CanvasRenderingContext2D,
  marble: RaceMarble,
  hue: number,
  isLeader: boolean
): void {
  const { x, y } = marble.body.position;
  const { x: vx, y: vy } = marble.body.velocity;
  const r = MARBLE_RADIUS;
  const bright = `hsl(${hue} 100% 65%)`;

  line(ctx, { x: x - vx * 5, y: y - vy * 5 }, { x, y }, r * 1.1, bright, 0.28);
  line(ctx, { x: x - vx * 2.5, y: y - vy * 2.5 }, { x, y }, r * 1.6, bright, 0.3);
  disc(ctx, x + 2, y + DEPTH, r, "#14083F", 0.5);
  disc(ctx, x, y, r + 6, bright, 0.3);

  // Polished steel tinted with the member's colour.
  const steel = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.08, x, y, r);
  steel.addColorStop(0, "#FFFFFF");
  steel.addColorStop(0.3, `hsl(${hue} 100% 80%)`);
  steel.addColorStop(0.75, `hsl(${hue} 90% 52%)`);
  steel.addColorStop(1, `hsl(${hue} 90% 30%)`);
  ctx.fillStyle = steel;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();

  if (isLeader) {
    ctx.strokeStyle = "#FFE14D";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(x, y, r + 3, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function drawRail(ctx: CanvasRenderingContext2D, race: Race | null, railWidth: number): void {
  const x = WIDTH_UNITS + railWidth / 2;
  const top = 44;
  const bottom = VIEW_HEIGHT - 18;
  ctx.fillStyle = "#241270";
  ctx.fillRect(WIDTH_UNITS, 0, railWidth, VIEW_HEIGHT);
  line(ctx, { x, y: top }, { x, y: bottom }, 10, "#FF4FD8", 0.25);
  line(ctx, { x, y: top }, { x, y: bottom }, 4, "#FF9BE9", 0.9);
  line(ctx, { x: x - 7, y: bottom }, { x: x + 7, y: bottom }, 4, "#FFE14D", 1);
  if (!race) return;
  const hues = marbleHues(race);
  for (const marble of race.marbles) {
    const t = clamp(marble.body.position.y / GOAL_Y, 0, 1);
    const y = top + (bottom - top) * t;
    disc(ctx, x, y, 6.5, "#FFFFFF", 0.9);
    disc(ctx, x, y, 4.8, `hsl(${hues.get(marble.id) ?? 0} 100% 50%)`, 1);
  }
}

// The orange dot-matrix readout every table of that era had.
function drawLedPanel(ctx: CanvasRenderingContext2D, text: string): void {
  const x = 50;
  const width = WIDTH_UNITS - 100;
  ctx.beginPath();
  ctx.roundRect(x, 8, width, 28, 8);
  ctx.fillStyle = "rgba(34,12,20,.92)";
  ctx.fill();
  ctx.strokeStyle = LED;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "800 13px ui-monospace, monospace";
  ctx.shadowColor = LED;
  ctx.shadowBlur = 10;
  ctx.fillStyle = "#FFC966";
  ctx.fillText(text, WIDTH_UNITS / 2, 22.5, width - 16);
  ctx.shadowBlur = 0;
}

function drawFlash(ctx: CanvasRenderingContext2D, flash: Flash, width: number, time: number): void {
  const x = width / 2;
  const y = VIEW_HEIGHT / 2;
  ctx.save();
  if (flash.dim) {
    ctx.fillStyle = "rgba(42,15,120,.86)";
    ctx.fillRect(0, 0, width, VIEW_HEIGHT);
    ctx.beginPath();
    ctx.rect(0, 0, width, VIEW_HEIGHT);
    ctx.clip();
    for (let i = 0; i < 16; i++) {
      const angle = (i * Math.PI) / 8 + time / 1800;
      ctx.globalAlpha = 0.3;
      ctx.fillStyle = PALETTE[i % PALETTE.length];
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, 520, angle, angle + Math.PI / 16);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.font = `900 ${flash.dim ? 46 : 28}px system-ui, sans-serif`;
  ctx.strokeStyle = "#5A0FA8";
  ctx.lineWidth = flash.dim ? 12 : 8;
  ctx.strokeText(flash.label, x, y, width - 40);
  ctx.shadowColor = "#FF4FD8";
  ctx.shadowBlur = 28;
  ctx.fillStyle = "#FFF3A0";
  ctx.fillText(flash.label, x, y, width - 40);
  ctx.restore();
}

function glow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  rgb: string,
  alpha: number
): void {
  const light = ctx.createRadialGradient(x, y, 0, x, y, r);
  light.addColorStop(0, `rgba(${rgb},${alpha})`);
  light.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = light;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

function line(
  ctx: CanvasRenderingContext2D,
  from: Point,
  to: Point,
  width: number,
  color: string,
  alpha: number
): void {
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function disc(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
  alpha: number
): void {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}

function mid(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
