import { randomBytes, randomInt } from "node:crypto";
import { readJson, statePath, writeJson } from "../../config.ts";
import { PoolTable, PoolTableError, TABLE_ID_RE, TOKEN_RE } from "./table.ts";
import { normalizePoolInvite, normalizePoolResult, poolInviteText, poolResultText, type PoolInvite } from "./card.ts";
import { PoolScores, type PoolScoreBook } from "./scores.ts";
import type { PoolAction, PoolSnapshot } from "./pool-types.ts";

/**
 * 中八的服务层：权威始终在房主进程内存里的 `PoolTable`，客人那台只存「我坐在哪张桌」。
 *
 * 三跳通路：页面 → 本机 `/pool/*`（回环）→ 房主那台 `/peer/pool/*`（局域网）。
 * 房主的桌只活在内存里：进程重启 / 房主离开 = 桌散，客人拿到 410「房主已离开」，不结算。
 */

/** 出错带 HTTP 状态码；409 把最新快照一起带回去，页面拿它重放那一下。 */
export class PoolError extends Error {
  readonly status: number;
  readonly state?: unknown;

  constructor(message: string, status = 400, state?: unknown) {
    super(message);
    this.name = "PoolError";
    this.status = status;
    if (state !== undefined) this.state = state;
  }
}

export interface PoolServiceDeps {
  nodeId: string;
  nickname: () => string;
  log: (msg: string) => void;
  /** 内网通里按 nodeId 找人：出站找房主要用。 */
  discovery: { byId(id: string): { addr: string; port: number } | null };
  /** 发普通消息；邀请卡挂在独立字段 `pool` 上，旧版本只看得到正文那句话。 */
  messages: {
    send(
      to: string,
      text: string,
      via?: unknown,
      replyTo?: unknown,
      opts?: { pool?: PoolInvite; poolResult?: unknown },
    ): void;
  };
  /** 时钟：测试把时间往后拨；缺省用墙上时间。 */
  now?: () => number;
  /** 「我现在坐在哪张桌」落盘的位置：缺省 `statePath("pool", "current.json")`。 */
  file?: string;
  /** 战绩本落盘的位置：缺省 `statePath("pool", "pool-scores.json")`（与斗地主的 `scores.json` 分开）。 */
  scoresFile?: string;
}

export interface PoolCurrent {
  tableId: string;
  token: string;
  host: string;
  role: "host" | "guest";
  /** 我这座的座位口令：每个动作都要带上。 */
  key?: string;
}

export interface PoolStateView {
  current: PoolCurrent;
  state: PoolSnapshot;
}

/** 房主走了 / 桌没了：客人的统一说法（房主那台回 404 或 410 都归到这一句）。 */
const GONE = "房主已离开，这张桌散了";

export class PoolService {
  private table: PoolTable | null = null;
  private current: PoolCurrent | null = null;
  /** 刚散掉的那张桌：留个墓碑，同桌号的局域网请求回 410 而不是 404（好让客人知道是「散了」）。 */
  private closed: { tableId: string; token: string } | null = null;
  private readonly file: string;
  private readonly deps: PoolServiceDeps;
  private readonly now: () => number;
  private readonly scores: PoolScores;
  /** 已经结算过的那一局（`桌号:局号`）：同一局只记一次、只投一次。 */
  private settled: string | null = null;
  /** 桌上见过的人叫什么：客人那台自己不开桌，得靠快照里的昵称记住对手（#952）。 */
  private readonly names = new Map<string, string>();

  constructor(deps: PoolServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.file = deps.file ?? statePath("pool", "current.json");
    this.scores = new PoolScores(deps.nodeId, deps.log, deps.scoresFile ?? statePath("pool", "pool-scores.json"));
  }

  /**
   * 开机读一次落盘。房主那桌只活在内存里，进程重启后已经不存在了 —— 别让页面以为还坐着。
   * 客人座位留着：页面刷新后还要靠它回到那张桌。
   */
  start(): void {
    const saved = this.restore();
    this.current = saved?.role === "guest" ? saved : null;
    if (saved?.role === "host") this.save();
  }

  // ---------------------------------------------------------------- 房主侧

  /** 开一张桌：桌号 4 位数字、桌令牌 16 位十六进制，开桌的人自己坐 0 号位。 */
  open(): PoolStateView {
    if (this.current?.role === "host") throw new PoolError("已经开了一张桌，先把那张关掉", 409);
    if (this.current?.role === "guest") throw new PoolError("你正坐在别人的桌上，先离开那张", 409);
    const tableId = String(randomInt(1000, 10000));
    const token = randomBytes(8).toString("hex");
    const now = this.now();
    const table = new PoolTable({
      tableId,
      token,
      host: this.deps.nodeId,
      hostNickname: this.deps.nickname(),
      rackSeed: randomInt(1, 0x7fffffff),
    });
    table.join(this.deps.nodeId, this.deps.nickname(), now);
    this.table = table;
    this.closed = null;
    this.settled = null;
    this.current = {
      tableId,
      token,
      host: this.deps.nodeId,
      role: "host",
      key: table.seatKey(this.deps.nodeId) ?? undefined,
    };
    this.save();
    this.deps.log(`开了中八桌 ${tableId}`);
    return this.view(now);
  }

  /** 把邀请卡发给页面上勾的人。 */
  invite(targets: string[]): { ok: true; sent: number; failed: string[] } {
    const current = this.current;
    if (current?.role !== "host" || !this.table) throw new PoolError("先开一张桌再邀请", 409);
    const invite: PoolInvite = {
      tableId: current.tableId,
      token: current.token,
      host: this.deps.nodeId,
      hostName: this.deps.nickname(),
    };
    const text = poolInviteText(this.deps.nickname());
    let sent = 0;
    const failed: string[] = [];
    for (const to of targets) {
      try {
        this.deps.messages.send(to, text, undefined, undefined, { pool: invite });
        sent++;
      } catch (err) {
        failed.push(`${to.slice(0, 8)}：${(err as Error).message}`);
      }
    }
    if (!sent && failed.length) throw new PoolError(`一张都没发出去（${failed.join("；")}）`, 400);
    // 部分失败不能吞：房主看到 {ok:true,sent:N} 会以为勾的人都收到了。
    if (failed.length) this.deps.log(`中八邀请没送到：${failed.join("；")}`);
    return { ok: true, sent, failed };
  }

  /** 关掉自己那张桌：留墓碑，别人拿到 410「散了」。 */
  close(): { ok: true } {
    if (!this.table || this.current?.role !== "host") throw new PoolError("你没有开桌", 409);
    this.tombstone();
    this.table = null;
    this.forget();
    return { ok: true };
  }

  /** 离开现在的桌：房主 = 桌散；客人 = 出站告诉房主一声再清掉本机残留。没有桌时也算成功。 */
  async leave(): Promise<{ ok: true }> {
    const current = this.current;
    if (current?.role === "host") {
      this.tombstone();
      this.table = null;
    } else if (current?.role === "guest") {
      // 离开不校验版本：带 rev 会被房主当成「状态落后」回 409，然后被这里吞掉，座位一直挂到掉线扫描。
      await this.remote(current, "act", { nodeId: this.deps.nodeId, key: current.key, act: { kind: "leave" } }).catch(
        () => null,
      );
    }
    this.forget();
    return { ok: true };
  }

  // ---------------------------------------------------------------- 页面侧（都经本机回环）

  /** 点邀请卡：坐上房主的桌。指向本机自己开的桌就不用出站。 */
  async join(input: unknown): Promise<PoolStateView> {
    const invite = normalizePoolInvite(input);
    if (!invite) throw new PoolError("邀请卡格式不对", 400);
    this.assertCanJoin(invite);
    // 已经坐在别人的桌上时点另一张邀请卡：先把旧座位退掉，别在旧桌留一个幽灵座位。
    if (this.current && this.current.tableId !== invite.tableId) await this.leave();
    return invite.host === this.deps.nodeId ? this.joinOwn(invite) : this.joinRemote(invite);
  }

  /**
   * 拉快照 —— 轮询即心跳：每次 `state()` 都刷新本机座位的存在感并推进时间。
   * `since` = 页面已经看过第几杆：房主据此决定这一杆的记录还要不要再下发一次。
   */
  async state(since?: number): Promise<PoolStateView> {
    const current = this.requireCurrent();
    if (current.role === "guest") {
      const { state } = await this.remote<PoolSnapshot>(current, "state", {
        nodeId: this.deps.nodeId,
        key: current.key,
        since,
      });
      this.noteNames(state);
      return { current: { ...current }, state };
    }
    const table = this.requireTable();
    const now = this.now();
    table.heartbeat(this.deps.nodeId, now);
    table.tick(now);
    this.settleIfOver(table, now);
    return { current: { ...current }, state: table.snapshot(now, since) };
  }

  /** 动作进、快照出。`rev` 与座位口令都是必填：前者挡重复提交，后者挡「替别人出杆」。 */
  async act(action: unknown, rev: number, key: string | undefined): Promise<PoolStateView> {
    const current = this.requireCurrent();
    const parsed = parseAction(action, rev);
    if (current.role === "guest") {
      const { state } = await this.remote<PoolSnapshot>(current, "act", {
        nodeId: this.deps.nodeId,
        key: key ?? current.key,
        act: parsed.action,
        rev: parsed.rev,
      });
      this.noteNames(state);
      return { current: { ...current }, state };
    }
    const table = this.requireTable();
    const now = this.now();
    table.heartbeat(this.deps.nodeId, now);
    table.tick(now);
    try {
      table.act(this.deps.nodeId, parsed.action, { rev: parsed.rev, key }, now);
    } catch (err) {
      throw toPoolError(err);
    }
    this.settleIfOver(table, now);
    return { current: { ...current }, state: table.snapshot(now) };
  }

  // ---------------------------------------------------------------- 局域网入口（房主侧）

  /** `POST /peer/pool/join`：只认桌号 + 桌令牌，身份是自报 nodeId + 座位口令。 */
  lanJoin(raw: unknown): { state: PoolSnapshot; key: string } {
    const body = asRecord(raw);
    const table = this.requireLanTable(body.tableId, body.token);
    const nodeId = asText(body.nodeId);
    if (!nodeId) throw new PoolError("缺少 nodeId", 400);
    const nickname = asText(body.nickname).slice(0, 40);
    // 已经坐着的人再 join（断线重连 / 重复点邀请）：必须带原来的口令，
    // 否则知道 nodeId 的人就能把别人的座位抢走。
    const existing = table.seatKey(nodeId);
    if (existing && asText(body.key) !== existing) throw new PoolError("这个座位已经有人了", 403);
    const now = this.now();
    table.join(nodeId, nickname || nodeId.slice(0, 8), now);
    const key = table.seatKey(nodeId);
    if (!key) throw new PoolError("没坐上这一桌", 500);
    return { state: table.snapshot(now), key };
  }

  /** `GET /peer/pool/state`：座位口令不对就是 403 —— nodeId 在快照里是公开的。 */
  lanState(query: {
    tableId?: string | null;
    token?: string | null;
    nodeId?: string | null;
    key?: string | null;
    since?: string | null;
  }): PoolSnapshot {
    const table = this.requireLanTable(query.tableId, query.token);
    const nodeId = asText(query.nodeId);
    if (!nodeId) throw new PoolError("缺少 nodeId", 400);
    this.requireSeatKey(table, nodeId, query.key);
    const now = this.now();
    table.heartbeat(nodeId, now);
    table.tick(now);
    this.settleIfOver(table, now);
    const raw =
      query.since === undefined || query.since === null || query.since === "" ? undefined : Number(query.since);
    return table.snapshot(now, Number.isFinite(raw) ? raw : undefined);
  }

  /** `POST /peer/pool/act`：出杆 / 摆位要带整数 rev；准备 / 离开这类房间态动作可以不带。 */
  lanAct(raw: unknown): PoolSnapshot {
    const body = asRecord(raw);
    const table = this.requireLanTable(body.tableId, body.token);
    const nodeId = asText(body.nodeId);
    if (!nodeId) throw new PoolError("缺少 nodeId", 400);
    this.requireSeatKey(table, nodeId, body.key);
    const act = body.act;
    if (!act || typeof act !== "object" || typeof (act as PoolAction).kind !== "string") {
      throw new PoolError("act 格式不对", 400);
    }
    const kind = (act as PoolAction).kind;
    // 漏带 rev 会被牌桌当成「不比版本」：409 与重复提交去重一起失效（同一杆可能被执行两次）。
    if (body.rev !== undefined && !Number.isInteger(Number(body.rev))) throw new PoolError("rev 不是整数", 400);
    if (body.rev === undefined && !ROOM_FREE.has(kind)) throw new PoolError("缺少 rev", 400);
    const rev = body.rev === undefined ? undefined : Number(body.rev);
    const now = this.now();
    try {
      const state = table.act(nodeId, act as PoolAction, { rev, key: asText(body.key) }, now);
      this.settleIfOver(table, now);
      return state;
    } catch (err) {
      throw toPoolError(err);
    }
  }

  // ---------------------------------------------------------------- 战绩（#952）

  /** 本机自己的战绩：总胜 / 总负 / 最近几局。游戏页那张卡片读的就是它。 */
  scoresView(): PoolScoreBook {
    return this.scores.read();
  }

  /**
   * 收到房主投过来的成绩条（`messages.gameResultHook` 按形状分流到这儿）。
   * 双重校验：发件人必须是房主本人，且本机确实坐在那张桌上 —— 否则谁都能给自己发一条「赢了」。
   * 同一局（`房主:桌号:局号`）只记一次，重投 / 重放不会重复记。
   */
  recordPoolResult(raw: unknown, from: string): boolean {
    const rec = normalizePoolResult(raw);
    if (!rec) {
      this.deps.log("忽略一条格式不对的中八成绩");
      return false;
    }
    const mine = this.current;
    if (rec.host !== from || mine?.tableId !== rec.tableId || mine.host !== rec.host) {
      this.deps.log(`忽略一条来路不明的中八成绩（${from.slice(0, 8)} / 桌 ${rec.tableId}）`);
      return false;
    }
    return this.scores.record({
      host: rec.host,
      tableId: rec.tableId,
      roundId: rec.roundId,
      opponent: rec.host,
      opponentName: this.seatName(rec.host),
      won: rec.won,
      reason: rec.reason,
      at: rec.at ?? Date.now(),
    });
  }

  /**
   * 对手当时的昵称：从看过的快照里认（客人那台自己不开桌，没有牌桌可查），认不出就退回 nodeId 前 8 位。
   * 昵称只用于战绩页显示，校验身份靠的是 host / tableId。
   */
  private seatName(nodeId: string): string {
    return this.names.get(nodeId) ?? nodeId.slice(0, 8);
  }

  /** 每看过一份快照就把座上的人名记下来 —— 客人那台只有这条路能认出对手。 */
  private noteNames(state: PoolSnapshot): void {
    for (const seat of state.seats) if (seat.nodeId && seat.nickname) this.names.set(seat.nodeId, seat.nickname);
  }

  /**
   * 房主侧的结算钩子：牌桌一局打完（`result` 有了），就把这一局记下、给客人投一次成绩条。
   * 判定靠 `tableId:round` 幂等 —— 客人认输那一刻房主可能不在，之后轮询到就补记，不会漏也不会重。
   */
  private settleIfOver(table: PoolTable, now: number): void {
    const state = table.snapshot(now);
    this.noteNames(state);
    const result = state.result;
    if (!result) return;
    const key = `${state.tableId}:${state.round}`;
    if (this.settled === key) return;
    this.settled = key;
    const me = this.deps.nodeId;
    const opponent = state.seats.find((s) => s.nodeId && s.nodeId !== me);
    if (!opponent) return;
    const won = result.winner === state.seats.find((s) => s.nodeId === me)?.seat;
    this.scores.record({
      host: me,
      tableId: state.tableId,
      roundId: String(state.round),
      opponent: opponent.nodeId,
      opponentName: opponent.nickname,
      won,
      reason: result.reason,
      at: now,
    });
    const payload = {
      host: me,
      tableId: state.tableId,
      roundId: String(state.round),
      won: !won,
      reason: result.reason,
      at: now,
    };
    try {
      this.deps.messages.send(opponent.nodeId, poolResultText(!won, result.reason), undefined, undefined, {
        poolResult: payload,
      });
    } catch (err) {
      this.deps.log(`中八成绩没送到 ${opponent.nodeId.slice(0, 8)}：${(err as Error).message}`);
    }
  }

  // ---------------------------------------------------------------- 内部

  private view(now: number): PoolStateView {
    const table = this.table;
    const current = this.current;
    if (!table || !current) throw new PoolError("现在没有牌局", 404);
    return { current: { ...current }, state: table.snapshot(now) };
  }

  /** 现在这张桌；没有就 404（页面据此回到大厅）。 */
  private requireTable(): PoolTable {
    const table = this.table;
    if (!table) throw new PoolError("现在没有牌局", 404);
    return table;
  }

  private requireCurrent(): PoolCurrent {
    const current = this.current;
    if (!current) throw new PoolError("现在没有牌局", 404);
    return current;
  }

  /** 开着自己的桌时不能再进别人的桌：先关掉，别留两张桌。 */
  private assertCanJoin(invite: PoolInvite): void {
    const mine = this.current;
    if (!this.table || mine?.role !== "host") return;
    if (mine.tableId !== invite.tableId) throw new PoolError("你已经开了一张桌，先关掉它", 409);
  }

  /** 邀请卡指向本机：不用出站，直接在自己的 `PoolTable` 上坐回去。 */
  private joinOwn(invite: PoolInvite): PoolStateView {
    const table = this.table;
    if (table?.tableId !== invite.tableId || table.token !== invite.token) throw new PoolError(GONE, 410);
    const now = this.now();
    table.join(this.deps.nodeId, this.deps.nickname(), now);
    this.current = {
      tableId: invite.tableId,
      token: invite.token,
      host: invite.host,
      role: "host",
      key: table.seatKey(this.deps.nodeId) ?? undefined,
    };
    this.save();
    return { current: { ...this.current }, state: table.snapshot(now) };
  }

  /** 邀请卡指向别人：出站去房主那台，把座位口令带回来存好。 */
  private async joinRemote(invite: PoolInvite): Promise<PoolStateView> {
    const joined = await this.remote<PoolSnapshot>(
      { tableId: invite.tableId, token: invite.token, host: invite.host, role: "guest" },
      "join",
      {
        nodeId: this.deps.nodeId,
        nickname: this.deps.nickname(),
        // 同一张桌重复加入时带上已拿到的口令（新房要的是新座位，没有 key 也无妨）。
        key: this.current?.tableId === invite.tableId ? this.current.key : undefined,
      },
    );
    if (!joined.key) throw new PoolError("房主没回座位口令", 502);
    this.noteNames(joined.state);
    this.current = { tableId: invite.tableId, token: invite.token, host: invite.host, role: "guest", key: joined.key };
    this.save();
    return { current: { ...this.current }, state: joined.state };
  }

  private requireSeatKey(table: PoolTable, nodeId: string, key: unknown): void {
    if (!key || asText(key) !== table.seatKey(nodeId)) throw new PoolError("这张桌不认这个座位", 403);
  }

  /** 局域网请求按「桌号 + 桌令牌」找桌；刚散掉的那张回 410，桌号对不上回 404，令牌错回 403。 */
  private requireLanTable(tableId: unknown, token: unknown): PoolTable {
    const id = asText(tableId);
    const tok = asText(token);
    const table = this.table;
    if (!table) {
      const gone = this.closed;
      if (gone?.tableId === id && gone.token === tok) throw new PoolError(GONE, 410);
      throw new PoolError("没有这张桌", 404);
    }
    if (table.tableId !== id) throw new PoolError("没有这张桌", 404);
    if (table.token !== tok) throw new PoolError("桌令牌不对", 403);
    return table;
  }

  private tombstone(): void {
    const table = this.table;
    if (table) this.closed = { tableId: table.tableId, token: table.token };
  }

  /** 出站到房主那台 peer。`current` 由调用方给：join 那一刻自己的 `this.current` 还没写进去。 */
  private async remote<T>(
    current: PoolCurrent,
    path: "join" | "state" | "act",
    body: Record<string, unknown>,
  ): Promise<{ state: T; key?: string }> {
    const peer = this.deps.discovery.byId(current.host);
    if (!peer) throw new PoolError("房主不在网上（可能刚重启），稍后再试", 503);
    const base = `http://${peer.addr}:${peer.port}`;
    const query = `tableId=${encodeURIComponent(current.tableId)}&token=${encodeURIComponent(current.token)}&nodeId=${encodeURIComponent(asText(body.nodeId))}&key=${encodeURIComponent(asText(body.key))}`;
    const since = typeof body.since === "number" ? `&since=${encodeURIComponent(String(body.since))}` : "";
    const url = path === "state" ? `${base}/peer/pool/state?${query}${since}` : `${base}/peer/pool/${path}`;
    const res = await fetch(url, {
      method: path === "state" ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: path === "state" ? undefined : JSON.stringify({ tableId: current.tableId, token: current.token, ...body }),
      signal: AbortSignal.timeout(4000),
    }).catch((err: Error) => {
      throw new PoolError(`连不上房主：${err.message}`, 502);
    });
    const data = (await res.json().catch(() => ({}))) as { state?: T; key?: string; error?: string };
    if (!res.ok) {
      // 房主那台没有这张桌（404）或明确说散了（410）：本机残留的座位清掉，统一说「房主已离开」。
      if (res.status === 404 || res.status === 410) {
        this.forget();
        throw new PoolError(GONE, 410);
      }
      throw new PoolError(data?.error ?? `房主回 ${res.status}`, res.status, data?.state);
    }
    if (!data?.state) throw new PoolError("房主没回状态", 502);
    return { state: data.state, ...(typeof data.key === "string" ? { key: data.key } : {}) };
  }

  private restore(): PoolCurrent | null {
    const raw = readJson<Partial<PoolCurrent>>(this.file, {});
    if (typeof raw.tableId !== "string" || !TABLE_ID_RE.test(raw.tableId)) return null;
    if (typeof raw.token !== "string" || !TOKEN_RE.test(raw.token)) return null;
    if (typeof raw.host !== "string" || !raw.host) return null;
    if (raw.role !== "host" && raw.role !== "guest") return null;
    const key = typeof raw.key === "string" && raw.key ? raw.key : undefined;
    // 客人座位没有口令就没法证明「我是这一座」：当它已经散了。
    if (raw.role === "guest" && !key) return null;
    return { tableId: raw.tableId, token: raw.token, host: raw.host, role: raw.role, key };
  }

  private save(): void {
    try {
      writeJson(this.file, this.current ?? {});
    } catch (err) {
      this.deps.log(`中八桌位置落盘失败：${(err as Error).message}`);
    }
  }

  private forget(): void {
    this.current = null;
    this.save();
  }
}

/** 不比版本号就能做的房间态动作：漏带 rev 也认。 */
const ROOM_FREE = new Set<string>(["ready", "leave", "forfeit", "rematch", "say"]);

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

function asText(raw: unknown): string {
  return typeof raw === "string" ? raw : "";
}

/** `act` 必须是有 `kind` 的对象，且 `rev` 必须是整数：缺一个都挡不住重复提交 / 落后状态。 */
function parseAction(raw: unknown, rev: unknown): { action: PoolAction; rev: number } {
  if (!raw || typeof raw !== "object" || typeof (raw as { kind?: unknown }).kind !== "string") {
    throw new PoolError("act 格式不对", 400);
  }
  const n = Number(rev);
  if (!Number.isInteger(n)) throw new PoolError("缺少 rev", 400);
  return { action: raw as PoolAction, rev: n };
}

/** `PoolTableError` 的状态码与快照原样带走；物理引擎抛出来的普通 Error 算 400。 */
function toPoolError(err: unknown): PoolError {
  if (err instanceof PoolError) return err;
  if (err instanceof PoolTableError) {
    return new PoolError(err.message, err.status, err.snapshot ?? undefined);
  }
  return new PoolError((err as Error)?.message || "球桌出错了", 400);
}
