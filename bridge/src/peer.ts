import { fork, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionSharePayload } from "./peer-session-share.ts";
import type { ProviderSharePayload } from "./provider-share.ts";

export interface PeerView {
  nodeId: string;
  nickname: string;
  hostname: string;
  addr: string;
  port: number;
  lastSeen: number;
  ips: string[];
  /** 对端自报的头像 id（见 peer/src/avatars.ts），没报就是空。 */
  avatar?: string;
  /** 对端自报的更新组身份（D451）：认哪份仓库 / 退出过哪些组。 */
  updates?: { repo?: string; publisher?: boolean; optOut?: string[] };
}

export interface PeerStatus {
  ok: boolean;
  proto: number;
  version: string;
  nodeId: string;
  nickname: string;
  hostname: string;
  port: number;
  status?: string;
  /** 我自己的头像 id。 */
  avatar?: string;
  idleMs?: number;
  online: PeerView[];
  config: {
    hidden: boolean;
    pauseFiles: boolean;
    dnd: boolean;
    inbox: string;
    manual: string[];
    /** 旧 peer 可能不返回这一块：调用方都按可选处理（评审 #6）。 */
    updates?: { repo: string; publisher: boolean };
  };
}

/** 更新公告（与 peer/src/announce.ts 的 AnnouncePayload 同形）：桥只透传，不解释（评审 #11）。 */
export interface PeerAnnounce {
  repo: string;
  commit: string;
  batches: { title: string; body: string }[];
  howTo: "auto";
}

/** 群里的一份快照（`/groups` 回来的那份，只声明 bridge 用得着的字段）。 */
export interface PeerGroup {
  id: string;
  name: string;
  members: { nodeId: string; nickname?: string; hostname?: string; port?: number }[];
  owner: string;
  v: number;
  at: number;
  left?: boolean;
  announceOnly?: boolean;
  publisher?: string;
}

/** `/threads` 里一条会话（只声明 bridge 用得着的字段，其余原样透传给页面）。 */
export interface PeerThread {
  nodeId: string;
  nickname: string;
  muted?: boolean;
  /** 未读里有「紧急」/ 有人 @ 我：免打扰也要提醒。 */
  urgent?: boolean;
  mention?: boolean;
  pinned?: boolean;
  unread?: number;
  last: {
    id: string;
    at: number;
    kind: string;
    text?: string;
    from: { nodeId: string; nickname?: string };
    file?: { name: string };
  } | null;
}

/** 子进程跑满这么久再退出，重启计数清零。 */
const STABLE_MS = 60_000;
/**
 * 端口被占（退出码 2）之后隔多久探一次。另一份 peer 在跑时不该反复抢端口，但也不能永远放弃：
 * 占用者走了就自己重新 fork。30 秒一次，日志里不会刷屏。
 */
const PORT_PROBE_MS = Number(process.env.PI_PEER_PORT_PROBE_MS ?? 30_000) || 30_000;

/** peer 回的 JSON 值：结构不定（各端点自己约定），转口只按 JSON 的几种形状收窄。 */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function fieldOf(data: unknown, key: string): JsonValue | undefined {
  return data && typeof data === "object" ? (data as Record<string, JsonValue>)[key] : undefined;
}

/** 取一个字符串字段：没有 / 空串就用兜底文案（`error` 那一类）。 */
function textOf(data: unknown, key: string, fallback: string): string {
  const value = fieldOf(data, key);
  return typeof value === "string" && value ? value : fallback;
}

/**
 * 读响应体并按 JSON 解析。peer 出错时可能回纯文本 / HTML：解析不了就把原文当 error，
 * 别让 SyntaxError 盖掉状态码。上传三处（upload / uploadMixed / addSticker）共用它 ——
 * 各自写一份的时候，响应形状一改就只改到其中一处，把成功当失败。
 */
function parseBody(text: string, status: number): JsonValue {
  try {
    if (!text) return null;
    // SAFETY: JSON.parse 的返回值就是 JSON 字面量；解析失败会走 catch。
    return JSON.parse(text) as JsonValue;
  } catch {
    return { error: text.slice(0, 200) || `HTTP ${status}` };
  }
}

/**
 * peer 的 HTTP 错误：带上游状态码，桥原样回给页面。
 * 上传头像那层最在意 413（太大）和 400（不是图）的区别，不能都压成 400。
 */
export class PeerRequestError extends Error {
  readonly status: number;
  /** peer 出错时一起回的最新状态（斗地主 409 用；页面拿它重放那一下）。 */
  readonly state?: unknown;

  constructor(message: string, status: number, state?: unknown) {
    super(message);
    this.name = "PeerRequestError";
    this.status = status;
    if (state !== undefined) this.state = state;
  }
}

/**
 * peer 子进程的托管：fork + 退避重启 + 5 秒轮询 `/status`。
 *
 * 为什么是 fork 而不是把 peer 编进 bridge：peer 要绑 7865、要被局域网访问，而 bridge 默认只
 * 绑回环；两者生命周期也不同（peer 崩了 bridge 必须活着，好把「peer 没起来」显示出来）。
 */
export class PeerHost {
  private child: ChildProcess | null = null;
  private restarts = 0;
  /** 这一份子进程什么时候起的：稳定跑过 `STABLE_MS` 再退出，就不算「连续」退出。 */
  private spawnedAt = 0;
  private stopped = false;
  private status: PeerStatus | null = null;
  private reason = "";
  private timer: NodeJS.Timeout | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  /** 端口被占之后的下一次探测。有它就不重复排。 */
  private probeTimer: NodeJS.Timeout | null = null;
  /** 端口被占之后已经探过几轮：前几轮探得密（换脑时端口几秒就空出来），之后退到 PORT_PROBE_MS（D541）。 */
  private probeTries = 0;
  /** 已经通知过（或看过）的消息 id，只留最近 500 条：重启后从「当前这一批」重新记账。 */
  private seen = new Set<string>();
  /** 首次轮询只记账不推送：否则装上 D299 之后第一次打开会把全部历史推一遍。 */
  private threadPollPrimed = false;
  private onNewMessage: ((thread: PeerThread) => void) | null = null;

  private readonly opts: { port: number; bridgePort: number; entry: string | null; log: (msg: string) => void };

  constructor(opts: { port: number; bridgePort: number; entry: string | null; log: (msg: string) => void }) {
    this.opts = opts;
    if (!opts.entry) this.reason = "peer 还没构建：在仓库根目录跑 npm run build:peer";
  }

  start(): void {
    if (!this.opts.entry) return;
    this.spawn();
    this.timer = setInterval(() => void this.poll(), 5000);
    // 脑退场时把自己的 peer 一起带走（D541）：内网通是脑 fork 的子进程，脑走了它还占着 peer
    // 端口，新脑的 peer 先撞 EADDRINUSE 再退，要等 30-60 秒才接上。换脑的 retire 走的就是
    // `process.exit(0)`，这个钩子对正常退出（含退出码非 0）有效；SIGKILL 兜不住，但那时
    // 新脑本来也要先经过端口探测。
    process.on("exit", () => {
      try {
        this.child?.kill();
      } catch {
        /* 已经没了 */
      }
    });
  }

  /** 新消息回调（D299 / P4）：`bridge/src/index.ts` 接上 Notifier 就能推 Web Push。 */
  onNew(fn: (thread: PeerThread) => void): void {
    this.onNewMessage = fn;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.restartTimer) clearTimeout(this.restartTimer);
    if (this.probeTimer) clearTimeout(this.probeTimer);
    this.child?.kill();
    this.child = null;
  }

  /**
   * 页面上的「重试」：子进程已经退出时重新 fork 一次。
   *
   * 不抢正在服务的那一份：`/status` 有人答（可能是另一份 peer）就只回状态；子进程还在起的路上也不
   * 重复 fork。端口被占时用户可以立刻点这一下，不用等 30 秒的自动探测。
   */
  restart(): { ok: boolean; running: boolean; reason: string } {
    if (this.status) return { ok: true, running: true, reason: "" };
    if (this.child) return { ok: true, running: false, reason: "peer 正在启动" };
    if (this.stopped || !this.opts.entry) return { ok: false, running: false, reason: this.reason };
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    this.restarts = 0;
    this.spawn();
    return { ok: true, running: false, reason: this.reason || "peer 正在启动" };
  }

  private spawn(): void {
    const entry = this.opts.entry;
    if (!entry) return;
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    // 进了这个函数就是「没有可用的子进程」：旧的失败原因（退出 / 端口被占）不该继续挂在页面上。
    this.reason = "";
    this.probeTries = 0;
    const child = fork(entry, [], {
      env: {
        ...process.env,
        PI_PEER_PORT: String(this.opts.port),
        PI_BRIDGE_PORT: String(this.opts.bridgePort),
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      // fork 的 windowsHide 默认 false：bridge 自己没有控制台时（服务 / 计划任务 / detached 启动器），
      // Windows 会给 peer 新分配一个全黑的空控制台窗口。peer 的输出走 pipe，不需要那个窗口。
      windowsHide: true,
    });
    this.child = child;
    this.spawnedAt = Date.now();
    const relay = (buf: Buffer) => {
      for (const line of buf.toString("utf8").split(/\r?\n/)) if (line.trim()) this.opts.log(`[peer] ${line.trim()}`);
    };
    child.stdout?.on("data", relay);
    child.stderr?.on("data", relay);
    child.on("exit", (code, signal) => {
      this.child = null;
      this.status = null;
      if (this.stopped) return;
      // 退出码 2 = peer 自己说的「端口被占」。这时候重启只会反复失败，所以先只报不试；
      // 但占用者可能是另一份 bridge / 探针，它迟早会走，所以每 PORT_PROBE_MS 探一次端口，
      // 一空出来就自己重新 fork（见 schedulePortProbe）。
      if (code === 2) {
        this.reason = `peer 端口 ${this.opts.port} 被占用：另一份 peer 在跑（或者别的程序占了）`;
        this.schedulePortProbe();
        return;
      }
      // 「连续退出」要真的连续：以前计数从不清零，隔几天崩一次、累计第 4 次就再也不重启，
      // 内网通一直挂到 bridge 重启。跑稳了一分钟再退出，就从头算。
      if (Date.now() - this.spawnedAt > STABLE_MS) this.restarts = 0;
      this.restarts += 1;
      if (this.restarts > 3) {
        this.reason = `peer 连续退出 ${this.restarts} 次（最后一次 ${signal ?? code}），不再重启`;
        return;
      }
      this.reason = `peer 退出了（${signal ?? code}），${2 ** (this.restarts - 1)} 秒后重启`;
      this.restartTimer = setTimeout(() => this.spawn(), 1000 * 2 ** (this.restarts - 1));
    });
  }

  private async poll(): Promise<void> {
    const next = await this.fetchStatus();
    if (next) this.reason = "";
    this.status = next;
    void this.pollThreads();
  }

  /** 退出码 2 之后排一次端口探测；已经在排就不重复排。 */
  private schedulePortProbe(): void {
    if (this.probeTimer || this.stopped) return;
    // 换脑时旧 peer 是跟着旧脑一起走的：端口通常几秒内就空出来，不该让内网通按默认的三十秒
    // 一轮慢慢等（D541）。前五轮 1/2/4/8/16 秒地探，还没空出来就退回 PORT_PROBE_MS——
    // 持久占用（另一份 bridge 在跑）反正只能等。探测间隔永远不超过 PORT_PROBE_MS。
    const delay = this.probeTries < 5 ? Math.min(PORT_PROBE_MS, 1000 * 2 ** this.probeTries) : PORT_PROBE_MS;
    this.probeTries += 1;
    this.probeTimer = setTimeout(() => this.probePort(), delay);
    this.probeTimer.unref?.();
  }

  /**
   * 端口还热着吗？连得上（哪怕不答 HTTP）就算有人占着，继续等；只有 ECONNREFUSED 才说明
   * 监听者走了，这时候重新 fork。别的错误（EACCES、超时之外的异常）按「仍被占」处理，宁可多等一轮。
   */
  private probePort(): void {
    this.probeTimer = null;
    // 不看 `this.status`：它可能是上一份 peer 的残影（旧脑的 peer 还在答 /status 时探过一轮），
    // 拿它当「还有一份在服务」会让探测就此停住、再也不 fork（D541 实测：换脑后内网通一直不回来）。
    if (this.stopped || this.child) return;
    const sock = net.connect({ host: "127.0.0.1", port: this.opts.port });
    let settled = false;
    const settle = (busy: boolean) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      if (busy) {
        this.schedulePortProbe();
        return;
      }
      // 端口上没人答了：`restart()` 见到非空 status 会以为「还有一份在服务」而拒绝 fork，
      // 顺手把它当成空（下一轮 poll 5 秒内会重新填上）。
      this.status = null;
      this.restart();
    };
    sock.setTimeout(1000, () => settle(true));
    sock.once("connect", () => settle(true));
    sock.once("error", (err: NodeJS.ErrnoException) => settle(err.code !== "ECONNREFUSED"));
  }

  /**
   * 轮询会话列表，只为「推到桌面」这一件事（P4）。
   *
   * 判据都在这里：自己发的不推、静音会话不推、免打扰不推、已经记过账的不推。
   */
  private async pollThreads(): Promise<void> {
    if (!this.status) return;
    let data: { threads?: PeerThread[] };
    try {
      data = await this.threads();
    } catch {
      return;
    }
    const me = this.status.nodeId;
    const dnd = this.status.config?.dnd === true;
    for (const thread of data.threads ?? []) {
      const last = thread.last;
      if (!last) continue;
      if (this.seen.has(last.id)) continue;
      this.seen.add(last.id);
      if (this.seen.size > 500) {
        const drop = [...this.seen].slice(0, this.seen.size - 500);
        for (const id of drop) this.seen.delete(id);
      }
      if (!this.threadPollPrimed) continue;
      if (last.from.nodeId === me) continue;
      if (thread.muted && !thread.urgent && !thread.mention) continue;
      if (dnd) continue;
      this.onNewMessage?.(thread);
    }
    this.threadPollPrimed = true;
  }

  private fetchStatus(): Promise<PeerStatus | null> {
    return new Promise((resolve) => {
      const req = http.get({ host: "127.0.0.1", port: this.opts.port, path: "/status", timeout: 1500 }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as PeerStatus);
          } catch {
            resolve(null);
          }
        });
      });
      req.on("timeout", () => req.destroy());
      req.on("error", () => resolve(null));
    });
  }

  /** 页面要的一句话：能不能用、为什么不能用、在线几台。 */
  view(): { enabled: boolean; running: boolean; reason: string; status: PeerStatus | null } {
    return {
      enabled: Boolean(this.opts.entry),
      running: this.status !== null,
      reason: this.status ? "" : this.reason || "peer 正在启动",
      status: this.status,
    };
  }

  private async request(
    method: "GET" | "POST",
    pathname: string,
    body?: unknown,
    opts: { repoll?: boolean; timeoutMs?: number } = {},
  ): Promise<any> {
    const res = await fetch(`http://127.0.0.1:${this.opts.port}${pathname}`, {
      method,
      headers: { "content-type": "application/json" },
      body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 4000),
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
    // 上游状态得带着走：桥的转口要能区分「peer 说 404」与「peer 连不上」，
    // 后者是 fetch 自己抛的 TypeError，不该被当成请求参数错误。
    if (!res.ok) {
      throw new PeerRequestError(
        textOf(parsed, "error", `peer 回 ${res.status}`),
        res.status,
        fieldOf(parsed, "state"),
      );
    }
    if (method === "POST" && opts.repoll !== false) await this.poll();
    return parsed;
  }

  private call(pathname: string, body?: unknown): Promise<unknown> {
    return this.request("POST", pathname, body);
  }

  startCall(peer: string, title: string): Promise<unknown> {
    return this.request("POST", "/call/start", { peer, title }, { timeoutMs: 15_000 });
  }

  acceptCall(callId: string): Promise<unknown> {
    return this.request("POST", "/call/accept-local", { callId });
  }

  startGroupCall(group: string, title: string, members: string[]): Promise<unknown> {
    // start-group 要逐人 invite（每人 4 秒超时），默认的 4 秒会先于 peer 收口。
    return this.request("POST", "/call/start-group", { group, title, members }, { timeoutMs: 15_000 });
  }

  startRelay(callId: string): Promise<unknown> {
    return this.request("POST", "/call/relay", { callId }, { timeoutMs: 15_000 });
  }

  groupShare(callId: string, on: boolean, force = false, audio = false): Promise<unknown> {
    return this.request("POST", "/call/group-share", { callId, on, force, audio });
  }

  groupMuteAll(callId: string): Promise<unknown> {
    return this.request("POST", "/call/group/mute-all", { callId });
  }

  groupEnd(callId: string): Promise<unknown> {
    return this.request("POST", "/call/group/end", { callId });
  }

  groupEvents(query: string): Promise<unknown> {
    return this.request("GET", `/call/group/events?${query}`, undefined, { timeoutMs: 70_000 });
  }

  declineCall(callId: string, reason: string): Promise<unknown> {
    return this.request("POST", "/call/decline-local", { callId, reason });
  }

  callState(): Promise<unknown> {
    return this.request("GET", "/call/state");
  }

  rejoinCall(): Promise<unknown> {
    return this.request("POST", "/call/rejoin");
  }

  callRtc(body: unknown): Promise<unknown> {
    return this.request("POST", "/call/rtc", body);
  }

  callEvents(query: string): Promise<unknown> {
    return this.request("GET", `/call/events?${query}`, undefined, { timeoutMs: 70_000 });
  }

  ringingCalls(): Promise<unknown> {
    return this.request("GET", "/call/ringing");
  }

  threads(): Promise<{ threads: PeerThread[] }> {
    return this.request("GET", "/threads");
  }

  /** 隐身 / 免打扰 / 暂停收文件 / 名字 / 头像 / 更新组：改 peer 的 cfg 并落盘到 `~/.pi-peer/config.json`。 */
  setConfig(patch: {
    hidden?: boolean;
    dnd?: boolean;
    pauseFiles?: boolean;
    nickname?: string;
    avatar?: string;
    updates?: { repo?: string; publisher?: boolean };
  }): Promise<{
    ok: boolean;
    nickname?: string;
    avatar?: string;
    // 旧 peer 可能不返回 updates，按可选处理（评审 #17）。
    config: {
      hidden: boolean;
      dnd: boolean;
      pauseFiles: boolean;
      inbox: string;
      manual: string[];
      updates?: { repo: string; publisher: boolean };
    };
  }> {
    return this.request("POST", "/config", patch);
  }

  /** 换自定义头像：页面已经把图裁成 192×192、转成 WebP，这里只负责把原始字节递给 peer。 */
  async uploadAvatar(raw: Buffer, signal?: AbortSignal): Promise<{ ok: boolean; avatar: string }> {
    const res = await fetch(`http://127.0.0.1:${this.opts.port}/avatar`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: raw,
      // 调用方的 signal（页面关了）与自己的超时是「与」关系：传了 signal 也不能把超时丢掉。
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
    });
    const parsed = (await res.json().catch(() => ({}))) as { avatar?: string; error?: string };
    if (!res.ok) throw new PeerRequestError(parsed.error ?? `peer 回 ${res.status}`, res.status);
    // 200 但没给头像 id：上游形状不对。别把 `{ ok: true, avatar: "" }` 当成功回给页面，
    // 页面会拿空串去拼 URL / 写配置（评审 7-7）。
    if (!parsed.avatar) throw new PeerRequestError("peer 没回头像，稍后再试", 502);
    // 不 await 这一轮 poll：peer 的 announce 是异步的，立刻 poll 也拿不到新状态，只会把上传 RT 拉长。
    // 后台照常刷新，错误在 poll 内部吞掉（fetchStatus 永远 resolve、pollThreads 自带 catch）。
    // 先把返回值写进缓存（页面紧接着 GET /api/peer 要看到新头像），其余状态让后台 poll 慢慢刷。
    // 整体换对象而不是就地改字段：`poll()` 每次都是换对象，别让外部缓存的 status 引用看到半新半旧的状态。
    if (this.status) this.status = { ...this.status, avatar: parsed.avatar };
    void this.poll();
    return { ok: true, avatar: parsed.avatar };
  }

  /**
   * 某人的自定义头像字节。自己 → peer 读本地文件；对端 → peer 按 hash 去拉（带缓存）。
   * 返回原始响应，由桥转给浏览器；`<img>` 每次渲染都会要一次，不重新 poll。
   */
  avatarStream(nodeId: string, hash: string, signal?: AbortSignal): Promise<Response> {
    const query = hash ? `?h=${encodeURIComponent(hash)}` : "";
    return fetch(`http://127.0.0.1:${this.opts.port}/avatar/${encodeURIComponent(nodeId)}${query}`, {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
    });
  }

  /** 自己上传过的头像（设置页「上传过的」一排）。只含上传记录，不含对端缓存。 */
  customAvatars(): Promise<{ ok: boolean; uploads: unknown[]; current: string }> {
    return this.request("GET", "/custom-avatars");
  }

  /** 删掉一张上传过的头像；删的要是当前这张，peer 会自动换到下一张。 */
  deleteAvatar(hash: string): Promise<{ ok: boolean; avatar: string; removed: string }> {
    return this.request("POST", "/custom-avatars/delete", { hash });
  }

  /** 忽略名单是通讯录自己的读口；页面拿它挡住「在线表兜底」把人加回来。 */
  ignored(): Promise<{ ok: boolean; nodeIds: string[] }> {
    return this.request("GET", "/ignored");
  }

  /** 设置页整体清空忽略名单：只动那份独立名单，不改关系记录。 */
  clearIgnored(): Promise<{ ok: boolean; cleared: number }> {
    return this.request("POST", "/ignored/clear");
  }

  history(peer: string, limit = 200): Promise<{ entries: unknown[] }> {
    return this.request("GET", `/messages?peer=${encodeURIComponent(peer)}&limit=${limit}`);
  }

  /** 记录包（#507）：正文 + 截图清单一帧；截图本体随后逐张 sendFile。 */
  sendNote(peer: string, note: unknown): Promise<{ ok: boolean; id: string; at: number; seq: number }> {
    return this.request("POST", "/note", { peer, note });
  }

  sendMixed(
    peer: string,
    parts: unknown[],
    replyTo?: unknown,
    priority?: unknown,
  ): Promise<{ ok: boolean; id: string; at: number; seq: number }> {
    return this.request("POST", "/send/mixed", {
      peer,
      parts,
      ...(replyTo ? { replyTo } : {}),
      ...(priority ? { priority } : {}),
    });
  }

  retryMixedFile(peer: string, id: string): Promise<{ ok: boolean; id: string }> {
    return this.request("POST", "/files/retry-mixed", { peer, id });
  }

  /** 上传到混合消息的附件：传输文件但不单独创建文件消息。 */
  async uploadMixed(peer: string, name: string, data: Buffer): Promise<unknown> {
    const res = await fetch(
      `http://127.0.0.1:${this.opts.port}/files/upload?peer=${encodeURIComponent(peer)}&name=${encodeURIComponent(name)}&mixed=true`,
      {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: data,
        signal: AbortSignal.timeout(30_000),
      },
    );
    const text = await res.text();
    const parsed = parseBody(text, res.status);
    if (!res.ok) throw new Error(textOf(parsed, "error", `HTTP ${res.status}`));
    if (fieldOf(parsed, "kind") !== "file" || typeof fieldOf(parsed, "fileId") !== "string") {
      throw new Error(`peer 回的附件格式不对（HTTP ${res.status}）`);
    }
    return parsed;
  }

  sendText(
    peer: string,
    text: string,
    via?: "pi",
    replyTo?: { id: string; from: string; excerpt: string },
    extra: {
      priority?: string;
      topic?: string;
      announce?: PeerAnnounce;
      sessionShare?: SessionSharePayload;
      providerShare?: ProviderSharePayload;
    } = {},
  ): Promise<{ ok: boolean; id: string; at: number; seq: number }> {
    const body: Record<string, unknown> = { peer, text };
    if (extra.priority) body.priority = extra.priority;
    if (extra.topic) body.topic = extra.topic;
    if (extra.announce) body.announce = extra.announce;
    if (extra.sessionShare) body.sessionShare = extra.sessionShare;
    if (extra.providerShare) body.providerShare = extra.providerShare;
    if (via) body.via = via;
    if (replyTo) body.replyTo = replyTo;
    return this.request("POST", "/send", body);
  }

  /** 斗地主（D488）：桥只转发「页面 ↔ 本机 peer」这一段，远端由本机 peer 出站。 */
  gameScores(): Promise<unknown> {
    return this.request("GET", "/game/scores");
  }

  /** TK27 联机：桥只把本机页面的开房/关房/查房间请求转给本机 peer（跨机发现在 peer 进程内做）。 */
  async tk27(method: "GET" | "POST", sub: string, body?: unknown): Promise<unknown> {
    return this.request(method, `/tk27${sub}`, body, { timeoutMs: 15000 });
  }

  gameOpen(): Promise<unknown> {
    return this.call("/game/open");
  }

  gameInvite(to: string[]): Promise<unknown> {
    return this.call("/game/invite", { to });
  }

  gameJoin(invite: unknown): Promise<unknown> {
    return this.call("/game/join", invite);
  }

  gameState(): Promise<unknown> {
    return this.request("GET", "/game/state");
  }

  gameAct(act: unknown, rev: number, roundId: string): Promise<unknown> {
    return this.call("/game/act", { act, rev, roundId });
  }

  gameLeave(): Promise<unknown> {
    return this.call("/game/leave");
  }

  gameClose(): Promise<unknown> {
    return this.call("/game/close");
  }

  /** 中八 3D：与斗地主平行，走本机 peer 的回环端点。 */
  billiardsScores(): Promise<unknown> {
    return this.request("GET", "/billiards/scores");
  }

  billiardsOpen(): Promise<unknown> {
    return this.call("/billiards/open");
  }

  billiardsInvite(to: string[]): Promise<unknown> {
    return this.call("/billiards/invite", { to });
  }

  billiardsJoin(invite: unknown): Promise<unknown> {
    return this.call("/billiards/join", invite);
  }

  billiardsState(): Promise<unknown> {
    return this.request("GET", "/billiards/state");
  }

  billiardsAct(act: unknown, rev: number, roundId: string): Promise<unknown> {
    return this.call("/billiards/act", { act, rev, roundId });
  }

  billiardsLeave(): Promise<unknown> {
    return this.call("/billiards/leave");
  }

  billiardsClose(): Promise<unknown> {
    return this.call("/billiards/close");
  }

  billiardsLocalResult(body: unknown): Promise<unknown> {
    return this.call("/billiards/local-result", body);
  }

  /** 编辑一条自己发过的消息（D499）：能同步就同步，`local:true` = 这次只在本机生效。 */
  edit(peer: string, id: string, edit: unknown): Promise<{ ok: boolean; at: number; local: boolean }> {
    return this.request("POST", "/edit", { peer, id, edit });
  }

  /** P2：重发同一条消息（同一个 id），不造新消息。 */
  retrySend(peer: string, id: string): Promise<{ ok: boolean }> {
    return this.request("POST", "/send/retry", { peer, id });
  }

  /** P3：撤回（2 分钟窗口在 peer 侧判，bridge 只转发）。 */
  recall(peer: string, id: string): Promise<{ ok: boolean; at: number }> {
    return this.request("POST", "/recall", { peer, id });
  }

  /** 表情回应：`on:false` 取消。 */
  react(peer: string, id: string, emoji: string, on: boolean): Promise<{ ok: boolean; at: number }> {
    return this.request("POST", "/react", { peer, id, emoji, on });
  }

  /** 固定消息（会话顶部的置顶条）：`on:false` 取消固定；双方 / 群成员都会看到。 */
  pin(peer: string, id: string, on: boolean): Promise<{ ok: boolean; at: number }> {
    return this.request("POST", "/pin", { peer, id, on });
  }

  /** 群聊：列表。 */
  groups(): Promise<{ ok: boolean; groups: PeerGroup[] }> {
    return this.request("GET", "/groups");
  }

  /** 群聊：create / rename / invite / leave / rejoin（D-群聊，见 peer/src/groups.ts）。 */
  group(body: Record<string, unknown>): Promise<{ ok: boolean; group?: PeerGroup }> {
    return this.request("POST", "/groups", body);
  }

  /** 给刚进更新组的人补最近几条公告（D451）。 */
  replayAnnouncements(group: string, peer: string, limit = 3): Promise<{ ok: boolean; sent: number }> {
    return this.request("POST", "/announce/replay", { group, peer, limit });
  }

  /** P3：输入中。刻意不 await 结果也不报错：心跳丢了就丢了。 */
  typing(peer: string): Promise<{ ok: boolean }> {
    return this.request("POST", "/typing", { peer }, { repoll: false });
  }

  /** P1：已读水位 / 置顶 / 静音 / 草稿。 */
  markRead(peer: string, at: number, id: string): Promise<{ ok: boolean }> {
    return this.request("POST", "/threads/read", { peer, at, id });
  }

  patchThread(
    peer: string,
    patch: { pinned?: boolean; muted?: boolean; draft?: string; unread?: boolean },
  ): Promise<{ ok: boolean }> {
    return this.request("POST", "/threads/patch", { peer, ...patch });
  }

  /** P4：页面还开着 = 有人在（away 由 peer 按最后一次 touch 推算）。 */
  presence(): Promise<{ ok: boolean; status: string }> {
    return this.request("POST", "/presence", {}, { repoll: false });
  }

  contacts(): Promise<{ contacts: unknown[] }> {
    return this.request("GET", "/contacts");
  }

  friend(
    peer: string,
    action: "request" | "quick" | "accept" | "favorite" | "remove" | "rename",
    on?: boolean,
    name?: string,
  ): Promise<unknown> {
    return this.request("POST", "/friend", { peer, action, on, name });
  }

  /** 发文件：只把**路径**交给 peer，字节由 peer 自己读盘（同机，省一次全量中转）。 */
  sendFile(peer: string, file: string, name?: string, via?: "pi"): Promise<{ ok: boolean; id: string }> {
    return this.request("POST", "/files/send", { peer, path: file, name, ...(via ? { via } : {}) });
  }

  /** 剪贴板里的图没有路径，只能把字节递过去。 */
  async upload(peer: string, name: string, data: Buffer): Promise<{ ok: boolean; id: string }> {
    const res = await fetch(
      `http://127.0.0.1:${this.opts.port}/files/upload?peer=${encodeURIComponent(peer)}&name=${encodeURIComponent(name)}`,
      {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: data,
        signal: AbortSignal.timeout(30_000),
      },
    );
    const text = await res.text();
    const parsed = parseBody(text, res.status);
    if (!res.ok) throw new Error(textOf(parsed, "error", `HTTP ${res.status}`));
    // `/files/upload` 非 mixed 分支回的是 `files.send()` 的 `{ ok: true, id }`（peer/src/files.ts:596），
    // 只有混合附件才是 `{ kind: "file", fileId }`；按混合形状校验会把每次成功的上传判成失败。
    if (typeof fieldOf(parsed, "id") !== "string") {
      throw new Error(`peer 回的附件格式不对（HTTP ${res.status}）`);
    }
    return parsed as { ok: boolean; id: string };
  }

  /** 「我的表情」：本机收藏的小图（存在 peer 的 state 目录里）。 */
  stickers(): Promise<{ stickers: unknown[] }> {
    return this.request("GET", "/stickers");
  }

  async addSticker(name: string, data: Buffer): Promise<{ ok: boolean; sticker: unknown }> {
    const res = await fetch(`http://127.0.0.1:${this.opts.port}/stickers/add?name=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: data,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    // 解析不了就把原文当错误（peer 出错时可能回纯文本 / HTML）。
    const parsed = parseBody(text, res.status);
    if (!res.ok) throw new Error(textOf(parsed, "error", `HTTP ${res.status}`));
    // `/stickers/add` 回的是 `{ ok: true, sticker }`（peer/src/http.ts:1033），没有 kind/fileId。
    if (fieldOf(parsed, "sticker") === undefined) {
      throw new Error(`peer 回的表情格式不对（HTTP ${res.status}）`);
    }
    return parsed as { ok: boolean; sticker: unknown };
  }

  removeSticker(id: string): Promise<{ ok: boolean }> {
    return this.request("POST", "/stickers/remove", { id }, { repoll: false });
  }

  sendSticker(peer: string, id: string): Promise<{ ok: boolean; id: string }> {
    return this.request("POST", "/stickers/send", { peer, id });
  }

  stickerStream(id: string): Promise<Response> {
    return fetch(`http://127.0.0.1:${this.opts.port}/stickers/raw?id=${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(15_000),
    });
  }

  transfers(): Promise<{ transfers: unknown[]; free: number }> {
    return this.request("GET", "/transfers");
  }

  browse(dir: string): Promise<any> {
    return this.request("GET", `/fs?path=${encodeURIComponent(dir)}`);
  }

  /**
   * 收件目录里的文件；返回原始响应，由调用方 pipe 给浏览器（图片是几 MB，不能转 JSON）。
   *
   * 30 秒只卡「拿到响应头」。以前把 `AbortSignal.timeout(30_000)` 直接交给 fetch，它按整段
   * 响应计时：几百 MB 的文件下到一半就被掐断，用户拿到截断的文件。头到了之后由调用方
   * 在浏览器断开时 abort。
   */
  async fileStream(id: string, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<Response> {
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    const timer = setTimeout(abort, 30_000);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    try {
      return await fetch(`http://127.0.0.1:${this.opts.port}/files?id=${encodeURIComponent(id)}`, {
        signal: ctrl.signal,
        headers,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /** D209：入站文件在收件目录里的绝对路径（只问本机 peer 守护进程，拿不到就 null）。 */
  async filePath(id: string): Promise<string | null> {
    try {
      const res = await fetch(`http://127.0.0.1:${this.opts.port}/files/meta?id=${encodeURIComponent(id)}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { path?: unknown };
      return typeof body.path === "string" && body.path ? body.path : null;
    } catch {
      return null;
    }
  }

  addManual(addr: string): Promise<any> {
    return this.call("/peer/add", { addr });
  }

  refresh(): Promise<any> {
    return this.call("/peer/refresh");
  }

  /** 局域网市场：本机 peer 的公告 / 墓碑 / 可得性清单（GET 对 LAN 开放）。 */
  marketManifestLocal(): Promise<any> {
    return this.request("GET", "/market/manifest");
  }

  /** 打开市场 tab 时逐个在线节点拉一次；404 = 旧节点，不支持市场但仍算在线。 */
  async marketManifestRemote(addr: string, port: number): Promise<any> {
    const res = await fetch(`http://${peerHost(addr)}:${port}/market/manifest`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      let message = `peer 回 ${res.status}`;
      try {
        message = (JSON.parse(body) as { error?: string }).error || message;
      } catch {
        /* plain text */
      }
      throw new Error(message);
    }
    return await res.json();
  }

  /** 只按 sha256 取字节；下载方自己按清单的 sha256 + size 强校验。 */
  async marketBlobRemote(addr: string, port: number, sha256: string): Promise<Buffer> {
    const res = await fetch(`http://${peerHost(addr)}:${port}/market/blob?sha256=${encodeURIComponent(sha256)}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`peer 回 ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  /** POST /market/publish 只对本机回环开放，bridge 把自描述帧原样交给 peer。 */
  async marketPublishLocal(frame: Buffer): Promise<any> {
    const res = await fetch(`http://127.0.0.1:${this.opts.port}/market/publish`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: frame,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      let message = `peer 回 ${res.status}`;
      try {
        message = (JSON.parse(body) as { error?: string }).error || message;
      } catch {
        /* plain text */
      }
      throw new Error(message);
    }
    return await res.json();
  }
}

/** IPv6 字面量要套方括号才能拼进 URL；IPv4 / 主机名原样。 */
function peerHost(addr: string): string {
  return addr.includes(":") && !addr.startsWith("[") ? `[${addr}]` : addr;
}

/** `peer/dist/index.js`，从 bridge 的 dist 与 src 都指得对。 */
export function peerEntry(): string | null {
  const found: string[] = [];
  try {
    found.push(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "peer", "dist", "index.js"));
  } catch {
    /* exotic loader */
  }
  found.push(path.resolve(process.cwd(), "peer", "dist", "index.js"));
  return found.find((p) => fs.existsSync(p)) ?? null;
}
