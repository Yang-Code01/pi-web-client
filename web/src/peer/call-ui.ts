import { h, iconBtn } from "./dom.ts";
import { ringStart, ringStop } from "./ringtone.ts";
import { tr } from "../i18n/index.ts";

interface CallEvent {
  type: string;
  data?: { sdp?: string; candidate?: RTCIceCandidateInit; muted?: boolean; state?: string };
}

interface CallPeer {
  nodeId: string;
  nickname: string;
}

interface CallCreds {
  callId: string;
  token: string;
  nodeId: string;
  signalUrl: string;
  peer: CallPeer;
  title?: string;
  role?: "host" | "guest";
  startedAt?: number;
  muted?: boolean;
}

interface RingingCall {
  callId: string;
  title: string;
  at: number;
  from: CallPeer;
}

export interface CallUiHost {
  myId(): string;
  toast(text: string): void;
  /** 通话结束后刷新消息流，让历史卡片出现。 */
  refresh(): void;
  /** 是否安全上下文；不是就只提示、不建连接。 */
  canCall(): boolean;
  /** 来电从主页面接起时，面板里还没有选中会话；接听后要把它打开。 */
  openThread?(peer: CallPeer): void;
}

const POST = async <T>(url: string, body?: unknown): Promise<T> => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
};

const GET = async <T>(url: string): Promise<T> => {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
};

/** 1:1 语音通话的最小页面：来电卡、工作台、麦克风与 WebRTC 收发。 */
export class CallUi {
  private layer: HTMLElement | null = null;
  private incoming: HTMLElement | null = null;
  private ring: RingingCall | null = null;
  private active: CallCreds | null = null;
  private role: "caller" | "callee" | null = null;
  private pc: RTCPeerConnection | null = null;
  private mic: MediaStream | null = null;
  private micTrack: MediaStreamTrack | null = null;
  private remoteAudio: HTMLAudioElement | null = null;
  private since = 0;
  private polling = false;
  private muted = false;
  private connectedAt = 0;
  private timer = 0;
  private ended = false;
  private visible = true;
  private ownerWarned = false;
  private readonly tabId: string;
  private readonly channel: BroadcastChannel | null = null;

  private readonly host: CallUiHost;

  constructor(host: CallUiHost) {
    this.host = host;
    this.tabId = tabId();
    try {
      this.channel = new BroadcastChannel("pi-peer-call");
      this.channel.onmessage = (ev: MessageEvent) => {
        const data = ev.data as { type?: string; callId?: string; tab?: string } | null;
        if (data?.type !== "claimed" || data.tab === this.tabId || this.ring?.callId !== data.callId) return;
        this.dropRing();
        this.host.toast(tr("通话已在另一标签接听"));
      };
    } catch {
      /* 老浏览器没有 BroadcastChannel：只靠服务端先到先得 */
    }
  }

  /** 每 2 秒由页面轮询调用：没在通话时看来电与已接听状态。 */
  async tick(): Promise<void> {
    if (!this.visible || this.active || this.ring) return;
    try {
      const [ringing, state] = await Promise.all([
        GET<{ calls: RingingCall[] }>("/api/peer/call/ringing"),
        GET<{ call: CallCreds | null }>("/api/peer/call/state"),
      ]);
      if (state.call) {
        const call = state.call;
        if (this.ownedByOther(call.callId)) {
          if (!this.ownerWarned) {
            this.ownerWarned = true;
            this.host.toast(tr("通话已在另一标签接听"));
          }
          return;
        }
        if (!this.claim(call.callId)) {
          if (!this.ownerWarned) {
            this.ownerWarned = true;
            this.host.toast(tr("通话已在另一标签接听"));
          }
          return;
        }
        await this.join(call, call.role === "host" ? "caller" : "callee", true);
        return;
      }
      if (ringing.calls[0]) this.showIncoming(ringing.calls[0]);
    } catch {
      /* peer 重启中：下一轮再看 */
    }
  }

  /** 标题栏按钮：发起 1:1 通话。 */
  async start(peer: CallPeer): Promise<void> {
    if (!this.host.canCall()) return this.host.toast(tr("通话需要在本机页面上打开"));
    if (this.active) return this.host.toast(tr("已经在通话中"));
    try {
      const creds = await POST<CallCreds>("/api/peer/call/start", { peer: peer.nodeId, title: peer.nickname });
      if (!this.claim(creds.callId)) return this.host.toast(tr("通话已在另一标签接听"));
      await this.join(creds, "caller");
    } catch (err) {
      this.host.toast((err as Error).message);
    }
  }

  /** 父窗口菜单 / 浮条发来的命令（#974 会用到）。 */
  command(cmd: { cmd?: string; action?: string; visible?: boolean }): void {
    if (cmd.cmd === "visible") {
      this.visible = cmd.visible !== false;
      if (this.visible) void this.tick();
      return;
    }
    if (cmd.cmd === "toggle-mute" || cmd.action === "mute") this.toggleMute();
    if (cmd.cmd === "hangup" || cmd.action === "hangup") void this.hangup();
  }

  private showIncoming(call: RingingCall): void {
    this.ring = call;
    ringStart();
    const card = h("div", "call-ring");
    const av = h("div", "call-ring-av", call.from.nickname.slice(0, 1));
    const text = h("div", "call-ring-text");
    text.append(h("div", "call-ring-name", call.from.nickname), h("div", "call-ring-sub", tr("语音通话")));
    const acts = h("div", "call-ring-acts");
    const no = h("button", "call-round no", tr("拒绝"));
    no.type = "button";
    no.addEventListener("click", () => void this.decline(call.callId));
    const yes = h("button", "call-round yes", tr("接听"));
    yes.type = "button";
    yes.addEventListener("click", () => void this.accept(call.callId));
    acts.append(no, yes);
    card.append(av, text, acts);
    this.incoming = card;
    document.body.append(card);
  }

  private async accept(callId: string): Promise<void> {
    this.dropRing();
    try {
      const creds = await POST<CallCreds>("/api/peer/call/accept", { callId });
      if (!this.claim(creds.callId)) return this.host.toast(tr("通话已在另一标签接听"));
      this.channel?.postMessage({ type: "claimed", callId, tab: this.tabId });
      await this.join(creds, "callee");
    } catch (err) {
      const msg = (err as Error).message;
      this.host.toast(msg === "没有这个来电" ? tr("通话已在另一标签接听") : msg);
    }
  }

  private async decline(callId: string): Promise<void> {
    this.dropRing();
    try {
      await POST("/api/peer/call/decline", { callId, reason: "declined" });
    } catch (err) {
      this.host.toast((err as Error).message);
    }
  }

  private async join(creds: CallCreds, role: "caller" | "callee", rejoin = false): Promise<void> {
    if (this.active) return;
    this.active = creds;
    this.role = role;
    this.ended = false;
    this.muted = creds.muted === true;
    this.connectedAt = creds.startedAt ?? 0;
    this.since = 0;
    this.paint(creds.peer, role === "callee" ? tr("接听中…") : tr("正在接通…"));
    if (role === "callee") this.host.openThread?.(creds.peer);
    try {
      if (!this.mic) {
        this.mic = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.micTrack = this.mic.getAudioTracks()[0] ?? null;
      }
      this.buildPc();
      if (role === "caller") await this.sendOffer();
      if (rejoin && role === "callee") await this.postRejoin(creds.callId);
      void this.pollEvents();
    } catch (err) {
      this.host.toast((err as Error).message);
      await this.hangup();
    }
  }

  /** 重新建一条 PeerConnection（刷新重连用）；麦克风轨道留着不打断。 */
  private buildPc(): void {
    const old = this.pc;
    this.pc = null;
    old?.close();
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    pc.onicecandidate = (ev) => {
      if (ev.candidate) void this.post("ice", { candidate: ev.candidate.toJSON?.() ?? ev.candidate });
    };
    pc.ontrack = (ev) => this.attachAudio(ev.track);
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.connectionState === "connected") this.connected();
      if (pc.connectionState === "failed" || pc.connectionState === "closed") this.finish(tr("连接中断"));
    };
    const audio = pc.addTransceiver("audio", { direction: "sendrecv" });
    pc.addTransceiver("video", { direction: "sendrecv" });
    pc.addTransceiver("audio", { direction: "sendrecv" });
    if (this.micTrack) void audio.sender.replaceTrack(this.micTrack);
    this.paintMedia();
  }

  private async sendOffer(): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.post("offer", { sdp: offer.sdp });
  }

  private async postRejoin(callId: string): Promise<void> {
    await POST("/api/peer/call/rejoin", { callId }).catch(() => undefined);
  }

  private post(kind: string, data: Record<string, unknown>): Promise<unknown> {
    const c = this.active;
    if (!c) return Promise.resolve();
    return POST("/api/peer/call/rtc", { callId: c.callId, token: c.token, nodeId: c.nodeId, kind, ...data });
  }

  private async pollEvents(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    while (this.active && !this.ended) {
      const c = this.active;
      try {
        const res = await GET<{ events: CallEvent[]; next: number }>(
          `/api/peer/call/events?callId=${encodeURIComponent(c.callId)}&token=${encodeURIComponent(c.token)}&nodeId=${encodeURIComponent(c.nodeId)}&since=${this.since}`,
        );
        this.since = res.next;
        for (const ev of res.events) await this.handle(ev);
      } catch {
        await new Promise((r) => setTimeout(r, 900));
      }
    }
    this.polling = false;
  }

  private async handle(ev: CallEvent): Promise<void> {
    if (!this.pc) return;
    if (ev.type === "rejoin") {
      this.buildPc();
      if (this.role === "caller") await this.sendOffer();
      return;
    }
    if (ev.type === "offer") return this.takeOffer(ev);
    if (ev.type === "answer" && this.role === "caller") return this.takeAnswer(ev);
    if (ev.type === "ice" && ev.data?.candidate) return this.takeIce(ev.data.candidate);
    if (ev.type === "accepted") {
      this.paint(this.active?.peer ?? { nodeId: "", nickname: "" }, tr("正在接通…"));
      return;
    }
    if (ev.type === "ended") this.remoteEnded(ev);
  }

  private remoteEnded(ev: CallEvent): void {
    const state = ev.data?.state;
    const text =
      state === "dnd"
        ? tr("对方勿扰")
        : state === "busy"
          ? tr("对方正在通话中")
          : state === "declined" || state === "missed"
            ? tr("对方未接听")
            : tr("通话已结束");
    this.finish(text);
  }

  private async takeOffer(ev: CallEvent): Promise<void> {
    if (this.pc?.currentRemoteDescription) this.buildPc();
    const pc = this.pc;
    const sdp = ev.data?.sdp;
    if (!pc || !sdp) return;
    await pc.setRemoteDescription({ type: "offer", sdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.attachReceiverAudio();
    await this.post("answer", { sdp: answer.sdp });
  }

  private async takeAnswer(ev: CallEvent): Promise<void> {
    const pc = this.pc;
    const sdp = ev.data?.sdp;
    if (!pc || !sdp) return;
    await pc.setRemoteDescription({ type: "answer", sdp });
    this.attachReceiverAudio();
  }

  private async takeIce(candidate: RTCIceCandidateInit): Promise<void> {
    await this.pc?.addIceCandidate(candidate).catch(() => undefined);
  }

  private attachAudio(track: MediaStreamTrack): void {
    if (track.kind !== "audio") return;
    if (!this.remoteAudio) {
      const audio = h("audio", "call-audio");
      audio.autoplay = true;
      document.body.append(audio);
      this.remoteAudio = audio;
    }
    this.remoteAudio.srcObject = new MediaStream([track]);
    this.connected();
  }

  private attachReceiverAudio(): void {
    for (const receiver of this.pc?.getReceivers() ?? []) {
      if (receiver.track?.kind === "audio") this.attachAudio(receiver.track);
    }
  }

  private connected(): void {
    if (!this.connectedAt) this.connectedAt = Date.now();
    this.paint(this.active?.peer ?? { nodeId: "", nickname: "" }, tr("通话中"));
    if (!this.timer) this.timer = window.setInterval(() => this.paintClock(), 1000);
    this.paintClock();
    this.notify();
  }

  private paintClock(): void {
    this.notify();
    const node = this.layer?.querySelector<HTMLElement>(".call-clock");
    if (!node) return;
    const sec = this.connectedAt ? Math.floor((Date.now() - this.connectedAt) / 1000) : 0;
    node.textContent = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
  }

  private paint(peer: CallPeer, status: string): void {
    this.incoming?.remove();
    this.incoming = null;
    this.notify();
    if (!this.layer) {
      this.layer = h("div", "call-layer");
      document.body.append(this.layer);
    }
    const box = h("div", "call-surface");
    const av = h("div", "call-av", peer.nickname.slice(0, 1));
    const nm = h("div", "call-name", peer.nickname);
    const st = h("div", "call-status", status);
    const clock = h("div", "call-clock", "00:00");
    const acts = h("div", "call-acts");
    const mute = iconBtn("mic", this.muted ? tr("取消静音") : tr("静音"), () => this.toggleMute());
    mute.classList.add("call-mic");
    mute.classList.toggle("off", this.muted);
    const hang = iconBtn("phone", tr("挂断"), () => void this.hangup());
    hang.classList.add("call-hang");
    acts.append(mute, hang);
    box.append(av, nm, clock, st, acts);
    this.layer.replaceChildren(box);
    this.layer.classList.add("on");
  }

  private paintMedia(): void {
    const btn = this.layer?.querySelector<HTMLElement>(".call-mic");
    if (!btn) return;
    btn.classList.toggle("off", this.muted);
    btn.title = this.muted ? tr("取消静音") : tr("静音");
  }

  private toggleMute(): void {
    if (!this.micTrack) return;
    this.muted = !this.muted;
    this.micTrack.enabled = !this.muted;
    this.paintMedia();
    this.notify();
    void this.post("mute", { muted: this.muted });
  }

  private async hangup(): Promise<void> {
    await this.post("bye", {}).catch(() => undefined);
    this.finish(tr("通话已结束"));
  }

  private finish(message: string): void {
    if (this.ended) return;
    this.ended = true;
    const callId = this.active?.callId;
    this.active = null;
    if (callId) this.release(callId);
    this.notify();
    window.clearInterval(this.timer);
    this.timer = 0;
    this.pc?.close();
    this.pc = null;
    this.mic?.getTracks().forEach((t) => t.stop());
    this.mic = null;
    this.micTrack = null;
    this.layer?.remove();
    this.layer = null;
    this.remoteAudio?.remove();
    this.remoteAudio = null;
    this.incoming?.remove();
    this.incoming = null;
    this.ring = null;
    ringStop();
    if (message) this.host.toast(message);
    this.host.refresh();
  }

  private dropRing(): void {
    ringStop();
    this.incoming?.remove();
    this.incoming = null;
    this.ring = null;
  }

  private notify(): void {
    if (window.parent === window) return;
    const sec = this.connectedAt ? Math.floor((Date.now() - this.connectedAt) / 1000) : 0;
    window.parent.postMessage(
      {
        type: "peer-call-state",
        active: Boolean(this.active),
        muted: this.muted,
        sharing: false,
        participants: 2,
        durationSec: sec,
        title: this.active?.peer.nickname ?? "",
      },
      window.location.origin,
    );
  }

  private ownerKey(callId: string): string {
    return `pi-web.peer.call.owner.${callId}`;
  }

  private ownedByOther(callId: string): boolean {
    try {
      const owner = localStorage.getItem(this.ownerKey(callId));
      return Boolean(owner && owner !== this.tabId);
    } catch {
      return false;
    }
  }

  private claim(callId: string): boolean {
    try {
      const key = this.ownerKey(callId);
      const owner = localStorage.getItem(key);
      if (owner && owner !== this.tabId) return false;
      localStorage.setItem(key, this.tabId);
      return true;
    } catch {
      return true;
    }
  }

  private release(callId: string): void {
    try {
      const key = this.ownerKey(callId);
      if (localStorage.getItem(key) === this.tabId) localStorage.removeItem(key);
    } catch {
      /* 隐私模式：删不掉只是留个旧键，下一次 claim 会覆盖 */
    }
  }
}

function tabId(): string {
  try {
    const key = "pi-web.peer.call.tab";
    const old = sessionStorage.getItem(key);
    if (old) return old;
    const id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return Math.random().toString(36).slice(2);
  }
}
