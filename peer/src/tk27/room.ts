/**
 * 一间 TK27 对局：跑原版 120Hz `playTick`、权威子弹/门玻璃模拟、按 lane 独立 `wire()` 发原版二进制快照。
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { SimApi, ModeInfo, SimWorld } from "./simmod.ts";
import type { Tk27Lane, Tk27Player, Tk27RoomOpts, FlyingBullet, CmdItem } from "./room-types.ts";
import type { WsPeer } from "./ws.ts";
import type { PreparedMap } from "./world-cache.ts";
import { instantiateRoomWorld } from "./world-cache.ts";
import { remoteSnapRow, rosterMsg, spawnPlayer } from "./roster.ts";
import type { RosterHost } from "./roster.ts";
import { fullFixState, stepDoors } from "./doors.ts";
import type { DoorBridge } from "./doors.ts";
import { doBoom, doMelee, spawnShot, stepBullets } from "./combat.ts";
import type { CombatHost } from "./combat.ts";
import { cleanName, hurtPlayerLogic, stepPlayerLogic } from "./player-logic.ts";
import type { PlayerLogicHost } from "./player-logic.ts";
import { buildNavCells, createBotBrain, stepBotBrain } from "./bot.ts";
import type { BotBrain, BotNavCell } from "./bot.ts";

export interface RoomSummary {
  id: string;
  title: string;
  map: string;
  mode: string;
  ownerName: string;
  ownerNodeId: string;
  players: number;
  maxPlayers: number;
  limit: number;
  scoreLimit: number;
}

const MAX_PLAYERS = 16;

export class Tk27Room {
  readonly id: string;
  readonly title: string;
  readonly map: string;
  readonly modeId: string;
  readonly ownerName: string;
  readonly ownerNodeId: string;
  readonly createdAt = Date.now();

  private sim!: SimApi;
  private mode!: ModeInfo;
  private world!: SimWorld;
  private base!: SimWorld;
  private spawns: import("./world-cache.ts").SpawnPoint[] = [];
  private waterHazard: { x0?: number; x1?: number; below?: number } | null = null;
  private deepHazard: { x?: number; y?: number } | null = null;
  private players = new Map<number, Tk27Player>();
  private lanes = new Set<Tk27Lane>();
  private bullets: FlyingBullet[] = [];
  private points: [number, number] = [0, 0];
  private limit: number;
  private endsAtMs: number;
  private over = false;
  private overUntil = 0;
  private roundEndsAt = 0;
  private tick = 0;
  private timer: NodeJS.Timeout | null = null;
  private accMs = 0;
  private lastPumpAt = Date.now();
  private closed = false;
  private rosterDirty = true;
  private lastRosterSent = 0;
  private onEmpty: (id: string) => void;
  private readonly botCount: number;
  private navCells: BotNavCell[] | null = null;
  private botBrains = new Map<number, BotBrain>();
  private botSeqBase = 0;
  private noHumanSince = 0;
  private navBuilding = false;

  constructor(opts: Tk27RoomOpts, onEmpty: (id: string) => void) {
    this.id = opts.id || randomUUID().slice(0, 8);
    this.title = cleanName(opts.title, "TK27 房间").slice(0, 28) || "TK27 房间";
    this.map = opts.map;
    this.modeId = opts.modeId;
    this.ownerName = cleanName(opts.ownerName, "内网玩家");
    this.ownerNodeId = opts.ownerNodeId;
    this.limit = opts.limit ?? 0;
    this.botCount = Math.max(0, Math.min(12, Math.round(opts.bots ?? 0)));
    const t = (opts.time ?? 0) > 10 ? (opts.time ?? 300) * 1000 : 300_000;
    this.roundEndsAt = t;
    this.endsAtMs = Date.now() + t;
    this.onEmpty = onEmpty;
  }

  start(sim: SimApi, pm: PreparedMap): void {
    this.sim = sim;
    this.mode = sim.modes.MODES[this.modeId] ?? sim.modes.MODES.ffa;
    this.world = instantiateRoomWorld(pm, sim);
    this.base = pm.base;
    this.spawns = pm.spawns;
    this.waterHazard = pm.water;
    this.deepHazard = pm.deep ?? null;
    if (!this.limit) this.limit = this.mode.limit || 30;
    if (this.mode.time) this.roundEndsAt = this.mode.time * 1000;
    this.endsAtMs = Date.now() + this.roundEndsAt;
    if (this.botCount > 0) this.spawnBots(this.botCount);
    this.timer = setInterval(() => this.pump(), 4);
    this.timer.unref?.();
  }

  get summary(): RoomSummary {
    const count = [...this.players.values()].filter((p) => !p.offlineAt && !p.isBot).length;
    return {
      id: this.id,
      title: this.title,
      map: this.map,
      mode: this.modeId,
      ownerName: this.ownerName,
      ownerNodeId: this.ownerNodeId,
      players: count,
      maxPlayers: MAX_PLAYERS,
      limit: this.limit,
      scoreLimit: this.limit,
    };
  }

  get playerCount(): number {
    return this.summary.players;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get botTotal(): number {
    return this.botCount;
  }

  private botTeamFor(i: number, n: number): number {
    if (!this.mode.teams) return 0;
    const allies = Math.min(2, Math.floor(n / 2));
    return n >= 2 && i < allies ? 1 : 2;
  }

  private spawnBots(n: number): void {
    const classes = Object.keys(this.sim.rules.CLASSES).filter((k) => k !== "royal");
    const pool = classes.length ? classes : this.sim.rules.CLIST;
    const names = [
      "MiniCod-阿尔法",
      "MiniCod-铁壁",
      "MiniCod-幽灵",
      "MiniCod-猎鹰",
      "MiniCod-霜刃",
      "MiniCod-雷霆",
      "MiniCod-沙暴",
      "MiniCod-夜莺",
      "MiniCod-磐石",
      "MiniCod-疾风",
      "MiniCod-北极星",
      "MiniCod-赤焰",
    ];
    for (let i = 0; i < n; i++) {
      const id = this.allocId();
      const clsId = pool[(i * 3) % pool.length] ?? "vanguard";
      const cls = this.sim.rules.CLASSES[clsId] ?? this.sim.rules.CLASSES.vanguard;
      const p: Tk27Player = {
        id,
        key: `bot-${randomBytes(8).toString("hex")}`,
        name: names[i % names.length] || `MiniCod 人机 ${i + 1}`,
        clsId: cls.id,
        clsObj: cls,
        nextClsId: null,
        // TDM 人机：真人固定进 team 1，少量 bot（至多 n/2 且最多 2 个）做队友进 team 1，其余进敌方 team 2
        team: this.botTeamFor(i, n),
        look: "",
        s: this.sim.move.spawnState(0, 0, 0),
        g: this.sim.rules.newGun(cls),
        simGait: 0,
        hp: cls.hp,
        alive: false,
        life: 0,
        score: 0,
        kills: 0,
        deaths: 0,
        assists: 0,
        yaw: 0,
        pitch: 0,
        lastCmdSeq: 0,
        queue: [],
        lastB: 0,
        useWas: false,
        lastHurtAt: Date.now(),
        shieldUntil: 0,
        respawnAt: 0,
        events: [],
        lanes: new Set(),
        offlineAt: 0,
        isBot: true,
      };
      this.players.set(id, p);
      spawnPlayer(this.rosterHost(), p, false);
      this.botBrains.set(id, createBotBrain());
    }
    this.navCells = null; // 惰性到首次 tick 再建，避免开房 start() 内同步阻塞
    this.botSeqBase = 1000;
    this.rosterDirty = true;
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const lane of this.lanes) lane.ws.close(1001, "room closed");
    this.lanes.clear();
    this.players.clear();
  }

  private rosterHost(): RosterHost {
    return {
      sim: this.sim,
      mode: this.mode,
      map: this.map,
      tick: this.tick,
      players: this.players,
      spawns: this.spawns,
      world: this.world,
      points: this.points,
      limit: this.limit,
      endsAtMs: this.endsAtMs,
      over: this.over,
    };
  }

  private combatHost(): CombatHost {
    return {
      sim: this.sim,
      world: this.world,
      base: this.base,
      mode: this.mode,
      tick: this.tick,
      players: this.players,
      bullets: this.bullets,
      emitAll: (ev, exceptId) => this.emitAll(ev, exceptId),
      sendText: (m, exceptId) => this.sendText(m, exceptId),
      mate: (a, bId) => this.isMate(a, bId),
      hurt: (q, attacker, dmg, w, part, zone, dir, blast) =>
        hurtPlayerLogic(this.logicHost(), q, attacker, dmg, w, part, zone, dir, Date.now(), blast),
    };
  }

  private logicHost(): PlayerLogicHost {
    return {
      sim: this.sim,
      world: this.world,
      players: this.players,
      teams: !!this.mode.teams,
      respawnSec: this.mode.respawn || 1.2,
      healOnKill: this.mode.heal || 0,
      modeLadder: !!this.mode.ladder?.length,
      water: this.waterHazard,
      deep: this.deepHazard,
      roster: () => this.rosterHost(),
      onShotTick: (p, spray, top) => spawnShot(this.combatHost(), p, spray, top),
      onShellFire: (p) => this.emitAll(this.shellMsg(p), p.id),
      onMelee: (p) => doMelee(this.combatHost(), p),
      onBoom: (p, boom) => doBoom(this.combatHost(), p, boom),
      onRosterChange: () => {
        this.rosterDirty = true;
      },
      onTeamPoint: (team) => {
        if (team === 1) this.points[0]++;
        else if (team === 2) this.points[1]++;
        this.rosterDirty = true;
      },
      emitTo: (p, ev) => p.events.push(ev),
      emitAll: (ev, exceptId) => this.emitAll(ev, exceptId),
    };
  }

  private shellMsg(p: Tk27Player): Record<string, unknown> {
    const clamp = (v: number) => Math.max(-120, Math.min(120, v));
    return {
      k: 5,
      a: p.id,
      b: p.g.shots & 255,
      x: p.g.nx,
      y: p.g.ny,
      z: p.g.nz,
      ux: clamp(p.g.ux),
      uy: clamp(p.g.uy),
      uz: clamp(p.g.uz),
    };
  }

  private isMate(a: Tk27Player, bId: number): boolean {
    const b = this.players.get(bId);
    if (!b || a.id === b.id) return a.id === bId;
    return !!this.mode.teams && !!a.team && a.team === b.team;
  }

  private emitAll(ev: Record<string, unknown>, exceptId?: number): void {
    for (const p of this.players.values()) {
      if (p.id !== exceptId && !p.offlineAt) p.events.push(ev);
    }
  }

  private sendText(msg: Record<string, unknown>, exceptId?: number): void {
    const s = JSON.stringify(msg);
    for (const lane of this.lanes) {
      if (lane.player && lane.player.id === exceptId) continue;
      if (lane.ws.closed) continue;
      try {
        lane.ws.sendText(s);
      } catch {
        /* ignore broken lane */
      }
    }
  }

  private sendLaneText(lane: Tk27Lane, msg: Record<string, unknown>): void {
    if (lane.ws.closed) return;
    try {
      lane.ws.sendText(JSON.stringify(msg));
    } catch {
      /* ignore */
    }
  }

  attachSocket(ws: WsPeer): void {
    const lane: Tk27Lane = {
      ws,
      rx: this.sim.proto.wire(),
      player: null,
      key: null,
      cull: null,
    };
    lane.cull = setTimeout(() => {
      // 还没绑定玩家时才清理；bindLane 会把定时器清掉。
      if (!lane.player && !lane.ws.closed) ws.close(1000, "hello timeout");
    }, 15_000);
    lane.cull.unref?.();
    this.lanes.add(lane);
    ws.onMessage = (data) => this.onLaneMessage(lane, data);
    ws.onClose = () => this.onLaneClose(lane);
  }

  private onLaneMessage(lane: Tk27Lane, data: string | Uint8Array | ArrayBuffer): void {
    if (this.closed) return;
    if (typeof data !== "string") {
      this.onLaneBinary(lane, data);
      return;
    }
    this.onLaneText(lane, data);
  }

  private onLaneBinary(lane: Tk27Lane, data: Uint8Array | ArrayBuffer): void {
    const p = lane.player;
    if (!p) return;
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
    const decoded = this.sim.proto.decodeInput(ab);
    if (decoded) this.enqueueInput(p, decoded.cmds, decoded.first);
  }

  private onLaneText(lane: Tk27Lane, text: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(Buffer.from(text).toString("utf8")) as Record<string, unknown>;
    } catch {
      return;
    }
    if (msg.t === "hello") this.handleHello(lane, msg);
    else if (msg.t === "lane") this.handleLaneKey(lane, msg);
    else if (msg.t === "at") {
      // 大厅预看：静默忽略。绝不能回 wait——客户端 Link 收到 wait 会启动 asked 计时器，
      // 2.5s 内没收到 welcome 就把整条 lane 判死重连。
    } else if (msg.t === "bye") {
      if (lane.player) this.detachLane(lane);
      lane.key = null;
    } else if (msg.t === "class" && lane.player && typeof msg.cls === "string") {
      if (this.sim.rules.CLASSES[msg.cls]) lane.player.nextClsId = msg.cls;
    }
  }

  private enqueueInput(p: Tk27Player, cmds: { b: number; yaw: number; pitch: number }[], first: number): void {
    if (!p.alive || p.offlineAt || this.over) return;
    const queued = new Set(p.queue.map((c) => c.seq));
    for (let i = 0; i < cmds.length && i < 32; i++) {
      const seq = (first + i) >>> 0;
      if (seq <= p.lastCmdSeq || queued.has(seq)) continue;
      if (seq - p.lastCmdSeq > 2000) continue; // 防异常跳号
      const c = cmds[i];
      p.queue.push({ seq, b: c.b, yaw: c.yaw, pitch: c.pitch });
      queued.add(seq);
    }
    p.queue.sort((a: CmdItem, b: CmdItem) => a.seq - b.seq);
    if (p.queue.length > 180) p.queue.splice(0, p.queue.length - 180);
  }

  private pickTeam(): number {
    if (!this.mode.teams) return 0;
    if (this.botCount > 0) return 1; // 人机房真人固定和 team 1 的人机队友一队
    let t1 = 0,
      t2 = 0;
    for (const p of this.players.values()) {
      if (p.offlineAt) continue;
      if (p.team === 1) t1++;
      else if (p.team === 2) t2++;
    }
    return t1 <= t2 ? 1 : 2;
  }

  private allocId(): number {
    for (let i = 1; i <= 250; i++) if (!this.players.has(i)) return i;
    throw new Error("房间人数已满");
  }

  private handleHello(lane: Tk27Lane, msg: Record<string, unknown>): void {
    if (lane.player) return;
    const key = typeof msg.key === "string" && msg.key ? msg.key : "";
    let p = key ? [...this.players.values()].find((q) => q.key === key) : undefined;
    if (!p) {
      if (this.playerCount >= MAX_PLAYERS) {
        this.sendLaneText(lane, { t: "err", msg: "房间已满" });
        return;
      }
      const clsId = typeof msg.cls === "string" && this.sim.rules.CLASSES[msg.cls] ? msg.cls : "vanguard";
      const cls = this.sim.rules.CLASSES[clsId] ?? this.sim.rules.CLASSES[this.sim.rules.CLIST[0]];
      p = {
        id: this.allocId(),
        key: randomBytes(16).toString("hex"),
        name: cleanName(msg.name, `player${Math.floor(Math.random() * 1000)}`),
        clsId: cls.id,
        clsObj: cls,
        nextClsId: null,
        team: this.pickTeam(),
        look: "",
        s: this.sim.move.spawnState(0, 0, 0),
        g: this.sim.rules.newGun(cls),
        simGait: 0,
        hp: cls.hp,
        alive: false,
        life: 0,
        score: 0,
        kills: 0,
        deaths: 0,
        assists: 0,
        yaw: 0,
        pitch: 0,
        lastCmdSeq: 0,
        queue: [],
        lastB: 0,
        useWas: false,
        lastHurtAt: Date.now(),
        shieldUntil: 0,
        respawnAt: 0,
        events: [],
        lanes: new Set(),
        offlineAt: 0,
      };
      this.players.set(p.id, p);
      spawnPlayer(this.rosterHost(), p, false);
    } else {
      p.offlineAt = 0;
      p.name = cleanName(msg.name, p.name);
    }
    this.bindLane(lane, p);
    // 以这位玩家的视角同步一次全新门玻璃状态
    this.sendLaneText(lane, { t: "welcome", id: p.id, key: p.key, mode: this.modeId, sky: "today" });
    this.sendLaneText(lane, rosterMsg(this.rosterHost()));
    this.sendLaneText(lane, fullFixState(this.world));
    this.rosterDirty = true;
    this.flushSnapshotFor(p);
  }

  private handleLaneKey(lane: Tk27Lane, msg: Record<string, unknown>): void {
    const key = typeof msg.key === "string" ? msg.key : "";
    if (!key) return;
    const p = [...this.players.values()].find((q) => q.key === key);
    if (!p) return;
    if (lane.player && lane.player !== p) this.detachLane(lane);
    this.bindLane(lane, p);
    this.sendLaneText(lane, { t: "lane", last: p.lastCmdSeq });
  }

  private detachLane(lane: Tk27Lane): void {
    const p = lane.player;
    if (!p) return;
    p.lanes.delete(lane);
    lane.player = null;
    if (!p.lanes.size && !p.offlineAt) {
      p.offlineAt = Date.now();
      p.queue.length = 0;
      this.rosterDirty = true;
    }
  }

  private onLaneClose(lane: Tk27Lane): void {
    if (lane.cull) clearTimeout(lane.cull);
    this.lanes.delete(lane);
    this.detachLane(lane);
  }

  private bindLane(lane: Tk27Lane, p: Tk27Player): void {
    if (lane.cull) {
      clearTimeout(lane.cull);
      lane.cull = null;
    }
    lane.player = p;
    lane.key = p.key;
    p.offlineAt = 0;
    p.lanes.add(lane);
  }

  private resetRound(): void {
    this.points = [0, 0];
    this.over = false;
    this.overUntil = 0;
    this.endsAtMs = Date.now() + this.roundEndsAt;
    for (const p of this.players.values()) {
      p.score = 0;
      p.kills = 0;
      p.deaths = 0;
      spawnPlayer(this.rosterHost(), p, true);
    }
    this.world.fix?.reset();
    this.bullets.length = 0;
    this.sendText(fullFixState(this.world));
    this.rosterDirty = true;
    this.flushRoster(true);
  }

  private pump(): void {
    if (this.closed) return;
    const now = Date.now();
    this.accMs += Math.min(100, Math.max(0, now - this.lastPumpAt));
    this.lastPumpAt = now;
    const dtMs = 1000 / 120;
    let steps = 0;
    while (this.accMs >= dtMs && steps++ < 12) {
      this.accMs -= dtMs;
      this.tickOnce(now);
      if (this.closed) return;
    }
    this.flushRoster(false);
    // 空房回收宽限 10 分钟：房主开房后下载几十 MB 模型、切去吃饭都不该把房收掉
    if (!this.playerCount && this.lanes.size === 0 && now - this.createdAt > 600_000) {
      this.onEmpty(this.id);
    }
  }

  /** 人机房空闲回收与 AI 指令注入；返回 false 表示房间已回收关闭。 */
  private stepBots(now: number): boolean {
    if (this.botCount <= 0) return true;
    // 没人连入时给 120s 宽限（几十 MB 地图模型首次下载可能超过 30s），连上后即清零
    if (this.lanes.size === 0) {
      this.noHumanSince = this.noHumanSince || now;
      if (now - this.noHumanSince > 120_000) {
        this.onEmpty(this.id);
        return false;
      }
      return true;
    }
    this.noHumanSince = 0;
    if (this.navBuilding) return true;
    if (!this.navCells) {
      // 延后一个宏任务再建网格：优先让 WS 首屏快照与心跳包发出去
      this.navBuilding = true;
      setImmediate(() => {
        this.navBuilding = false;
        if (this.closed) return;
        this.navCells = buildNavCells(this.sim, this.world, this.world.bounds, this.spawns);
      });
      return true;
    }
    for (const p of this.players.values()) {
      const brain = this.botBrains.get(p.id);
      if (!p.isBot || !brain || !p.alive) continue;
      p.queue.length = 0;
      const cmd = stepBotBrain(
        {
          sim: this.sim,
          world: this.world,
          players: this.players,
          nav: this.navCells,
          spawns: this.spawns,
          modeTeams: !!this.mode.teams,
          tick: this.tick,
          isMate: (a, bId) => this.isMate(a, bId),
        },
        p,
        brain,
      );
      cmd.seq = this.botSeqBase += 1;
      p.queue.push(cmd);
    }
    return true;
  }

  private tickOnce(now: number): void {
    for (const [id, p] of this.players) {
      if (p.offlineAt && now - p.offlineAt > 15_000) {
        this.players.delete(id);
        this.rosterDirty = true;
      }
    }
    if (this.over) {
      if (now >= this.overUntil) this.resetRound();
    } else if (this.stepBots(now)) {
      const lh = this.logicHost();
      for (const p of this.players.values()) stepPlayerLogic(lh, p, now);
      stepBullets(this.combatHost());
      stepDoors(this.doorBridge());
      this.checkRoundEnd(now);
    }
    this.tick++;
    if (this.tick % 2 === 0) {
      for (const p of this.players.values()) {
        if (!p.offlineAt) this.flushSnapshotFor(p);
      }
    }
  }

  private doorBridge(): DoorBridge {
    return {
      world: this.world,
      base: this.base,
      sim: this.sim,
      players: this.players.values(),
      lanes: this.lanes,
      broadcast: (m) => this.sendText(m),
    };
  }

  private checkRoundEnd(now: number): void {
    let winner = false;
    if (this.points[0] >= this.limit || this.points[1] >= this.limit) winner = true;
    if (!this.mode.teams) {
      for (const p of this.players.values()) if (p.score >= this.limit) winner = true;
    }
    if (!winner && now < this.endsAtMs) return;
    this.over = true;
    this.overUntil = now + 8000;
    this.endsAtMs = this.overUntil;
    this.rosterDirty = true;
    this.flushRoster(true);
  }

  private flushRoster(force: boolean): void {
    const now = Date.now();
    if (!force && (!this.rosterDirty || now - this.lastRosterSent < 500)) return;
    this.rosterDirty = false;
    this.lastRosterSent = now;
    this.sendText(rosterMsg(this.rosterHost()));
  }

  private flushSnapshotFor(p: Tk27Player): void {
    if (!p.lanes.size) {
      p.events.length = 0;
      return;
    }
    const rows: Record<string, unknown>[] = [];
    for (const q of this.players.values()) {
      if (q.id === p.id) continue;
      rows.push(remoteSnapRow(q, this.sim.rules.heldId(q.clsObj, q.g) === "knife"));
    }
    const evs = p.events;
    p.events = [];
    const snap = {
      tick: this.tick,
      ack: p.lastCmdSeq >>> 0,
      me: {
        s: p.s,
        g: p.g,
        hp: Math.max(0, Math.min(255, Math.round(p.hp))),
        alive: p.alive,
        life: p.life & 255,
        cls: p.clsObj.index,
      },
      players: rows,
      events: evs,
    };
    for (const lane of p.lanes) {
      if (lane.ws.closed) continue;
      try {
        lane.ws.sendBinary(Buffer.from(this.sim.proto.encodeSnap(snap, lane.rx)));
      } catch {
        /* lane gone */
      }
    }
  }
}
