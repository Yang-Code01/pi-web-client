/**
 * 天气符号（#927 / D542）：12 种彩色图标 + 卡片头的 13 个线性小图标，全部手绘 SVG。
 *
 * 色值一个都不在这里 —— 全部走 `var(--wx-*)`，真值在 `weather/skin.css` 里（整份豁免，见 D542）。
 * 渐变也一样：`fill="var(--wx-sun-a)"`、`stop-color="var(--wx-cloud-b)"` 这种写法在 Chrome / Safari 都成立。
 *
 * 另有一条硬约定：**渐变与图案只在页面顶部那一份 sprite 里定义**（`sprite()`），
 * 每个图标自带 `<defs>` 会踩两个坑 —— 重复 id 只有第一份生效，而第一份一旦落进
 * `display:none` 的容器（窄屏藏起侧栏）整页图标会一起变透明。
 */

const svg = (inner: string, extra = ""): string =>
  `<svg class="wx-glyph" viewBox="0 0 64 64" aria-hidden="true" ${extra}>${inner}</svg>`;

/** 页面顶部那份 sprite：五个渐变 + 一个斜纹图案（图表里的「未来时段」用它）。 */
export function sprite(): string {
  return `<svg width="0" height="0" aria-hidden="true" style="position:absolute">
  <defs>
    <linearGradient id="wxGradSun" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="var(--wx-sun-a)"/><stop offset="1" stop-color="var(--wx-sun-b)"/>
    </linearGradient>
    <linearGradient id="wxGradCloud" gradientUnits="userSpaceOnUse" x1="32" y1="15" x2="32" y2="45">
      <stop offset="0" stop-color="var(--wx-cloud-a)"/><stop offset="1" stop-color="var(--wx-cloud-b)"/>
    </linearGradient>
    <linearGradient id="wxGradCloudDim" gradientUnits="userSpaceOnUse" x1="32" y1="15" x2="32" y2="45">
      <stop offset="0" stop-color="var(--wx-cloud-dim-a)"/><stop offset="1" stop-color="var(--wx-cloud-dim-b)"/>
    </linearGradient>
    <linearGradient id="wxGradRain" gradientUnits="userSpaceOnUse" x1="32" y1="44" x2="32" y2="60">
      <stop offset="0" stop-color="var(--wx-rain-a)"/><stop offset="1" stop-color="var(--wx-rain-b)"/>
    </linearGradient>
    <linearGradient id="wxGradMoon" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="var(--wx-moon-a)"/><stop offset="1" stop-color="var(--wx-moon-b)"/>
    </linearGradient>
    <pattern id="wxHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="6" stroke="var(--wx-hatch)" stroke-width="1.4"/>
    </pattern>
    <linearGradient id="wxSunFill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="var(--wx-sun-fill)"/><stop offset="1" stop-color="transparent"/>
    </linearGradient>
  </defs>
</svg>`;
}

const sun = (cx = 32, cy = 30, r = 11): string => `
  <g class="wx-sun">
    <g stroke="var(--wx-sun-a)" stroke-width="3.6" stroke-linecap="round">
      <path d="M${cx} ${cy - r - 8}v-5"/><path d="M${cx} ${cy + r + 8}v5"/>
      <path d="M${cx - r - 8} ${cy}h-5"/><path d="M${cx + r + 8} ${cy}h5"/>
      <path d="M${cx - r - 6} ${cy - r - 6}l-3.6-3.6"/><path d="M${cx + r + 6} ${cy - r - 6}l3.6-3.6"/>
      <path d="M${cx - r - 6} ${cy + r + 6}l-3.6 3.6"/><path d="M${cx + r + 6} ${cy + r + 6}l3.6 3.6"/>
    </g>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#wxGradSun)"/>
  </g>`;

const moon = (cx = 34, cy = 30, r = 12): string => `
  <path d="M${cx + 6} ${cy - r}a${r} ${r} 0 1 0 ${r * 0.72} ${r * 1.62}A${r * 1.12} ${r * 1.12} 0 0 1 ${cx + 6} ${cy - r}z"
        fill="url(#wxGradMoon)"/>`;

const cloud = (dy = 0, dim = false, s = 1): string => `
  <g transform="translate(32 32) scale(${s}) translate(-32 ${-32 + dy})" fill="url(#${dim ? "wxGradCloudDim" : "wxGradCloud"})">
    <circle cx="22" cy="35" r="8.6"/><circle cx="33" cy="30.5" r="10.4"/>
    <circle cx="44" cy="35" r="8.2"/><rect x="20" y="34" width="26" height="9.6" rx="4.8"/>
  </g>`;

const drops = (n = 3, y = 48): string => {
  const xs = n === 1 ? [32] : n === 2 ? [27, 37] : [25, 33, 41];
  return xs
    .map(
      (x, i) =>
        `<path d="M${x + 1} ${y + (i % 2) * 2}l-1.6 7" stroke="url(#wxGradRain)" stroke-width="3.4" stroke-linecap="round"/>`,
    )
    .join("");
};

const flakes = (n = 3): string => {
  const xs = n === 2 ? [27, 37] : [25, 33, 41];
  return xs
    .map(
      (x) =>
        `<g stroke="var(--wx-flake)" stroke-width="2" stroke-linecap="round" opacity=".95"><path d="M${x} 47.5v7"/><path d="M${x - 2.6} 49.3l5.2 3.4"/><path d="M${x + 2.6} 49.3l-5.2 3.4"/></g>`,
    )
    .join("");
};

const bolt = `<path d="M36 43l-8 12h6.4l-3.2 9 10.2-13.4h-6.2l4.2-7.6z" fill="var(--wx-bolt)"/>`;

const fogLines = `
  <g stroke="var(--wx-fog)" stroke-width="3.4" stroke-linecap="round" opacity=".92">
    <path d="M16 28h32"/><path d="M12 38h40"/><path d="M20 48h24"/>
  </g>`;

/** 一个符号名 → SVG。名字是 `GLYPH_OF_CODE` 的值。 */
const GLYPHS: Record<string, () => string> = {
  clear: () => svg(sun()),
  clearNight: () => svg(`${moon()}<circle class="wx-star" cx="20" cy="18" r="1.6"/>`),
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

/** WMO weather_code → 符号名（与 macOS 的分档一致）。 */
export const GLYPH_OF_CODE: Readonly<Record<number, string>> = {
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

/** 晴 / 少云在夜里换成月亮那一组，其余不变。 */
const NIGHT: Readonly<Record<string, string>> = { clear: "clearNight", partly: "partlyNight" };

export function glyphName(code: number, isDay = 1): string {
  const name = GLYPH_OF_CODE[code] ?? "cloudy";
  return !isDay && NIGHT[name] ? NIGHT[name] : name;
}

export function glyph(code: number, isDay = 1): string {
  return (GLYPHS[glyphName(code, isDay)] ?? GLYPHS.cloudy)();
}

/**
 * 「需要你」栏那颗按钮里的小符号。**不用渐变**：sprite 在面板窗口里，面板没开时
 * `url(#wxGradCloud)` 谁都解析不到 —— 图标会整个隐身（只剩那枚蓝底）。所以这里用实色，
 * 贴在那枚深蓝小底上，两套主题都看得清。
 */
export function dockGlyph(code: number, isDay = 1): string {
  const name = glyphName(code, isDay);
  const cloud = `<g fill="var(--wx-cloud-a)"><circle cx="26" cy="37" r="8.4"/><circle cx="37" cy="32" r="10.4"/><circle cx="47" cy="38" r="8"/><rect x="23" y="36" width="28" height="9.4" rx="4.7"/></g>`;
  const drops = `<g stroke="var(--wx-rain-a)" stroke-width="3.2" stroke-linecap="round"><path d="M30 49l-1.4 6"/><path d="M38 49l-1.4 6"/><path d="M46 49l-1.4 6"/></g>`;
  const flakes = `<g fill="var(--wx-flake)"><circle cx="30" cy="52" r="2.4"/><circle cx="38" cy="55" r="2.4"/><circle cx="46" cy="52" r="2.4"/></g>`;
  if (name === "clear" || name === "clearNight") {
    const day = name === "clear";
    const body = day
      ? `<circle cx="32" cy="32" r="12" fill="var(--wx-sun-a)"/><g stroke="var(--wx-sun-b)" stroke-width="3.4" stroke-linecap="round"><path d="M32 10v6"/><path d="M32 48v6"/><path d="M10 32h6"/><path d="M48 32h6"/><path d="M17 17l4.2 4.2"/><path d="M42.8 42.8L47 47"/><path d="M17 47l4.2-4.2"/><path d="M42.8 21.2L47 17"/></g>`
      : `<path d="M38 14a13 13 0 1 0 9.4 22.4A15 15 0 0 1 38 14z" fill="var(--wx-moon-a)"/>`;
    return `<svg class="wx-glyph" viewBox="0 0 64 64" aria-hidden="true">${body}</svg>`;
  }
  const extra =
    name === "rain" || name === "heavyRain" || name === "drizzle" || name === "thunder"
      ? drops
      : name === "snow" || name === "sleet"
        ? flakes
        : "";
  return `<svg class="wx-glyph" viewBox="0 0 64 64" aria-hidden="true">${cloud}${extra}</svg>`;
}

const CONDITION_TEXT: Readonly<Record<string, string>> = {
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

/** 侧栏城市卡那层「照片感」底色只要三档：雨 / 雪 / 晴（其余维持玻璃底）。 */
export function backdropOf(code: number): string {
  const name = glyphName(code);
  if (name === "snow") return "snow";
  if (name === "rain" || name === "heavyRain" || name === "drizzle" || name === "thunder" || name === "sleet")
    return "rain";
  return name === "clear" || name === "partly" ? "clear" : "";
}

/** 天气文字（要过 `tr()`，调用方自己包）。 */
export function conditionKey(code: number, isDay = 1): string {
  return CONDITION_TEXT[glyphName(code, isDay)] ?? conditionKey(3, isDay);
}

/* ---------------------------------------------------------------- 卡片头小图标 */

const line = (d: string): string =>
  `<svg class="wx-mini" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${d}</g></svg>`;

export const MINI: Readonly<Record<string, string>> = {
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
  home: line('<path d="M2.6 7.4 8 2.8l5.4 4.6"/><path d="M4.2 6.6v6.6h7.6V6.6"/><path d="M6.8 13.2V9.8h2.4v3.4"/>'),
};

export function mini(name: string): string {
  return MINI[name] ?? MINI.cloud;
}
