/**
 * 内网通「MiniCod」面板（原 TK27 联机）：游戏页的第四个页签，含局域网房间与人机模式入口。
 *
 * 与铁幕黄昏一样，游戏画面放在挂在 `document.body` 上的固定定位 iframe 里（位置跟随页签
 * 内容区 `mount(host)`），切走页签只切 `hidden` 不销毁 iframe，切回来接着打、不掉线。
 * 房间服务器跑在各台机器的 peer 进程里：房主机器起权威房间（原版 `sim` 物理 + `proto` 协议），
 * 好友浏览器直接连房主机器的 `http://<ip>:<peerPort>/tk27/` 加载客户端并入房。
 */
import { tr } from "../i18n/index.ts";
import { buildSoloCard } from "./minicod-solo.ts";
import type { SoloStartRequest } from "./minicod-solo.ts";

interface Tk27RoomItem {
  id: string;
  title: string;
  map: string;
  mode: string;
  ownerName: string;
  ownerNodeId: string;
  players: number;
  maxPlayers: number;
  limit: number;
  local: boolean;
  host: string;
  gameUrl: string;
}

interface Tk27Meta {
  maps: { id: string; name: string; cn: string }[];
  modes: { id: string; name: string; limits: number[] }[];
  self?: { nickname: string; port: number; nodeId: string };
}

function validLimit(v: string | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 5 ? n : 30;
}

function noopToast(): void {
  // 默认不弹提示
}

function mapLabel(m: { id: string; name: string; cn: string }): string {
  // cn 只在中文界面用，且稳定 id 查表翻译（i18n-check 静态识别字面量键）
  if (m.id === "switchyard") return tr("编组站");
  if (m.id === "piazza") return tr("月光广场");
  return m.name;
}

function modeLabel(id: string): string {
  if (id === "tdm") return tr("团队死斗");
  if (id === "climb") return tr("枪王进阶");
  return tr("个人死斗");
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `${res.status}`);
  return data;
}

export class Tk27Panel {
  private readonly el = document.createElement("div");
  private readonly lobby = document.createElement("div");
  private readonly list = document.createElement("div");
  private readonly status = document.createElement("span");
  private readonly formCard = document.createElement("div");
  private readonly backBtn = document.createElement("button");
  private readonly fsBtn = document.createElement("button");
  private readonly frameBox = document.createElement("div");
  private frame: HTMLIFrameElement | null = null;
  private host: HTMLElement | null = null;
  private ro: ResizeObserver | null = null;
  private active = false;
  private loading = false;
  private timer: number | null = null;
  private meta: Tk27Meta = {
    maps: [
      { id: "switchyard", name: "Switchyard", cn: "Switchyard" },
      { id: "piazza", name: "Monteluna", cn: "Monteluna" },
    ],
    modes: [
      { id: "ffa", name: "ffa", limits: [15, 20, 30, 50] },
      { id: "tdm", name: "tdm", limits: [20, 30, 40, 60] },
      { id: "climb", name: "climb", limits: [8, 12, 16, 24] },
    ],
  };
  private rooms: Tk27RoomItem[] = [];
  private mapSel: HTMLSelectElement | null = null;
  private modeSel: HTMLSelectElement | null = null;
  private limitSel: HTMLSelectElement | null = null;
  private titleInput: HTMLInputElement | null = null;
  private soloCard: HTMLElement | null = null;

  private readonly toast: (msg: string) => void;

  constructor(toast: (msg: string) => void = noopToast) {
    this.toast = toast;
    this.el.className = "tk27-root";
    this.el.hidden = true;
    document.addEventListener("fullscreenchange", () => this.syncFullscreenUi());
    window.addEventListener("resize", () => {
      if (this.active) this.syncRect();
    });
    document.addEventListener(
      "scroll",
      () => {
        if (this.active) this.syncRect();
      },
      true,
    );
    this.buildDom();
  }

  private buildDom(): void {
    const bar = document.createElement("div");
    bar.className = "tk27-bar";
    const title = document.createElement("div");
    title.className = "tk27-title";
    title.textContent = "MiniCod";
    this.status.className = "tk27-status";
    this.status.textContent = tr("正在查找房间…");

    const refresh = this.btn(tr("刷新"), "tk27-btn", () => void this.loadRooms(true));
    const createBtn = this.btn(tr("开房间"), "tk27-btn", () => {
      this.formCard.hidden = !this.formCard.hidden;
    });
    this.backBtn.className = "tk27-btn tk27-back";
    this.backBtn.textContent = tr("返回大厅");
    this.backBtn.hidden = true;
    this.backBtn.addEventListener("click", () => this.leaveRoom());
    this.fsBtn.className = "tk27-btn tk27-fs";
    this.fsBtn.textContent = tr("进入全屏");
    this.fsBtn.addEventListener("click", () => void this.toggleFullscreen());
    bar.append(title, this.status, createBtn, refresh, this.fsBtn, this.backBtn);

    this.formCard.className = "tk27-create";
    this.buildForm();
    this.soloCard = buildSoloCard({
      maps: this.meta.maps,
      modes: this.meta.modes,
      labels: { mapLabel, modeLabel },
      makeSelect: (options, cls) => this.select(options, cls),
      makeBtn: (label, cls, run) => this.btn(label, cls, run),
      onStart: (req) => void this.startSolo(req),
    });
    this.lobby.className = "tk27-lobby";
    this.list.className = "tk27-list";
    const hint = document.createElement("p");
    hint.className = "tk27-hint";
    hint.textContent = tr(
      "首次进入需加载地图模型（几十 MB，之后会缓存）。操作：WASD 移动 · 左键射击 · 右键开镜 · Space 跳跃 · Shift 冲刺 · R 换弹 · F 开门 · Tab 计分板 · Esc 释放鼠标 / 菜单（切页签前请先按 Esc 释放鼠标）。",
    );
    this.lobby.append(this.soloCard, this.formCard, this.list, hint);

    this.frameBox.className = "tk27-stage";
    this.frameBox.hidden = true;
    this.el.append(bar, this.lobby, this.frameBox);
  }

  private btn(label: string, cls: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }

  private select(options: { value: string; label: string }[], cls: string): HTMLSelectElement {
    const s = document.createElement("select");
    s.className = cls;
    for (const o of options) {
      const opt = document.createElement("option");
      opt.value = o.value;
      opt.textContent = o.label;
      s.append(opt);
    }
    return s;
  }

  private buildForm(): void {
    this.formCard.classList.add("tk27-lan-create");
    const head = document.createElement("div");
    head.className = "tk27-create-head";
    head.textContent = tr("局域网联机：创建房间与同事对战，或从下方房间列表加入");

    this.mapSel = this.select(
      this.meta.maps.map((m) => ({ value: m.id, label: mapLabel(m) })),
      "tk27-select tk27-map",
    );
    this.modeSel = this.select(
      this.meta.modes.map((m) => ({ value: m.id, label: modeLabel(m.id) })),
      "tk27-select tk27-mode",
    );
    this.modeSel.addEventListener("change", () => this.fillLimits());
    this.limitSel = this.select([], "tk27-select");
    this.fillLimits();
    this.titleInput = document.createElement("input");
    this.titleInput.className = "tk27-input";
    this.titleInput.maxLength = 28;
    this.titleInput.placeholder = tr("房间名（可留空）");

    const row = document.createElement("div");
    row.className = "tk27-form-row";
    row.append(this.mapSel, this.modeSel, this.limitSel, this.titleInput);
    const foot = document.createElement("div");
    foot.className = "tk27-create-foot";
    foot.append(this.btn(tr("创建并进入"), "tk27-btn pri", () => void this.createRoom()));
    this.formCard.append(head, row, foot);
  }

  private fillLimits(): void {
    if (!this.limitSel || !this.modeSel) return;
    const m = this.meta.modes.find((x) => x.id === this.modeSel?.value) ?? this.meta.modes[0];
    const cur = this.limitSel.value;
    this.limitSel.replaceChildren();
    for (const lim of m.limits) {
      const o = document.createElement("option");
      o.value = String(lim);
      const unit = m.id === "climb" ? tr("分上限") : tr("杀上限");
      o.textContent = `${lim} ${unit}`;
      this.limitSel.append(o);
    }
    if (m.limits.includes(Number(cur))) this.limitSel.value = cur;
    else this.limitSel.value = String(m.limits[2]);
  }

  /** 记下要覆盖的区域（游戏页的 tabBody），并把固定层贴到它上面。 */
  mount(host: HTMLElement): void {
    this.host = host;
    if (this.el.parentElement !== document.body) document.body.append(this.el);
    this.ro ??= new ResizeObserver(() => {
      if (this.active) this.syncRect();
    });
    this.ro.observe(host);
    if (this.active) this.syncRect();
  }

  setActive(on: boolean): void {
    if (this.active === on) return;
    if (!on) {
      this.releasePointerLock();
      window.focus?.();
      // 切到别的游戏页签/页面时退出全屏，免得整块屏幕还留着 MiniCod
      if (document.fullscreenElement === this.el) void this.exitFullscreen();
    }
    this.active = on;
    if (on) {
      this.syncRect();
      this.el.hidden = false;
      if (this.frame && !this.frameBox.hidden) {
        try {
          this.frame.contentWindow?.focus();
        } catch {
          /* 跨源或窗口未就绪时忽略，点一下画面也能获得焦点 */
        }
      }
      void this.loadRooms(false);
      this.startPolling();
      return;
    }
    this.el.hidden = true;
    this.stopPolling();
  }

  private startPolling(): void {
    this.stopPolling();
    this.timer = window.setInterval(() => {
      if (this.active && this.frameBox.hidden && !this.loading) void this.loadRooms(false);
    }, 5000);
  }

  private stopPolling(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async loadRooms(manual: boolean): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    if (manual) this.status.textContent = tr("正在刷新…");
    try {
      const data = await api<{
        ok: boolean;
        rooms: Tk27RoomItem[];
        meta: Partial<Tk27Meta>;
        self?: Tk27Meta["self"];
      }>("/api/peer/tk27/discover");
      if (Array.isArray(data.meta?.maps) && data.meta.maps.length) this.meta.maps = data.meta.maps;
      if (Array.isArray(data.meta?.modes) && data.meta.modes.length) this.meta.modes = data.meta.modes;
      if (data.self) this.meta.self = data.self;
      this.rooms = Array.isArray(data.rooms) ? data.rooms : [];
      this.status.textContent =
        this.rooms.length > 0 ? tr("发现 {p1} 个房间").replace("{p1}", String(this.rooms.length)) : tr("当前没有房间");
      this.renderRooms();
    } catch (err) {
      this.status.textContent = tr("内网通服务未就绪");
      if (manual) this.toast(tr("获取房间失败") + ": " + (err as Error).message);
    } finally {
      this.loading = false;
    }
  }

  private renderRooms(): void {
    this.list.replaceChildren();
    if (!this.rooms.length) {
      const empty = document.createElement("div");
      empty.className = "tk27-empty";
      empty.textContent = tr("局域网里还没有 MiniCod 房间。可以在上面开房间，或直接进「人机模式」。");
      this.list.append(empty);
      return;
    }
    for (const r of this.rooms) this.list.append(this.roomCard(r));
  }

  private roomCard(r: Tk27RoomItem): HTMLElement {
    const card = document.createElement("div");
    card.className = "tk27-card";
    const main = document.createElement("div");
    main.className = "tk27-card-main";
    const name = document.createElement("div");
    name.className = "tk27-card-title";
    name.textContent = r.title;
    const meta = this.meta.maps.find((m) => m.id === r.map);
    const modeName = modeLabel(r.mode);
    const label = meta ? `${mapLabel(meta)} · ` : "";
    const sub = document.createElement("div");
    sub.className = "tk27-card-sub";
    sub.textContent = `${label}${modeName} · ${tr("房主")}: ${r.ownerName} · ${r.limit} ${tr("上限")}`;
    main.append(name, sub);

    const side = document.createElement("div");
    side.className = "tk27-card-side";
    const badge = document.createElement("span");
    badge.className = r.local ? "tk27-badge local" : "tk27-badge";
    badge.textContent = r.local ? tr("本机") : tr("局域网");
    badge.title = r.host;
    const count = document.createElement("span");
    count.className = "tk27-count";
    count.textContent = `${r.players}/${r.maxPlayers}`;
    side.append(badge, count);
    if (!r.local || r.players < r.maxPlayers) {
      side.append(this.btn(tr("加入"), "tk27-btn pri", () => this.enterRoom(r)));
    } else {
      const full = document.createElement("button");
      full.type = "button";
      full.className = "tk27-btn";
      full.textContent = tr("已满");
      full.disabled = true;
      side.append(full);
    }
    card.append(main, side);
    return card;
  }

  private async startSolo(req: SoloStartRequest): Promise<void> {
    try {
      const data = await api<{ ok: boolean; room?: RoomSummaryLike }>("/api/peer/tk27/open", {
        map: req.map,
        mode: req.mode,
        limit: req.limit,
        bots: req.bots,
        title: `${tr("人机模式")} · ${req.bots} bots`,
      });
      if (!data.room) throw new Error(tr("开房失败"));
      this.enterRoom(this.localRoomItem(data.room));
    } catch (err) {
      this.toast(tr("开房失败") + ": " + (err as Error).message);
    }
  }

  private async createRoom(): Promise<void> {
    try {
      const map = this.mapSel?.value ?? "switchyard";
      const mode = this.modeSel?.value ?? "ffa";
      // 点「创建并进入」时若本机已有同地图同模式的房间直接进（复用标题/上限），不再另开一间把列表越堆越多。
      // 只复用非人机房间：人机房有独占电脑玩家，不应混进局域网房
      const existing = this.rooms.find(
        (r) => r.local && r.map === map && r.mode === mode && !r.title.startsWith("人机模式"),
      );
      if (existing) {
        this.enterRoom(existing);
        return;
      }
      const data = await api<{ ok: boolean; room?: RoomSummaryLike }>("/api/peer/tk27/open", {
        map,
        mode,
        limit: validLimit(this.limitSel?.value),
        title: this.titleInput?.value.trim() ?? "",
      });
      if (!data.room) throw new Error(tr("开房失败"));
      this.enterRoom(this.localRoomItem(data.room));
    } catch (err) {
      this.toast(tr("开房失败") + ": " + (err as Error).message);
    }
  }

  private localRoomItem(r: RoomSummaryLike): Tk27RoomItem {
    const self = this.meta.self;
    const port = self?.port ?? Number(location.port);
    const q = new URLSearchParams({
      lan: "1",
      room: r.id,
      map: r.map,
      mode: r.mode,
      sky: "today",
      cls: "vanguard",
    });
    return {
      ...r,
      ownerNodeId: self?.nodeId ?? "",
      local: true,
      host: "127.0.0.1",
      gameUrl: `http://127.0.0.1:${port}/tk27/?${q.toString()}`,
    };
  }

  private async myNickname(): Promise<string> {
    try {
      const me = await api<{ ok: boolean; nickname?: string }>("/api/peer/tk27/me");
      const name = me.nickname?.trim();
      if (name) return name;
    } catch {
      // 本地接口未就绪时用 discover 缓存的昵称兜底
    }
    return this.meta.self?.nickname?.trim() ?? "";
  }

  private enterRoom(r: Tk27RoomItem): void {
    this.ensureFrame();
    if (this.frame) this.frame.src = "about:blank";
    this.lobby.hidden = true;
    this.formCard.hidden = true;
    this.frameBox.hidden = false;
    this.backBtn.hidden = false;
    this.status.textContent = `${tr("正在进入")} MiniCod…`;
    void this.loadRoomUrl(r);
  }

  private async loadRoomUrl(r: Tk27RoomItem): Promise<void> {
    const u = new URL(r.gameUrl);
    if (r.local && u.hostname === "127.0.0.1") u.hostname = location.hostname || u.hostname;
    // 玩家名默认使用当前内网通昵称（每次进房实时拉，改昵称后立刻生效）
    const nick = await this.myNickname();
    if (nick) u.searchParams.set("name", nick);
    else if (!u.searchParams.get("name")) u.searchParams.set("name", `玩家${Math.floor(1000 + Math.random() * 9000)}`);
    if (u.searchParams.get("mode") === "climb") u.searchParams.set("cls", "vanguard");
    // 若请求返回前用户已返回大厅，丢弃这次迟到赋值
    if (this.frameBox.hidden || !this.frame) return;
    this.frame.src = u.toString();
    this.status.textContent = `${tr("正在进入")} MiniCod`;
  }

  private leaveRoom(): void {
    // 进对局后 iframe 会锁定鼠标指针；切走前主动释放（相当于帮用户按了 Esc），让外层顶栏立刻可点。
    if (document.fullscreenElement === this.el) void this.exitFullscreen();
    this.releasePointerLock();
    if (this.frame) this.frame.src = "about:blank";
    this.frameBox.hidden = true;
    this.backBtn.hidden = true;
    this.lobby.hidden = false;
    void this.loadRooms(true);
  }

  private fsBusy = false;

  private async toggleFullscreen(): Promise<void> {
    if (this.fsBusy) return;
    this.fsBusy = true;
    const leaving = Boolean(document.fullscreenElement);
    try {
      this.releasePointerLock();
      if (leaving) await document.exitFullscreen();
      else await this.el.requestFullscreen();
      // 等 fullscreenchange 落地后再刷新按钮文案（Chromium 异步派发）
      await new Promise((r) => setTimeout(r, 80));
    } catch {
      this.toast(tr("当前浏览器或预览环境不支持全屏，可按 Esc 后使用系统最大化"));
    } finally {
      this.fsBusy = false;
    }
    this.syncFullscreenUi();
  }

  private async exitFullscreen(): Promise<void> {
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        /* 忽略退出全屏异常 */
      }
    }
    this.syncFullscreenUi();
  }

  private syncFullscreenUi(): void {
    const fs = document.fullscreenElement === this.el;
    this.el.classList.toggle("tk27-is-fs", fs);
    this.fsBtn.textContent = fs ? tr("退出全屏") : tr("进入全屏");
    // 通知 iframe 内 canvas 重排尺寸
    this.syncRect();
    window.dispatchEvent(new Event("resize"));
  }

  /**
   * 释放鼠标锁定：跨源 iframe 的 contentDocument 会抛 SecurityError，而指针锁定是锁在 iframe 文档上的
   * （锁定时屏幕任何点击都会重定向给画布，点不到顶栏按钮），所以要 postMessage 让 iframe 自己解，
   * 同时释放外层 document 的锁定兜底。
   */
  private releasePointerLock(): void {
    try {
      const f = this.frame;
      if (f?.contentWindow && f.src && f.src !== "about:blank") {
        f.contentWindow.postMessage({ type: "minicod:release-lock" }, new URL(f.src).origin);
      }
    } catch {
      /* 跨源解析失败时继续走外层兜底 */
    }
    try {
      document.exitPointerLock?.();
    } catch {
      /* 浏览器未锁定时为空操作 */
    }
  }

  private ensureFrame(): void {
    if (this.frame) return;
    const f = document.createElement("iframe");
    f.className = "tk27-frame";
    f.title = "MiniCod";
    f.allow = "pointer-lock; fullscreen; autoplay";
    f.setAttribute("allowfullscreen", "");
    this.frame = f;
    this.frameBox.append(f);
  }

  /** 固定层对齐到 host 当前在视口里的矩形（侧栏展开/折叠、窗口缩放都会走这里）。 */
  private syncRect(): void {
    const h = this.host;
    if (!h) return;
    const r = h.getBoundingClientRect();
    this.el.style.left = `${Math.max(0, Math.round(r.left))}px`;
    this.el.style.top = `${Math.max(0, Math.round(r.top))}px`;
    this.el.style.width = `${Math.max(0, Math.round(r.width))}px`;
    this.el.style.height = `${Math.max(0, Math.round(r.height))}px`;
  }
}

interface RoomSummaryLike {
  id: string;
  title: string;
  map: string;
  mode: string;
  ownerName: string;
  players: number;
  maxPlayers: number;
  limit: number;
}
