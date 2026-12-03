import { tr } from "../i18n/index.ts";
import { claimPeerNotify, peerNotifyTitle, showPeerNotification, watchPeerRead } from "./peer-notify.ts";

/**
 * 顶栏「🌐 内网通」那颗按钮上的未读件数，以及新消息的系统通知（D300 起文件也算未读）。
 *
 * 为什么主页面还要自己轮询一次 `/api/peer/threads`：内网通页面是弹层里的 iframe，关掉就没人
 * 看着；而未读是**服务端**算的（`threads.json` 里的水位），谁看都一样。主页面自己问一次、画在
 * 按钮上，点开弹层照旧由内网通页面打水位把它清掉 —— 两边都不需要额外记状态。
 *
 * 12 秒一轮：比内网通页面自己的 4 秒慢，但这里只为一个数字，不值得更密。但「看完关掉弹层」不能
 * 干等这一轮：内网通页面打完水位会 `postMessage` 一条 `peer-read`（`peer-notify.ts`），收到就
 * 当场重取 —— 否则徽标会把旧数字多挂 12 秒。
 */

/** 主页面那几件只有它知道的事（照 PLAN-app-split §3 的 XxxHost，模块不反过来 import `app.ts`）。 */
export interface PeerWatchHost {
  /** 顶栏那颗按钮：`paintChrome()` 会重建它，所以每次现取，不缓存。 */
  button: () => HTMLElement | null;
  /** 挂在按钮右上角的未读徽标（同上，重建后是同一个节点被摘下来重挂）。 */
  badge: () => HTMLElement | null;
  /** 内网通弹层开着、页面也在前面 = 他正看着，不弹系统通知。 */
  looking: () => boolean;
  /** 点通知 = 打开内网通弹层。 */
  openSheet: () => void;
}

interface LastMsg {
  id?: string;
  at?: number;
  text?: string;
  from?: { nodeId?: string };
  file?: { name?: string };
}

interface Thread {
  nodeId?: string;
  nickname?: string;
  unread?: number;
  muted?: boolean;
  urgent?: boolean;
  mention?: boolean;
  last?: LastMsg;
}

interface View {
  status?: { nodeId?: string; config?: { dnd?: boolean } };
}

export class PeerWatch {
  private unread = 0;
  /** 最近一次处理过的最新消息 id：只用来判断「又来了新的」。 */
  private seen = "";
  /** 第一轮只记账不弹提示（否则一打开就把全部历史推一遍）。 */
  private primed = false;
  private timer = 0;
  private soon = 0;
  /** 第几轮刷新。响应会乱序（「已读」喊话那一轮可能追在 12 秒那一轮后面）：只认最新发起的那一轮。 */
  private seq = 0;
  private readonly host: PeerWatchHost;

  constructor(host: PeerWatchHost) {
    this.host = host;
  }

  start(): void {
    if (this.timer) return;
    this.timer = window.setInterval(() => void this.refresh(), 12_000);
    window.setTimeout(() => void this.refresh(), 2_500);
    watchPeerRead(() => this.refreshSoon());
  }

  /** 连着几条已读 / 连点几下也只要一次重取。 */
  private refreshSoon(): void {
    if (this.soon) return;
    this.soon = window.setTimeout(() => {
      this.soon = 0;
      void this.refresh();
    }, 120);
  }

  /** 按钮被重建（切语言 / 换窄宽）后把上一次的数字重画回去 —— 不重新问服务端。 */
  paint(): void {
    const n = this.unread;
    const badge = this.host.badge();
    if (badge) {
      badge.hidden = n <= 0;
      badge.textContent = n > 99 ? "99+" : String(n);
    }
    const btn = this.host.button();
    if (!btn) return;
    btn.title =
      n > 0 ? tr("内网通：{p1} 条未读", { p1: String(n) }) : tr("内网通：发现同一内网里的人，直接对话、传文件");
  }

  /** `localStorage["peer.notify"]`：内网通设置页那颗「桌面通知」，两边共用一份开关。 */
  private notifyOn(): boolean {
    try {
      return window.localStorage.getItem("peer.notify") !== "0";
    } catch {
      return true;
    }
  }

  /** 点按钮是一次用户手势：只在「还没决定过」的时候问一次权限。 */
  askPermission(): void {
    if (!("Notification" in window)) return;
    if (String(Notification.permission) !== "default") return;
    if (!this.notifyOn()) return;
    void Notification.requestPermission().catch(() => undefined);
  }

  private async refresh(): Promise<void> {
    const mine = ++this.seq;
    const both = await this.load();
    // 有更晚发起的一轮（或这一轮自己失败）：这份快照已经过期，**连 `seen` 也不许回写**。
    // 否则旧快照会把 `seen` 退到旧 id、旧消息被当成新的重弹一次，下一轮 12 秒又把新消息再弹一次
    // （评审 ③）。乱序只在「后来又发起过一轮」时才有害，所以比一个序号就够。
    if (!both || mine !== this.seq) return;
    this.paintUnread(both.threads);
    await this.notifyNewest(both.threads, both.view);
  }

  private async load(): Promise<{ view: View | null; threads: Thread[] } | null> {
    try {
      const [a, b] = await Promise.all([fetch("/api/peer"), fetch("/api/peer/threads")]);
      if (!a.ok || !b.ok) return null;
      // 旧桥 / 被裁剪的响应可能回 `null`：类型断言不会替我们挡，`data.threads` 会当场抛，
      // 而调用点是不带 catch 的 `void this.refresh()` —— 那一轮徽标与通知就白白跳过了。
      const view = (await a.json()) as View | null;
      const data = (await b.json()) as { threads?: Thread[] } | null;
      return { view, threads: Array.isArray(data?.threads) ? data.threads : [] };
    } catch {
      return null;
    }
  }

  private paintUnread(threads: Thread[]): void {
    this.unread = threads.reduce((n, t) => n + (Number(t.unread) || 0), 0);
    this.paint();
  }

  private async notifyNewest(threads: Thread[], view: View | null): Promise<void> {
    const newest = PeerWatch.newest(threads);
    const last = newest?.last;
    if (!newest || !last) return;
    const id = String(last.id ?? "");
    const fresh = Boolean(id) && id !== this.seen;
    this.seen = id;
    if (!this.primed) {
      this.primed = true;
      return;
    }
    if (!fresh || this.silent(last, newest, view)) return;
    if (!("Notification" in window) || String(Notification.permission) !== "granted") return;
    // 桥上的认领点说了算：另一个 origin / 另一个页面已经弹过，这条就静默（D499）。
    const threadId = String(newest.nodeId ?? "");
    if (!(await claimPeerNotify(threadId))) return;
    showPeerNotification({
      thread: threadId,
      title: peerNotifyTitle(String(newest.nickname ?? ""), Number(newest.unread) || 0),
      body: PeerWatch.preview(last),
      onClick: () => this.host.openSheet(),
    });
  }

  /** 最新的一条（按 `last.at`）。 */
  private static newest(threads: Thread[]): Thread | null {
    let best: Thread | null = null;
    for (const t of threads) {
      const last = t.last;
      if (!last) continue;
      if (!best || (Number(last.at) || 0) > (Number(best.last?.at) || 0)) best = t;
    }
    return best;
  }

  /** 各种「这条不该弹」的理由：自己发的、静音且不紧急、免打扰、正看着弹层、开关关着。 */
  private silent(last: LastMsg, thread: Thread, view: View | null): boolean {
    if (String(last.from?.nodeId ?? "") === String(view?.status?.nodeId ?? "")) return true;
    if (view?.status?.config?.dnd === true) return true;
    if (thread.muted === true && !thread.urgent && !thread.mention) return true;
    if (this.host.looking()) return true;
    return !this.notifyOn();
  }

  private static preview(last: LastMsg): string {
    if (last.text) return String(last.text).replace(/\s+/g, " ").slice(0, 120);
    if (last.file?.name) return tr("[文件] {p1}", { p1: String(last.file.name) });
    return tr("发来一条新消息");
  }
}
