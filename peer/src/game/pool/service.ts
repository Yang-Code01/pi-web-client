import { randomBytes, randomInt } from "node:crypto";
import { readJson, statePath, writeJson } from "../../config.ts";
import { PoolTable, PoolTableError, TABLE_ID_RE, TOKEN_RE } from "./table.ts";
import type { PoolAction, PoolSnapshot } from "./pool-types.ts";

/**
 * 中八的服务层（#949）：一台机器一张桌，权威在房主进程内存里的 `PoolTable`。
 *
 * 页面只认本机回环接口（`/pool/*`），联机那一段（出站找房主、局域网入口）是 #951 的活。
 * 这里只管：谁开桌、本机「我现在坐在哪张桌」怎么落盘、以及把 `PoolTable` 的错误原样带回页面。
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
  /** 时钟：测试把时间往后拨；缺省用墙上时间。 */
  now?: () => number;
  /** 「我现在坐在哪张桌」落盘的位置：缺省 `statePath("pool", "current.json")`。 */
  file?: string;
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

export class PoolService {
  private table: PoolTable | null = null;
  private current: PoolCurrent | null = null;
  private readonly file: string;
  private readonly deps: PoolServiceDeps;
  private readonly now: () => number;

  constructor(deps: PoolServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.file = deps.file ?? statePath("pool", "current.json");
  }

  /**
   * 开机读一次落盘。房主那桌只活在内存里，进程重启后已经不存在了 —— 别让页面以为还坐着。
   * 客人座位（#951 接上出站之后才会写）留着，好让页面刷新后还能回到那张桌。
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

  /** 关掉自己那张桌。本机页面再查状态是 404；别人拿到 410 是 #951 的局域网入口的事。 */
  close(): { ok: true } {
    if (!this.table || this.current?.role !== "host") throw new PoolError("你没有开桌", 409);
    this.table = null;
    this.forget();
    return { ok: true };
  }

  /** 离开现在的桌（房主 = 关桌；客人那一侧是 #951）。没有桌时也算成功：页面可能重复点。 */
  leave(): { ok: true } {
    this.table = null;
    this.forget();
    return { ok: true };
  }

  // ---------------------------------------------------------------- 页面侧（都经本机回环）

  /** 拉快照 —— 轮询即心跳：每次 `state()` 都刷新本机座位的存在感并推进时间。 */
  state(): PoolStateView {
    // 先问「有没有桌」再问「桌还在不在」：没桌时 404，联机座位还没接上时 501。
    this.requireCurrent();
    const table = this.requireTable();
    const now = this.now();
    table.heartbeat(this.deps.nodeId, now);
    table.tick(now);
    return this.view(now);
  }

  /** 动作进、快照出。`rev` 与座位口令都是必填：前者挡重复提交，后者挡「替别人出杆」。 */
  act(action: unknown, rev: number, key: string | undefined): PoolStateView {
    this.requireCurrent();
    const table = this.requireTable();
    const now = this.now();
    const parsed = parseAction(action, rev);
    table.heartbeat(this.deps.nodeId, now);
    table.tick(now);
    try {
      table.act(this.deps.nodeId, parsed.action, { rev: parsed.rev, key }, now);
    } catch (err) {
      throw toPoolError(err);
    }
    return this.view(now);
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
    if (current.role === "guest") throw new PoolError("联机对局还没接上", 501);
    return current;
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
  if (err instanceof PoolTableError) {
    return new PoolError(err.message, err.status, err.snapshot ?? undefined);
  }
  return new PoolError((err as Error)?.message || "球桌出错了", 400);
}
