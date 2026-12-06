/**
 * 天气面板的图表（#927 / D542）：折线 / 面积 / 柱 / 太阳弧 / 气压表 / 月盘，全部手搓 SVG，不引图表库。
 *
 * 一个 `lineChart()` 盖住绝大多数模块（温度、风、湿度、能见度、气压、紫外线都是它），
 * 差异只是 series / bands / 轴的配方。颜色由调用方给 `var(--wx-*)`，真值在 `skin.css`。
 */

export interface Series {
  /** [索引, 数值] —— 索引对应小时在序列里的位置。 */
  pts: [number, number][];
  color: string;
  width?: number;
  dash?: string;
  /** 面积填充色（没有就不填）。 */
  area?: string;
  dots?: boolean;
}

export interface Band {
  y0: number;
  y1: number;
  color: string;
}

export interface LineChartOpts {
  w: number;
  h: number;
  yRange: [number, number];
  series: Series[];
  /** 「现在」落在第几格：右边压暗 + 斜纹 + 一条竖线。 */
  nowX?: number | null;
  bands?: Band[];
  /** 左侧分区文字（紫外线档位、风级）。 */
  zoneLabels?: string[];
  xLabels?: { x: number; label: string }[];
  hideY?: boolean;
}

const esc = (s: string): string =>
  String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c] ?? c);

/** Catmull-Rom → 三次贝塞尔，画出来是 macOS 那种柔和的折线。 */
export function smooth(points: [number, number][]): string {
  if (points.length < 2) return "";
  let d = `M${points[0][0].toFixed(2)} ${points[0][1].toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const t = 0.18;
    const c1 = [p1[0] + (p2[0] - p0[0]) * t, p1[1] + (p2[1] - p0[1]) * t];
    const c2 = [p2[0] - (p3[0] - p1[0]) * t, p2[1] - (p3[1] - p1[1]) * t];
    d += `C${c1[0].toFixed(2)} ${c1[1].toFixed(2)} ${c2[0].toFixed(2)} ${c2[1].toFixed(2)} ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`;
  }
  return d;
}

/** 刻度取整（1 / 2 / 2.5 / 5 / 10 的倍数）。 */
export function niceTicks(min: number, max: number, count = 4): number[] {
  const span = max - min || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(2));
  return out;
}

export function lineChart(o: LineChartOpts): string {
  const padL = 10;
  const padR = o.hideY ? 10 : 34;
  const padT = 8;
  const padB = o.xLabels?.length ? 20 : 8;
  const [yMin, yMax] = o.yRange;
  const n = Math.max(2, o.series[0]?.pts.length ?? 2);
  const box = { w: o.w, h: o.h, padL, padR, padT, padB, n, yMin, yMax };
  const px = (i: number): number => padL + (i / (n - 1)) * (o.w - padL - padR);
  const py = (v: number): number => padT + (1 - (v - yMin) / (yMax - yMin || 1)) * (o.h - padT - padB);
  const ticks = o.hideY ? [] : niceTicks(yMin, yMax);
  const parts = [
    `<svg class="wx-chart" viewBox="0 0 ${o.w} ${o.h}" preserveAspectRatio="none" aria-hidden="true">`,
    ...gridLines(ticks, box, py),
    ...bandRects(o.bands ?? [], box, py),
    ...futureRegion(o.nowX ?? null, box, px),
    ...seriesPaths(o.series, px, py, o.h - padB),
    ...axisText(o, box, ticks, px, py),
    "</svg>",
  ];
  return parts.join("");
}

interface Box {
  w: number;
  h: number;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
  n: number;
  yMin: number;
  yMax: number;
}

function gridLines(ticks: number[], box: Box, py: (v: number) => number): string[] {
  return ticks.map(
    (t) =>
      `<line x1="${box.padL}" x2="${box.w - box.padR}" y1="${py(t).toFixed(1)}" y2="${py(t).toFixed(1)}" class="wx-grid"/>`,
  );
}

function bandRects(bands: Band[], box: Box, py: (v: number) => number): string[] {
  return bands.map((b) => {
    const y0 = py(b.y1);
    const y1 = py(b.y0);
    return `<rect x="${box.padL}" y="${y0.toFixed(1)}" width="${box.w - box.padL - box.padR}" height="${Math.max(0, y1 - y0).toFixed(1)}" fill="${b.color}"/>`;
  });
}

/** 「现在」之后：压暗 + 斜纹 + 一条竖线。 */
function futureRegion(nowX: number | null, box: Box, px: (i: number) => number): string[] {
  if (nowX == null || nowX >= box.n - 1) return [];
  const x = px(nowX);
  return [
    `<rect x="${x.toFixed(1)}" y="${box.padT}" width="${(box.w - box.padR - x).toFixed(1)}" height="${box.h - box.padT - box.padB}" fill="url(#wxHatch)" opacity=".5"/>`,
    `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${box.padT}" y2="${box.h - box.padB}" class="wx-now"/>`,
  ];
}

function seriesPaths(series: Series[], px: (i: number) => number, py: (v: number) => number, baseY: number): string[] {
  const out: string[] = [];
  for (const s of series) {
    const pts = s.pts.map(([i, v]): [number, number] => [px(i), py(v)]);
    const d = smooth(pts);
    if (s.area && pts.length) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      out.push(
        `<path d="${d}L${last[0].toFixed(2)} ${baseY.toFixed(2)}L${first[0].toFixed(2)} ${baseY.toFixed(2)}Z" fill="${s.area}" stroke="none"/>`,
      );
    }
    out.push(
      `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width ?? 2.2}" stroke-linecap="round"${
        s.dash ? ` stroke-dasharray="${s.dash}"` : ""
      }/>`,
    );
    if (s.dots)
      for (const [x, y] of pts)
        out.push(`<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="1.9" fill="${s.color}"/>`);
  }
  return out;
}

function axisText(
  o: LineChartOpts,
  box: Box,
  ticks: number[],
  px: (i: number) => number,
  py: (v: number) => number,
): string[] {
  const out: string[] = [];
  const zones = o.zoneLabels ?? [];
  zones.forEach((text, i) => {
    const y = box.padT + ((i + 0.5) / zones.length) * (box.h - box.padT - box.padB);
    out.push(`<text x="${box.padL + 1}" y="${(y + 3).toFixed(1)}" class="wx-ax">${esc(text)}</text>`);
  });
  for (const t of ticks)
    out.push(`<text x="${box.w - box.padR + 6}" y="${(py(t) + 3).toFixed(1)}" class="wx-ax">${t}</text>`);
  const labels = o.xLabels ?? [];
  labels.forEach((l, i) => {
    const anchor = i === 0 ? "start" : i === labels.length - 1 ? "end" : "middle";
    const x = i === 0 ? box.padL : i === labels.length - 1 ? box.w - box.padR : px(l.x);
    out.push(`<text x="${x.toFixed(1)}" y="${box.h - 5}" class="wx-ax" text-anchor="${anchor}">${esc(l.label)}</text>`);
  });
  return out;
}

export interface BarsOpts {
  w: number;
  h: number;
  values: number[];
  nowX: number;
  color?: string;
  padB?: number;
  max?: number;
}

/** 叠在折线图下面的柱（降水）。 */
export function barsOver(spec: BarsOpts): string {
  const { w, h, values, nowX } = spec;
  const color = spec.color ?? "var(--wx-precip-bar)";
  const padB = spec.padB ?? 20;
  const padL = 10;
  const padR = 34;
  const n = values.length;
  const top = spec.max ?? Math.max(...values, 0.1);
  const bw = (w - padL - padR) / n - 1.4;
  const parts = [`<svg class="wx-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">`];
  values.forEach((v, i) => {
    const x = padL + (i / (n - 1)) * (w - padL - padR) - bw / 2;
    const bh = (v / top) * (h - padB - 10);
    if (bh < 0.6) return;
    parts.push(
      `<rect x="${x.toFixed(1)}" y="${(h - padB - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${Math.min(2, bw / 2).toFixed(1)}" fill="${i > nowX ? "var(--wx-precip-bar-future)" : color}"/>`,
    );
  });
  parts.push("</svg>");
  return parts.join("");
}

export interface SunArcOpts {
  w: number;
  h: number;
  sunrise: number;
  sunset: number;
  now: number;
}

/** 太阳弧：一天里太阳的高度。 */
export function sunArc({ w, h, sunrise, sunset, now }: SunArcOpts): string {
  const padX = 26;
  const baseY = h - 26;
  const top = 26;
  const span = sunset - sunrise || 1;
  const at = (t: number): [number, number] => {
    const f = Math.min(1, Math.max(0, (t - sunrise) / span));
    return [padX + f * (w - padX * 2), baseY - Math.sin(Math.PI * f) * (baseY - top)];
  };
  const pts: [number, number][] = [];
  for (let f = 0; f <= 1.0001; f += 0.05) pts.push(at(sunrise + f * span));
  const [nx, ny] = at(now);
  const inDay = now >= sunrise && now <= sunset;
  return `<svg class="wx-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <line x1="0" x2="${w}" y1="${baseY}" y2="${baseY}" class="wx-grid"/>
    <path d="${smooth(pts)}L${w - padX} ${baseY}L${padX} ${baseY}Z" fill="url(#wxSunFill)"/>
    <path d="${smooth(pts)}" fill="none" class="wx-arc"/>
    <circle cx="${at(sunrise)[0]}" cy="${at(sunrise)[1]}" r="2.4" class="wx-arc-dot"/>
    <circle cx="${at(sunset)[0]}" cy="${at(sunset)[1]}" r="2.4" class="wx-arc-dot"/>
    <circle cx="${nx}" cy="${ny}" r="${inDay ? 6 : 4.5}" fill="${inDay ? "var(--wx-sun-a)" : "none"}" stroke="var(--wx-sun-a)" stroke-width="2"/>
  </svg>`;
}

export interface GaugeOpts {
  w: number;
  h: number;
  value: number;
  min?: number;
  max?: number;
}

/** 气压表盘（卡片里那圈刻度）。 */
export function gauge({ w, h, value, min = 960, max = 1060 }: GaugeOpts): string {
  const cx = w / 2;
  const cy = h * 0.56;
  const r = Math.min(w, h) * 0.34;
  const ticks: string[] = [];
  for (let i = 3; i <= 21; i += 1) {
    const a = Math.PI * (0.75 + (i / 24) * 1.5);
    const x1 = cx + Math.cos(a) * r;
    const y1 = cy + Math.sin(a) * r;
    const x2 = cx + Math.cos(a) * (r - (i % 6 === 0 ? 7 : 4));
    const y2 = cy + Math.sin(a) * (r - (i % 6 === 0 ? 7 : 4));
    ticks.push(
      `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" class="wx-gauge-tick"/>`,
    );
  }
  const frac = Math.min(1, Math.max(0, (value - min) / (max - min)));
  const a = Math.PI * (0.75 + frac * 1.5);
  return `<svg class="wx-gauge" viewBox="0 0 ${w} ${h}" aria-hidden="true">
    ${ticks.join("")}
    <line x1="${cx}" y1="${cy}" x2="${(cx + Math.cos(a) * (r - 16)).toFixed(1)}" y2="${(cy + Math.sin(a) * (r - 16)).toFixed(1)}" class="wx-gauge-needle"/>
    <circle cx="${cx}" cy="${cy}" r="2.4" class="wx-gauge-hub"/>
  </svg>`;
}

export interface MoonOpts {
  size?: number;
  /** 0=新月 0.25=上弦 0.5=满月 0.75=下弦。 */
  phase: number;
}

/** 月盘：明暗分界是真的椭圆（不是切一刀），阴影像素也按相位裁。 */
export function moonDisc({ size = 168, phase }: MoonOpts): string {
  const r = size / 2 - 4;
  const c = size / 2;
  const p = ((phase % 1) + 1) % 1;
  const uid = `wxMoon${Math.round(p * 1000)}${Math.round(size)}`;
  const waxing = p < 0.5;
  const k = Math.cos(2 * Math.PI * p);
  const rx = Math.max(0.01, Math.abs(k) * r * 0.99);
  const gibbous = k < 0;
  const limbSweep = waxing ? 1 : 0;
  const termSweep = waxing ? (gibbous ? 1 : 0) : gibbous ? 0 : 1;
  const litPath = `M${c} ${c - r}A${r} ${r} 0 0 ${limbSweep} ${c} ${c + r}A${rx} ${r} 0 0 ${termSweep} ${c} ${c - r}Z`;
  return `<svg class="wx-moon" viewBox="0 0 ${size} ${size}" aria-hidden="true">
    <defs>
      <radialGradient id="${uid}Ball" cx="38%" cy="32%" r="72%">
        <stop offset="0" stop-color="var(--wx-moon-a)"/><stop offset=".6" stop-color="var(--wx-moon-c)"/><stop offset="1" stop-color="var(--wx-moon-b)"/>
      </radialGradient>
      <clipPath id="${uid}Clip"><path d="${litPath}"/></clipPath>
      <filter id="${uid}Soft"><feGaussianBlur stdDeviation="1.4"/></filter>
    </defs>
    <circle cx="${c}" cy="${c}" r="${r}" class="wx-moon-dark"/>
    <circle cx="${c}" cy="${c}" r="${r}" fill="var(--wx-moon-rim)" opacity=".04"/>
    <path d="${litPath}" fill="url(#${uid}Ball)"/>
    <g clip-path="url(#${uid}Clip)" fill="var(--wx-crater)" opacity=".3" filter="url(#${uid}Soft)">
      <ellipse cx="${c - r * 0.3}" cy="${c - r * 0.26}" rx="${r * 0.26}" ry="${r * 0.22}"/>
      <ellipse cx="${c + r * 0.24}" cy="${c + r * 0.12}" rx="${r * 0.19}" ry="${r * 0.16}"/>
      <ellipse cx="${c - r * 0.12}" cy="${c + r * 0.4}" rx="${r * 0.21}" ry="${r * 0.15}"/>
    </g>
  </svg>`;
}

export interface MoonTrackOpts {
  w?: number;
  h?: number;
  phases: number[];
  labels?: { i: number; text: string }[];
}

/** 月相时间轴（30 天刻度 + 今天）。 */
export function moonTrack({ w = 380, h = 34, phases, labels }: MoonTrackOpts): string {
  const parts = [`<svg class="wx-moontrack" viewBox="0 0 ${w} ${h}" aria-hidden="true">`];
  const n = phases.length;
  phases.forEach((p, i) => {
    const x = 8 + (i / (n - 1)) * (w - 16);
    const lit = (1 - Math.cos(p * 2 * Math.PI)) / 2;
    const tall = i % 7 === 0;
    parts.push(
      `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${tall ? 4 : 10}" y2="${h - 10}" stroke="var(--wx-moontrack)" opacity="${(0.3 + lit * 0.7).toFixed(2)}" stroke-width="1"/>`,
    );
  });
  parts.push(`<line x1="8" x2="${w - 8}" y1="${h - 8}" y2="${h - 8}" class="wx-grid"/>`);
  for (const l of labels ?? []) {
    parts.push(
      `<text x="${(8 + (l.i / (n - 1)) * (w - 16)).toFixed(1)}" y="${h - 1}" class="wx-ax" text-anchor="middle">${esc(l.text)}</text>`,
    );
  }
  parts.push("</svg>");
  return parts.join("");
}
