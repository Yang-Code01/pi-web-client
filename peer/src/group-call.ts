import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { identityOf, lanAddress, readJson, text } from "./call-util.ts";
import { EVENT_KEEP } from "./call-constants.ts";
import { statePath } from "./config.ts";
import { durationText } from "./call-history.ts";
import type { PeerConfig } from "./config.ts";
import { reconcileGroupCalls, type PersistedGroupCall } from "./group-reconcile.ts";
import { CALL_CAPABILITY, type Discovery } from "./discovery.ts";
import type { CallPayload, Entry, History, PeerIdentity } from "./history.ts";
import { MediaStreamTrack, RTCPeerConnection } from "werift";

type Send = (status: number, body: unknown) => void;

interface GroupMember {
  nodeId: string;
  nickname: string;
  addr: string;
  port: number;
  token: string;
  state: "ringing" | "joined" | "left";
  pc?: RTCPeerConnection;
  track?: MediaStreamTrack;
  videoTrack?: MediaStreamTrack;
  screenAudioTrack?: MediaStreamTrack;
  level: number;
  spokeAt: number;
  events: { seq: number; type: string; from: string; at: number; data?: unknown }[];
  seq: number;
  waiters: Set<() => void>;
  slots: string[];
  /** 上一次真正 replaceTrack 到发送槽的轨道，避免 assign 每 250ms 重复设置同一路。 */
  forwardedVideo?: MediaStreamTrack | null;
  forwardedAudio?: MediaStreamTrack | null;
  /** 主持人临时离开（关标签 / 挂断但没结束会议）：保留 token 与身份，重进时恢复。 */
  away: boolean;
}

interface GroupSession {
  callId: string;
  groupId: string;
  title: string;
  hostNodeId: string;
  hostAddr: string;
  hostPort: number;
  members: Map<string, GroupMember>;
  state: CallPayload["state"];
  /** 1:1 直连失败切过来的中转会议：不落历史、不持久化。 */
  relay?: boolean;
  /** 当前共享屏幕的成员；同一时间只有一个。 */
  screenNode?: string;
  screenTrack?: MediaStreamTrack;
  screenAudioTrack?: MediaStreamTrack;
  screenTier?: string;
  /** 上一次广播的最响成员，用来避免每 250ms 重复 emit。 */
  lastSpeakers?: string;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  timer?: NodeJS.Timeout;
  tick?: NodeJS.Timeout;
}

const MAX_PARTICIPANTS = 50;
const SLOTS = 6;
const CALLS_FILE = "group-calls.json";

export function shareTier(joined: number): "high" | "mid" | "low" {
  if (joined <= 8) return "high";
  if (joined <= 20) return "mid";
  return "low";
}

/**
 * 群通话的 SFU（#975）。
 *
 * 发起者的 peer 进程承担转发：每个参与者一条 PC（1 路收 + 6 路发），收进来的音频
 * 按 `ssrc-audio-level` 排序，只把最响的 6 路挂到其他人的 sender 上。不进出编码。
 */
export class GroupCallService {
  private sessions = new Map<string, GroupSession>();

  constructor(
    private readonly opts: {
      nodeId: string;
      cfg: PeerConfig;
      discovery: Discovery;
      history: History;
      log: (msg: string) => void;
      onEnded?: (callId: string) => void;
    },
  ) {
    this.reconcileOnBoot();
  }

  private routes: Record<
    string,
    {
      loopback?: boolean;
      run: (req: http.IncomingMessage, res: http.ServerResponse, url: URL, send: Send) => Promise<void> | void;
    }
  > = {
    "/call/group/start": {
      loopback: true,
      run: async (req, _res, _url, send) => send(200, await this.start(await readJson(req))),
    },
    "/call/group/offer": {
      run: async (req, _res, _url, send) => send(200, await this.offer(await readJson(req))),
    },
    "/call/group/joined": {
      run: async (req, _res, _url, send) => send(200, this.joined(await readJson(req))),
    },
    "/call/group/leave": {
      run: async (req, _res, _url, send) => send(200, this.leave(await readJson(req))),
    },
    "/call/group/events": { run: (_req, res, url, send) => this.events(res, url, send) },
    "/call/group/share": {
      run: async (req, _res, _url, send) => send(200, this.share(await readJson(req))),
    },
    "/call/group/mute-all": {
      loopback: true,
      run: async (req, _res, _url, send) => send(200, this.muteAll(await readJson(req))),
    },
    "/call/group/end": {
      loopback: true,
      run: async (req, _res, _url, send) => send(200, this.endLocal(await readJson(req))),
    },
    "/call/group/state": {
      loopback: true,
      run: (_req, _res, _url, send) => send(200, { call: this.state() }),
    },
  };

  async handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, loopback: boolean): Promise<boolean> {
    const route = this.routes[url.pathname];
    if (!url.pathname.startsWith("/call/group/")) return false;
    const send: Send = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(payload));
    };
    if (!route) {
      send(404, { error: "not found" });
      return true;
    }
    if (route.loopback && !loopback) {
      send(403, { error: "loopback only" });
      return true;
    }
    try {
      await route.run(req, res, url, send);
    } catch (err) {
      send(400, { error: (err as Error).message });
    }
    return true;
  }

  private identity(): PeerIdentity {
    return identityOf(this.opts.nodeId, this.opts.cfg);
  }

  startRelay(
    callId: string,
    title: string,
    guest: { nodeId: string; nickname: string; addr: string; port: number },
  ): { host: Record<string, unknown>; guest: Record<string, unknown> } {
    const existing = this.sessions.get(callId);
    if (existing) return { host: this.creds(existing, this.opts.nodeId), guest: this.creds(existing, guest.nodeId) };
    const session: GroupSession = {
      callId,
      groupId: `relay:${callId}`,
      title: title || "语音通话",
      hostNodeId: this.opts.nodeId,
      hostAddr: lanAddress(),
      hostPort: this.opts.cfg.port,
      members: new Map(),
      state: "active",
      relay: true,
      createdAt: Date.now(),
      startedAt: Date.now(),
    };
    const hostToken = randomBytes(32).toString("base64url");
    const guestToken = randomBytes(32).toString("base64url");
    session.members.set(
      this.opts.nodeId,
      this.newMember(this.opts.nodeId, this.opts.cfg.nickname, "127.0.0.1", this.opts.cfg.port, hostToken, "joined"),
    );
    session.members.set(
      guest.nodeId,
      this.newMember(guest.nodeId, guest.nickname, guest.addr, guest.port, guestToken, "ringing"),
    );
    this.sessions.set(callId, session);
    this.emitAll(session, "roster", this.roster(session), this.opts.nodeId);
    this.startTick(session);
    return { host: this.creds(session, this.opts.nodeId), guest: this.creds(session, guest.nodeId) };
  }

  endRelay(callId: string): void {
    const session = this.sessions.get(callId);
    if (session) this.end(session, "hangup");
  }

  private async start(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const groupId = text(body.group);
    const title = text(body.title) || "群通话";
    const ids = Array.isArray(body.members) ? body.members.map(String) : [];
    if (!groupId) throw new Error("缺少群");
    if (ids.filter((id) => id !== this.opts.nodeId).length + 1 > MAX_PARTICIPANTS) {
      throw new Error(`群人数超过上限（最多 ${MAX_PARTICIPANTS} 人）`);
    }
    const session: GroupSession = {
      callId: randomUUID(),
      groupId,
      title,
      hostNodeId: this.opts.nodeId,
      hostAddr: lanAddress(),
      hostPort: this.opts.cfg.port,
      members: new Map(),
      state: "active",
      createdAt: Date.now(),
      startedAt: Date.now(),
    };
    const hostToken = randomBytes(32).toString("base64url");
    session.members.set(
      this.opts.nodeId,
      this.newMember(this.opts.nodeId, this.opts.cfg.nickname, "127.0.0.1", this.opts.cfg.port, hostToken, "joined"),
    );
    const invited: string[] = [];
    for (const nodeId of ids) {
      if (nodeId === this.opts.nodeId) continue;
      const peer = this.opts.discovery.byId(nodeId);
      if (!peer || (peer.capabilities && !peer.capabilities.includes(CALL_CAPABILITY))) continue;
      const token = randomBytes(32).toString("base64url");
      session.members.set(
        nodeId,
        this.newMember(nodeId, peer.nickname || nodeId, peer.addr, peer.port, token, "ringing"),
      );
      invited.push(nodeId);
    }
    this.sessions.set(session.callId, session);
    this.append(session, "active");
    this.persist();
    this.emitAll(session, "roster", this.roster(session), this.opts.nodeId);
    await Promise.all(invited.map((nodeId) => this.invite(session, nodeId, groupId, title)));
    this.startTick(session);
    return this.creds(session, this.opts.nodeId);
  }

  private newMember(
    nodeId: string,
    nickname: string,
    addr: string,
    port: number,
    token: string,
    state: GroupMember["state"],
  ): GroupMember {
    return {
      nodeId,
      nickname,
      addr,
      port,
      token,
      state,
      level: 0,
      spokeAt: 0,
      events: [],
      seq: 0,
      waiters: new Set(),
      slots: [],
      away: false,
    };
  }

  private async invite(session: GroupSession, nodeId: string, groupId: string, title: string): Promise<void> {
    const member = session.members.get(nodeId);
    if (!member) return;
    try {
      await this.send(member.addr, member.port, "/call/invite", {
        callId: session.callId,
        token: member.token,
        hostAddr: session.hostAddr,
        hostPort: session.hostPort,
        mode: "group",
        group: { id: groupId, title, members: this.roster(session) },
        from: this.identity(),
      });
    } catch (err) {
      member.state = "left";
      this.opts.log(`群通话邀请 ${nodeId} 失败：${(err as Error).message}`);
      this.emitAll(session, "roster", this.roster(session), this.opts.nodeId);
      this.persist();
    }
  }

  private creds(session: GroupSession, nodeId: string): Record<string, unknown> {
    const member = session.members.get(nodeId)!;
    return {
      callId: session.callId,
      token: member.token,
      nodeId,
      mode: "group",
      signalUrl: `http://${session.hostAddr}:${session.hostPort}`,
      group: { id: session.groupId, title: session.title },
      title: session.title,
      role: nodeId === session.hostNodeId ? "host" : "guest",
      hostPresent: session.members.get(session.hostNodeId)?.away !== true,
      participants: this.roster(session),
      startedAt: session.startedAt ?? session.createdAt,
      muted: true,
      shareTier: shareTier([...session.members.values()].filter((m) => m.state === "joined").length),
      peer: { nodeId: session.hostNodeId, nickname: session.title },
    };
  }

  private roster(session: GroupSession): { nodeId: string; nickname: string; state: string }[] {
    return [...session.members.values()]
      .filter((m) => m.state !== "left" && !m.away)
      .map((m) => ({ nodeId: m.nodeId, nickname: m.nickname, state: m.state }));
  }

  private member(session: GroupSession | undefined, token: string, nodeId: string): GroupMember | null {
    if (!session?.members) return null;
    const member = session.members.get(nodeId);
    return member?.token === token ? member : null;
  }

  private async offer(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const session = this.sessions.get(text(body.callId));
    const member = this.member(session, text(body.token), text(body.nodeId));
    if (!session || !member) throw new Error("bad token");
    if (session.state === "ended" || member.state === "left") throw new Error("已不在会议");
    const joined = [...session.members.values()].filter((item) => item.state === "joined").length;
    if (member.state === "ringing" && joined >= MAX_PARTICIPANTS) {
      member.state = "left";
      this.persist();
      this.emitAll(session, "roster", this.roster(session), this.opts.nodeId);
      throw new Error(`会议人数已满（最多 ${MAX_PARTICIPANTS} 人）`);
    }
    if (member.pc) {
      void member.pc.close();
      member.pc = undefined;
    }
    // 重新协商会换一条 PC：旧 PC 上的轨道身份全部作废，转发缓存必须一起清掉，
    // 否则 forwardScreen 会以为「已经设置过」而跳过新 PC 的 replaceTrack。
    member.forwardedVideo = undefined;
    member.forwardedAudio = undefined;
    const media = this.opts.cfg.media;
    const pc = new RTCPeerConnection({
      iceServers: [],
      ...(media?.explicit ? { icePortRange: [media.portMin, media.portMax] } : {}),
    });
    member.pc = pc;
    pc.onTrack.subscribe((track) => {
      const index = member.pc?.getTransceivers().findIndex((tx) => tx.receiver.track === track) ?? -1;
      if (track.kind === "video") {
        member.videoTrack = track;
        if (session.screenNode === member.nodeId) {
          session.screenTrack = track;
          this.forwardScreen(session);
        }
        return;
      }
      if (index === SLOTS + 2) {
        // 共享声槽位：只在共享者身上取，再由 SFU 塞进每个人的同一路 sender。
        member.screenAudioTrack = track;
        if (session.screenNode === member.nodeId && session.screenAudioTrack !== track) {
          session.screenAudioTrack = track;
          this.forwardScreen(session);
        }
        return;
      }
      member.track = track;
      track.onReceiveRtp.subscribe((_rtp, extensions) => {
        member.spokeAt = Date.now();
        const ext: unknown = extensions?.["urn:ietf:params:rtp-hdrext:ssrc-audio-level"];
        const level = typeof ext === "number" ? ext : (ext as { level?: unknown } | undefined)?.level;
        if (typeof level === "number") member.level = Math.max(0, 127 - level);
      });
    });
    await pc.setRemoteDescription({ type: "offer", sdp: text(body.sdp) });
    this.orient(pc);
    const answer = await member.pc.createAnswer();
    await member.pc.setLocalDescription(answer);
    if (member.state === "ringing") {
      member.state = "joined";
      session.startedAt ??= Date.now();
      this.emitAll(session, "joined", this.roster(session), member.nodeId);
    }
    this.restoreHost(session, member);
    this.assign(session);
    this.forwardScreen(session);
    this.persist();
    return { sdp: member.pc.localDescription?.sdp ?? "", participants: this.roster(session) };
  }

  /** 预协商的 7 路麦克风槽 + 视频 + 共享声：方向固定，之后只 replaceTrack。 */
  private orient(pc: RTCPeerConnection): void {
    const txs = pc.getTransceivers();
    for (const tx of txs.slice(1, SLOTS + 1)) tx.direction = "sendonly";
    if (txs[SLOTS + 1]) txs[SLOTS + 1].direction = "sendrecv";
    if (txs[SLOTS + 2]) txs[SLOTS + 2].direction = "sendrecv";
  }

  private joined(body: Record<string, unknown>): Record<string, unknown> {
    const session = this.sessions.get(text(body.callId));
    const member = this.member(session, text(body.token), text(body.nodeId));
    if (session && member?.state === "ringing") {
      member.state = "joined";
      session.startedAt ??= Date.now();
      this.emitAll(session, "joined", this.roster(session), member.nodeId);
    }
    return { ok: true };
  }

  private leave(body: Record<string, unknown>): Record<string, unknown> {
    const session = this.sessions.get(text(body.callId));
    const member = this.member(session, text(body.token), text(body.nodeId));
    if (!session || !member) return { ok: true };
    if (member.nodeId === session.hostNodeId) {
      // 主持人关页 / 挂断不等于结束会议：保留成员与 token，其他成员继续。
      member.away = true;
      void member.pc?.close();
      member.pc = undefined;
      member.track = undefined;
      member.forwardedVideo = undefined;
      member.forwardedAudio = undefined;
      member.slots = [];
      if (session.screenNode === member.nodeId) this.stopScreen(session, member.nodeId, "left");
      this.emitAll(session, "host-left", {}, member.nodeId);
      this.persist();
      if (!this.hasAudience(session)) this.end(session, "hangup");
      return { ok: true };
    }
    member.state = "left";
    void member.pc?.close();
    member.pc = undefined;
    member.track = undefined;
    member.forwardedVideo = undefined;
    member.forwardedAudio = undefined;
    if (session.screenNode === member.nodeId) this.stopScreen(session, member.nodeId, "left");
    this.emitAll(session, "left", this.roster(session), member.nodeId);
    this.assign(session);
    if (!session.relay) this.append(session, "active");
    this.persist();
    if (!this.hasAudience(session)) this.end(session, "hangup");
    return { ok: true };
  }

  private muteAll(body: Record<string, unknown>): Record<string, unknown> {
    const session = this.sessions.get(text(body.callId));
    if (!session) throw new Error("没有这个会议");
    this.emitAll(session, "mute-all", { mute: true }, this.opts.nodeId);
    return { ok: true };
  }

  private endLocal(body: Record<string, unknown>): Record<string, unknown> {
    const session = this.sessions.get(text(body.callId));
    if (!session) return { ok: true };
    if (text(body.nodeId) && text(body.nodeId) !== session.hostNodeId) throw new Error("只有主持人能结束");
    this.end(session, "hangup");
    return { ok: true };
  }

  private end(session: GroupSession, reason: CallPayload["reason"]): void {
    if (session.state === "ended") return;
    session.state = "ended";
    session.endedAt = Date.now();
    if (session.timer) clearTimeout(session.timer);
    if (session.tick) clearInterval(session.tick);
    if (!session.relay) this.append(session, "ended", reason);
    this.persist();
    this.emitAll(session, "ended", { reason }, this.opts.nodeId);
    if (session.relay) {
      for (const member of session.members.values()) {
        if (member.nodeId !== this.opts.nodeId) {
          void this.send(member.addr, member.port, "/call/end", {
            callId: session.callId,
            token: member.token,
            from: this.opts.nodeId,
            state: "ended",
            reason,
          }).catch(() => undefined);
        }
        void member.pc?.close();
        member.pc = undefined;
      }
      this.sessions.delete(session.callId);
      return;
    }
    this.opts.onEnded?.(session.callId);
    for (const member of session.members.values()) {
      if (member.state !== "left" && member.nodeId !== this.opts.nodeId) {
        void this.send(member.addr, member.port, "/call/end", {
          callId: session.callId,
          token: member.token,
          from: this.opts.nodeId,
          state: "ended",
          reason,
        }).catch(() => undefined);
      }
      void member.pc?.close();
      member.pc = undefined;
    }
    this.sessions.delete(session.callId);
  }

  private async events(res: http.ServerResponse, url: URL, send: Send): Promise<void> {
    const session = this.sessions.get(url.searchParams.get("callId") ?? "");
    const member = this.member(session, url.searchParams.get("token") ?? "", url.searchParams.get("nodeId") ?? "");
    if (!session || !member) return send(403, { error: "bad token" });
    const since = Number(url.searchParams.get("since")) || 0;
    const reply = (): void => {
      const events = member.events.filter((e) => e.seq > since);
      send(200, { events, next: events.length ? events[events.length - 1].seq : since });
    };
    if (member.events.some((e) => e.seq > since)) return reply();
    await new Promise<void>((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        member.waiters.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, 25_000);
      member.waiters.add(wake);
      timer.unref?.();
      res.on("close", wake);
    });
    if (!res.writableEnded) reply();
  }

  private emitAll(session: GroupSession, type: string, data: unknown, from: string): void {
    for (const member of session.members.values()) {
      if (member.state === "left") continue;
      member.events.push({ seq: ++member.seq, type, from, at: Date.now(), data });
      if (member.events.length > EVENT_KEEP) member.events.splice(0, member.events.length - EVENT_KEEP);
      for (const wake of member.waiters) wake();
      member.waiters.clear();
    }
  }

  private startTick(session: GroupSession): void {
    session.tick = setInterval(() => {
      if (session.state === "ended") return;
      for (const member of session.members.values()) member.level *= 0.75;
      this.assign(session);
    }, 250);
    session.tick.unref?.();
    session.timer = setTimeout(() => this.end(session, "timeout"), 24 * 60 * 60 * 1000);
    session.timer.unref?.();
  }

  /** 给每个参与者重新分配 6 个转发槽：最响的 6 个人（排除自己）。 */
  private assign(session: GroupSession): void {
    const now = Date.now();
    const audible = [...session.members.values()]
      .filter((m) => m.state === "joined" && m.track && (m.level > 3 || now - m.spokeAt < 2000))
      .sort((a, b) => b.level - a.level || b.spokeAt - a.spokeAt);
    for (const sub of session.members.values()) {
      const pc = sub.pc;
      if (!pc) continue;
      const top = audible.filter((m) => m.nodeId !== sub.nodeId).slice(0, SLOTS);
      const senders = pc
        .getTransceivers()
        .slice(1, SLOTS + 1)
        .map((tx) => tx.sender);
      const wanted = Array.from({ length: SLOTS }, (_, i) => top[i]?.nodeId ?? "");
      const changed =
        wanted.join(",") !== sub.slots.join(",") ||
        senders.some((sender, i) => (top[i]?.track ?? null) !== sender.track);
      if (changed) {
        sub.slots = wanted;
        void Promise.all(
          senders.map(async (sender, i) => {
            const member = top[i];
            try {
              await sender.replaceTrack(member?.track ?? null);
            } catch (err) {
              this.opts.log(`转发槽 ${i + 1} 切换失败：${(err as Error).message}`);
            }
          }),
        );
      }
    }
    this.forwardScreen(session);
    this.syncQuality(session);
    const speakers = audible.slice(0, SLOTS).map((m) => m.nodeId);
    const last = session.lastSpeakers ?? "";
    if (speakers.join(",") !== last) {
      session.lastSpeakers = speakers.join(",");
      this.emitAll(session, "active-speakers", { speakers }, this.opts.nodeId);
    }
  }

  /** 共享槽位：把同一路屏幕视频/声音塞进每个人已预协商的 sender，不重新协商、不重编码。 */
  private forwardScreen(session: GroupSession): void {
    const track = session.screenTrack ?? null;
    const audio = session.screenAudioTrack ?? null;
    for (const member of session.members.values()) {
      const pc = member.pc;
      if (!pc) continue;
      const mine = session.screenNode === member.nodeId;
      const video = mine ? null : track;
      const sender = pc.getTransceivers()[SLOTS + 1]?.sender;
      if (sender && member.forwardedVideo !== video) {
        member.forwardedVideo = video;
        void sender.replaceTrack(video).catch(() => (member.forwardedVideo = undefined));
      }
      const audioSender = pc.getTransceivers()[SLOTS + 2]?.sender;
      const sound = mine ? null : audio;
      if (audioSender && member.forwardedAudio !== sound) {
        member.forwardedAudio = sound;
        void audioSender.replaceTrack(sound).catch(() => (member.forwardedAudio = undefined));
      }
    }
  }

  shareRequest(body: Record<string, unknown>): Record<string, unknown> {
    return this.share(body);
  }

  private share(body: Record<string, unknown>): Record<string, unknown> {
    const session = this.sessions.get(text(body.callId));
    const member = this.member(session, text(body.token), text(body.nodeId));
    if (!session || !member) throw new Error("bad token");
    if (session.state !== "active") throw new Error("会议已结束");
    if (body.on === false) {
      this.stopBy(session, member, body.force === true);
      return { ok: true };
    }
    if (session.screenNode && session.screenNode !== member.nodeId) throw new Error("有人正在共享");
    if (session.screenNode) this.syncShareAudio(session, member, body.audio === true);
    else this.beginShare(session, member, body.audio === true);
    return { ok: true };
  }

  private stopBy(session: GroupSession, member: GroupMember, force: boolean): void {
    if (session.screenNode !== member.nodeId && !(force && member.nodeId === session.hostNodeId)) {
      throw new Error("只有共享者或主持人能停止共享");
    }
    const who = session.screenNode;
    if (who) this.stopScreen(session, who, force ? "host" : "stop");
  }

  private syncQuality(session: GroupSession): void {
    if (!session.screenNode) return;
    const joined = [...session.members.values()].filter((m) => m.state === "joined").length;
    const tier = shareTier(joined);
    if (session.screenTier === tier) return;
    session.screenTier = tier;
    this.emitAll(session, "share-quality", { tier }, this.opts.nodeId);
  }

  private beginShare(session: GroupSession, member: GroupMember, audio: boolean): void {
    session.screenNode = member.nodeId;
    session.screenTrack = member.videoTrack;
    session.screenAudioTrack = audio ? member.screenAudioTrack : undefined;
    this.emitAll(session, "share-started", this.screenState(session), member.nodeId);
    this.forwardScreen(session);
    this.syncQuality(session);
  }

  /** 共享中切换「共享声音」：只换声槽，不动视频。 */
  private syncShareAudio(session: GroupSession, member: GroupMember, audio: boolean): void {
    session.screenAudioTrack = audio ? member.screenAudioTrack : undefined;
    this.forwardScreen(session);
  }

  private screenState(session: GroupSession): { nodeId: string; nickname: string } {
    const member = session.members.get(session.screenNode ?? "");
    return { nodeId: member?.nodeId ?? "", nickname: member?.nickname ?? "" };
  }

  private stopScreen(session: GroupSession, nodeId: string, reason: string): void {
    if (session.screenNode !== nodeId) return;
    const who = session.screenNode;
    session.screenNode = undefined;
    session.screenTrack = undefined;
    session.screenAudioTrack = undefined;
    session.screenTier = undefined;
    this.forwardScreen(session);
    this.emitAll(session, "share-ended", { by: who, reason }, who);
  }

  private snapshot(session: GroupSession): PersistedGroupCall {
    return {
      callId: session.callId,
      groupId: session.groupId,
      title: session.title,
      hostNodeId: session.hostNodeId,
      hostAddr: session.hostAddr,
      hostPort: session.hostPort,
      createdAt: session.createdAt,
      ...(session.startedAt ? { startedAt: session.startedAt } : {}),
      members: [...session.members.values()].map((m) => ({
        nodeId: m.nodeId,
        nickname: m.nickname,
        addr: m.addr,
        port: m.port,
        token: m.token,
        state: m.state,
        away: m.away,
      })),
    };
  }

  /** 进行中的会议快照：崩溃 / 重启后靠它把幽灵会议对账掉。 */
  private persist(): void {
    const calls = [...this.sessions.values()]
      .filter((s) => s.state === "active" && !s.relay)
      .map((s) => this.snapshot(s));
    const file = statePath(CALLS_FILE);
    const tmp = `${file}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, calls }), "utf8");
      fs.renameSync(tmp, file);
    } catch (err) {
      this.opts.log(`群通话状态落盘失败：${(err as Error).message}`);
    }
  }

  private reconcileOnBoot(): void {
    let file: PersistedGroupCall[] = [];
    try {
      const raw = JSON.parse(fs.readFileSync(statePath(CALLS_FILE), "utf8")) as { calls?: PersistedGroupCall[] };
      if (Array.isArray(raw.calls)) file = raw.calls;
    } catch {
      /* 没有文件 = 没有未完成的会议 */
    }
    const { interrupted, untracked } = reconcileGroupCalls(file, this.sessions.keys());
    for (const call of interrupted) this.appendInterrupted(call);
    if (interrupted.length) this.opts.log(`对账：${interrupted.length} 个群通话标记为已中断`);
    if (untracked.length) this.opts.log(`对账：${untracked.length} 个活会话没进状态文件，已补落盘`);
    this.persist();
  }

  private appendInterrupted(call: PersistedGroupCall): void {
    const endedAt = Date.now();
    const duration = Math.max(0, Math.floor((endedAt - (call.startedAt ?? call.createdAt)) / 1000));
    const payload: CallPayload = {
      callId: call.callId,
      mode: "group",
      state: "ended",
      host: call.hostNodeId,
      title: call.title,
      startedAt: call.startedAt ?? call.createdAt,
      endedAt,
      reason: "interrupted",
      participants: call.members.map((m) => ({ nodeId: m.nodeId, nickname: m.nickname })),
    };
    const entry: Entry = {
      id: randomUUID(),
      at: endedAt,
      from: this.identity(),
      to: { kind: "group", id: call.groupId },
      kind: "call",
      text: `群通话 ${durationText(duration)}`,
      call: payload,
    };
    try {
      this.opts.history.append(call.groupId, entry);
    } catch (err) {
      this.opts.log(`对账记录落盘失败：${(err as Error).message}`);
    }
  }

  private append(session: GroupSession, state: CallPayload["state"], reason?: CallPayload["reason"]): void {
    const at = session.endedAt ?? Date.now();
    const duration = Math.max(0, Math.floor((at - (session.startedAt ?? session.createdAt)) / 1000));
    const call: CallPayload = {
      callId: session.callId,
      mode: "group",
      state,
      host: session.hostNodeId,
      title: session.title,
      startedAt: session.startedAt ?? session.createdAt,
      ...(session.endedAt ? { endedAt: session.endedAt } : {}),
      ...(reason ? { reason } : {}),
      participants: this.roster(session).map((m) => ({ nodeId: m.nodeId, nickname: m.nickname })),
    };
    const entry: Entry = {
      id: randomUUID(),
      at,
      from: this.identity(),
      to: { kind: "group", id: session.groupId },
      kind: "call",
      text: state === "ended" ? `群通话 ${durationText(duration)}` : "群通话",
      call,
    };
    try {
      this.opts.history.append(session.groupId, entry);
    } catch (err) {
      this.opts.log(`群通话记录落盘失败：${(err as Error).message}`);
    }
  }

  async startGroup(group: string, title: string, members: string[]): Promise<Record<string, unknown>> {
    return this.start({ group, title, members });
  }

  async offerFrom(
    callId: string,
    token: string,
    nodeId: string,
    sdp: string,
  ): Promise<{ sdp: string; participants: unknown }> {
    return (await this.offer({ callId, token, nodeId, sdp })) as { sdp: string; participants: unknown };
  }

  leaveBy(callId: string, token: string, nodeId: string): Promise<void> {
    this.leave({ callId, token, nodeId });
    return Promise.resolve();
  }

  private restoreHost(session: GroupSession, member: GroupMember): void {
    if (member.nodeId !== session.hostNodeId || !member.away) return;
    member.away = false;
    this.emitAll(session, "host-back", {}, member.nodeId);
  }

  private hasAudience(session: GroupSession): boolean {
    return [...session.members.values()].some((m) => m.state === "joined" && !m.away);
  }

  rosterOf(callId: string): { nodeId: string; nickname: string; state: string }[] | null {
    const session = this.sessions.get(callId);
    return session ? this.roster(session) : null;
  }

  state(): Record<string, unknown> | null {
    const session = [...this.sessions.values()].find(
      (s) => s.state === "active" && s.members.get(this.opts.nodeId)?.state !== "left",
    );
    if (!session) return null;
    return this.creds(session, this.opts.nodeId);
  }

  private async send(addr: string, port: number, path: string, body: unknown): Promise<void> {
    const res = await fetch(`http://${addr}:${port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error((await res.text().catch(() => "")) || `HTTP ${res.status}`);
  }
}
