import { h } from "./peer/dom.ts";
import { ringStart, ringStop } from "./peer/ringtone.ts";
import { tr } from "./i18n/index.ts";

interface RingMsg {
  event?: string;
  callId: string;
  title?: string;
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
  }

  handle(msg: unknown): void {
    const m = msg as { type?: string } & RingMsg;
    if (m?.type !== "peer.call" || !m.callId) return;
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
    text.append(h("div", "pcr-name", m.from.nickname), h("div", "pcr-sub", tr("语音通话")));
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
      await this.post("/api/peer/call/accept", { callId });
      this.hide();
      this.host.openPeer();
    } catch (err) {
      this.host.toast((err as Error).message);
    }
  }

  private async decline(callId: string): Promise<void> {
    try {
      await this.post("/api/peer/call/decline", { callId, reason: "declined" });
    } catch (err) {
      this.host.toast((err as Error).message);
    }
    this.hide();
  }

  private async stillRinging(callId: string): Promise<void> {
    try {
      const res = await fetch("/api/peer/call/ringing", { headers: { accept: "application/json" } });
      const data = (await res.json()) as { calls?: { callId?: string }[] };
      if (callId === this.callId && !data.calls?.some((c) => c.callId === callId)) this.hide();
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

  private async post(url: string, body: unknown): Promise<void> {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  }
}
