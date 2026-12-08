/**
 * 中八的球面贴图：每颗球预渲染成一张 128px 的精灵，画布每帧只 drawImage。
 *
 * 之前每帧用径向渐变现画，球小的时候号码会糊、高光会抖；预渲染能把号码圆、
 * 条纹边缘和镜面高光一次性做细。色值与 `billiards-table-art.ts` 一起在 D546 登记。
 */

export const BALL_COLORS: Record<number, string> = {
  1: "#e6b73c",
  2: "#2b64b4",
  3: "#cc473d",
  4: "#5d3d8a",
  5: "#d46d24",
  6: "#277c5c",
  7: "#822631",
  8: "#15171c",
  9: "#e6b73c",
  10: "#2b64b4",
  11: "#cc473d",
  12: "#5d3d8a",
  13: "#d46d24",
  14: "#277c5c",
  15: "#822631",
};

const SIZE = 128;
const R = SIZE / 2 - 1;
const cache = new Map<number, HTMLCanvasElement>();

/** 0 号是白球；1–15 按实心 / 花色画。只画号码与条纹，光影在 billiardsBallGloss()。 */
export function billiardsBallSprite(number: number): HTMLCanvasElement {
  const hit = cache.get(number);
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  paintBall(ctx, number);
  cache.set(number, canvas);
  return canvas;
}

function paintBall(ctx: CanvasRenderingContext2D, number: number): void {
  const c = SIZE / 2;
  const stripe = number > 8;
  const base = number === 0 ? "#f7f3e7" : (BALL_COLORS[number] ?? "#8b8b8b");
  ctx.save();
  ctx.beginPath();
  ctx.arc(c, c, R, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = stripe ? "#f1ecdf" : base;
  ctx.fillRect(0, 0, SIZE, SIZE);

  if (stripe) {
    // 条纹：球心上下各留一条白，边缘压一道很淡的暗边，像贴在球面上。
    const top = SIZE * 0.2;
    const bottom = SIZE * 0.8;
    ctx.fillStyle = base;
    ctx.fillRect(0, top, SIZE, bottom - top);
    ctx.fillStyle = "rgba(0,0,0,.13)";
    ctx.fillRect(0, top, SIZE, 1.5);
    ctx.fillRect(0, bottom - 1.5, SIZE, 1.5);
    ctx.fillStyle = "rgba(255,255,255,.18)";
    ctx.fillRect(0, top + 1.5, SIZE, 2);
  }

  if (number !== 0) {
    const nr = SIZE * 0.27;
    ctx.beginPath();
    ctx.arc(c, c, nr, 0, Math.PI * 2);
    ctx.fillStyle = "#f8f5ea";
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,.16)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    const two = number > 9;
    ctx.fillStyle = "#171a1e";
    ctx.font = `600 ${Math.round(two ? SIZE * 0.27 : SIZE * 0.33)}px "Segoe UI", "PingFang SC", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(number), c, c + SIZE * 0.006);
  }

  ctx.restore();
}

let glossCache: HTMLCanvasElement | null = null;

/** 球面的固定光影：左上亮、右下暗、镜面高光、描边；所有球共用一张。 */
export function billiardsBallGloss(): HTMLCanvasElement {
  if (glossCache) return glossCache;
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const c = SIZE / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(c, c, R, 0, Math.PI * 2);
  ctx.clip();
  // 球面：左上亮、右下暗；再补一层很淡的桌布反光。
  const shade = ctx.createRadialGradient(c - R * 0.42, c - R * 0.46, R * 0.05, c, c, R * 1.18);
  shade.addColorStop(0, "rgba(255,255,255,.98)");
  shade.addColorStop(0.16, "rgba(255,255,255,.34)");
  shade.addColorStop(0.5, "rgba(255,255,255,0)");
  shade.addColorStop(0.78, "rgba(0,0,0,.22)");
  shade.addColorStop(1, "rgba(0,0,0,.62)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, SIZE, SIZE);

  const bounce = ctx.createRadialGradient(c + R * 0.3, c + R * 0.62, 0, c + R * 0.3, c + R * 0.62, R * 0.55);
  bounce.addColorStop(0, "rgba(255,255,255,.10)");
  bounce.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = bounce;
  ctx.fillRect(0, 0, SIZE, SIZE);

  // 镜面高光：一颗主光、一颗很小的一点。
  ctx.save();
  ctx.translate(c - R * 0.36, c - R * 0.4);
  ctx.rotate(-0.48);
  ctx.beginPath();
  ctx.ellipse(0, 0, R * 0.23, R * 0.13, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,.96)";
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(-R * 0.1, -R * 0.12, R * 0.06, R * 0.04, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,.9)";
  ctx.fill();
  ctx.restore();

  ctx.beginPath();
  ctx.arc(c, c, R - 0.6, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(0,0,0,.3)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  glossCache = canvas;
  return canvas;
}
