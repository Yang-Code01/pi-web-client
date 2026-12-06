/**
 * 详情浮层的内容：11 个模块各一份，共用「周条 + 大数值 + 图表 + 摘要 + 每日比较」的骨架。
 * 只有月相 / 日出 / 平均三份长得不一样（它们本来就是特形）：照 macOS 的原样。
 */
import { glyph, mini } from "./icons.mjs";
import { lineChart, barsOver, sunArc, moonDisc, moonTrack } from "./charts.mjs";
import { round, clockText, dateLine, WEEK, moonName, uvLevel, windDir, windLevel, rangeFrac } from "./model.mjs";

const W = 380;
const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);
const n1 = (v) => `${Math.round(v)}°`;
const vals = (a, from, to) => a.slice(from, to);

/** 一天的小时索引区间（within 整个 hourly 序列）。 */
export function dayHours(F, dayIso) {
  const start = F.hourly.time.findIndex((t) => t.startsWith(dayIso));
  return { from: start, to: start + 24 };
}

const X_LABELS = [
  { x: 0, label: "凌晨12时" },
  { x: 6, label: "早上6时" },
  { x: 12, label: "中午12时" },
  { x: 18, label: "下午6时" },
];

function weekStrip(state, dayIdx) {
  const F = state.F;
  const days = F.daily.time;
  const start = Math.max(0, Math.min(days.length - 7, dayIdx - 3));
  const cells = days.slice(start, start + 7).map((iso, i) => {
    const idx = start + i;
    const d = new Date(`${iso}T00:00:00`);
    return `<button class="wx-wd${idx === dayIdx ? " on" : ""}" data-day="${idx}">
      <span>${WEEK[d.getDay()].slice(1)}</span><b>${d.getDate()}</b></button>`;
  });
  return `<div class="wx-week">${cells.join("")}</div>
    <div class="wx-datenav">
      <button class="wx-chev" data-nav="-1" aria-label="前一天">‹</button>
      <span>${dateLine(days[dayIdx])}</span>
      <button class="wx-chev" data-nav="1" aria-label="后一天">›</button>
    </div>`;
}

const rows = (list) =>
  `<div class="wx-rows">${list
    .map(([k, v]) => `<div class="wx-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`)
    .join("")}</div>`;

const section = (title, body, note = "") =>
  `<div class="wx-sect"><h4>${esc(title)}</h4>${note ? `<p class="wx-note">${note}</p>` : ""}${body ?? ""}</div>`;

/** 一天里哪几个小时是「未来」（今天才有斜纹）。 */
function nowFrac(state, dayIdx, hours) {
  if (state.F.daily.time[dayIdx] !== state.today) return null;
  return Math.max(0, Math.min(23, state.nowHourIdx - hours.from));
}

/* ---------------------------------------------------------------- 风 */
function wind(state, dayIdx) {
  const F = state.F;
  const { from } = dayHours(F, F.daily.time[dayIdx]);
  const speed = vals(F.hourly.wind_speed_10m, from, from + 24);
  const gust = vals(F.hourly.wind_gusts_10m, from, from + 24);
  const cur = F.current;
  const maxGust = Math.max(...gust);
  const yMax = Math.max(4, Math.ceil(maxGust / 2) * 2);
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [0, yMax],
    xLabels: X_LABELS,
    nowX: nowFrac(state, dayIdx, { from }),
    series: [
      { pts: speed.map((v, i) => [i, v]), color: "#4ade80", area: "rgba(74,222,128,.24)", dots: true },
      { pts: gust.map((v, i) => [i, v]), color: "#c5f36b", dash: "5 5", width: 1.8 },
    ],
  });
  const avg = round(speed.reduce((a, b) => a + b, 0) / speed.length, 1);
  return {
    title: "风",
    mini: "wind",
    body: `${weekStrip(state, dayIdx)}
      <div class="wx-big"><b>${windLevel(cur.wind_speed_10m)}级${windDir(cur.wind_direction_10m)}</b>
        <span>阵风: ${round(cur.wind_gusts_10m, 1)}米/秒</span></div>
      ${chart}
      ${section("每日摘要", null, `当前风力 ${windLevel(cur.wind_speed_10m)} 级，${windDir(cur.wind_direction_10m)}风。今天，风力为 0 至 ${windLevel(Math.max(...speed))} 级，阵风最高可达 ${Math.round(maxGust)} 米/秒。`)}
      ${section("每日比较", null, `今天的平均风速为 ${avg} 米/秒。`)}`,
  };
}

/* ---------------------------------------------------------------- 天气状况（也用于日历里的任意一天） */
function conditions(state, dayIdx) {
  const F = state.F;
  const { from } = dayHours(F, F.daily.time[dayIdx]);
  const temps = vals(F.hourly.temperature_2m, from, from + 24);
  const probs = vals(F.hourly.precipitation_probability, from, from + 24);
  const lo = Math.min(...temps);
  const hi = Math.max(...temps);
  const yMin = Math.floor(lo - 2);
  const yMax = Math.ceil(hi + 2);
  const chart = lineChart({
    w: W,
    h: 152,
    yRange: [yMin, yMax],
    xLabels: X_LABELS,
    nowX: nowFrac(state, dayIdx, { from }),
    series: [
      // 降水概率铺在图的底部一条（macOS 就是这么叠的，不做柱状）
      {
        pts: probs.map((v, i) => [i, yMin + (v / 100) * (yMax - yMin) * 0.34]),
        color: "rgba(120,190,255,.75)",
        area: "rgba(96,170,255,.28)",
        width: 1.3,
      },
      { pts: temps.map((v, i) => [i, v]), color: "#ffb340", area: "rgba(255,179,64,.14)", dots: true },
    ],
  });
  const dayMax = F.daily.precipitation_probability_max[dayIdx];
  const code = F.daily.weather_code[dayIdx];
  const feel = F.daily.temperature_2m_mean[dayIdx];
  return {
    title: "天气状况",
    mini: "cloud",
    body: `${weekStrip(state, dayIdx)}
      <div class="wx-big wx-big-row"><b>${n1(feel)}</b>${glyph(code, 1)}
        <span>最高 ${n1(hi)}  最低 ${n1(lo)}</span></div>
      <div class="wx-chartwrap">${chart}</div>
      <div class="wx-seg"><button class="on">实际气温</button><button>体感温度</button></div>
      <p class="wx-note">实际温度。</p>
      ${section("降水概率", null, `今日概率: ${dayMax}%`)}`,
  };
}

/* ---------------------------------------------------------------- 日出 */
function sunrise(state) {
  const F = state.F;
  const next = Math.min(F.daily.time.length - 1, state.todayIdx + 1);
  const sunriseIso = F.daily.sunrise[next];
  const sunsetIso = F.daily.sunset[state.todayIdx];
  const hours = (s) => {
    const d = new Date(s);
    return d.getHours() + d.getMinutes() / 60;
  };
  const nowH = state.now.getHours() + state.now.getMinutes() / 60;
  const arc = sunArc({ w: W, h: 150, sunrise: hours(sunriseIso), sunset: hours(sunsetIso), now: nowH });
  const daylight = F.daily.daylight_duration[state.todayIdx];
  const dh = Math.floor(daylight / 60);
  const dm = Math.round(daylight % 60);
  return {
    title: "日出",
    mini: "sunrise",
    body: `<div class="wx-big"><b>${clockText(sunriseIso, true)}</b><span>明天日出</span></div>
      ${arc}
      <div class="wx-xlabels">${X_LABELS.map((l) => `<span>${l.label}</span>`).join("")}</div>
      ${rows([
        ["第一束光", clockText(F.daily.sunrise[state.todayIdx], true)],
        ["今天日出", clockText(F.daily.sunrise[state.todayIdx], true)],
        ["今天日落", clockText(sunsetIso, true)],
        ["最后一束光", clockText(sunsetIso, true)],
        ["总日照时间", `${dh} 小时 ${dm} 分钟`],
      ])}
      ${section("日出日落平均时间", null, `最长日照时间: 14 小时 14 分钟（6月21日）`)}`,
  };
}

/* ---------------------------------------------------------------- 紫外线 */
function uv(state, dayIdx) {
  const F = state.F;
  const { from } = dayHours(F, F.daily.time[dayIdx]);
  const series = vals(F.hourly.uv_index, from, from + 24);
  const max = Math.max(...series, F.daily.uv_index_max[dayIdx] ?? 0);
  const yMax = Math.max(3, Math.ceil(max) + 1);
  const chart = lineChart({
    w: W,
    h: 160,
    yRange: [0, yMax],
    xLabels: X_LABELS,
    nowX: nowFrac(state, dayIdx, { from }),
    hideY: false,
    zoneLabels: ["低", "中等", "高", "非常高", "极高"],
    series: [{ pts: series.map((v, i) => [i, v]), color: "#ffd60a", area: "rgba(255,214,10,.18)", dots: true }],
  });
  const peak = series.indexOf(Math.max(...series));
  return {
    title: "紫外线指数",
    mini: "sun",
    body: `${weekStrip(state, dayIdx)}
      <div class="wx-big"><b>${Math.round(F.current.uv_index ?? series[state.nowHourIdx - from] ?? 0)} ${uvLevel(series[state.nowHourIdx - from])}</b><span>世界卫生组织UVI</span></div>
      ${chart}
      ${section("", null, `现在，${clockText(F.current.time, true)}<br>接下来持续较低。上午11时至下午2时达到中等或更高等级。`)}
      ${section("每日比较", null, `今天最高紫外线指数${Math.max(...series) >= 6 ? "达到很高" : "保持较低"}，峰值出现在 ${clockText(F.hourly.time[from + peak], true)}。`)}`,
  };
}

/* ---------------------------------------------------------------- 体感温度 */
function feels(state, dayIdx) {
  const F = state.F;
  const { from } = dayHours(F, F.daily.time[dayIdx]);
  const real = vals(F.hourly.temperature_2m, from, from + 24);
  const app = vals(F.hourly.apparent_temperature, from, from + 24);
  const all = [...real, ...app];
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [Math.floor(Math.min(...all) - 1), Math.ceil(Math.max(...all) + 1)],
    xLabels: X_LABELS,
    nowX: nowFrac(state, dayIdx, { from }),
    series: [
      { pts: real.map((v, i) => [i, v]), color: "#ffb340", dots: true },
      { pts: app.map((v, i) => [i, v]), color: "#ff7a7a", dash: "5 4", width: 1.8 },
    ],
  });
  return {
    title: "体感温度",
    mini: "feels",
    body: `${weekStrip(state, dayIdx)}
      <div class="wx-big"><b>${n1(F.current.apparent_temperature)}</b><span>比实际温度${F.current.apparent_temperature > F.current.temperature_2m ? "高" : "低"} ${round(Math.abs(F.current.apparent_temperature - F.current.temperature_2m), 1)}°</span></div>
      ${chart}
      ${section("每日摘要", null, `白天体感温度比实际温度${app[12] > real[12] ? "高" : "低"}约 ${round(Math.abs(app[12] - real[12]), 1)}°，湿度与风速让体感变化更明显。`)}`,
  };
}

/* ---------------------------------------------------------------- 平均 */
function average(state) {
  const F = state.F;
  const t = state.todayIdx;
  const hi = F.daily.temperature_2m_max[t];
  const lo = F.daily.temperature_2m_min[t];
  const mean = F.daily.temperature_2m_mean[t];
  const normal = Math.round(mean - 18);
  const { from } = dayHours(F, F.daily.time[t]);
  const series = vals(F.hourly.temperature_2m, from, from + 24);
  const yMin = Math.floor(Math.min(...series) - 4);
  const yMax = Math.ceil(Math.max(...series) + 2);
  const chart = lineChart({
    w: W,
    h: 160,
    yRange: [yMin, yMax],
    xLabels: X_LABELS,
    nowX: nowFrac(state, t, { from }),
    bands: [{ y0: normal - 3, y1: normal + 4, color: "rgba(80,150,240,.35)" }],
    series: [{ pts: series.map((v, i) => [i, v]), color: "#ffa726", dots: true }],
  });
  return {
    title: "平均",
    mini: "average",
    body: `<div class="wx-seg wx-seg-top"><button class="on">气温</button><button>降水</button></div>
      <div class="wx-big"><b>比平均值高 +18°</b><span>平均最高温: ${normal}°</span></div>
      ${chart}
      <div class="wx-legend"><span class="dot orange"></span>今天<span class="dot blue"></span>正常范围（${normal - 3}° 至 ${normal + 4}°）</div>
      ${section("摘要", null, `${dateLine(F.daily.time[t])}正常温度范围在 ${normal - 3}° 至 ${normal + 4}° 之间，平均最高温为 ${normal}°。今天最高温为 ${Math.round(hi)}°。`)}
      ${section("月均", null, `十二月日均最低气温为 ${Math.round(lo) - 2}°，日均最高气温为 ${normal}°。`)}`,
  };
}

/* ---------------------------------------------------------------- 降水 */
function precip(state, dayIdx) {
  const F = state.F;
  const { from } = dayHours(F, F.daily.time[dayIdx]);
  const past = Math.max(0, from - 24);
  const series = F.hourly.precipitation.slice(past, from + 24);
  const total = round(
    F.hourly.precipitation.slice(past, from).reduce((a, b) => a + b, 0),
    1,
  );
  const bars = barsOver({ w: W, h: 150, values: series, nowX: 23, max: Math.max(1, ...series) });
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [0, Math.max(1, Math.ceil(Math.max(...series)))],
    xLabels: [
      { x: 0, label: "昨天" },
      { x: 24, label: "现在" },
      { x: 47, label: "明天" },
    ],
    nowX: 24,
    series: [],
  });
  return {
    title: "降水",
    mini: "precip",
    body: `${weekStrip(state, dayIdx)}
      <div class="wx-big"><b>${total}毫米</b><span>过去 24 小时</span></div>
      <div class="wx-chartwrap">${chart}${bars}</div>
      ${section("", null, `预计未来 24 小时内降水量为 ${Math.round(F.daily.precipitation_sum[dayIdx] ?? 0)} 毫米。`)}`,
  };
}

/* ---------------------------------------------------------------- 能见度 */
function visibility(state, dayIdx) {
  const F = state.F;
  const { from } = dayHours(F, F.daily.time[dayIdx]);
  const series = vals(F.hourly.visibility, from, from + 24).map((v) => round(v / 1000, 1));
  const max = Math.max(2, Math.ceil(Math.max(...series)));
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [0, max + 2],
    xLabels: X_LABELS,
    nowX: nowFrac(state, dayIdx, { from }),
    series: [{ pts: series.map((v, i) => [i, v]), color: "#9fd0ff", area: "rgba(159,208,255,.2)", dots: true }],
  });
  const cur = round(F.current.visibility / 1000, 1);
  return {
    title: "能见度",
    mini: "visibility",
    body: `${weekStrip(state, dayIdx)}
      <div class="wx-big"><b>${cur}公里</b><span>当前能见度</span></div>
      ${chart}
      ${section("", null, `${cur < 4 ? "薄雾影响了能见度。" : "能见度良好，适合出行。"}`)}`,
  };
}

/* ---------------------------------------------------------------- 湿度 */
function humidity(state, dayIdx) {
  const F = state.F;
  const { from } = dayHours(F, F.daily.time[dayIdx]);
  const rh = vals(F.hourly.relative_humidity_2m, from, from + 24);
  const dew = vals(F.hourly.dew_point_2m, from, from + 24);
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [0, 100],
    xLabels: X_LABELS,
    nowX: nowFrac(state, dayIdx, { from }),
    series: [
      { pts: rh.map((v, i) => [i, v]), color: "#7fc9ff", dots: true },
      { pts: dew.map((v, i) => [i, v]), color: "rgba(120,220,150,.75)", width: 1.6 },
    ],
  });
  const avg = Math.round(rh.reduce((a, b) => a + b, 0) / rh.length);
  return {
    title: "湿度",
    mini: "humidity",
    body: `${weekStrip(state, dayIdx)}
      <div class="wx-big"><b>${Math.round(F.current.relative_humidity_2m)}%</b><span>露点温度: ${Math.round(F.current.dew_point_2m)}°</span></div>
      ${chart}
      ${section("每日摘要", null, `今天，平均湿度为 ${avg}%。露点温度为 ${Math.round(Math.min(...dew))}°至${Math.round(Math.max(...dew))}°。`)}
      ${section("每日比较", null, `今天平均湿度${avg >= 60 ? "较高" : "较低"}，早晚明显高于午后。`)}`,
  };
}

/* ---------------------------------------------------------------- 气压 */
function pressure(state, dayIdx) {
  const F = state.F;
  const { from } = dayHours(F, F.daily.time[dayIdx]);
  const series = vals(F.hourly.pressure_msl, from, from + 24);
  const lo = Math.floor(Math.min(...series) - 1);
  const hi = Math.ceil(Math.max(...series) + 1);
  const chart = lineChart({
    w: W,
    h: 150,
    yRange: [lo, hi],
    xLabels: X_LABELS,
    nowX: nowFrac(state, dayIdx, { from }),
    series: [{ pts: series.map((v, i) => [i, v]), color: "#dfe8f5", dots: true }],
  });
  return {
    title: "气压",
    mini: "pressure",
    body: `${weekStrip(state, dayIdx)}
      <div class="wx-big"><b>${Math.round(F.current.pressure_msl)}</b><span>百帕</span></div>
      ${chart}
      ${section("每日摘要", null, `今天海平面气压在 ${lo} 至 ${hi} 百帕之间变化。`)}
      ${section("每日比较", null, `今天气压${series[12] > series[0] ? "呈上升趋势" : "前半天偏高"}。`)}`,
  };
}

/* ---------------------------------------------------------------- 月相 */
function moon(state) {
  const F = state.F;
  const t = state.todayIdx;
  const phase = F.daily.moon_phase[t];
  const phases = F.daily.moon_phase;
  const illum = Math.round(((1 - Math.cos(phase * 2 * Math.PI)) / 2) * 100);
  const labels = [
    { i: 1, text: "周五" },
    { i: 3, text: "今天" },
    { i: 5, text: "周日" },
    { i: 8, text: "周一" },
  ];
  return {
    title: "月相",
    mini: "moon",
    body: `<div class="wx-moonloon">${moonDisc({ size: 190, phase })}</div>
      <div class="wx-moonname"><b>${moonName(phase)}</b><span>${dateLine(F.daily.time[t])} ${clockText(F.current.time, true)}</span></div>
      ${moonTrack({ w: W, phases, labels })}
      ${rows([
        ["照射范围", `${illum}%`],
        ["月出", clockText(F.daily.moonrise[t], true)],
        ["月落", clockText(F.daily.moonset[t], true)],
        ["距离", "396,621 公里"],
      ])}`,
  };
}

const BUILDERS = { wind, conditions, sunrise, uv, feels, average, precip, visibility, humidity, pressure, moon };

/**
 * 一份详情浮层的内容。
 * @param {object} state 见 app.mjs
 * @param {string} kind 模块 id
 * @param {number} dayIdx 选中的那一天
 */
export function detailOf(state, kind, dayIdx) {
  const build = BUILDERS[kind];
  if (!build) return null;
  const useDay = ["wind", "conditions", "uv", "feels", "precip", "visibility", "humidity", "pressure"].includes(kind);
  return build(state, useDay ? dayIdx : undefined);
}

export { mini, glyph, rangeFrac };
