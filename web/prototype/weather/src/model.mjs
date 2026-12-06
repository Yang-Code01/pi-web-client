/**
 * 纯数据换算（原型里也当成正式实现的第一版草稿）：
 * CN AQI、风力等级、风向、时间话术、月相名、今天/明天。
 * 这些正是 `bridge/tests/weather-unit.mjs` 要断言的部分，所以一律不碰 DOM。
 */

/* ---------------------------------------------------------------- AQI（HJ 633-2012） */

const AQI_BANDS = [
  { i: [0, 50], pm25: [0, 35], pm10: [0, 50], so2: [0, 50], no2: [0, 40], co: [0, 2], o3: [0, 160] },
  { i: [50, 100], pm25: [35, 75], pm10: [50, 150], so2: [50, 150], no2: [40, 80], co: [2, 4], o3: [160, 200] },
  { i: [100, 150], pm25: [75, 115], pm10: [150, 250], so2: [150, 475], no2: [80, 180], co: [4, 14], o3: [200, 300] },
  { i: [150, 200], pm25: [115, 150], pm10: [250, 350], so2: [475, 800], no2: [180, 280], co: [14, 24], o3: [300, 400] },
  {
    i: [200, 300],
    pm25: [150, 250],
    pm10: [350, 420],
    so2: [800, 1600],
    no2: [280, 565],
    co: [24, 36],
    o3: [400, 800],
  },
  {
    i: [300, 400],
    pm25: [250, 350],
    pm10: [420, 500],
    so2: [1600, 2100],
    no2: [565, 750],
    co: [36, 48],
    o3: [800, 1000],
  },
  {
    i: [400, 500],
    pm25: [350, 500],
    pm10: [500, 600],
    so2: [2100, 2620],
    no2: [750, 940],
    co: [48, 60],
    o3: [1000, 1200],
  },
];

/** 单项 IAQI；浓度超出表头就按 500 封顶。 */
function iaqi(key, conc) {
  if (!Number.isFinite(conc) || conc < 0) return 0;
  for (const band of AQI_BANDS) {
    const [c0, c1] = band[key];
    const [i0, i1] = band.i;
    if (conc <= c1) return Math.round(i0 + ((i1 - i0) / (c1 - c0 || 1)) * (conc - c0));
  }
  return 500;
}

/**
 * 中国 AQI：取六项里最大的 IAQI（截图图例就写 AQI (CN)）。
 * 单位：pm2_5 / pm10 / so2 / no2 / o3 是 µg/m³，co 也是 µg/m³ —— 表里 CO 用 mg/m³，进来先除 1000。
 */
export function cnAqi(air) {
  if (!air) return null;
  const values = [
    iaqi("pm25", air.pm2_5),
    iaqi("pm10", air.pm10),
    iaqi("so2", air.sulphur_dioxide),
    iaqi("no2", air.nitrogen_dioxide),
    iaqi("co", air.carbon_monoxide == null ? NaN : air.carbon_monoxide / 1000),
    iaqi("o3", air.ozone),
  ];
  return Math.max(...values.filter((v) => Number.isFinite(v)), 0);
}

export const AQI_STOPS = [
  [0, "#3ddc63"],
  [50, "#9ede3f"],
  [100, "#ffd036"],
  [150, "#ff8a3d"],
  [200, "#ff5a4d"],
  [300, "#c6407a"],
  [500, "#8b2a53"],
];

export function aqiColor(aqi) {
  if (aqi == null) return "#5c6b7a";
  const stops = AQI_STOPS;
  for (let i = 1; i < stops.length; i += 1) {
    if (aqi <= stops[i][0]) {
      const [a0, c0] = stops[i - 1];
      const [a1, c1] = stops[i];
      return mix(c0, c1, (aqi - a0) / (a1 - a0 || 1));
    }
  }
  return stops.at(-1)[1];
}

export function aqiLevel(aqi) {
  if (aqi == null) return "—";
  if (aqi <= 50) return "优";
  if (aqi <= 100) return "良";
  if (aqi <= 150) return "轻度污染";
  if (aqi <= 200) return "中度污染";
  if (aqi <= 300) return "重度污染";
  return "严重污染";
}

function mix(a, b, t) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const p = pa.map((v, i) => Math.round(v + (pb[i] - v) * Math.min(1, Math.max(0, t))));
  return `#${p.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/* ---------------------------------------------------------------- 风 */

const BEAUFORT = [0.3, 1.6, 3.4, 5.5, 8, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];

/** 风力等级（级）。 */
export function windLevel(ms) {
  if (!Number.isFinite(ms)) return 0;
  const i = BEAUFORT.findIndex((v) => ms < v);
  return i === -1 ? 12 : i;
}

const DIRS = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];
/** 风向文字（`wind_direction_10m` 是风的来向）。 */
export function windDir(deg) {
  if (!Number.isFinite(deg)) return "—";
  return DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

/* ---------------------------------------------------------------- 时间话术 */

const DAYPARTS = [
  [0, "凌晨"],
  [6, "早上"],
  [9, "上午"],
  [12, "中午"],
  [13, "下午"],
  [18, "晚上"],
];

export function dayPart(hour) {
  let out = "晚上";
  for (const [from, name] of DAYPARTS) if (hour >= from) out = name;
  return out;
}

/** "凌晨12时" / "早上6:51" —— 跟 macOS 的写法一致。 */
export function clockText(iso, withMinutes = false) {
  if (!iso) return "";
  const [, time] = iso.includes("T") ? iso.split("T") : [null, iso];
  const [h, m] = time.split(":").map(Number);
  if (!withMinutes) return `${dayPart(h)}${h === 0 ? 12 : h > 12 ? h - 12 : h}时`;
  return `${dayPart(h)}${h === 0 ? 12 : h > 12 ? h - 12 : h}:${String(m).padStart(2, "0")}`;
}

export const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function dayName(iso, todayIso) {
  if (iso === todayIso) return "今天";
  const t = new Date(`${iso}T00:00:00`);
  const d = new Date(`${todayIso}T00:00:00`);
  const diff = Math.round((t - d) / 86_400_000);
  if (diff === 1) return "明天";
  return WEEK[t.getDay()];
}

/** 2026年12月5日 星期六 */
export function dateLine(iso) {
  const t = new Date(`${iso}T00:00:00`);
  return `${t.getFullYear()}年${t.getMonth() + 1}月${t.getDate()}日 ${WEEK[t.getDay()]}`;
}

/* ---------------------------------------------------------------- 月相 */

const MOON_NAMES = [
  [0.03, "新月"],
  [0.22, "娥眉月"],
  [0.28, "上弦月"],
  [0.47, "盈凸月"],
  [0.53, "满月"],
  [0.72, "亏凸月"],
  [0.78, "下弦月"],
  [0.97, "残月"],
];

export function moonName(phase) {
  if (!Number.isFinite(phase)) return "—";
  for (const [edge, name] of MOON_NAMES) if (phase <= edge) return name;
  return "新月";
}

/* ---------------------------------------------------------------- 其它 */

export function uvLevel(v) {
  if (v == null) return "低";
  if (v < 3) return "低";
  if (v < 6) return "中等";
  if (v < 8) return "高";
  if (v < 11) return "非常高";
  return "极高";
}

/** 把小时数组按「从当前小时起 N 个」切片。 */
export function sliceHours(hourly, fromIdx, count) {
  const out = [];
  for (let i = fromIdx; i < fromIdx + count && i < hourly.time.length; i += 1) out.push(i);
  return out;
}

export function round(n, digits = 0) {
  if (!Number.isFinite(n)) return 0;
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

/** 温度区间条的相对位置（0..1），用来画 10 天列表里那根渐变条。 */
export function rangeFrac(v, lo, hi) {
  if (hi - lo < 0.1) return 0.5;
  return Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
}
