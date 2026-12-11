import { h } from "./dom.ts";
import {
  attachMicAudio,
  attachReceiverAudio,
  attachScreenAudio,
  clearScreenAudio,
  SCREEN_AUDIO_SLOT,
} from "./call-audio.ts";
import { renderGroup } from "./call-group-view.ts";
import { renderIncoming } from "./call-incoming.ts";
import { renderDirect } from "./call-direct-view.ts";
import {
  forceStopShare,
  handleDirectShare,
  startShare,
  stopLocalScreen,
  stopShare,
  toggleScreenAudio,
} from "./call-share.ts";
import { paintMic, paintSpeaking } from "./call-media-view.ts";
import { MicMeter } from "./call-mic.ts";
import { watchStageFullscreen } from "./call-screen.ts";
import { ringStart, ringStop } from "./ringtone.ts";
import { tr } from "../i18n/index.ts";
import { tabId } from "./call-tab.ts";
import { applyShareQuality, type ShareTier } from "./share-quality.ts";
import { ShareMeter } from "./call-stats.ts";
import type { CallCreds, CallEvent, CallPeer, CallUiHost, GroupPerson, RingingCall } from "./call-types.ts";
import { callStatusText, GET, POST } from "./call-http.ts";
import { waitIce } from "./call-ice.ts";
import { durationText } from "./call-time.ts";
import { CallOwner } from "./call-owner.ts";

/** 1:1 语音通话的最小页面：来电卡、工作台、麦克风与 WebRTC 收发。 */
export class CallUi {
  private layer: HTMLElement | null = null;
  private incoming: HTMLElement | null = null;
  private ring: RingingCall | null = null;
  private ringAt = 0;
  active: CallCreds | null = null;
  private role: "caller" | "callee" | null = null;
  pc: RTCPeerConnection | null = null;
  private mic: MediaStream | null = null;
  private micTrack: MediaStreamTrack | null = null;
  remoteAudio: HTMLAudioElement | null = null;
  private since = 0;
  private polling = false;
  private muted = false;
  private connectedAt = 0;
  private timer = 0;
  private ended = false;
  private ownerWarned = false;
  mode: "direct" | "group" = "direct";
  private group: { id: string; title: string } | null = null;
  shareTier: ShareTier = "high";
  /** 共享的实时码率/帧率：每秒对 sender / receiver 取一次，界面只改这一小段文字。 */
  private statsMeter = new ShareMeter(
    () => this.pc,
    () => this.shareKey(),
    () => this.shareTier,
  );
  readonly people = new Map<string, { nickname: string; state: string }>();
  private speaking = new Set<string>();
  /** 主持人临时离开：成员继续通话，但全员静音等主持人操作不可用。 */
  private hostAway = false;
  /** 1:1 直连失败切到发起者 SFU 中转。 */
  relay = false;
  private directTimer = 0;
  screen: { nodeId: string; nickname: string } | null = null;
  screenStream: MediaStream | null = null;
  localScreenStream: MediaStream | null = null;
  sharingScreen = false;
  videoSender: RTCRtpSender | null = null;
  screenAudioTrack: MediaStreamTrack | null = null;
  screenAudioSender: RTCRtpSender | null = null;
  /** 观看端收到的共享声：和本地采集轨分开记，界面据此也显示静音按钮。 */
  remoteScreenAudio = false;
  /** 预协商的共享声 transceiver：用它判断哪一路音轨是共享声，不靠 SDP 序号。 */
  private screenAudioTx: RTCRtpTransceiver | null = null;
  screenAudioMuted = false;
  screenAudioEl: HTMLAudioElement | null = null;
  private relayStarting = false;
  /** 远端描述还没到时先攒着，避免 trickle 候选被 addIceCandidate 静默丢掉。 */
  private pendingIce: RTCIceCandidateInit[] = [];
  /** 1:1 切到发起者中转后，信令走群通道，界面仍是一对一。 */
  private relayDirect = false;
  /** 主持人刚点了挂断的会议：本页不要因为 tick 看到 active state 又自动回去。 */
  private skipCallId = "";
  audioCtx: AudioContext | null = null;
  sources = new Map<string, MediaStreamAudioSourceNode>();
  private readonly tabId: string;
  private readonly owner: CallOwner;
  /** 本机麦克风电平与外发自检：对方听不见时，界面能说清是「没采到」还是「没发出去」。 */
  private readonly meter = new MicMeter(
    () => this.pc,
    () => this.muted,
    () => Boolean(this.connectedAt),
    () => this.layer,
  );
  private readonly channel: BroadcastChannel | null = null;
  private readonly host: CallUiHost;

  constructor(host: CallUiHost) {
    this.host = host;
    this.tabId = tabId();
    this.owner = new CallOwner(this.tabId);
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
    window.addEventListener("pagehide", () => {
      if (this.active) this.owner.release(this.active.callId);
    });
    watchStageFullscreen();
  }

  /** 本地 32 秒兜底之外，每轮再向 peer 确认主叫是否已经取消。 */
  private async refreshRing(): Promise<void> {
    if (Date.now() - this.ringAt > 32_000) {
      this.dropRing();
      return;
    }
    try {
      const current = await GET<{ calls: RingingCall[] }>("/api/peer/call/ringing");
      if (!current.calls.some((c) => c.callId === this.ring?.callId)) this.dropRing();
    } catch {
      /* peer 重启中：下一轮再看 */
    }
  }

  async tick(): Promise<void> {
    if (this.active) return;
    if (this.ring) {
      await this.refreshRing();
      return;
    }
    try {
      const [ringing, state] = await Promise.all([
        GET<{ calls: RingingCall[] }>("/api/peer/call/ringing"),
        GET<{ call: CallCreds | null }>("/api/peer/call/state"),
      ]);
      if (state.call) {
        const call = state.call;
        if (call.callId !== this.skipCallId) {
          if (this.owner.ownedByOther(call.callId)) {
            if (!this.ownerWarned) {
              this.ownerWarned = true;
              this.host.toast(tr("通话已在另一标签接听"));
            }
            return;
          }
          if (!this.owner.claim(call.callId)) {
            if (!this.ownerWarned) {
              this.ownerWarned = true;
              this.host.toast(tr("通话已在另一标签接听"));
            }
            return;
          }
          await this.join(call, call.role === "host" ? "caller" : "callee", true);
          return;
        }
      } else {
        this.ownerWarned = false;
      }
      if (ringing.calls[0]) this.showIncoming(ringing.calls[0]);
    } catch {
      /* peer 重启中：下一轮再看 */
    }
  }

  /** 标题栏按钮：发起 1:1 通话。 */
  async start(peer: CallPeer): Promise<void> {
    this.ownerWarned = false;
    if (!this.host.canCall()) return this.host.toast(tr("通话需要在本机页面上打开"));
    if (this.active) return this.host.toast(tr("已经在通话中"));
    try {
      const creds = await POST<CallCreds>("/api/peer/call/start", { peer: peer.nodeId, title: peer.nickname });
      if (!this.owner.claim(creds.callId)) return this.host.toast(tr("通话已在另一标签接听"));
      await this.join(creds, "caller");
    } catch (err) {
      this.host.toast((err as Error).message);
    }
  }

  /** 标题栏按钮：发起群语音通话（#975）。 */
  async startGroup(group: string, title: string, members: string[]): Promise<void> {
    this.ownerWarned = false;
    if (!this.host.canCall()) return this.host.toast(tr("通话需要在本机页面上打开"));
    if (this.active) return this.host.toast(tr("已经在通话中"));
    try {
      const creds = await POST<CallCreds>("/api/peer/call/group-start", { group, title, members });
      if (!this.owner.claim(creds.callId)) return this.host.toast(tr("通话已在另一标签接听"));
      await this.join(creds, "caller");
    } catch (err) {
      this.host.toast((err as Error).message);
    }
  }

  /** 群里「通话中」卡片：有状态就重连，没有就看看还在不在响铃。 */
  async openGroup(groupId: string): Promise<void> {
    this.ownerWarned = false;
    if (this.active) return this.host.toast(tr("已经在通话中"));
    try {
      const state = await GET<{ call: CallCreds | null }>("/api/peer/call/state");
      if (state.call?.mode === "group") {
        if (state.call.callId === this.skipCallId) this.skipCallId = "";
        if (!this.owner.claim(state.call.callId)) return this.host.toast(tr("通话已在另一标签接听"));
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
  command(cmd: { cmd?: string; action?: string }): void {
    if (cmd.cmd === "toggle-mute" || cmd.action === "mute") this.toggleMute();
    if (cmd.cmd === "hangup" || cmd.action === "hangup") void this.hangup();
  }
  private showIncoming(call: RingingCall): void {
    this.ring = call;
    this.ringAt = Date.now();
    ringStart();
    this.incoming = renderIncoming(
      call,
      () => void this.accept(call.callId),
      () => void this.decline(call.callId),
    );
    document.body.append(this.incoming);
  }
  private async accept(callId: string): Promise<void> {
    this.ownerWarned = false;
    this.dropRing();
    try {
      const creds = await POST<CallCreds>("/api/peer/call/accept", { callId });
      if (!this.owner.claim(creds.callId)) return this.host.toast(tr("通话已在另一标签接听"));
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
    if (role === "callee") {
      const target =
        creds.mode === "group" && creds.group ? { nodeId: creds.group.id, nickname: creds.group.title } : creds.peer;
      this.host.openThread?.(target);
    }
    try {
      await this.ensureMic();
      this.buildPc();
      // 先开轮询再发 offer：对方可能在我们发 offer 之前就拒接/挂断，此时 offer 会拿到
      // `call ended`；先把事件循环跑起来，终态事件才不会因为异常路径被漏掉。
      void this.pollEvents();
      if (this.mode === "group" || role === "caller") await this.sendOffer();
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
    // 主持人离开后刷新页面拿不到事件流；优先用服务端下发的 hostPresent，缺省时按成员表推断。
    const hostPresent =
      creds.hostPresent ?? (creds.mode !== "group" || creds.participants?.some((p) => p.nodeId === creds.peer.nodeId));
    this.hostAway = hostPresent === false;
    this.muted = creds.muted === true;
    this.mode = creds.mode === "group" ? "group" : "direct";
    this.shareTier = (creds.shareTier as ShareTier) ?? "high";
    this.relay = creds.relay === true;
    this.group = creds.group ?? null;
    this.people.clear();
    for (const p of creds.participants ?? [])
      this.people.set(p.nodeId, { nickname: p.nickname, state: p.state ?? "joined" });
    this.speaking.clear();
    // 群通话从进会开始计时；1:1 必须等真正连通，否则会误判「已连接」而跳过中转。
    this.connectedAt = this.mode === "group" ? (creds.startedAt ?? Date.now()) : 0;
    this.since = 0;
    if (this.mode === "group") this.paintLive(this.relay ? tr("已切换到中转") : tr("正在接通…"));
    else {
      this.paint(creds.peer, role === "callee" ? tr("接听中…") : tr("正在接通…"));
    }
  }

  private async ensureMic(): Promise<void> {
    if (this.mic) return;
    this.mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.micTrack = this.mic.getAudioTracks()[0] ?? null;
    if (this.micTrack) this.micTrack.enabled = !this.muted;
    this.meter.attach(this.micTrack);
  }

  /** 重新建一条 PeerConnection（刷新重连用）；麦克风轨道留着不打断。 */
  private buildPc(): void {
    const old = this.pc;
    this.pc = null;
    this.pendingIce = [];
    old?.close();
    for (const source of this.sources.values()) source.disconnect();
    this.sources.clear();
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    pc.onicecandidate = (ev) => {
      if (this.mode === "group") return;
      if (ev.candidate) void this.post("ice", { candidate: ev.candidate.toJSON?.() ?? ev.candidate });
    };
    pc.ontrack = (ev) => this.attachTrack(ev.track, ev.transceiver);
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
    }
    // 屏幕共享槽位：预协商，之后只 replaceTrack，不重新协商。
    this.videoSender = pc.addTransceiver("video", { direction: "sendrecv" }).sender;
    this.screenAudioSender = pc.addTransceiver("audio", { direction: "sendrecv" }).sender;
    this.screenAudioTx = pc.getTransceivers().at(-1) ?? null;
    if (pc.getTransceivers().length - 1 !== SCREEN_AUDIO_SLOT[this.mode]) {
      throw new Error("媒体槽位与 SCREEN_AUDIO_SLOT 不一致");
    }
    if (this.micTrack) void audio.sender.replaceTrack(this.micTrack);
    paintMic(this.layer, this.muted);
  }

  /** 直连 8 秒没连上：让本机 peer 起两方 SFU，然后双方都改连中转。 */
  private async tryRelay(): Promise<void> {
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
    const wasDirect = this.mode === "direct";
    // 中转只是换传输：relay 凭据走的是群通话那一套（默认 muted），不能因此把用户开着的麦关掉。
    const muted = this.muted;
    this.pc?.close();
    this.pc = null;
    // 直连那个 <audio> 换到中转后就只剩一条 ended 的轨（中转走 WebAudio 混音），留着只会误导判断。
    this.remoteAudio?.remove();
    this.remoteAudio = null;
    this.since = 0;
    this.adopt(creds, role);
    this.muted = muted;
    this.relay = true;
    this.relayDirect = wasDirect;
    if (this.micTrack) this.micTrack.enabled = !this.muted;
    paintMic(this.layer, this.muted);
    this.paintLive(tr("已切换到中转"));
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
    if (this.mode === "group") await waitIce(pc);
    const res = (await this.post("offer", { sdp: pc.localDescription?.sdp ?? offer.sdp })) as {
      answer?: { sdp?: string };
    };
    if (this.mode === "group" && res?.answer?.sdp) {
      await pc.setRemoteDescription({ type: "answer", sdp: res.answer.sdp });
      this.connected();
    }
  }

  /** 群通话不走 trickle：等候选收齐（最多 2.5s）再一次性发 offer。 */
  post(kind: string, data: Record<string, unknown>): Promise<unknown> {
    const c = this.active;
    const path = kind === "group-share" ? "/api/peer/call/group-share" : "/api/peer/call/rtc";
    return c ? POST(path, { callId: c.callId, token: c.token, nodeId: c.nodeId, kind, ...data }) : Promise.resolve();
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
        for (const ev of res.events) {
          try {
            if (this.mode === "group") this.handleGroup(ev);
            else await this.handle(ev);
          } catch {
            // 坏掉的一条不能把整条事件流卡在同一 seq 上；跳过它，后面还有 ended。
          } finally {
            this.since = Math.max(this.since, ev.seq);
          }
        }
      } catch {
        await new Promise((r) => setTimeout(r, 900));
      }
    }
    this.polling = false;
  }

  private handleGroup(ev: CallEvent): void {
    if (this.handleGroupRoster(ev)) return;
    if (ev.type === "active-speakers") {
      this.speaking = new Set(ev.data?.speakers ?? []);
      paintSpeaking(this.layer, this.speaking);
      return;
    }
    if (ev.type === "host-left" || ev.type === "host-back") {
      this.hostAway = ev.type === "host-left";
      this.paintLive(this.hostAway ? tr("主持人已离开") : tr("通话中"));
      return;
    }
    if (["share-started", "share-ended", "share-quality"].includes(ev.type)) {
      this.onShareEvent(ev.type, ev.data);
      return;
    }
    if (ev.type === "mute-all") return void this.groupMuteAll();
    if (ev.type === "ended") this.finish(tr("通话已结束"));
  }

  private handleGroupRoster(ev: CallEvent): boolean {
    if (!["roster", "joined", "left"].includes(ev.type)) return false;
    const d = ev.data;
    const list: GroupPerson[] | undefined = Array.isArray(d) ? d : d?.participants;
    this.applyRoster(list);
    return true;
  }

  private ownSignal(ev: CallEvent): boolean {
    if (ev.type !== "offer" && ev.type !== "answer" && ev.type !== "ice") return false;
    return ev.from === this.active?.nodeId;
  }

  private applyScreenQuality(tier: string): void {
    this.shareTier = typeof tier === "string" ? (tier as ShareTier) : "high";
    void applyShareQuality(
      this.sharingScreen ? this.localScreenStream : this.screenStream,
      this.videoSender,
      this.shareTier,
    );
    if (this.sharingScreen) this.paintLive(tr("通话中"));
  }

  private onShareEvent(type: string, data: CallEvent["data"]): void {
    if (type === "share-quality") {
      this.applyScreenQuality(typeof data?.tier === "string" ? data.tier : "high");
      return;
    }
    if (type === "share-ended") {
      const mine = this.screen?.nodeId === this.host.myId();
      // 本地采集流才需要 stop；观看端那路是预协商的接收轨，stop 掉下一轮就会黑屏。
      if (mine) stopLocalScreen(this);
      clearScreenAudio(this);
      this.remoteScreenAudio = false;
      this.screenAudioMuted = false;
      this.screen = null;
      this.paintLive(tr("通话中"));
      if (data?.reason === "host" && mine) this.host.toast(tr("主持人停止了共享"));
      else this.host.toast(tr("共享已结束"));
      return;
    }
    this.screen = { nodeId: data?.nodeId ?? "", nickname: data?.nickname ?? "" };
    this.paintLive(tr("通话中"));
  }

  private applyRoster(list: GroupPerson[] | undefined): void {
    if (Array.isArray(list)) {
      this.people.clear();
      for (const p of list) {
        if (p.state !== "left") this.people.set(p.nodeId, { nickname: p.nickname, state: p.state ?? "joined" });
      }
    }
    this.paintLive(tr("通话中"));
  }

  private groupMuteAll(): void {
    this.muted = true;
    if (this.micTrack) this.micTrack.enabled = false;
    paintMic(this.layer, this.muted);
    this.paintLive(tr("通话中"));
    this.host.toast(tr("主持人已将所有人静音"));
  }

  private async handle(ev: CallEvent): Promise<void> {
    // `ended` 要在 `!pc` 之前处理，否则终态事件会被吞掉。
    if (ev.type === "ended") return this.remoteEnded(ev);
    if (ev.type === "relay") return this.handleRelayEvent(ev);
    if (ev.type === "share" && this.mode === "direct") return this.handleDirectShare(ev);
    // 1:1 的 offer/answer/ice 会同时投给自己一份；自己的 SDP 再 setRemoteDescription 会炸。
    if (this.ownSignal(ev)) return;
    if (!this.pc) return;
    if (ev.type === "rejoin") return this.handleRejoin();
    if (ev.type === "offer") return this.takeOffer(ev);
    if (ev.type === "answer" && this.role === "caller") return this.takeAnswer(ev);
    if (ev.type === "ice" && ev.data?.candidate) return this.takeIce(ev.data.candidate);
    if (ev.type === "accepted") return this.handleAccepted();
  }

  private async handleRejoin(): Promise<void> {
    this.buildPc();
    if (this.role === "caller") await this.sendOffer();
  }

  private remoteEnded(ev: CallEvent): void {
    this.finish(callStatusText(ev.data?.state));
  }

  private handleAccepted(): void {
    this.paint(this.active?.peer ?? { nodeId: "", nickname: "" }, tr("正在接通…"));
    if (this.role === "caller" && this.mode === "direct" && !this.directTimer) {
      this.directTimer = window.setTimeout(() => {
        this.directTimer = 0;
        if (!this.connectedAt && this.mode === "direct" && !this.relay) void this.tryRelay();
      }, 8000);
    }
  }

  private async handleRelayEvent(ev: CallEvent): Promise<void> {
    // SAFETY: 中转事件由本机 peer 签发（`/call/signal` 已校验 callId+token+nodeId），载荷形状就是
    // `startRelay()` 塞进去的那份 CallCreds；这里的断言只是把 `data` 收窄成那个类型。
    const data = (ev.data as unknown as { relay?: CallCreds })?.relay;
    if (data) await this.beginRelay(data, "callee");
  }

  private async takeOffer(ev: CallEvent): Promise<void> {
    if (this.pc?.currentRemoteDescription) this.buildPc();
    const pc = this.pc;
    const sdp = ev.data?.sdp;
    if (!pc || !sdp) return;
    await pc.setRemoteDescription({ type: "offer", sdp });
    await this.flushIce();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    attachReceiverAudio(this, this.pc, this.screenAudioTx);
    await this.post("answer", { sdp: answer.sdp });
  }

  private async takeAnswer(ev: CallEvent): Promise<void> {
    const pc = this.pc;
    const sdp = ev.data?.sdp;
    if (!pc || !sdp) return;
    await pc.setRemoteDescription({ type: "answer", sdp });
    await this.flushIce();
    attachReceiverAudio(this, this.pc, this.screenAudioTx);
  }

  private async takeIce(candidate: RTCIceCandidateInit): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    if (!pc.remoteDescription) {
      this.pendingIce.push(candidate);
      return;
    }
    await pc.addIceCandidate(candidate).catch(() => undefined);
  }

  private async flushIce(): Promise<void> {
    const pc = this.pc;
    if (!pc?.remoteDescription) return;
    const queued = this.pendingIce;
    this.pendingIce = [];
    for (const candidate of queued) await pc.addIceCandidate(candidate).catch(() => undefined);
  }

  private isScreenAudio(track: MediaStreamTrack, index: number, transceiver?: RTCRtpTransceiver): boolean {
    if (track.kind !== "audio") return false;
    if (transceiver && this.screenAudioTx) return transceiver === this.screenAudioTx;
    return index === SCREEN_AUDIO_SLOT[this.mode];
  }

  private attachTrack(track: MediaStreamTrack, transceiver?: RTCRtpTransceiver): void {
    const at = transceiver ? (this.pc?.getTransceivers().indexOf(transceiver) ?? -1) : -1;
    const index = at >= 0 ? at : Number(transceiver?.mid);
    if (this.isScreenAudio(track, index, transceiver)) {
      this.remoteScreenAudio = true;
      attachScreenAudio(this, track);
      return;
    }
    if (track.kind === "video") {
      // 预协商的接收轨在通话建立时就存在（只是没有帧）；不能据此判断「对方在共享」，
      // 舞台只在收到 share 信令后出现。
      this.screenStream = new MediaStream([track]);
      if (this.mode === "group") this.paintLive(this.liveStatus());
      return;
    }
    attachMicAudio(this, track);
  }

  connected(): void {
    if (this.directTimer) {
      window.clearTimeout(this.directTimer);
      this.directTimer = 0;
    }
    if (!this.connectedAt) this.connectedAt = Date.now();
    if (this.mode === "group") this.paintLive(this.liveStatus());
    else this.paint(this.active?.peer ?? { nodeId: "", nickname: "" }, tr("通话中"));
    if (!this.timer) this.timer = window.setInterval(() => this.paintClock(), 1000);
    this.paintClock();
    this.notify();
  }

  private paintClock(): void {
    this.notify();
    const node = this.layer?.querySelector<HTMLElement>(".call-clock");
    if (!node) return;
    const sec = this.connectedAt ? Math.floor((Date.now() - this.connectedAt) / 1000) : 0;
    node.textContent = durationText(sec);
  }

  /** 撤来电卡、通知浮条、拿到通话层；paint 与 paintGroup 共用。 */
  private shell(): HTMLElement {
    this.incoming?.remove();
    this.incoming = null;
    this.notify();
    if (!this.layer) {
      this.layer = h("div", "call-layer");
      document.body.append(this.layer);
    }
    this.layer.classList.add("on");
    return this.layer;
  }

  private media(): {
    screen: { nodeId: string; nickname: string } | null;
    screenStream: MediaStream | null;
    sharing: boolean;
    screenAudio: boolean;
    screenAudioMuted: boolean;
  } {
    return {
      screen: this.screen,
      screenStream: this.sharingScreen ? this.localScreenStream : this.screenStream,
      sharing: this.sharingScreen,
      screenAudio: Boolean(this.screenAudioTrack) || this.remoteScreenAudio,
      screenAudioMuted: this.screenAudioMuted,
    };
  }

  private mount(box: HTMLElement): void {
    this.shell().replaceChildren(box);
    this.paintClock();
    this.meter.paint(this.layer);
    this.statsMeter.start(() => this.paintQuality());
  }

  /** 当前共享的方向：发出（自己共享）或收进（看别人共享）；没有共享时为空。 */
  private shareKey(): string {
    return this.sharingScreen ? "out" : this.screen ? `in:${this.screen.nodeId}` : "";
  }

  private qualityText(): string {
    return this.statsMeter.text();
  }

  private paintQuality(): void {
    const el = this.layer?.querySelector("[data-share-quality]");
    if (!el) return;
    const text = this.qualityText();
    el.textContent = text ? ` · ${text}` : "";
  }

  private paint(peer: CallPeer, status: string): void {
    const box = renderDirect(
      {
        nickname: peer.nickname,
        relay: this.relay,
        status,
        muted: this.muted,
        quality: this.qualityText(),
        ...this.media(),
      },
      {
        onMute: () => this.toggleMute(),
        onShare: () => {
          if (this.sharingScreen) void stopShare(this);
          else if (!this.screen) void startShare(this);
        },
        onScreenAudio: () => toggleScreenAudio(this),
        onHangup: () => void this.hangup(),
      },
    );
    this.mount(box);
  }

  private liveStatus(): string {
    return this.relay ? tr("已切换到中转") : tr("通话中");
  }

  private paintLive(status: string): void {
    if (this.relayDirect && this.active) {
      const peer = this.active.peer ?? { nodeId: this.active.nodeId, nickname: this.active.title ?? tr("语音通话") };
      this.paint(peer, status);
    } else this.paintGroup(status);
  }

  private paintGroup(status: string): void {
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
        ...this.media(),
        quality: this.qualityText(),
      },
      {
        onMute: () => this.toggleMute(),
        onShare: () => {
          if (this.screen && !this.sharingScreen) this.host.toast(tr("有人正在共享"));
          else if (this.sharingScreen) void stopShare(this);
          else void startShare(this);
        },
        onScreenAudio: () => toggleScreenAudio(this),
        onForceStop: () => void forceStopShare(this),
        onMuteAll: () => void this.muteAll(),
        onHangup: () => void this.hangup(),
      },
    );
    this.mount(box);
  }

  private handleDirectShare(ev: CallEvent): void {
    const on = ev.data?.on === true;
    if (!on) {
      clearScreenAudio(this);
      this.remoteScreenAudio = false;
      this.screenAudioMuted = false;
    }
    handleDirectShare(on, this, ev.from === this.host.myId());
  }

  toast(message: string): void {
    this.host.toast(message);
  }

  paintCurrent(status: string): void {
    if (this.mode === "group") this.paintLive(status);
    else if (this.active) this.paint(this.active.peer, status);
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
    this.meter.paint(this.layer);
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
    this.ownerWarned = false;
    this.ended = true;
    const callId = this.active?.callId;
    this.active = null;
    if (callId) this.owner.release(callId);
    this.notify();
    window.clearInterval(this.timer);
    this.timer = 0;
    this.statsMeter.stop();
    this.meter.stop();
    this.pc?.close();
    this.pc = null;
    this.mic?.getTracks().forEach((t) => t.stop());
    this.mic = null;
    this.micTrack = null;
    this.layer?.remove();
    this.layer = null;
    this.remoteAudio?.remove();
    this.remoteAudio = null;
    clearScreenAudio(this);
    for (const source of this.sources.values()) source.disconnect();
    this.sources.clear();
    void this.audioCtx?.close();
    this.audioCtx = null;
    this.people.clear();
    this.speaking.clear();
    stopLocalScreen(this);
    this.screen = null;
    this.screenStream = null;
    this.remoteScreenAudio = false;
    this.screenAudioMuted = false;
    this.pendingIce = [];
    this.mode = "direct";
    this.group = null;
    this.relay = false;
    this.relayDirect = false;
    this.relayStarting = false;
    if (this.directTimer) {
      window.clearTimeout(this.directTimer);
      this.directTimer = 0;
    }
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
        sharing: Boolean(this.sharingScreen || this.screen),
        participants: this.mode === "group" ? this.people.size : 2,
        durationSec: sec,
        title: this.mode === "group" ? (this.group?.title ?? "") : (this.active?.peer.nickname ?? ""),
      },
      window.location.origin,
    );
  }
}
