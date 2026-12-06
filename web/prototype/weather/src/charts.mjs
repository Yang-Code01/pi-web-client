/**
 * 图表：原型里的所有曲线 / 面积 / 色带 / 表盘都是手搓 SVG。
 *
 * 一个 `lineChart()` 盖住绝大多数模块（温度、风、湿度、能见度、气压、紫外线都是它），
 * 差异只是 series / bands / 轴的配方；另有三张特形图：太阳弧、月相盘、气压表。
 * 坐标一律在 viewBox 像素里算，外层用 `preserveAspectRatio="none"` 的容器撑满宽度。
 */

const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);

/** Catmull-Rom → 三次贝塞尔，画出来是 macOS 那种柔和的折线。 */
export function smooth(points) {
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

const niceTicks = (min, max, count = 5) => {
  const span = max - min || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const start = Math.ceil(min / step) * step;
  const out = [];
  for (let v = start; v <= max + 1e-9; v += step) out.push(+v.toFixed(2));
  return out;
};

/**
 * 折线 / 面积图。
 * @param {object} o
 * @param {number} o.w 视口宽
 * @param {number} o.h 视口高
 * @param {Array<{pts:number[][], color:string, width?:number, dash?:string, area?:string, dots?:boolean, glow?:boolean}>} o.series
 * @param {[number,number]} o.yRange
 * @param {number|null} o.nowX 现在落在第几根（画一条竖线 + 把右边压暗）
 * @param {Array<{y0:number,y1:number,color:string}>} [o.bands]
 * @param {string[]} [o.zoneLabels] 左侧分区文字（紫外线 / 风级）
 * @param {Array<{x:number,label:string}>} [o.xLabels]
 * @param {boolean} [o.hideY] 不画右侧刻度
 */
export function lineChart(o) {
  const padL = 10;
  const padR = o.hideY ? 10 : 34;
  const padT = 8;
  const padB = o.xLabels?.length ? 20 : 8;
  const [yMin, yMax] = o.yRange;
  const n = Math.max(2, o.series[0]?.pts.length ?? 2);
  const px = (i) => padL + (i / (n - 1)) * (o.w - padL - padR);
  const py = (v) => padT + (1 - (v - yMin) / (yMax - yMin || 1)) * (o.h - padT - padB);
  const ticks = o.hideY ? [] : niceTicks(yMin, yMax, 4);

  const parts = [];
  parts.push(`<svg class="wx-chart" viewBox="0 0 ${o.w} ${o.h}" preserveAspectRatio="none" aria-hidden="true">`);

  // 浅网格
  for (const t of ticks) {
    parts.push(
      `<line x1="${padL}" x2="${o.w - padR}" y1="${py(t).toFixed(1)}" y2="${py(t).toFixed(1)}" class="wx-grid"/>`,
    );
  }
  // 分区色带
  for (const b of o.bands ?? []) {
    const y0 = py(b.y1);
    const y1 = py(b.y0);
    parts.push(
      `<rect x="${padL}" y="${y0.toFixed(1)}" width="${o.w - padL - padR}" height="${Math.max(0, y1 - y0).toFixed(1)}" fill="${b.color}"/>`,
    );
  }
  // 「现在」之后的区域压暗 + 斜纹（macOS 的未来时段）
  if (o.nowX != null && o.nowX < n - 1) {
    const x = px(o.nowX);
    parts.push(
      `<rect x="${x.toFixed(1)}" y="${padT}" width="${(o.w - padR - x).toFixed(1)}" height="${o.h - padT - padB}" fill="url(#wxHatch)" opacity=".5"/>`,
    );
    parts.push(`<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${padT}" y2="${o.h - padB}" class="wx-now"/>`);
  }
  for (const s of o.series) {
    const pts = s.pts.map(([i, v]) => [px(i), py(v)]);
    const d = smooth(pts);
    if (s.area) {
      const area = `${d}L${pts.at(-1)[0].toFixed(2)} ${(o.h - padB).toFixed(2)}L${pts[0][0].toFixed(2)} ${(o.h - padB).toFixed(2)}Z`;
      parts.push(`<path d="${area}" fill="${s.area}"/>`);
    }
    parts.push(
      `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width ?? 2.2}" stroke-linecap="round" ${
        s.dash ? `stroke-dasharray="${s.dash}"` : ""
      }/>`,
    );
    if (s.dots) {
      for (const [x, y] of pts)
        parts.push(`<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="1.9" fill="${s.color}"/>`);
    }
  }
  // 左侧分区文字 / 右侧刻度 / 底部时间
  (o.zoneLabels ?? []).forEach((text, i) => {
    const y = padT + ((i + 0.5) / o.zoneLabels.length) * (o.h - padT - padB);
    parts.push(`<text x="${padL + 1}" y="${(y + 3).toFixed(1)}" class="wx-ax">${esc(text)}</text>`);
  });
  for (const t of ticks) {
    parts.push(`<text x="${o.w - padR + 6}" y="${(py(t) + 3).toFixed(1)}" class="wx-ax">${t}</text>`);
  }
  const xs = (o.xLabels ?? []).map((l) => px(l.x));
  (o.xLabels ?? []).forEach((l, i) => {
    const anchor = i === 0 ? "start" : i === xs.length - 1 ? "end" : "middle";
    const x = i === 0 ? padL : i === xs.length - 1 ? o.w - padR : xs[i];
    parts.push(`<text x="${x.toFixed(1)}" y="${o.h - 5}" class="wx-ax" text-anchor="${anchor}">${esc(l.label)}</text>`);
  });
  parts.push("</svg>");
  return parts.join("");
}

/** 曲线图底下叠的柱状图（降水）。 */
export function barsOver(spec) {
  const { w, h, values, nowX, color = "#3fa9ff", padB = 20, max } = spec;
  const padL = 10;
  const padR = 30;
  const n = values.length;
  const top = max ?? Math.max(...values, 0.1);
  const bw = (w - padL - padR) / n - 1.4;
  const parts = [`<svg class="wx-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">`];
  values.forEach((v, i) => {
    const x = padL + (i / (n - 1)) * (w - padL - padR) - bw / 2;
    const bh = (v / top) * (h - padB - 10);
    if (bh < 0.6) return;
    parts.push(
      `<rect x="${x.toFixed(1)}" y="${(h - padB - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${Math.min(2, bw / 2).toFixed(1)}" fill="${i > nowX ? "url(#wxFuture)" : color}"/>`,
    );
  });
  parts.push("</svg>");
  return parts.join("");
}

/** 太阳弧：一天里太阳的高度。 */
export function sunArc({ w, h, sunrise, sunset, now }) {
  const padX = 26;
  const baseY = h - 26;
  const top = 26;
  const span = sunset - sunrise;
  const at = (t) => {
    const f = Math.min(1, Math.max(0, (t - sunrise) / span));
    const x = padX + f * (w - padX * 2);
    const y = baseY - Math.sin(Math.PI * f) * (baseY - top);
    return [x, y];
  };
  const pts = [];
  for (let f = 0; f <= 1.0001; f += 0.05) pts.push(at(sunrise + f * span));
  const [nx, ny] = at(now);
  const inDay = now >= sunrise && now <= sunset;
  return `<svg class="wx-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <line x1="0" x2="${w}" y1="${baseY}" y2="${baseY}" class="wx-grid"/>
    <path d="${smooth(pts)}L${w - padX} ${baseY}L${padX} ${baseY}Z" fill="url(#wxSunFill)"/>
    <path d="${smooth(pts)}" fill="none" stroke="#dfe8f5" stroke-width="2.2" stroke-linecap="round"/>
    <circle cx="${at(sunrise)[0]}" cy="${at(sunrise)[1]}" r="2.4" fill="#dfe8f5"/>
    <circle cx="${at(sunset)[0]}" cy="${at(sunset)[1]}" r="2.4" fill="#dfe8f5"/>
    <circle cx="${nx}" cy="${ny}" r="${inDay ? 6 : 4.5}" fill="${inDay ? "#ffd60a" : "none"}" stroke="#ffd60a" stroke-width="2"/>
  </svg>`;
}

/** 气压表盘（卡片里那圈刻度，桌面 widget 同款）。 */
export function gauge({ w, h, value, min = 960, max = 1060 }) {
  const cx = w / 2;
  const cy = h * 0.56;
  const r = Math.min(w, h) * 0.34;
  const ticks = [];
  for (let i = 0; i <= 24; i += 1) {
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
    ${ticks.filter((_, i) => i > 2 && i < 22).join("")}
    <line x1="${cx}" y1="${cy}" x2="${(cx + Math.cos(a) * (r - 16)).toFixed(1)}" y2="${(cy + Math.sin(a) * (r - 16)).toFixed(1)}" class="wx-gauge-needle"/>
    <circle cx="${cx}" cy="${cy}" r="2.4" class="wx-gauge-hub"/>
  </svg>`;
}

/** 月相盘：`phase` 0=新月 0.25=上弦 0.5=满月 0.75=下弦。 */
export function moonDisc({ size = 168, phase = 0.85 }) {
  const r = size / 2 - 4;
  const c = size / 2;
  const p = ((phase % 1) + 1) % 1;
  const uid = `wxMoon${Math.round(p * 1000)}${Math.round(size)}`;
  const waxing = p < 0.5;
  const k = Math.cos(2 * Math.PI * p); // 新月 +1、满月 -1
  const rx = Math.max(0.01, Math.abs(k) * r * 0.99);
  const gibbous = k < 0;
  // 亮的那半边：上弦亮右、下弦亮左；明暗分界是 rx 控制的一段椭圆弧。
  const limbSweep = waxing ? 1 : 0;
  const termSweep = waxing ? (gibbous ? 1 : 0) : gibbous ? 0 : 1;
  const litPath = `M${c} ${c - r}A${r} ${r} 0 0 ${limbSweep} ${c} ${c + r}A${rx} ${r} 0 0 ${termSweep} ${c} ${c - r}Z`;
  return `<svg class="wx-moon" viewBox="0 0 ${size} ${size}" aria-hidden="true">
    <defs>
      <radialGradient id="${uid}Ball" cx="38%" cy="32%" r="72%">
        <stop offset="0" stop-color="#f4f7fa"/><stop offset=".6" stop-color="#cfd9e3"/><stop offset="1" stop-color="#96a4b1"/>
      </radialGradient>
      <clipPath id="${uid}Clip"><path d="${litPath}"/></clipPath>
      <filter id="wxMoonSoft"><feGaussianBlur stdDeviation="1.4"/></filter>
    </defs>
    <circle cx="${c}" cy="${c}" r="${r}" fill="#232e3b"/>
    <circle cx="${c}" cy="${c}" r="${r}" fill="#ffffff" opacity=".04"/>
    <path d="${litPath}" fill="url(#${uid}Ball)"/>
    <g clip-path="url(#${uid}Clip)" fill="#7e8c99" opacity=".3" filter="url(#wxMoonSoft)">
      <ellipse cx="${c - r * 0.3}" cy="${c - r * 0.26}" rx="${r * 0.26}" ry="${r * 0.22}"/>
      <ellipse cx="${c + r * 0.24}" cy="${c + r * 0.12}" rx="${r * 0.19}" ry="${r * 0.16}"/>
      <ellipse cx="${c - r * 0.12}" cy="${c + r * 0.4}" rx="${r * 0.21}" ry="${r * 0.15}"/>
    </g>
  </svg>`;
}

/** 月相时间轴（30 天刻度 + 今天）。 */
export function moonTrack({ w = 380, h = 34, phases, labels }) {
  const parts = [`<svg class="wx-moontrack" viewBox="0 0 ${w} ${h}" aria-hidden="true">`];
  const n = phases.length;
  phases.forEach((p, i) => {
    const x = 8 + (i / (n - 1)) * (w - 16);
    const tall = i % 7 === 0;
    const lit = (1 - Math.cos(p * 2 * Math.PI)) / 2;
    parts.push(
      `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${tall ? 4 : 10}" y2="${h - 10}" stroke="rgba(255,255,255,${(0.18 + lit * 0.5).toFixed(2)})" stroke-width="1"/>`,
    );
  });
  parts.push(`<line x1="8" x2="${w - 8}" y1="${h - 8}" y2="${h - 8}" stroke="rgba(255,255,255,.16)"/>`);
  (labels ?? []).forEach((l) => {
    parts.push(
      `<text x="${(8 + (l.i / (n - 1)) * (w - 16)).toFixed(1)}" y="${h - 1}" class="wx-ax" text-anchor="middle">${esc(l.text)}</text>`,
    );
  });
  parts.push("</svg>");
  return parts.join("");
}

/** 降温 / 升温的色阶条（紫外线、AQI 图例都用它）。 */
export function ramp(stops) {
  return `linear-gradient(90deg, ${stops.map(([p, c]) => `${c} ${p}%`).join(", ")})`;
}
