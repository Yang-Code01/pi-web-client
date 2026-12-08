import {
  BILLIARDS_HALF_LENGTH as HL,
  BILLIARDS_HALF_WIDTH as HW,
  BILLIARDS_POCKETS,
  BILLIARDS_TABLE,
} from "../../../peer/src/game/billiards/table.ts";

/**
 * 中八的桌面美术（#940 渲染层）：房间、木框、台呢、库边、袋口、菱形点。
 *
 * 这里的色值是「画面」不是「界面材质」，与 `billiards-canvas.ts` 一起登记在
 * `docs/DECISIONS.md` D546；投影由画布传入，模块本身不碰相机与状态。
 */

export interface TableProjector {
  /** 世界坐标（毫米，z=0 是台呢）→ 屏幕坐标。 */
  P(x: number, y: number, z: number): { x: number; y: number; z: number };
  /** 世界长度 → 屏幕像素（按深度缩放）。 */
  ballR(worldR: number, depth: number): number;
  readonly cssW: number;
  readonly cssH: number;
}

interface ScreenPoint {
  x: number;
  y: number;
}
interface WorldPoint {
  x: number;
  y: number;
  z: number;
}

const TAU = Math.PI * 2;
const OUT_X = HL + BILLIARDS_TABLE.rail;
const OUT_Y = HW + BILLIARDS_TABLE.rail;
const TOP = BILLIARDS_TABLE.railHeight;
const NOSE = 46;
const CUSH = TOP - 2;

function path(ctx: CanvasRenderingContext2D, pts: ScreenPoint[]): void {
  const first = pts[0];
  if (!first) return;
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
}

function fill(ctx: CanvasRenderingContext2D, pts: ScreenPoint[], style: string | CanvasGradient): void {
  path(ctx, pts);
  ctx.fillStyle = style;
  ctx.fill();
}

function rect(pr: TableProjector, x0: number, y0: number, x1: number, y1: number, z: number): WorldPoint[] {
  return [pr.P(x0, y0, z), pr.P(x1, y0, z), pr.P(x1, y1, z), pr.P(x0, y1, z)];
}

function ring(pr: TableProjector, cx: number, cy: number, r: number, z: number, seg = 44): WorldPoint[] {
  const out: WorldPoint[] = [];
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * TAU;
    out.push(pr.P(cx + Math.cos(a) * r, cy + Math.sin(a) * r, z));
  }
  return out;
}

function bounds(pts: ScreenPoint[]): { x: number; y: number; w: number; h: number; cx: number; cy: number } {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const w = Math.max(...xs) - x;
  const h = Math.max(...ys) - y;
  return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
}

function gradY(
  ctx: CanvasRenderingContext2D,
  pr: TableProjector,
  y0: number,
  y1: number,
  z: number,
  from: string,
  to: string,
): CanvasGradient {
  const a = pr.P(0, y0, z);
  const b = pr.P(0, y1, z);
  const g = ctx.createLinearGradient(0, a.y, 0, b.y);
  g.addColorStop(0, from);
  g.addColorStop(1, to);
  return g;
}

function wall(
  ctx: CanvasRenderingContext2D,
  pr: TableProjector,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z0: number,
  z1: number,
  top: string,
  bottom: string,
): void {
  const a = pr.P(x0, y0, z0);
  const b = pr.P(x1, y1, z0);
  const c = pr.P(x1, y1, z1);
  const d = pr.P(x0, y0, z1);
  const g = ctx.createLinearGradient(0, d.y, 0, a.y);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  fill(ctx, [a, b, c, d], g);
}

/** 房间：暗下来的墙面、桌心上方的一团暖光、地面。 */
export function drawBilliardsRoom(ctx: CanvasRenderingContext2D, pr: TableProjector): void {
  const w = pr.cssW;
  const h = pr.cssH;
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, "#1a2328");
  bg.addColorStop(0.42, "#10171b");
  bg.addColorStop(1, "#070a0b");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // 后面的墙与墙脚：只在台面上方露出一条，给房间一点纵深。
  const seam = h * 0.105;
  const wallG = ctx.createLinearGradient(0, 0, 0, seam);
  wallG.addColorStop(0, "#1c2624");
  wallG.addColorStop(0.7, "#141c1b");
  wallG.addColorStop(1, "#0d1212");
  ctx.fillStyle = wallG;
  ctx.fillRect(0, 0, w, seam);
  ctx.fillStyle = "rgba(0,0,0,.42)";
  ctx.fillRect(0, seam - 1.5, w, 1.5);
  ctx.fillStyle = "rgba(255,232,192,.05)";
  ctx.fillRect(0, seam, w, 1);
  for (const fx of [0.26, 0.74]) {
    const lamp = ctx.createRadialGradient(w * fx, h * 0.01, 0, w * fx, h * 0.01, w * 0.2);
    lamp.addColorStop(0, "rgba(255,226,170,.10)");
    lamp.addColorStop(0.55, "rgba(255,214,150,.035)");
    lamp.addColorStop(1, "rgba(255,214,150,0)");
    ctx.fillStyle = lamp;
    ctx.fillRect(0, 0, w, seam + 2);
  }

  const halo = ctx.createRadialGradient(w * 0.5, h * 0.34, 0, w * 0.5, h * 0.4, Math.max(w, h) * 0.72);
  halo.addColorStop(0, "rgba(255,236,204,.10)");
  halo.addColorStop(0.42, "rgba(150,170,158,.045)");
  halo.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, h);

  // 两侧墙脚：把画布边缘压暗，视线才会落在台面上。
  const left = ctx.createLinearGradient(0, 0, w * 0.16, 0);
  left.addColorStop(0, "rgba(0,0,0,.5)");
  left.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = left;
  ctx.fillRect(0, 0, w * 0.16, h);
  const right = ctx.createLinearGradient(w, 0, w * 0.84, 0);
  right.addColorStop(0, "rgba(0,0,0,.5)");
  right.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = right;
  ctx.fillRect(w * 0.84, 0, w * 0.16, h);
}

/** 桌面 + 球台。 */
export function drawBilliardsTable(ctx: CanvasRenderingContext2D, pr: TableProjector): void {
  drawShadow(ctx, pr);
  drawApron(ctx, pr);
  drawCloth(ctx, pr);
  drawCushions(ctx, pr);
  drawRails(ctx, pr);
  drawDetails(ctx, pr);
}

/** 桌脚在地面上的影子：两层，外面松、里面实，别用 filter（每帧都画）。 */
function drawShadow(ctx: CanvasRenderingContext2D, pr: TableProjector): void {
  const outer = rect(pr, -OUT_X - 8, -OUT_Y, OUT_X + 8, OUT_Y, 0);
  const b = bounds(outer);
  ctx.save();
  ctx.translate(b.cx, b.cy + b.h * 0.09);
  ctx.scale(1, 0.3);
  const g = ctx.createRadialGradient(0, 0, Math.min(b.w, b.h) * 0.1, 0, 0, b.w * 0.56);
  g.addColorStop(0, "rgba(0,0,0,.6)");
  g.addColorStop(0.62, "rgba(0,0,0,.32)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, b.w * 0.56, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** 桌子侧面的木墙：近端最亮，远端被台面挡住只留一条暗边。 */
function drawApron(ctx: CanvasRenderingContext2D, pr: TableProjector): void {
  wall(ctx, pr, -OUT_X, -OUT_Y, OUT_X, -OUT_Y, 0, TOP, "#3a2416", "#20140c");
  wall(ctx, pr, -OUT_X, -OUT_Y, -OUT_X, OUT_Y, 0, TOP, "#4c2f1c", "#26170d");
  wall(ctx, pr, OUT_X, -OUT_Y, OUT_X, OUT_Y, 0, TOP, "#4c2f1c", "#26170d");
  wall(ctx, pr, -OUT_X, OUT_Y, OUT_X, OUT_Y, 0, TOP, "#8a5a36", "#3a2313");

  // 近端木墙下沿的一道深色收口，让桌面有厚度。
  const a = pr.P(-OUT_X, OUT_Y, 0);
  const b = pr.P(OUT_X, OUT_Y, 0);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.strokeStyle = "rgba(0,0,0,.5)";
  ctx.lineWidth = 1.4;
  ctx.stroke();
}

/** 台呢：径向底色 + 两盏顶灯的照明 + 织纹 + 库边下的软阴影。 */
function drawCloth(ctx: CanvasRenderingContext2D, pr: TableProjector): void {
  const inner = rect(pr, -HL, -HW, HL, HW, 2);
  const b = bounds(inner);
  const cloth = ctx.createRadialGradient(
    b.cx - b.w * 0.04,
    b.cy - b.h * 0.08,
    0,
    b.cx,
    b.cy + b.h * 0.06,
    Math.max(b.w, b.h) * 0.72,
  );
  cloth.addColorStop(0, "#23664f");
  cloth.addColorStop(0.5, "#174a39");
  cloth.addColorStop(1, "#061f18");
  fill(ctx, inner, cloth);

  // 顶灯：两团暖光落在长轴 1/3 与 2/3 处，中间再压一层冷一点的反射。
  ctx.save();
  path(ctx, inner);
  ctx.clip();
  for (const cx of [-HL * 0.36, HL * 0.36]) {
    const c = pr.P(cx, 0, 2);
    const g = ctx.createRadialGradient(c.x, c.y - b.h * 0.08, 0, c.x, c.y, b.w * 0.3);
    g.addColorStop(0, "rgba(255,247,224,.20)");
    g.addColorStop(0.55, "rgba(235,255,240,.06)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(b.x, b.y, b.w, b.h);
  }
  const sheen = ctx.createLinearGradient(b.x, b.y, b.x, b.y + b.h);
  sheen.addColorStop(0, "rgba(255,255,255,.05)");
  sheen.addColorStop(0.4, "rgba(255,255,255,0)");
  sheen.addColorStop(1, "rgba(0,0,0,.20)");
  ctx.fillStyle = sheen;
  ctx.fillRect(b.x, b.y, b.w, b.h);
  ctx.restore();

  const vignette = ctx.createRadialGradient(b.cx, b.cy, b.w * 0.28, b.cx, b.cy, b.w * 0.62);
  vignette.addColorStop(0, "rgba(0,0,0,0)");
  vignette.addColorStop(0.75, "rgba(0,0,0,.12)");
  vignette.addColorStop(1, "rgba(0,0,0,.34)");
  ctx.save();
  path(ctx, inner);
  ctx.fillStyle = vignette;
  ctx.fill();
  ctx.restore();

  const weave = clothWeave(ctx);
  if (weave) {
    ctx.save();
    ctx.globalAlpha = 0.55;
    path(ctx, inner);
    ctx.fillStyle = weave;
    ctx.fill();
    ctx.restore();
  }

  // 库边压在台呢上的阴影：一条实的、一条松的。
  const shade = "rgba(0,0,0,.22)";
  const soft = "rgba(0,0,0,.08)";
  fill(ctx, rect(pr, -HL, -HW, HL, -HW + 12, 2), shade);
  fill(ctx, rect(pr, -HL, HW - 12, HL, HW, 2), shade);
  fill(ctx, rect(pr, -HL, -HW, -HL + 12, HW, 2), shade);
  fill(ctx, rect(pr, HL - 12, -HW, HL, HW, 2), shade);
  fill(ctx, rect(pr, -HL, -HW + 12, HL, -HW + 44, 2), soft);
  fill(ctx, rect(pr, -HL, HW - 44, HL, HW - 12, 2), soft);
  fill(ctx, rect(pr, -HL + 12, -HW, -HL + 44, HW, 2), soft);
  fill(ctx, rect(pr, HL - 44, -HW, HL - 12, HW, 2), soft);
}

/** 库边：四面朝台心的绿色墙 + 顶上 46mm 的布面 + 库鼻高光。 */
function drawCushions(ctx: CanvasRenderingContext2D, pr: TableProjector): void {
  // 库边压在台呢上的影子：从库鼻往台心 30mm，越往里越淡。
  const band = (x0: number, y0: number, x1: number, y1: number): void => {
    const a = pr.P(x0, y0, 2.2);
    const b = pr.P(x1, y1, 2.2);
    const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    g.addColorStop(0, "rgba(0,0,0,.44)");
    g.addColorStop(0.45, "rgba(0,0,0,.18)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    fill(ctx, rect(pr, Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1), 2.2), g);
  };
  band(-HL, -HW, HL, -HW + 30);
  band(-HL, HW, HL, HW - 30);
  band(-HL, -HW, -HL + 30, HW);
  band(HL, -HW, HL - 30, HW);

  wall(ctx, pr, -HL, -HW, HL, -HW, 2, CUSH, "#1f6048", "#0a2f24");
  wall(ctx, pr, -HL, -HW, -HL, HW, 2, CUSH, "#1b5943", "#092d21");
  wall(ctx, pr, HL, -HW, HL, HW, 2, CUSH, "#1b5943", "#092d21");
  wall(ctx, pr, -HL, HW, HL, HW, 2, CUSH, "#174f3b", "#08271d");

  const top = gradY(ctx, pr, -HW - NOSE, HW + NOSE, CUSH, "#236b50", "#164b39");
  fill(ctx, rect(pr, -HL, -HW - NOSE, HL, -HW, CUSH), top);
  fill(ctx, rect(pr, -HL, HW, HL, HW + NOSE, CUSH), top);
  fill(ctx, rect(pr, -HL - NOSE, -HW, -HL, HW, CUSH), top);
  fill(ctx, rect(pr, HL, -HW, HL + NOSE, HW, CUSH), top);

  // 库鼻（球撞上去的那条棱）和它下面的一线反光。
  ctx.save();
  path(ctx, rect(pr, -HL, -HW, HL, HW, CUSH));
  ctx.strokeStyle = "rgba(196,245,218,.12)";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  ctx.strokeStyle = "rgba(0,0,0,.42)";
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.restore();
}

/** 木框：四条带 + 木纹 + 内沿金线与外沿高光。 */
function drawRails(ctx: CanvasRenderingContext2D, pr: TableProjector): void {
  const far = gradY(ctx, pr, -OUT_Y, -HW - NOSE, TOP, "#6b472b", "#54371f");
  const near = gradY(ctx, pr, HW + NOSE, OUT_Y, TOP, "#946039", "#6b4527");
  const left = gradY(ctx, pr, -HW - NOSE, HW + NOSE, TOP, "#63412a", "#4d321e");
  const right = gradY(ctx, pr, -HW - NOSE, HW + NOSE, TOP, "#63412a", "#4d321e");
  fill(ctx, rect(pr, -OUT_X, -OUT_Y, OUT_X, -HW - NOSE, TOP), far);
  fill(ctx, rect(pr, -OUT_X, HW + NOSE, OUT_X, OUT_Y, TOP), near);
  fill(ctx, rect(pr, -OUT_X, -HW - NOSE, -HL - NOSE, HW + NOSE, TOP), left);
  fill(ctx, rect(pr, HL + NOSE, -HW - NOSE, OUT_X, HW + NOSE, TOP), right);

  drawGrain(ctx, pr);

  // 木框清漆反光：沿长库一条很宽的柔光，短库不画，免得四条边都发亮。
  for (const y of [-HW - NOSE - 26, HW + NOSE + 26]) {
    const g = ctx.createLinearGradient(0, pr.P(0, y - 18, TOP).y, 0, pr.P(0, y + 18, TOP).y);
    g.addColorStop(0, "rgba(255,238,208,0)");
    g.addColorStop(0.5, "rgba(255,238,208,.10)");
    g.addColorStop(1, "rgba(255,238,208,0)");
    fill(ctx, rect(pr, -OUT_X, y - 18, OUT_X, y + 18, TOP), g);
  }

  // 木框内沿：一条暗缝 + 一条金线；外沿一细道高光。
  ctx.save();
  path(ctx, rect(pr, -HL - NOSE - 2, -HW - NOSE - 2, HL + NOSE + 2, HW + NOSE + 2, TOP));
  ctx.strokeStyle = "rgba(214,176,108,.30)";
  ctx.lineWidth = 1.1;
  ctx.stroke();

  path(ctx, rect(pr, -OUT_X, -OUT_Y, OUT_X, OUT_Y, TOP));
  ctx.strokeStyle = "rgba(255,226,184,.22)";
  ctx.lineWidth = 1.2;
  ctx.stroke();

  path(ctx, rect(pr, -HL - NOSE, -HW - NOSE, HL + NOSE, HW + NOSE, TOP));
  ctx.strokeStyle = "rgba(0,0,0,.38)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

/** 木纹：只画在四条木框里，长库横着、短库竖着，带一点弧度。 */
function drawGrain(ctx: CanvasRenderingContext2D, pr: TableProjector): void {
  ctx.save();
  ctx.beginPath();
  const outer = rect(pr, -OUT_X, -OUT_Y, OUT_X, OUT_Y, TOP);
  const inner = rect(pr, -HL - NOSE, -HW - NOSE, HL + NOSE, HW + NOSE, TOP);
  const o0 = outer[0];
  ctx.moveTo(o0.x, o0.y);
  for (let i = 1; i < outer.length; i++) ctx.lineTo(outer[i].x, outer[i].y);
  ctx.closePath();
  const i0 = inner[0];
  ctx.moveTo(i0.x, i0.y);
  for (let i = 1; i < inner.length; i++) ctx.lineTo(inner[i].x, inner[i].y);
  ctx.closePath();
  ctx.clip("evenodd");

  // 四条木框各自顺着长边走木纹；别再用「扫全宽再跳过台呢」那种写法，
  // 那样短库一条都画不到，长库也只剩四五条，看上去就是一块平木板。
  const alongX = (y0: number, y1: number, count: number): void => {
    for (let i = 0; i < count; i++) {
      const y = y0 + ((i + 0.5) / count) * (y1 - y0);
      const wobble = Math.sin(i * 2.3 + y0 * 0.01) * 3.2;
      const a = pr.P(-OUT_X, y, TOP);
      const c = pr.P(0, y + wobble, TOP);
      const b = pr.P(OUT_X, y, TOP);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(c.x, c.y, b.x, b.y);
      ctx.strokeStyle = i % 3 === 0 ? "rgba(28,14,6,.3)" : "rgba(28,14,6,.16)";
      ctx.lineWidth = i % 4 === 0 ? 2.2 : 1.1;
      ctx.stroke();
    }
  };
  const alongY = (x0: number, x1: number, count: number): void => {
    for (let i = 0; i < count; i++) {
      const x = x0 + ((i + 0.5) / count) * (x1 - x0);
      const wobble = Math.sin(i * 1.9 + x0 * 0.01) * 2.6;
      const a = pr.P(x, -OUT_Y, TOP);
      const c = pr.P(x + wobble, 0, TOP);
      const b = pr.P(x, OUT_Y, TOP);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(c.x, c.y, b.x, b.y);
      ctx.strokeStyle = i % 3 === 0 ? "rgba(28,14,6,.3)" : "rgba(28,14,6,.15)";
      ctx.lineWidth = i % 4 === 0 ? 2 : 1;
      ctx.stroke();
    }
  };
  alongX(HW + NOSE + 9, OUT_Y - 9, 12);
  alongX(-OUT_Y + 9, -HW - NOSE - 9, 12);
  alongY(HL + NOSE + 9, OUT_X - 9, 8);
  alongY(-OUT_X + 9, -HL - NOSE - 9, 8);

  // 近库上几道浅色的长纹理，木框才不是一块单色。
  for (let i = 0; i < 5; i++) {
    const y = HW + NOSE + 26 + i * 22;
    const a = pr.P(-OUT_X + 40, y, TOP);
    const c = pr.P(0, y + Math.sin(i * 2) * 3, TOP);
    const b = pr.P(OUT_X - 40, y, TOP);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(c.x, c.y, b.x, b.y);
    ctx.strokeStyle = "rgba(255,224,176,.09)";
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
  ctx.restore();
}

/** 袋口、菱形点、近库一块小铭牌。 */
function drawDetails(ctx: CanvasRenderingContext2D, pr: TableProjector): void {
  // 袋口的软影：袋口不是浮在布上的，先压一圈暗，再画皮革和金属。
  ctx.save();
  path(ctx, rect(pr, -HL, -HW, HL, HW, 2.1));
  ctx.clip();
  for (const p of BILLIARDS_POCKETS) {
    const c = pr.P(p.x, p.y, 2.2);
    const e = pr.P(p.x + p.r * 2.4, p.y, 2.2);
    const r = Math.hypot(e.x - c.x, e.y - c.y);
    const g = ctx.createRadialGradient(c.x, c.y, r * 0.35, c.x, c.y, r);
    g.addColorStop(0, "rgba(0,0,0,.5)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(c.x, c.y, r, r * 0.55, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
  for (const p of BILLIARDS_POCKETS) {
    const leather = ring(pr, p.x, p.y, p.r * 1.62, TOP - 0.5);
    fill(ctx, leather, "rgba(26,16,10,.98)");
    const lip = ring(pr, p.x, p.y, p.r * 1.34, TOP + 0.1);
    fill(ctx, lip, "rgba(64,40,24,.85)");

    const mouth = ring(pr, p.x, p.y, p.r, TOP + 0.6);
    const mb = bounds(mouth);
    const g = ctx.createRadialGradient(mb.cx, mb.cy, 1, mb.cx, mb.cy, Math.max(mb.w, mb.h) * 0.5);
    g.addColorStop(0, "#020405");
    g.addColorStop(0.62, "#080c0e");
    g.addColorStop(0.92, "#151e22");
    g.addColorStop(1, "#222c30");
    fill(ctx, mouth, g);

    ctx.save();
    path(ctx, ring(pr, p.x, p.y, p.r + 3.6, TOP + 1));
    ctx.strokeStyle = "rgba(196,154,92,.62)";
    ctx.lineWidth = 2.2;
    ctx.stroke();
    path(ctx, ring(pr, p.x, p.y, p.r + 1.4, TOP + 1.2));
    ctx.strokeStyle = "rgba(0,0,0,.6)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }
  // 头点/脚点：两个小暗点，球堆的顶点就在脚点上。
  for (const x of [-HL / 2, HL / 2]) {
    const c = pr.P(x, 0, 2.2);
    const e = pr.P(x + 6, 0, 2.2);
    ctx.beginPath();
    ctx.arc(c.x, c.y, Math.max(1.1, Math.hypot(e.x - c.x, e.y - c.y)), 0, TAU);
    ctx.fillStyle = "rgba(0,0,0,.4)";
    ctx.fill();
  }
  drawSights(ctx, pr);
  drawPlate(ctx, pr);
}

function drawSights(ctx: CanvasRenderingContext2D, pr: TableProjector): void {
  const band = NOSE + (BILLIARDS_TABLE.rail - NOSE) * 0.52;
  const yc = HW + band;
  const xc = HL + band;
  const stepX = (2 * HL) / 8;
  const stepY = (2 * HW) / 4;
  const sight = (x: number, y: number): void => {
    const c = pr.P(x, y, TOP);
    const s = pr.P(x + 13, y, TOP);
    const half = Math.max(1.5, Math.hypot(s.x - c.x, s.y - c.y) * 0.42);
    ctx.beginPath();
    ctx.moveTo(c.x, c.y - half);
    ctx.lineTo(c.x + half * 0.68, c.y);
    ctx.lineTo(c.x, c.y + half);
    ctx.lineTo(c.x - half * 0.68, c.y);
    ctx.closePath();
    ctx.fillStyle = "rgba(246,239,218,.82)";
    ctx.fill();
    ctx.strokeStyle = "rgba(30,18,8,.45)";
    ctx.lineWidth = 0.7;
    ctx.stroke();
  };
  for (let i = 1; i < 8; i++) {
    sight(-HL + stepX * i, -yc);
    sight(-HL + stepX * i, yc);
  }
  for (let j = 1; j < 4; j++) {
    sight(-xc, -HW + stepY * j);
    sight(xc, -HW + stepY * j);
  }
}

/** 近库中间的一块黄铜铭牌，两个螺丝；不写字，免得像广告。 */
function drawPlate(ctx: CanvasRenderingContext2D, pr: TableProjector): void {
  const y = HW + NOSE + (BILLIARDS_TABLE.rail - NOSE) * 0.55;
  const w = 130;
  const h = 26;
  const pts = rect(pr, -w / 2, y - h / 2, w / 2, y + h / 2, TOP + 0.5);
  const b = bounds(pts);
  const g = ctx.createLinearGradient(0, b.y, 0, b.y + b.h);
  g.addColorStop(0, "#c9a86a");
  g.addColorStop(0.45, "#9a7a42");
  g.addColorStop(1, "#5d4524");
  fill(ctx, pts, g);
  ctx.save();
  path(ctx, pts);
  ctx.strokeStyle = "rgba(255,232,186,.35)";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  for (const dx of [-w * 0.42, w * 0.42]) {
    const c = pr.P(dx, y, TOP + 0.6);
    ctx.beginPath();
    ctx.arc(c.x, c.y, Math.max(0.8, b.h * 0.07), 0, TAU);
    ctx.fillStyle = "rgba(40,26,12,.8)";
    ctx.fill();
  }
  ctx.restore();
}

/** 台呢的纤维颗粒：256px 噪声块，故意不用规则的经纬网格（屏幕上一眼能看出格子）。 */
const weaveCache = new WeakMap<CanvasRenderingContext2D, CanvasPattern | null>();
function clothWeave(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (weaveCache.has(ctx)) return weaveCache.get(ctx) ?? null;
  const tile = document.createElement("canvas");
  tile.width = 256;
  tile.height = 256;
  const c = tile.getContext("2d");
  if (!c) {
    weaveCache.set(ctx, null);
    return null;
  }
  for (let i = 0; i < 2200; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const light = Math.random() < 0.5;
    c.strokeStyle = light ? "rgba(255,255,255,.05)" : "rgba(0,0,0,.06)";
    c.lineWidth = 0.8;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + Math.random() * 2 - 1, y + Math.random() * 2 - 1);
    c.stroke();
  }
  const pattern = ctx.createPattern(tile, "repeat");
  weaveCache.set(ctx, pattern);
  return pattern;
}
