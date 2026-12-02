import { randomBytes, randomInt } from "node:crypto";
import { readJson, statePath, writeJson } from "../config.ts";
import type { Messages } from "../messages.ts";
import { asRecord, asText, inviteText, normalizeInvite, normalizeResult, resultText, type GameInvite } from "./card.ts";
import { ScoreStore, type ScoreBook } from "./scores.ts";
import { Table, TableError, TABLE_ID_RE, TOKEN_RE, type TableAction, type TableSnapshot } from "./table.ts";

/**
 * 斗地主的服务层：谁开桌、谁是大厅、成绩落在哪、以及三跳通路（D488）。
 *
 * 页面只认本机 peer 的回环接口；本机 peer 再出站去找房主那台 peer。
 * 远端只是把请求转给 `Table`，权威状态始终在房主进程里。
 */
export class GameError extends Error {
  readonly status: number;
  /** 409 时一起带回去的最新快照（guest 转发时也要能到页面）。 */
  readonly snapshot?: unknown;

  constructor(message: string, status = 400, snapshot?: unknown) {
    super(message);
    this.name = "GameError";
    this.status = status;
    if (snapshot !== undefined) this.snapshot = snapshot;
  }
}

export interface GameDeps {
  nodeId: string;
  nickname: () => string;
  discovery: { byId(id: string): { addr: string; port: number } | null };
  messages: Messages;
  log: (msg: string) => void;
}

export interface CurrentTable {
  tableId: string;
  token: string;
  host: string;
  role: "host" | "guest";
}

export interface ScoresView extends ScoreBook {
  /** 这台机器上「我」的 nodeId（页面用来核对是不是本机成绩）。 */
  me: string;
}

const TICK_MS = 500;

export class GameService {
  private table: Table | null = null;
  private current: CurrentTable | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly scores: ScoreStore;
  private readonly file = statePath("game", "current.json");
  private readonly deps: GameDeps;

  constructor(deps: GameDeps) {
    this.deps = deps;
    this.scores = new ScoreStore(deps.nodeId, deps.log);
  }

  start(): void {
    this.current = this.restore();
    if (this.current?.role === "host") {
      // 桌子只活在内存里：进程重启后房主那桌已经不存在了，别让页面以为还坐着。
      this.current = null;
      this.save();
    }
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private restore(): CurrentTable | null {
    const raw = readJson<Partial<CurrentTable>>(this.file, {});
    if (typeof raw.tableId !== "string" || !TABLE_ID_RE.test(raw.tableId)) return null;
    if (typeof raw.token !== "string" || !TOKEN_RE.test(raw.token)) return null;
    if (typeof raw.host !== "string" || !raw.host) return null;
    if (raw.role !== "host" && raw.role !== "guest") return null;
    return { tableId: raw.tableId, token: raw.token, host: raw.host, role: raw.role };
  }

  private save(): void {
    try {
      if (this.current) writeJson(this.file, this.current);
      else writeJson(this.file, {});
    } catch (err) {
      this.deps.log(`牌局位置落盘失败：${(err as Error).message}`);
    }
  }

  // ---------------------------------------------------------------- 房主侧

  /** 开一张桌（回环）：桌号 4 位数字、桌令牌 16 位十六进制（D490）。 */
  open(): CurrentTable {
    if (this.table && !this.table.isClosed && this.table.seated > 0)
      throw new GameError("已经开了一张桌，先把那张关掉", 409);
    if (this.current?.role === "guest") throw new GameError("你正坐在别人的桌上，先离开那张", 409);
    const tableId = String(randomInt(1000, 10000));
    const token = randomBytes(8).toString("hex");
    this.startTable(tableId, token);
    this.current = { tableId, token, host: this.deps.nodeId, role: "host" };
    this.save();
    this.deps.log(`开了桌 ${tableId}`);
    return this.current;
  }

  private startTable(tableId: string, token: string): Table {
    const table = new Table({
      tableId,
      token,
      host: this.deps.nodeId,
      hostNickname: this.deps.nickname(),
      log: this.deps.log,
      onRoundEnd: (t, result) => this.settle(t, result),
    });
    // 开桌的人自己先坐上 0 号位（不然开完桌还得再「加入」一次）。
    table.join(this.deps.nodeId, this.deps.nickname());
    this.table = table;
    return table;
  }

  /** 把邀请卡发给一个人或一个群（页面上勾的人）。 */
  invite(targets: string[]): { ok: true; sent: number } {
    if (this.current?.role !== "host" || !this.table || this.table.isClosed)
      throw new GameError("先开一张桌再邀请", 409);
    const invite: GameInvite = {
      tableId: this.current.tableId,
      token: this.current.token,
      host: this.deps.nodeId,
      hostName: this.deps.nickname(),
    };
    const text = inviteText(this.deps.nickname());
    let sent = 0;
    const failed: string[] = [];
    for (const to of targets) {
      try {
        this.deps.messages.send(to, text, undefined, undefined, { game: invite });
        sent++;
      } catch (err) {
        failed.push(`${to.slice(0, 8)}：${(err as Error).message}`);
      }
    }
    if (!sent && failed.length) throw new GameError(`一张都没发出去（${failed.join("；")}）`, 400);
    return { ok: true, sent };
  }

  close(): { ok: true } {
    if (!this.table || this.current?.role !== "host") throw new GameError("你没有开桌", 409);
    // 关掉的那张留在内存里当墓碑：别人再来 join / 拉状态才能拿到 410「散了」。
    this.table.closeByHost();
    this.current = null;
    this.save();
    return { ok: true };
  }

  /** 结算：自己那记录在本机；别人那按人投递（D490）。 */
  private settle(
    table: Table,
    result: {
      roundId: string;
      deltas: number[];
      multiplier: number;
      multipliers: number[];
      landlordWin: boolean;
      landlord: number;
    },
  ): void {
    for (let seat = 0; seat < 3; seat++) {
      const info = table.seatInfo(seat as 0 | 1 | 2);
      if (!info) continue;
      const delta = result.deltas[seat] ?? 0;
      // 成绩里的倍数是**这个人自己**的（农民单人加倍只放大自己那一对）。
      const mine = result.multipliers[seat] ?? result.multiplier;
      if (info.nodeId === this.deps.nodeId) {
        this.scores.record({
          tableId: table.tableId,
          roundId: result.roundId,
          delta,
          at: Date.now(),
          multiplier: mine,
          landlordWin: result.landlordWin,
          seat,
        });
        continue;
      }
      try {
        this.deps.messages.send(info.nodeId, resultText(delta, mine), undefined, undefined, {
          gameResult: {
            tableId: table.tableId,
            roundId: result.roundId,
            delta,
            at: Date.now(),
            multiplier: mine,
            landlordWin: result.landlordWin,
            seat,
            landlord: seat === result.landlord,
          },
        });
      } catch (err) {
        this.deps.log(`成绩没送达 ${info.nickname}：${(err as Error).message}`);
      }
    }
  }

  // ---------------------------------------------------------------- 页面侧（都经本机回环）

  async join(input: unknown): Promise<{ state: TableSnapshot }> {
    const invite = normalizeInvite(input);
    if (!invite) throw new GameError("邀请卡格式不对", 400);
    if (
      this.table &&
      !this.table.isClosed &&
      this.current?.role === "host" &&
      this.current.tableId !== invite.tableId
    ) {
      throw new GameError("你已经开了一张桌，先关掉它", 409);
    }
    if (invite.host === this.deps.nodeId) {
      if (this.table?.tableId !== invite.tableId || this.table.token !== invite.token || this.table.isClosed) {
        throw new GameError("这张桌已经散了", 410);
      }
      const state = this.table.join(this.deps.nodeId, this.deps.nickname());
      this.current = { tableId: invite.tableId, token: invite.token, host: invite.host, role: "host" };
      this.save();
      return { state };
    }
    const state = await this.remote<TableSnapshot>({ ...invite, role: "guest" }, "join", {
      ...invite,
      nodeId: this.deps.nodeId,
      nickname: this.deps.nickname(),
    });
    this.current = { tableId: invite.tableId, token: invite.token, host: invite.host, role: "guest" };
    this.save();
    return { state };
  }

  async state(): Promise<{ state: TableSnapshot }> {
    const current = this.requireCurrent();
    if (current.role === "host") {
      if (!this.table || this.table.isClosed) throw new GameError("这张桌已经散了", 410);
      this.table.heartbeat(this.deps.nodeId);
      return { state: this.table.snapshot(this.deps.nodeId) };
    }
    try {
      const state = await this.remote<TableSnapshot>(current, "state", { nodeId: this.deps.nodeId });
      return { state };
    } catch (err) {
      // 房主关桌 / 桌子没了：把本机残留的「我在那张桌」清掉，页面回到大厅。
      if (err instanceof GameError && (err.status === 404 || err.status === 410)) this.forget();
      throw err;
    }
  }

  async act(act: TableAction, rev: number, roundId: string): Promise<{ state: TableSnapshot }> {
    const current = this.requireCurrent();
    if (current.role === "host") {
      if (!this.table || this.table.isClosed) throw new GameError("这张桌已经散了", 410);
      return { state: this.table.apply(this.deps.nodeId, act, { rev, roundId }) };
    }
    return { state: await this.remote<TableSnapshot>(current, "act", { nodeId: this.deps.nodeId, act, rev, roundId }) };
  }

  async leave(): Promise<{ ok: true }> {
    const current = this.current;
    if (!current) return { ok: true };
    if (current.role === "host") {
      if (this.table && !this.table.isClosed) {
        try {
          this.table.apply(this.deps.nodeId, { kind: "leave" }, {});
        } catch {
          /* 已经不在座位上了也无所谓 */
        }
      }
      this.table = null;
    } else {
      await this.remote<unknown>(current, "act", {
        nodeId: this.deps.nodeId,
        act: { kind: "leave" },
        rev: 0,
        roundId: "",
      }).catch(() => null);
    }
    this.forget();
    return { ok: true };
  }

  scoresView(): ScoresView {
    return { ...this.scores.read(), me: this.deps.nodeId };
  }

  /** 别人投过来的成绩（本机是参战者那一侧）。 */
  recordResult(raw: unknown): boolean {
    const rec = normalizeResult(raw);
    if (!rec) {
      this.deps.log("收到的斗地主成绩格式不对，已忽略");
      return false;
    }
    return this.scores.record({
      tableId: rec.tableId,
      roundId: rec.roundId,
      delta: rec.delta,
      at: rec.at ?? Date.now(),
      multiplier: rec.multiplier,
      landlordWin: rec.landlordWin,
      seat: rec.seat,
      landlord: rec.landlord,
    });
  }

  currentTable(): CurrentTable | null {
    return this.current;
  }

  private forget(): void {
    this.current = null;
    this.save();
  }

  private requireCurrent(): CurrentTable {
    if (!this.current) throw new GameError("现在没有牌局", 404);
    return this.current;
  }

  // ---------------------------------------------------------------- 局域网入口（房主侧）

  /** `POST /peer/game/join`：只认 tableId + 桌令牌，身份是来源地址 + 自报 nodeId。 */
  lanJoin(raw: unknown): TableSnapshot {
    const body = asRecord(raw);
    const table = this.requireTable(body.tableId, body.token);
    const nodeId = asText(body.nodeId);
    if (!nodeId) throw new GameError("缺少 nodeId", 400);
    const nickname = asText(body.nickname).slice(0, 40);
    return table.join(nodeId, nickname || nodeId.slice(0, 8));
  }

  lanState(query: { tableId?: string | null; token?: string | null; nodeId?: string | null }): TableSnapshot {
    const table = this.requireTable(query.tableId, query.token);
    const nodeId = String(query.nodeId ?? "");
    if (!nodeId) throw new GameError("缺少 nodeId", 400);
    table.heartbeat(nodeId);
    return table.snapshot(nodeId);
  }

  lanAct(raw: unknown): TableSnapshot {
    const body = asRecord(raw);
    const table = this.requireTable(body.tableId, body.token);
    const nodeId = asText(body.nodeId);
    if (!nodeId) throw new GameError("缺少 nodeId", 400);
    const act = body.act;
    if (!act || typeof act !== "object" || typeof (act as TableAction).kind !== "string") {
      throw new GameError("act 格式不对", 400);
    }
    return table.apply(nodeId, act as TableAction, { rev: Number(body.rev), roundId: asText(body.roundId) });
  }

  private requireTable(tableId: unknown, token: unknown): Table {
    if (!this.table) throw new GameError("没有这张桌", 404);
    // 房主关掉的桌要回 410（页面据此清掉「我还坐着」），不是 404「没这桌」。
    if (this.table.isClosed) {
      if (asText(tableId) === this.table.tableId) throw new GameError("这张桌已经散了", 410);
      throw new GameError("没有这张桌", 404);
    }
    if (asText(tableId) !== this.table.tableId) throw new GameError("没有这张桌", 404);
    if (asText(token) !== this.table.token) throw new GameError("桌令牌不对", 403);
    return this.table;
  }

  // ---------------------------------------------------------------- 出站

  /** 出站到房主那台 peer。`current` 由调用方给：join 那一刻自己的 `this.current` 还没写进去。 */
  private async remote<T>(
    current: CurrentTable,
    path: "join" | "state" | "act",
    body: Record<string, unknown>,
  ): Promise<T> {
    const peer = this.deps.discovery.byId(current.host);
    if (!peer) throw new GameError("房主不在线了", 404);
    const base = `http://${peer.addr}:${peer.port}`;
    const url =
      path === "state"
        ? `${base}/peer/game/state?tableId=${encodeURIComponent(current.tableId)}&token=${encodeURIComponent(current.token)}&nodeId=${encodeURIComponent(asText(body.nodeId))}`
        : `${base}/peer/game/${path}`;
    const res = await fetch(url, {
      method: path === "state" ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: path === "state" ? undefined : JSON.stringify({ tableId: current.tableId, token: current.token, ...body }),
      signal: AbortSignal.timeout(4000),
    }).catch((err: Error) => {
      throw new GameError(`连不上房主：${err.message}`, 502);
    });
    const data = (await res.json().catch(() => ({}))) as { state?: T; error?: string };
    if (!res.ok) throw new GameError(data?.error ?? `房主回 ${res.status}`, res.status, data?.state);
    if (!data?.state) throw new GameError("房主没回状态", 502);
    return data.state;
  }

  // ---------------------------------------------------------------- 时钟

  private tick(): void {
    if (!this.table) return;
    try {
      this.table.tick();
    } catch (err) {
      this.deps.log(`牌桌定时器出错：${(err as Error).message}`);
    }
    if (this.table.isClosed) {
      this.table = null;
      if (this.current?.role === "host") this.forget();
    }
  }
}

export { TableError };
