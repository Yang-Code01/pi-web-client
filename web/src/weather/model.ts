/**
 * 天气面板的纯数据换算（#927 / D541）：CN AQI、风力等级、风向、时间话术、月相名、温度区间比例。
 *
 * 这里一律不碰 DOM 与网络 —— 图表、浮层、地图都从这几个函数拿「要显示的值」，
 * `bridge/tests/weather-unit.mjs` 直接对它们断言。
 *
 * 色值：AQI 是一组**数据色标**（空气质量分级本身就规定了几种颜色），
 * 所以它跟天气面板的其它色值一样，算在 `weather/skin.css` 那份整份豁免里，见 D541。
 */
import { tr } from "../i18n/index.ts";

export interface AirPoint {
  pm2_5?: number;
  pm10?: number;
  sulphur_dioxide?: number;
  nitrogen_dioxide?: number;
  carbon_monoxide?: number;
  ozone?: number;
}

/* ---------------------------------------------------------------- AQI（HJ 633-2012） */

interface Band {
  i: [number, number];
  pm25: [number, number];
  pm10: [number, number];
  so2: [number, number];
  no2: [number, number];
  co: [number, number];
  o3: [number, number];
}

const AQI_BANDS: Band[] = [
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
export function iaqi(key: Exclude<keyof Band, "i">, conc: number | undefined): number {
  if (conc == null || !Number.isFinite(conc) || conc < 0) return 0;
  for (const band of AQI_BANDS) {
    const [c0, c1] = band[key];
    const [i0, i1] = band.i;
    if (conc <= c1) return Math.round(i0 + ((i1 - i0) / (c1 - c0 || 1)) * (conc - c0));
  }
  return 500;
}

/**
 * 中国 AQI：六项里最大的 IAQI（截图图例就是 `AQI (CN)`）。
 * 单位：pm2_5 / pm10 / so2 / no2 / o3 是 微克每立方米；co 也是 微克每立方米，表里用 mg/m³，进来先除 1000。
 */
export function cnAqi(air: AirPoint | null | undefined): number | null {
  if (!air) return null;
  const values = [
    iaqi("pm25", air.pm2_5),
    iaqi("pm10", air.pm10),
    iaqi("so2", air.sulphur_dioxide),
    iaqi("no2", air.nitrogen_dioxide),
    iaqi("co", air.carbon_monoxide == null ? undefined : air.carbon_monoxide / 1000),
    iaqi("o3", air.ozone),
  ];
  return Math.max(...values);
}

/** AQI 色标（HJ 633 的分级色，做了与深色玻璃相配的微调）。 */
export const AQI_STOPS: readonly (readonly [number, string])[] = [
  [0, "#3ddc63"],
  [50, "#9ede3f"],
  [100, "#ffd036"],
  [150, "#ff8a3d"],
  [200, "#ff5a4d"],
  [300, "#c6407a"],
  [500, "#8b2a53"],
];

export function aqiColor(aqi: number | null): string {
  if (aqi == null) return "#5c6b7a";
  for (let i = 1; i < AQI_STOPS.length; i += 1) {
    const [a1, c1] = AQI_STOPS[i];
    if (aqi <= a1) {
      const [a0, c0] = AQI_STOPS[i - 1];
      return mix(c0, c1, (aqi - a0) / (a1 - a0 || 1));
    }
  }
  return AQI_STOPS.at(-1)![1];
}

export function aqiLevel(aqi: number | null): string {
  if (aqi == null) return "—";
  if (aqi <= 50) return tr("优");
  if (aqi <= 100) return tr("良");
  if (aqi <= 150) return tr("轻度污染");
  if (aqi <= 200) return tr("中度污染");
  if (aqi <= 300) return tr("重度污染");
  return tr("严重污染");
}

function mix(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const k = Math.min(1, Math.max(0, t));
  const p = pa.map((v, i) => Math.round(v + (pb[i] - v) * k));
  return `#${p.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/* ---------------------------------------------------------------- 风 */

/** 蒲福风级的下界（m/s）：0–12 级。 */
const BEAUFORT = [0.3, 1.6, 3.4, 5.5, 8, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];

export function windLevel(ms: number | undefined): number {
  if (ms == null || !Number.isFinite(ms)) return 0;
  const i = BEAUFORT.findIndex((v) => ms < v);
  return i === -1 ? 12 : i;
}

const DIRS = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];

/** 风向文字（`wind_direction_10m` 是风的来向）。 */
export function windDir(deg: number | undefined): string {
  if (deg == null || !Number.isFinite(deg)) return "—";
  return tr(DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]);
}

/* ---------------------------------------------------------------- 时间话术 */

const DAYPARTS: readonly (readonly [number, string])[] = [
  [0, "凌晨"],
  [6, "早上"],
  [9, "上午"],
  [12, "中午"],
  [13, "下午"],
  [18, "晚上"],
];

/** `凌晨` / `早上` / … —— 拆出来给「现在，晚上11:14」这类句子用。 */
export function dayPart(hour: number): string {
  let out = DAYPARTS[0][1];
  for (const [from, name] of DAYPARTS) if (hour >= from) out = name;
  return tr(out);
}

/** `凌晨12时` / `早上6:51`（中文）；en / ja 由 `tr` 的模板决定顺序。 */
export function clockText(iso: string | undefined, withMinutes = false): string {
  if (!iso) return "";
  const time = iso.includes("T") ? iso.split("T")[1] : iso;
  const [h, m] = time.split(":").map(Number);
  const hour12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  if (!withMinutes) return tr("{part}{h}时", { part: dayPart(h), h: hour12 });
  return tr("{part}{h}:{m}", { part: dayPart(h), h: hour12, m: String(m).padStart(2, "0") });
}

export const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
/** 长写法（日期行用）：macOS 那行是「2026年12月5日 星期六」，周条里仍是「周六」。 */
export const WEEK_LONG = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

export function dayName(iso: string, todayIso: string): string {
  if (iso === todayIso) return tr("今天");
  const t = new Date(`${iso}T00:00:00`);
  const d = new Date(`${todayIso}T00:00:00`);
  const diff = Math.round((t.getTime() - d.getTime()) / 86_400_000);
  if (diff === 1) return tr("明天");
  return tr(WEEK[t.getDay()]);
}

/** `2026年12月5日 星期六` */
export function dateLine(iso: string): string {
  const t = new Date(`${iso}T00:00:00`);
  return tr("{y}年{m}月{d}日 {week}", {
    y: t.getFullYear(),
    m: t.getMonth() + 1,
    d: t.getDate(),
    week: tr(WEEK_LONG[t.getDay()]),
  });
}

/* ---------------------------------------------------------------- 月相 */

const MOON_NAMES: readonly (readonly [number, string])[] = [
  [0.03, "新月"],
  [0.22, "娥眉月"],
  [0.28, "上弦月"],
  [0.47, "盈凸月"],
  [0.53, "满月"],
  [0.72, "亏凸月"],
  [0.78, "下弦月"],
  [0.97, "残月"],
];

export function moonName(phase: number | undefined): string {
  if (phase == null || !Number.isFinite(phase)) return "—";
  for (const [edge, name] of MOON_NAMES) if (phase <= edge) return tr(name);
  return tr("新月");
}

/* ---------------------------------------------------------------- 其它 */

export function uvLevel(v: number | undefined | null): string {
  if (v == null) return tr("低");
  if (v < 3) return tr("低");
  if (v < 6) return tr("中等");
  if (v < 8) return tr("高");
  if (v < 11) return tr("非常高");
  return tr("极高");
}

/** 从某一格起取 N 个索引（小时条 / 图表都用它）。 */
export function sliceHours(length: number, from: number, count: number): number[] {
  const out: number[] = [];
  for (let i = from; i < from + count && i < length; i += 1) out.push(i);
  return out;
}

export function round(n: number | undefined, digits = 0): number {
  if (n == null || !Number.isFinite(n)) return 0;
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

/** 温度区间条的相对位置（0..1）。 */
export function rangeFrac(v: number, lo: number, hi: number): number {
  if (hi - lo < 0.1) return 0.5;
  return Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
}
