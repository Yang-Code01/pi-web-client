/**
 * 台前调度（Stage Manager）：把界面收成一列正在工作的缩略会话 + 一张聚焦的对话窗。
 * 所有开关态都落在 `<html data-stage="on|off">` 上，CSS 负责换壳，这里只画左栏缩略图与对话窗标题栏。
 */
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { tr } from "./i18n/index.ts";
import { liveBadge, sessionName } from "./session-badge.ts";
import { SessionManager } from "./session-manager.ts";
import { flipFirst, flipPlay } from "./stage-flip.ts";
import { groupNameOf, type LiveRow, type Tree } from "./tree.ts";
import type { SessionState } from "./types.ts";

/** 台前调度用到的宿主能力：由 App 本体提供，视图不直接持有管理数据。 */
export interface StageActions {
  manager: { open(view?: "list" | "trash"): void };
  manage: { archived: string[] };
  cardDelArm: { id: string; at: number } | null;
  openFromList(id: string): void;
  archiveIds(ids: string[], on: boolean): void;
  deleteOne(id: string): void;
  renderAll(): void;
}

export interface StageHost {
  /** 「开新会话」所在的那块（台前调度按钮与缩略条都挂在它旁边）。 */
  buttonHost: HTMLElement;
  chatPane: HTMLElement;
  actions: StageActions;
}

interface ThumbEls {
  root: HTMLElement;
  main: HTMLButtonElement;
  archive: HTMLButtonElement;
  del: HTMLButtonElement;
  ws: HTMLElement;
  name: HTMLElement;
  state: HTMLElement;
  dot: HTMLElement;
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

export class StageView {
  private readonly host: StageHost;
  private readonly actions: StageActions;
  private readonly btn: HTMLButtonElement;
  private readonly wrap: HTMLElement;
  private readonly strip: HTMLElement;
  private readonly count: HTMLElement;
  private readonly chatName: HTMLElement;
  private readonly chatSub: HTMLElement;
  private topbar: HTMLElement | null = null;
  private topbarObs: MutationObserver | null = null;
  private readonly edgeBtn: HTMLButtonElement;
  private readonly banner: HTMLElement;
  private bannerOpen = false;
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

    const chatHead = el("div", "stage-chat-head");
    const lights = el("div", "stage-lights");
    lights.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i++) lights.append(el("i"));
    const title = el("div", "stage-chat-title");
    this.chatName = el("div", "stage-chat-name");
    this.chatSub = el("div", "stage-chat-sub");
    title.append(this.chatName, this.chatSub);
    chatHead.append(lights, title, el("div", "stage-chat-spacer"));
    host.chatPane.prepend(chatHead);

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

  /** 窗口跨过窄栏断点（或字号改到跨过）时由 App 调用，切换普通 / 台前调度两种界面。 */
  syncActive(): void {
    const now = this.active;
    if (now === this.lastActive) return;
    this.lastActive = now;
    if (!now) this.teardown();
    else {
      this.setBannerOpen(false);
      this.paint();
    }
    this.actions.renderAll();
  }

  /** 退出台前调度 / 窄栏时把挂到页面上的栏与观察器收干净，普通模式不留隐藏的副作用。 */
  private teardown(): void {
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
  }

  private paint(): void {
    const on = this.active;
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

  /** 把主页面顶栏右侧的功能按钮镜像成一条横幅：点镜像等于点原按钮，状态跟原按钮同步。 */
  private syncBanner(): void {
    if (!this.bannerOpen) return;
    const tb = this.ensureTopbar();
    if (!tb) return;
    const sources = [...tb.children].filter(
      (n): n is HTMLButtonElement =>
        n instanceof HTMLButtonElement && !n.hidden && !n.matches('.side-toggle[data-side="left"]'),
    );
    // 提醒铃在默认壳里挂在 ★ 行右端而不是顶栏里（app.ts ReminderCenter 的 mount），一样要进横幅。
    const row = this.host.chatPane.closest(".app")?.querySelector<HTMLElement>(".ws-session-row") ?? null;
    const bell = row?.querySelector<HTMLButtonElement>(".remind-bell") ?? null;
    if (bell && !bell.hidden && !sources.includes(bell)) sources.push(bell);
    this.banner.replaceChildren(
      ...sources.map((src) => {
        const mirror = src.cloneNode(true) as HTMLButtonElement;
        mirror.classList.add("stage-banner-btn");
        mirror.hidden = false;
        mirror.removeAttribute("id");
        mirror.type = "button";
        mirror.disabled = src.disabled;
        const rightToggle = src.matches('.side-toggle[data-side="right"]');
        if (rightToggle) {
          const title = this.rightOpen ? tr("收起右侧面板") : tr("展开右侧面板");
          mirror.title = title;
          mirror.setAttribute("aria-label", title);
          mirror.onclick = () => this.toggleRight();
        } else {
          mirror.title = src.title;
          mirror.onclick = () => src.click();
        }
        return mirror;
      }),
    );
  }

  /** 顶栏可能晚于本组件挂进页面：解析到之后盯住它，按钮可见性 / 标题 / 禁用一变镜像跟着更新。 */
  private ensureTopbar(): HTMLElement | null {
    const app = this.host.chatPane.closest(".app");
    const tb = app?.querySelector<HTMLElement>(".topbar") ?? null;
    const row = app?.querySelector<HTMLElement>(".ws-session-row") ?? null;
    if (tb !== this.topbar) {
      this.topbar = tb;
    }
    this.topbarObs?.disconnect();
    this.topbarObs = null;
    if (tb) {
      this.topbarObs = new MutationObserver(() => this.syncBanner());
      const options: MutationObserverInit = {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["hidden", "disabled", "title", "class", "aria-label"],
      };
      this.topbarObs.observe(tb, options);
      if (row) this.topbarObs.observe(row, options);
    }
    return tb;
  }

  /** 每次左栏重画后调用：把正在工作的会话（外加当前打开的会话）铺成缩略图条。 */
  render(tree: Tree<SessionState>, current: SessionState | null): void {
    if (!this.active) {
      if (this.rail || this.railObs || this.topbar || this.bannerOpen || this.rightOpen) this.teardown();
      return;
    }
    this.ensureRail();
    this.syncRail();
    const rows: LiveRow<SessionState>[] = [...tree.live];
    if (current && !rows.some((r) => r.session.id === current.id)) {
      rows.unshift({ session: current, kind: "idle", groupId: "", group: groupNameOf(tree, current) });
    }
    this.count.textContent = String(rows.length);
    const currentId = current?.id ?? null;
    const sig = `${currentId ?? ""}#${rows.map((r) => r.session.id).join(",")}`;
    const first = sig !== this.layoutSig ? flipFirst([...this.thumbs.values()].map((t) => t.root)) : null;
    this.layoutSig = sig;
    this.fillStrip(rows, currentId);
    if (first) flipPlay(first, this.strip);
    this.paintChat(rows.find((r) => r.session.id === currentId) ?? null);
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
      if (at !== thumb.root) this.strip.insertBefore(thumb.root, at);
    });
  }

  private createThumb(row: LiveRow<SessionState>): ThumbEls {
    // 入场淡入只给新建的卡片，放完就摘掉：挂在基类上的话，换顺序时 insertBefore 会把动画从头重放一遍。
    const root = el("div", "stage-thumb enter");
    root.dataset.id = row.session.id;
    root.addEventListener("animationend", () => root.classList.remove("enter"), { once: true });
    const main = el("button", "stage-thumb-main");
    main.type = "button";
    const id = row.session.id;
    main.onclick = () => this.actions.openFromList(id);
    const mini = el("div", "stage-mini");
    mini.setAttribute("aria-hidden", "true");
    const bar = el("div", "stage-mini-bar");
    bar.append(el("i"), el("i"), el("i"));
    const ws = el("span", "stage-mini-ws");
    bar.append(ws);
    const body = el("div", "stage-mini-body");
    body.append(el("div", "stage-mini-row"), el("div", "stage-mini-row b"), el("div", "stage-mini-row c"));
    mini.append(bar, body);
    const foot = el("div", "stage-mini-foot");
    const name = el("span", "stage-mini-name");
    const state = el("span", "stage-mini-state");
    const dot = el("span", "stage-mini-dot");
    foot.append(name, state, dot);
    main.append(mini, foot);
    const acts = el("div", "stage-thumb-acts");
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
    acts.append(archive, del);
    root.append(main, acts);
    return { root, main, archive, del, ws, name, state, dot, actSig: "" };
  }

  private updateThumb(t: ThumbEls, row: LiveRow<SessionState>, index: number, currentId: string | null): void {
    const s = row.session;
    const b = liveBadge(s, row.kind);
    const isCur = currentId !== null && s.id === currentId;
    t.ws.textContent = row.group;
    t.name.textContent = sessionName(s);
    t.state.textContent = b.text;
    t.dot.className = `stage-mini-dot ${b.cls}`;
    t.root.classList.toggle("active", isCur);
    t.root.style.setProperty("--i", String(index));
    if (isCur) t.main.setAttribute("aria-current", "true");
    else t.main.removeAttribute("aria-current");
    const title = `${row.group} · ${sessionName(s)} · ${b.text}`;
    t.main.title = title;
    t.main.setAttribute("aria-label", title);
    this.paintThumbActions(t, s);
  }

  private paintThumbActions(t: ThumbEls, s: SessionState): void {
    const archived = this.actions.manage.archived.includes(s.id);
    const armed = this.actions.cardDelArm?.id === s.id;
    const held = SessionManager.deleteBlocked(s);
    const sig = `${archived}|${armed}|${held}|${SessionManager.deleteWhy(s, armed, "")}`;
    if (sig === t.actSig) return;
    t.actSig = sig;
    t.archive.replaceChildren(icon(archived ? "unarchive" : "archive", { size: 13 }));
    t.archive.title = archived ? tr("取消归档（放回列表）") : tr("归档（收进「已归档」，文件不动）");
    t.archive.setAttribute("aria-label", t.archive.title);
    t.del.disabled = held;
    t.del.classList.toggle("armed", armed);
    if (armed) t.del.textContent = tr("删除?");
    else t.del.replaceChildren(icon("trash", { size: 13 }));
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
    this.syncRail();
    this.syncBanner();
    this.actions.renderAll();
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
