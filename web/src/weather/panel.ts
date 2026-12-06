/**
 * 天气面板本体（#928）：遮罩居中窗 + 侧栏城市 + hero + 13 张卡 + 详情浮层 + 空气质量大地图。
 *
 * 数据全部经 `bridge/src/weather.ts`（1 小时缓存、出站白名单）；定位失败就退到「选地点」。
 * 样式在 `skin.css` / `cards.css` / `popover.css`（整份豁免，D541）。
 */
import { createEl as el } from "../chat.ts";
import { attachWindowGeom } from "../dialoggeom.ts";
import { appZoom, markSurface } from "../modal.ts";
import { tr } from "../i18n/index.ts";
import "./skin.css";
import "./cards.css";
import "./popover.css";
import { glyph, mini, sprite } from "./icons.ts";
import { aqiColor, clockText, dayName, moonName, rangeFrac, round, uvLevel, windDir, windLevel } from "./model.ts";
import { gauge } from "./charts.ts";
import { detailOf, type DetailKind } from "./popovers.ts";
import { legendSvg, mapSvg, nearestReadout } from "./map.ts";
import { locate, weatherApi } from "./api.ts";
import { setWeatherDock } from "./dock.ts";
import type { AirPoint } from "./model.ts";
import type { City, DistrictFeature, Districts, Forecast } from "./types.ts";
import type { SheetHost } from "../sheet-host.ts";

const CITY_KEY = "pi.weather.cities";
const TTL = 60 * 60 * 1000;
const FALLBACK: City = { id: "nanjing", name: "雨花台区", sub: "江苏省", lat: 31.9955, lon: 118.7446 };

interface Loaded {
  F: Forecast;
  at: number;
}

interface AirBox {
  at: number;
  districts: Districts | null;
  air: Map<string, AirPoint>;
}

function loadCities(): City[] {
  try {
    const raw = localStorage.getItem(CITY_KEY);
    if (raw) {
      const list = JSON.parse(raw) as City[];
      if (Array.isArray(list) && list.length) return list;
    }
  } catch {
    /* 隐私模式：只活在这次会话里 */
  }
  return [{ ...FALLBACK, mine: true }];
}

function saveCities(list: City[]): void {
  try {
    localStorage.setItem(CITY_KEY, JSON.stringify(list));
  } catch {
    /* 同上 */
  }
}

const esc = (s: string): string =>
  String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c] ?? c);

/** 打开天气面板。 */
export function openWeather(host: SheetHost): void {
  host.begin("weather");

  const back = markSurface(el("div", "sheet-back wx-back"), "window");
  const win = el("section", "sheet wx-window");
  win.setAttribute("role", "dialog");
  win.setAttribute("aria-modal", "true");
  win.setAttribute("aria-label", tr("天气"));
  win.innerHTML = `${sprite()}
    <header class="wx-titlebar">
      <span class="wx-lights"><button class="close" data-close aria-label="${tr("关闭")}"></button><i class="min"></i><button class="max" data-max aria-label="${tr("最大化")}"></button></span>
      <span class="wx-title">${tr("天气")}</span>
      <button class="wx-x" data-close aria-label="${tr("关闭")}">✕</button>
    </header>
    <div class="wx-body">
      <aside class="wx-side"><div class="wx-search"><span>⌕</span><input class="wx-q" placeholder="${tr("搜索城市")}" aria-label="${tr("搜索城市")}" /></div><div class="wx-cities"></div></aside>
      <main class="wx-content">
        <div class="wx-sky"><canvas class="wx-rain"></canvas></div>
        <div class="wx-scroll"><div class="wx-stage"></div><div class="wx-footer"></div></div>
        <div class="wx-pop" hidden></div>
        <div class="wx-mapview" hidden></div>
      </main>
    </div>
    <span class="wx-grip" aria-hidden="true"></span>`;
  back.append(win);
  attachWindowGeom("weather", { back, panel: win, min: [720, 560] });
  host.mount(back, () => panel.destroy());

  const panel = new Panel(host, back, win);
  panel.start();
}

class Panel {
  private cities: City[] = loadCities();
  private active = 0;
  private loaded = new Map<string, Loaded>();
  private boxes = new Map<string, AirBox>();
  private detail: { kind: DetailKind; day: number } | null = null;
  private mapOpen = false;
  private layer: "aqi" | "pm25" = "aqi";
  private zoom = 1;
  private strip: "cloud" | "precip" | "wind" = "precip";
  private timer = 0;
  private raf = 0;
  private geoNote = false;
  private maxed = false;
  /** 浮层 / 大地图开着时，Esc 归面板：挂 window 捕获，压住面板自己那层（D532 同一手法）。 */
  private escGuard: ((ev: KeyboardEvent) => void) | null = null;
  private readonly host: SheetHost;
  private readonly back: HTMLElement;
  private readonly win: HTMLElement;

  constructor(host: SheetHost, back: HTMLElement, win: HTMLElement) {
    this.host = host;
    this.back = back;
    this.win = win;
  }

  // ---------------------------------------------------------------- 生命周期

  start(): void {
    this.win.addEventListener("click", (ev) => this.onClick(ev));
    this.win.addEventListener("input", (ev) => this.onInput(ev));
    this.win.addEventListener("keydown", (ev) => this.onKey(ev));
    this.startRain();
    void this.boot();
  }

  destroy(): void {
    window.clearInterval(this.timer);
    cancelAnimationFrame(this.raf);
    this.guardEsc(false);
    this.loaded.clear();
    this.boxes.clear();
  }

  private async boot(): Promise<void> {
    this.renderSidebar();
    this.renderStage(true);
    const mine = this.cities.find((c) => c.mine);
    const pos = await locate();
    if (pos && mine) {
      mine.lat = pos.lat;
      mine.lon = pos.lon;
      try {
        const name = await weatherApi.reverse(pos.lat, pos.lon);
        if (name.city) mine.name = name.city;
        if (name.region) mine.sub = name.region;
        saveCities(this.cities);
      } catch {
        /* 反查失败就留着坐标与默认名 */
      }
    } else if (!pos) {
      this.geoNote = true;
    }
    this.renderSidebar();
    await this.refresh(true);
    this.timer = window.setInterval(() => void this.refresh(true), TTL);
  }

  /** 拉当前城市的预报（+ 空气质量与区县边界），失败保留旧数据。 */
  private async refresh(force: boolean): Promise<void> {
    const city = this.cities[this.active];
    const hit = this.loaded.get(city.id);
    if (!force && hit && Date.now() - hit.at < TTL) return;
    try {
      const F = await weatherApi.forecast(city.lat, city.lon);
      this.loaded.set(city.id, { F, at: Date.now() });
      setWeatherDock({
        name: city.name,
        temp: F.current.temperature_2m,
        code: F.current.weather_code,
        isDay: F.current.is_day,
      });
      this.renderStage(false);
      void this.loadAir(city);
    } catch {
      this.renderStage(false);
    }
  }

  private async loadAir(city: City): Promise<void> {
    const box = this.boxes.get(city.id);
    if (box && Date.now() - box.at < TTL) return;
    try {
      const districts = await weatherApi.districts(city.lat, city.lon).catch(() => null);
      const points: [number, number][] = (districts?.features ?? []).map((f: DistrictFeature) => [
        f.properties.center[1],
        f.properties.center[0],
      ]);
      const samples = points.length ? await weatherApi.air(points) : [];
      const air = new Map<string, AirPoint>();
      (districts?.features ?? []).forEach((f, i) => {
        const s = samples[i];
        if (s) air.set(f.properties.name, s.current);
      });
      this.boxes.set(city.id, { at: Date.now(), districts, air });
      this.renderStage(false);
    } catch {
      this.boxes.set(city.id, { at: Date.now(), districts: null, air: new Map() });
    }
  }

  // ---------------------------------------------------------------- 渲染

  private get city(): City {
    return this.cities[this.active] ?? this.cities[0];
  }

  private get forecast(): Forecast | null {
    return this.loaded.get(this.city.id)?.F ?? null;
  }

  private todayIdx(F: Forecast): number {
    const i = F.daily.time.indexOf(F.current.time.slice(0, 10));
    return i < 0 ? 0 : i;
  }

  private nowHour(F: Forecast): number {
    return Math.max(0, F.hourly.time.indexOf(`${F.current.time.slice(0, 13)}:00`));
  }

  private renderSidebar(): void {
    const list = this.win.querySelector(".wx-cities");
    if (!list) return;
    list.innerHTML = this.cities
      .map((c, i) => {
        const F = this.loaded.get(c.id)?.F;
        const temp = F ? `${Math.round(F.current.temperature_2m)}°` : "—";
        const t = F ? Math.max(0, F.daily.time.indexOf(F.current.time.slice(0, 10))) : 0;
        const tomorrow = F ? Math.min(F.daily.time.length - 1, t + 1) : 0;
        const rain = F ? F.daily.precipitation_probability_max[tomorrow] : 0;
        const kind = F ? this.wxKind(F.current.weather_code) : "";
        return `<button class="wx-city${i === this.active ? " on" : ""}" data-city="${i}" data-wx="${kind}">
          <span class="wx-city-top"><b>${esc(c.name)}</b><i>${temp}</i></span>
          <span class="wx-city-sub">${esc(c.sub)}${F ? ` · ${clockText(F.current.time, true)}` : ""}</span>
          <span class="wx-city-foot"><span>${F && rain >= 30 ? tr("降雨 {v}%", { v: rain }) : ""}</span>
            <span>${F ? tr("最高 {hi}° 最低 {lo}°", { hi: Math.round(F.daily.temperature_2m_max[t]), lo: Math.round(F.daily.temperature_2m_min[t]) }) : ""}</span></span>
        </button>`;
      })
      .join("");
    if (this.geoNote) {
      list.insertAdjacentHTML("beforeend", `<div class="wx-geo-note">${tr("无法定位，请选一座城市")}</div>`);
    }
  }

  private wxKind(code: number): string {
    if (code >= 95 || (code >= 51 && code < 71)) return "rain";
    if (code >= 71 && code <= 77) return "snow";
    return code <= 1 ? "clear" : "";
  }

  private renderStage(skeleton: boolean): void {
    const stage = this.win.querySelector(".wx-stage");
    const foot = this.win.querySelector(".wx-footer");
    if (!stage || !foot) return;
    const F = this.forecast;
    if (!F) {
      stage.innerHTML = `<div class="wx-hero"><div class="wx-hero-loc"><span>${esc(this.city.name)}</span></div><div class="wx-hero-temp">—</div></div>`;
      foot.innerHTML = `<span>${skeleton ? tr("正在取天气…") : tr("暂时取不到天气")}</span>`;
      return;
    }
    const t = this.todayIdx(F);
    const updated = this.loaded.get(this.city.id);
    stage.innerHTML = this.hero(F, t) + this.board(F, t);
    foot.innerHTML = `<span>${tr("{city}附近天气", { city: esc(this.city.name) })}</span><span>${
      updated ? tr("数据更新于 {t}", { t: clockText(F.current.time, true) }) : ""
    }</span>`;
    if (this.detail) this.reopenDetail();
  }

  private hero(F: Forecast, t: number): string {
    return `<div class="wx-hero">
      <div class="wx-hero-loc">${mini("cloud")}<span>${esc(this.city.name)}</span></div>
      <div class="wx-hero-temp">${Math.round(F.current.temperature_2m)}°</div>
      <div class="wx-hero-range">${tr("最高")} <b>${Math.round(F.daily.temperature_2m_max[t])}°</b> ${tr("最低")} <b>${Math.round(F.daily.temperature_2m_min[t])}°</b></div>
      <div class="wx-hero-cond">${this.condKey(F.current.weather_code)}</div>
    </div>`;
  }

  private condKey(code: number): string {
    const map: Record<string, string> = {
      clear: tr("晴"),
      partly: tr("多云"),
      cloudy: tr("多云"),
      overcast: tr("阴"),
      fog: tr("雾"),
      drizzle: tr("毛毛雨"),
      rain: tr("雨"),
      heavyRain: tr("大雨"),
      thunder: tr("雷暴"),
      snow: tr("雪"),
      sleet: tr("雨夹雪"),
    };
    return map[this.glyphKey(code)] ?? tr("多云");
  }

  private glyphKey(code: number): string {
    const table: [number[], string][] = [
      [[0], "clear"],
      [[1, 2], "partly"],
      [[3], "overcast"],
      [[45, 48], "fog"],
      [[51, 53, 55, 56, 57], "drizzle"],
      [[61, 63], "rain"],
      [[65, 66, 67], "heavyRain"],
      [[71, 73, 75, 77], "snow"],
      [[80, 81], "rain"],
      [[82], "heavyRain"],
      [[85, 86], "snow"],
      [[95, 96, 99], "thunder"],
    ];
    for (const [codes, name] of table) if (codes.includes(code)) return name;
    return "cloudy";
  }

  private board(F: Forecast, t: number): string {
    const box = this.boxes.get(this.city.id);
    const cards = [
      this.card("wind", "wind", tr("风"), this.windCard(F)),
      this.card("moon", "moon", moonName(F.daily.moon_phase[t]), this.moonCard(F, t)),
      this.card("conditions", "cond", tr("天气状况"), this.hoursCard(F), "wx-card-wide"),
      this.card("sunrise", "sun", tr("日出"), this.sunCard(F, t)),
      this.card("uv", "uv", tr("紫外线指数"), this.uvCard(F)),
      this.card("feels", "feels", tr("体感温度"), this.feelsCard(F)),
      this.card("average", "avg", tr("平均"), this.avgCard(F, t)),
      this.card("precip", "precip", tr("降水"), this.precipCard(F)),
      this.card("visibility", "vis", tr("能见度"), this.visCard(F)),
      this.daysCard(F, t),
      this.mapCard(F, box),
      this.card("humidity", "hum", tr("湿度"), this.humCard(F)),
      this.card("pressure", "press", tr("气压"), this.pressCard(F)),
    ];
    return `<div class="wx-board">${cards.join("")}</div>`;
  }

  private card(id: string, area: string, title: string, body: string, extra = ""): string {
    return `<div class="wx-card ${extra}" data-detail="${id}" style="grid-area:${area}" role="button" tabindex="0">
      <span class="wx-card-h">${mini(id)}${title}</span>${body}</div>`;
  }

  private windCard(F: Forecast): string {
    const cur = F.current;
    return `<div class="wx-compass"><span class="c-n">${tr("北")}</span><span class="c-e">${tr("东")}</span><span class="c-s">${tr("南")}</span><span class="c-w">${tr("西")}</span>
      <div class="wx-needle" style="transform:rotate(${cur.wind_direction_10m}deg)"><i></i></div><b>${windLevel(cur.wind_speed_10m)}</b><small>${tr("级")}</small></div>
      <span class="wx-card-foot">${tr("{dir}阵风: {v}米每秒", { dir: windDir(cur.wind_direction_10m), v: round(cur.wind_gusts_10m, 1) })}</span>`;
  }

  private moonCard(F: Forecast, t: number): string {
    const next = Math.min(t + 1, F.daily.time.length - 1);
    return `<div class="wx-moondot">${moonName(F.daily.moon_phase[t])}</div>
      <span class="wx-card-foot">${tr("下次月出: {t}", { t: clockText(F.daily.moonrise[next], true) })}</span>`;
  }

  private hoursCard(F: Forecast): string {
    const from = this.nowHour(F);
    const t = this.todayIdx(F);
    const sunrise = F.daily.sunrise[t]?.split("T")[1]?.slice(0, 2) ?? "";
    const cells: string[] = [];
    for (let i = from; i < from + 12 && i < F.hourly.time.length; i += 1) {
      const label = i === from ? tr("现在") : clockText(F.hourly.time[i]);
      const second =
        this.strip === "cloud"
          ? `${Math.round(F.hourly.cloud_cover[i])}%`
          : this.strip === "wind"
            ? `${round(F.hourly.wind_speed_10m[i], 1)}`
            : `${Math.round(F.hourly.precipitation_probability[i] ?? 0)}%`;
      cells.push(
        `<div class="wx-hr"><span class="t">${label}</span>${glyph(F.hourly.weather_code[i], 1)}<span class="p">${second}</span><span class="v">${Math.round(F.hourly.temperature_2m[i])}°</span></div>`,
      );
      if (F.hourly.time[i].slice(11, 13) === sunrise && cells.length < 12) {
        cells.push(
          `<div class="wx-hr wx-hr-sun"><span class="t">${clockText(F.daily.sunrise[t])}</span>${glyph(0, 1)}<span class="p">${tr("日出")}</span><span class="v"></span></div>`,
        );
      }
    }
    const seg = (id: string, label: string): string =>
      `<button class="wx-segbtn${this.strip === id ? " on" : ""}" data-strip="${id}" aria-label="${label}">${mini(id === "cloud" ? "cloud" : id)}</button>`;
    return `<div class="wx-strip-head">${seg("cloud", tr("云量"))}${seg("precip", tr("降水"))}${seg("wind", tr("风"))}</div>
      <div class="wx-hours">${cells.join("")}</div>`;
  }

  private sunCard(F: Forecast, t: number): string {
    return `<div class="wx-big-val">${clockText(F.daily.sunrise[t], true)}</div>
      <span class="wx-card-foot">${tr("日落: {t}", { t: clockText(F.daily.sunset[t], true) })}</span>`;
  }

  private uvCard(F: Forecast): string {
    const v = F.hourly.uv_index[this.nowHour(F)] ?? 0;
    return `<div class="wx-big-val">${Math.round(v)}</div><div class="wx-uvlevel">${uvLevel(v)}</div>
      <div class="wx-ramp"></div>
      <span class="wx-card-foot">${tr("接下来持续较低。")}</span>`;
  }

  private feelsCard(F: Forecast): string {
    const diff = F.current.apparent_temperature - F.current.temperature_2m;
    return `<div class="wx-big-val">${Math.round(F.current.apparent_temperature)}°</div>
      <span class="wx-card-foot">${diff >= 0 ? tr("体感温度更高。") : tr("体感温度更低。")}</span>`;
  }

  private avgCard(F: Forecast, t: number): string {
    const hi = F.daily.temperature_2m_max[t];
    const mean = F.daily.temperature_2m_mean[t];
    return `<div class="wx-plus">+${Math.abs(Math.round(hi - mean))}°</div><div class="wx-plus-sub">${tr("高于日均最高温")}</div>
      <div class="wx-two"><div><span>${tr("今天平均值")}</span><b>${Math.round(mean)}°</b></div><div><span>${tr("平均最高")}</span><b>${Math.round(hi)}°</b></div></div>`;
  }

  private precipCard(F: Forecast): string {
    const from = this.nowHour(F);
    const total = round(
      F.hourly.precipitation.slice(Math.max(0, from - 24), from).reduce((a, b) => a + b, 0),
      1,
    );
    return `<div class="wx-big-val">${tr("{v}毫米", { v: total })}</div><div class="wx-big-sub">${tr("过去 24 小时")}</div>
      <span class="wx-card-foot">${tr("预计未来 24 小时内降水量为 {v} 毫米。", { v: Math.round(F.daily.precipitation_sum[this.todayIdx(F)] ?? 0) })}</span>`;
  }

  private visCard(F: Forecast): string {
    return `<div class="wx-big-val">${tr("{v}公里", { v: round(F.current.visibility / 1000, 1) })}</div>
      <span class="wx-card-foot">${F.current.visibility < 4000 ? tr("薄雾影响了能见度。") : tr("能见度良好，适合出行。")}</span>`;
  }

  private daysCard(F: Forecast, t: number): string {
    const lo = Math.min(...F.daily.temperature_2m_min);
    const hi = Math.max(...F.daily.temperature_2m_max);
    const rows = F.daily.time
      .map((iso, i) => {
        if (i < t) return "";
        const a = rangeFrac(F.daily.temperature_2m_min[i], lo, hi);
        const b = rangeFrac(F.daily.temperature_2m_max[i], lo, hi);
        const prob = F.daily.precipitation_probability_max[i];
        return `<div class="wx-day" data-detail="conditions" data-day="${i}" role="button" tabindex="0">
          <span class="d">${dayName(iso, F.daily.time[t])}</span><span class="g">${glyph(F.daily.weather_code[i], 1)}</span>
          <span class="p">${prob >= 20 ? `${prob}%` : ""}</span>
          <span class="bar"><i style="left:${(a * 100).toFixed(1)}%;width:${Math.max(5, (b - a) * 100).toFixed(1)}%"></i></span>
          <span class="mn">${Math.round(F.daily.temperature_2m_min[i])}°</span><span class="mx">${Math.round(F.daily.temperature_2m_max[i])}°</span></div>`;
      })
      .join("");
    return `<div class="wx-card wx-days" style="grid-area:days"><div class="wx-days-inner">${rows}</div></div>`;
  }

  private mapCard(F: Forecast, box: AirBox | undefined): string {
    if (!box?.districts?.features.length) {
      return `<div class="wx-card" data-detail="map" style="grid-area:map" role="button" tabindex="0">
        <span class="wx-card-h">${mini("map")}${tr("空气质量地图")}</span>
        <div class="wx-map-empty">${tr("这里还没有区县边界")}</div></div>`;
    }
    const c = this.city;
    return `<div class="wx-card wx-mapcard" data-detail="map" style="grid-area:map" role="button" tabindex="0">
      <span class="wx-card-h">${mini("map")}${tr("空气质量地图")}</span>
      <div class="wx-mapthumb">${mapSvg({ districts: box.districts, air: box.air, center: [c.lat, c.lon], w: 360, h: 300, labels: true, focus: [c.lat, c.lon], span: 0.62, labelMin: 52 })}
      <b class="wx-map-city">${esc(c.name)}</b></div></div>`;
  }

  private humCard(F: Forecast): string {
    const dew = F.hourly.dew_point_2m[this.nowHour(F)] ?? 0;
    return `<div class="wx-big-val">${Math.round(F.current.relative_humidity_2m)}%</div>
      <span class="wx-card-foot">${tr("目前露点温度为 {v}°。", { v: Math.round(dew) })}</span>`;
  }

  private pressCard(F: Forecast): string {
    const v = Math.round(F.current.pressure_msl);
    return `<div class="wx-press">${gauge({ w: 96, h: 74, value: v })}<div class="wx-press-val"><b>${v.toLocaleString("en-US")}</b><span>${tr("百帕")}</span></div></div>
      <div class="wx-press-scale"><span>${tr("低")}</span><span>${tr("高")}</span></div>`;
  }

  // ---------------------------------------------------------------- 浮层与大地图

  private reopenDetail(): void {
    const d = this.detail;
    if (!d) return;
    const anchor = this.win.querySelector(`[data-detail="${d.kind}"]`);
    if (anchor instanceof HTMLElement) this.showDetail(d.kind, d.day, anchor);
  }

  private showDetail(kind: DetailKind, day: number, anchor: HTMLElement): void {
    const F = this.forecast;
    const pop = this.win.querySelector(".wx-pop");
    if (!F || !pop) return;
    const content = detailOf(
      {
        F,
        now: new Date(F.current.time),
        today: F.current.time.slice(0, 10),
        nowHour: this.nowHour(F),
        todayIdx: this.todayIdx(F),
      },
      kind,
      day,
    );
    this.detail = { kind, day };
    pop.innerHTML = `<div class="wx-pop-arrow"></div><div class="wx-pop-inner" role="dialog" aria-label="${esc(content.title)}">
      <div class="wx-pop-head">${mini(content.mini)}<span>${esc(content.title)}</span></div><div class="wx-pop-body">${content.body}</div></div>`;
    pop.removeAttribute("hidden");
    this.guardEsc(true);
    this.placePopover(pop as HTMLElement, anchor);
  }

  private placePopover(pop: HTMLElement, anchor: HTMLElement): void {
    const surface = this.win.querySelector(".wx-content");
    const box = pop.querySelector(".wx-pop-inner");
    if (!(surface instanceof HTMLElement) || !(box instanceof HTMLElement)) return;
    const z = appZoom();
    const s = surface.getBoundingClientRect();
    const a = anchor.getBoundingClientRect();
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const gap = 8;
    let left = (a.right - s.left) / z + gap;
    let side = "left";
    if (left + w > s.width / z - 6) {
      left = (a.left - s.left) / z - w - gap;
      side = "right";
    }
    left = Math.max(6, Math.min(s.width / z - w - 6, left));
    const top = Math.max(6, Math.min(s.height / z - h - 6, (a.top - s.top) / z + a.height / z / 2 - h / 2));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.dataset.side = side;
    const arrow = pop.querySelector(".wx-pop-arrow");
    if (arrow instanceof HTMLElement) {
      arrow.style.top = `${Math.max(18, Math.min(h - 18, (a.top - s.top) / z + a.height / z / 2 - top))}px`;
      arrow.style.left = side === "left" ? "-6px" : `${w - 6}px`;
    }
  }

  private closeDetail(): void {
    const pop = this.win.querySelector(".wx-pop");
    if (pop instanceof HTMLElement) {
      pop.setAttribute("hidden", "");
      pop.innerHTML = "";
    }
    this.detail = null;
    if (!this.mapOpen) this.guardEsc(false);
  }

  /** 浮层或大地图开着 → Esc 先关它们；都关了就把监听摘掉，交回面板那层。 */
  private guardEsc(on: boolean): void {
    if (on && !this.escGuard) {
      this.escGuard = (ev: KeyboardEvent): void => {
        if (ev.key !== "Escape") return;
        ev.stopPropagation();
        ev.preventDefault();
        if (this.detail) this.closeDetail();
        else if (this.mapOpen) this.closeMap();
      };
      window.addEventListener("keydown", this.escGuard, true);
    } else if (!on && this.escGuard) {
      window.removeEventListener("keydown", this.escGuard, true);
      this.escGuard = null;
    }
  }

  private openMap(): void {
    const box = this.boxes.get(this.city.id);
    const view = this.win.querySelector(".wx-mapview");
    if (!box?.districts || !(view instanceof HTMLElement)) return;
    this.mapOpen = true;
    this.guardEsc(true);
    this.renderMap();
    view.removeAttribute("hidden");
  }

  private renderMap(): void {
    const box = this.boxes.get(this.city.id);
    const view = this.win.querySelector(".wx-mapview");
    if (!box?.districts || !(view instanceof HTMLElement)) return;
    const c = this.city;
    const samples = box.districts.features
      .map((f: DistrictFeature) => {
        const air = box.air.get(f.properties.name);
        return air ? { name: f.properties.name, lat: f.properties.center[1], lon: f.properties.center[0], air } : null;
      })
      .filter((x): x is { name: string; lat: number; lon: number; air: AirPoint } => x !== null);
    const read = nearestReadout(samples, [c.lat, c.lon]);
    view.innerHTML = `
      <div class="wx-mapcanvas">${mapSvg({
        districts: box.districts,
        air: box.air,
        center: [c.lat, c.lon],
        w: 1000,
        h: 700,
        labels: true,
        zoom: this.zoom,
        layer: this.layer,
        focus: [c.lat, c.lon],
        span: 0.95,
        labelMin: 58,
      })}<b class="wx-map-city">${esc(c.name)}</b></div>
      <button class="wx-map-close" data-map-close aria-label="${tr("关闭地图")}">✕</button>
      <div class="wx-map-legend"><span>${this.layer === "pm25" ? "PM2.5" : "AQI (CN)"}</span>${legendSvg({ layer: this.layer })}</div>
      <div class="wx-map-zoom"><button data-zoom="-1" aria-label="${tr("缩小")}">−</button><button data-zoom="1" aria-label="${tr("放大")}">+</button></div>
      <div class="wx-map-tools"><button class="${this.layer === "aqi" ? "on" : ""}" data-layer="aqi">AQI</button><button class="${this.layer === "pm25" ? "on" : ""}" data-layer="pm25">PM2.5</button></div>
      ${read ? `<div class="wx-map-readout"><span style="background:${aqiColor(read.aqi)}">${read.aqi ?? "—"}</span><div><b>${esc(read.district)}</b><small>${esc(read.level)} · PM2.5 ${Math.round(read.pm25)}</small></div></div>` : ""}`;
  }

  private closeMap(): void {
    this.mapOpen = false;
    const view = this.win.querySelector(".wx-mapview");
    if (view instanceof HTMLElement) view.setAttribute("hidden", "");
    if (!this.detail) this.guardEsc(false);
  }

  // ---------------------------------------------------------------- 事件

  private onClick(ev: Event): void {
    const target = ev.target;
    if (!(target instanceof Element)) return;
    const hit = target.closest<HTMLElement>(
      "[data-city],[data-detail],[data-day],[data-nav],[data-strip],[data-close],[data-max],[data-zoom],[data-layer],[data-map-close],[data-wd]",
    );
    if (!hit) {
      if (!target.closest(".wx-pop")) this.closeDetail();
      return;
    }
    this.dispatch(hit);
  }

  /** 按 data-* 分派；每个分支的活都已拆到下面的小方法里。 */
  private dispatch(hit: HTMLElement): void {
    const d = hit.dataset;
    if (d.close != null) return void this.host.close();
    if (d.max != null) return this.toggleMax();
    if (d.city != null) return this.pickCity(Number(d.city));
    if (d.strip) return this.setStrip(d.strip as "cloud" | "precip" | "wind");
    if (d.day != null) return this.showDetail("conditions", Number(d.day), hit);
    if (d.nav) return this.stepDay(Number(d.nav));
    if (d.detail) {
      const F = this.forecast;
      return this.showDetail(d.detail as DetailKind, F ? this.todayIdx(F) : 0, hit);
    }
    if (d.zoom) return this.zoomBy(Number(d.zoom));
    if (d.layer) return this.setLayer(d.layer === "pm25" ? "pm25" : "aqi");
    if (d.mapClose != null) this.closeMap();
  }

  private toggleMax(): void {
    this.maxed = !this.maxed;
    this.win.classList.toggle("wx-maxed", this.maxed);
  }

  private pickCity(index: number): void {
    this.active = index;
    this.closeDetail();
    this.closeMap();
    this.renderSidebar();
    this.renderStage(true);
    void this.refresh(false);
  }

  private setStrip(strip: "cloud" | "precip" | "wind"): void {
    this.strip = strip;
    if (this.forecast) this.renderStage(false);
  }

  private zoomBy(delta: number): void {
    this.zoom = Math.max(1, Math.min(3.2, this.zoom + delta * 0.5));
    this.renderMap();
  }

  private setLayer(layer: "aqi" | "pm25"): void {
    this.layer = layer;
    this.renderMap();
  }

  /** 周条上的 ‹ ›：按天前后挪一格。 */
  private stepDay(delta: number): void {
    const F = this.forecast;
    if (!F || !this.detail) return;
    const next = Math.max(0, Math.min(F.daily.time.length - 1, this.detail.day + delta));
    const anchor = this.win.querySelector(`[data-detail="${this.detail.kind}"]`);
    if (anchor instanceof HTMLElement) this.showDetail(this.detail.kind, next, anchor);
  }

  private onInput(ev: Event): void {
    const target = ev.target;
    if (!(target instanceof HTMLInputElement) || !target.classList.contains("wx-q")) return;
    const q = target.value.trim();
    this.win.querySelectorAll<HTMLElement>(".wx-city").forEach((node, i) => {
      const city = this.cities[i];
      node.hidden = q ? !(city && (city.name.includes(q) || city.sub.includes(q))) : false;
    });
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.key !== "Escape") return;
    if (this.detail) {
      ev.stopPropagation();
      this.closeDetail();
      return;
    }
    if (this.mapOpen) {
      ev.stopPropagation();
      this.closeMap();
    }
  }

  // ---------------------------------------------------------------- 雨

  private startRain(): void {
    const canvas = this.win.querySelector(".wx-rain");
    if (!(canvas instanceof HTMLCanvasElement)) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    let w = 0;
    let h = 0;
    const drops: { x: number; y: number; len: number; v: number; o: number }[] = [];
    const resize = (): void => {
      const box = canvas.parentElement?.getBoundingClientRect();
      if (!box) return;
      w = box.width;
      h = box.height;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drops.length = 0;
      const count = reduce ? 60 : 150;
      for (let i = 0; i < count; i += 1) {
        drops.push({
          x: Math.random() * w,
          y: Math.random() * h,
          len: 8 + Math.random() * 20,
          v: 260 + Math.random() * 400,
          o: 0.05 + Math.random() * 0.2,
        });
      }
    };
    resize();
    const draw = (dt: number): void => {
      ctx.clearRect(0, 0, w, h);
      ctx.lineWidth = 1;
      for (const d of drops) {
        if (!reduce) {
          d.y += d.v * dt;
          d.x -= d.v * dt * 0.12;
          if (d.y > h) {
            d.y = -20;
            d.x = Math.random() * w;
          }
        }
        ctx.strokeStyle = `rgba(190,215,240,${d.o})`;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x - d.len * 0.12, d.y + d.len);
        ctx.stroke();
      }
    };
    draw(0);
    if (reduce) return;
    let last = performance.now();
    const tick = (t: number): void => {
      draw(Math.min(64, t - last) / 1000);
      last = t;
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
}
