/**
 * 终端 dock 的头部（C′，替换 D501 的标签条 + 卡片行）：两个主控，各代表一组终端。
 *
 * 「我的」= 用户自己开的 shell；「AI 的」= `term_run` 开的那种单条命令。每组头部只显示**当前那一台**
 * （状态点 + 名字 + AI 铭牌 + 退出码），点 chip 切到那一组，点 `⌄` 只展开这一组的列表；另一组不受
 * 影响。名字重复、目录很深、退出码很长这三种情况在 chip 上只占一行，剩下的进列表说清。
 *
 * 为什么单独一个模块：`TermDock` 已经 700 多行，两个主控要管分组、chip 状态、下拉、外部点击、Esc、
 * 右键菜单、清退与 12 个的提醒，塞回去必破 D498 的 800 行。这里只认 `TermHeadHost` 给的几个动作。
 *
 * 状态口径与卡片行一致：已退出看退出码（0 → ✓，非 0 → ✗N）；活着看最后一块输出多久之前
 * （< 1.5s 算「正在输出」）。列表刷新照 stale-while-revalidate：已经画好的行原地改字改类，绝不清空。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { openAnchorMenu } from "./term-menu.ts";
import { copyToClipboard } from "./ui-util.ts";

/** 最后一块输出之后多久不再算「正在输出」。 */
const BUSY_MS = 1500;
/** 我自己开着的终端数超过它时提醒一次（D501）。 */
const USER_TERM_HINT = 12;

/** 一行要看的全部东西，由 `TermDock` 从终端快照出来。 */
export interface TermRowInfo {
  id: string;
  /** 标签上那个名字（目录名，同名带 `#2`）。 */
  name: string;
  cwd: string;
  active: boolean;
  /** 已退出时的退出码，活着是 null。 */
  exitCode: number | null;
  /** UAC 提权开的那一个（行里挂「管理员」角标）。 */
  admin?: boolean;
  /** AI 标签的运行状态；用户自己开的标签是 null。 */
  ai: { running: boolean; exitCode: number | null; command?: string } | null;
  /** 最后一块输出到达的时刻（0 = 还没见过）。 */
  lastDataAt: number;
}

export interface TermHeadHost {
  /** 当前全部终端（每次重画都问一次，头部自己不存真相）。 */
  snapshot(): TermRowInfo[];
  activate(id: string): void;
  close(id: string): void;
  /** 在锚点旁边开「选 shell」菜单，再要一个终端。 */
  newTerminal(anchor: HTMLElement): void;
  /** 我自己开着的终端数超过 12 个了（每个页面会话只报一次）。 */
  hintTooMany(n: number): void;
  toast(text: string, bad: boolean): void;
}

type RowState = "run" | "idle" | "ok" | "bad";
type GroupKey = "mine" | "ai";

interface RowEls {
  row: HTMLButtonElement;
  dot: HTMLElement;
  name: HTMLElement;
  ai: HTMLElement;
  admin: HTMLElement;
  code: HTMLElement;
  st: HTMLElement;
  dir: HTMLElement;
}

interface GroupView {
  key: GroupKey;
  box: HTMLElement;
  count: HTMLElement;
  chip: HTMLButtonElement;
  dot: HTMLElement;
  name: HTMLElement;
  ai: HTMLElement;
  code: HTMLElement;
  x: HTMLElement;
  chevron: HTMLButtonElement;
  pop: HTMLElement;
  popTitle: HTMLElement;
  popSub: HTMLElement;
  list: HTMLElement;
  newBtn: HTMLButtonElement;
  prune: HTMLButtonElement;
  rows: Map<string, RowEls>;
  /** 这一组里「当前是谁」：切到别组再切回来时，回到原来那一台。 */
  pick: string | null;
}

/** 退出码记号：0 → ✓，非 0 → ✗N，不知道就只写 ✗。 */
export function exitMark(code: number | null | undefined): string {
  if (code === 0) return "✓";
  return code === null || code === undefined ? "✗" : `✗${code}`;
}

/** 只在真的变了才写 DOM：每秒重画一次时不许让文字闪一下。 */
function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

export class TermHead {
  /** 插进 `.term-head` 的那一段（两个主控 + 各自的下拉）。 */
  readonly el: HTMLElement;

  private readonly host: TermHeadHost;

  private readonly groups: Record<GroupKey, GroupView>;

  /** dock 在屏幕上（收起来时不上钟）。 */
  private shown = false;

  private clock = 0;

  private hinted = false;

  private items: TermRowInfo[] = [];

  constructor(host: TermHeadHost) {
    this.host = host;
    this.el = el("div", "term-masters");
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", tr("终端列表"));
    this.groups = { mine: this.buildGroup("mine"), ai: this.buildGroup("ai") };
    this.el.append(this.groups.mine.box, this.groups.ai.box);
    document.addEventListener("pointerdown", this.onOutside, true);
    document.addEventListener("keydown", this.onKey);
  }

  /** dock 露出来 / 收起来。 */
  show(on: boolean): void {
    this.shown = on;
    if (!on) this.stopClock();
    else this.syncClock();
  }

  /** 按快照重画：chip、列表、清退、12 个的提醒。 */
  refresh(): void {
    const items = this.host.snapshot();
    this.items = items;
    const now = Date.now();
    this.paintGroup(
      this.groups.mine,
      items.filter((item) => !item.ai),
      now,
    );
    this.paintGroup(
      this.groups.ai,
      items.filter((item) => item.ai),
      now,
    );
    this.hintOnce(items);
    this.syncClock();
  }

  /** 切到某台之后把它滚进（开着的）列表视野。 */
  reveal(id: string): void {
    const group = this.groupOf(id);
    if (!group || group.pop.hidden) return;
    const row = group.rows.get(id)?.row;
    row?.scrollIntoView({ block: "nearest" });
  }

  /** dock 关掉时拆干净：document 上的监听不能留着。 */
  dispose(): void {
    this.stopClock();
    document.removeEventListener("pointerdown", this.onOutside, true);
    document.removeEventListener("keydown", this.onKey);
    this.el.remove();
  }

  // ------------------------------------------------------------------ 结构

  private buildGroup(key: GroupKey): GroupView {
    const box = el("div", "term-master");
    box.dataset.group = key;
    const label = el("span", "term-master-label", key === "mine" ? tr("我的") : tr("AI 的"));
    const count = el("span", "term-master-count");
    const chip = el("button", "term-chip");
    chip.type = "button";
    const dot = el("span", "term-chip-dot");
    const name = el("span", "term-chip-name");
    const ai = el("span", "term-chip-ai", "AI");
    const code = el("span", "term-chip-code");
    const x = el("span", "term-chip-x", "×");
    x.title = tr("关掉这个终端");
    chip.append(dot, name, ai, code, x);
    const chevron = el("button", "term-master-more", "⌄");
    chevron.type = "button";
    chevron.title = tr("展开这一组的终端");
    const pop = el("div", "term-pop");
    pop.hidden = true;
    pop.setAttribute("role", "group");
    const popHead = el("div", "term-pop-head");
    const popTitle = el("span", "term-pop-title");
    const popSub = el("span", "term-pop-sub");
    popHead.append(popTitle, popSub);
    const list = el("div", "term-pop-list");
    const foot = el("div", "term-pop-foot");
    const newBtn = el("button", "term-pop-new", tr("＋ 新建"));
    newBtn.type = "button";
    const prune = el("button", "term-pop-prune", tr("清掉已退出的"));
    prune.type = "button";
    prune.title = tr("把我自己已经退出的终端收掉（AI 的命令保留最新 20 个）");
    foot.append(newBtn, prune);
    pop.append(popHead, list, foot);
    box.append(label, count, chip, chevron, pop);

    const group: GroupView = {
      key,
      box,
      count,
      chip,
      dot,
      name,
      ai,
      code,
      x,
      chevron,
      pop,
      popTitle,
      popSub,
      list,
      newBtn,
      prune,
      rows: new Map(),
      pick: null,
    };
    chip.onclick = () => this.activateGroup(group);
    x.onclick = (ev) => {
      ev.stopPropagation();
      if (group.pick) this.host.close(group.pick);
    };
    chevron.onclick = () => this.toggle(group);
    newBtn.onclick = () => {
      this.closeAll();
      this.host.newTerminal(group.chip);
    };
    prune.onclick = () => {
      this.pruneExited();
      this.closeAll();
    };
    return group;
  }

  // ------------------------------------------------------------------ 重画

  private paintGroup(group: GroupView, items: TermRowInfo[], now: number): void {
    this.reconcile(group, items, now);
    // 空的「AI 的」整组藏起来：那一组只能由 agent 建，露一个「＋ 新建」会把人引到用户终端上。
    group.box.hidden = group.key === "ai" && items.length === 0;
    const ids = items.map((item) => item.id);
    if (!group.pick || !ids.includes(group.pick)) {
      group.pick = items.find((item) => item.active)?.id ?? ids[0] ?? null;
    }
    const current = items.find((item) => item.id === group.pick) ?? null;
    this.paintChip(group, items, current, now);
    this.paintPop(group, items, now);
  }

  /** 行原地复用：只在新行、位置变了时才动 DOM（append 会把已聚焦的节点摘下来）。 */
  private reconcile(group: GroupView, items: TermRowInfo[], now: number): void {
    const live = new Set<string>();
    items.forEach((item, at) => {
      live.add(item.id);
      const els = group.rows.get(item.id) ?? this.buildRow(group, item);
      this.paintRow(els, item, now);
      if (group.list.children[at] !== els.row) group.list.insertBefore(els.row, group.list.children[at] ?? null);
    });
    for (const [id, els] of [...group.rows]) {
      if (live.has(id)) continue;
      els.row.remove();
      group.rows.delete(id);
    }
  }

  private paintChip(group: GroupView, items: TermRowInfo[], current: TermRowInfo | null, now: number): void {
    setText(group.count, items.length ? String(items.length) : "0");
    group.box.classList.toggle("on", current?.active === true);
    group.chip.classList.toggle("empty", !current);
    group.chevron.hidden = !current;
    if (!current) {
      delete group.chip.dataset.id;
      setText(group.name, tr("＋ 新建"));
      group.dot.hidden = true;
      group.ai.hidden = true;
      group.code.hidden = true;
      group.x.hidden = true;
      group.chip.title = tr("这一组还没有终端，点一下开一个");
      return;
    }
    const state = this.stateOf(current, now);
    group.chip.dataset.id = current.id;
    setText(group.name, current.name);
    group.dot.hidden = false;
    group.dot.className = `term-chip-dot term-chip-${state}`;
    group.code.hidden = false;
    setText(group.code, this.codeOf(current, state));
    group.code.classList.toggle("bad", state === "bad");
    // 「AI 的」那一组的 chip 不用再挂 AI 铭牌，分组名已经说了。
    group.ai.hidden = !current.ai || group.key === "ai";
    group.x.hidden = false;
    group.chip.title = this.titleOf(current, state);
    group.chip.setAttribute("aria-current", current.active ? "true" : "false");
  }

  private paintPop(group: GroupView, items: TermRowInfo[], now: number): void {
    const running = items.filter((item) => this.stateOf(item, now) === "run").length;
    setText(group.popTitle, tr("{p1} 个终端", { p1: items.length }));
    setText(group.popSub, running ? tr("{p1} 在跑", { p1: running }) : tr("都空闲"));
    group.prune.hidden = group.key !== "mine" || !items.some((item) => !item.ai && item.exitCode !== null);
  }

  private paintRow(els: RowEls, item: TermRowInfo, now: number): void {
    const state = this.stateOf(item, now);
    els.row.classList.toggle("on", item.active);
    for (const s of ["run", "idle", "ok", "bad"] as const) els.row.classList.toggle(`term-card-${s}`, s === state);
    if (item.active) els.row.setAttribute("aria-current", "true");
    else els.row.removeAttribute("aria-current");
    setText(els.name, item.name);
    setText(els.dir, item.cwd);
    const code = this.codeOf(item, state);
    setText(els.code, code);
    els.code.hidden = !code;
    setText(els.st, this.statusText(item, state));
    els.st.hidden = !!code;
    els.ai.hidden = !item.ai;
    els.admin.hidden = !item.admin;
    els.row.title = this.titleOf(item, state);
  }

  private buildRow(group: GroupView, item: TermRowInfo): RowEls {
    const row = el("button", "term-card term-row");
    row.type = "button";
    row.dataset.id = item.id;
    const top = el("span", "term-card-top");
    const dot = el("span", "term-card-dot");
    const name = el("span", "term-card-name");
    const ai = el("span", "term-card-ai", "AI");
    const admin = el("span", "term-card-admin", tr("管理员"));
    const code = el("span", "term-card-code");
    const x = el("span", "term-card-x", "×");
    x.title = tr("关掉这个终端");
    x.onclick = (ev) => {
      ev.stopPropagation();
      this.host.close(item.id);
    };
    top.append(dot, name, ai, admin, x);
    const dir = el("span", "term-card-dir");
    const st = el("span", "term-card-st");
    const met = el("span", "term-card-met");
    met.append(dir, st, code);
    row.append(top, met);
    row.onclick = () => {
      group.pick = row.dataset.id ?? group.pick;
      this.closeAll();
      this.host.activate(row.dataset.id ?? "");
    };
    row.oncontextmenu = (ev) => {
      ev.preventDefault();
      this.openMenu(row);
    };
    const els: RowEls = { row, dot, name, ai, admin, code, st, dir };
    group.rows.set(item.id, els);
    return els;
  }

  // ------------------------------------------------------------------ 状态

  private stateOf(item: TermRowInfo, now: number): RowState {
    const code = item.ai ? (item.ai.running ? null : (item.ai.exitCode ?? 0)) : item.exitCode;
    if (code !== null) return code === 0 ? "ok" : "bad";
    if (item.ai) return "run";
    return item.lastDataAt > 0 && now - item.lastDataAt < BUSY_MS ? "run" : "idle";
  }

  private codeOf(item: TermRowInfo, state: RowState): string {
    if (state === "ok") return "✓";
    return state === "bad" ? exitMark(item.ai ? item.ai.exitCode : item.exitCode) : "";
  }

  private statusText(item: TermRowInfo, state: RowState): string {
    if (state === "idle") return tr("空闲");
    if (state === "run") return item.ai ? tr("运行中") : tr("正在输出");
    const code = (item.ai ? item.ai.exitCode : item.exitCode) ?? "?";
    return tr("已退出，exit {p1}", { p1: code });
  }

  private titleOf(item: TermRowInfo, state: RowState): string {
    const where = item.cwd ? ` · ${item.cwd}` : "";
    const what = item.ai ? `${tr("AI 的命令")}${item.ai.command ? `: ${item.ai.command}` : ""}` : item.name;
    const who = item.admin ? ` · ${tr("管理员")}` : "";
    return `${what}${who}${where}\n${this.statusText(item, state)}`;
  }

  // ------------------------------------------------------------------ 开合

  private activateGroup(group: GroupView): void {
    if (!group.pick) {
      this.closeAll();
      this.host.newTerminal(group.chip);
      return;
    }
    this.closeAll();
    this.host.activate(group.pick);
  }

  private toggle(group: GroupView): void {
    const open = group.pop.hidden;
    this.closeAll();
    if (!open) return;
    group.pop.hidden = false;
    group.chevron.setAttribute("aria-expanded", "true");
    group.box.classList.add("open");
    const active = this.items.find((item) => item.active && (item.ai !== null) === (group.key === "ai"));
    (active ? group.rows.get(active.id) : undefined)?.row.scrollIntoView({ block: "nearest" });
  }

  private closeAll(): void {
    for (const group of [this.groups.mine, this.groups.ai]) {
      group.pop.hidden = true;
      group.chevron.setAttribute("aria-expanded", "false");
      group.box.classList.remove("open");
    }
  }

  private groupOf(id: string): GroupView | null {
    for (const group of [this.groups.mine, this.groups.ai]) if (group.rows.has(id)) return group;
    return null;
  }

  private readonly onOutside = (ev: Event): void => {
    if (!this.el.contains(ev.target as Node)) this.closeAll();
  };

  private readonly onKey = (ev: KeyboardEvent): void => {
    if (ev.key === "Escape") this.closeAll();
  };

  // ------------------------------------------------------------------ 行内动作

  private openMenu(row: HTMLElement): void {
    const id = row.dataset.id ?? "";
    openAnchorMenu({
      anchor: row,
      kind: "card",
      cls: "term-card-menu term-menu",
      items: [
        { label: tr("切过去"), run: () => this.host.activate(id) },
        { label: tr("复制目录"), run: () => this.copyCwd(this.items.find((item) => item.id === id)?.cwd ?? "") },
        { label: tr("关闭"), run: () => this.host.close(id) },
        { label: tr("关闭其他"), run: () => this.closeOthers(id) },
      ],
    });
  }

  /** 「关闭其他」只关同一组（我的 / AI 的）：AI 在跑的命令不该被我的组连坐。 */
  private closeOthers(id: string): void {
    const target = this.items.find((item) => item.id === id);
    if (!target) return;
    const sameAi = target.ai !== null;
    for (const other of [...this.items]) {
      if (other.id === id || (other.ai !== null) !== sameAi) continue;
      this.host.close(other.id);
    }
  }

  /** 「清掉已退出的」：只清我自己的组。 */
  private pruneExited(): void {
    for (const item of [...this.items]) {
      if (!item.ai && item.exitCode !== null) this.host.close(item.id);
    }
  }

  private copyCwd(text: string): void {
    if (!text) return;
    void copyToClipboard(text).then((ok) => this.host.toast(ok ? tr("已复制目录") : tr("复制失败"), !ok));
  }

  private hintOnce(items: TermRowInfo[]): void {
    if (this.hinted) return;
    const live = items.filter((item) => !item.ai && item.exitCode === null).length;
    if (live <= USER_TERM_HINT) return;
    this.hinted = true;
    this.host.hintTooMany(live);
  }

  /** 「正在输出」会自己变成「空闲」，所以 dock 看得见时每秒重画一次。 */
  private syncClock(): void {
    if (this.shown && !this.clock) {
      this.clock = window.setInterval(() => this.refresh(), 1000);
    } else if (!this.shown && this.clock) {
      this.stopClock();
    }
  }

  private stopClock(): void {
    if (!this.clock) return;
    window.clearInterval(this.clock);
    this.clock = 0;
  }
}
