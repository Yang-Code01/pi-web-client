/**
 * 原型主程序：把闸门（「需要你」栏底部的按钮）、dialog 外壳、仪表盘、详情浮层、
 * 空气质量大地图串起来。数据来自 `src/data.json` 的快照（`build.mjs` 内联成一份 HTML）。
 *
 * 原型故意只做「原型要回答的问题」：长得像不像、点起来对不对、窗口变窄会不会塌。
 * 真实取数、缓存、定位、i18n 都留给正式实现。
 */
import { glyph, mini, conditionName } from "./icons.mjs";
import { aqiColor, clockText, dayName, moonName, rangeFrac, round, uvLevel, windDir, windLevel } from "./model.mjs";
import { detailOf } from "./popovers.mjs";
import { mapSvg, legendSvg, mapReadout } from "./map.mjs";
import { gauge, ramp, moonDisc } from "./charts.mjs";

const D = window.WX_DATA;

const S = {
  cities: D.cities,
  map: D.map,
  cityIdx: Math.max(
    0,
    D.cities.findIndex((c) => c.id === D.activeId),
  ),
  dayIdx: 0,
  strip: "precip",
  zoom: 1,
  layer: "aqi",
  mapOpen: false,
  detail: null,
};

const city = () => S.cities[S.cityIdx];
const F = () => city().forecast;
const now = () => new Date(F().current.time);
const nowHour = () => Math.max(0, F().hourly.time.indexOf(`${F().current.time.slice(0, 13)}:00`));
const todayIso = () => F().current.time.slice(0, 10);
const todayIdx = () => Math.max(0, F().daily.time.indexOf(todayIso()));

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]);
const homeIcon = `<svg class="wx-home" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.6 7.3 8 3l5.4 4.3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M4.1 7.9v4.6a.8.8 0 0 0 .8.8h6.2a.8.8 0 0 0 .8-.8V7.9" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`;

/* ---------------------------------------------------------------- 侧栏 */

function sidebarCity(c, i) {
  const f = c.forecast;
  const t = Math.max(0, f.daily.time.indexOf(c.current.time.slice(0, 10)));
  const tomorrow = Math.min(f.daily.time.length - 1, t + 1);
  const rain = f.daily.precipitation_probability_max[tomorrow];
  const code = c.current.weather_code;
  const wxKind =
    code >= 95
      ? "rain"
      : code >= 51
        ? "rain"
        : code >= 71 && code <= 77
          ? "snow"
          : code <= 1
            ? "clear"
            : code <= 3
              ? "rain"
              : "";
  return `<button class="wx-city${i === S.cityIdx ? " on" : ""}" data-city="${i}" data-wx="${wxKind}">
    <span class="wx-city-top"><b>${esc(c.name)}</b><i>${Math.round(c.current.temperature_2m)}°</i></span>
    <span class="wx-city-sub">${esc(c.sub)} · ${clockText(c.current.time, true)}</span>
    <span class="wx-city-foot">
      <span>${rain >= 30 ? `降雨 ${rain}%` : `${conditionName(c.current.weather_code, c.current.is_day)}`}</span>
      <span>最高 ${Math.round(f.daily.temperature_2m_max[t])}° 最低 ${Math.round(f.daily.temperature_2m_min[t])}°</span>
    </span>
  </button>`;
}

function renderSidebar() {
  const list = S.cities.map(sidebarCity).join("");
  return `<div class="wx-search"><span>⌕</span><input id="wx-q" placeholder="搜索城市" aria-label="搜索城市" /></div>
    <div class="wx-cities" id="wx-cities">${list}</div>`;
}

/* ---------------------------------------------------------------- hero */

function hero() {
  const c = city();
  const f = c.forecast;
  const t = Math.max(0, f.daily.time.indexOf(c.current.time.slice(0, 10)));
  return `<div class="wx-hero">
    <div class="wx-hero-loc">${homeIcon}<span>${esc(c.name)}</span></div>
    <div class="wx-hero-temp">${Math.round(c.current.temperature_2m)}°</div>
    <div class="wx-hero-range">最高 <b>${Math.round(f.daily.temperature_2m_max[t])}°</b> 最低 <b>${Math.round(f.daily.temperature_2m_min[t])}°</b></div>
    <div class="wx-hero-cond">${conditionName(c.current.weather_code, c.current.is_day)}</div>
  </div>`;
}

/* ---------------------------------------------------------------- 卡片 */

const cardShell = (id, area, title, body, extraClass = "") =>
  `<div class="wx-card ${extraClass}" data-detail="${id}" style="grid-area:${area}" role="button" tabindex="0" aria-label="${esc(stripTags(title))}">
    <span class="wx-card-h">${mini(id === "days" ? "average" : id)}${title}</span>${body}</div>`;

const stripTags = (s) => String(s).replace(/<[^>]*>/g, "");

function windCard() {
  const f = F();
  const cur = f.current;
  const lv = windLevel(cur.wind_speed_10m);
  const deg = cur.wind_direction_10m;
  return cardShell(
    "wind",
    "wind",
    "风",
    `<div class="wx-compass">
      <span class="c-n">北</span><span class="c-e">东</span><span class="c-s">南</span><span class="c-w">西</span>
      <div class="wx-needle" style="transform:rotate(${deg}deg)"><i></i></div>
      <b>${lv}</b><small>级</small>
    </div>
    <span class="wx-card-foot">${windDir(deg)}阵风: ${round(cur.wind_gusts_10m, 1)}米/秒</span>`,
  );
}

function moonCard() {
  const f = F();
  const t = todayIdx();
  const phase = f.daily.moon_phase[t];
  return cardShell(
    "moon",
    "moon",
    moonName(phase),
    `<div class="wx-moondot">${moonDisc({ size: 62, phase })}</div>
     <span class="wx-card-foot">下次月出: ${clockText(f.daily.moonrise[Math.min(t + 1, f.daily.time.length - 1)], true)}</span>`,
  );
}

function hourStrip() {
  const f = F();
  const from = nowHour();
  const cells = [];
  const sunriseHour = new Date(f.daily.sunrise[todayIdx()]).getHours();
  const limit = from + 12;
  for (let i = from; i < limit && i < f.hourly.time.length; i += 1) {
    const hour = new Date(f.hourly.time[i]).getHours();
    const label = i === from ? "现在" : clockText(f.hourly.time[i]);
    const second =
      S.strip === "cloud"
        ? `${Math.round(f.hourly.cloud_cover[i])}%`
        : S.strip === "wind"
          ? `${round(f.hourly.wind_speed_10m[i], 1)}`
          : `${Math.round(f.hourly.precipitation_probability[i] ?? 0)}%`;
    cells.push(`<div class="wx-hr">
      <span class="t">${label}</span>${glyph(f.hourly.weather_code[i], f.hourly.temperature_2m[i] > 0 ? 1 : 0)}
      <span class="p">${second}</span><span class="v">${Math.round(f.hourly.temperature_2m[i])}°</span></div>`);
    // 日出插在它所在的那一格后面（macOS 就是这么插的）
    const next = new Date(f.hourly.time[Math.min(i + 1, f.hourly.time.length - 1)]).getHours();
    if (hour === sunriseHour && next !== sunriseHour && i !== limit - 1) {
      cells.push(
        `<div class="wx-hr wx-hr-sun"><span class="t">${clockText(f.daily.sunrise[todayIdx()])}</span>${glyph(0, 1)}<span class="p">日出</span><span class="v"></span></div>`,
      );
    }
  }
  return cells.join("");
}

function conditionsCard() {
  const seg = (id, label) =>
    `<button class="wx-segbtn${S.strip === id ? " on" : ""}" data-strip="${id}" aria-label="${label}" title="${label}">${mini(id === "cloud" ? "cloud" : id === "wind" ? "wind" : "precip")}</button>`;
  return cardShell(
    "conditions",
    "cond",
    `天气状况<span class="wx-card-sub">气温 (°C)</span>`,
    `<div class="wx-strip-head">${seg("cloud", "云量")}${seg("precip", "降水")}${seg("wind", "风")}</div>
     <div class="wx-hours" id="wx-hours">${hourStrip()}</div>`,
    "wx-card-wide",
  );
}

function sunriseCard() {
  const f = F();
  const t = todayIdx();
  return cardShell(
    "sunrise",
    "sun",
    "日出",
    `<div class="wx-big-val">${clockText(f.daily.sunrise[t], true)}</div>
     <div class="wx-miniarc">${arcMini()}</div>
     <span class="wx-card-foot">日落: ${clockText(f.daily.sunset[t], true)}</span>`,
  );
}

function arcMini() {
  const f = F();
  const t = todayIdx();
  const sr = new Date(f.daily.sunrise[t]).getHours() + new Date(f.daily.sunrise[t]).getMinutes() / 60;
  const ss = new Date(f.daily.sunset[t]).getHours() + new Date(f.daily.sunset[t]).getMinutes() / 60;
  const nowH = now().getHours() + now().getMinutes() / 60;
  const frac = Math.min(1, Math.max(0, (nowH - sr) / (ss - sr || 1)));
  const x = 6 + frac * 128;
  const y = 40 - Math.sin(Math.PI * frac) * 28;
  return `<svg viewBox="0 0 140 46" aria-hidden="true">
    <path d="M6 38c0-18 28-32 64-32s64 14 64 32" fill="none" stroke="rgba(255,255,255,.5)" stroke-width="1.6"/>
    <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" fill="#ffd60a"/>
    <circle cx="130" cy="38" r="3.4" fill="none" stroke="rgba(255,255,255,.65)" stroke-width="1.4"/>
  </svg>`;
}

function uvCard() {
  const f = F();
  const v = f.current.uv_index ?? 0;
  return cardShell(
    "uv",
    "uv",
    "紫外线指数",
    `<div class="wx-big-val">${Math.round(v)}</div>
     <div class="wx-uvlevel">${uvLevel(v)}</div>
     <div class="wx-ramp" style="background:${ramp([
       [0, "#3ddc63"],
       [25, "#9ede3f"],
       [50, "#ffd036"],
       [70, "#ff8a3d"],
       [88, "#ff3b30"],
       [100, "#c42bd1"],
     ])}"></div>
     <span class="wx-card-foot">接下来持续较低。</span>`,
  );
}

function feelsCard() {
  const f = F();
  const diff = f.current.apparent_temperature - f.current.temperature_2m;
  return cardShell(
    "feels",
    "feels",
    "体感温度",
    `<div class="wx-big-val">${Math.round(f.current.apparent_temperature)}°</div>
     <span class="wx-card-foot">体感温度更${diff >= 0 ? "高" : "低"}。</span>`,
  );
}

function avgCard() {
  const f = F();
  const t = todayIdx();
  const mean = f.daily.temperature_2m_mean[t];
  const high = f.daily.temperature_2m_max[t];
  return cardShell(
    "average",
    "avg",
    "平均",
    `<div class="wx-plus">+${Math.abs(Math.round(high - mean))}°</div>
     <div class="wx-plus-sub">高于日均最高温</div>
     <div class="wx-two"><div><span>今天平均值</span><b>${Math.round(mean)}°</b></div><div><span>平均最高</span><b>${Math.round(high)}°</b></div></div>`,
  );
}

function precipCard() {
  const f = F();
  const from = nowHour();
  const past = Math.max(0, from - 24);
  const total = round(
    f.hourly.precipitation.slice(past, from).reduce((a, b) => a + b, 0),
    1,
  );
  const next = Math.round(f.daily.precipitation_sum[todayIdx()] ?? 0);
  return cardShell(
    "precip",
    "precip",
    "降水",
    `<div class="wx-big-val">${total}毫米</div>
     <div class="wx-big-sub">过去 24 小时</div>
     <span class="wx-card-foot">预计未来 24 小时内降水量为 ${next} 毫米。</span>`,
  );
}

function visibilityCard() {
  const f = F();
  return cardShell(
    "visibility",
    "vis",
    "能见度",
    `<div class="wx-big-val">${round(f.current.visibility / 1000, 1)}公里</div>
     <span class="wx-card-foot">薄雾影响了能见度。</span>`,
  );
}

function daysCard() {
  const f = F();
  const t = todayIdx();
  const lo = Math.min(...f.daily.temperature_2m_min);
  const hi = Math.max(...f.daily.temperature_2m_max);
  const rows = f.daily.time
    .map((iso, i) => {
      if (i < t) return "";
      const min = f.daily.temperature_2m_min[i];
      const max = f.daily.temperature_2m_max[i];
      const a = rangeFrac(min, lo, hi);
      const b = rangeFrac(max, lo, hi);
      const prob = f.daily.precipitation_probability_max[i];
      return `<div class="wx-day" data-detail="conditions" data-day="${i}" role="button" tabindex="0">
        <span class="d">${dayName(iso, f.daily.time[t])}</span>
        <span class="g">${glyph(f.daily.weather_code[i], 1)}</span>
        <span class="p">${prob >= 20 ? `${prob}%` : ""}</span>
        <span class="bar"><i style="left:${(a * 100).toFixed(1)}%;width:${Math.max(5, (b - a) * 100).toFixed(1)}%"></i></span>
        <span class="mn">${Math.round(min)}°</span>
        <span class="mx">${Math.round(max)}°</span>
      </div>`;
    })
    .join("");
  return `<div class="wx-card wx-days" style="grid-area:days" role="button" tabindex="0" aria-label="10 天预报">
    <div class="wx-days-inner">${rows}</div></div>`;
}

function mapCard() {
  if (S.cityIdx !== 0) {
    return cardShell(
      "map",
      "map",
      "空气质量地图",
      `<div class="wx-map-empty">这座城市还没拉区县边界<br />（原型只拉了南京）</div>`,
    );
  }
  const c = city();
  return `<div class="wx-card wx-mapcard" data-detail="map" style="grid-area:map" role="button" tabindex="0" aria-label="空气质量地图">
    <span class="wx-card-h">${mini("map")}空气质量地图</span>
    <div class="wx-mapthumb">${mapSvg({
      map: S.map,
      center: [c.lat, c.lon],
      w: 360,
      h: 300,
      labels: true,
      fit: "meet",
      focus: [c.lat, c.lon],
      span: 0.62,
      labelMin: 52,
    })}
      <b class="wx-map-city">${esc(c.name.replace(/区$/, ""))}</b>
    </div>
  </div>`;
}

function humidityCard() {
  const f = F();
  return cardShell(
    "humidity",
    "hum",
    "湿度",
    `<div class="wx-big-val">${Math.round(f.current.relative_humidity_2m)}%</div>
     <span class="wx-card-foot">目前露点温度为 ${Math.round(f.hourly.dew_point_2m[nowHour()])}°。</span>`,
  );
}

function pressureCard() {
  const f = F();
  const v = Math.round(f.current.pressure_msl);
  return cardShell(
    "pressure",
    "press",
    "气压",
    `<div class="wx-press">${gauge({ w: 96, h: 74, value: v })}
      <div class="wx-press-val"><b>${v.toLocaleString("en-US")}</b><span>百帕</span></div></div>
     <div class="wx-press-scale"><span>低</span><span>高</span></div>`,
  );
}

function renderBoard() {
  const f = F();
  const updated = clockText(f.current.time, true);
  return `${hero()}
    <div class="wx-board">
      ${windCard()}${moonCard()}${conditionsCard()}
      ${sunriseCard()}${uvCard()}${daysCard()}
      ${feelsCard()}${avgCard()}${mapCard()}
      ${precipCard()}${visibilityCard()}${humidityCard()}${pressureCard()}
    </div>
    <div class="wx-footer"><span>${esc(city().name)}附近天气</span><span>数据更新于 ${updated}（原型快照）</span></div>`;
}

/* ---------------------------------------------------------------- 详情浮层 */

function openDetail(kind, anchor, day) {
  const pop = $("#wx-pop");
  if (kind === "map") return openMap();
  const idx = day ?? todayIdx();
  S.dayIdx = idx;
  S.detail = { kind, anchor };
  const content = detailOf(
    { F: F(), now: now(), todayIso: todayIso(), nowHourIdx: nowHour(), todayIdx: todayIdx() },
    kind,
    idx,
  );
  if (!content) return;
  pop.innerHTML = `<div class="wx-pop-arrow"></div><div class="wx-pop-inner" role="dialog" aria-label="${esc(content.title)}">
      <div class="wx-pop-head">${mini(content.mini)}<span>${esc(content.title)}</span></div>
      <div class="wx-pop-body">${content.body}</div>
    </div>`;
  pop.hidden = false;
  placePopover(anchor);
}

function placePopover(anchor) {
  const pop = $("#wx-pop");
  const surface = $(".wx-content");
  const s = surface.getBoundingClientRect();
  const a = anchor.getBoundingClientRect();
  const box = $(".wx-pop-inner", pop);
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const gap = 8;
  let left = a.right - s.left + gap;
  let side = "left";
  if (left + w > s.width - 6) {
    left = a.left - s.left - w - gap;
    side = "right";
  }
  left = Math.max(6, Math.min(s.width - w - 6, left));
  const top = Math.max(6, Math.min(s.height - h - 6, a.top - s.top + a.height / 2 - h / 2));
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.dataset.side = side;
  const arrow = $(".wx-pop-arrow", pop);
  const ay = Math.max(18, Math.min(h - 18, a.top - s.top + a.height / 2 - top));
  arrow.style.top = `${ay}px`;
  arrow.style.left = side === "left" ? "-6px" : `${w - 6}px`;
}

function closeDetail() {
  const pop = $("#wx-pop");
  pop.hidden = true;
  pop.innerHTML = "";
  S.detail = null;
}

/* ---------------------------------------------------------------- 空气质量大地图 */

function openMap() {
  if (S.cityIdx !== 0) return;
  S.mapOpen = true;
  S.zoom = 1;
  renderMapView();
  $("#wx-mapview").hidden = false;
}

function renderMapView() {
  const c = city();
  const read = mapReadout(S.map, [c.lat, c.lon]);
  const view = $("#wx-mapview");
  view.innerHTML = `
    <div class="wx-mapcanvas">${mapSvg({
      map: S.map,
      center: [c.lat, c.lon],
      w: 1000,
      h: 700,
      labels: true,
      zoom: S.zoom,
      layer: S.layer,
      focus: [c.lat, c.lon],
      span: 0.95 / S.zoom,
      labelMin: 58,
    })}<b class="wx-map-city">${esc(c.name.replace(/区$/, ""))}</b></div>
    <button class="wx-map-close" data-map-close aria-label="关闭地图">✕</button>
    <div class="wx-map-legend"><span>${S.layer === "pm25" ? "PM2.5 (µg/m³)" : "AQI (CN)"}</span>${legendSvg({ layer: S.layer })}</div>
    <div class="wx-map-zoom"><button data-zoom="-1" aria-label="缩小">−</button><button data-zoom="1" aria-label="放大">＋</button></div>
    <div class="wx-map-tools">
      <button class="${S.layer === "aqi" ? "on" : ""}" data-layer="aqi">AQI</button>
      <button class="${S.layer === "pm25" ? "on" : ""}" data-layer="pm25">PM2.5</button>
    </div>
    <div class="wx-map-readout">
      <span style="background:${aqiColor(read.aqi)}">${read.aqi}</span>
      <div><b>${esc(read.district)}</b><small>${read.level} · PM2.5 ${Math.round(read.pm25)} µg/m³</small></div>
    </div>`;
}

function closeMap() {
  S.mapOpen = false;
  $("#wx-mapview").hidden = true;
}

/* ---------------------------------------------------------------- 外壳 */

function render() {
  const app = $("#wx-app");
  app.innerHTML = `
    <div class="wx-window" role="dialog" aria-label="天气">
      <header class="wx-titlebar">
        <span class="wx-lights"><i class="close"></i><i class="min"></i><i class="max"></i></span>
        <span class="wx-title">天气</span>
        <button class="wx-x" data-close aria-label="关闭">✕</button>
      </header>
      <div class="wx-body">
        <aside class="wx-side" id="wx-side">${renderSidebar()}</aside>
        <main class="wx-content">
          <div class="wx-sky"><canvas id="wx-rain"></canvas></div>
          <div class="wx-scroll" id="wx-main">${renderBoard()}</div>
          <div class="wx-pop" id="wx-pop" hidden></div>
          <div class="wx-mapview" id="wx-mapview" hidden></div>
        </main>
      </div>
      <span class="wx-grip" aria-hidden="true"></span>
    </div>`;
  rain();
}

function rerenderBoard() {
  $("#wx-main").innerHTML = renderBoard();
  if (S.detail) {
    const again = $(`[data-detail="${S.detail.kind}"]`);
    closeDetail();
    if (again) openDetail(S.detail.kind, again, S.dayIdx);
  }
}

/* ---------------------------------------------------------------- 雨（天空特效） */

function rain() {
  const canvas = $("#wx-rain");
  if (!canvas) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches || location.hash.includes("still");
  const ctx = canvas.getContext("2d");
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  let w = 0;
  let h = 0;
  const drops = [];
  const resize = () => {
    const box = canvas.parentElement.getBoundingClientRect();
    w = box.width;
    h = box.height;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drops.length = 0;
    const count = reduce ? 60 : 160;
    for (let i = 0; i < count; i += 1) {
      drops.push({
        x: Math.random() * w,
        y: Math.random() * h,
        len: 8 + Math.random() * 22,
        v: 260 + Math.random() * 420,
        o: 0.05 + Math.random() * 0.22,
      });
    }
    if (reduce) drawStatic();
  };
  let last = performance.now();
  const drawStatic = () => {
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1;
    for (const d of drops) {
      ctx.strokeStyle = `rgba(190,215,240,${d.o})`;
      ctx.beginPath();
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x - d.len * 0.12, d.y + d.len);
      ctx.stroke();
    }
  };
  const frame = (t) => {
    const dt = Math.min(64, t - last) / 1000;
    last = t;
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1;
    for (const d of drops) {
      d.y += d.v * dt;
      d.x -= d.v * dt * 0.12;
      if (d.y > h) {
        d.y = -20;
        d.x = Math.random() * w;
      }
      ctx.strokeStyle = `rgba(190,215,240,${d.o})`;
      ctx.beginPath();
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x - d.len * 0.12, d.y + d.len);
      ctx.stroke();
    }
    requestAnimationFrame(frame);
  };
  resize();
  window.addEventListener("resize", resize);
  if (!reduce) requestAnimationFrame(frame);
}

/* ---------------------------------------------------------------- 事件 */

function bind() {
  document.addEventListener("click", (ev) => {
    const t = ev.target.closest(
      "[data-city],[data-detail],[data-day],[data-nav],[data-strip],[data-close],[data-open],[data-zoom],[data-layer],[data-map-close],[data-wd]",
    );
    if (!t) {
      if (!ev.target.closest("#wx-pop")) closeDetail();
      return;
    }
    if (t.dataset.city != null) {
      S.cityIdx = Number(t.dataset.city);
      S.detail = null;
      closeDetail();
      closeMap();
      $("#wx-side").innerHTML = renderSidebar();
      rerenderBoard();
      return;
    }
    if (t.dataset.strip) {
      S.strip = t.dataset.strip;
      rerenderBoard();
      return;
    }
    if (t.dataset.open != null) {
      openWindow();
      return;
    }
    if (t.dataset.close != null) {
      closeWindow();
      return;
    }
    if (t.dataset.day != null) {
      const anchor = t.closest("[data-detail]") ?? t;
      openDetail("conditions", anchor, Number(t.dataset.day));
      return;
    }
    if (t.dataset.nav) {
      const days = F().daily.time.length;
      const next = Math.max(0, Math.min(days - 1, S.dayIdx + Number(t.dataset.nav)));
      const anchor = S.detail?.anchor ?? $('[data-detail="conditions"]');
      openDetail(S.detail?.kind ?? "conditions", anchor, next);
      return;
    }
    if (t.dataset.detail) {
      const kind = t.dataset.detail;
      openDetail(kind, t, t.dataset.day != null ? Number(t.dataset.day) : todayIdx());
      return;
    }
    if (t.dataset.zoom) {
      S.zoom = Math.max(1, Math.min(3.2, S.zoom + Number(t.dataset.zoom) * 0.5));
      renderMapView();
      return;
    }
    if (t.dataset.layer) {
      S.layer = t.dataset.layer;
      renderMapView();
      return;
    }
    if (t.dataset.mapClose != null) {
      closeMap();
      return;
    }
    if (t.dataset.wd != null) {
      closeDetail();
    }
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    if (S.detail) {
      closeDetail();
      return;
    }
    if (S.mapOpen) {
      closeMap();
      return;
    }
    closeWindow();
  });

  // 搜索：只在侧栏里过滤
  document.addEventListener("input", (ev) => {
    if (ev.target.id !== "wx-q") return;
    const q = ev.target.value.trim();
    const nodes = document.querySelectorAll(".wx-city");
    nodes.forEach((n, i) => {
      n.hidden = q ? !S.cities[i].name.includes(q) && !S.cities[i].sub.includes(q) : false;
    });
  });

  // 拖右下角改尺寸（原型里够用：直接写宽高）
  document.addEventListener("pointerdown", (ev) => {
    const grip = ev.target.closest(".wx-grip");
    if (!grip) return;
    ev.preventDefault();
    const win = $(".wx-window");
    const r = win.getBoundingClientRect();
    const sx = ev.clientX;
    const sy = ev.clientY;
    const move = (e) => {
      win.style.width = `${Math.max(720, r.width + e.clientX - sx)}px`;
      win.style.height = `${Math.max(560, r.height + e.clientY - sy)}px`;
      if (S.detail) placePopover(S.detail.anchor);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
}

function openWindow() {
  $("#wx-window-host").hidden = false;
  document.body.classList.add("wx-open");
  if (!$(".wx-window")) render();
  rain();
}

function closeWindow() {
  closeDetail();
  closeMap();
  $("#wx-window-host").hidden = true;
  document.body.classList.remove("wx-open");
}

/* ---------------------------------------------------------------- 启动 */

function glyphGallery() {
  const codes = [0, 2, 3, 45, 51, 61, 65, 95, 71, 66, 1, 80];
  const cells = codes
    .map(
      (code) =>
        `<div class="wx-gcell"><div>${glyph(code, 1)}</div><span>${code} ${conditionName(code, 1)}</span></div>`,
    )
    .join("");
  document.body.innerHTML = `<div class="wx-gallery">${cells}
    <div class="wx-gcell"><div>${glyph(0, 0)}</div><span>0 夜间</span></div>
    <div class="wx-gcell"><div>${glyph(2, 0)}</div><span>2 夜间</span></div></div>`;
}

/** 图表里跨 SVG 引用的图案（斜纹、渐变）。 */
const SPRITE = `
<svg width="0" height="0" aria-hidden="true" style="position:absolute">
  <defs>
    <pattern id="wxHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="6" stroke="rgba(255,255,255,.16)" stroke-width="1.4"/>
    </pattern>
    <linearGradient id="wxFuture" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#6fb8ff"/><stop offset="1" stop-color="#2c7fd6"/>
    </linearGradient>
    <linearGradient id="wxSunFill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="rgba(255,214,10,.34)"/><stop offset="1" stop-color="rgba(255,214,10,0)"/>
    </linearGradient>
    <linearGradient id="wxSun" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffe14d"/><stop offset="1" stop-color="#ffb21f"/>
    </linearGradient>
    <linearGradient id="wxCloud" gradientUnits="userSpaceOnUse" x1="32" y1="15" x2="32" y2="45">
      <stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#c9dcee"/>
    </linearGradient>
    <linearGradient id="wxCloudDim" gradientUnits="userSpaceOnUse" x1="32" y1="15" x2="32" y2="45">
      <stop offset="0" stop-color="#dbe7f2"/><stop offset="1" stop-color="#9fb3c8"/>
    </linearGradient>
    <linearGradient id="wxRain" gradientUnits="userSpaceOnUse" x1="32" y1="44" x2="32" y2="60">
      <stop offset="0" stop-color="#8fd0ff"/><stop offset="1" stop-color="#2f92ff"/>
    </linearGradient>
    <linearGradient id="wxMoon" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#b9c9dd"/>
    </linearGradient>
  </defs>
</svg>`;

function boot() {
  if (location.hash.includes("still")) document.body.classList.add("wx-still");
  if (location.hash.includes("glyphs")) return glyphGallery();
  const f = F();
  document.body.innerHTML = `
    ${SPRITE}
    <div class="wx-demo">
      <div class="wx-demopanel">
        <div class="wx-demotabs"><b class="on">需要你</b><span>执行</span><span>代码评审</span><span>工作流</span></div>
        <div class="wx-demoempty">没有等你的事。</div>
        <button class="wx-weatherbtn" data-open>
          <span class="bico">${glyph(f.current.weather_code, f.current.is_day)}</span>
          <span class="btemp">${Math.round(f.current.temperature_2m)}°</span>
          <span class="blabel">天气</span>
        </button>
      </div>
      <div class="wx-window-host" id="wx-window-host"><div id="wx-app"></div></div>
    </div>`;
  render();
  bind();
  replayHash();
}

/** `weather.html#pop=wind&day=2` / `#map=1` —— 截图与探针靠它把页面停在某个状态（不必真的点）。 */
function replayHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const cityIdx = Number(h.get("city"));
  if (Number.isInteger(cityIdx) && cityIdx > 0 && cityIdx < S.cities.length) {
    S.cityIdx = cityIdx;
    $("#wx-side").innerHTML = renderSidebar();
    rerenderBoard();
  }
  const zoom = Number(h.get("zoom"));
  if (Number.isFinite(zoom) && zoom > 0 && zoom !== 1) document.body.style.zoom = String(zoom);
  if (h.get("closed") != null) {
    closeWindow();
    return;
  }
  if (h.get("map") != null) {
    openMap();
    return;
  }
  const pop = h.get("pop");
  if (!pop) return;
  const day = h.has("day") ? Number(h.get("day")) : todayIdx();
  const anchor = $(`[data-detail="${pop}"]`) ?? $("[data-detail]");
  if (anchor) openDetail(pop, anchor, day);
}

boot();
