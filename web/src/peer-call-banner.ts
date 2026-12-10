import { h } from "./peer/dom.ts";
import { ringStart, ringStop } from "./peer/ringtone.ts";
import { tr } from "./i18n/index.ts";
import { GET, POST } from "./peer/call-http.ts";

interface RingMsg {
  event?: string;
  callId: string;
  title?: string;
  mode?: "direct" | "group";
  from: { nodeId: string; nickname: string };
}

export interface CallBannerHost {
  toast(text: string): void;
  peerSheetOpen(): boolean;
  openPeer(): void;
}

/** 主页面上的来电横幅（#972）：面板没开时响铃，接听后把内网通面板打开。 */
export class PeerCallBanner {
  private node: HTMLElement | null = null;
  private timer = 0;
  private poll = 0;
  private callId = "";
  private readonly host: CallBannerHost;

  constructor(host: CallBannerHost) {
    this.host = host;
    // 刷新时 push 可能已经发过：补查一次当前响铃，避免页面永远不知道有来电。
    void this.sync();
  }

  private async sync(): Promise<void> {
    if (this.host.peerSheetOpen() || this.callId) return;
    try {
      const data = await GET<{ calls?: RingMsg[] }>("/api/peer/call/ringing");
      if (this.callId) return;
      const m = data.calls?.[0];
      if (m?.callId && m.from) this.ring(m);
    } catch {
      /* peer 没起来：等 push */
    }
  }

  handle(msg: unknown): void {
    const m = msg as { type?: string } & RingMsg;
    if (m?.type !== "peer.call" || !m.callId) return;
    if (m.event === "dnd") {
      // 勿扰：peer 已经替本机回绝，这里只留一条静默通知，不响铃、也不提供接听。
      this.host.toast(tr("勿扰模式：{p1} 来电未响铃", { p1: m.title ?? m.from.nickname }));
      return;
    }
    if (m.event !== "ring") {
      if (m.callId === this.callId) this.hide();
      return;
    }
    if (this.host.peerSheetOpen()) return;
    this.ring(m);
  }

  panelOpened(): void {
    if (this.callId) this.hide();
  }

  private ring(m: RingMsg): void {
    if (!m.from || typeof m.from.nickname !== "string") return;
    this.hide();
    this.callId = m.callId;
    ringStart();
    this.timer = window.setTimeout(() => this.hide(), 30_000);
    this.poll = window.setInterval(() => void this.stillRinging(m.callId), 1500);
    const card = h("div", "peer-call-ring");
    const av = h("div", "pcr-av", m.from.nickname.slice(0, 1) || "?");
    const text = h("div", "pcr-text");
    const name = m.title ?? m.from.nickname;
    text.append(
      h("div", "pcr-name", name),
      h("div", "pcr-sub", m.mode === "group" ? tr("群语音通话") : tr("语音通话")),
    );
    const acts = h("div", "pcr-acts");
    const no = h("button", "pcr-btn no", tr("拒绝"));
    no.type = "button";
    no.addEventListener("click", () => void this.decline(m.callId));
    const yes = h("button", "pcr-btn yes", tr("接听"));
    yes.type = "button";
    yes.addEventListener("click", () => void this.accept(m.callId));
    acts.append(no, yes);
    card.append(av, text, acts);
    document.body.append(card);
    this.node = card;
  }

  private async accept(callId: string): Promise<void> {
    try {
      await POST("/api/peer/call/accept", { callId });
      this.hide();
      this.host.openPeer();
    } catch (err) {
      const e = err as { message: string; status?: number };
      this.host.toast(e.status === 404 ? tr("通话已在另一标签接听") : e.message);
    }
  }

  private async decline(callId: string): Promise<void> {
    try {
      await POST("/api/peer/call/decline", { callId, reason: "declined" });
    } catch (err) {
      this.host.toast((err as Error).message);
    }
    this.hide();
  }

  private async stillRinging(callId: string): Promise<void> {
    try {
      const data = await GET<{ calls?: { callId?: string }[] }>("/api/peer/call/ringing");
      // 桥拿不到 peer 时会回 error 对象；没有数组就保留横幅，等 30 秒兜底。
      if (!Array.isArray(data.calls)) return;
      if (callId === this.callId && !data.calls.some((c) => c.callId === callId)) this.hide();
    } catch {
      /* 断网时保留横幅，等 30 秒兜底 */
    }
  }

  private hide(): void {
    window.clearTimeout(this.timer);
    this.timer = 0;
    window.clearInterval(this.poll);
    this.poll = 0;
    this.callId = "";
    ringStop();
    this.node?.remove();
    this.node = null;
  }
}
