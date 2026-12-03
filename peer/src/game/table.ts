import { randomBytes } from "node:crypto";
import { sortCards } from "./cards.ts";
import { deal } from "./deal.ts";
import { suggestMove } from "./ai.ts";
import { canPlay, type Combo } from "./rules.ts";
import { multiplier, settle } from "./score.ts";
import { TURN_MS } from "./timing.ts";

/**
 * 一张斗地主桌的全部权威状态（D502：状态只活在开桌那台机器的 peer 进程内存里）。
 *
 * 这个类不碰网络、不碰文件、不碰时钟：超时由外面的定时器调 `tick(now)` 推，
 * 结算与投递由 `onRoundEnd` 回调交给 GameService。这样测试可以直接把 `now` 往后拨。
 */

export type Seat = 0 | 1 | 2;
export const SEATS: readonly Seat[] = [0, 1, 2];
export type Phase = "room" | "bidding" | "playing" | "ended";

/** 每一手的思考时间（D502）：页面也读它画倒计时环，别在这里另写一个数字。 */
export { TURN_MS };
/** 这么久没有请求就当掉线：进托管、结算后释放座位。 */
export const OFFLINE_MS = 45_000;
/** 连续这么多次超时就一直托管到本局结束。 */
export const MAX_TIMEOUTS = 3;
/** 桌号 4 位数字、桌令牌 16 位十六进制（D502）。 */
export const TABLE_ID_RE = /^\d{4}$/;
export const TOKEN_RE = /^[0-9a-f]{16}$/;

/** 从手里拿掉这几张；拿不出来就报「手里没有这几张牌」。 */
function takeCards(hand: readonly number[], sorted: readonly number[]): number[] {
  const left = [...hand];
  for (const card of sorted) {
    const i = left.indexOf(card);
    if (i < 0) throw new TableError("手里没有这几张牌", 400);
    left.splice(i, 1);
  }
  return left;
}

export interface SeatState {
  nodeId: string;
  nickname: string;
  /**
   * 这一座自己的口令：join 时发一次，之后 state / act 都要带上。
   * 桌令牌是所有受邀者共用的，nodeId 又在快照里公开 —— 只靠它们等于谁都能替别人看牌、出牌。
   */
  key: string;
  ready: boolean;
  /** 托管：连续超时 3 次或 45 秒没请求。 */
  auto: boolean;
  timeouts: number;
  lastSeen: number;
  joinedAt: number;
  /** 本桌累计得分（页面展示用；权威成绩在各自的 peer 上）。 */
  score: number;
}

export interface SeatView {
  seat: Seat;
  nodeId: string;
  nickname: string;
  ready: boolean;
  auto: boolean;
  online: boolean;
  cardCount: number;
  score: number;
  isHost: boolean;
  /** 明牌（或一局打完）时这几张对所有人可见；否则 null，页面只看 cardCount。 */
  hand: number[] | null;
  /** 这一局已经选过「加倍」/「明牌」（页面画按钮与牌背用）。 */
  doubled: boolean;
  revealed: boolean;
}

export type TableEvent =
  | { type: "emote"; from: Seat; to: Seat; id: string; at: number }
  | { type: "quick"; from: Seat; id: string; at: number }
  | { type: "join"; seat: Seat; nickname: string; at: number }
  | { type: "leave"; seat: Seat; at: number }
  | { type: "deal"; roundId: string; at: number }
  | { type: "landlord"; seat: Seat; grabs: number; at: number }
  | { type: "bomb"; seat: Seat; at: number; rocket?: boolean }
  /** 叫 / 抢：页面靠它在座位上盖一个「叫地主」「不叫」的印章。 */
  | { type: "call"; seat: Seat; stage: "call" | "rob"; yes: boolean; at: number }
  /** 加倍 / 不加倍：同样只给页面画印章和放音效用。 */
  | { type: "double"; seat: Seat; yes: boolean; at: number }
  | { type: "reveal"; seat: Seat; at: number }
  /** 谁出了哪手牌：三家各自的出牌区按它画。 */
  | { type: "play"; seat: Seat; cards: number[]; at: number }
  | { type: "pass"; seat: Seat; at: number };

export interface RoundResult {
  roundId: string;
  landlord: Seat;
  landlordWin: boolean;
  /** 公共倍数（不含个人加倍）：结算面板上展示别人的那一栏用。 */
  multiplier: number;
  /** 按座位：这个人自己这一局的倍数 = 公共倍数 × 他自己的加倍。 */
  multipliers: number[];
  /** 按座位排：地主赢从每家拿一份、农民赢从地主拿一份；两对的份可不同（农民单人加倍）。 */
  deltas: number[];
  spring: boolean;
  antiSpring: boolean;
  at: number;
}

export interface LastPlay {
  seat: Seat;
  cards: number[];
  combo: Combo;
}

export interface TableSnapshot {
  tableId: string;
  rev: number;
  roundId: string;
  phase: Phase;
  host: string;
  seat: Seat | null;
  hand: number[];
  seats: SeatView[];
  turn: Seat | null;
  deadlineAt: number;
  landlord: Seat | null;
  bottom: number[] | null;
  grabs: number;
  multiplier: number;
  /**
   * 叫牌阶段细分：null = 不在叫牌；call = 叫地主；rob = 抢地主；double = 叫完了、
   * 正在加倍（页面靠它决定按钮是哪一个；加倍阶段地主已定、底牌已亮）。
   */
  bidStage: "call" | "rob" | "double" | null;
  /** 已经选过「加倍」的人数（每选一次 ×2）。 */
  doubles: number;
  /** 明牌次数（每明一次 ×2）。 */
  reveals: number;
  /** 这一局已经打出去的牌（记牌器的权威来源：页面不自己推）。 */
  played: number[];
  /** 这一墩里各家各出过哪手（墩重置就清空）：页面按它画三个出牌区。 */
  trick: LastPlay[];
  lastPlay: LastPlay | null;
  passCount: number;
  result: RoundResult | null;
  events: TableEvent[];
  now: number;
}

export type TableAction =
  | { kind: "ready"; on: boolean }
  | { kind: "call"; yes: boolean }
  | { kind: "rob"; yes: boolean }
  /** 加倍：叫完地主后每家选一次，选了 ×2。 */
  | { kind: "double"; yes: boolean }
  /** 明牌：把自己的牌亮出来，代价是 ×2。 */
  | { kind: "reveal" }
  | { kind: "play"; cards: number[] }
  | { kind: "pass" }
  | { kind: "emote"; to: Seat; id: string }
  | { kind: "quick"; id: string }
  | { kind: "leave" }
  | { kind: "close" };

export class TableError extends Error {
  readonly status: number;
  readonly snapshot: TableSnapshot | null;

  constructor(message: string, status = 400, snapshot: TableSnapshot | null = null) {
    super(message);
    this.name = "TableError";
    this.status = status;
    this.snapshot = snapshot;
  }
}

interface BidState {
  /** call = 叫地主；rob = 抢地主；double = 叫完之后每家选一次加倍（地主先选）。 */
  stage: "call" | "rob" | "double";
  order: Seat[];
  pos: number;
  robQueue: Seat[];
  candidate: Seat | null;
}

export interface TableOptions {
  tableId: string;
  token: string;
  host: string;
  hostNickname: string;
  /** 一局结算完：把每个人的 delta 交给服务去落成绩 / 投递。 */
  onRoundEnd?: (table: Table, result: RoundResult) => void;
  log?: (msg: string) => void;
  now?: () => number;
}

const QUICK_RE = /^q\d{1,2}$/;
const EMOTE_RE = /^[\w-]{1,16}$/;

export class Table {
  readonly tableId: string;
  readonly token: string;
  readonly host: string;

  private readonly opts: TableOptions;
  private readonly seats: (SeatState | null)[] = [null, null, null];
  private phase: Phase = "room";
  private rev = 1;
  private roundId = "";
  private roundSeq = 0;
  private turn: Seat | null = null;
  private deadlineAt = 0;
  private hands: [number[], number[], number[]] = [[], [], []];
  /** 这一局的牌已经发给这一位了吗：座位上换了人不许看到上一位的残牌。 */
  private dealt: boolean[] = [false, false, false];
  private bottom: number[] = [];
  private landlord: Seat | null = null;
  private grabs = 0;
  private doubles = 0;
  private reveals = 0;
  private doubled: boolean[] = [false, false, false];
  private revealed: boolean[] = [false, false, false];
  /** 这一局打出去的牌（记牌器）。 */
  private played: number[] = [];
  /** 这一墩里各家出的牌（两家不要、墩重置时清空）。 */
  private trick: LastPlay[] = [];
  private bombs = 0;
  private rocket = false;
  private lastPlay: LastPlay | null = null;
  private passCount = 0;
  private bid: BidState | null = null;
  private result: RoundResult | null = null;
  private events: TableEvent[] = [];
  private closed = false;
  /** 已经生效过的 act（`roundId:rev:seat`）：同一个请求重发时直接回当前状态，不 409。 */
  private readonly applied = new Set<string>();
  private landlordPlays = 0;
  private farmerPlays = 0;

  constructor(opts: TableOptions) {
    if (!TABLE_ID_RE.test(opts.tableId)) throw new Error("桌号是 4 位数字");
    if (!TOKEN_RE.test(opts.token)) throw new Error("桌令牌是 16 位十六进制");
    this.tableId = opts.tableId;
    this.token = opts.token;
    this.host = opts.host;
    this.opts = opts;
    this.roundId = `${opts.tableId}-0`;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get currentPhase(): Phase {
    return this.phase;
  }

  get round(): string {
    return this.roundId;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private log(msg: string): void {
    this.opts.log?.(`[桌 ${this.tableId}] ${msg}`);
  }

  // ---------------------------------------------------------------- 座位

  seatOf(nodeId: string): Seat | null {
    for (const seat of SEATS) if (this.seats[seat]?.nodeId === nodeId) return seat;
    return null;
  }

  /** 拿不到座位时给一句人话（join 与 act 复用）。 */
  private requireSeat(nodeId: string): Seat {
    const seat = this.seatOf(nodeId);
    if (seat === null) throw new TableError("你还没有坐上这一桌", 403);
    this.touch(seat, this.now());
    return seat;
  }

  private touch(seat: Seat, now: number): void {
    const s = this.seats[seat];
    if (s) s.lastSeen = now;
  }

  join(nodeId: string, nickname: string, now = this.now()): TableSnapshot {
    if (this.closed) throw new TableError("这张桌已经散了", 410);
    const existing = this.seatOf(nodeId);
    if (existing !== null) {
      this.touch(existing, now);
      const s = this.seats[existing]!;
      if (nickname && nickname !== s.nickname) s.nickname = nickname;
      return this.snapshot(nodeId, now);
    }
    if (this.phase === "bidding" || this.phase === "playing") throw new TableError("这桌已经开打了", 409);
    const free = SEATS.find((seat) => this.seats[seat] === null);
    if (free === undefined) throw new TableError("这桌坐满了", 409);
    // 上一位留下的东西一概不继承：牌、加倍、明牌都是「坐在这一位的那一局」的事。
    this.hands[free] = [];
    this.dealt[free] = false;
    this.doubled[free] = false;
    this.revealed[free] = false;
    this.seats[free] = {
      nodeId,
      nickname: nickname || nodeId.slice(0, 8),
      key: randomBytes(8).toString("hex"),
      ready: false,
      auto: false,
      timeouts: 0,
      lastSeen: now,
      joinedAt: now,
      score: 0,
    };
    this.pushEvent({ type: "join", seat: free, nickname: this.seats[free].nickname, at: now });
    this.rev++;
    this.log(`${this.seats[free].nickname} 坐上 ${free + 1} 号位`);
    return this.snapshot(nodeId, now);
  }

  /** 这一座的口令（join 时发给本人；房主自己那座也有一份）。 */
  seatKey(nodeId: string): string | null {
    const seat = this.seatOf(nodeId);
    return seat === null ? null : this.seats[seat]!.key;
  }

  /** 心跳：state 轮询也算（D502），所以托管的人自己回来拉一次就恢复了「在线」。 */
  heartbeat(nodeId: string, now = this.now()): void {
    const seat = this.seatOf(nodeId);
    if (seat !== null) this.touch(seat, now);
  }

  private releaseSeat(seat: Seat, now: number): void {
    const s = this.seats[seat];
    if (!s) return;
    this.seats[seat] = null;
    // 局中离开：手牌**不能**跟着人走。`autoAct` 是按 `hands[seat]` 把这一局打完的，清空之后
    // 轮到这一座领出时 `pass()` 会抛「轮到你领出，必须出牌」，而 `tick()` 每 500ms 抛同一句、
    // 谁都不再前进 —— 整桌永久卡死（评审 #3）。本局不会有新人坐上来（`join` 在
    // bidding / playing 阶段直接 409），所以这些牌留在座位号上不会被人看到。
    // 房间 / 结算阶段才清：那时才真的有下一位要坐。
    if (!this.midRound()) {
      this.hands[seat] = [];
      this.dealt[seat] = false;
      this.doubled[seat] = false;
      this.revealed[seat] = false;
    }
    this.pushEvent({ type: "leave", seat, at: now });
    this.rev++;
    this.log(`${s.nickname} 的座位被释放（${seat + 1} 号位）`);
  }

  // ---------------------------------------------------------------- act 入口

  /** 见文件末尾的 roundFreeKind()。 */

  apply(
    nodeId: string,
    act: TableAction,
    opts: { rev?: number; roundId?: string } = {},
    now = this.now(),
  ): TableSnapshot {
    if (this.closed) throw new TableError("这张桌已经散了", 410);
    const seat = this.requireSeat(nodeId);
    const roundId = typeof opts.roundId === "string" && opts.roundId ? opts.roundId : this.roundId;
    const rev = Number(opts.rev);
    const finite = Number.isFinite(rev);

    // 幂等：同一个 act（同一轮、同一个 rev、同一个人）重复到达时不再执行一次。
    const key = `${roundId}:${finite ? rev : "-"}:${seat}`;
    if (finite && this.applied.has(key)) return this.snapshot(nodeId, now);

    if (!roundFreeKind(act.kind) && roundId !== this.roundId) {
      throw new TableError("这一局已经结束了", 409, this.snapshot(nodeId, now));
    }
    if (finite && rev !== this.rev) {
      throw new TableError("状态落后了，已经刷新", 409, this.snapshot(nodeId, now));
    }
    this.runAct(seat, act, now);
    if (finite) this.applied.add(key);
    return this.snapshot(nodeId, now);
  }

  /** 按动作分派：每个分支只转给对应的私有方法，规则不在这一层。 */
  private runAct(seat: Seat, act: TableAction, now: number): void {
    switch (act.kind) {
      case "ready":
        this.readyAct(seat, act.on !== false, now);
        return;
      case "call":
      case "rob":
        this.bidAct(seat, act.yes, act.kind, now);
        return;
      case "double":
        this.doubleAct(seat, act.yes !== false, now);
        return;
      case "reveal":
        this.revealAct(seat, now);
        return;
      case "play":
        this.play(seat, Array.isArray(act.cards) ? act.cards : [], now, false);
        return;
      case "pass":
        this.pass(seat, now, false);
        return;
      case "emote":
        this.emote(seat, act, now);
        return;
      case "quick":
        this.quick(seat, act.id, now);
        return;
      case "leave":
        this.leave(seat, now);
        return;
      case "close":
        this.close(seat);
        return;
      default:
        throw new TableError("不认识的动作");
    }
  }

  private readyAct(seat: Seat, on: boolean, now: number): void {
    this.seats[seat]!.ready = on;
    this.seats[seat]!.timeouts = 0;
    if (on && this.phase === "ended") this.phase = "room";
    this.rev++;
    if (this.phase === "room" && this.seats.every((s) => s !== null) && this.seats.every((s) => s.ready)) {
      this.startRound(now);
    }
  }

  private startRound(now: number): void {
    this.roundSeq++;
    this.roundId = `${this.tableId}-${this.roundSeq}`;
    const dealt = deal();
    this.hands = [dealt.hands[0], dealt.hands[1], dealt.hands[2]];
    this.dealt = this.seats.map((s) => s !== null);
    this.bottom = dealt.bottom;
    this.phase = "bidding";
    this.landlord = null;
    this.grabs = 0;
    this.doubles = 0;
    this.reveals = 0;
    this.doubled = [false, false, false];
    this.revealed = [false, false, false];
    this.played = [];
    this.trick = [];
    this.bombs = 0;
    this.rocket = false;
    this.lastPlay = null;
    this.passCount = 0;
    this.result = null;
    this.landlordPlays = 0;
    this.farmerPlays = 0;
    this.applied.clear();
    for (const s of this.seats) if (s) s.ready = false;
    const first = ((this.roundSeq - 1) % 3) as Seat;
    const order: Seat[] = [first, ((first + 1) % 3) as Seat, ((first + 2) % 3) as Seat];
    this.bid = { stage: "call", order, pos: 0, robQueue: [], candidate: null };
    this.turn = first;
    this.deadlineAt = now + TURN_MS;
    this.rev++;
    this.pushEvent({ type: "deal", roundId: this.roundId, at: now });
    this.log(`第 ${this.roundSeq} 局发牌，${order[0] + 1} 号位先叫`);
  }

  private bidAct(seat: Seat, yes: boolean, stage: "call" | "rob", now: number, auto = false): void {
    const bid = this.bid;
    if (!bid) throw new TableError("现在不是叫牌的时候", 400);
    if (this.turn !== seat) throw new TableError("还没轮到你", 400);
    if (bid.stage !== stage) throw new TableError(stage === "call" ? "现在是抢地主" : "现在是叫地主", 400);
    this.pushEvent({ type: "call", seat, stage, yes, at: now });
    const me = this.seats[seat];
    if (me && !auto) {
      me.timeouts = 0;
      me.auto = false;
    }
    if (bid.stage === "call") {
      if (yes) {
        bid.candidate = seat;
        bid.stage = "rob";
        bid.robQueue = [((seat + 1) % 3) as Seat, ((seat + 2) % 3) as Seat];
        bid.pos = 0;
        this.turn = bid.robQueue[0]!;
      } else {
        bid.pos++;
        if (bid.pos >= bid.order.length) {
          // 三家都不叫：重发（D502）。
          this.log("三家都不叫，重发");
          this.startRound(now);
          return;
        }
        this.turn = bid.order[bid.pos]!;
      }
    } else {
      if (yes) {
        this.grabs++;
        bid.candidate = seat;
      }
      bid.pos++;
      if (bid.pos >= bid.robQueue.length) {
        this.finishBidding(now);
        return;
      }
      this.turn = bid.robQueue[bid.pos]!;
    }
    this.deadlineAt = now + TURN_MS;
    this.rev++;
  }

  private finishBidding(now: number): void {
    const seat = this.bid?.candidate;
    if (seat === null || seat === undefined) throw new TableError("还没有人叫地主", 400);
    this.landlord = seat;
    this.hands[seat] = sortCards([...this.hands[seat], ...this.bottom]);
    // 地主定了先加倍（D501：照 QQ 的节奏 —— 地主先选，两个农民按座位各选一次），
    // 三个人都选完才真的开打。所以 `phase` 这时还是 bidding，靠 bidStage 区分。
    const order: Seat[] = [seat, ((seat + 1) % 3) as Seat, ((seat + 2) % 3) as Seat];
    this.bid = { stage: "double", order, pos: 0, robQueue: [], candidate: seat };
    this.turn = seat;
    this.lastPlay = null;
    this.passCount = 0;
    this.deadlineAt = now + TURN_MS;
    this.pushEvent({ type: "landlord", seat, grabs: this.grabs, at: now });
    this.rev++;
    this.log(`${seat + 1} 号位当地主（抢了 ${this.grabs} 次），等人加倍`);
  }

  /** 加倍：每家一次，选了 ×2；三人都选完才开打。 */
  private doubleAct(seat: Seat, yes: boolean, now: number, auto = false): void {
    const bid = this.bid;
    if (!bid || bid.stage !== "double") throw new TableError("现在不是加倍的时候", 400);
    if (this.turn !== seat) throw new TableError("还没轮到你", 400);
    if (yes) {
      this.doubles++;
      this.doubled[seat] = true;
    }
    this.pushEvent({ type: "double", seat, yes, at: now });
    if (!auto) this.clearAuto(seat);
    bid.pos++;
    if (bid.pos >= bid.order.length) {
      this.beginPlaying(now);
      return;
    }
    this.turn = bid.order[bid.pos]!;
    this.deadlineAt = now + TURN_MS;
    this.rev++;
  }

  /** 加倍走完：地主领出。 */
  private beginPlaying(now: number): void {
    const landlord = this.landlord;
    if (landlord === null) throw new Error("没有地主就开打了");
    this.bid = null;
    this.phase = "playing";
    this.turn = landlord;
    this.lastPlay = null;
    this.passCount = 0;
    this.deadlineAt = now + TURN_MS;
    this.rev++;
    this.log(`开打：加倍 ${this.doubles} 次、明牌 ${this.reveals} 次，倍数 ${this.currentMultiplier()}`);
  }

  /**
   * 明牌：把自己的牌亮给所有人看，代价是倍数 ×2。
   * 加倍阶段和出牌阶段都能明，每人每局一次；不影响轮次，也不重置截止时间。
   */
  private revealAct(seat: Seat, now: number): void {
    const stage = this.bid?.stage ?? null;
    if (stage === "call" || stage === "rob") throw new TableError("先叫完地主再明牌", 400);
    if (stage !== "double" && this.phase !== "playing") throw new TableError("现在不能明牌", 400);
    if (this.revealed[seat]) throw new TableError("这一局已经明过牌了", 400);
    if (!this.hands[seat].length) throw new TableError("手里没有牌了", 400);
    this.revealed[seat] = true;
    this.reveals++;
    this.pushEvent({ type: "reveal", seat, at: now });
    this.clearAuto(seat);
    this.rev++;
    this.log(`${seat + 1} 号位明牌（倍数 ${this.currentMultiplier()}）`);
  }

  private play(seat: Seat, cards: number[], now: number, auto: boolean): void {
    if (this.phase !== "playing") throw new TableError("现在不是出牌的时候", 400);
    if (this.turn !== seat) throw new TableError("还没轮到你", 400);
    const sorted = sortCards(cards);
    if (!sorted.length) throw new TableError("选几张牌再出", 400);
    const left = takeCards(this.hands[seat], sorted);
    const prev = this.lastPlay && this.lastPlay.seat !== seat ? this.lastPlay.combo : null;
    const combo = canPlay(sorted, prev);
    if (!combo) throw new TableError(prev ? "压不住上家的牌" : "这不是一手合法的牌", 400);
    this.commitPlay(seat, sorted, combo, left, now, auto);
  }

  /** 记下这一手：手牌、上家、炸弹 / 出牌计数，然后换人或结算。 */
  private commitPlay(seat: Seat, sorted: number[], combo: Combo, left: number[], now: number, auto: boolean): void {
    this.hands[seat] = left;
    this.played.push(...sorted);
    this.lastPlay = { seat, cards: sorted, combo };
    this.trick = this.trick.filter((p) => p.seat !== seat);
    this.trick.push({ seat, cards: sorted, combo });
    this.pushEvent({ type: "play", seat, cards: [...sorted], at: now });
    this.passCount = 0;
    if (!auto) this.clearAuto(seat);
    if (combo.kind === "bomb" || combo.kind === "rocket") {
      if (combo.kind === "bomb") this.bombs++;
      // 王炸也是炸弹一种演出：页面按 rocket 换一套更强的震屏与音效。
      this.pushEvent({ type: "bomb", seat, at: now, rocket: combo.kind === "rocket" });
    }
    if (combo.kind === "rocket") this.rocket = true;
    if (seat === this.landlord) this.landlordPlays++;
    else this.farmerPlays++;

    if (!left.length) {
      this.finishRound(seat, now);
      return;
    }
    this.turn = ((seat + 1) % 3) as Seat;
    this.deadlineAt = now + TURN_MS;
    this.rev++;
  }

  /** 本人操作了：超时计数清零，退出托管。 */
  private clearAuto(seat: Seat): void {
    const s = this.seats[seat];
    if (!s) return;
    s.timeouts = 0;
    s.auto = false;
  }

  private pass(seat: Seat, now: number, auto: boolean): void {
    if (this.phase !== "playing") throw new TableError("现在不是出牌的时候", 400);
    if (this.turn !== seat) throw new TableError("还没轮到你", 400);
    if (!this.lastPlay || this.lastPlay.seat === seat) throw new TableError("轮到你领出，必须出牌", 400);
    const leader = this.lastPlay.seat;
    this.passCount++;
    this.pushEvent({ type: "pass", seat, at: now });
    if (!auto) this.clearAuto(seat);
    if (this.passCount >= 2) {
      this.lastPlay = null;
      this.trick = [];
      this.passCount = 0;
      this.turn = leader;
    } else {
      this.turn = ((seat + 1) % 3) as Seat;
    }
    this.deadlineAt = now + TURN_MS;
    this.rev++;
  }

  private finishRound(winner: Seat, now: number): void {
    const landlord = this.landlord;
    if (landlord === null) throw new Error("没有地主就结算了");
    const landlordWin = winner === landlord;
    const spring = landlordWin && this.farmerPlays === 0;
    const antiSpring = !landlordWin && this.landlordPlays <= 1;
    // 两个农民按座位升序，settle 的 farmers 也按这个顺序；各自加倍互不影响（D504）。
    const farmerSeats = SEATS.filter((seat) => seat !== landlord);
    const score = settle({
      landlordWin,
      grabs: this.grabs,
      landlordDouble: this.doubled[landlord],
      farmerDoubles: [this.doubled[farmerSeats[0]], this.doubled[farmerSeats[1]]],
      reveals: this.reveals,
      bombs: this.bombs,
      rocket: this.rocket,
      spring,
      antiSpring,
    });
    const deltas = SEATS.map((seat) => (seat === landlord ? score.landlord : score.farmers[farmerSeats.indexOf(seat)]));
    const multipliers = SEATS.map((seat) =>
      seat === landlord ? score.multipliers.landlord : score.multipliers.farmers[farmerSeats.indexOf(seat)],
    );
    this.result = {
      roundId: this.roundId,
      landlord,
      landlordWin,
      multiplier: score.multiplier,
      multipliers,
      deltas,
      spring,
      antiSpring,
      at: now,
    };
    for (const seat of SEATS) {
      const s = this.seats[seat];
      if (s) s.score += deltas[seat];
    }
    this.phase = "ended";
    this.turn = null;
    this.deadlineAt = 0;
    this.bid = null;
    this.trick = [];
    this.rev++;
    this.log(`第 ${this.roundSeq} 局结束：${landlordWin ? "地主" : "农民"}赢，倍数 ${score.multiplier}`);
    // 先结算再放座位：settle 按座位取人，提前 release 会让托管 / 掉线的人这一局成绩直接丢掉。
    try {
      this.opts.onRoundEnd?.(this, this.result);
    } catch (err) {
      this.log(`结算回调失败：${(err as Error).message}`);
    }
    // 掉线/托管的人结算后自动释放座位（D502）。
    for (const seat of SEATS) {
      const s = this.seats[seat];
      if (s && (s.auto || now - s.lastSeen > OFFLINE_MS)) this.releaseSeat(seat, now);
    }
    for (const s of this.seats) if (s) s.ready = false;
  }

  private emote(seat: Seat, act: { to: Seat; id: string }, now: number): void {
    if (!EMOTE_RE.test(act.id)) throw new TableError("不认识的表情");
    const to = Number(act.to);
    if (!SEATS.includes(to as Seat)) throw new TableError("不认识的人");
    this.pushEvent({ type: "emote", from: seat, to: to as Seat, id: act.id, at: now });
    this.rev++;
  }

  private quick(seat: Seat, id: string, now: number): void {
    if (!QUICK_RE.test(id)) throw new TableError("不认识的快捷语");
    this.pushEvent({ type: "quick", from: seat, id, at: now });
    this.rev++;
  }

  private leave(seat: Seat, now: number): void {
    const s = this.seats[seat];
    if (!s) return;
    if (s.nodeId === this.host) {
      // 房主走了，这张桌就没了（没人能关它）。
      this.closed = true;
      this.phase = "ended";
      this.turn = null;
      this.deadlineAt = 0;
      this.rev++;
      this.log("房主走了，桌子散了");
      return;
    }
    if (this.phase === "bidding" || this.phase === "playing") {
      // 局中离开：先把座位释放掉，剩下的牌由托管打完（D502）。
      // 只有轮到自己时才把截止时间压到现在 —— 否则正在出牌的那个人会被立刻按超时替掉。
      this.releaseSeat(seat, now);
      if (this.turn === seat) this.deadlineAt = Math.min(this.deadlineAt || now, now);
      this.rev++;
      return;
    }
    this.releaseSeat(seat, now);
  }

  private close(seat: Seat): void {
    if (this.seats[seat]?.nodeId !== this.host) throw new TableError("只有房主能关桌", 403);
    this.closeByHost();
  }

  /** 房主关桌；service 手里没有座位号，也走这条（权限在 apply 里已核过）。 */
  closeByHost(): void {
    if (this.closed) return;
    this.closed = true;
    this.phase = "ended";
    this.turn = null;
    this.deadlineAt = 0;
    this.bid = null;
    this.rev++;
    this.log("房主关桌了");
  }

  // ---------------------------------------------------------------- 时钟

  /**
   * 定时器每 500ms 调一次。做三件事：
   * 1. 该走的超时动作（叫/抢/出/不出）；
   * 2. 45 秒没请求的人进托管；
   * 3. 房间/结算阶段把掉线的人清出去，好让剩下的人再邀一个。
   */
  tick(now = this.now()): void {
    if (this.closed) return;
    this.sweepOffline(now);
    this.drainTimeouts(now);
  }

  /** 45 秒没请求的人进托管；房间 / 结算阶段还把掉线的人清出去，好让剩下的人再邀一个。 */
  private sweepOffline(now: number): void {
    for (const seat of SEATS) {
      const s = this.seats[seat];
      if (!s || now - s.lastSeen <= OFFLINE_MS || s.auto) continue;
      s.auto = true;
      this.rev++;
      this.log(`${s.nickname} 掉线了，进托管`);
    }
    if (this.phase !== "room" && this.phase !== "ended") return;
    for (const seat of SEATS) {
      const s = this.seats[seat];
      if (s && now - s.lastSeen > OFFLINE_MS) this.releaseSeat(seat, now);
    }
  }

  /** 卡牌阶段：每 500ms 把到点的自动动作推完（一次最多 8 手，防死循环）。 */
  private drainTimeouts(now: number): void {
    let guard = 0;
    while (this.cardPhase() && this.deadlineAt > 0 && now >= this.deadlineAt && guard++ < 8) {
      this.autoAct(now);
    }
  }

  /** 正在叫牌 / 出牌（这两个阶段才有「轮到谁」与截止时间）。 */
  private cardPhase(): boolean {
    return this.midRound();
  }

  /** 这一局还在进行：手牌属于「坐在这一位的那一局」，中途不能跟着人清掉。 */
  private midRound(): boolean {
    return this.phase === "bidding" || this.phase === "playing";
  }

  /** 超时 / 托管的一手。第一两次超时保守（能不出就不出），托管以后按贪心。 */
  private autoAct(now: number): void {
    const seat = this.turn;
    if (seat === null) {
      this.deadlineAt = 0;
      return;
    }
    const s = this.seats[seat];
    // 座位已经释放（局中离开）时，剩下的牌照样由托管打完。
    const greedy = s ? s.auto || now - s.lastSeen > OFFLINE_MS : true;
    this.noteTimeout(s);
    if (this.phase === "bidding") {
      // 加倍阶段超时/托管：一律不加倍 —— 别替人抬倍数（QQ 的托管也是这样）。
      if (this.bid?.stage === "double") {
        this.doubleAct(seat, false, now, true);
        return;
      }
      this.autoBid(seat, now);
      return;
    }
    // 兜底：手牌空了却还轮到这一座（正常走不到 —— 出完最后一张就直接结算了）。真到了这里
    // 不能再调 `pass()`：领出时它必抛，而 tick 每 500ms 抛一次会把整桌钉死。宁可跳过这一手。
    if (!this.hands[seat].length) {
      this.log(`第 ${seat + 1} 号位没有手牌却轮到他，跳过这一手`);
      this.turn = ((seat + 1) % 3) as Seat;
      this.deadlineAt = now + TURN_MS;
      this.rev++;
      return;
    }
    const prev = this.lastPlay && this.lastPlay.seat !== seat ? this.lastPlay.combo : null;
    if (prev && !greedy) {
      this.pass(seat, now, true);
      return;
    }
    const move = suggestMove(this.hands[seat], prev);
    if (!move) {
      this.pass(seat, now, true);
      return;
    }
    try {
      this.play(seat, move, now, true);
    } catch {
      // 兜底：算出来的牌万一不合法（不该发生），宁可不出。
      if (prev) this.pass(seat, now, true);
      else this.deadlineAt = now + TURN_MS;
    }
  }

  /** 连续超时 MAX_TIMEOUTS 次就进托管。 */
  private noteTimeout(s: SeatState | null): void {
    if (!s) return;
    s.timeouts++;
    if (s.timeouts >= MAX_TIMEOUTS) s.auto = true;
  }

  /** 叫 / 抢阶段的超时：一律「不叫 / 不抢」。 */
  private autoBid(seat: Seat, now: number): void {
    this.bidAct(seat, false, this.bid?.stage === "rob" ? "rob" : "call", now, true);
  }

  // ---------------------------------------------------------------- 快照

  private currentMultiplier(): number {
    return multiplier({
      landlordWin: true,
      grabs: this.grabs,
      reveals: this.reveals,
      bombs: this.bombs,
      rocket: this.rocket,
      spring: false,
      antiSpring: false,
    });
  }

  private pushEvent(event: TableEvent): void {
    this.events.push(event);
    // 不在这里裁的话，play / pass / deal / bomb 一局一局叠下去永远不回收（快照只取最后 20 条）。
    this.trimEvents();
  }

  private trimEvents(): void {
    if (this.events.length > 40) this.events = this.events.slice(-40);
  }

  snapshot(nodeId: string | null, now = this.now()): TableSnapshot {
    const seat = nodeId ? this.seatOf(nodeId) : null;
    return {
      tableId: this.tableId,
      rev: this.rev,
      roundId: this.roundId,
      phase: this.phase,
      host: this.host,
      seat,
      hand: seat === null || !this.dealt[seat] ? [] : [...this.hands[seat]],
      seats: SEATS.map((s) => {
        const info = this.seats[s];
        const has = info !== null;
        return {
          seat: s,
          nodeId: info?.nodeId ?? "",
          nickname: info?.nickname ?? "",
          ready: info?.ready ?? false,
          auto: info?.auto ?? false,
          online: info ? now - info.lastSeen <= OFFLINE_MS : false,
          // 空座位不能带残留：牌、张数、明牌、加倍都是「坐在这一位的那一局」的事。
          cardCount: has && this.roundSeq > 0 ? this.hands[s].length : 0,
          score: info?.score ?? 0,
          isHost: info?.nodeId === this.host,
          // 明牌或一局打完：这家的牌对所有人可见（结算面板要摊牌）。
          hand: has && this.roundSeq > 0 && (this.revealed[s] || this.phase === "ended") ? [...this.hands[s]] : null,
          doubled: has && this.doubled[s],
          revealed: has && this.revealed[s],
        };
      }),
      turn: this.turn,
      deadlineAt: this.deadlineAt,
      landlord: this.landlord,
      bottom: this.landlord === null ? null : [...this.bottom],
      grabs: this.grabs,
      multiplier: this.currentMultiplier(),
      bidStage: this.bid?.stage ?? null,
      doubles: this.doubles,
      reveals: this.reveals,
      played: [...this.played],
      trick: this.trick.map((p) => ({ seat: p.seat, cards: [...p.cards], combo: p.combo })),
      lastPlay: this.lastPlay
        ? { seat: this.lastPlay.seat, cards: [...this.lastPlay.cards], combo: this.lastPlay.combo }
        : null,
      passCount: this.passCount,
      result: this.result,
      events: this.events.slice(-20),
      now,
    };
  }

  /** 页面要画「牌点」：告诉它某张牌现在在哪手里（作弊不做，只是给测试用）。 */
  handOf(seat: Seat): number[] {
    return [...this.hands[seat]];
  }

  seatInfo(seat: Seat): SeatState | null {
    return this.seats[seat];
  }

  /** 所有人都在房间阶段且坐满了吗（开桌的提示用）。 */
  get seated(): number {
    return this.seats.filter(Boolean).length;
  }
}

/** 这几种 act 带着上一局的 roundId 到了也算正常：房间态的操作与表情。 */
const ROUND_FREE: ReadonlySet<string> = new Set(["ready", "leave", "close", "emote", "quick"]);

/**
 * 这一手是不是「不认版本」的：局域网入口靠它判断缺 `rev` 能不能放行。
 * 带牌的那种（play / double / reveal / call）一律要 rev，否则重复提交会被执行两次。
 */
export function roundFreeKind(kind: string): boolean {
  return ROUND_FREE.has(kind);
}
