import { tr } from "../i18n/index.ts";
import { buildBilliardsResultCard } from "./billiards-result-card.ts";
import { BilliardsPanel } from "./billiards-panel.ts";
import { GamePanel } from "./game-panel.ts";
import { readFlag, writeFlag } from "./flags.ts";
import type { GameInvite } from "./game-panel.ts";
import type { BilliardsResultPayload } from "./billiards-types.ts";

/**
 * 内网通「游戏」这一页的接线（D510）：导航里那一项、解锁口令、牌桌 / 邀请卡的挂点。
 *
 * 为什么要单独一个文件：`web/src/peer/main.ts` 在 `size-budget.json` 里是「只许变小」的
 * 巨石文件（D498），这一坨直接写进去就超预算。主页面只留 `gamePage()` 那一个转调，
 * 需要什么能力就从这个 `GamePageHost` 里拿（`docs/PLAN-app-split.md` §3 的 Host 接口模式）。
 */

type Page = "msg" | "contacts" | "transfers" | "me" | "game";

/** 挂在一条文字消息上的游戏字段（D510）：`Entry` 直接 extends 这个，别在那边各写一份。 */
export interface GameEntryFields {
  /** 邀请卡（邀请人用 `kind:"text"` 发，旧版照常显示 text）。 */
  game?: GameInvite;
  /** 房主投过来的成绩（本机拿它在自己这台落盘）；中八的成绩带 `kind:"billiards"`（#946）。 */
  gameResult?:
    | {
        kind?: "doudizhu";
        tableId: string;
        roundId: string;
        delta: number;
        at?: number;
        multiplier?: number;
        landlordWin?: boolean;
        seat?: number;
      }
    | BilliardsResultPayload;
}

/** 主页面那套弹层工具：口令框就地复用，别另造一套样式。 */
export interface GameUiBits {
  shell(title: string): { body: HTMLElement; foot: HTMLElement; mount(): void };
  input(placeholder: string): HTMLInputElement;
  btn(text: string, cls: string, run: () => void): HTMLButtonElement;
  close(): void;
}

export interface GamePageHost {
  ui: GameUiBits;
  contacts(): { nodeId: string; nickname: string; online: boolean }[];
  /** 群会话：邀请卡也能发到群里（D510）。 */
  groups(): { id: string; name: string }[];
  nameOf(nodeId: string): string;
  toast(msg: string): void;
  goGame(): void;
  renderAll(): void;
}

/** 解锁开关自己管：口令页只看这一个 localStorage 位（D509）。 */
function gameUnlocked(): boolean {
  return readFlag("peer.gameUnlocked");
}

function unlockGame(): void {
  writeFlag("peer.gameUnlocked", true);
}

/**
 * 口令（D509）：入口不在任何列表里，「我 → 更新公告」2 秒内连点 5 次才问。
 *
 * 这不是安全边界：明文常量随前端包下发，localStorage 也谁都能改。它只是「别让功能从
 * 导航里冒出来」的开关 —— 数据本身仍然要登录（`/api/login` 口令）才拿得到。
 */
const SECRET = "tcyqm";

/** 通讯录行 → 邀请卡 / 牌桌要的那份（`online` 另有在线表）。 */
export function gameContacts(
  rows: { nodeId: string; nickname: string }[],
  online: { nodeId: string }[] | undefined,
): { nodeId: string; nickname: string; online: boolean }[] {
  const up = new Set((online ?? []).map((p) => p.nodeId));
  return rows.map((c) => ({ nodeId: c.nodeId, nickname: c.nickname, online: up.has(c.nodeId) }));
}

/** 邀请卡也能发到群里（D510）：只列还没退的群会话。 */
export function gameGroups(threads: { nodeId: string; nickname: string; group?: unknown }[]): {
  id: string;
  name: string;
}[] {
  return threads
    .filter((th) => th.group && !(th.group as { left?: boolean }).left)
    .map((th) => ({ id: th.nodeId, name: th.nickname }));
}

const BASE_PAGES: { id: Page; icon: string; label: string; color: string }[] = [
  { id: "msg", icon: "msg", label: "消息", color: "var(--c-msg)" },
  { id: "contacts", icon: "contacts", label: "联系人", color: "var(--c-contacts)" },
  { id: "transfers", icon: "transfers", label: "传输", color: "var(--c-transfers)" },
  { id: "me", icon: "me", label: "我", color: "var(--c-me)" },
];

const GAME_PAGE = { id: "game" as Page, icon: "game", label: "游戏", color: "var(--c-game)" };

type GameKind = "billiards" | "doudizhu";

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

export class GamePage {
  private readonly host: GamePageHost;
  private panel: GamePanel | null = null;
  private billiardsPanel: BilliardsPanel | null = null;
  private shell: HTMLElement | null = null;
  private body: HTMLElement | null = null;
  private tabs: Record<GameKind, HTMLButtonElement> | null = null;
  private activeGame: GameKind = "doudizhu";
  private taps: number[] = [];

  constructor(host: GamePageHost) {
    this.host = host;
  }

  /** 导航项：解锁前压根没有第 5 页（D510）。 */
  pages(): { id: Page; icon: string; label: string; color: string }[] {
    return gameUnlocked() ? [...BASE_PAGES, GAME_PAGE] : BASE_PAGES;
  }

  private ui(): GamePanel {
    this.panel ??= new GamePanel({
      contacts: () => this.host.contacts(),
      groups: () => this.host.groups(),
      nameOf: (id) => this.host.nameOf(id),
      toast: (msg) => this.host.toast(msg),
      openGame: () => this.host.goGame(),
    });
    return this.panel;
  }

  private billiards(): BilliardsPanel {
    this.billiardsPanel ??= new BilliardsPanel({
      toast: (msg) => this.host.toast(msg),
      contacts: () => this.host.contacts(),
      // 从聊天里的邀请卡点进来时页面还在「消息」上：先切到中八标签，再进游戏页。
      openGame: () => {
        this.selectGame("billiards");
        this.host.goGame();
      },
    });
    return this.billiardsPanel;
  }

  /** 「我 → 更新公告」2 秒内连点 5 次：解锁游戏页，已经解锁就直接进。 */
  secretTap(): void {
    const now = Date.now();
    this.taps = this.taps.filter((t) => now - t < 2000);
    this.taps.push(now);
    if (this.taps.length < 5) return;
    this.taps = [];
    if (gameUnlocked()) {
      this.host.goGame();
      return;
    }
    const ui = this.host.ui;
    const shell = ui.shell(tr("口令"));
    const input = ui.input(tr("口令"));
    shell.body.append(input);
    const submit = (): void => {
      if (input.value.trim() !== SECRET) {
        this.host.toast(tr("口令不对"));
        return;
      }
      unlockGame();
      ui.close();
      this.host.toast(tr("游戏页已经解锁"));
      this.host.renderAll();
      this.host.goGame();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });
    shell.foot.append(ui.btn(tr("确定"), "btn pri", submit));
    shell.mount();
    input.focus();
  }

  /** 主区交给它画。返回 true 表示这一页归游戏（主页面别再画别的）。 */
  paint(page: Page, mainEl: HTMLElement): boolean {
    const on = page === "game";
    if (on) this.ensureShell(mainEl);
    this.ui().setActive(on && this.activeGame === "doudizhu");
    this.billiards().setActive(on && this.activeGame === "billiards");
    if (on) this.mountActive();
    return on;
  }

  /** 第 5 页里分「斗地主 / 中八」两块；两个面板各自保留 DOM 与状态，切回来不重开桌。 */
  private ensureShell(mainEl: HTMLElement): void {
    if (!this.shell) {
      this.shell = h("div", "gp-shell");
      const tabs = h("div", "gp-tabs");
      tabs.setAttribute("role", "tablist");
      const make = (kind: GameKind, label: string): HTMLButtonElement => {
        const tab = h("button", "gp-tab", label);
        tab.type = "button";
        tab.setAttribute("role", "tab");
        tab.addEventListener("click", () => this.selectGame(kind));
        tabs.append(tab);
        return tab;
      };
      this.tabs = { doudizhu: make("doudizhu", tr("斗地主")), billiards: make("billiards", tr("中八")) };
      this.body = h("div", "gp-body");
      this.shell.append(tabs, this.body);
    }
    if (this.shell.parentElement !== mainEl) mainEl.replaceChildren(this.shell);
    this.paintTabs();
  }

  private selectGame(kind: GameKind): void {
    if (this.activeGame === kind) return;
    this.activeGame = kind;
    this.paintTabs();
    this.ui().setActive(kind === "doudizhu");
    this.billiards().setActive(kind === "billiards");
    this.mountActive();
  }

  private mountActive(): void {
    if (!this.body) return;
    if (this.activeGame === "doudizhu") this.ui().mount(this.body);
    else this.billiards().mount(this.body);
  }

  private paintTabs(): void {
    if (!this.tabs) return;
    for (const kind of ["doudizhu", "billiards"] as const) {
      const on = kind === this.activeGame;
      this.tabs[kind].classList.toggle("on", on);
      this.tabs[kind].setAttribute("aria-selected", on ? "true" : "false");
    }
  }

  /** 聊天流里那条邀请卡（旧版客户端看到的仍是同一条 text）：按 `kind` 分给两套面板画。 */
  inviteCard(invite: GameInvite, fromName: string, mine: boolean): HTMLElement {
    if (invite.kind === "billiards") return this.billiards().inviteCard(invite, fromName, mine);
    return this.ui().inviteCard(invite, fromName, mine);
  }

  /** 聊天流里的游戏卡：邀请卡 + 中八成绩卡；斗地主成绩仍然只是文字（#946）。 */
  chatCard(fields: GameEntryFields, fromName: string, mine: boolean): HTMLElement | null {
    if (fields.game) return this.inviteCard(fields.game, fromName, mine);
    if (fields.gameResult?.kind === "billiards") return buildBilliardsResultCard(fields.gameResult);
    return null;
  }
}
