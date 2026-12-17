/** AI 监视页的两类曲线：生成/预填充小曲线与主机 15 分钟历史曲线（canvas 2D）。 */
import type { SshHistPoint, SshMonitorServer } from "./ssh-types.ts";

function cssColor(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function toRgba(color: string, alpha: number): string {
  const c = color.trim();
  if (/^#[0-9a-f]{6}$/i.test(c)) {
    const r = parseInt(c.slice(1, 3), 16);
    const g = parseInt(c.slice(3, 5), 16);
    const b = parseInt(c.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return `color-mix(in srgb, ${c} ${Math.round(alpha * 100)}%, transparent)`;
}

function drawSpark(ctx: CanvasRenderingContext2D, w: number, h: number, vals: (number | null)[], color: string): void {
  const data = vals.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : 0));
  if (!data.length) return;
  const max = Math.max(1, ...data);
  const pad = 4;
  ctx.strokeStyle = "rgba(0, 0, 0, 0.08)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, h - pad);
  ctx.lineTo(w, h - pad);
  ctx.stroke();
  const pts = data.map(
    (v, i) => [data.length === 1 ? w / 2 : (i / (data.length - 1)) * w, h - pad - (v / max) * (h - pad * 2)] as const,
  );
  if (pts.length > 1) {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, toRgba(color, 0.22));
    grad.addColorStop(1, toRgba(color, 0));
    ctx.beginPath();
    ctx.moveTo(pts[0][0], h - pad);
    for (const p of pts) ctx.lineTo(p[0], p[1]);
    ctx.lineTo(pts[pts.length - 1][0], h - pad);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.stroke();
}

interface SeriesSpec {
  key: keyof SshHistPoint;
  color: string;
}

function histSeries(): SeriesSpec[] {
  return [
    { key: "cpu", color: cssColor("--ok", "rgb(36, 138, 61)") },
    { key: "mem", color: cssColor("--warn", "rgb(178, 80, 0)") },
    { key: "gpu", color: cssColor("--accent", "rgb(0, 122, 255)") },
    { key: "vram", color: cssColor("--danger", "rgb(215, 0, 21)") },
  ];
}

function histValue(d: SshHistPoint, key: keyof SshHistPoint): number | null {
  if (key === "gpu" || key === "vram") {
    const arr = d[key];
    if (!arr.length) return null;
    const vals = arr.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }
  const v = d[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function drawHist(ctx: CanvasRenderingContext2D, w: number, h: number, hist: SshHistPoint[]): void {
  if (!hist.length) return;
  const left = 34;
  const right = 4;
  const top = 10;
  const bottom = 10;
  const pw = w - left - right;
  const ph = h - top - bottom;
  const yOf = (v: number): number => top + (1 - Math.max(0, Math.min(100, v)) / 100) * ph;
  const xOf = (i: number): number => left + (hist.length === 1 ? pw / 2 : (i / (hist.length - 1)) * pw);
  ctx.font = "10px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillStyle = "rgba(0, 0, 0, 0.38)";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const g of [100, 50, 0]) {
    const y = yOf(g);
    ctx.strokeStyle = "rgba(0, 0, 0, 0.07)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(w - right, y);
    ctx.stroke();
    ctx.fillText(`${g}%`, left - 6, y);
  }
  for (const s of histSeries()) {
    ctx.beginPath();
    let pen = false;
    hist.forEach((d, i) => {
      const v = histValue(d, s.key);
      if (v == null) {
        pen = false;
        return;
      }
      const x = xOf(i);
      const y = yOf(v);
      if (pen) ctx.lineTo(x, y);
      else {
        ctx.moveTo(x, y);
        pen = true;
      }
    });
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();
  }
}

/** 在 root 里找到带 data-chart 的 canvas 并按当前服务器重画（hist / dec / pre）。 */
export function drawSshCharts(root: HTMLElement, server: SshMonitorServer | null): void {
  if (!server) return;
  const dpr = window.devicePixelRatio || 1;
  for (const cv of root.querySelectorAll<HTMLCanvasElement>("canvas[data-chart]")) {
    const rect = cv.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    cv.width = Math.max(1, Math.round(rect.width * dpr));
    cv.height = Math.max(1, Math.round(rect.height * dpr));
    const ctx = cv.getContext("2d");
    if (!ctx) continue;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = rect.width;
    const h = rect.height;
    ctx.clearRect(0, 0, w, h);
    const kind = cv.dataset.chart;
    if (kind === "hist") drawHist(ctx, w, h, server.hist);
    else if (kind === "dec")
      drawSpark(
        ctx,
        w,
        h,
        server.hist.map((x) => x.dec),
        cssColor("--accent", "rgb(0, 122, 255)"),
      );
    else if (kind === "pre")
      drawSpark(
        ctx,
        w,
        h,
        server.hist.map((x) => x.pre),
        cssColor("--ok", "rgb(36, 138, 61)"),
      );
  }
}
