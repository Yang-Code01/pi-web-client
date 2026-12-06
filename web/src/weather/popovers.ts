/**
 * 详情浮层的内容（#928）：11 个模块各一份，共用「周条 + 大数值 + 图表 + 摘要 + 每日比较」的骨架。
 *
 * 只有月相 / 日出 / 平均三份长得不一样（它们本来就是特形），照 macOS 的原样。
 * 所有文案过 `tr()`；色值全是 `var(--wx-*)`，真值在 skin.css。
 */
import { glyph, mini } from "./icons.ts";
import { lineChart, sunArc, moonDisc, moonTrack } from "./charts.ts";
import { clockText, dateLine, dayPart, moonName, round, uvLevel, windDir, windLevel, WEEK } from "./model.ts";
import { tr } from "../i18n/index.ts";
import type { Forecast } from "./types.ts";

const W = 380;

export type DetailKind =
  | "wind"
  | "moon"
  | "conditions"
  | "sunrise"
  | "uv"
  | "feels"
  | "average"
  | "precip"
  | "visibility"
  | "humidity"
  | "pressure";

/** 面板交给浮层的只读上下文。 */
export interface DetailState {
  F: Forecast;
  now: Date;
  today: string;
  nowHour: number;
  todayIdx: number;
  /** 这一份浮层当前选中的分段（天气状况 / 平均才有）。 */
  seg: string;
}

export interface Detail {
  title: string;
  mini: string;
  body: string;
}

const n1 = (v: number): string => `${Math.round(v)}°`;
const vals = (a: number[], from: number, to: number): number[] => a.slice(from, to);

/** 某一天在 hourly 序列里的起点（取不到就当第 0 格）。 */
function dayFrom(F: Forecast, dayIso: string): number {
  const i = F.hourly.time.findIndex((t) => t.startsWith(dayIso));
  return i < 0 ? 0 : i;
}

const X_LABELS = (): { x: number; label: string }[] => [
  { x: 0, label: tr("{part}12时", { part: dayPart(0) }) },
  { x: 6, label: tr("{part}6时", { part: dayPart(6) }) },
  { x: 12, label: tr("{part}12时", { part: dayPart(12) }) },
  { x: 18, label: tr("{part}6时", { part: dayPart(18) }) },
];

const section = (title: string, note = ""): string =>
  `<div class="wx-sect">${title ? `<h4>${title}</h4>` : ""}${note ? `<p class="wx-note">${note}</p>` : ""}</div>`;

/** 分段切换（天气状况「实际 / 体感」、平均「气温 / 降水」）。 */
const seg = (s: DetailState, items: [string, string][], extra = ""): string =>
  `<div class="wx-seg${extra}">${items
    .map(
      ([id, label], i) =>
        `<button data-seg="${id}"${s.seg === id || (!s.seg && i === 0) ? ' class="on"' : ""}>${label}</button>`,
    )
    .join("")}</div>`;

const rows = (list: [string, string][]): string =>
  `<div class="wx-rows">${list.map(([k, v]) => `<div class="wx-row"><span>${k}</span><b>${v}</b></div>`).join("")}</div>`;

/** 浮层顶部的周条 + 日期切换。 */
function weekStrip(s: DetailState, dayIdx: number): string {
  const days = s.F.daily.time;
  const from = Math.max(0, Math.min(days.length - 7, dayIdx - 3));
  const cells = days.slice(from, from + 7).map((iso, i) => {
    const idx = from + i;
    const d = new Date(`${iso}T00:00:00`);
    return `<button class="wx-wd${idx === dayIdx ? " on" : ""}" data-wd="${idx}"><span>${tr(WEEK[d.getDay()])}</span><b>${d.getDate()}</b></button>`;
  });
  return `<div class="wx-week">${cells.join("")}</div>
    <div class="wx-datenav">
      <button class="wx-chev" data-nav="-1" aria-label="${tr("前一天")}">‹</button>
      <span>${dateLine(days[dayIdx])}</span>
      <button class="wx-chev" data-nav="1" aria-label="${tr("后一天")}">›</button>
    </div>`;
}

/** 今天才画「现在之后」的斜纹。 */
function nowFrac(s: DetailState, dayIdx: number, from: number): number | null {
  if (s.F.daily.time[dayIdx] !== s.today) return null;
  return Math.max(0, Math.min(23, s.nowHour - from));
}

function wind(s: DetailState, dayIdx: number): Detail {
  const F = s.F;
  const from = dayFrom(F, F.daily.time[dayIdx]);
  const speed = vals(F.hourly.wind_speed_10m, from, from + 24);
  const gust = vals(F.hourly.wind_gusts_10m, from, from + 24);
  const maxGust = Math.max(...gust);
  const yMax = Math.max(4, Math.ceil(maxGust / 2) * 2);
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [0, yMax],
    xLabels: X_LABELS(),
    nowX: nowFrac(s, dayIdx, from),
    series: [
      { pts: speed.map((v, i) => [i, v]), color: "var(--wx-wind)", area: "var(--wx-wind-fill)", dots: true },
      { pts: gust.map((v, i) => [i, v]), color: "var(--wx-gust)", dash: "5 5", width: 1.8 },
    ],
  });
  const avg = round(speed.reduce((a, b) => a + b, 0) / Math.max(1, speed.length), 1);
  const cur = F.current;
  return {
    title: tr("风"),
    mini: "wind",
    body: `${weekStrip(s, dayIdx)}
      <div class="wx-big"><b>${tr("{level}级{dir}", { level: windLevel(cur.wind_speed_10m), dir: windDir(cur.wind_direction_10m) })}</b>
        <span>${tr("阵风: {v}米每秒", { v: round(cur.wind_gusts_10m, 1) })}</span></div>
      ${chart}
      ${section(tr("每日摘要"), tr("当前风力 {l} 级，{d}风。今天，风力为 0 至 {max} 级，阵风最高可达 {g} 米每秒。", { l: windLevel(cur.wind_speed_10m), d: windDir(cur.wind_direction_10m), max: windLevel(Math.max(...speed)), g: Math.round(maxGust) }))}
      ${section(tr("每日比较"), tr("今天的平均风速为 {v} 米每秒。", { v: avg }))}`,
  };
}

function conditions(s: DetailState, dayIdx: number): Detail {
  const F = s.F;
  const from = dayFrom(F, F.daily.time[dayIdx]);
  const temps = vals(F.hourly.temperature_2m, from, from + 24);
  const probs = vals(F.hourly.precipitation_probability, from, from + 24);
  // 「体感温度」那一档只是换一条线；轴按两条一起算，切来切去时纵轴不跳。
  const feels = s.seg === "feels";
  const shown = feels ? vals(F.hourly.apparent_temperature, from, from + 24) : temps;
  const all = [...temps, ...shown];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const yMin = Math.floor(lo - 2);
  const yMax = Math.ceil(hi + 2);
  const chart = lineChart({
    w: W,
    h: 152,
    yRange: [yMin, yMax],
    xLabels: X_LABELS(),
    nowX: nowFrac(s, dayIdx, from),
    series: [
      {
        pts: probs.map((v, i) => [i, yMin + (v / 100) * (yMax - yMin) * 0.34]),
        color: "var(--wx-prob)",
        area: "var(--wx-prob-fill)",
        width: 1.3,
      },
      { pts: shown.map((v, i) => [i, v]), color: "var(--wx-temp)", area: "var(--wx-temp-fill)", dots: true },
    ],
  });
  const code = F.daily.weather_code[dayIdx];
  const mean = F.daily.temperature_2m_mean[dayIdx];
  return {
    title: tr("天气状况"),
    mini: "cloud",
    body: `${weekStrip(s, dayIdx)}
      <div class="wx-big wx-big-row"><b>${n1(mean)}</b>${glyph(code, 1)}
        <span>${tr("最高 {hi}  最低 {lo}", { hi: n1(hi), lo: n1(lo) })}</span></div>
      <div class="wx-chartwrap">${chart}</div>
      ${seg(s, [
        ["temp", tr("实际气温")],
        ["feels", tr("体感温度")],
      ])}
      <p class="wx-note">${feels ? tr("体感温度。") : tr("实际温度。")}</p>
      ${section(tr("降水概率"), tr("今日概率: {p}%", { p: F.daily.precipitation_probability_max[dayIdx] }))}`,
  };
}

function sunrise(s: DetailState): Detail {
  const F = s.F;
  const next = Math.min(F.daily.time.length - 1, s.todayIdx + 1);
  const sunriseIso = F.daily.sunrise[next];
  const sunsetIso = F.daily.sunset[s.todayIdx];
  const sunsetNext = F.daily.sunset[next];
  const hourOf = (iso: string): number => {
    const d = new Date(iso);
    return d.getHours() + d.getMinutes() / 60;
  };
  const nowH = s.now.getHours() + s.now.getMinutes() / 60;
  const arc = sunArc({ w: W, h: 150, sunrise: hourOf(sunriseIso), sunset: hourOf(sunsetIso), now: nowH });
  const daylight = F.daily.daylight_duration[s.todayIdx];
  return {
    title: tr("日出"),
    mini: "sunrise",
    body: `<div class="wx-big"><b>${clockText(sunriseIso, true)}</b><span>${tr("明天日出")}</span></div>
      ${arc}
      <div class="wx-xlabels">${X_LABELS()
        .map((l) => `<span>${l.label}</span>`)
        .join("")}</div>
      ${rows([
        [tr("今天日出"), clockText(F.daily.sunrise[s.todayIdx], true)],
        [tr("今天日落"), clockText(sunsetIso, true)],
        [tr("总日照时间"), tr("{h} 小时 {m} 分钟", { h: Math.floor(daylight / 60), m: Math.round(daylight % 60) })],
        [tr("明天日出"), clockText(sunriseIso, true)],
        [tr("明天日落"), clockText(sunsetNext, true)],
      ])}`,
  };
}

function uv(s: DetailState, dayIdx: number): Detail {
  const F = s.F;
  const from = dayFrom(F, F.daily.time[dayIdx]);
  const series = vals(F.hourly.uv_index, from, from + 24);
  const max = Math.max(...series, F.daily.uv_index_max[dayIdx] ?? 0);
  const cur = series[Math.max(0, s.nowHour - from)] ?? 0;
  const chart = lineChart({
    w: W,
    h: 160,
    yRange: [0, Math.max(3, Math.ceil(max) + 1)],
    xLabels: X_LABELS(),
    nowX: nowFrac(s, dayIdx, from),
    zoneLabels: [tr("低"), tr("中等"), tr("高"), tr("非常高"), tr("极高")],
    series: [{ pts: series.map((v, i) => [i, v]), color: "var(--wx-uv)", area: "var(--wx-uv-fill)", dots: true }],
  });
  return {
    title: tr("紫外线指数"),
    mini: "sun",
    body: `${weekStrip(s, dayIdx)}
      <div class="wx-big"><b>${Math.round(cur)} ${uvLevel(cur)}</b><span>${tr("世界卫生组织UVI")}</span></div>
      ${chart}
      ${section("", tr("现在，{t}", { t: clockText(F.current.time, true) }))}
      ${section(tr("每日比较"), tr("今天的峰值出现在 {t}。", { t: clockText(F.hourly.time[from + Math.max(0, series.indexOf(Math.max(...series)))], true) }))}`,
  };
}

function feels(s: DetailState, dayIdx: number): Detail {
  const F = s.F;
  const from = dayFrom(F, F.daily.time[dayIdx]);
  const real = vals(F.hourly.temperature_2m, from, from + 24);
  const app = vals(F.hourly.apparent_temperature, from, from + 24);
  const all = [...real, ...app];
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [Math.floor(Math.min(...all) - 1), Math.ceil(Math.max(...all) + 1)],
    xLabels: X_LABELS(),
    nowX: nowFrac(s, dayIdx, from),
    series: [
      { pts: real.map((v, i) => [i, v]), color: "var(--wx-temp)", dots: true },
      { pts: app.map((v, i) => [i, v]), color: "var(--wx-feels)", dash: "5 4", width: 1.8 },
    ],
  });
  const diff = F.current.apparent_temperature - F.current.temperature_2m;
  return {
    title: tr("体感温度"),
    mini: "feels",
    body: `${weekStrip(s, dayIdx)}
      <div class="wx-big"><b>${n1(F.current.apparent_temperature)}</b><span>${tr("比实际温度{dir} {v}°", { dir: diff >= 0 ? tr("高") : tr("低"), v: round(Math.abs(diff), 1) })}</span></div>
      ${chart}
      ${section(tr("每日摘要"), tr("白天体感温度比实际温度{dir}约 {v}°。", { dir: app[12] >= real[12] ? tr("高") : tr("低"), v: round(Math.abs(app[12] - real[12]), 1) }))}`,
  };
}

function average(s: DetailState): Detail {
  const F = s.F;
  const t = s.todayIdx;
  const hi = F.daily.temperature_2m_max[t];
  const mean = F.daily.temperature_2m_mean[t];
  const normal = Math.round(mean - 18);
  const from = dayFrom(F, F.daily.time[t]);
  const wet = s.seg === "precip";
  const total = round(F.daily.precipitation_sum[t] ?? 0, 1);
  const chart = wet
    ? lineChart({
        w: W,
        h: 160,
        yRange: [0, Math.max(1, Math.ceil(Math.max(...vals(F.hourly.precipitation, from, from + 24))))],
        xLabels: X_LABELS(),
        nowX: nowFrac(s, t, from),
        series: [
          {
            pts: vals(F.hourly.precipitation, from, from + 24).map((v, i) => [i, v]),
            color: "var(--wx-precip-bar)",
            area: "var(--wx-precip-bar-future)",
            width: 1.6,
          },
        ],
      })
    : lineChart({
        w: W,
        h: 160,
        yRange: [
          Math.floor(Math.min(...vals(F.hourly.temperature_2m, from, from + 24)) - 4),
          Math.ceil(Math.max(...vals(F.hourly.temperature_2m, from, from + 24)) + 2),
        ],
        xLabels: X_LABELS(),
        nowX: nowFrac(s, t, from),
        bands: [{ y0: normal - 3, y1: normal + 4, color: "var(--wx-normal-band)" }],
        series: [
          {
            pts: vals(F.hourly.temperature_2m, from, from + 24).map((v, i) => [i, v]),
            color: "var(--wx-average)",
            dots: true,
          },
        ],
      });
  return {
    title: tr("平均"),
    mini: "average",
    body: `${seg(
      s,
      [
        ["temp", tr("气温")],
        ["precip", tr("降水")],
      ],
      " wx-seg-top",
    )}
      <div class="wx-big"><b>${
        wet ? tr("{v}毫米", { v: total }) : tr("比平均值高 +{v}°", { v: Math.abs(Math.round(hi - mean)) })
      }</b><span>${wet ? tr("今天降水量") : tr("平均最高温: {v}°", { v: normal })}</span></div>
      ${chart}
      ${section(
        tr("摘要"),
        wet
          ? tr("今天降水量 {v} 毫米。", { v: total })
          : tr("{date}正常温度范围在 {a}° 至 {b}° 之间，平均最高温为 {n}°。今天最高温为 {hi}°。", {
              date: dateLine(F.daily.time[t]),
              a: normal - 3,
              b: normal + 4,
              n: normal,
              hi: Math.round(hi),
            }),
      )}`,
  };
}

function precip(s: DetailState, dayIdx: number): Detail {
  const F = s.F;
  const from = dayFrom(F, F.daily.time[dayIdx]);
  const past = Math.max(0, from - 24);
  const series = F.hourly.precipitation.slice(past, from + 24);
  const total = round(
    F.hourly.precipitation.slice(past, from).reduce((a, b) => a + b, 0),
    1,
  );
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [0, Math.max(1, Math.ceil(Math.max(...series)))],
    xLabels: [
      { x: 0, label: tr("昨天") },
      { x: 24, label: tr("现在") },
      { x: 47, label: tr("明天") },
    ],
    nowX: 24,
    series: [
      {
        pts: series.map((v, i) => [i, v]),
        color: "var(--wx-precip-bar)",
        area: "var(--wx-precip-bar-future)",
        width: 1.6,
      },
    ],
  });
  return {
    title: tr("降水"),
    mini: "precip",
    body: `${weekStrip(s, dayIdx)}
      <div class="wx-big"><b>${tr("{v}毫米", { v: total })}</b><span>${tr("过去 24 小时")}</span></div>
      <div class="wx-chartwrap">${chart}</div>
      ${section("", tr("预计未来 24 小时内降水量为 {v} 毫米。", { v: Math.round(F.daily.precipitation_sum[dayIdx] ?? 0) }))}`,
  };
}

function visibility(s: DetailState, dayIdx: number): Detail {
  const F = s.F;
  const from = dayFrom(F, F.daily.time[dayIdx]);
  const series = vals(F.hourly.visibility, from, from + 24).map((v) => round(v / 1000, 1));
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [0, Math.max(2, Math.ceil(Math.max(...series))) + 2],
    xLabels: X_LABELS(),
    nowX: nowFrac(s, dayIdx, from),
    series: [
      {
        pts: series.map((v, i) => [i, v]),
        color: "var(--wx-visibility)",
        area: "var(--wx-visibility-fill)",
        dots: true,
      },
    ],
  });
  const cur = round(F.current.visibility / 1000, 1);
  return {
    title: tr("能见度"),
    mini: "visibility",
    body: `${weekStrip(s, dayIdx)}
      <div class="wx-big"><b>${tr("{v}公里", { v: cur })}</b><span>${tr("当前能见度")}</span></div>
      ${chart}
      ${section("", cur < 4 ? tr("薄雾影响了能见度。") : tr("能见度良好，适合出行。"))}`,
  };
}

function humidity(s: DetailState, dayIdx: number): Detail {
  const F = s.F;
  const from = dayFrom(F, F.daily.time[dayIdx]);
  const rh = vals(F.hourly.relative_humidity_2m, from, from + 24);
  const dew = vals(F.hourly.dew_point_2m, from, from + 24);
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [0, 100],
    xLabels: X_LABELS(),
    nowX: nowFrac(s, dayIdx, from),
    series: [
      { pts: rh.map((v, i) => [i, v]), color: "var(--wx-humidity)", dots: true },
      { pts: dew.map((v, i) => [i, v]), color: "var(--wx-dew)", width: 1.6 },
    ],
  });
  const avg = Math.round(rh.reduce((a, b) => a + b, 0) / Math.max(1, rh.length));
  return {
    title: tr("湿度"),
    mini: "humidity",
    body: `${weekStrip(s, dayIdx)}
      <div class="wx-big"><b>${Math.round(F.current.relative_humidity_2m)}%</b><span>${tr("露点温度: {v}°", { v: Math.round(F.hourly.dew_point_2m[s.nowHour] ?? 0) })}</span></div>
      ${chart}
      ${section(tr("每日摘要"), tr("今天，平均湿度为 {avg}%。露点温度为 {a}°至{b}°。", { avg, a: Math.round(Math.min(...dew)), b: Math.round(Math.max(...dew)) }))}`,
  };
}

function pressure(s: DetailState, dayIdx: number): Detail {
  const F = s.F;
  const from = dayFrom(F, F.daily.time[dayIdx]);
  const series = vals(F.hourly.pressure_msl, from, from + 24);
  const lo = Math.floor(Math.min(...series) - 1);
  const hi = Math.ceil(Math.max(...series) + 1);
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [lo, hi],
    xLabels: X_LABELS(),
    nowX: nowFrac(s, dayIdx, from),
    series: [{ pts: series.map((v, i) => [i, v]), color: "var(--wx-pressure)", dots: true }],
  });
  return {
    title: tr("气压"),
    mini: "pressure",
    body: `${weekStrip(s, dayIdx)}
      <div class="wx-big"><b>${Math.round(F.current.pressure_msl)}</b><span>${tr("百帕")}</span></div>
      ${chart}
      ${section(tr("每日摘要"), tr("今天海平面气压在 {lo} 至 {hi} 百帕之间变化。", { lo, hi }))}`,
  };
}

function moon(s: DetailState): Detail {
  const F = s.F;
  const t = s.todayIdx;
  const phase = F.daily.moon_phase[t];
  const illum = Math.round(((1 - Math.cos(phase * 2 * Math.PI)) / 2) * 100);
  const labels = [
    { i: 1, text: tr(WEEK[5]) },
    { i: 3, text: tr("今天") },
    { i: 5, text: tr(WEEK[0]) },
    { i: 8, text: tr(WEEK[1]) },
  ];
  return {
    title: tr("月相"),
    mini: "moon",
    body: `<div class="wx-moonloon">${moonDisc({ size: 190, phase })}</div>
      <div class="wx-moonname"><b>${moonName(phase)}</b><span>${dateLine(F.daily.time[t])} ${clockText(F.current.time, true)}</span></div>
      ${moonTrack({ w: W, phases: F.daily.moon_phase, labels })}
      ${rows([
        [tr("照射范围"), `${illum}%`],
        [tr("月出"), clockText(F.daily.moonrise[t], true)],
        [tr("月落"), clockText(F.daily.moonset[t], true)],
      ])}`,
  };
}

const BUILDERS: Record<DetailKind, (s: DetailState, day: number) => Detail> = {
  wind,
  conditions,
  sunrise,
  uv,
  feels,
  average,
  precip,
  visibility,
  humidity,
  pressure,
  moon,
};

/** 哪些模块会跟着「周条换天」变。 */
const DAY_AWARE = new Set<DetailKind>([
  "wind",
  "conditions",
  "uv",
  "feels",
  "precip",
  "visibility",
  "humidity",
  "pressure",
]);

export function detailOf(state: DetailState, kind: DetailKind, dayIdx: number): Detail {
  const builder = BUILDERS[kind];
  return builder(state, DAY_AWARE.has(kind) ? dayIdx : state.todayIdx);
}

export { mini };
