/**
 * 天气图标：手绘 SVG，照 macOS 天气的彩色符号复刻（原型用）。
 *
 * 两条约定：
 * - 彩色只在这份文件里出现（正式实现会整份搬进 `web/src/weather/skin.css` + 这里的 path 数据）；
 * - 一个函数 = 一种天气，`glyph(code, isDay)` 把 WMO weather_code 映射过去，
 *   等价关系写在 `GLYPH_OF_CODE` 里，单测直接对这张表断言。
 */

const svg = (inner, extra = "") =>
  `<svg class="wx-glyph" viewBox="0 0 64 64" aria-hidden="true" ${extra}>${inner}</svg>`;

const sun = (cx = 32, cy = 30, r = 11) => `
  <g class="g-sun">
    <g stroke="url(#wxSun)" stroke-width="3.6" stroke-linecap="round">
      <path d="M${cx} ${cy - r - 8}v-5"/><path d="M${cx} ${cy + r + 8}v5"/>
      <path d="M${cx - r - 8} ${cy}h-5"/><path d="M${cx + r + 8} ${cy}h5"/>
      <path d="M${cx - r - 6} ${cy - r - 6}l-3.6-3.6"/><path d="M${cx + r + 6} ${cy - r - 6}l3.6-3.6"/>
      <path d="M${cx - r - 6} ${cy + r + 6}l-3.6 3.6"/><path d="M${cx + r + 6} ${cy + r + 6}l3.6 3.6"/>
    </g>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#wxSun)"/>
  </g>`;

const moon = (cx = 34, cy = 30, r = 12) => `
  <path d="M${cx + 6} ${cy - r}a${r} ${r} 0 1 0 ${r * 0.72} ${r * 1.62}A${r * 1.12} ${r * 1.12} 0 0 1 ${cx + 6} ${cy - r}z"
        fill="url(#wxMoon)"/>`;

const cloud = (dy = 0, dim = false, s = 1) => `
  <g transform="translate(32 32) scale(${s}) translate(-32 ${-32 + dy})" fill="url(#${dim ? "wxCloudDim" : "wxCloud"})">
    <circle cx="22" cy="35" r="8.6"/><circle cx="33" cy="30.5" r="10.4"/>
    <circle cx="44" cy="35" r="8.2"/><rect x="20" y="34" width="26" height="9.6" rx="4.8"/>
  </g>`;

const drops = (n = 3, y = 48) => {
  const xs = n === 1 ? [32] : n === 2 ? [27, 37] : [25, 33, 41];
  return xs
    .map(
      (x, i) =>
        `<path d="M${x + 1} ${y + (i % 2) * 2}l-1.6 7" stroke="url(#wxRain)" stroke-width="3.4" stroke-linecap="round"/>`,
    )
    .join("");
};

const flakes = (n = 3) => {
  const xs = n === 2 ? [27, 37] : [25, 33, 41];
  return xs
    .map(
      (x) =>
        `<g stroke="#eef7ff" stroke-width="2" stroke-linecap="round" opacity=".95"><path d="M${x} 47.5v7"/><path d="M${x - 2.6} 49.3l5.2 3.4"/><path d="M${x + 2.6} 49.3l-5.2 3.4"/></g>`,
    )
    .join("");
};

const bolt = `<path d="M36 43l-8 12h6.4l-3.2 9 10.2-13.4h-6.2l4.2-7.6z" fill="#ffd60a"/>`;

const fogLines = `
  <g stroke="#dfe9f4" stroke-width="3.4" stroke-linecap="round" opacity=".92">
    <path d="M16 28h32"/><path d="M12 38h40"/><path d="M20 48h24"/>
  </g>`;

/** 一个 code / 昼夜 → 图标 SVG。 */
const T = {
  clear: () => svg(sun()),
  clearNight: () => svg(`${moon()}<circle cx="20" cy="18" r="1.6" fill="#fff" opacity=".8"/>`),
  partly: () => svg(`${sun(24, 24, 9)}${cloud(6)}`),
  partlyNight: () => svg(`${moon(24, 22, 10)}${cloud(7)}`),
  cloudy: () => svg(`${sun(20, 22, 8)}${cloud(4, true)}`),
  overcast: () => svg(`${cloud(-2, true)}${cloud(6)}`),
  fog: () => svg(`${cloud(-8, true, 0.86)}${fogLines}`),
  drizzle: () => svg(`${cloud(-4)}${drops(2, 46)}`),
  rain: () => svg(`${cloud(-4)}${drops(3, 46)}`),
  heavyRain: () => svg(`${cloud(-6)}${drops(3, 44)}${drops(3, 54)}`),
  thunder: () => svg(`${cloud(-6, true)}${bolt}${drops(2, 56)}`),
  snow: () => svg(`${cloud(-4)}${flakes(3)}`),
  sleet: () => svg(`${cloud(-4)}${drops(1, 46)}${flakes(2)}`),
};

/** WMO code → 图标名。与 macOS 的分档一致。 */
export const GLYPH_OF_CODE = {
  0: "clear",
  1: "partly",
  2: "partly",
  3: "overcast",
  45: "fog",
  48: "fog",
  51: "drizzle",
  53: "drizzle",
  55: "drizzle",
  56: "sleet",
  57: "sleet",
  61: "rain",
  63: "rain",
  65: "heavyRain",
  66: "sleet",
  67: "sleet",
  71: "snow",
  73: "snow",
  75: "snow",
  77: "snow",
  80: "rain",
  81: "rain",
  82: "heavyRain",
  85: "snow",
  86: "snow",
  95: "thunder",
  96: "thunder",
  99: "thunder",
};

/** 昼夜：晴 / 少云 在夜里换成月亮那一组，其余不变。 */
const NIGHT = { clear: "clearNight", partly: "partlyNight" };

export function glyph(code, isDay = 1) {
  const name = GLYPH_OF_CODE[code] ?? "cloudy";
  const final = !isDay && NIGHT[name] ? NIGHT[name] : name;
  return T[final]();
}

/** 文字版：给 aria-label / 侧栏用。 */
export const CONDITION_TEXT = {
  clear: "晴",
  clearNight: "晴",
  partly: "多云",
  partlyNight: "多云",
  cloudy: "多云",
  overcast: "阴",
  fog: "雾",
  drizzle: "毛毛雨",
  rain: "雨",
  heavyRain: "大雨",
  thunder: "雷暴",
  snow: "雪",
  sleet: "雨夹雪",
};

export function conditionName(code, isDay = 1) {
  const name = GLYPH_OF_CODE[code] ?? "cloudy";
  const final = !isDay && NIGHT[name] ? NIGHT[name] : name;
  return CONDITION_TEXT[final] ?? "多云";
}

/* ---------------------------------------------------------------- 小图标（卡片头，线性单色） */

const line = (d, extra = "") =>
  `<svg class="wx-mini" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</g></svg>`;

export const MINI = {
  wind: line(
    '<path d="M2.5 6h6.2a1.9 1.9 0 1 0-1.9-1.9"/><path d="M2.5 9.2h8.6a1.8 1.8 0 1 1-1.8 1.8"/><path d="M2.5 12.4h3.6"/>',
  ),
  moon: line('<path d="M11.4 2.6a5.6 5.6 0 1 0 2 7.6 4.6 4.6 0 0 1-2-7.6z"/>'),
  cloud: line('<path d="M4.4 11.6h7.1a2.5 2.5 0 0 0 .2-5 3.4 3.4 0 0 0-6.5.6 2.2 2.2 0 0 0-.8 4.4z"/>'),
  sunrise: line(
    '<path d="M2.2 11.4h11.6"/><path d="M8 2.6v3.2"/><path d="M4.2 8.4 6 6.6"/><path d="M11.8 8.4 10 6.6"/><path d="M4.6 11.4a3.4 3.4 0 0 1 6.8 0"/>',
  ),
  sun: line(
    '<circle cx="8" cy="8" r="2.9"/><path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1 1M11.5 11.5l1 1M12.5 3.5l-1 1M4.5 11.5l-1 1"/>',
  ),
  feels: line('<path d="M9.2 9.4V4a1.2 1.2 0 0 0-2.4 0v5.4a2.6 2.6 0 1 0 2.4 0z"/><path d="M8 6.4v4.2"/>'),
  average: line('<path d="M2.4 12.4h11.2"/><path d="M4.6 9.6v-2M7.4 9.6V5.4M10.2 9.6V7.2"/>'),
  precip: line('<path d="M8 2.4c2.2 2.9 3.6 4.7 3.6 6.6a3.6 3.6 0 1 1-7.2 0C4.4 7.1 5.8 5.3 8 2.4z"/>'),
  visibility: line(
    '<path d="M1.6 8S3.9 3.9 8 3.9 14.4 8 14.4 8 12.1 12.1 8 12.1 1.6 8 1.6 8z"/><circle cx="8" cy="8" r="1.9"/>',
  ),
  humidity: line(
    '<path d="M8 2.6c2 2.6 3.2 4.2 3.2 5.9a3.2 3.2 0 1 1-6.4 0c0-1.7 1.2-3.3 3.2-5.9z"/><path d="M6.6 9.4a1.6 1.6 0 0 0 1.6 1.6"/>',
  ),
  pressure: line('<circle cx="8" cy="8" r="5.6"/><path d="M8 8l2.4-2"/><path d="M2.4 8h1"/><path d="M12.6 8h1"/>'),
  map: line('<path d="M2.4 4.4 6 2.9l4 1.6 3.6-1.5v9.2l-3.6 1.5-4-1.6-3.6 1.5z"/><path d="M6 2.9v9.2M10 4.5v9.1"/>'),
};

export const mini = (name) => MINI[name] ?? MINI.cloud;
