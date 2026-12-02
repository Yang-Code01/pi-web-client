// 桌面图标台球 · 画布渲染（只画，不读输入、不推物理）
//
// 逻辑坐标 → 画布坐标：等比缩放 + 居中，所有数值都来自 engine 的几何，
// 这样服务端只传球心/速度，两边画出来一致。

import { BilliardTable, EXIT_SECONDS, type Ball, type Preview } from "../../../../peer/src/billiard/engine.ts";

export interface ViewColors {
  feltTop: string;
  feltBottom: string;
  railTop: string;
  railBottom: string;
  pocket: string;
  pocketLip: string;
  guideIncoming: string;
  guideWhite: string;
  guideTarget: string;
  guideCasing: string;
  cue: string;
  cueTip: string;
  white: string;
  whiteShade: string;
  shadow: string;
}

export const DARK_COLORS: ViewColors = {
  feltTop: "#1f7a5a",
  feltBottom: "#0d4634",
  railTop: "#6b4326",
  railBottom: "#3a2314",
  pocket: "#06110d",
  pocketLip: "rgba(0,0,0,.45)",
  guideIncoming: "#f0fcf7",
  guideWhite: "#96cdff",
  guideTarget: "#6cf5b7",
  guideCasing: "rgba(4,14,13,.75)",
  cue: "#e8c48a",
  cueTip: "#2b6f8a",
  white: "#fbfaf3",
  whiteShade: "#c9c6b6",
  shadow: "rgba(0,0,0,.35)",
};

export const LIGHT_COLORS: ViewColors = {
  feltTop: "#2f9b74",
  feltBottom: "#16654a",
  railTop: "#8a5a33",
  railBottom: "#55361f",
  pocket: "#0a1d16",
  pocketLip: "rgba(0,0,0,.35)",
  guideIncoming: "#1a2a30",
  guideWhite: "#0a46a8",
  guideTarget: "#007644",
  guideCasing: "rgba(255,255,255,.85)",
  cue: "#e8c48a",
  cueTip: "#2b6f8a",
  white: "#fbfaf3",
  whiteShade: "#cfccbc",
  shadow: "rgba(0,0,0,.22)",
};

/** 15 个「桌面图标」的样子：色板 + 线稿图形 */
const TILE_PALETTE: [string, string][] = [
  ["#3f7fd1", "#8fc0ff"],
  ["#d9803f", "#ffc38f"],
  ["#57a86a", "#a6e0b3"],
  ["#9a6bd0", "#cdb0f0"],
  ["#c95a6e", "#f2a9b7"],
  ["#4a9aa8", "#9fd8e2"],
  ["#c9a23f", "#f0d78f"],
  ["#6b7a8f", "#b8c4d4"],
];

type Glyph = "folder" | "doc" | "globe" | "terminal" | "image" | "music" | "gear" | "mail";

const GLYPHS: Glyph[] = ["folder", "doc", "globe", "terminal", "image", "music", "gear", "mail"];

function drawGlyph(ctx: CanvasRenderingContext2D, glyph: Glyph, size: number, ink: string): void {
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = Math.max(1, size * 0.085);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const s = size;
  switch (glyph) {
    case "folder":
      ctx.beginPath();
      ctx.moveTo(-s * 0.34, -s * 0.2);
      ctx.lineTo(-s * 0.08, -s * 0.2);
      ctx.lineTo(0, -s * 0.08);
      ctx.lineTo(s * 0.34, -s * 0.08);
      ctx.lineTo(s * 0.34, s * 0.26);
      ctx.lineTo(-s * 0.34, s * 0.26);
      ctx.closePath();
      ctx.stroke();
      break;
    case "doc":
      ctx.beginPath();
      ctx.moveTo(-s * 0.24, -s * 0.3);
      ctx.lineTo(s * 0.1, -s * 0.3);
      ctx.lineTo(s * 0.26, -s * 0.14);
      ctx.lineTo(s * 0.26, s * 0.3);
      ctx.lineTo(-s * 0.24, s * 0.3);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-s * 0.12, 0);
      ctx.lineTo(s * 0.14, 0);
      ctx.moveTo(-s * 0.12, s * 0.14);
      ctx.lineTo(s * 0.14, s * 0.14);
      ctx.stroke();
      break;
    case "globe":
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 0, s * 0.12, s * 0.3, 0, 0, Math.PI * 2);
      ctx.moveTo(-s * 0.3, 0);
      ctx.lineTo(s * 0.3, 0);
      ctx.stroke();
      break;
    case "terminal":
      ctx.beginPath();
      ctx.moveTo(-s * 0.28, -s * 0.26);
      ctx.lineTo(s * 0.28, -s * 0.26);
      ctx.lineTo(s * 0.28, s * 0.26);
      ctx.lineTo(-s * 0.28, s * 0.26);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-s * 0.14, -s * 0.08);
      ctx.lineTo(-s * 0.02, s * 0.02);
      ctx.lineTo(-s * 0.14, s * 0.12);
      ctx.moveTo(s * 0.03, s * 0.12);
      ctx.lineTo(s * 0.16, s * 0.12);
      ctx.stroke();
      break;
    case "image":
      ctx.beginPath();
      ctx.moveTo(-s * 0.3, -s * 0.24);
      ctx.lineTo(s * 0.3, -s * 0.24);
      ctx.lineTo(s * 0.3, s * 0.24);
      ctx.lineTo(-s * 0.3, s * 0.24);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-s * 0.26, s * 0.18);
      ctx.lineTo(-s * 0.06, -s * 0.04);
      ctx.lineTo(s * 0.1, s * 0.12);
      ctx.lineTo(s * 0.18, s * 0.04);
      ctx.lineTo(s * 0.28, s * 0.18);
      ctx.stroke();
      break;
    case "music":
      ctx.beginPath();
      ctx.moveTo(-s * 0.06, -s * 0.28);
      ctx.lineTo(s * 0.24, -s * 0.22);
      ctx.lineTo(s * 0.24, s * 0.12);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(-s * 0.14, s * 0.18, s * 0.12, s * 0.09, -0.4, 0, Math.PI * 2);
      ctx.ellipse(s * 0.16, s * 0.1, s * 0.12, s * 0.09, -0.4, 0, Math.PI * 2);
      ctx.fill();
      break;
    case "gear":
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.17, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * s * 0.24, Math.sin(a) * s * 0.24);
        ctx.lineTo(Math.cos(a) * s * 0.32, Math.sin(a) * s * 0.32);
        ctx.stroke();
      }
      break;
    case "mail":
      ctx.beginPath();
      ctx.moveTo(-s * 0.3, -s * 0.2);
      ctx.lineTo(s * 0.3, -s * 0.2);
      ctx.lineTo(s * 0.3, s * 0.2);
      ctx.lineTo(-s * 0.3, s * 0.2);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-s * 0.3, -s * 0.18);
      ctx.lineTo(0, s * 0.06);
      ctx.lineTo(s * 0.3, -s * 0.18);
      ctx.stroke();
      break;
  }
  ctx.restore();
}

export interface Layout {
  scale: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
}

export function fitLayout(table: BilliardTable, cssWidth: number, cssHeight: number): Layout {
  const geo = table.geo;
  const scale = Math.min(cssWidth / geo.width, cssHeight / geo.height);
  return {
    scale,
    offsetX: (cssWidth - geo.width * scale) / 2,
    offsetY: (cssHeight - geo.height * scale) / 2,
    width: cssWidth,
    height: cssHeight,
  };
}

export class BilliardView {
  private ctx: CanvasRenderingContext2D;
  private colors: ViewColors;
  private canvas: HTMLCanvasElement;
  private table: BilliardTable;
  private dpr = 1;
  layout: Layout = { scale: 1, offsetX: 0, offsetY: 0, width: 1, height: 1 };

  constructor(canvas: HTMLCanvasElement, table: BilliardTable, colors: ViewColors = DARK_COLORS) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2d context unavailable");
    this.canvas = canvas;
    this.table = table;
    this.ctx = ctx;
    this.colors = colors;
  }

  setTable(table: BilliardTable): void {
    this.table = table;
    this.layout = fitLayout(table, this.layout.width, this.layout.height);
  }

  setColors(colors: ViewColors): void {
    this.colors = colors;
  }

  resize(cssWidth: number, cssHeight: number): void {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, Math.round(cssWidth * this.dpr));
    this.canvas.height = Math.max(1, Math.round(cssHeight * this.dpr));
    this.canvas.style.width = `${cssWidth}px`;
    this.canvas.style.height = `${cssHeight}px`;
    this.layout = fitLayout(this.table, cssWidth, cssHeight);
  }

  /** 画布坐标 → 逻辑坐标（指针输入用） */
  toTable(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const { scale, offsetX, offsetY } = this.layout;
    return {
      x: (clientX - rect.left - offsetX) / scale,
      y: (clientY - rect.top - offsetY) / scale,
    };
  }

  draw(now: number): void {
    const ctx = this.ctx;
    const { scale, offsetX, offsetY } = this.layout;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.layout.width, this.layout.height);
    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    this.drawFrame();
    // 袋口 / 球杆 / 台面细节都裁在外框内，不让它们吃到页面背景上
    this.clipRail(() => this.drawPockets());
    this.drawPreview(this.table.preview());
    // 球杆在球之前画：贴着台边的杆尾会被球遮住，跟真台面上一样。
    if (this.table.phase === "ready" || this.table.phase === "stroke") {
      this.clipRail(() => this.drawCue());
    }
    for (const ball of this.table.balls) if (!ball.sunk) this.drawBall(ball);
    if (!this.table.white.sunk) this.drawBall(this.table.white);
    this.drawExits();
    ctx.restore();
    void now;
  }

  /** 台边外沿（含 3% 台高的木框）—— 袋口与球杆都被裁到这里 */
  private railRect(): { x: number; y: number; w: number; h: number; r: number } {
    const geo = this.table.geo;
    const pad = Math.max(10, geo.height * 0.03);
    return {
      x: geo.left - pad,
      y: geo.top - pad,
      w: geo.width + pad * 2,
      h: geo.height + pad * 2,
      r: pad * 0.75,
    };
  }

  private clipRail(fn: () => void): void {
    const ctx = this.ctx;
    const r = this.railRect();
    ctx.save();
    roundRect(ctx, r.x, r.y, r.w, r.h, r.r);
    ctx.clip();
    fn();
    ctx.restore();
  }

  private drawFrame(): void {
    const ctx = this.ctx;
    const geo = this.table.geo;
    const c = this.colors;
    // 外框（台边）
    const pad = Math.max(10, geo.height * 0.03);
    const railTop = geo.top - pad;
    const railBottom = geo.bottom + pad;
    const railLeft = geo.left - pad;
    const railRight = geo.right + pad;
    const grad = ctx.createLinearGradient(0, railTop, 0, railBottom);
    grad.addColorStop(0, c.railTop);
    grad.addColorStop(1, c.railBottom);
    ctx.fillStyle = grad;
    roundRect(ctx, railLeft, railTop, railRight - railLeft, railBottom - railTop, pad * 0.75);
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,.35)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // 台呢
    const felt = ctx.createLinearGradient(0, geo.top, 0, geo.bottom);
    felt.addColorStop(0, c.feltTop);
    felt.addColorStop(1, c.feltBottom);
    ctx.fillStyle = felt;
    ctx.fillRect(geo.left, geo.top, geo.width, geo.height);

    // 台呢暗角
    const vig = ctx.createRadialGradient(
      geo.width / 2,
      geo.height / 2,
      geo.height * 0.2,
      geo.width / 2,
      geo.height / 2,
      geo.width * 0.62,
    );
    vig.addColorStop(0, "rgba(255,255,255,.05)");
    vig.addColorStop(1, "rgba(0,0,0,.28)");
    ctx.fillStyle = vig;
    ctx.fillRect(geo.left, geo.top, geo.width, geo.height);
  }

  private drawPockets(): void {
    const ctx = this.ctx;
    const geo = this.table.geo;
    for (const p of geo.pockets) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, geo.pocketRadius + 3, 0, Math.PI * 2);
      ctx.fillStyle = this.colors.pocketLip;
      ctx.fill();
      const g = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, geo.pocketRadius);
      g.addColorStop(0, "#000");
      g.addColorStop(0.75, this.colors.pocket);
      g.addColorStop(1, "#0b1a14");
      ctx.beginPath();
      ctx.arc(p.x, p.y, geo.pocketRadius, 0, Math.PI * 2);
      ctx.fillStyle = g;
      ctx.fill();
    }
  }

  private drawBall(ball: Ball): void {
    const ctx = this.ctx;
    const c = this.colors;
    const isWhite = ball.id === 0;
    const squash = 1 + ball.impact * 0.64;
    const stretch = 1 - ball.impact;
    const size = (isWhite ? ball.radius * 1.62 : this.table.geo.tile) * 1;
    const w = size * squash;
    const h = size * stretch;

    ctx.save();
    ctx.translate(ball.x, ball.y);
    // 投影
    ctx.fillStyle = c.shadow;
    ctx.beginPath();
    ctx.ellipse(1.5, size * 0.22, (w / 2) * 0.86, (h / 2) * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.rotate(ball.angle);

    if (isWhite) {
      const g = ctx.createRadialGradient(-w * 0.18, -h * 0.22, size * 0.05, 0, 0, w * 0.62);
      g.addColorStop(0, "#ffffff");
      g.addColorStop(0.7, c.white);
      g.addColorStop(1, c.whiteShade);
      ctx.beginPath();
      ctx.arc(0, 0, size * 0.5, 0, Math.PI * 2);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.restore();
      return;
    }

    const [top, light] = TILE_PALETTE[(ball.id - 1) % TILE_PALETTE.length];
    const glyph = GLYPHS[(ball.id - 1) % GLYPHS.length];
    const g = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
    g.addColorStop(0, light);
    g.addColorStop(0.55, top);
    g.addColorStop(1, shade(top, -0.28));
    roundRect(ctx, -w / 2, -h / 2, w, h, size * 0.22);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.55)";
    ctx.lineWidth = Math.max(0.8, size * 0.022);
    ctx.stroke();
    drawGlyph(ctx, glyph, size * 0.86, "rgba(255,255,255,.92)");
    ctx.restore();
  }

  private drawExits(): void {
    const ctx = this.ctx;
    for (const e of this.table.exits) {
      if (e.age >= EXIT_SECONDS) continue;
      const v = this.table.exitVisual(e);
      const size = this.table.geo.tile;
      ctx.save();
      ctx.globalAlpha = 1 - v.fade;
      ctx.translate(v.x, v.y);
      ctx.rotate((v.spin * Math.PI) / 180);
      ctx.scale(v.scale, v.scale);
      const [top, light] = TILE_PALETTE[(e.id - 1) % TILE_PALETTE.length];
      roundRect(ctx, -size / 2, -size / 2, size, size, size * 0.22);
      ctx.fillStyle = top;
      ctx.fill();
      ctx.fillStyle = light;
      ctx.globalAlpha = 0.35;
      ctx.fill();
      ctx.restore();
    }
  }

  private drawPreview(preview: Preview): void {
    const ctx = this.ctx;
    const c = this.colors;
    const geo = this.table.geo;
    const colorOf = (role: "incoming" | "white" | "target"): string =>
      role === "incoming" ? c.guideIncoming : role === "white" ? c.guideWhite : c.guideTarget;
    ctx.save();
    ctx.lineCap = "round";
    for (const seg of preview.segments) {
      const color = colorOf(seg.role);
      ctx.beginPath();
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
      ctx.strokeStyle = c.guideCasing;
      ctx.lineWidth = 5.5;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.6;
      ctx.stroke();
    }
    for (const circle of preview.circles) {
      ctx.beginPath();
      ctx.arc(circle.x, circle.y, circle.r, 0, Math.PI * 2);
      ctx.strokeStyle = circle.role === "ghost" ? c.guideCasing : colorOf("target");
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  private drawCue(): void {
    const ctx = this.ctx;
    const table = this.table;
    const geo = table.geo;
    const w = table.white;
    const aim = table.aim;
    const pull = 12 + 34 * table.charge;
    const gap = pull * Math.max(0, 1 - table.strokeProgress());
    const tipX = w.x - aim.x * (w.radius + gap);
    const tipY = w.y - aim.y * (w.radius + gap);
    const length = Math.min(440, geo.height * 0.48);
    const tailX = tipX - aim.x * length;
    const tailY = tipY - aim.y * length;
    const grad = ctx.createLinearGradient(tipX, tipY, tailX, tailY);
    grad.addColorStop(0, this.colors.cue);
    grad.addColorStop(0.14, "#f6e2c0");
    grad.addColorStop(1, "#8a5a2b");
    ctx.save();
    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(4, geo.height * 0.009);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tailX, tailY);
    ctx.stroke();
    ctx.strokeStyle = this.colors.cueTip;
    ctx.lineWidth = Math.max(5, geo.height * 0.011);
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - aim.x * 8, tipY - aim.y * 8);
    ctx.stroke();
    ctx.restore();
  }
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function shade(hex: string, amount: number): string {
  const n = hex.replace("#", "");
  const num = parseInt(n.length === 3 ? n.split("").map((s) => s + s).join("") : n, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  const mix = (v: number): number =>
    Math.max(0, Math.min(255, Math.round(amount < 0 ? v * (1 + amount) : v + (255 - v) * amount)));
  return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`;
}
