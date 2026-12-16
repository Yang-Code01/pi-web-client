/**
 * 终端 dock 的头部（D506「叠块」，替换 D501 的标签条 + 卡片行）：人 / AI 两段，各用图标分开。
 *
 * 每段是一叠块：图标 + 这一段的台数 + 最前面那一台的块（状态点 + 名字 + 状态词）。点图标或叠块展开
 * 这一段的全部终端（横排在头部下方的一条里），点里面某一块切过去。人和 AI 只靠图标与位置区分，
 * 不再有「我的 / AI 的」这种文字标签。
 *
 * 为什么单独一个模块：`TermDock` 已经 700 多行，叠块要管分组、展开条、右键菜单、清退与 12 个的
 * 提醒，塞回去必破 D498 的 800 行。这里只认 `TermHeadHost` 给的几个动作。
 *
 * 状态口径沿用卡片行：已退出看退出码（0 → ✓，非 0 → ✗N）；活着看最后一块输出多久之前
 * （< 1.5s 算「正在输出」）。刷新照 stale-while-revalidate：已经画好的块原地改字改类，绝不清空。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { icon } from "./icons.ts";
import { openAnchorMenu } from "./term-menu.ts";
import { copyToClipboard } from "./ui-util.ts";

/** 最后一块输出之后多久不再算「正在输出」。 */
export const BUSY_MS = 1500;

/** 距最后一块输出还不到 `BUSY_MS` 算「正在输出」。头部状态点与 TermDock 的「首次输出」边缘共用这一份判据。 */
export function isBusy(lastDataAt: number, now: number): boolean {
  return lastDataAt > 0 && now - lastDataAt < BUSY_MS;
}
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
  /** UAC 提权开的那一个。 */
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

interface GroupView {
  key: GroupKey;
  box: HTMLElement;
  glyph: HTMLButtonElement;
  count: HTMLElement;
  pile: HTMLButtonElement;
  dot: HTMLElement;
  admin: HTMLElement;
  name: HTMLElement;
  state: HTMLElement;
  /** 这一组里「当前是谁」：切到别组再切回来时，回到原来那一台。 */
  pick: string | null;
}

interface BlockEls {
  box: HTMLButtonElement;
  dot: HTMLElement;
  admin: HTMLElement;
  name: HTMLElement;
  state: HTMLElement;
  code: HTMLElement;
  x: HTMLElement;
}

/** 展开条里的一段（人 / AI 各一份，都常驻在 DOM 里）。 */
interface TraySec {
  box: HTMLElement;
  label: HTMLElement;
  list: HTMLElement;
  newBtn: HTMLButtonElement | null;
  prune: HTMLButtonElement | null;
}

/** 「人 / AI」两段的图标：人形 `users`，AI 用机器人头 `robot`（以前是 `sparkle`，14px 下两颗星糊成一团）。 */
const GROUP_ICON = { mine: "users", ai: "robot" } as const;

/** 管理员终端的行首标记：盾形图标，谁提权的看这一行就知道（D506）。 */
function adminMark(): HTMLElement {
  const box = el("span", "term-blk-admin");
  box.hidden = true;
  box.title = tr("管理员模式");
  box.setAttribute("aria-label", tr("管理员模式"));
  box.append(icon("shield", { size: 12 }));
  return box;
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
  /** 插进 `.term-head` 的那一段（两段叠块 + 管理员旗标）。 */
  readonly el: HTMLElement;

  /** 展开条：排在标题栏下面、终端正文上面（dock 负责插）。 */
  readonly tray: HTMLElement;

  private readonly host: TermHeadHost;

  private readonly groups: Record<GroupKey, GroupView>;

  private readonly secs: Record<GroupKey, TraySec>;

  private readonly blocks = new Map<string, BlockEls>();

  /** 哪一段的展开条开着；null = 都收着。 */
  private open: GroupKey | null = null;

  /** dock 在屏幕上（收起来时不上钟）。 */
  private shown = false;

  private clock = 0;

  private hinted = false;

  private items: TermRowInfo[] = [];

  constructor(host: TermHeadHost) {
    this.host = host;
    this.el = el("div", "term-groups");
    this.el.setAttribute("role", "group");
    this.el.setAttribute("aria-label", tr("终端列表"));
    this.groups = { mine: this.buildGroup("mine"), ai: this.buildGroup("ai") };
    this.el.append(this.groups.mine.box, this.groups.ai.box);

    this.tray = el("div", "term-tray");
    this.tray.hidden = true;
    this.secs = { mine: this.buildTraySec("mine"), ai: this.buildTraySec("ai") };
    this.tray.append(this.secs.mine.box, this.secs.ai.box);

    document.addEventListener("pointerdown", this.onOutside, true);
    document.addEventListener("keydown", this.onKey);
  }

  /** dock 露出来 / 收起来。 */
  show(on: boolean): void {
    this.shown = on;
    if (!on) this.stopClock();
    else this.syncClock();
  }

  /** 按快照重画：叠块、展开条、旗标、清退、12 个的提醒。 */
  refresh(): void {
    const items = this.host.snapshot();
    this.items = items;
    // 开着的那一段已经一台不剩（最后一台刚被关掉）：展开条跟着收起，
    // 否则「AI 的」整段藏了之后，dock 上还挂着一整条「AI 开的 0」的空横条。
    if (this.open !== null && !items.some((item) => (item.ai !== null) === (this.open === "ai"))) this.open = null;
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
    this.paintTray(now);
    this.hintOnce(items);
    this.syncClock();
  }

  /** 切到某台之后把它滚进（开着的）展开条视野（不自动展开：收着就是收着）。 */
  reveal(id: string): void {
    if (this.open === null) return;
    this.blocks.get(id)?.box.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  /** dock 关掉时拆干净：document 上的监听不能留着。 */
  dispose(): void {
    this.stopClock();
    document.removeEventListener("pointerdown", this.onOutside, true);
    document.removeEventListener("keydown", this.onKey);
    this.el.remove();
    this.tray.remove();
  }

  // ------------------------------------------------------------------ 结构

  private buildGroup(key: GroupKey): GroupView {
    const box = el("div", "term-grp");
    box.dataset.group = key;
    const glyph = el("button", "term-gbtn");
    glyph.type = "button";
    glyph.append(icon(GROUP_ICON[key], { size: 14 }));
    glyph.title = tr("展开这一组的终端");
    const count = el("span", "term-gnum", "0");
    const pile = el("button", "term-pile");
    pile.type = "button";
    const edge1 = el("span", "term-edge");
    const edge2 = el("span", "term-edge");
    edge1.setAttribute("aria-hidden", "true");
    edge2.setAttribute("aria-hidden", "true");
    const front = el("span", "term-front");
    const dot = el("span", "term-fdot");
    const admin = adminMark();
    const name = el("span", "term-fname");
    const state = el("span", "term-fst");
    front.append(dot, admin, name, state);
    pile.append(edge1, edge2, front);
    box.append(glyph, count, pile);

    const group: GroupView = { key, box, glyph, count, pile, dot, admin, name, state, pick: null };
    glyph.onclick = () => this.toggle(group);
    pile.onclick = () => this.toggle(group);
    return group;
  }

  // ------------------------------------------------------------------ 重画

  private paintGroup(group: GroupView, items: TermRowInfo[], now: number): void {
    // 空的「AI 的」整段藏起来：那一组只能由 agent 建，露出来会让人以为点了能开用户终端。
    group.box.hidden = group.key === "ai" && items.length === 0;
    // pick 跟当前这台走；这一组没有当前（另一组在前台）就留着上次挑的那台，它没了才退回第一台。
    const active = items.find((item) => item.active)?.id ?? null;
    if (active) group.pick = active;
    else if (!group.pick || !items.some((item) => item.id === group.pick)) group.pick = items[0]?.id ?? null;
    const current = items.find((item) => item.id === group.pick) ?? null;
    this.paintPile(group, items, current, now);
  }

  private paintPile(group: GroupView, items: TermRowInfo[], current: TermRowInfo | null, now: number): void {
    setText(group.count, String(items.length));
    group.box.classList.toggle("on", this.open === group.key);
    group.pile.classList.toggle("empty", !current);
    if (!current) {
      delete group.pile.dataset.id;
      setText(group.name, tr("＋ 新建"));
      group.dot.hidden = true;
      group.admin.hidden = true;
      group.state.hidden = true;
      group.pile.title = tr("这一组还没有终端，点一下开一个");
      group.glyph.setAttribute("aria-expanded", "false");
      return;
    }
    const state = this.stateOf(current, now);
    group.pile.dataset.id = current.id;
    setText(group.name, current.name);
    group.dot.hidden = false;
    group.admin.hidden = current.admin !== true;
    group.dot.className = `term-fdot term-fdot-${state}`;
    const code = this.codeOf(current, state);
    const label = code || (state === "run" ? (current.ai ? tr("运行中") : tr("正在输出")) : "");
    setText(group.state, label);
    group.state.hidden = !label;
    group.state.classList.toggle("bad", state === "bad");
    group.pile.title = this.titleOf(current, state);
    group.pile.setAttribute("aria-current", current.active ? "true" : "false");
    group.glyph.setAttribute("aria-expanded", this.open === group.key ? "true" : "false");
    group.glyph.title = tr("展开这一组的终端");
  }

  private buildTraySec(key: GroupKey): TraySec {
    const box = el("div", "term-tray-sec");
    box.dataset.group = key;
    box.hidden = true;
    const label = el("span", "term-tray-label");
    const list = el("div", "term-tray-list");
    let newBtn: HTMLButtonElement | null = null;
    let prune: HTMLButtonElement | null = null;
    if (key === "mine") {
      newBtn = el("button", "term-tray-new", tr("＋ 新建"));
      newBtn.type = "button";
      newBtn.onclick = () => this.host.newTerminal(newBtn!);
      prune = el("button", "term-tray-prune", tr("清掉已退出的"));
      prune.type = "button";
      prune.title = tr("把我自己已经退出的终端收掉（AI 的命令保留最新 20 个）");
      prune.onclick = () => this.pruneExited();
    }
    box.append(label, list);
    if (newBtn && prune) box.append(newBtn, prune);
    return { box, label, list, newBtn, prune };
  }

  private paintTray(now: number): void {
    for (const [id, els] of [...this.blocks]) {
      if (this.items.some((item) => item.id === id)) continue;
      els.box.remove();
      this.blocks.delete(id);
    }
    this.tray.hidden = this.open === null;
    for (const key of ["mine", "ai"] as const) {
      const sec = this.secs[key];
      sec.box.hidden = this.open !== key;
      this.paintTraySec(sec, key, now);
    }
  }

  /** 两段的展开条都常驻在 DOM 里（只显示开着那段），块按 id 原地复用，不因为开合清空。 */
  private paintTraySec(sec: TraySec, key: GroupKey, now: number): void {
    const items = this.items.filter((item) => (item.ai !== null) === (key === "ai"));
    setText(sec.label, `${key === "mine" ? tr("人开的") : tr("AI 开的")} ${items.length}`);
    items.forEach((item, at) => {
      const els = this.blocks.get(item.id) ?? this.buildBlock(item);
      this.paintBlock(els, item, now);
      if (sec.list.children[at] !== els.box) {
        sec.list.insertBefore(els.box, sec.list.children[at] ?? null);
      }
    });
    if (sec.prune) sec.prune.hidden = !items.some((item) => !item.ai && item.exitCode !== null);
  }

  private paintBlock(els: BlockEls, item: TermRowInfo, now: number): void {
    const state = this.stateOf(item, now);
    els.box.classList.toggle("on", item.active);
    for (const s of ["run", "idle", "ok", "bad"] as const) {
      els.box.classList.toggle(`term-blk-${s}`, s === state);
      els.dot.classList.toggle(s, s === state);
    }
    if (item.active) els.box.setAttribute("aria-current", "true");
    else els.box.removeAttribute("aria-current");
    els.admin.hidden = item.admin !== true;
    setText(els.name, item.name);
    const code = this.codeOf(item, state);
    setText(els.code, code);
    els.code.hidden = !code;
    setText(els.state, this.statusText(item, state));
    els.state.hidden = !!code;
    els.box.dataset.cwd = item.cwd;
    els.box.title = this.titleOf(item, state);
  }

  private buildBlock(item: TermRowInfo): BlockEls {
    const box = el("button", "term-blk");
    box.type = "button";
    box.dataset.id = item.id;
    const dot = el("span", "term-blk-dot");
    // D506：管理员终端不再在头部挂旗，改在它自己那一行的行首（盾形图标），
    // 一行一台终端，谁提权的看这一行就知道。
    const admin = adminMark();
    const name = el("span", "term-blk-name");
    const state = el("span", "term-blk-st");
    const code = el("span", "term-blk-code");
    const x = el("span", "term-blk-x", "×");
    x.title = tr("关掉这个终端");
    x.onclick = (ev) => {
      ev.stopPropagation();
      this.host.close(item.id);
    };
    box.append(dot, admin, name, state, code, x);
    box.onclick = () => {
      const group = this.groupOf(item.id);
      if (group) group.pick = item.id;
      // 只换当前这台，展开条留着 —— 连着点几个块对比内容时不用每点一次再展开一次。
      this.refresh();
      this.host.activate(item.id);
    };
    box.oncontextmenu = (ev) => {
      ev.preventDefault();
      this.openMenu(box);
    };
    const els: BlockEls = { box, dot, admin, name, state, code, x };
    this.blocks.set(item.id, els);
    return els;
  }

  // ------------------------------------------------------------------ 状态

  private stateOf(item: TermRowInfo, now: number): RowState {
    const code = item.ai ? (item.ai.running ? null : (item.ai.exitCode ?? 0)) : item.exitCode;
    if (code !== null) return code === 0 ? "ok" : "bad";
    if (item.ai) return "run";
    return isBusy(item.lastDataAt, now) ? "run" : "idle";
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

  private toggle(group: GroupView): void {
    const items = this.items.filter((item) => (item.ai !== null) === (group.key === "ai"));
    if (!items.length) {
      if (group.key === "mine") this.host.newTerminal(group.pile);
      return;
    }
    if (this.open === group.key) {
      this.open = null;
      this.paintGroup(group, items, Date.now());
      this.paintTray(Date.now());
      return;
    }
    this.open = group.key;
    this.refresh();
    this.blocks.get(group.pick ?? "")?.box.scrollIntoView({ block: "nearest", inline: "nearest" });
    const pick = group.pick ?? items[0].id;
    this.host.activate(pick);
  }

  private groupOf(id: string): GroupView | null {
    for (const group of [this.groups.mine, this.groups.ai]) {
      if (this.items.some((item) => item.id === id && (item.ai !== null) === (group.key === "ai"))) return group;
    }
    return null;
  }

  /**
   * 点外面才收起。"里面"是整个 dock，不只是标题栏：展开着的时候还要能在正文里点、敲命令、拖选
   * （用户 2026-12-03：展开条开着时点一下命令行，它就自己收进去了）。
   */
  private readonly onOutside = (ev: Event): void => {
    if (this.open === null) return;
    const target = ev.target as Node;
    if (this.el.closest(".term-dock")?.contains(target)) return;
    this.open = null;
    this.refresh();
  };

  private readonly onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== "Escape" || this.open === null) return;
    this.open = null;
    this.refresh();
  };

  // ------------------------------------------------------------------ 块内动作

  private openMenu(box: HTMLElement): void {
    const id = box.dataset.id ?? "";
    openAnchorMenu({
      anchor: box,
      kind: "card",
      cls: "term-blk-menu term-menu",
      items: [
        { label: tr("切过去"), run: () => this.host.activate(id) },
        { label: tr("复制目录"), run: () => this.copyCwd(this.items.find((item) => item.id === id)?.cwd ?? "") },
        { label: tr("关闭"), run: () => this.host.close(id) },
        { label: tr("关闭其他"), run: () => this.closeOthers(id) },
      ],
    });
  }

  /** 「关闭其他」只关同一段（人 / AI）：AI 在跑的命令不该被人的那一段连坐。 */
  private closeOthers(id: string): void {
    const target = this.items.find((item) => item.id === id);
    if (!target) return;
    const sameAi = target.ai !== null;
    for (const other of [...this.items]) {
      if (other.id === id || (other.ai !== null) !== sameAi) continue;
      this.host.close(other.id);
    }
  }

  /** 「清掉已退出的」：只清人开的那一段。 */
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

  // ------------------------------------------------------------------ 时钟

  /** 只在「正在输出 → 空闲」这条边上要重画，别的状态不会自己变。 */
  private syncClock(): void {
    const need = this.shown && this.items.some((item) => this.stateOf(item, Date.now()) === "run");
    if (need && !this.clock) {
      this.clock = window.setInterval(() => this.refresh(), 500);
    } else if (!need) {
      this.stopClock();
    }
  }

  private stopClock(): void {
    if (!this.clock) return;
    clearInterval(this.clock);
    this.clock = 0;
  }
}
