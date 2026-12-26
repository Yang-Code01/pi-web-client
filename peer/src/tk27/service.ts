/**
 * TK27 房间服务：本机房间管理、跨机房间聚合发现（走内网通 discovery 在线列表）、
 * 静态资源与房间管理 HTTP 路由、`/tk27/ws` WebSocket 升级入口。
 */
import path from "node:path";
import type http from "node:http";
import type { Duplex } from "node:stream";
import {
  configureTk27Cache,
  HUB_STUB_JS,
  HUB_SWITCH_STUB_JS,
  LAN_BOOT_JS,
  safeRel,
  serveAsset,
  serveIndexHtml,
} from "./assets.ts";
import type { AssetResult } from "./assets.ts";
import { loadSim } from "./simmod.ts";
import { prepareMap } from "./world-cache.ts";
import { Tk27Room } from "./room.ts";
import type { RoomSummary } from "./room.ts";
import { isTk27Map, isTk27Mode } from "./room-types.ts";
import { LAN_ZH_JS } from "./lan-zh.ts";
import { acceptWebSocket } from "./ws.ts";

export interface Tk27DiscoveryLike {
  online(): { nodeId: string; nickname: string; addr: string; port: number }[];
}

export interface Tk27ServiceOpts {
  port: number;
  nickname: string | (() => string);
  nodeId: string;
  stateDir: string;
  discovery?: Tk27DiscoveryLike;
  log?: (msg: string) => void;
}

export interface Tk27HttpCtx {
  url: URL;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  loopback: boolean;
  readBody: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
}

export interface DiscoveredRoom extends RoomSummary {
  host: string;
  peerPort: number;
  ownerNodeId: string;
  local: boolean;
  gameUrl: string;
}

const MAP_META: Record<string, { name: string; cn: string }> = {
  switchyard: { name: "Switchyard", cn: "编组站" },
  piazza: { name: "Monteluna", cn: "月光广场" },
};

const MODE_META: Record<string, { name: string; limits: number[] }> = {
  ffa: { name: "个人死斗", limits: [15, 20, 30, 50] },
  tdm: { name: "团队死斗", limits: [20, 30, 40, 60] },
  climb: { name: "枪王进阶", limits: [8, 12, 16, 24] },
};

class Tk27Service {
  private rooms = new Map<string, Tk27Room>();
  private ipRoom = new Map<string, { roomId: string; at: number }>();
  private opts: Tk27ServiceOpts = { port: 0, nickname: "player", nodeId: "", stateDir: "" };
  inited = false;

  init(opts: Tk27ServiceOpts): void {
    this.opts = opts;
    configureTk27Cache(path.join(opts.stateDir, "tk27-cache"));
    void loadSim().catch((err: unknown) => this.opts.log?.(`[tk27] 预载模拟模块失败：${String(err)}`));
    this.inited = true;
  }

  private requireInit(): void {
    if (!this.inited) throw new Error("TK27 服务尚未初始化");
  }

  private noteIpRoom(ip: string, roomId: string): void {
    this.ipRoom.set(ip || "unknown", { roomId, at: Date.now() });
  }

  private pickRoomForUpgrade(req: http.IncomingMessage, explicit: string | null): Tk27Room | undefined {
    if (explicit) {
      const r = this.rooms.get(explicit);
      if (r && !r.isClosed) return r;
    }
    const ip = req.socket.remoteAddress ?? "unknown";
    const rec = this.ipRoom.get(ip);
    if (rec && Date.now() - rec.at < 120_000) {
      const r = this.rooms.get(rec.roomId);
      if (r && !r.isClosed) return r;
    }
    const active = this.listLocalRooms();
    if (active.length === 1) return this.rooms.get(active[0].id);
    return undefined;
  }

  localRoomExists(id: string): boolean {
    const r = this.rooms.get(id);
    return !!r && !r.isClosed;
  }

  rememberBrowserRoom(ip: string, roomId: string): void {
    this.noteIpRoom(ip, roomId);
  }

  listLocalRooms(): RoomSummary[] {
    // 人机房只对开它的本机入口开放，不进局域网房间列表（避免邻居误入打电脑的房间）
    return [...this.rooms.values()].filter((r) => !r.isClosed && r.botTotal === 0).map((r) => r.summary);
  }

  closeRoom(id: string): boolean {
    return this.removeRoom(id);
  }

  private removeRoom(id: string): boolean {
    const room = this.rooms.get(id);
    if (!room) return false;
    this.rooms.delete(id);
    room.close();
    this.opts.log?.(`[tk27] 关房 ${id}`);
    return true;
  }

  private myName(): string {
    const n = typeof this.opts.nickname === "function" ? this.opts.nickname() : this.opts.nickname;
    return n || "内网玩家";
  }

  private parseRoomOptions(body: Record<string, unknown>) {
    const map = typeof body.map === "string" && isTk27Map(body.map) ? body.map : "switchyard";
    const modeId = typeof body.mode === "string" && isTk27Mode(body.mode) && MODE_META[body.mode] ? body.mode : "ffa";
    const fallbackName = this.myName();
    const cleanOwner = typeof body.ownerName === "string" ? body.ownerName.trim() : "";
    const cleanTitle = typeof body.title === "string" ? body.title.trim() : "";
    const ownerName = cleanOwner ? cleanOwner.slice(0, 40) : fallbackName;
    const title = cleanTitle ? cleanTitle.slice(0, 28) : `${ownerName} 的房间`;
    const limit = boundedInt(body.limit, 5, 200, MODE_META[modeId].limits[2]);
    const bots = boundedInt(body.bots, 1, 12, 0);
    return { map, modeId, ownerName, title, limit, bots };
  }

  async openRoom(body: Record<string, unknown>): Promise<RoomSummary> {
    this.requireInit();
    const opt = this.parseRoomOptions(body);
    const isSolo = opt.bots > 0;
    // 人机房是单人即时对抗：已有同配置人机房但有人在线时，若参数一致直接复用；
    // 参数（limit/标题）不同则给旧房改 limit，避免改了击杀上限还进旧局。
    // 如果同房已有真人在玩且 limit 不同，新开一间互不干扰。
    for (const r of this.rooms.values()) {
      if (r.isClosed || r.map !== opt.map || r.modeId !== opt.modeId || r.botTotal !== opt.bots) continue;
      if (r.playerCount >= 16) continue;
      if (!isSolo || r.summary.limit === opt.limit) return r.summary;
    }
    const room = new Tk27Room(
      {
        id: "",
        title: isSolo ? `${opt.ownerName} 的人机对战` : opt.title,
        map: opt.map,
        modeId: opt.modeId,
        ownerName: opt.ownerName,
        ownerNodeId: this.opts.nodeId,
        limit: opt.limit,
        bots: opt.bots,
      },
      (id) => this.removeRoom(id),
    );
    this.creatingSet.add(room.id);
    try {
      // 注意：房间 start 之后才放进 this.rooms，避免准备地图期间被空闲回收扫描到
      const sim = await loadSim();
      const pm = await prepareMap(opt.map);
      room.start(sim, pm);
      this.rooms.set(room.id, room);
      this.opts.log?.(`[tk27] 开房 ${room.id} ${opt.map}/${opt.modeId}（${opt.ownerName}）`);
      return room.summary;
    } catch (err) {
      this.rooms.delete(room.id);
      room.close();
      throw err;
    } finally {
      this.creatingSet.delete(room.id);
    }
  }

  private readonly creatingSet = new Set<string>();

  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      return false;
    }
    if (url.pathname !== "/tk27/ws") return false;
    const room = this.pickRoomForUpgrade(req, url.searchParams.get("room"));
    if (!room || room.isClosed) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return true;
    }
    const ws = acceptWebSocket(req, socket, head);
    if (!ws) return true;
    room.attachSocket(ws);
    return true;
  }

  private gameUrlFor(host: string, peerPort: number, room: { id: string; map: string; mode: string }): string {
    const q = new URLSearchParams({
      lan: "1",
      room: room.id,
      map: room.map,
      mode: room.mode,
      sky: "today",
      cls: "vanguard",
    });
    return `http://${host}:${peerPort}/tk27/?${q.toString()}`;
  }

  private mapRemoteRooms(
    p: { nodeId: string; nickname: string; addr: string; port: number },
    rows: unknown,
  ): DiscoveredRoom[] {
    if (!Array.isArray(rows)) return [];
    const out: DiscoveredRoom[] = [];
    for (const item of rows) {
      const one = remoteRoomOf(p, item, this.gameUrlFor.bind(this));
      if (one) out.push(one);
    }
    return out.slice(0, 30);
  }

  private async fetchPeerRooms(p: {
    nodeId: string;
    nickname: string;
    addr: string;
    port: number;
  }): Promise<DiscoveredRoom[]> {
    try {
      const res = await fetch(`http://${p.addr}:${p.port}/tk27/api/rooms`, { signal: AbortSignal.timeout(900) });
      if (!res.ok) return [];
      const data = (await res.json()) as { rooms?: unknown };
      return this.mapRemoteRooms(p, data.rooms);
    } catch {
      return [];
    }
  }

  async discoverRooms(): Promise<DiscoveredRoom[]> {
    this.requireInit();
    const out: DiscoveredRoom[] = [];
    for (const r of this.rooms.values()) {
      if (r.isClosed) continue;
      const s = r.summary;
      out.push({
        ...s,
        host: "127.0.0.1",
        peerPort: this.opts.port,
        ownerNodeId: r.ownerNodeId,
        local: true,
        gameUrl: this.gameUrlFor("127.0.0.1", this.opts.port, { id: s.id, map: s.map, mode: s.mode }),
      });
    }
    const peers = this.opts.discovery ? this.opts.discovery.online() : [];
    const lists = await Promise.all(peers.map((p) => this.fetchPeerRooms(p)));
    for (const list of lists) out.push(...list);
    return out;
  }

  whoami() {
    return { nickname: this.myName(), port: this.opts.port, nodeId: this.opts.nodeId };
  }

  meta() {
    return {
      maps: Object.entries(MAP_META).map(([id, m]) => ({ id, name: m.name, cn: m.cn })),
      modes: Object.entries(MODE_META).map(([id, m]) => ({ id, name: m.name, limits: m.limits })),
    };
  }

  stop(): void {
    for (const r of this.rooms.values()) r.close();
    this.rooms.clear();
  }
}

function boundedInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : fallback;
}

function strField(v: unknown, fallback: string, max: number): string {
  if (typeof v !== "string" || !v) return fallback;
  return v.slice(0, max);
}

function numField(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function remoteRoomOf(
  p: { nodeId: string; nickname: string; addr: string; port: number },
  item: unknown,
  makeUrl: (host: string, port: number, r: { id: string; map: string; mode: string }) => string,
): DiscoveredRoom | null {
  if (!item || typeof item !== "object") return null;
  const r = item as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.map !== "string" || !isTk27Map(r.map)) return null;
  if (typeof r.mode !== "string" || !isTk27Mode(r.mode)) return null;
  return {
    id: r.id,
    title: strField(r.title, "TK27 房间", 28),
    map: r.map,
    mode: r.mode,
    ownerName: strField(r.ownerName, p.nickname, 18),
    ownerNodeId: p.nodeId,
    players: numField(r.players, 0),
    maxPlayers: numField(r.maxPlayers, 16),
    limit: numField(r.limit, 30),
    scoreLimit: numField(r.scoreLimit, numField(r.limit, 30)),
    host: p.addr,
    peerPort: p.port,
    local: false,
    gameUrl: makeUrl(p.addr, p.port, { id: r.id, map: r.map, mode: r.mode }),
  };
}

const service = new Tk27Service();

export function initTk27(opts: Tk27ServiceOpts): void {
  service.init(opts);
}

export function stopTk27(): void {
  service.stop();
}

export function handleTk27Upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
  return service.handleUpgrade(req, socket, head);
}

function sendAsset(res: http.ServerResponse, a: AssetResult): void {
  const buf = Buffer.from(a.body.buffer, a.body.byteOffset, a.body.byteLength);
  res.writeHead(a.status, {
    "content-type": a.contentType,
    "content-length": buf.byteLength,
    "cache-control": a.cache ?? "no-cache",
  });
  res.end(buf);
}

function sendJs(res: http.ServerResponse, code: string): void {
  sendAsset(res, { status: 200, contentType: "text/javascript; charset=utf-8", body: new TextEncoder().encode(code) });
}

function stripTk27Rel(pathname: string): string | null {
  let rest = pathname.startsWith("/tk27/") ? pathname.slice(6) : "";
  rest = safeRel(rest) ?? "";
  const m = /^v-[0-9a-f]+\/(.+)$/i.exec(rest);
  if (m) rest = m[1];
  return safeRel(rest);
}

async function handleApiGet(ctx: Tk27HttpCtx): Promise<boolean> {
  const { url, res, json, loopback } = ctx;
  if (url.pathname === "/tk27/api/rooms") {
    json(res, 200, { ok: true, rooms: service.listLocalRooms() });
    return true;
  }
  if (url.pathname === "/tk27/api/me") {
    if (!loopback) return (json(res, 403, { error: "仅限本机访问" }), true);
    // 每次请求现取最新内网通昵称（用户改昵称后不用重启游戏页）
    json(res, 200, { ok: true, nickname: service.whoami().nickname });
    return true;
  }
  if (url.pathname === "/tk27/api/discover") {
    if (!loopback) return (json(res, 403, { error: "仅限本机访问" }), true);
    json(res, 200, {
      ok: true,
      rooms: await service.discoverRooms(),
      meta: service.meta(),
      self: {
        nickname: service.whoami().nickname,
        port: service.whoami().port,
        nodeId: service.whoami().nodeId,
      },
    });
    return true;
  }
  return false;
}

/** 防跨站伪造本机开房：非 GET 且存在 Origin 时必须是本机 peer 自己的 Origin；Sec-Fetch-Site=cross-site 一律拒绝。 */
function isTrustedMutation(req: http.IncomingMessage, port: number): boolean {
  if (req.headers["sec-fetch-site"] === "cross-site") return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return (
      (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1") && Number(u.port) === port
    );
  } catch {
    return false;
  }
}

async function handleApiPost(ctx: Tk27HttpCtx): Promise<boolean> {
  const { url, req, res, json, loopback, readBody } = ctx;
  if (url.pathname !== "/tk27/api/open" && url.pathname !== "/tk27/api/close") return false;
  if (!loopback) return (json(res, 403, { error: "仅限本机开房/关房" }), true);
  // 桥 /api/peer/tk27/open 转发的请求体已带 JSON content-type；外部简单跨源表单/文本不带合法 JSON
  const ct = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!isTrustedMutation(req, service.whoami().port)) return (json(res, 403, { error: "拒绝跨站请求" }), true);
  if (!ct.includes("application/json")) return (json(res, 415, { error: "仅接受 application/json" }), true);
  const body: Record<string, unknown> | null = await readBody(req).catch(() => null);
  if (!body || typeof body !== "object") return (json(res, 400, { error: "请求体必须是 JSON 对象" }), true);
  if (url.pathname === "/tk27/api/close") {
    const id = typeof body.id === "string" ? body.id : "";
    const local = service.listLocalRooms();
    const ok = id ? service.closeRoom(id) : local.length > 0 && local.every((r) => service.closeRoom(r.id));
    json(res, 200, { ok });
    return true;
  }
  try {
    const room = await service.openRoom(body);
    json(res, 200, { ok: true, room });
  } catch (err) {
    json(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
  return true;
}

async function handleTk27Static(ctx: Tk27HttpCtx, p: string): Promise<boolean> {
  const { url, req, res, json } = ctx;
  if (req.method !== "GET") {
    json(res, 405, { error: "method not allowed" });
    return true;
  }
  if (p === "/tk27" || p === "/tk27/" || p === "/tk27/index.html") {
    const roomId = url.searchParams.get("room");
    if (roomId && service.localRoomExists(roomId)) {
      service.rememberBrowserRoom(req.socket.remoteAddress ?? "", roomId);
    }
    sendAsset(res, await serveIndexHtml());
    return true;
  }
  if (p === "/tk27/lan-boot.js") {
    sendJs(res, LAN_BOOT_JS);
    return true;
  }
  if (p === "/tk27/lan-zh.js") {
    sendJs(res, LAN_ZH_JS);
    return true;
  }
  if (p === "/tk27/sky") {
    json(res, 200, { sky: "today" });
    return true;
  }
  const rel = stripTk27Rel(p);
  if (!rel) {
    json(res, 400, { error: "bad path" });
    return true;
  }
  sendAsset(res, await serveAsset(rel, url.search));
  return true;
}

function isTk27Path(p: string): boolean {
  return p.startsWith("/tk27") || p === "/hub/profiles/game.mjs" || p === "/hub/pad/switch.js";
}

/** 转调入口：在 `peer/src/games-http.ts` 最先调用。命中 `/tk27` 或 `/hub/...` 返回 true。 */
export async function handleTk27Http(ctx: Tk27HttpCtx): Promise<boolean> {
  const p = ctx.url.pathname;
  if (!isTk27Path(p)) return false;
  if (!service.inited) {
    ctx.json(ctx.res, 503, { error: "MiniCod 服务尚未就绪" });
    return true;
  }
  try {
    if (p === "/hub/profiles/game.mjs") return (sendJs(ctx.res, HUB_STUB_JS), true);
    if (p === "/hub/pad/switch.js") return (sendJs(ctx.res, HUB_SWITCH_STUB_JS), true);
    if (p === "/tk27/telemetry" || p === "/tk27/report") {
      ctx.res.writeHead(204);
      ctx.res.end();
      return true;
    }
    if (p.startsWith("/tk27/api/")) {
      if (ctx.req.method === "GET") return await handleApiGet(ctx);
      if (ctx.req.method === "POST") return await handleApiPost(ctx);
      ctx.json(ctx.res, 405, { error: "method not allowed" });
      return true;
    }
    return await handleTk27Static(ctx, p);
  } catch (err) {
    ctx.json(ctx.res, 500, { error: err instanceof Error ? err.message : String(err) });
    return true;
  }
}
