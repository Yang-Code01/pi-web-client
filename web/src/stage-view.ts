/**
 * 台前调度（Stage Manager）：把界面收成一列正在工作的缩略会话 + 一张聚焦的对话窗。
 * 所有开关态都落在 `<html data-stage="on|off">` 上，CSS 负责换壳，这里只画左栏缩略图与对话窗标题栏。
 */
import { createEl as el } from "./chat.ts";
import { icon } from "./icons.ts";
import { tr } from "./i18n/index.ts";
import { liveBadge } from "./session-badge.ts";
import type { LiveRow, Tree } from "./tree.ts";
import type { SessionState } from "./types.ts";

export interface StageHost {
  /** 「开新会话」所在的那块（台前调度按钮与缩略条都挂在它旁边）。 */
  buttonHost: HTMLElement;
  chatPane: HTMLElement;
  current(): SessionState | null;
  openSession(id: string): void;
  onToggle(active: boolean): void;
}

function sessionName(s: SessionState): string {
  return s.name || s.id.slice(0, 8);
}

function groupOf(tree: Tree<SessionState>, s: SessionState): string {
  for (const g of tree.groups) if (g.sessions.some((x) => x.id === s.id)) return g.name;
  if (tree.archived.some((x) => x.id === s.id)) return tr("已归档");
  return tr("未分组");
}

interface ThumbEls {
  btn: HTMLButtonElement;
  ws: HTMLElement;
  name: HTMLElement;
  state: HTMLElement;
  dot: HTMLElement;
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
  private readonly btn: HTMLButtonElement;
  private readonly wrap: HTMLElement;
  private readonly strip: HTMLElement;
  private readonly count: HTMLElement;
  private readonly chatName: HTMLElement;
  private readonly chatSub: HTMLElement;
  private topbar: HTMLElement | null = null;
  private topbarObserved = false;
  private readonly edgeBtn: HTMLButtonElement;
  private readonly banner: HTMLElement;
  private bannerOpen = false;
  private readonly thumbs = new Map<string, ThumbEls>();
  private rail: HTMLElement | null = null;
  private queuePane: HTMLElement | null = null;
  private readonly railButtons = new Map<string, HTMLButtonElement>();
  private railSig = "";
  private rightOpen = false;

  constructor(host: StageHost) {
    this.host = host;
    let saved = false;
    try {
      saved = localStorage.getItem("pi.stage") === "1";
    } catch {
      /* quota / private mode */
    }
    document.documentElement.dataset.stage = saved ? "on" : "off";
    document.documentElement.dataset.stageRight = "off";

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
    this.edgeBtn.dataset.act = "stage-tools";
    this.edgeBtn.append(icon("dots", { size: 16 }));
    this.edgeBtn.onclick = () => this.setBannerOpen(!this.bannerOpen);
    root.append(this.banner, this.edgeBtn);
    this.paintEdge();
    this.ensureTopbar();

    this.paint();
  }

  get active(): boolean {
    return document.documentElement.dataset.stage === "on";
  }

  private paint(): void {
    const on = this.active;
    this.btn.classList.toggle("on", on);
    this.btn.setAttribute("aria-pressed", String(on));
    this.btn.title = on ? tr("退出台前调度") : tr("台前调度：只留下正在工作的会话，聚焦当前内容");
    this.btn.setAttribute("aria-label", this.btn.title);
  }

  private toggle(): void {
    const next = !this.active;
    document.documentElement.dataset.stage = next ? "on" : "off";
    document.documentElement.dataset.stageRight = "off";
    try {
      localStorage.setItem("pi.stage", next ? "1" : "0");
    } catch {
      /* quota / private mode */
    }
    this.rightOpen = false;
    this.setBannerOpen(false);
    this.paint();
    this.host.onToggle(next);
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
  }

  /** 把主页面顶栏右侧的功能按钮镜像成一条横幅：点镜像等于点原按钮，状态跟原按钮同步。 */
  private syncBanner(): void {
    if (!this.bannerOpen) return;
    const tb = this.ensureTopbar();
    if (!tb) return;
    const sources = [...tb.children].filter(
      (n): n is HTMLButtonElement =>
        n instanceof HTMLButtonElement &&
        !n.hidden &&
        (n.matches(".icon-btn.wide") ||
          n.matches(".set-btn") ||
          n.matches(".branch-chip") ||
          n.matches(".share-btn") ||
          n.matches('.side-toggle[data-side="right"]')),
    );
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

  /** 顶栏在 StageView 构造之后才挂进页面，所以这里每次都重新解析并只挂一次观察器。 */
  private ensureTopbar(): HTMLElement | null {
    const tb = this.host.chatPane.closest(".app")?.querySelector<HTMLElement>(".topbar") ?? null;
    this.topbar = tb;
    if (tb && !this.topbarObserved) {
      this.topbarObserved = true;
      const obs = new MutationObserver(() => this.syncBanner());
      obs.observe(tb, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["hidden", "disabled", "title", "class", "aria-label"],
      });
    }
    return tb;
  }

  /** 每次左栏重画后调用：把正在工作的会话（外加当前打开的会话）铺成缩略图条。 */
  render(tree: Tree<SessionState>, current: SessionState | null): void {
    this.ensureTopbar();
    this.ensureRail();
    this.syncRail();
    const rows: LiveRow<SessionState>[] = [...tree.live];
    if (current && !rows.some((r) => r.session.id === current.id)) {
      rows.unshift({ session: current, kind: "idle", groupId: "", group: groupOf(tree, current) });
    }
    this.count.textContent = String(rows.length);
    const currentId = current?.id ?? null;
    let active: LiveRow<SessionState> | null = null;
    if (!rows.length) {
      this.thumbs.clear();
      this.strip.replaceChildren(el("div", "stage-empty", tr("现在没有在工作的会话")));
    } else {
      const empty = this.strip.querySelector(".stage-empty");
      if (empty) empty.remove();
      const keep = new Set(rows.map((r) => r.session.id));
      for (const [id, t] of this.thumbs) {
        if (!keep.has(id)) {
          t.btn.remove();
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
        if (at !== thumb.btn) this.strip.insertBefore(thumb.btn, at);
        if (id === currentId) active = row;
      });
    }
    this.paintChat(active);
  }

  private createThumb(row: LiveRow<SessionState>): ThumbEls {
    const btn = el("button", "stage-thumb");
    btn.type = "button";
    btn.dataset.id = row.session.id;
    btn.onclick = () => this.host.openSession(row.session.id);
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
    btn.append(mini, foot);
    return { btn, ws, name, state, dot };
  }

  private updateThumb(t: ThumbEls, row: LiveRow<SessionState>, index: number, currentId: string | null): void {
    const s = row.session;
    const b = liveBadge(s, row.kind);
    const isCur = currentId !== null && s.id === currentId;
    t.ws.textContent = row.group;
    t.name.textContent = sessionName(s);
    t.state.textContent = b.text;
    t.dot.className = `stage-mini-dot ${b.cls}`;
    t.btn.classList.toggle("active", isCur);
    t.btn.style.setProperty("--i", String(index));
    if (isCur) t.btn.setAttribute("aria-current", "true");
    else t.btn.removeAttribute("aria-current");
    const title = `${row.group} · ${sessionName(s)} · ${b.text}`;
    t.btn.title = title;
    t.btn.setAttribute("aria-label", title);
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
    const obs = new MutationObserver(() => this.syncRail());
    obs.observe(queuePane, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    this.railSig = "";
    this.syncRail();
  }

  private syncRail(): void {
    if (!this.rail || !this.queuePane) return;
    this.ensureRail();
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
    this.rightOpen = open;
    document.documentElement.dataset.stageRight = open ? "open" : "off";
    this.syncRail();
    this.syncBanner();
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
