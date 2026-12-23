/**
 * 台前调度（Stage Manager）：把界面收成一列正在工作的缩略会话 + 一张聚焦的对话窗。
 * 所有开关态都落在 `<html data-stage="on|off">` 上，CSS 负责换壳，这里只画左栏缩略图与对话窗标题栏。
 */
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { tr } from "./i18n/index.ts";
import { liveBadge, sessionBadge, sessionName } from "./session-badge.ts";
import { SessionManager } from "./session-manager.ts";
import { flipFirst, flipPlay } from "./stage-flip.ts";
import { groupNameOf, wsColor, type LiveRow, type Tree } from "./tree.ts";
import type { SessionState } from "./types.ts";

/** 台前调度用到的宿主能力：由 App 本体提供，视图不直接持有管理数据。 */
export interface StageActions {
  manager: { open(view?: "list" | "trash"): void };
  manage: { archived: string[] };
  cardDelArm: { id: string; at: number } | null;
  openFromList(id: string): void;
  archiveIds(ids: string[], on: boolean): void;
  deleteOne(id: string): void;
  /** 改名提交（与主界面左栏同一个 `applyRename` → `rename` 消息），以及重画左栏。 */
  applyRename(id: string, raw: string): void;
  renderSessions(): void;
  renderAll(): void;
}

export interface StageHost {
  /** 「开新会话」所在的那块（台前调度按钮与缩略条都挂在它旁边）。 */
  buttonHost: HTMLElement;
  chatPane: HTMLElement;
  actions: StageActions;
  /** 窗口灯的轻提示出口（#1050）：绿灯提示按 F11 时复用主应用的同一套 toast。 */
  toast(text: string): void;
}

interface ThumbEls {
  root: HTMLElement;
  /** 主体是 div[role=button]（不是 <button>）：重命名时名字行里要装得下一个 <input>。 */
  main: HTMLElement;
  rename: HTMLButtonElement;
  archive: HTMLButtonElement;
  del: HTMLButtonElement;
  ws: HTMLElement;
  name: HTMLElement;
  state: HTMLElement;
  /** 最新的会话快照：点铅笔时从这里取现名字当作输入框初值。 */
  session: SessionState;
  /** 第二行右侧：待回答 / 待确认 常显文字徽标，其它状态是小圆点。 */
  mark: HTMLElement;
  /** 正在编辑名字的输入框：只在 renameId 指向本卡时存在，重画时原地复用不丢焦点。 */
  input: HTMLInputElement | null;
  /** 上次画动作按钮时的状态签名：没变就不重建图标（流式输出期间 render 很频繁）。 */
  actSig: string;
}

interface RailTab {
  id: string;
  label: string;
  active: boolean;
}

function tabLabel(btn: HTMLButtonElement): string {
  let s = "";
  for (const n of btn.childNodes) if (n.nodeType === Node.TEXT_NODE) s += n.textContent ?? "";
  return s.trim() || btn.textContent?.trim() || "";
}

/** 对话窗宽度下限（#1050）：拖柄再怎么拖，窗不窄过这个数。 */
const CHAT_W_MIN = 520;

/**
 * 窗口灯按浏览器所在系统摆放（#1050）：仅 macOS 桌面在左（红黄绿），Windows / Linux / iPad /
 * Android / 未知都归右上（红贴最右）。iPadOS 桌面 UA 也是 MacIntel，但它带触摸点，不算 macOS。
 */
function stageLightsSide(): "left" | "right" {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const p = (nav.userAgentData?.platform ?? navigator.platform ?? "").toLowerCase();
  if (p) {
    if (p.includes("mac")) return nav.maxTouchPoints > 0 ? "right" : "left";
    return "right";
  }
  return /mac/i.test(nav.userAgent) ? "left" : "right";
}

export class StageView {
  private readonly host: StageHost;
  private readonly actions: StageActions;
  private readonly btn: HTMLButtonElement;
  private readonly wrap: HTMLElement;
  private readonly strip: HTMLElement;
  private readonly count: HTMLElement;
  private readonly chatName: HTMLElement;
  private readonly chatSub: HTMLElement;
  private readonly lightsSide: "left" | "right";
  private readonly lightRed: HTMLButtonElement;
  private readonly lightYellow: HTMLButtonElement;
  private readonly lightGreen: HTMLButtonElement;
  private grip: HTMLElement | null = null;
  /** 黄灯的调宽开关：只存在视图内存，默认收、不持久化；切会话 / 退出台前调度时收起。 */
  private gripOn = false;
  /** 当前打开的会话 id：红灯的可用性与「切会话收拖柄」都以它为准。 */
  private currentId: string | null = null;
  /** 最近一次铺出来的缩略条顺序（含合成当前行）：归档 / 删除当前会话时 App 按它算落点。 */
  private stripIds: string[] = [];
  private topbar: HTMLElement | null = null;
  private topbarObs: MutationObserver | null = null;
  private readonly edgeBtn: HTMLButtonElement;
  private readonly banner: HTMLElement;
  private bannerOpen = false;
  /** 横幅镜像按钮按源按钮缓存：顶栏反复重画时只原地更新变了的镜像，不整条重建（#1109）。 */
  private readonly mirrors = new Map<HTMLButtonElement, { el: HTMLButtonElement; sig: string }>();
  private readonly thumbs = new Map<string, ThumbEls>();
  private rail: HTMLElement | null = null;
  private railObs: MutationObserver | null = null;
  private queuePane: HTMLElement | null = null;
  private readonly railButtons = new Map<string, HTMLButtonElement>();
  private railSig = "";
  private rightOpen = false;
  private lastActive = false;
  /** 上次缩略条的「顺序 + 当前会话」：只有它变了才量外框做 FLIP，其余重画不强制排版。 */
  private layoutSig = "";
  /** 缩略卡自己的就地重命名（主界面左栏那一份在 App 上，互不干扰）：正在输入的卡、草稿、要不要抢焦点。 */
  private renameId: string | null = null;
  private renameDraft = "";
  private renameFocus = false;

  constructor(host: StageHost) {
    this.host = host;
    this.actions = host.actions;
    let saved = false;
    try {
      saved = localStorage.getItem("pi.stage") === "1";
    } catch {
      /* quota / private mode */
    }
    document.documentElement.dataset.stage = saved ? "on" : "off";
    document.documentElement.dataset.stageRight = "off";
    this.lastActive = this.active;

    this.btn = el("button", "btn stage-toggle");
    this.btn.type = "button";
    this.btn.append(icon("layers", { size: 14 }));
    this.btn.append(el("span", "", tr("台前调度")));
    this.btn.onclick = () => this.toggle();
    host.buttonHost.append(this.btn);

    const head = el("div", "stage-head");
    head.append(icon("layers", { size: 12 }));
    head.append(el("span", "", tr("正在工作")));
    this.count = el("span", "n");
    head.append(this.count);
    const headActs = el("div", "stage-head-acts");
    const binBtn = el("button", "stage-head-btn", tr("垃圾箱"));
    binBtn.type = "button";
    binBtn.dataset.act = "trash";
    binBtn.title = tr("垃圾箱：删掉的会话会先进这里，可以还原");
    binBtn.setAttribute("aria-label", binBtn.title);
    binBtn.onclick = () => this.actions.manager.open("trash");
    const manageBtn = el("button", "stage-head-btn", tr("管理"));
    manageBtn.type = "button";
    manageBtn.dataset.act = "manage";
    manageBtn.title = tr("管理全部会话：检索、筛选、排序、分组、批量操作");
    manageBtn.setAttribute("aria-label", manageBtn.title);
    manageBtn.onclick = () => this.actions.manager.open("list");
    headActs.append(binBtn, manageBtn);
    head.append(headActs);
    this.strip = el("div", "stage-strip");
    this.wrap = el("div", "stage-wrap");
    this.wrap.append(head, this.strip);
    host.buttonHost.after(this.wrap);

    this.lightsSide = stageLightsSide();
    const chatHead = el("div", "stage-chat-head");
    const lights = el("div", "stage-lights");
    this.lightRed = el("button", "stage-light red");
    this.lightYellow = el("button", "stage-light yellow");
    this.lightGreen = el("button", "stage-light green");
    for (const b of [this.lightRed, this.lightYellow, this.lightGreen]) b.type = "button";
    this.lightRed.onclick = () => this.archiveCurrent();
    this.lightYellow.onclick = () => this.toggleGrip();
    // 网页脚本无权触发浏览器级 F11 全屏（Fullscreen API 进的是标签页全屏，顶部会出 X 而不是标签栏）：
    // 绿灯只提示按 F11（D595）；三颗灯的 title / aria-label 由 paintLights() 统一维护，运行中切语言也会刷新。
    this.lightGreen.onclick = () => this.host.toast(tr("浏览器不允许网页触发全屏，请按 F11"));
    // 非 macOS 放右上时 DOM 顺序也镜像成绿黄红，视觉顺序与 Tab 顺序一致。
    lights.append(
      ...(this.lightsSide === "right"
        ? [this.lightGreen, this.lightYellow, this.lightRed]
        : [this.lightRed, this.lightYellow, this.lightGreen]),
    );
    const title = el("div", "stage-chat-title");
    this.chatName = el("div", "stage-chat-name");
    this.chatSub = el("div", "stage-chat-sub");
    title.append(this.chatName, this.chatSub);
    chatHead.append(lights, title, el("div", "stage-chat-spacer"));
    host.chatPane.prepend(chatHead);
    this.setGrip(false);
    this.restoreChatW();

    const root = document.getElementById("app") ?? host.chatPane;
    this.banner = el("div", "stage-banner");
    this.banner.setAttribute("aria-hidden", "true");
    this.edgeBtn = el("button", "stage-edge-btn");
    this.edgeBtn.type = "button";
    this.edgeBtn.append(icon("dots", { size: 16 }));
    this.edgeBtn.onclick = () => this.setBannerOpen(!this.bannerOpen);
    root.append(this.banner, this.edgeBtn);
    this.paintEdge();
    this.paint();
  }

  /** 真的在台前调度里：设置开着，并且窗口够宽（窄栏退回普通界面，不会把左栏留成空白）。 */
  get active(): boolean {
    return document.documentElement.dataset.stage === "on" && document.documentElement.dataset.compact !== "true";
  }

  /** 右侧面板现在是否展开（提问面板据此决定画在右栏还是输入框上方）。 */
  get rightPaneOpen(): boolean {
    return this.rightOpen;
  }

  /** 眼前缩略条里的会话顺序（与最后一次 render 一致）：落点只认这张条子上的邻居。 */
  visibleIds(): readonly string[] {
    return [...this.stripIds];
  }

  /** 窗口跨过窄栏断点（或字号改到跨过）时由 App 调用，切换普通 / 台前调度两种界面。 */
  syncActive(): void {
    const now = this.active;
    if (now === this.lastActive) return;
    this.lastActive = now;
    if (!now) this.teardown();
    else this.setBannerOpen(false);
    this.paint();
    this.actions.renderAll();
  }

  /** 退出台前调度 / 窄栏时把挂到页面上的栏与观察器收干净，普通模式不留隐藏的副作用。 */
  private teardown(): void {
    this.resetRename();
    this.stripIds = [];
    if (this.bannerOpen) this.setBannerOpen(false);
    this.rightOpen = false;
    document.documentElement.dataset.stageRight = "off";
    this.railObs?.disconnect();
    this.railObs = null;
    this.rail?.remove();
    this.rail = null;
    this.queuePane = null;
    this.railButtons.clear();
    this.railSig = "";
    this.topbarObs?.disconnect();
    this.topbarObs = null;
    this.topbar = null;
    this.setGrip(false);
    this.restoreChatW();
  }

  /** 红灯：归档当前会话（#1050）。落点交给现有 switchAfterArchive，这里不复制判断。 */
  private archiveCurrent(): void {
    if (!this.currentId) return;
    this.actions.archiveIds([this.currentId], true);
  }

  /** 红灯的可用与提示跟当前会话走；会话切换时拖柄默认收起（显隐不记忆）。 */
  private setCurrent(id: string | null): void {
    if (id !== this.currentId) this.setGrip(false);
    this.currentId = id;
    this.paintLights();
  }

  /** 三颗灯的 title / aria-label 随当前会话、调宽开关与界面语言刷新（运行中切语言也要更新，D595）。 */
  private paintLights(): void {
    const id = this.currentId;
    const archived = id !== null && this.actions.manage.archived.includes(id);
    this.lightRed.disabled = !id || archived;
    const red = id ? tr("归档当前会话") : tr("没有可归档的会话");
    this.lightRed.title = red;
    this.lightRed.setAttribute("aria-label", red);
    const yellow = this.gripOn ? tr("收起调宽拖柄") : tr("调宽对话窗");
    this.lightYellow.title = yellow;
    this.lightYellow.setAttribute("aria-label", yellow);
    const green = tr("全屏（按 F11）");
    this.lightGreen.title = green;
    this.lightGreen.setAttribute("aria-label", green);
  }

  /** 黄灯：调宽开关。点亮后对话窗右缘出现拖柄；显隐不记忆，宽度另存 localStorage。 */
  private toggleGrip(): void {
    if (!this.active) return;
    this.setGrip(!this.gripOn);
  }

  private setGrip(on: boolean): void {
    this.gripOn = on;
    if (on) document.documentElement.dataset.stageGrip = "on";
    else delete document.documentElement.dataset.stageGrip;
    this.lightYellow.setAttribute("aria-pressed", String(on));
    this.lightYellow.classList.toggle("on", on);
    this.paintLights();
    if (on && !this.grip) {
      const grip = el("div", "stage-chat-grip");
      grip.title = tr("拖动调整对话窗宽度");
      grip.addEventListener("pointerdown", (ev) => this.startDrag(ev));
      this.host.chatPane.append(grip);
      this.grip = grip;
    } else if (!on && this.grip) {
      this.grip.remove();
      this.grip = null;
    }
  }

  /** 记住的宽度：读回并写进根元素的 CSS 变量（只有台前调度作用域消费它）；没存过就撤掉变量。 */
  private restoreChatW(): void {
    let w = Number.NaN;
    try {
      w = Number(localStorage.getItem("pi.stageChatW"));
    } catch {
      /* quota / private mode */
    }
    if (Number.isFinite(w) && w >= CHAT_W_MIN)
      document.documentElement.style.setProperty("--stage-chat-w", `${Math.round(w)}px`);
    else document.documentElement.style.removeProperty("--stage-chat-w");
  }

  private setChatW(w: number, persist = true): void {
    document.documentElement.style.setProperty("--stage-chat-w", `${Math.round(w)}px`);
    if (!persist) return;
    try {
      localStorage.setItem("pi.stageChatW", String(Math.round(w)));
    } catch {
      /* quota / private mode */
    }
  }

  /** 对话窗所在列的宽（布局 px）：`.main` 网格第 2 轨（chat-pane 的列）；右栏展开时它自然收窄。 */
  private maxChatW(): number {
    const main = this.host.chatPane.parentElement;
    if (!(main instanceof HTMLElement)) return CHAT_W_MIN;
    const tracks = getComputedStyle(main).gridTemplateColumns.match(/-?\d+(?:\.\d+)?px/g) ?? [];
    const w = Number.parseFloat(tracks[1] ?? "");
    return Number.isFinite(w) && w > 0 ? Math.round(w) : CHAT_W_MIN;
  }

  /** 拖柄拖动：向右拖变宽、向左拖变窄，实时写宽度（居中由 CSS 保证），clamp 520px ~ 所在列宽。 */
  private startDrag(ev: PointerEvent): void {
    const grip = this.grip;
    const pane = this.host.chatPane;
    if (!grip) return;
    ev.preventDefault();
    grip.setPointerCapture(ev.pointerId);
    grip.classList.add("dragging");
    const zoom = pane.offsetWidth > 0 ? pane.getBoundingClientRect().width / pane.offsetWidth : 1;
    const startX = ev.clientX;
    const startW = pane.offsetWidth;
    const max = this.maxChatW();
    // 右栏展开时只视觉收窄（CSS min(100%, …) 已把窗按剩余列宽 cap 住），不覆盖记住的宽度。
    const persist = !this.rightOpen;
    const onMove = (e: PointerEvent) => {
      const w = Math.round(startW + (e.clientX - startX) / zoom);
      this.setChatW(Math.min(Math.max(w, CHAT_W_MIN), max), persist);
    };
    const onUp = () => {
      grip.classList.remove("dragging");
      grip.removeEventListener("pointermove", onMove);
      grip.removeEventListener("pointerup", onUp);
      grip.removeEventListener("pointercancel", onUp);
    };
    grip.addEventListener("pointermove", onMove);
    grip.addEventListener("pointerup", onUp);
    grip.addEventListener("pointercancel", onUp);
  }

  private paint(): void {
    const on = this.active;
    if (on) document.documentElement.dataset.stageLights = this.lightsSide;
    else delete document.documentElement.dataset.stageLights;
    this.btn.classList.toggle("on", on);
    this.btn.setAttribute("aria-pressed", String(on));
    this.btn.title = on ? tr("退出台前调度") : tr("台前调度：只留下正在工作的会话，聚焦当前内容");
    this.btn.setAttribute("aria-label", this.btn.title);
  }

  private toggle(): void {
    if (document.documentElement.dataset.compact === "true") return;
    const next = !this.active;
    document.documentElement.dataset.stage = next ? "on" : "off";
    document.documentElement.dataset.stageRight = "off";
    this.lastActive = next;
    try {
      localStorage.setItem("pi.stage", next ? "1" : "0");
    } catch {
      /* quota / private mode */
    }
    this.rightOpen = false;
    this.setBannerOpen(false);
    if (!next) this.teardown();
    this.paint();
    this.actions.renderAll();
  }

  private paintEdge(): void {
    const title = this.bannerOpen ? tr("收起顶栏工具") : tr("顶栏工具：主页面右上角的全部按钮");
    this.edgeBtn.classList.toggle("on", this.bannerOpen);
    this.edgeBtn.setAttribute("aria-expanded", String(this.bannerOpen));
    this.edgeBtn.title = title;
    this.edgeBtn.setAttribute("aria-label", title);
  }

  private setBannerOpen(open: boolean): void {
    this.bannerOpen = open;
    this.banner.classList.toggle("open", open);
    this.banner.setAttribute("aria-hidden", String(!open));
    this.paintEdge();
    if (open) this.syncBanner();
    else {
      this.topbarObs?.disconnect();
      this.topbarObs = null;
      this.topbar = null;
    }
  }

  /** 横幅要镜像的源按钮：顶栏里可见的按钮（排除左栏折叠那颗）+ ★ 行右端的提醒铃（同 #1109）。 */
  private bannerSources(tb: HTMLElement): HTMLButtonElement[] {
    const sources = [...tb.children].filter(
      (n): n is HTMLButtonElement =>
        n instanceof HTMLButtonElement && !n.hidden && !n.matches('.side-toggle[data-side="left"]'),
    );
    // 提醒铃在默认壳里挂在 ★ 行右端而不是顶栏里（app.ts ReminderCenter 的 mount），一样要进横幅。
    const row = this.host.chatPane.closest(".app")?.querySelector<HTMLElement>(".ws-session-row") ?? null;
    const bell = row?.querySelector<HTMLButtonElement>(".remind-bell") ?? null;
    if (bell && !bell.hidden && !sources.includes(bell)) sources.push(bell);
    return sources;
  }

  /** 取（没有就建）源按钮对应的镜像节点：节点只建一次，之后一直复用。 */
  private ensureMirror(src: HTMLButtonElement): { el: HTMLButtonElement; sig: string } {
    const hit = this.mirrors.get(src);
    if (hit) return hit;
    const mirror = src.cloneNode(true) as HTMLButtonElement;
    mirror.classList.add("stage-banner-btn");
    mirror.hidden = false;
    mirror.removeAttribute("id");
    mirror.type = "button";
    const rightToggle = src.matches('.side-toggle[data-side="right"]');
    mirror.onclick = rightToggle ? () => this.toggleRight() : () => src.click();
    const entry = { el: mirror, sig: "" };
    this.mirrors.set(src, entry);
    return entry;
  }

  /**
   * 把主页面顶栏右侧的功能按钮镜像成一条横幅：点镜像等于点原按钮，状态跟原按钮同步。
   *
   * 镜像按源按钮缓存、原地更新（#1109）：以前顶栏/★行一有 DOM 变动就 banner.replaceChildren(...) 全量重建，
   * 而 renderTop() 每轮都会重写 title / sub 文本节点、now-chip 等也常改 title / class —— 横幅每几秒重建一次：
   * 按钮节点被换掉（按下到松开之间被换掉 click 就丢），且横幅右对齐、宽度一变左边几颗（产物 / 终端 / 内网通…）
   * 整体平移，点起来就像「识别范围不对、得挪到特别准的位置」。现在没变就不碰 DOM，真变了也只更新那一颗。
   */
  private syncBanner(): void {
    if (!this.bannerOpen) return;
    const tb = this.ensureTopbar();
    if (!tb) return;
    const sources = this.bannerSources(tb);
    const want = sources.map((src) => {
      const entry = this.ensureMirror(src);
      const sig = this.mirrorSig(src);
      if (entry.sig !== sig) {
        entry.sig = sig;
        this.paintMirror(entry.el, src);
      }
      return entry.el;
    });
    this.pruneMirrors(sources);
    want.forEach((el, i) => {
      if (this.banner.children[i] !== el) this.banner.insertBefore(el, this.banner.children[i] ?? null);
    });
  }

  /** 源按钮已不在横幅里（隐藏 / 被移除）：把它的镜像摘掉。 */
  private pruneMirrors(sources: readonly HTMLButtonElement[]): void {
    const live = new Set(sources);
    for (const [src, entry] of this.mirrors) {
      if (live.has(src)) continue;
      entry.el.remove();
      this.mirrors.delete(src);
    }
  }

  /** 镜像按钮的标题：右侧面板开关那颗跟着 rightOpen 换文案，其余照抄源按钮。 */
  private mirrorTitle(src: HTMLButtonElement): string {
    if (!src.matches('.side-toggle[data-side="right"]')) return src.title;
    return this.rightOpen ? tr("收起右侧面板") : tr("展开右侧面板");
  }

  /** 源按钮「镜像出来长什么样」的签名：禁用 / 标题 / aria-label / 子节点（图标、徽标、文案）/ class（term-live 等状态类）。 */
  private mirrorSig(src: HTMLButtonElement): string {
    const rightToggle = src.matches('.side-toggle[data-side="right"]');
    const title = this.mirrorTitle(src);
    const aria = rightToggle ? title : (src.getAttribute("aria-label") ?? "");
    return [src.disabled ? "1" : "0", title, aria, src.className, src.innerHTML].join("\u0001");
  }

  /** 原地刷新一颗镜像：节点不换（保住 hover / 按下中的 click），只同步属性与子节点。 */
  private paintMirror(mirror: HTMLButtonElement, src: HTMLButtonElement): void {
    const rightToggle = src.matches('.side-toggle[data-side="right"]');
    const title = this.mirrorTitle(src);
    mirror.className = `${src.className} stage-banner-btn`;
    mirror.hidden = false;
    mirror.disabled = src.disabled;
    mirror.title = title;
    if (rightToggle) mirror.setAttribute("aria-label", title);
    else if (src.hasAttribute("aria-label")) mirror.setAttribute("aria-label", src.getAttribute("aria-label") ?? "");
    else mirror.removeAttribute("aria-label");
    if (mirror.innerHTML !== src.innerHTML)
      mirror.replaceChildren(...[...src.childNodes].map((n) => n.cloneNode(true)));
  }

  /** 顶栏可能晚于本组件挂进页面：解析到之后盯住它，按钮可见性 / 标题 / 禁用一变镜像跟着更新。 */
  private ensureTopbar(): HTMLElement | null {
    const app = this.host.chatPane.closest(".app");
    const tb = app?.querySelector<HTMLElement>(".topbar") ?? null;
    if (tb === this.topbar && this.topbarObs) return tb;
    this.topbarObs?.disconnect();
    this.topbarObs = null;
    this.topbar = tb;
    if (!tb) return null;
    const obs = new MutationObserver(() => this.syncBanner());
    const options: MutationObserverInit = {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "disabled", "title", "class", "aria-label"],
    };
    obs.observe(tb, options);
    const row = app?.querySelector<HTMLElement>(".ws-session-row") ?? null;
    if (row) obs.observe(row, options);
    this.topbarObs = obs;
    return tb;
  }

  /** 台前调度铺的行：`tree.live` 外加不在 live 里的当前会话（合成行也带它真实归属的 `currentGroupId`）。 */
  private liveRows(
    tree: Tree<SessionState>,
    current: SessionState | null,
    currentGroupId: string,
  ): LiveRow<SessionState>[] {
    const rows: LiveRow<SessionState>[] = [...tree.live];
    if (current && !rows.some((r) => r.session.id === current.id)) {
      rows.unshift({
        session: current,
        kind: "idle",
        groupId: currentGroupId,
        group: groupNameOf(tree, current),
        color: wsColor(currentGroupId),
      });
    }
    return rows;
  }

  /** 每次左栏重画后调用：把正在工作的会话（外加当前打开的会话）铺成缩略图条。`currentGroupId` 是当前会话自己的归属（`wsIdOf()`），合成行也按它取色。 */
  render(tree: Tree<SessionState>, current: SessionState | null, currentGroupId = ""): void {
    if (!this.active) {
      this.stripIds = [];
      if (this.rail || this.railObs || this.topbar || this.bannerOpen || this.rightOpen) this.teardown();
      return;
    }
    this.ensureRail();
    this.syncRail();
    const rows = this.liveRows(tree, current, currentGroupId);
    this.stripIds = rows.map((r) => r.session.id);
    this.count.textContent = String(rows.length);
    this.dropStaleRename(rows);
    const currentId = current?.id ?? null;
    const sig = `${currentId ?? ""}#${rows.map((r) => r.session.id).join(",")}`;
    const first = sig !== this.layoutSig ? flipFirst([...this.thumbs.values()].map((t) => t.root)) : null;
    this.layoutSig = sig;
    this.setCurrent(currentId);
    this.fillStrip(rows, currentId);
    if (first) flipPlay(first, this.strip);
    this.paintChat(rows.find((r) => r.session.id === currentId) ?? null);
  }

  /** 被编辑的卡从缩略条消失（或退出台前调度）时把输入态收掉，别留着一个指向已不在的卡的 renameId。 */
  private dropStaleRename(rows: readonly LiveRow<SessionState>[]): void {
    if (!this.renameId || rows.some((r) => r.session.id === this.renameId)) return;
    this.resetRename();
  }

  /** 清掉缩略卡的就地重命名状态（退出台前调度 / 被编辑的卡消失 / 提交 / 取消共用）。 */
  private resetRename(): void {
    this.renameId = null;
    this.renameDraft = "";
    this.renameFocus = false;
  }

  /** 按 id 复用卡片 DOM，只挂上新增、摘掉消失、挂正顺序。 */
  private fillStrip(rows: LiveRow<SessionState>[], currentId: string | null): void {
    if (!rows.length) {
      this.thumbs.clear();
      this.strip.replaceChildren(el("div", "stage-empty", tr("现在没有在工作的会话")));
      return;
    }
    this.strip.querySelector(".stage-empty")?.remove();
    const keep = new Set(rows.map((r) => r.session.id));
    for (const [id, t] of this.thumbs) {
      if (!keep.has(id)) {
        t.root.remove();
        this.thumbs.delete(id);
      }
    }
    rows.forEach((row, i) => {
      const id = row.session.id;
      let thumb = this.thumbs.get(id);
      if (!thumb) {
        thumb = this.createThumb(row);
        this.thumbs.set(id, thumb);
      }
      this.updateThumb(thumb, row, i, currentId);
      const at = this.strip.children[i] ?? null;
      // 正在输入名字的卡不能挪节点：移动含焦点输入框的 DOM 节点会触发 blur → 半截提前提交、光标丢失。
      // 等它退出编辑（提交 / 取消触发重画）时再归位。
      if (at !== thumb.root && document.activeElement !== thumb.input) this.strip.insertBefore(thumb.root, at);
    });
  }

  private createThumb(row: LiveRow<SessionState>): ThumbEls {
    // 入场淡入只给新建的卡片，放完就摘掉：挂在基类上的话，换顺序时 insertBefore 会把动画从头重放一遍。
    const root = el("div", "stage-thumb enter");
    root.dataset.id = row.session.id;
    root.addEventListener("animationend", () => root.classList.remove("enter"), { once: true });
    const id = row.session.id;
    const main = el("div", "stage-thumb-main");
    main.setAttribute("role", "button");
    main.tabIndex = 0;
    // 编辑中点卡片空白处：mousedown 先让输入框失焦提交（renameId 被清掉），click 才到。
    // 所以在按下那一刻记住它当时是否在编辑，click 据此收手，别把「失焦提交」误当成「切会话」。
    let editingAtDown = false;
    main.onmousedown = () => {
      editingAtDown = this.renameId === id;
    };
    main.onclick = (ev) => {
      const wasEditing = editingAtDown;
      editingAtDown = false;
      if (wasEditing || this.renameId === id) return;
      if ((ev.target as HTMLElement | null)?.closest?.(".rename-input")) return;
      this.actions.openFromList(id);
    };
    main.onkeydown = (ev) => {
      if (ev.target !== main) return; // 输入框 / 动作按钮自己处理按键
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        this.actions.openFromList(id);
      }
    };
    // 卡片只放真信息：会话名独占一行（重命名时此处换成输入框），第二行左边工作区名小字、右边状态。
    const name = el("div", "stage-thumb-name");
    const meta = el("div", "stage-thumb-meta");
    const ws = el("span", "stage-thumb-ws");
    const state = el("span", "stage-thumb-state");
    const mark = el("span", "stage-thumb-dot");
    mark.setAttribute("aria-hidden", "true");
    meta.append(ws, state, mark);
    main.append(name, meta);
    const acts = el("div", "stage-thumb-acts");
    const rename = el("button", "stage-thumb-act rename");
    rename.type = "button";
    rename.append(icon("pencil", { size: 14 }));
    rename.title = tr("改个名字");
    rename.setAttribute("aria-label", rename.title);
    rename.onclick = (ev) => {
      ev.stopPropagation();
      this.startRename(id);
    };
    const archive = el("button", "stage-thumb-act archive");
    archive.type = "button";
    archive.onclick = (ev) => {
      ev.stopPropagation();
      this.actions.archiveIds([id], !this.actions.manage.archived.includes(id));
    };
    const del = el("button", "stage-thumb-act del");
    del.type = "button";
    del.onclick = (ev) => {
      ev.stopPropagation();
      if (!del.disabled) this.actions.deleteOne(id);
    };
    acts.append(rename, archive, del);
    root.append(main, acts);
    return { root, main, rename, archive, del, ws, name, state, session: row.session, mark, input: null, actSig: "" };
  }

  private updateThumb(t: ThumbEls, row: LiveRow<SessionState>, index: number, currentId: string | null): void {
    const s = row.session;
    const b = liveBadge(s, row.kind);
    const badge = sessionBadge(s);
    const isCur = currentId !== null && s.id === currentId;
    const editing = this.renameId === s.id;
    t.session = s;
    t.ws.textContent = row.group;
    t.ws.title = row.group;
    this.syncRenameInput(t, s, editing);
    if (!editing) t.name.textContent = sessionName(s);
    t.root.classList.toggle("active", isCur);
    t.root.style.setProperty("--i", String(index));
    t.root.style.setProperty("--ws-color", row.color);
    if (badge?.pending) {
      // 在等你的两种（待回答 / 待确认）不分当前卡，永远用文字徽标说出来 —— 圆点分不出谁在等。
      t.mark.className = "stage-thumb-badge";
      t.mark.textContent = badge.text;
      t.state.hidden = true;
      t.state.textContent = "";
    } else {
      t.mark.className = `stage-thumb-dot ${b.cls}`;
      t.mark.textContent = "";
      t.state.hidden = !isCur;
      t.state.textContent = isCur ? b.text : "";
    }
    if (isCur) t.main.setAttribute("aria-current", "true");
    else t.main.removeAttribute("aria-current");
    const desc = badge?.pending ? badge.text : b.text;
    const title = `${row.group} · ${sessionName(s)} · ${desc}`;
    t.main.title = title;
    t.main.setAttribute("aria-label", title);
    this.paintThumbActions(t, s);
  }

  /** 缩略卡上的就地重命名：与主界面走同一个 applyRename（同一个 rename 协议），视图只管输入框。 */
  private startRename(id: string): void {
    const s = this.thumbs.get(id)?.session;
    if (!s) return;
    this.renameId = id;
    this.renameDraft = s.name || "";
    this.renameFocus = true;
    this.actions.renderSessions();
  }

  private commitRename(): void {
    const id = this.renameId;
    if (!id) return;
    const name = this.renameDraft;
    this.resetRename();
    this.actions.applyRename(id, name);
    this.actions.renderSessions();
  }

  private cancelRename(): void {
    if (!this.renameId) return;
    this.resetRename();
    this.actions.renderSessions();
  }

  /** 名字行里的就地输入框：只在 renameId 指向本卡时存在；重画期间原地复用不丢焦点，退出时拆掉。 */
  private syncRenameInput(t: ThumbEls, s: SessionState, editing: boolean): void {
    if (!editing) {
      if (t.input) {
        t.input.remove();
        t.input = null;
      }
      return;
    }
    if (!t.input) {
      // 复用主界面左栏改名输入框的样式配方（.rename-input），只多带一个台前调度自己的类。
      const input = el("input", "rename-input stage-thumb-rename");
      input.spellcheck = false;
      input.maxLength = 120;
      input.value = this.renameDraft;
      input.setAttribute("aria-label", tr("会话名称"));
      input.onclick = (ev) => ev.stopPropagation();
      input.oninput = () => {
        this.renameDraft = input.value;
      };
      input.onkeydown = (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") {
          ev.preventDefault();
          this.commitRename();
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          this.cancelRename();
        }
      };
      input.onblur = () => {
        if (this.renameId === s.id) this.commitRename();
      };
      t.name.textContent = "";
      t.name.append(input);
      t.input = input;
    }
    if (this.renameFocus) {
      this.renameFocus = false;
      queueMicrotask(() => {
        if (t.input?.isConnected) {
          t.input.focus();
          t.input.select();
        }
      });
    }
  }

  private paintThumbActions(t: ThumbEls, s: SessionState): void {
    const archived = this.actions.manage.archived.includes(s.id);
    const armed = this.actions.cardDelArm?.id === s.id;
    const held = SessionManager.deleteBlocked(s);
    const sig = `${archived}|${armed}|${held}|${SessionManager.deleteWhy(s, armed, "")}`;
    if (sig === t.actSig) return;
    t.actSig = sig;
    t.archive.replaceChildren(icon(archived ? "unarchive" : "archive", { size: 14 }));
    t.archive.title = archived ? tr("取消归档（放回列表）") : tr("归档（收进「已归档」，文件不动）");
    t.archive.setAttribute("aria-label", t.archive.title);
    t.del.disabled = held;
    t.del.classList.toggle("armed", armed);
    if (armed) t.del.textContent = tr("删除?");
    else t.del.replaceChildren(icon("trash", { size: 14 }));
    t.del.title = SessionManager.deleteWhy(s, armed, tr("删除（先进垃圾箱，可在会话管理里还原）"));
    t.del.setAttribute("aria-label", armed ? tr("再点一次：移入垃圾箱") : tr("删除会话"));
  }

  private ensureRail(): void {
    if (this.rail) return;
    const main = this.host.chatPane.parentElement;
    if (!(main instanceof HTMLElement)) return;
    const queuePane = main.querySelector<HTMLElement>('.pane[data-region="queue"]');
    if (!queuePane) return;
    this.queuePane = queuePane;
    const rail = el("aside", "stage-right-rail");
    rail.setAttribute("aria-label", tr("右侧面板"));
    rail.setAttribute("role", "tablist");
    rail.setAttribute("aria-orientation", "vertical");
    this.rail = rail;
    main.append(rail);
    this.railObs = new MutationObserver(() => this.syncRail());
    this.railObs.observe(queuePane, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    this.railSig = "";
    this.syncRail();
  }

  private syncRail(): void {
    if (!this.rail || !this.queuePane) return;
    const real = [...this.queuePane.querySelectorAll<HTMLButtonElement>(".exec-tabs button[data-exec-tab]")];
    const tabs: RailTab[] = real.length
      ? real.map((b) => ({
          id: b.dataset.execTab ?? "",
          label: tabLabel(b),
          active: b.classList.contains("on"),
        }))
      : [
          { id: "needs", label: tr("需要你"), active: true },
          { id: "exec", label: tr("执行"), active: false },
          { id: "review", label: tr("代码评审"), active: false },
          { id: "workflow", label: tr("工作流"), active: false },
        ];
    const sig = tabs.map((t) => `${t.id}:${t.label}`).join("|");
    if (sig !== this.railSig) {
      this.railSig = sig;
      this.rail.replaceChildren();
      this.railButtons.clear();
      for (const tab of tabs) {
        const b = el("button", "stage-rail-tab");
        b.type = "button";
        b.dataset.tab = tab.id;
        b.append(el("span", "stage-rail-label", tab.label));
        b.onclick = () => this.pickTab(tab.id);
        this.railButtons.set(tab.id, b);
        this.rail.append(b);
      }
    }
    for (const tab of tabs) {
      const b = this.railButtons.get(tab.id);
      if (!b) continue;
      const openActive = this.rightOpen && tab.active;
      b.classList.toggle("on", tab.active);
      b.setAttribute("aria-pressed", String(openActive));
      b.title = openActive
        ? tr("{p1} · 点击收起右侧面板", { p1: tab.label })
        : tr("{p1} · 点击展开右侧面板", { p1: tab.label });
      b.setAttribute("aria-label", b.title);
    }
  }

  private pickTab(id: string): void {
    const activeId = this.queuePane?.querySelector<HTMLButtonElement>(".exec-tabs button.on[data-exec-tab]")?.dataset
      .execTab;
    if (this.rightOpen && activeId === id) {
      this.setRight(false);
      return;
    }
    const btn = this.queuePane?.querySelector<HTMLButtonElement>(`.exec-tabs button[data-exec-tab="${id}"]`);
    btn?.click();
    this.setRight(true);
  }

  private setRight(open: boolean): void {
    if (this.rightOpen === open) return;
    this.rightOpen = open;
    document.documentElement.dataset.stageRight = open ? "open" : "off";
    if (!open) this.restoreChatW(); // 收起右栏：回到记住的宽度（展开期间的视觉收窄不落盘）
    this.syncRail();
    this.syncBanner();
    this.actions.renderAll();
  }

  /**
   * 从别处（聊天里的计划卡）跳右栏某颗页签：展开右栏并切过去，已展开也保持展开。
   * 返回 true 表示台前调度接住了这次跳转；不在台前调度时返回 false，由调用方走普通布局。
   */
  openRightTab(id: string): boolean {
    if (!this.active) return false;
    if (!this.queuePane) this.ensureRail();
    const btn = this.queuePane?.querySelector<HTMLButtonElement>(`.exec-tabs button[data-exec-tab="${id}"]`);
    if (!btn) return false;
    btn.click();
    this.setRight(true);
    return true;
  }

  private toggleRight(): void {
    if (this.rightOpen) {
      this.setRight(false);
      return;
    }
    const active = this.queuePane?.querySelector<HTMLButtonElement>(".exec-tabs button.on[data-exec-tab]")?.dataset
      .execTab;
    this.pickTab(active ?? "needs");
  }

  private paintChat(row: LiveRow<SessionState> | null): void {
    if (!row) {
      this.chatName.textContent = "pi";
      this.chatSub.textContent = tr("还没有打开会话");
      return;
    }
    const b = liveBadge(row.session, row.kind);
    this.chatName.textContent = sessionName(row.session);
    this.chatSub.textContent = `${row.group} · ${b.text}`;
  }
}
