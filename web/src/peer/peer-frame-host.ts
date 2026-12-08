import { tr } from "../i18n/index.ts";
import { PeerCallBar } from "./peer-call-bar.ts";

/**
 * 内网通那扇 iframe 的「保活」宿主（#971）。
 *
 * 平时关闭面板仍然销毁 iframe，和以前一样；通话进行中（子页报 `active: true`）关闭面板只把
 * 整张弹层藏起来，iframe 不动 —— 子页的 `document`、滚动位置、正在跑的 WebRTC 都留着。
 *
 * 为什么不是把 iframe 挪进另一个容器：Chrome 在 iframe 换父节点时会重建文档。#971 实测
 * 关闭瞬间会重新请求 `/peer` 与全部 `/api/peer/*`，等于没保住。所以这里只发「不可见」，
 * 由 App 把弹层 `display:none` 掉。
 *
 * 父页与子页只走受限的 postMessage：
 *   子页 → 父页：`{ type: "peer-call-state", active, muted, sharing, participants, durationSec, title }`
 *   父页 → 子页：`{ type: "peer-call-cmd", cmd: "toggle-mute" | "hangup" | "show" | "visible", visible? }`
 * 来源（`ev.source`）或 origin 不匹配的消息一律忽略。
 */

export interface PeerCallState {
  active: boolean;
  muted: boolean;
  sharing: boolean;
  participants: number;
  durationSec: number;
  title: string;
}

export type PeerCallCommand = "toggle-mute" | "hangup" | "show";

const EMPTY_STATE: PeerCallState = {
  active: false,
  muted: false,
  sharing: false,
  participants: 0,
  durationSec: 0,
  title: "",
};

function bool(v: unknown): boolean {
  return v === true;
}

function count(v: unknown, max: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n))) : 0;
}

function safeState(data: Record<string, unknown>): PeerCallState {
  return {
    active: bool(data.active),
    muted: bool(data.muted),
    sharing: bool(data.sharing),
    participants: count(data.participants, 50),
    durationSec: count(data.durationSec, 24 * 60 * 60),
    title: typeof data.title === "string" ? data.title.slice(0, 120) : "",
  };
}

export class PeerFrameHost {
  readonly el: HTMLIFrameElement;
  private state: PeerCallState = { ...EMPTY_STATE };
  private keepAlive = false;
  private dead = false;
  private parked = false;
  private mounted = false;
  private readonly src: string;
  private started = false;
  private onStateCb: ((state: PeerCallState) => void) | null = null;
  private onIdleCb: (() => void) | null = null;
  private bar: PeerCallBar | null = null;
  private readonly openPanel: (() => void) | null;
  private readonly onMessage = (ev: MessageEvent): void => {
    if (this.dead) return;
    if (ev.origin !== window.location.origin) return;
    if (ev.source !== this.el.contentWindow) return;
    const data = ev.data as Record<string, unknown> | null;
    if (data?.type !== "peer-call-state") return;
    this.state = safeState(data);
    this.onStateCb?.(this.state);
    if (this.parked) this.bar?.sync(this, this.state, true);
    if (!this.active && !this.mounted) this.onIdleCb?.();
  };
  private readonly onLoad = (): void => {
    if (this.dead) return;
    // 初次加载、或从隐藏状态挂回来时，把「可见」告诉子页；子页据此恢复轮询。
    this.post({ type: "peer-call-cmd", cmd: "visible", visible: !this.parked });
    this.post({ type: "peer-call-cmd", cmd: "show" });
  };

  constructor(src: string, title = tr("内网通"), openPanel?: () => void) {
    this.el = document.createElement("iframe");
    this.openPanel = openPanel ?? null;
    this.el.className = "peer-frame";
    this.el.title = title;
    // 通话要用的权限在第一次导航前就写进 allowlist；之后再改会重建文档。
    this.el.allow = "fullscreen; microphone; display-capture";
    this.src = src;
    this.el.addEventListener("load", this.onLoad);
    window.addEventListener("message", this.onMessage);
  }

  /** 挂进当前面板；已经加载过的子页会立刻收到 `visible: true`。 */
  mount(parent: HTMLElement): void {
    if (this.dead) return;
    this.parked = false;
    this.mounted = true;
    this.el.removeAttribute("inert");
    parent.append(this.el);
    // 第一次挂进面板时才导航：先塞进隐藏容器再搬过来会让浏览器把文档重载一遍。
    if (!this.started) {
      this.started = true;
      this.el.src = this.src;
    }
    this.post({ type: "peer-call-cmd", cmd: "visible", visible: true });
    this.post({ type: "peer-call-cmd", cmd: "show" });
  }

  /**
   * 面板关闭时调用。通话中返回 `true`（由 App 把弹层藏起来），否则返回 `false`，调用方销毁。
   */
  park(): boolean {
    if (this.dead) return false;
    if (!this.active) return false;
    this.parked = true;
    this.mounted = false;
    this.post({ type: "peer-call-cmd", cmd: "visible", visible: false });
    this.el.setAttribute("inert", "");
    if (this.openPanel) {
      this.bar ??= new PeerCallBar(this.openPanel);
      this.bar.sync(this, this.state, true);
    }
    return true;
  }

  /** 重新挂回面板：清掉隐藏态，并告诉子页恢复轮询。 */
  show(): void {
    if (this.dead) return;
    this.parked = false;
    this.mounted = true;
    this.el.removeAttribute("inert");
    this.post({ type: "peer-call-cmd", cmd: "visible", visible: true });
    this.post({ type: "peer-call-cmd", cmd: "show" });
    this.bar?.hide();
  }

  /** 通话还没上报 `active` 就已知要保活时用（例如点击「接听」的瞬间）。 */
  setKeepAlive(on: boolean): void {
    this.keepAlive = on;
  }

  get active(): boolean {
    return this.state.active || this.keepAlive;
  }

  get callState(): PeerCallState {
    return this.state;
  }

  get alive(): boolean {
    return !this.dead;
  }

  get isMounted(): boolean {
    return this.mounted && !this.dead;
  }

  onState(cb: ((state: PeerCallState) => void) | null): void {
    this.onStateCb = cb;
  }

  /** 保活期间通话自己结束：App 用它把已经藏起来的弹层真正销毁。 */
  onIdle(cb: (() => void) | null): void {
    this.onIdleCb = cb;
  }

  /** 父页 → 子页。子页没加载完时 postMessage 会静默丢失，调用方不必当失败。 */
  send(cmd: PeerCallCommand | "visible", visible?: boolean): void {
    this.post({ type: "peer-call-cmd", cmd, visible });
  }

  private post(msg: Record<string, unknown>): void {
    try {
      this.el.contentWindow?.postMessage(msg, window.location.origin);
    } catch {
      /* 子页已经导航走 / 还没建好 contentWindow：下一次 load 会补一遍 */
    }
  }

  destroy(): void {
    if (this.dead) return;
    this.dead = true;
    window.removeEventListener("message", this.onMessage);
    this.el.removeEventListener("load", this.onLoad);
    this.el.remove();
    this.bar?.hide();
    this.onStateCb = null;
    this.onIdleCb = null;
  }
}
