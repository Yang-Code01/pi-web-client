import { tr } from "../i18n/index.ts";
import { GAME_ENTRY_OPEN } from "./game-entry.ts";
export { GAME_ENTRY_OPEN } from "./game-entry.ts";
import { GamePanel } from "./game-panel.ts";
import { BilliardsPanel } from "./billiards-panel.ts";
import { FpsPanel } from "./fps-panel.ts";
import { Tk27Panel } from "./tk27-panel.ts";
import { readFlag, writeFlag } from "./flags.ts";
import type { GameInvite } from "./game-panel.ts";
import { isBilliardsInvite, type BilliardsInvite } from "./billiards-shared.ts";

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
  /** 邀请卡（邀请人用 `kind:"text"` 发，旧版照常显示 text）；中八带 `kind:"billiards"`。 */
  game?: GameInvite | BilliardsInvite;
  /** 房主投过来的成绩（本机拿它在自己这台落盘）。 */
  gameResult?:
    | {
        tableId: string;
        roundId: string;
        delta: number;
        at?: number;
        multiplier?: number;
        landlordWin?: boolean;
        seat?: number;
      }
    | {
        kind: "billiards";
        [key: string]: unknown;
      };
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

/** 解锁开关自己管：口令页只看这一个 localStorage 位（D509）；入口关闭时一律算未解锁。 */
function gameUnlocked(): boolean {
  return GAME_ENTRY_OPEN && readFlag("peer.gameUnlocked");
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

type GameTab = "ddz" | "billiards" | "fps" | "tk27";

export class GamePage {
  private readonly host: GamePageHost;
  private panel: GamePanel | null = null;
  private billiardsPanel: BilliardsPanel | null = null;
  private fpsPanel: FpsPanel | null = null;
  private tk27Panel: Tk27Panel | null = null;
  private shell: HTMLElement | null = null;
  private tabBody: HTMLElement | null = null;
  private tabs: HTMLButtonElement[] = [];
  private tab: GameTab = "ddz";
  private on = false;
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
      openGame: () => this.openTab("ddz"),
    });
    return this.panel;
  }

  private billiards(): BilliardsPanel {
    this.billiardsPanel ??= new BilliardsPanel({
      contacts: () => this.host.contacts(),
      groups: () => this.host.groups(),
      nameOf: (id) => this.host.nameOf(id),
      toast: (msg) => this.host.toast(msg),
      openGame: () => this.openTab("billiards"),
    });
    return this.billiardsPanel;
  }

  private fps(): FpsPanel {
    this.fpsPanel ??= new FpsPanel();
    return this.fpsPanel;
  }

  private tk27(): Tk27Panel {
    this.tk27Panel ??= new Tk27Panel((msg) => this.host.toast(msg));
    return this.tk27Panel;
  }

  private openTab(tab: GameTab): void {
    if (!GAME_ENTRY_OPEN) return;
    this.tab = tab;
    this.paintTabs();
    this.host.goGame();
    if (this.on) this.host.renderAll();
  }

  private buildShell(): void {
    const shell = document.createElement("div");
    shell.className = "peer-games";
    const bar = document.createElement("div");
    bar.className = "peer-games-tabs";
    bar.setAttribute("role", "tablist");
    const mk = (tab: GameTab, label: string): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "peer-games-tab";
      b.dataset.gtab = tab;
      b.textContent = label;
      b.setAttribute("role", "tab");
      b.addEventListener("click", () => {
        if (this.tab === tab) return;
        this.tab = tab;
        this.paintTabs();
        if (this.on) this.host.renderAll();
      });
      bar.append(b);
      return b;
    };
    this.tabs = [
      mk("ddz", tr("斗地主")),
      mk("billiards", tr("中八 3D")),
      mk("fps", tr("铁幕黄昏")),
      mk("tk27", "MiniCod"),
    ];
    const body = document.createElement("div");
    body.className = "peer-games-body";
    shell.append(bar, body);
    this.shell = shell;
    this.tabBody = body;
    this.paintTabs();
  }

  private paintTabs(): void {
    for (const b of this.tabs) {
      const on = b.dataset.gtab === this.tab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    }
  }

  /** 「我 → 更新公告」2 秒内连点 5 次：解锁游戏页，已经解锁就直接进。入口关闭时完全无反应。 */
  secretTap(): void {
    if (!GAME_ENTRY_OPEN) return;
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
    const on = GAME_ENTRY_OPEN && page === "game";
    this.on = on;
    this.ui().setActive(on && this.tab === "ddz");
    this.billiards().setActive(on && this.tab === "billiards");
    this.fps().setActive(on && this.tab === "fps");
    this.tk27().setActive(on && this.tab === "tk27");
    if (on) {
      if (!this.shell) this.buildShell();
      if (mainEl.firstElementChild !== this.shell) mainEl.replaceChildren(this.shell!);
      if (this.tab === "ddz") this.ui().mount(this.tabBody!);
      else if (this.tab === "billiards") this.billiards().mount(this.tabBody!);
      else if (this.tab === "fps") this.fps().mount(this.tabBody!);
      else this.tk27().mount(this.tabBody!);
    }
    return on;
  }

  /** 聊天流里那条邀请卡（旧版客户端看到的仍是同一条 text）。 */
  inviteCard(invite: GameInvite | BilliardsInvite, fromName: string, mine: boolean): HTMLElement {
    if (isBilliardsInvite(invite)) return this.billiards().inviteCard(invite, fromName, mine);
    return this.ui().inviteCard(invite, fromName, mine);
  }
}
