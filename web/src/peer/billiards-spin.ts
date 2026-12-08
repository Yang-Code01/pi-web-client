import { SPIN_DIAL } from "./billiards-canvas.ts";
import type { BilliardsAim } from "./billiards-types.ts";

/** 旋转盘按盒子实际像素重画；颜色只从 canvas 的 `SPIN_DIAL` 取，面板里不写色值（D546）。 */
export function paintBilliardsSpin(canvas: HTMLCanvasElement, aim: BilliardsAim): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  // 矮面板里圆盘由 CSS 缩小（40px），这里按实际盒子重画，别让 60px 的像素图被浏览器拉伸。
  const size = Math.max(32, Math.round(canvas.clientWidth) || 60);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 4, 0, Math.PI * 2);
  ctx.fillStyle = SPIN_DIAL.face;
  ctx.fill();
  ctx.strokeStyle = SPIN_DIAL.ring;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(size / 2, 7);
  ctx.lineTo(size / 2, size - 7);
  ctx.moveTo(7, size / 2);
  ctx.lineTo(size - 7, size / 2);
  ctx.strokeStyle = SPIN_DIAL.cross;
  ctx.stroke();
  const x = size / 2 + aim.spinX * (size / 2 - 10);
  const y = size / 2 - aim.spinY * (size / 2 - 10);
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fillStyle = SPIN_DIAL.dot;
  ctx.fill();
}
