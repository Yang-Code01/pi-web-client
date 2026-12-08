import { h } from "./dom.ts";
import { renderGroup } from "./call-group-view.ts";
import { renderDirect } from "./call-direct-view.ts";
import { paintMic, paintSpeaking } from "./call-media-view.ts";
import { ringStart, ringStop } from "./ringtone.ts";
import { tr } from "../i18n/index.ts";

interface CallEvent {
  type: string;
  data?: {
    sdp?: string;
    candidate?: RTCIceCandidateInit;
    muted?: boolean;
    state?: string;
    mute?: boolean;
    reason?: string;
    speakers?: string[];
    nodeId?: string;
    nickname?: string;
    participants?: { nodeId: string; nickname: string; state?: string }[];
  };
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
  mode?: "direct" | "group";
  group?: { id: string; title: string };
  participants?: { nodeId: string; nickname: string; state?: string }[];
  title?: string;
  role?: "host" | "guest";
  startedAt?: number;
  muted?: boolean;
  relay?: boolean;
}

interface GroupPerson {
  nodeId: string;
  nickname: string;
  state?: string;
}

interface RingingCall {
  callId: string;
  title: string;
  at: number;
  mode?: "direct" | "group";
  group?: string;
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
  private mode: "direct" | "group" = "direct";
  private group: { id: string; title: string } | null = null;
  private people = new Map<string, { nickname: string; state: string }>();
  private speaking = new Set<string>();
  /** 主持人临时离开：成员继续通话，但全员静音等主持人操作不可用。 */
  private hostAway = false;
  /** 1:1 直连失败切到发起者 SFU 中转。 */
  private relay = false;
  private relayTimer = 0;
  private directTimer = 0;
  private screen: { nodeId: string; nickname: string } | null = null;
  private screenStream: MediaStream | null = null;
  private sharingScreen = false;
  private videoSender: RTCRtpSender | null = null;
  private relayStarting = false;
  /** 主持人刚点了挂断的会议：本页不要因为 tick 看到 active state 又自动回去。 */
  private skipCallId = "";
  private audioCtx: AudioContext | null = null;
  private sources = new Map<string, MediaStreamAudioSourceNode>();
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
        if (call.callId === this.skipCallId) return;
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

  /** 标题栏按钮：发起群语音通话（#975）。 */
  async startGroup(group: string, title: string, members: string[]): Promise<void> {
    if (!this.host.canCall()) return this.host.toast(tr("通话需要在本机页面上打开"));
    if (this.active) return this.host.toast(tr("已经在通话中"));
    try {
      const creds = await POST<CallCreds>("/api/peer/call/group-start", { group, title, members });
      if (!this.claim(creds.callId)) return this.host.toast(tr("通话已在另一标签接听"));
      await this.join(creds, "caller");
    } catch (err) {
      this.host.toast((err as Error).message);
    }
  }

  /** 群里「通话中」卡片：有状态就重连，没有就看看还在不在响铃。 */
  async openGroup(groupId: string): Promise<void> {
    if (this.active) return this.host.toast(tr("已经在通话中"));
    try {
      const state = await GET<{ call: CallCreds | null }>("/api/peer/call/state");
      if (state.call?.mode === "group") {
        if (state.call.callId === this.skipCallId) this.skipCallId = "";
        if (!this.claim(state.call.callId)) return this.host.toast(tr("通话已在另一标签接听"));
        await this.join(state.call, state.call.role === "host" ? "caller" : "callee", true);
        return;
      }
      const ringing = await GET<{ calls: RingingCall[] }>("/api/peer/call/ringing");
      const call = ringing.calls.find((c) => c.group === groupId);
      if (call) await this.accept(call.callId);
      else this.host.toast(tr("会议已结束"));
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
    this.adopt(creds, role);
    if (role === "callee") this.host.openThread?.(creds.peer);
    try {
      await this.ensureMic();
      this.buildPc();
      // 先开轮询再发 offer：对方可能在我们发 offer 之前就拒接/挂断，此时 offer 会拿到
      // `call ended`；先把事件循环跑起来，终态事件才不会因为异常路径被漏掉。
      void this.pollEvents();
      if (this.mode === "group" || role === "caller") await this.sendOffer();
      if (role === "caller" && this.mode === "direct") {
        this.relayTimer = window.setTimeout(() => void this.tryRelay(), 8000);
      }
      if (rejoin && role === "callee")
        await POST("/api/peer/call/rejoin", { callId: creds.callId }).catch(() => undefined);
    } catch (err) {
      // 拒接/挂断与 offer 存在竞态：对方先结束时 offer 会 400 `call ended`，这不是本机故障，
      // 交给已经在跑的 pollEvents 去取终态事件，不要在这里 toast + hangup 覆盖掉。
      if (/call ended/i.test((err as Error).message)) return;
      this.host.toast((err as Error).message);
      await this.hangup();
    }
  }

  private adopt(creds: CallCreds, role: "caller" | "callee"): void {
    this.active = creds;
    this.role = role;
    this.ended = false;
    this.hostAway = false;
    this.muted = creds.muted === true;
    this.mode = creds.mode === "group" ? "group" : "direct";
    this.relay = creds.relay === true;
    this.group = creds.group ?? null;
    this.people.clear();
    for (const p of creds.participants ?? [])
      this.people.set(p.nodeId, { nickname: p.nickname, state: p.state ?? "joined" });
    this.speaking.clear();
    // 群通话从进会开始计时；1:1 必须等真正连通，否则会误判「已连接」而跳过中转。
    this.connectedAt = this.mode === "group" ? (creds.startedAt ?? Date.now()) : 0;
    this.since = 0;
    if (this.mode === "group") this.paintGroup(this.relay ? tr("已切换到中转") : tr("正在接通…"));
    else {
      this.paint(creds.peer, role === "callee" ? tr("接听中…") : tr("正在接通…"));
      if (role === "caller") {
        if (this.directTimer) window.clearTimeout(this.directTimer);
        this.directTimer = window.setTimeout(() => {
          this.directTimer = 0;
          if (!this.connectedAt && this.mode === "direct" && !this.relay) void this.tryRelay();
        }, 8000);
      }
    }
  }

  private async ensureMic(): Promise<void> {
    if (this.mic) return;
    this.mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.micTrack = this.mic.getAudioTracks()[0] ?? null;
  }

  /** 重新建一条 PeerConnection（刷新重连用）；麦克风轨道留着不打断。 */
  private buildPc(): void {
    const old = this.pc;
    this.pc = null;
    old?.close();
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    pc.onicecandidate = (ev) => {
      if (this.mode === "group") return;
      if (ev.candidate) void this.post("ice", { candidate: ev.candidate.toJSON?.() ?? ev.candidate });
    };
    pc.ontrack = (ev) => this.attachTrack(ev.track);
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.connectionState === "connected") this.connected();
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        // 直连没成：发起者立即切中转；接听者等对方的 relay 信令，不要先把通话结束掉。
        if (this.mode === "direct" && !this.relay) {
          if (this.role === "caller") void this.tryRelay();
          return;
        }
        this.finish(tr("连接中断"));
      }
    };
    const audio = pc.addTransceiver("audio", { direction: "sendrecv" });
    if (this.mode === "group") {
      for (let i = 1; i < 7; i++) pc.addTransceiver("audio", { direction: "recvonly" });
      // 屏幕共享槽位：预协商，之后只 replaceTrack，不重新协商。
      this.videoSender = pc.addTransceiver("video", { direction: "sendrecv" }).sender;
    } else {
      pc.addTransceiver("video", { direction: "sendrecv" });
      pc.addTransceiver("audio", { direction: "sendrecv" });
    }
    if (this.micTrack) void audio.sender.replaceTrack(this.micTrack);
    paintMic(this.layer, this.muted);
  }

  /** 直连 8 秒没连上：让本机 peer 起两方 SFU，然后双方都改连中转。 */
  private async tryRelay(): Promise<void> {
    this.relayTimer = 0;
    if (this.relayStarting) return;
    if (!this.active || this.connectedAt || this.relay || this.mode !== "direct") return;
    this.relayStarting = true;
    try {
      const creds = await POST<CallCreds>("/api/peer/call/relay", { callId: this.active.callId });
      await this.beginRelay(creds, "caller");
    } catch (err) {
      this.finish((err as Error).message || tr("切换中转失败"));
    }
  }

  private async beginRelay(creds: CallCreds, role: "caller" | "callee"): Promise<void> {
    this.pc?.close();
    this.pc = null;
    this.remoteAudio?.pause();
    this.since = 0;
    this.adopt(creds, role);
    this.relay = true;
    this.paintGroup(tr("已切换到中转"));
    this.buildPc();
    await this.sendOffer().catch((err) => {
      this.finish((err as Error).message);
    });
  }

  private async sendOffer(): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (this.mode === "group") await this.waitIce(pc);
    const res = (await this.post("offer", { sdp: pc.localDescription?.sdp ?? offer.sdp })) as {
      answer?: { sdp?: string };
    };
    if (this.mode === "group" && res?.answer?.sdp) {
      await pc.setRemoteDescription({ type: "answer", sdp: res.answer.sdp });
      this.connected();
    }
  }

  /** 群通话不走 trickle：等候选收齐（最多 2.5s）再一次性发 offer。 */
  private waitIce(pc: RTCPeerConnection): Promise<void> {
    if (pc.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        pc.removeEventListener("icegatheringstatechange", check);
        resolve();
      };
      const check = (): void => {
        if (pc.iceGatheringState === "complete") done();
      };
      pc.addEventListener("icegatheringstatechange", check);
      setTimeout(done, 2500);
    });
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
        const base = this.mode === "group" ? "/api/peer/call/group-events" : "/api/peer/call/events";
        const res = await GET<{ events: CallEvent[]; next: number }>(
          `${base}?callId=${encodeURIComponent(c.callId)}&token=${encodeURIComponent(c.token)}&nodeId=${encodeURIComponent(c.nodeId)}&since=${this.since}`,
        );
        this.since = res.next;
        for (const ev of res.events) {
          if (this.mode === "group") this.handleGroup(ev);
          else await this.handle(ev);
        }
      } catch {
        await new Promise((r) => setTimeout(r, 900));
      }
    }
    this.polling = false;
  }

  private handleGroup(ev: CallEvent): void {
    const data = ev.data;
    if (["roster", "joined", "left"].includes(ev.type)) {
      const list = ev.type === "roster" ? data?.participants : Array.isArray(data) ? data : data?.participants;
      this.applyRoster(list);
      return;
    }
    if (ev.type === "active-speakers") {
      this.speaking = new Set(data?.speakers ?? []);
      paintSpeaking(this.layer, this.speaking);
      return;
    }
    if (ev.type === "host-left") {
      this.hostAway = true;
      this.paintGroup(tr("主持人已离开"));
      return;
    }
    if (ev.type === "host-back") {
      this.hostAway = false;
      this.paintGroup(tr("通话中"));
      return;
    }
    if (["share-started", "share-ended"].includes(ev.type)) {
      this.onShareEvent(ev.type, data);
      return;
    }
    if (ev.type === "mute-all") this.groupMuteAll();
    if (ev.type === "ended") this.finish(tr("通话已结束"));
  }

  private onShareEvent(type: string, data: CallEvent["data"]): void {
    if (type === "share-ended") {
      const mine = this.screen?.nodeId === this.host.myId();
      this.stopLocalScreen();
      this.screen = null;
      this.paintGroup(tr("通话中"));
      if (data?.reason === "host" && mine) this.host.toast(tr("主持人停止了共享"));
      else this.host.toast(tr("共享已结束"));
      return;
    }
    this.screen = { nodeId: data?.nodeId ?? "", nickname: data?.nickname ?? "" };
    this.paintGroup(tr("通话中"));
  }

  private applyRoster(list: GroupPerson[] | undefined): void {
    if (Array.isArray(list)) {
      this.people.clear();
      for (const p of list) {
        if (p.state !== "left") this.people.set(p.nodeId, { nickname: p.nickname, state: p.state ?? "joined" });
      }
    }
    this.paintGroup(tr("通话中"));
  }

  private groupMuteAll(): void {
    this.muted = true;
    if (this.micTrack) this.micTrack.enabled = false;
    paintMic(this.layer, this.muted);
    this.paintGroup(tr("通话中"));
    this.host.toast(tr("主持人已将所有人静音"));
  }

  private async handle(ev: CallEvent): Promise<void> {
    // `ended` 要在 `!pc` 之前处理，否则终态事件会被吞掉。
    if (ev.type === "ended") return this.remoteEnded(ev);
    if (ev.type === "relay") return this.handleRelayEvent(ev);
    if (!this.pc) return;
    if (ev.type === "rejoin") {
      this.buildPc();
      if (this.role === "caller") await this.sendOffer();
      return;
    }
    if (ev.type === "offer") return this.takeOffer(ev);
    if (ev.type === "answer" && this.role === "caller") return this.takeAnswer(ev);
    if (ev.type === "ice" && ev.data?.candidate) return this.takeIce(ev.data.candidate);
    if (ev.type === "accepted") return this.handleAccepted();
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

  private handleAccepted(): void {
    this.paint(this.active?.peer ?? { nodeId: "", nickname: "" }, tr("正在接通…"));
  }

  private async handleRelayEvent(ev: CallEvent): Promise<void> {
    const data = (ev.data as unknown as { relay?: CallCreds })?.relay;
    if (data) await this.beginRelay(data, "callee");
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

  private attachTrack(track: MediaStreamTrack): void {
    if (track.kind === "video") {
      this.screenStream = new MediaStream([track]);
      this.paintGroup(this.relay ? tr("已切换到中转") : tr("通话中"));
      return;
    }
    this.attachAudio(track);
  }

  private attachAudio(track: MediaStreamTrack): void {
    if (track.kind !== "audio") return;
    if (this.mode === "group") {
      if (!this.audioCtx) {
        this.audioCtx = new AudioContext();
        void this.audioCtx.resume();
      }
      if (this.sources.has(track.id)) return;
      const source = this.audioCtx.createMediaStreamSource(new MediaStream([track]));
      source.connect(this.audioCtx.destination);
      this.sources.set(track.id, source);
      this.connected();
      return;
    }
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
    if (this.directTimer) {
      window.clearTimeout(this.directTimer);
      this.directTimer = 0;
    }
    if (!this.connectedAt) this.connectedAt = Date.now();
    if (this.mode === "group") this.paintGroup(this.relay ? tr("已切换到中转") : tr("通话中"));
    else this.paint(this.active?.peer ?? { nodeId: "", nickname: "" }, tr("通话中"));
    if (this.relayTimer) {
      window.clearTimeout(this.relayTimer);
      this.relayTimer = 0;
    }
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
    const box = renderDirect(
      { nickname: peer.nickname, relay: this.relay, status, muted: this.muted },
      { onMute: () => this.toggleMute(), onHangup: () => void this.hangup() },
    );
    this.layer.replaceChildren(box);
    this.layer.classList.add("on");
  }

  private paintGroup(status: string): void {
    this.incoming?.remove();
    this.incoming = null;
    this.notify();
    if (!this.layer) {
      this.layer = h("div", "call-layer");
      document.body.append(this.layer);
    }
    const box = renderGroup(
      {
        title: this.group?.title ?? tr("群通话"),
        people: this.people,
        speaking: this.speaking,
        myId: this.host.myId(),
        muted: this.muted,
        role: this.role,
        hostAway: this.hostAway,
        relay: this.relay,
        status: this.hostAway ? tr("主持人已离开") : status,
        screen: this.screen,
        screenStream: this.screenStream,
        sharing: this.sharingScreen,
      },
      {
        onMute: () => this.toggleMute(),
        onShare: () => {
          if (this.screen && !this.sharingScreen) this.host.toast(tr("有人正在共享"));
          else if (this.sharingScreen) void this.stopShare();
          else void this.startShare();
        },
        onForceStop: () => void this.forceStopShare(),
        onMuteAll: () => void this.muteAll(),
        onHangup: () => void this.hangup(),
      },
    );
    this.layer.replaceChildren(box);
    this.layer.classList.add("on");
  }

  private async startShare(): Promise<void> {
    if (!this.active || this.mode !== "group") return;
    if (this.screen || this.sharingScreen) return;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    } catch {
      return;
    }
    const track = stream.getVideoTracks()[0];
    if (!track) return stream.getTracks().forEach((t) => t.stop());
    try {
      await POST("/api/peer/call/group-share", { callId: this.active.callId, on: true });
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      this.host.toast((err as Error).message);
      return;
    }
    this.screenStream = stream;
    this.sharingScreen = true;
    await this.videoSender?.replaceTrack(track).catch(() => undefined);
    track.onended = () => void this.stopShare();
    this.paintGroup(this.relay ? tr("已切换到中转") : tr("通话中"));
  }

  private async stopShare(): Promise<void> {
    if (!this.active) return;
    this.stopLocalScreen();
    await POST("/api/peer/call/group-share", { callId: this.active.callId, on: false }).catch(() => undefined);
    this.paintGroup(this.relay ? tr("已切换到中转") : tr("通话中"));
  }

  private stopLocalScreen(): void {
    this.screenStream?.getTracks().forEach((t) => t.stop());
    this.screenStream = null;
    this.sharingScreen = false;
    void this.videoSender?.replaceTrack(null).catch(() => undefined);
  }

  private async forceStopShare(): Promise<void> {
    if (!this.active) return;
    await POST("/api/peer/call/group-share", { callId: this.active.callId, on: false, force: true }).catch((err) =>
      this.host.toast((err as Error).message),
    );
  }

  private async muteAll(): Promise<void> {
    if (this.mode !== "group" || this.role !== "caller" || !this.active) return;
    try {
      await POST("/api/peer/call/group-mute-all", { callId: this.active.callId });
    } catch (err) {
      this.host.toast((err as Error).message);
    }
  }

  private toggleMute(): void {
    if (!this.micTrack) return;
    this.muted = !this.muted;
    this.micTrack.enabled = !this.muted;
    paintMic(this.layer, this.muted);
    this.notify();
    if (this.mode === "direct") void this.post("mute", { muted: this.muted });
  }

  private async hangup(): Promise<void> {
    if (this.mode === "group" && this.role === "caller" && this.active) this.skipCallId = this.active.callId;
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
    for (const source of this.sources.values()) source.disconnect();
    this.sources.clear();
    void this.audioCtx?.close();
    this.audioCtx = null;
    this.people.clear();
    this.speaking.clear();
    this.stopLocalScreen();
    this.screen = null;
    this.mode = "direct";
    this.group = null;
    this.relay = false;
    this.relayStarting = false;
    if (this.relayTimer) window.clearTimeout(this.relayTimer);
    if (this.directTimer) window.clearTimeout(this.directTimer);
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
        participants: this.mode === "group" ? this.people.size : 2,
        durationSec: sec,
        title: this.mode === "group" ? (this.group?.title ?? "") : (this.active?.peer.nickname ?? ""),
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
