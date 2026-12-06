/**
 * 天气面板的城市栏（#928）：本地列表（`pi.weather.cities`）、搜索加城市、删除、拖排序。
 *
 * 「我的位置」那一格（`mine`）固定第一条：不能删、不能拖，别的卡片也不能插到它前面。
 * 搜索走桥的 `/api/weather/geocode`（Open-Meteo），输入停下来 400ms 才打接口 —— 打字时
 * 先把本地那几张卡筛一遍，命中列表是补的。
 *
 * DOM 也在这里画：`.wx-cities` 里的卡片、搜索框下面的命中列表。面板只负责「换城市了，去取数」。
 */
import { tr } from "../i18n/index.ts";
import { clockText } from "./model.ts";
import { weatherApi } from "./api.ts";
import { backdropOf } from "./icons.ts";
import type { City, Forecast, GeoHit } from "./types.ts";

const CITY_KEY = "pi.weather.cities";
const DEBOUNCE_MS = 400;
const MAX_HITS = 6;
/** 同一座城（坐标差在 0.05° 内）不重复加卡。 */
const SAME_SPOT = 0.05;

const esc = (s: string): string =>
  String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c] ?? c);

/** 没存过 / 读坏了：给一张「我的位置」占位卡，打开面板时再拿定位改它。 */
const FALLBACK: City = { id: "nanjing", name: "雨花台区", sub: "江苏省", lat: 31.9955, lon: 118.7446, mine: true };

function load(): City[] {
  try {
    const raw = localStorage.getItem(CITY_KEY);
    if (raw) {
      const list = JSON.parse(raw) as City[];
      if (Array.isArray(list) && list.length) return list;
    }
  } catch {
    /* 隐私模式：只活在这次会话里 */
  }
  return [{ ...FALLBACK }];
}

export interface CityBarOpts {
  /** 窗口根：卡片、搜索框、命中列表都在里面。 */
  win: HTMLElement;
  /** 画卡片副标题（温度 / 最高最低）用。 */
  forecastOf: (id: string) => Forecast | null;
  /** 当前城市变了（点卡片 / 加完 / 删完 / 拖完）：面板重画并重新取数。 */
  picked: () => void;
}

export class CityBar {
  cities: City[] = load();
  active = 0;
  /** 定位失败：搜索框下面补一行「无法定位，请选一座城市」。 */
  geoNote = false;
  private hits: GeoHit[] = [];
  /** 搜索这条路的状态：空着 / 正在问 / 有结果 / 没结果 / 出错 —— 不再「什么都没发生」。 */
  private state: "idle" | "loading" | "done" | "empty" | "error" = "idle";
  private query = "";
  private seq = 0;
  private timer = 0;
  private dragFrom: number | null = null;
  private readonly win: HTMLElement;
  private readonly forecastOf: (id: string) => Forecast | null;
  private readonly picked: () => void;

  constructor(opts: CityBarOpts) {
    this.win = opts.win;
    this.forecastOf = opts.forecastOf;
    this.picked = opts.picked;
    this.bind();
  }

  get current(): City {
    return this.cities[this.active] ?? this.cities[0];
  }

  get mine(): City | undefined {
    return this.cities.find((c) => c.mine);
  }

  /** 定位成功之后把「我的位置」改成真实城市名。 */
  renameMine(name: string, sub: string): void {
    const mine = this.mine;
    if (!mine) return;
    if (name) mine.name = name;
    if (sub) mine.sub = sub;
    this.save();
  }

  save(): void {
    try {
      localStorage.setItem(CITY_KEY, JSON.stringify(this.cities));
    } catch {
      /* 存不下不影响这一次使用 */
    }
  }

  // ---------------------------------------------------------------- 画

  render(): void {
    const list = this.win.querySelector(".wx-cities");
    if (!list) return;
    const note = this.geoNote ? `<div class="wx-geo-note">${tr("无法定位，请选一座城市")}</div>` : "";
    list.innerHTML = note + this.cities.map((c, i) => this.card(c, i)).join("");
  }

  private card(c: City, index: number): string {
    const F = this.forecastOf(c.id);
    const temp = F ? `${Math.round(F.current.temperature_2m)}°` : "—";
    const t = F ? Math.max(0, F.daily.time.indexOf(F.current.time.slice(0, 10))) : 0;
    const tomorrow = F ? Math.min(F.daily.time.length - 1, t + 1) : 0;
    const rain = F ? F.daily.precipitation_probability_max[tomorrow] : 0;
    const kind = F ? backdropOf(F.current.weather_code) : "";
    const foot = F
      ? `${rain >= 30 ? tr("降雨 {v}%", { v: rain }) : ""}<span>${tr("最高 {hi}° 最低 {lo}°", { hi: Math.round(F.daily.temperature_2m_max[t]), lo: Math.round(F.daily.temperature_2m_min[t]) })}</span>`
      : "";
    return `<div class="wx-city${index === this.active ? " on" : ""}" data-city="${index}" data-wx="${kind}" role="button" tabindex="0"${
      c.mine ? "" : ' draggable="true"'
    }>
      <span class="wx-city-top"><b>${esc(c.name)}</b><i>${temp}</i></span>
      <span class="wx-city-sub">${esc(c.sub)}${F ? ` · ${clockText(F.current.time, true)}` : ""}</span>
      <span class="wx-city-foot">${foot}</span>${
        c.mine
          ? ""
          : `<button type="button" class="wx-city-del" data-del="${index}" aria-label="${tr("删除城市")}">✕</button>`
      }
    </div>`;
  }

  private paintHits(): void {
    const box = this.win.querySelector(".wx-hits");
    if (!(box instanceof HTMLElement)) return;
    if (!this.hits.length) {
      const note =
        this.state === "loading"
          ? tr("正在搜索…")
          : this.state === "empty"
            ? tr("没搜到「{q}」，换个说法试试", { q: this.query })
            : this.state === "error"
              ? tr("搜索失败，稍后再试")
              : "";
      box.innerHTML = note ? `<p class="wx-hit-note">${esc(note)}</p>` : "";
      box.hidden = !note;
      return;
    }
    box.innerHTML = this.hits
      .map(
        (h, i) =>
          `<button class="wx-hit" data-geo="${i}"><b>${esc(h.name)}</b><small>${esc(
            [h.admin1, h.country].filter(Boolean).join(" · "),
          )}</small></button>`,
      )
      .join("");
    box.hidden = false;
  }

  // ---------------------------------------------------------------- 交互

  private bind(): void {
    this.win.addEventListener("dragstart", (ev) => this.dragStart(ev));
    this.win.addEventListener("dragover", (ev) => this.dragOver(ev));
    this.win.addEventListener("drop", (ev) => this.drop(ev));
    this.win.addEventListener("dragend", () => this.dragStop());
  }

  private dragStart(ev: DragEvent): void {
    const card = (ev.target instanceof Element ? ev.target : null)?.closest<HTMLElement>(".wx-city");
    const index = card?.dataset.city == null ? -1 : Number(card.dataset.city);
    if (!card || index < 0 || this.cities[index]?.mine) {
      ev.preventDefault();
      return;
    }
    this.dragFrom = index;
    card.classList.add("wx-dragging");
    ev.dataTransfer?.setData("text/plain", String(index));
  }

  private dragOver(ev: DragEvent): void {
    if (this.dragFrom == null) return;
    const card = (ev.target instanceof Element ? ev.target : null)?.closest(".wx-city");
    if (!card) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
  }

  private drop(ev: DragEvent): void {
    const from = this.dragFrom;
    this.dragStop();
    if (from == null) return;
    ev.preventDefault();
    const card = (ev.target instanceof Element ? ev.target : null)?.closest<HTMLElement>(".wx-city");
    const to = card?.dataset.city == null ? this.cities.length - 1 : Number(card.dataset.city);
    this.move(from, to);
  }

  private dragStop(): void {
    this.dragFrom = null;
    this.win.querySelectorAll(".wx-dragging").forEach((n) => n.classList.remove("wx-dragging"));
  }

  /** 打字：先筛本地卡片，停手后再去问 geocoding。 */
  input(q: string): void {
    const query = q.trim();
    this.win.querySelectorAll<HTMLElement>(".wx-city").forEach((node, i) => {
      const city = this.cities[i];
      node.hidden = query ? !(city && (city.name.includes(query) || city.sub.includes(query))) : false;
    });
    this.hits = [];
    this.query = query;
    this.state = query ? "loading" : "idle";
    this.paintHits();
    window.clearTimeout(this.timer);
    const seq = ++this.seq;
    if (!query) return;
    this.timer = window.setTimeout(() => {
      void weatherApi
        .geocode(query)
        .then((list) => {
          if (seq !== this.seq) return;
          this.hits = list.slice(0, MAX_HITS);
          this.state = this.hits.length ? "done" : "empty";
          this.paintHits();
        })
        .catch(() => {
          if (seq !== this.seq) return;
          this.hits = [];
          this.state = "error";
          this.paintHits();
        });
    }, DEBOUNCE_MS);
  }

  /** 定位失败时直接把光标放进搜索框（规格：提示 + 聚焦搜索）。 */
  focusSearch(): void {
    this.win.querySelector<HTMLInputElement>(".wx-q")?.focus();
  }

  /** 点别处（或关掉搜索）：把命中列表收起来。 */
  dismissHits(): void {
    this.hits = [];
    this.state = "idle";
    this.seq += 1;
    window.clearTimeout(this.timer);
    this.paintHits();
  }

  pickCity(index: number): void {
    if (!this.cities[index]) return;
    this.active = index;
    this.render();
    this.picked();
  }

  /** 点搜索命中：已有同一座城就切过去，否则追加一张卡并选中它。 */
  add(hitIndex: number): void {
    const hit = this.hits[hitIndex];
    if (!hit) return;
    const same = this.cities.findIndex(
      (c) => Math.abs(c.lat - hit.latitude) < SAME_SPOT && Math.abs(c.lon - hit.longitude) < SAME_SPOT,
    );
    if (same >= 0) {
      this.active = same;
    } else {
      this.cities.push({
        id: `geo-${hit.id}`,
        name: hit.name,
        sub: [hit.admin1, hit.country].filter(Boolean).join(" · "),
        lat: hit.latitude,
        lon: hit.longitude,
      });
      this.active = this.cities.length - 1;
    }
    this.hits = [];
    this.state = "idle";
    this.seq += 1;
    this.paintHits();
    const box = this.win.querySelector<HTMLInputElement>(".wx-q");
    if (box) box.value = "";
    this.save();
    this.render();
    this.picked();
  }

  remove(index: number): void {
    const city = this.cities[index];
    if (!city || city.mine) return;
    this.cities.splice(index, 1);
    if (this.active > index) this.active -= 1;
    else if (this.active === index) this.active = Math.max(0, index - 1);
    this.active = Math.min(this.active, this.cities.length - 1);
    this.save();
    this.render();
    this.picked();
  }

  /** 拖排序：「我的位置」永远是第一条，所以目标位置从 1 起。 */
  move(from: number, to: number): void {
    const city = this.cities[from];
    if (!city || city.mine || from === to) return;
    const floor = this.cities[0]?.mine ? 1 : 0;
    const target = Math.max(floor, Math.min(this.cities.length - 1, to));
    if (target === from) return;
    const activeCity = this.cities[this.active];
    this.cities.splice(from, 1);
    this.cities.splice(target, 0, city);
    this.active = Math.max(0, this.cities.indexOf(activeCity));
    this.save();
    this.render();
  }
}
