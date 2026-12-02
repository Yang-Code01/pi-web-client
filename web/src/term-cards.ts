/**
 * 终端卡片行（D499 / #848）：终端 dock 头部下面那一条「每台一张卡」的概览。
 *
 * 为什么单独一个模块：`TermDock` 当时已经 712 行，卡片行本身要管分组、横滚跟随、折叠、右键菜单、
 * 「清掉已退出的」与 12 个的提醒，塞回去必破 800 行（D498 的 `max-lines` 与 `size-budget.json`）。
 * 这里只认 `TermCardsHost` 给的几个动作，不认识桥、也不认识 xterm。
 *
 * 状态口径：已退出看退出码（0 → ✓，非 0 → ✗N）；活着看最后一块输出多久之前（< 1.5s 算「正在
 * 输出」，否则「空闲」）；AI 标签在跑时转圈。列表刷新照「stale-while-revalidate」那套：已经画好
 * 的卡原地改字改类，绝不清空重挂（D316）。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { markSurface, pushEscLayer } from "./modal.ts";
import { stickMenu } from "./menuplace.ts";
import { copyToClipboard, shortDir } from "./ui-util.ts";

/** 最后一块输出之后多久不再算「正在输出」。 */
const BUSY_MS = 1500;
/** 我自己开着的终端数超过它时提醒一次（D499）。 */
const USER_TERM_HINT = 12;
/** 折叠状态存哪：跟终端几何同族（localStorage，不进 prefs）。 */
const COLLAPSE_KEY = "pi.termCardsCollapsed";

/** 一张卡要看的全部东西，由 `TermDock` 从标签快照出来。 */
export interface TermCardInfo {
  id: string;
  /** 标签上那个名字（目录名，同名带 `#2`）。 */
  name: string;
  cwd: string;
  active: boolean;
  /** 已退出时的退出码，活着是 null。 */
  exitCode: number | null;
  /** AI 标签的运行状态；用户自己开的标签是 null。 */
  ai: { running: boolean; exitCode: number | null; command?: string } | null;
  /** 最后一块输出到达的时刻（0 = 还没见过）。 */
  lastDataAt: number;
}

export interface TermCardsHost {
  /** 当前全部终端（每次重画都问一次，卡片行自己不存真相）。 */
  snapshot(): TermCardInfo[];
  activate(id: string): void;
  close(id: string): void;
  /** 折叠 / 展开改了正文高度：宿主重 fit 当前终端。 */
  layoutChanged(): void;
  /** 我自己开着的终端数超过 12 个了（每个页面会话只报一次）。 */
  hintTooMany(n: number): void;
  toast(text: string, bad: boolean): void;
}

interface CardEls {
  card: HTMLButtonElement;
  dot: HTMLElement;
  name: HTMLElement;
  ai: HTMLElement;
  code: HTMLElement;
  dir: HTMLElement;
}

type CardState = "run" | "idle" | "ok" | "bad";

function readFolded(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeFolded(on: boolean): void {
  try {
    localStorage.setItem(COLLAPSE_KEY, on ? "1" : "0");
  } catch {
    /* 隐私模式下写不进去：这次会话里照样按内存里的值走 */
  }
}

/** 只在真的变了才写 DOM：每秒重画一次时不许让文字闪一下。 */
function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function dirOf(cwd: string): string {
  return cwd ? shortDir(cwd) : "";
}

export class TermCards {
  private readonly host: TermCardsHost;

  /** 整条卡片行；`TermDock` 负责把它插进 dock。 */
  readonly el: HTMLElement;

  /** 头部那颗折叠三角（只在多个终端时露面）。 */
  readonly foldButton: HTMLButtonElement;

  /** 「清掉已退出的」：只在我自己的组里真有已退出标签时露面。 */
  readonly pruneButton: HTMLButtonElement;

  private readonly userBox: HTMLElement;

  private readonly userList: HTMLElement;

  private readonly aiBox: HTMLElement;

  private readonly aiList: HTMLElement;

  private readonly cards = new Map<string, CardEls>();

  private readonly info = new Map<string, TermCardInfo>();

  /** 用户把卡片行收起来了（记住）。 */
  private folded = readFolded();

  /** 现在是「多个终端」形态吗（按快照里的标签数切）。 */
  private multi = false;

  /** dock 在屏幕上（收起来时不用每秒重画）。 */
  private shown = false;

  /** 12 个的提醒每个页面会话只说一次。 */
  private hinted = false;

  private clock = 0;

  constructor(host: TermCardsHost) {
    this.host = host;
    this.el = el("div", "term-cards");
    const user = this.group(tr("我的"));
    const ai = this.group(tr("AI 的"));
    this.userBox = user.box;
    this.userList = user.list;
    this.aiBox = ai.box;
    this.aiList = ai.list;
    this.el.append(this.userBox, this.aiBox);
    this.el.hidden = true;
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", tr("终端列表"));
    this.foldButton = this.buildFoldButton();
    this.pruneButton = this.buildPruneButton();
  }

  /** 折叠之后「多个终端」形态还在不在（宿主用 `multi` 决定标签条收不收）。 */
  get many(): boolean {
    return this.multi;
  }

  get collapsed(): boolean {
    return this.folded;
  }

  /** dock 露出来 / 收起来：收起时不重画（「正在输出」自己会变成「空闲」，没人看）。 */
  show(on: boolean): void {
    this.shown = on;
    if (!on) this.stopClock();
  }

  /** 折叠 / 展开（头部那颗三角）。 */
  toggleFolded(): void {
    this.folded = !this.folded;
    writeFolded(this.folded);
    this.applyVisibility();
    this.paintFold();
    this.syncClock();
    this.host.layoutChanged();
  }

  /** 当前那张滚进视野（横滚一行时不然看不到自己在哪）。 */
  reveal(id: string): void {
    const els = this.cards.get(id);
    if (!els || this.el.hidden) return;
    const left = els.card.offsetLeft;
    const right = left + els.card.offsetWidth;
    if (left < this.el.scrollLeft) this.el.scrollLeft = Math.max(0, left - 8);
    else if (right > this.el.scrollLeft + this.el.clientWidth) this.el.scrollLeft = right - this.el.clientWidth + 8;
  }

  /** 按快照重画：形态、卡片、折叠 / 清退两颗按钮、12 个的提醒，全在这一处算。 */
  refresh(): void {
    const items = this.host.snapshot();
    this.reconcile(items);
    this.multi = items.length >= 2;
    this.applyVisibility();
    this.paintFold();
    this.paintPrune(items);
    this.hintOnce(items);
    this.syncClock();
  }

  /** 「关闭其他」只关同一组（我的 / AI 的）：AI 在跑的命令不该被我的组连坐。 */
  closeOthers(id: string): void {
    const target = this.info.get(id);
    if (!target) return;
    const sameAi = target.ai !== null;
    for (const other of [...this.info.values()]) {
      if (other.id === id || (other.ai !== null) !== sameAi) continue;
      this.host.close(other.id);
    }
  }

  /** 「清掉已退出的」：只清我自己的组。 */
  pruneExited(): void {
    for (const item of [...this.info.values()]) {
      if (!item.ai && item.exitCode !== null) this.host.close(item.id);
    }
  }

  private group(label: string): { box: HTMLElement; list: HTMLElement } {
    const box = el("div", "term-cards-group");
    const list = el("div", "term-cards-list");
    box.append(el("span", "term-cards-label", label), list);
    return { box, list };
  }

  private buildFoldButton(): HTMLButtonElement {
    const fold = el("button", "term-btn term-fold");
    fold.type = "button";
    fold.hidden = true;
    fold.onclick = () => this.toggleFolded();
    return fold;
  }

  private buildPruneButton(): HTMLButtonElement {
    const prune = el("button", "term-btn term-prune", tr("清掉已退出的"));
    prune.type = "button";
    prune.title = tr("把我自己已经退出的终端收掉（AI 的命令保留最新 20 个）");
    prune.hidden = true;
    prune.onclick = () => this.pruneExited();
    return prune;
  }

  private reconcile(items: TermCardInfo[]): void {
    const now = Date.now();
    const live = new Set<string>();
    for (const item of items) {
      live.add(item.id);
      this.info.set(item.id, item);
      const bucket = item.ai ? this.aiList : this.userList;
      bucket.append(this.paint(item, now).card);
    }
    for (const [id, els] of [...this.cards]) {
      if (live.has(id)) continue;
      els.card.remove();
      this.cards.delete(id);
      this.info.delete(id);
    }
    this.userBox.hidden = this.userList.childElementCount === 0;
    this.aiBox.hidden = this.aiList.childElementCount === 0;
  }

  private applyVisibility(): void {
    this.el.hidden = !this.multi || this.folded;
  }

  private paintFold(): void {
    this.foldButton.hidden = !this.multi;
    this.foldButton.textContent = this.folded ? "▸" : "▾";
    this.foldButton.title = this.folded ? tr("展开终端卡片行") : tr("收起终端卡片行");
    this.foldButton.setAttribute("aria-expanded", this.folded ? "false" : "true");
  }

  private paintPrune(items: TermCardInfo[]): void {
    this.pruneButton.hidden = !items.some((item) => !item.ai && item.exitCode !== null);
  }

  private hintOnce(items: TermCardInfo[]): void {
    if (this.hinted) return;
    const live = items.filter((item) => !item.ai && item.exitCode === null).length;
    if (live <= USER_TERM_HINT) return;
    this.hinted = true;
    this.host.hintTooMany(live);
  }

  private paint(item: TermCardInfo, now: number): CardEls {
    const els = this.cards.get(item.id) ?? this.build(item);
    const state = this.stateOf(item, now);
    const { card } = els;
    card.classList.toggle("on", item.active);
    for (const s of ["run", "idle", "ok", "bad"] as const) card.classList.toggle(`term-card-${s}`, s === state);
    if (item.active) card.setAttribute("aria-current", "true");
    else card.removeAttribute("aria-current");
    setText(els.name, item.name);
    setText(els.dir, dirOf(item.cwd));
    setText(els.code, this.codeOf(item, state));
    els.ai.hidden = !item.ai;
    card.title = this.titleOf(item, state);
    return els;
  }

  private stateOf(item: TermCardInfo, now: number): CardState {
    const code = item.ai ? (item.ai.running ? null : (item.ai.exitCode ?? 0)) : item.exitCode;
    if (code !== null) return code === 0 ? "ok" : "bad";
    if (item.ai) return "run";
    return item.lastDataAt > 0 && now - item.lastDataAt < BUSY_MS ? "run" : "idle";
  }

  private codeOf(item: TermCardInfo, state: CardState): string {
    if (state === "ok") return "✓";
    if (state !== "bad") return "";
    const code = (item.ai ? item.ai.exitCode : item.exitCode) ?? 0;
    return `✗${code}`;
  }

  private titleOf(item: TermCardInfo, state: CardState): string {
    const where = item.cwd ? ` · ${item.cwd}` : "";
    const what = item.ai ? `${tr("AI 的命令")}${item.ai.command ? `: ${item.ai.command}` : ""}` : item.name;
    return `${what}${where}\n${this.statusText(item, state)}`;
  }

  private statusText(item: TermCardInfo, state: CardState): string {
    if (state === "idle") return tr("空闲");
    if (state === "run") return item.ai ? tr("运行中") : tr("正在输出");
    const code = (item.ai ? item.ai.exitCode : item.exitCode) ?? 0;
    return tr("已退出，exit {p1}", { p1: code });
  }

  private build(item: TermCardInfo): CardEls {
    const card = el("button", "term-card");
    card.type = "button";
    card.dataset.id = item.id;
    const top = el("span", "term-card-top");
    const dot = el("span", "term-card-dot");
    const name = el("span", "term-card-name");
    const ai = el("span", "term-card-ai", "AI");
    const code = el("span", "term-card-code");
    const x = el("span", "term-card-x", "×");
    x.title = tr("关掉这个终端");
    x.onclick = (ev) => {
      ev.stopPropagation();
      this.host.close(item.id);
    };
    top.append(dot, name, code, ai, x);
    const dir = el("span", "term-card-dir");
    card.append(top, dir);
    card.onclick = () => this.host.activate(card.dataset.id ?? "");
    card.oncontextmenu = (ev) => {
      ev.preventDefault();
      this.openMenu(card);
    };
    const els: CardEls = { card, dot, name, ai, code, dir };
    this.cards.set(item.id, els);
    return els;
  }

  private openMenu(card: HTMLElement): void {
    const id = card.dataset.id ?? "";
    document.querySelector(".term-card-menu")?.remove();
    const menu = markSurface(el("div", "term-card-menu term-menu"), "menu");
    const add = (label: string, run: () => void): void => {
      const item = el("button", "term-menu-item", label);
      item.type = "button";
      item.onclick = () => {
        menu.remove();
        run();
      };
      menu.append(item);
    };
    add(tr("切过去"), () => this.host.activate(id));
    add(tr("复制目录"), () => this.copyCwd(this.info.get(id)?.cwd ?? ""));
    add(tr("关闭"), () => this.host.close(id));
    add(tr("关闭其他"), () => this.closeOthers(id));
    document.body.append(menu);
    stickMenu(menu, card.getBoundingClientRect(), { gap: 6 });
    pushEscLayer({ el: menu, onEsc: () => menu.remove() });
    const away = (ev: MouseEvent) => {
      if (menu.contains(ev.target as Node)) return;
      menu.remove();
      document.removeEventListener("mousedown", away, true);
    };
    document.addEventListener("mousedown", away, true);
  }

  private copyCwd(text: string): void {
    if (!text) return;
    void copyToClipboard(text).then((ok) => this.host.toast(ok ? tr("已复制目录") : tr("复制失败"), !ok));
  }

  /** 「正在输出」会自己变成「空闲」，所以卡片行看得见时每秒重画一次。 */
  private syncClock(): void {
    if (this.shown && this.multi && !this.folded && !this.clock) {
      this.clock = window.setInterval(() => this.refresh(), 1000);
    } else if (this.clock && !(this.shown && this.multi && !this.folded)) {
      this.stopClock();
    }
  }

  private stopClock(): void {
    if (!this.clock) return;
    window.clearInterval(this.clock);
    this.clock = 0;
  }
}
