import { randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import { canEndCall, endReason, endState, identityOf, lanAddress, readJson, signalData, text } from "./call-util.ts";
import { appendDirect, appendGroup } from "./call-history.ts";
import { startRelay as startRelaySession } from "./call-relay.ts";
import { CALL_CAPABILITY, type Discovery } from "./discovery.ts";
import type { CallPayload, History, PeerIdentity } from "./history.ts";
import type { PeerConfig } from "./config.ts";
import { GroupCallService, shareTier } from "./group-call.ts";
import { proxyGroupEvents } from "./group-events-proxy.ts";
import { armCallerRing, armRing } from "./call-ring.ts";
import { EVENT_KEEP, INVITE_MAX, INVITE_WINDOW_MS, MAX_SESSIONS, SESSION_KEEP_MS } from "./call-constants.ts";
import { declineCallState, settledCallState, type CallSession } from "./call-types.ts";
type Send = (status: number, body: unknown) => void;
type Route = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  send: Send,
  loopback: boolean,
) => Promise<boolean> | boolean;
/**
 * 1:1 通话的最小信令面（#972）。
 *
 * 媒体完全不经过这里：页面之间用 WebRTC 直连，这个服务只保存 token、事件和两边的历史。
 * 长轮询最多挂 25 秒，所以页面直连 peer，不走桥（桥的请求 4 秒就掐断）。
 */
export class CallService {
  private sessions = new Map<string, CallSession>();
  private readonly group: GroupCallService;
  /** 同一对节点短时间重复呼叫的限流（#973）：只记发起时刻。 */
  private lastStart = new Map<string, number>();
  /** 来电限流：同一个局域网地址 10 秒内最多发起 6 次。 */
  private inviteLog = new Map<string, number[]>();
  constructor(
    private readonly opts: {
      nodeId: string;
      cfg: PeerConfig;
      dnd: () => boolean;
      discovery: Discovery;
      history: History;
      bridgePort: number;
      log: (msg: string) => void;
    },
  ) {
    this.group = new GroupCallService({
      nodeId: opts.nodeId,
      cfg: opts.cfg,
      discovery: opts.discovery,
      history: opts.history,
      log: opts.log,
      onEnded: (callId) => {
        const session = this.sessions.get(callId);
        if (session?.mode === "group") this.finish(session, "ended", "hangup");
      },
    });
  }
  private emit(session: CallSession, type: string, from: string, data?: unknown): void {
    session.events.push({ seq: ++session.seq, type, from, at: Date.now(), ...(data === undefined ? {} : { data }) });
    if (session.events.length > EVENT_KEEP) session.events.splice(0, session.events.length - EVENT_KEEP);
    for (const wake of session.waiters) wake();
    session.waiters.clear();
  }
  /** 信令的对端：主叫发给自己记的被叫，被叫发给来电的主机；缺地址就不发。 */
  private sessionPeer(session: CallSession): { addr: string; port: number } | null {
    const addr = session.role === "host" ? session.peerAddr : session.hostAddr;
    const port = session.role === "host" ? session.peerPort : session.hostPort;
    return addr && port ? { addr, port } : null;
  }

  private relay(session: CallSession, kind: string, data: Record<string, unknown>): void {
    const peer = this.sessionPeer(session);
    if (!peer) return;
    const token = session.tokens.get(this.opts.nodeId) ?? "";
    void this.send(peer.addr, peer.port, "/call/signal", {
      callId: session.callId,
      token,
      nodeId: this.opts.nodeId,
      kind,
      ...data,
    }).catch(() => undefined);
  }
  private auth(session: CallSession | undefined, token: string, nodeId: string): CallSession | null {
    if (!session || !token || !nodeId) return null;
    return session.tokens.get(nodeId) === token ? session : null;
  }
  private historyDeps() {
    return { history: this.opts.history, identity: identityOf(this.opts.nodeId, this.opts.cfg) };
  }

  private async send<T = unknown>(addr: string, port: number, path: string, body: unknown): Promise<T> {
    const res = await fetch(`http://${addr}:${port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(text.slice(0, 160) || `HTTP ${res.status}`);
    }
    return (await res.json().catch(() => ({}))) as T;
  }

  private async pushRing(session: CallSession, fromAddr: string, event = "ring"): Promise<void> {
    try {
      await this.send("127.0.0.1", this.opts.bridgePort, "/api/peer/call/push", {
        event,
        callId: session.callId,
        from: { nodeId: session.hostNodeId, nickname: session.title, addr: fromAddr },
        title: session.title,
        mode: session.mode,
        dnd: this.opts.dnd(),
      });
    } catch (err) {
      // 桥没起来不影响通话本身：页面开着时还能从本地状态拿到来电。
      this.opts.log(`来电推送失败：${(err as Error).message}`);
    }
  }

  async start(peerNodeId: string, title: string): Promise<Record<string, unknown>> {
    if (!peerNodeId || peerNodeId === this.opts.nodeId) throw new Error("不能呼叫自己");
    const peer = this.opts.discovery.byId(peerNodeId);
    if (!peer) throw new Error("对方不在线");
    if (peer.capabilities && !peer.capabilities.includes(CALL_CAPABILITY)) throw new Error("对方版本不支持通话");
    if (Date.now() - (this.lastStart.get(peerNodeId) ?? 0) < 10_000) throw new Error("呼叫太频繁，请稍后再试");
    const callId = randomUUID();
    const hostToken = randomBytes(32).toString("base64url");
    const guestToken = randomBytes(32).toString("base64url");
    const hostAddr = lanAddress();
    const session: CallSession = {
      callId,
      mode: "direct",
      role: "host",
      title: title || peer.nickname || "语音通话",
      peerName: peer.nickname || "语音通话",
      peerNodeId,
      peerAddr: peer.addr,
      peerPort: peer.port,
      hostNodeId: this.opts.nodeId,
      hostAddr,
      hostPort: this.opts.cfg.port,
      tokens: new Map([
        [this.opts.nodeId, hostToken],
        [peerNodeId, guestToken],
      ]),
      events: [],
      seq: 0,
      waiters: new Set(),
      state: "ringing",
      createdAt: Date.now(),
    };
    this.sessions.set(callId, session);
    armCallerRing(
      session,
      peer.addr,
      Number(peer.port),
      guestToken,
      this.opts.nodeId,
      (addr, port, path, data) => this.send(addr, port, path, data),
      (state, reason) => this.finish(session, state, reason),
    );
    try {
      await this.send(peer.addr, peer.port, "/call/invite", {
        callId,
        token: guestToken,
        hostAddr,
        hostPort: this.opts.cfg.port,
        hostToken,
        from: identityOf(this.opts.nodeId, this.opts.cfg),
      });
    } catch (err) {
      this.sessions.delete(callId);
      if (session.timer) clearTimeout(session.timer);
      throw new Error(`邀请失败：${(err as Error).message}`, { cause: err });
    }
    this.lastStart.set(peerNodeId, Date.now());
    return {
      callId,
      token: hostToken,
      nodeId: this.opts.nodeId,
      signalUrl: `http://${hostAddr}:${this.opts.cfg.port}`,
      peer: { nodeId: peer.nodeId, nickname: peer.nickname },
    };
  }

  async startGroup(group: string, title: string, members: string[]): Promise<Record<string, unknown>> {
    const data = await this.group.startGroup(group, title, members);
    const callId = text(data.callId);
    const token = text(data.token);
    const session: CallSession = {
      callId,
      mode: "group",
      group: { id: group, title: title || "群通话" },
      role: "host",
      title: title || "群通话",
      peerName: title || "群通话",
      peerNodeId: this.opts.nodeId,
      hostNodeId: this.opts.nodeId,
      hostAddr: lanAddress(),
      hostPort: this.opts.cfg.port,
      tokens: new Map([[this.opts.nodeId, token]]),
      events: [],
      seq: 0,
      waiters: new Set(),
      state: "active",
      createdAt: Date.now(),
      startedAt: Date.now(),
    };
    this.sessions.set(callId, session);
    return this.groupCreds(session);
  }

  /** 1:1 直连 8 秒没建立：切到本机 SFU 中转。 */
  async startRelay(callId: string): Promise<Record<string, unknown>> {
    const session = this.sessions.get(callId);
    if (!session) throw new Error("没有这个通话");
    return startRelaySession(
      { session, group: this.group, discovery: this.opts.discovery, send: this.send.bind(this) },
      callId,
    );
  }

  async acceptLocal(callId: string): Promise<Record<string, unknown>> {
    const session = this.sessions.get(callId);
    if (!session) throw new Error("没有这个来电");
    if (session.role !== "guest" || session.state !== "ringing") throw new Error("没有这个来电");
    if (this.opts.dnd()) throw new Error("勿扰模式");
    session.state = "active";
    session.startedAt = Date.now();
    this.emit(session, "accepted", this.opts.nodeId);
    try {
      if (session.mode === "group") {
        await this.send(session.hostAddr, session.hostPort, "/call/group/joined", {
          callId,
          token: session.tokens.get(this.opts.nodeId),
          nodeId: this.opts.nodeId,
        });
        return this.groupCreds(session);
      }
      await this.send(session.hostAddr, session.hostPort, "/call/accept", {
        callId,
        token: session.tokens.get(this.opts.nodeId),
        from: identityOf(this.opts.nodeId, this.opts.cfg),
      });
    } catch (err) {
      // 主叫已超时或回执丢失：本地不能停在 active，否则 busy 会一直挡后续来电。
      this.finish(session, "failed", "error");
      throw err;
    }
    return {
      callId,
      token: session.tokens.get(this.opts.nodeId),
      nodeId: this.opts.nodeId,
      signalUrl: `http://${session.hostAddr}:${session.hostPort}`,
      peer: { nodeId: session.hostNodeId, nickname: session.title },
    };
  }

  declineLocal(callId: string, reason: CallPayload["reason"]): void {
    const session = this.sessions.get(callId);
    if (!session) return;
    if (session.role !== "guest" || session.state !== "ringing") return;
    this.finish(session, declineCallState(reason ?? ""), reason);
    if (session.mode === "group") {
      void this.send(session.hostAddr, session.hostPort, "/call/group/leave", {
        callId,
        token: session.tokens.get(this.opts.nodeId),
        nodeId: this.opts.nodeId,
      }).catch(() => undefined);
      return;
    }
    void this.send(session.hostAddr, session.hostPort, "/call/accept", {
      callId,
      token: session.tokens.get(this.opts.nodeId),
      from: identityOf(this.opts.nodeId, this.opts.cfg),
      decline: reason ?? "declined",
    }).catch(() => undefined);
  }
  private groupCreds(session: CallSession): Record<string, unknown> {
    if (session.relayCreds) return { ...session.relayCreds, relay: true };
    const participants = this.group.rosterOf(session.callId) ?? session.group?.participants;
    return {
      callId: session.callId,
      token: session.tokens.get(this.opts.nodeId),
      nodeId: this.opts.nodeId,
      mode: "group",
      signalUrl: `http://${session.hostAddr}:${session.hostPort}`,
      group: session.group,
      participants,
      title: session.title,
      role: session.role,
      hostPresent:
        session.role === "host" || !participants || participants.some((p) => p.nodeId === session.hostNodeId),
      startedAt: session.startedAt ?? session.createdAt,
      muted: true,
      shareTier: shareTier((participants ?? []).filter((p) => p.state !== "left").length),
      peer: { nodeId: session.hostNodeId, nickname: session.title },
    };
  }

  private finish(session: CallSession, state: CallPayload["state"], reason?: CallPayload["reason"]): void {
    if (settledCallState(session.state)) return;
    if (session.timer) clearTimeout(session.timer);
    session.state = state;
    session.endedAt = Date.now();
    session.reason = reason;
    this.emit(session, "ended", this.opts.nodeId, { state, reason });
    setTimeout(() => {
      if (settledCallState(session.state)) this.sessions.delete(session.callId);
    }, SESSION_KEEP_MS).unref?.();
    if (session.relay) {
      if (session.role === "host") this.group.endRelay(session.callId);
    } else if (session.mode === "group") {
      // 群通话历史由发起者的 SFU 统一落盘（成员离开时它写 active/ended）；本机只给客人留一份。
      if (session.role === "guest") appendGroup(this.historyDeps(), session, state, reason);
      return;
    }
    appendDirect(
      this.historyDeps(),
      session.role === "guest" ? session.hostNodeId : session.peerNodeId,
      state,
      session,
      reason,
    );
  }

  /** 由 http.ts 在 `/call/*` 上调用；返回 false 表示不是通话路由。 */
  async handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, loopback: boolean): Promise<boolean> {
    if (!url.pathname.startsWith("/call/")) return false;
    if (url.pathname === "/call/group/events") {
      const session = this.sessions.get(url.searchParams.get("callId") ?? "");
      if (session?.mode === "group" && session.role === "guest") {
        await proxyGroupEvents(session.hostAddr, session.hostPort, res, url.searchParams.toString());
        return true;
      }
    }
    if (url.pathname.startsWith("/call/group/")) return this.group.handle(req, res, url, loopback);
    const send: Send = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(payload));
    };
    const route = this.routes()[url.pathname];
    if (!route) return (send(404, { error: "not found" }), true);
    try {
      return await route.call(this, req, res, url, send, loopback);
    } catch (err) {
      send(400, { error: (err as Error).message });
      return true;
    }
  }

  private routes(): Record<string, Route> {
    return {
      "/call/start": (a, b, c, d, e) => this.onStart(a, b, c, d, e),
      "/call/start-group": (a, b, c, d, e) => this.onStartGroup(a, b, c, d, e),
      "/call/accept-local": (a, b, c, d, e) => this.onAcceptLocal(a, b, c, d, e),
      "/call/decline-local": (a, b, c, d, e) => this.onDeclineLocal(a, b, c, d, e),
      "/call/invite": (a, b, c, d) => this.onInvite(a, b, c, d),
      "/call/group-share": (a, b, c, d, e) => this.onGroupShare(a, b, c, d, e),
      "/call/relay": (a, b, c, d, e) => this.onRelay(a, b, c, d, e),
      "/call/accept": (a, b, c, d) => this.onAccept(a, b, c, d),
      "/call/end": (a, b, c, d) => this.onEnd(a, b, c, d),
      "/call/rtc": (a, b, c, d) => this.onRtc(a, b, c, d),
      "/call/signal": (a, b, c, d) => this.onSignal(a, b, c, d),
      "/call/events": (a, b, c, d) => this.onEvents(a, b, c, d),
      "/call/state": (a, b, c, d, e) => this.onState(a, b, c, d, e),
      "/call/rejoin": (a, b, c, d, e) => this.onRejoin(a, b, c, d, e),
      "/call/ringing": (a, b, c, d, e) => this.onRinging(a, b, c, d, e),
      "/call/info": (a, b, c, d) => this.onInfo(a, b, c, d),
    };
  }

  private async onStart(
    req: http.IncomingMessage,
    _res: http.ServerResponse,
    _url: URL,
    send: Send,
    loopback: boolean,
  ) {
    if (!loopback) return (send(403, { error: "loopback only" }), true);
    const body = await readJson(req);
    send(200, await this.start(text(body.peer), text(body.title)));
    return true;
  }

  private async onStartGroup(
    req: http.IncomingMessage,
    _res: http.ServerResponse,
    _url: URL,
    send: Send,
    loopback: boolean,
  ) {
    if (!loopback) return (send(403, { error: "loopback only" }), true);
    const body = await readJson(req);
    const members = Array.isArray(body.members) ? body.members.map(String) : [];
    send(200, await this.startGroup(text(body.group), text(body.title), members));
    return true;
  }

  private async onGroupShare(
    req: http.IncomingMessage,
    _res: http.ServerResponse,
    _url: URL,
    send: Send,
    loopback: boolean,
  ) {
    if (!loopback) return (send(403, { error: "loopback only" }), true);
    const body = await readJson(req);
    const session = this.sessions.get(text(body.callId));
    if (session?.mode !== "group") return (send(400, { error: "没有这个群通话" }), true);
    if (session.role === "host") {
      send(
        200,
        this.group.shareRequest({
          ...body,
          token: session.tokens.get(this.opts.nodeId) ?? "",
          nodeId: this.opts.nodeId,
        }),
      );
      return true;
    }
    try {
      send(
        200,
        await this.send(session.hostAddr, session.hostPort, "/call/group/share", {
          ...body,
          token: session.tokens.get(this.opts.nodeId) ?? "",
          nodeId: this.opts.nodeId,
        }),
      );
    } catch (err) {
      send(400, { error: (err as Error).message });
    }
    return true;
  }

  private async onRelay(
    req: http.IncomingMessage,
    _res: http.ServerResponse,
    _url: URL,
    send: Send,
    loopback: boolean,
  ) {
    if (!loopback) return (send(403, { error: "loopback only" }), true);
    const body = await readJson(req);
    send(200, await this.startRelay(text(body.callId)));
    return true;
  }

  private async onAcceptLocal(
    req: http.IncomingMessage,
    _res: http.ServerResponse,
    _url: URL,
    send: Send,
    loopback: boolean,
  ) {
    if (!loopback) return (send(403, { error: "loopback only" }), true);
    const body = await readJson(req);
    send(200, await this.acceptLocal(text(body.callId)));
    return true;
  }

  private async onDeclineLocal(
    req: http.IncomingMessage,
    _res: http.ServerResponse,
    _url: URL,
    send: Send,
    loopback: boolean,
  ) {
    if (!loopback) return (send(403, { error: "loopback only" }), true);
    const body = await readJson(req);
    const reason = endReason(text(body.reason));
    this.declineLocal(text(body.callId), reason ?? "declined");
    send(200, { ok: true });
    return true;
  }

  private async onInvite(req: http.IncomingMessage, _res: http.ServerResponse, _url: URL, send: Send) {
    const body = await readJson(req);
    const fromAddr = String(req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    const callId = text(body.callId);
    const token = text(body.token);
    const hostAddr = fromAddr || text(body.hostAddr);
    if (!callId || !token || !hostAddr) return (send(400, { error: "bad invite" }), true);
    if (this.sessions.has(callId)) return (send(200, { ok: true }), true);
    if (this.sessions.size >= MAX_SESSIONS) return (send(429, { error: "会话太多" }), true);
    const now = Date.now();
    for (const [addr, times] of this.inviteLog) {
      const kept = times.filter((t) => now - t < INVITE_WINDOW_MS);
      if (kept.length) this.inviteLog.set(addr, kept);
      else this.inviteLog.delete(addr);
    }
    const recent = this.inviteLog.get(fromAddr) ?? [];
    if (recent.length >= INVITE_MAX) return (send(429, { error: "呼叫太频繁" }), true);
    recent.push(now);
    this.inviteLog.set(fromAddr, recent);
    const busy = this.busy();
    const session = this.guestSession(body, { callId, token, hostAddr });
    this.sessions.set(callId, session);
    // 忙线自动回绝；勿扰也回绝，但给本机补一条静默通知：不响铃，也不让来电悄无声息地消失。
    if (busy) {
      this.declineLocal(callId, "busy");
    } else if (this.opts.dnd()) {
      this.declineLocal(callId, "dnd");
      void this.pushRing(session, hostAddr, "dnd");
    } else {
      armRing(
        session,
        this.opts.nodeId,
        (addr, port, path, data) => this.send(addr, port, path, data),
        (state, reason) => this.finish(session, state, reason),
      );
      void this.pushRing(session, hostAddr);
    }
    send(200, { ok: true, ...this.busyFlag(busy) });
    return true;
  }

  private busyFlag(busy: boolean): Record<string, boolean> {
    if (busy) return { busy: true };
    if (this.opts.dnd()) return { dnd: true };
    return {};
  }

  private busy(): boolean {
    return [...this.sessions.values()].some((s) => s.state === "ringing" || s.state === "active");
  }

  private guestSession(
    body: Record<string, unknown>,
    ids: { callId: string; token: string; hostAddr: string },
  ): CallSession {
    const from = body.from as PeerIdentity | undefined;
    const mode = body.mode === "group" ? "group" : "direct";
    const group = this.guestGroup(body.group, mode);
    const title = group.group?.title ?? String(from?.nickname ?? "语音通话");
    const tokens = new Map<string, string>([[this.opts.nodeId, ids.token]]);
    if (mode !== "group") tokens.set(String(from?.nodeId ?? ""), text(body.hostToken));
    return {
      callId: ids.callId,
      mode,
      ...group,
      role: "guest",
      title,
      peerName: title,
      peerNodeId: String(from?.nodeId ?? ""),
      hostNodeId: String(from?.nodeId ?? ""),
      hostAddr: ids.hostAddr,
      hostPort: typeof body.hostPort === "number" ? body.hostPort : 0,
      tokens,
      events: [],
      seq: 0,
      waiters: new Set(),
      state: "ringing",
      createdAt: Date.now(),
    };
  }

  private guestGroup(raw: unknown, mode: CallSession["mode"]): Pick<CallSession, "group"> {
    if (mode !== "group") return {};
    const group = raw as { id?: unknown; title?: unknown; participants?: unknown } | undefined;
    const id = text(group?.id);
    if (!id) return {};
    const list = Array.isArray(group?.participants)
      ? group.participants
      : Array.isArray((group as { members?: unknown })?.members)
        ? (group as { members: unknown[] }).members
        : [];
    const participants = list.flatMap((item) => {
      const p = (item ?? {}) as Record<string, unknown>;
      const nodeId = text(p.nodeId);
      return nodeId
        ? [{ nodeId, nickname: text(p.nickname) || "成员", ...(text(p.state) ? { state: text(p.state) } : {}) }]
        : [];
    });
    return { group: { id, title: text(group?.title) || "群通话", participants } };
  }

  private async onAccept(req: http.IncomingMessage, _res: http.ServerResponse, _url: URL, send: Send) {
    const body = await readJson(req);
    const session = this.sessions.get(text(body.callId));
    const nodeId = String((body.from as PeerIdentity | undefined)?.nodeId ?? "");
    if (!this.auth(session, text(body.token), nodeId)) return (send(403, { error: "bad token" }), true);
    const decline = typeof body.decline === "string" ? body.decline : "";
    const live = session!;
    if (decline) {
      this.finish(live, declineCallState(decline), endReason(decline));
    } else {
      // 主叫可能已经把会话置 missed；迟到的接听不能再把一条排了清理的会话捞回 active，
      // 否则 busy() 永久为真，后续来电全被回绝。
      if (live.state !== "ringing") {
        send(409, { error: "call ended" });
        return true;
      }
      live.state = "active";
      live.startedAt = Date.now();
      this.emit(live, "accepted", nodeId);
    }
    send(200, { ok: true });
    return true;
  }

  private async onEnd(req: http.IncomingMessage, _res: http.ServerResponse, _url: URL, send: Send) {
    const body = await readJson(req);
    const session = this.sessions.get(text(body.callId));
    const token = text(body.token);
    if (!session || !canEndCall(session, token, text(body.from))) return (send(403, { error: "bad token" }), true);
    // 群通话的结束也走这条：主持人 SFU 结束后，客人必须把本地会话收掉，否则 busy() 永远是 true。
    this.finish(session, endState(body.state), endReason(body.reason));
    send(200, { ok: true });
    return true;
  }

  private async onRtc(req: http.IncomingMessage, _res: http.ServerResponse, _url: URL, send: Send) {
    const body = await readJson(req);
    const nodeId = text(body.nodeId);
    const session = this.auth(this.sessions.get(text(body.callId)), text(body.token), nodeId);
    if (!session) return (send(403, { error: "bad token" }), true);
    if (settledCallState(session.state)) return (send(409, { error: "call ended" }), true);
    if (session.mode === "group") return this.onRtcGroup(session, body, nodeId, send);
    this.applyRtc(session, body, nodeId);
    send(200, { ok: true });
    return true;
  }

  private async onRtcGroup(
    session: CallSession,
    body: Record<string, unknown>,
    nodeId: string,
    send: Send,
  ): Promise<boolean> {
    const kind = text(body.kind);
    if (session.role === "guest") return this.onRtcGroupGuest(session, body, nodeId, send);
    if (kind === "bye") {
      if (session.relay) {
        this.group.endRelay(session.callId);
        this.hangup(session);
        send(200, { ok: true });
        return true;
      }
      // 主持人离开（关页 / 挂断）不结束会议；显式结束走 /call/group/end。
      void this.group.leaveBy(session.callId, text(body.token), this.opts.nodeId);
      send(200, { ok: true });
      return true;
    }
    if (kind !== "offer") return (send(400, { error: "群通话只接受 offer" }), true);
    const answer = await this.group.offerFrom(session.callId, text(body.token), nodeId, text(body.sdp));
    this.emit(session, "answer", nodeId, { sdp: answer.sdp, participants: answer.participants });
    send(200, { ok: true, answer });
    return true;
  }

  private async onRtcGroupGuest(
    session: CallSession,
    body: Record<string, unknown>,
    nodeId: string,
    send: Send,
  ): Promise<boolean> {
    const kind = text(body.kind);
    const base = { callId: session.callId, token: text(body.token), nodeId };
    if (kind === "bye") {
      if (session.relay) {
        await this.send(session.hostAddr, session.hostPort, "/call/end", {
          callId: session.callId,
          token: session.tokens.get(this.opts.nodeId) ?? "",
          from: this.opts.nodeId,
          state: "ended",
          reason: "hangup",
        }).catch(() => undefined);
        this.finish(session, "ended", "hangup");
        send(200, { ok: true });
        return true;
      }
      await this.send(session.hostAddr, session.hostPort, "/call/group/leave", base).catch(() => undefined);
      this.finish(session, "ended", "hangup");
      send(200, { ok: true });
      return true;
    }
    if (kind !== "offer") return (send(400, { error: "群通话只接受 offer" }), true);
    const answer = await this.send<{ sdp: string; participants: unknown }>(
      session.hostAddr,
      session.hostPort,
      "/call/group/offer",
      { ...base, sdp: text(body.sdp) },
    );
    this.emit(session, "answer", nodeId, { sdp: answer.sdp, participants: answer.participants });
    send(200, { ok: true, answer });
    return true;
  }

  private applyRtc(session: CallSession, body: Record<string, unknown>, nodeId: string): void {
    const kind = text(body.kind);
    if (kind === "bye") {
      this.hangup(session);
      return;
    }
    if (!kind) return;
    const data = signalData(body);
    this.emit(session, kind, nodeId, data);
    if (kind === "mute") session.muted = data.muted === true;
    if (["offer", "answer", "ice", "mute", "share"].includes(kind)) {
      this.relay(session, kind, data);
    }
  }

  private hangup(session: CallSession): void {
    this.finish(session, "ended", "hangup");
    // 1:1（含中转）两边都要收到结束；群通话的成员离开由 /call/group/leave 处理。
    if (session.mode !== "direct" && !session.relay) return;
    const host = session.role === "host";
    // /call/end 的 token 是「谁在结束」自己那份；对端用它校验（主叫认被叫 token，被叫认主叫来源）。
    const token = session.tokens.get(this.opts.nodeId) ?? "";
    const addr = host ? (session.peerAddr ?? session.hostAddr) : session.hostAddr;
    const port = host ? (session.peerPort ?? session.hostPort) : session.hostPort;
    void this.send(addr, port, "/call/end", {
      callId: session.callId,
      token,
      from: this.opts.nodeId,
      state: "ended",
      reason: "hangup",
    }).catch(() => undefined);
  }

  private onRejoin(_req: http.IncomingMessage, _res: http.ServerResponse, _url: URL, send: Send, loopback: boolean) {
    if (!loopback) return (send(403, { error: "loopback only" }), true);
    send(200, { call: this.rejoin() });
    return true;
  }

  private async onSignal(req: http.IncomingMessage, _res: http.ServerResponse, _url: URL, send: Send) {
    const body = await readJson(req);
    const nodeId = text(body.nodeId);
    const session = this.auth(this.sessions.get(text(body.callId)), text(body.token), nodeId);
    if (!session) return (send(403, { error: "bad token" }), true);
    const kind = text(body.kind);
    const data = signalData(body);
    if (kind === "relay") {
      const relay = data.relay as Record<string, unknown> | undefined;
      const token = text(relay?.token);
      if (!relay || !token) return (send(200, { ok: true }), true);
      session.relay = true;
      session.mode = "group";
      session.relayCreds = relay;
      session.tokens.set(this.opts.nodeId, token);
      session.group = { id: `relay:${session.callId}`, title: session.title };
    }
    if (kind) this.emit(session, kind, nodeId, data);
    send(200, { ok: true });
    return true;
  }

  private async onEvents(req: http.IncomingMessage, res: http.ServerResponse, url: URL, send: Send) {
    const nodeId = url.searchParams.get("nodeId") ?? "";
    const session = this.auth(
      this.sessions.get(url.searchParams.get("callId") ?? ""),
      url.searchParams.get("token") ?? "",
      nodeId,
    );
    if (!session) return (send(403, { error: "bad token" }), true);
    const since = Number(url.searchParams.get("since")) || 0;
    const reply = (): void => {
      const events = session.events.filter((e) => e.seq > since);
      send(200, { events, next: events.length ? events[events.length - 1].seq : since });
    };
    if (session.events.some((e) => e.seq > since)) {
      reply();
      return true;
    }
    await new Promise<void>((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        session.waiters.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, 25_000);
      session.waiters.add(wake);
      timer.unref?.();
      res.on("close", wake);
    });
    if (!res.writableEnded) reply();
    return true;
  }

  private onState(_req: http.IncomingMessage, _res: http.ServerResponse, _url: URL, send: Send, loopback: boolean) {
    if (!loopback) return (send(403, { error: "loopback only" }), true);
    send(200, { call: this.state() });
    return true;
  }

  private onRinging(_req: http.IncomingMessage, _res: http.ServerResponse, _url: URL, send: Send, loopback: boolean) {
    if (!loopback) return (send(403, { error: "loopback only" }), true);
    send(200, { calls: this.ringing() });
    return true;
  }

  private onInfo(_req: http.IncomingMessage, _res: http.ServerResponse, url: URL, send: Send) {
    const session = this.auth(
      this.sessions.get(url.searchParams.get("callId") ?? ""),
      url.searchParams.get("token") ?? "",
      url.searchParams.get("nodeId") ?? "",
    );
    if (!session) return (send(403, { error: "bad token" }), true);
    send(200, {
      callId: session.callId,
      mode: session.mode,
      state: session.state,
      host: session.hostNodeId,
      title: session.title,
      startedAt: session.startedAt,
    });
    return true;
  }

  /** 本机当前的通话（内网通页面刷新 / 接听后拉状态用）。主叫、被叫都算。 */
  state(): Record<string, unknown> | null {
    const session = [...this.sessions.values()].find((s) => s.state === "active" && s.tokens.has(this.opts.nodeId));
    if (!session) return null;
    if (session.relayCreds) return { ...session.relayCreds, relay: true };
    if (session.mode === "group") return this.groupCreds(session);
    const host = session.role === "host";
    return {
      callId: session.callId,
      state: session.state,
      role: session.role,
      mode: session.mode,
      ...(session.group ? { group: session.group } : {}),
      token: session.tokens.get(this.opts.nodeId),
      nodeId: this.opts.nodeId,
      signalUrl: `http://${session.hostAddr}:${session.hostPort}`,
      peer: host
        ? { nodeId: session.peerNodeId, nickname: session.peerName }
        : { nodeId: session.hostNodeId, nickname: session.title },
      title: host ? session.peerName : session.title,
      startedAt: session.startedAt,
      muted: session.muted === true,
    };
  }

  /** 刷新后重连：把对端叫起来重新协商，返回本机这一侧的连接参数。 */
  rejoin(): Record<string, unknown> | null {
    const call = this.state();
    if (!call) return null;
    const session = this.sessions.get(String(call.callId));
    if (!session) return null;
    this.relay(session, "rejoin", {});
    return call;
  }

  /** 来电列表（内网通页面轮询本地 peer 用）。 */
  ringing(): Record<string, unknown>[] {
    return [...this.sessions.values()]
      .filter((s) => s.role === "guest" && s.state === "ringing")
      .map((s) => ({
        callId: s.callId,
        title: s.title,
        mode: s.mode,
        ...(s.group ? { group: s.group.id } : {}),
        from: { nodeId: s.hostNodeId, nickname: s.title },
        at: s.createdAt,
      }));
  }
}
