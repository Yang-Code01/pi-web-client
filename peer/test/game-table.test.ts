import test from "node:test";
import assert from "node:assert/strict";

/** 断言用的错误形状：`TableError` 带 status，409 还会把最新快照带回来。 */
function errorOf(err: unknown): { status?: number; snapshot?: { rev?: number } } {
  return typeof err === "object" && err !== null ? (err as { status?: number; snapshot?: { rev?: number } }) : {};
}
import { Table, TURN_MS, type TableSnapshot } from "../src/game/table.ts";
import { rankOf } from "../src/game/cards.ts";

/** 假时钟：状态机不碰 Date.now，测试直接把 now 往后拨。 */
function makeTable() {
  const clock = { now: 1_000_000 };
  const table = new Table({
    tableId: "1234",
    token: "0123456789abcdef",
    host: "node-host",
    hostNickname: "房主",
    now: () => clock.now,
  });
  return { table, clock };
}

function seatUp(table: Table, who: { node: string; name: string }[]) {
  for (const p of who) table.join(p.node, p.name);
}

const ME = { node: "node-host", name: "房主" };
const B = { node: "node-b", name: "乙" };
const C = { node: "node-c", name: "丙" };

function readyAll(table: Table, now: number): TableSnapshot {
  let snap = table.snapshot(ME.node, now);
  for (const p of [ME, B, C])
    snap = table.apply(p.node, { kind: "ready", on: true }, { rev: snap.rev, roundId: snap.roundId }, now);
  return snap;
}

const WHO = [ME, B, C] as const;

/** 加倍阶段：地主先、然后按座位往后，`yes` 按这个顺序排。 */
function doubleAll(table: Table, snap: TableSnapshot, now: number, yes: boolean[]): TableSnapshot {
  for (let i = 0; i < 3; i++) {
    const seat = (snap.landlord! + i) % 3;
    snap = table.apply(
      WHO[seat]!.node,
      { kind: "double", yes: yes[i] ?? false },
      { rev: snap.rev, roundId: snap.roundId },
      now,
    );
  }
  // apply 回给的是「动手那个人」视角的快照；测试统一用 ME 的视角核对。
  return table.snapshot(ME.node, now);
}

/** 叫 + 抢 + 三人都不加倍：一局直接进到出牌，返回开始出牌时的快照。 */
function quickStart(table: Table, now: number): TableSnapshot {
  let snap = readyAll(table, now);
  snap = table.apply(ME.node, { kind: "call", yes: true }, { rev: snap.rev, roundId: snap.roundId }, now);
  snap = table.apply(B.node, { kind: "rob", yes: false }, { rev: snap.rev, roundId: snap.roundId }, now);
  snap = table.apply(C.node, { kind: "rob", yes: false }, { rev: snap.rev, roundId: snap.roundId }, now);
  return doubleAll(table, snap, now, [false, false, false]);
}

test("三人准备后发牌，叫地主一轮，抢地主每人一次", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  let snap = readyAll(table, clock.now);

  assert.equal(snap.phase, "bidding");
  assert.equal(snap.turn, 0);
  assert.equal(snap.hand[0] !== undefined, true);

  snap = table.apply(ME.node, { kind: "call", yes: true }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.phase, "bidding", "有人叫了之后还要给另外两家抢的机会");
  assert.equal(snap.turn, 1);

  snap = table.apply(B.node, { kind: "rob", yes: true }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.grabs, 1);
  assert.equal(snap.turn, 2);

  snap = table.apply(C.node, { kind: "rob", yes: false }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.landlord, 1);
  assert.equal(snap.grabs, 1);
  assert.equal(snap.phase, "bidding", "地主定了先加倍，还没开打");
  assert.equal(snap.bidStage, "double");
  assert.equal(snap.turn, 1, "加倍从地主自己开始");
  assert.equal(snap.bottom?.length, 3, "地主定了就亮底牌");

  snap = doubleAll(table, snap, clock.now, [true, false, false]);
  assert.equal(snap.phase, "playing");
  assert.equal(snap.turn, 1);
  assert.equal(snap.seats[1]!.cardCount, 20);
  assert.equal(snap.hand.length, 17, "我的视角还是 17 张（我不是地主）");
  assert.equal(snap.multiplier, 2, "抢一次 2；加倍只放大自己的那对，不改公共倍数");
  assert.equal(snap.seats[1]!.doubled, true);
  assert.equal(snap.bidStage, null);
});

test("三家都不叫重发：roundId 变了，倍数归零", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  let snap = readyAll(table, clock.now);
  const firstRound = snap.roundId;
  snap = table.apply(ME.node, { kind: "call", yes: false }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  snap = table.apply(B.node, { kind: "call", yes: false }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  snap = table.apply(C.node, { kind: "call", yes: false }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.phase, "bidding");
  assert.notEqual(snap.roundId, firstRound);
  assert.equal(snap.grabs, 0);
  assert.equal(snap.landlord, null);
});

test("rev 落后回 409 并带最新状态；同一 act 重发不重复执行", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  let snap = readyAll(table, clock.now);

  const stale = snap.rev;
  snap = table.apply(ME.node, { kind: "call", yes: true }, { rev: stale, roundId: snap.roundId }, clock.now);
  assert.throws(
    () => table.apply(B.node, { kind: "rob", yes: true }, { rev: stale, roundId: snap.roundId }, clock.now),
    (err: unknown) => errorOf(err).status === 409 && errorOf(err).snapshot?.rev === snap.rev,
  );

  // 同一个请求再发一遍：回当前状态，不再抢第二次。
  const again = table.apply(ME.node, { kind: "call", yes: true }, { rev: stale, roundId: snap.roundId }, clock.now);
  assert.equal(again.rev, snap.rev);
  assert.equal(again.grabs, 0);
  assert.equal(again.turn, 1);
});

test("轮到你领出必须出牌，两人不出后回到领出的人", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  let snap = readyAll(table, clock.now);
  snap = table.apply(ME.node, { kind: "call", yes: true }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  snap = table.apply(B.node, { kind: "rob", yes: false }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  snap = table.apply(C.node, { kind: "rob", yes: false }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.landlord, 0);
  snap = doubleAll(table, snap, clock.now, [false, false, false]);
  assert.equal(snap.phase, "playing");

  const hand = table.handOf(0);
  const lead = [hand[0]!];
  snap = table.apply(ME.node, { kind: "play", cards: lead }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.lastPlay?.seat, 0);
  assert.equal(snap.turn, 1);
  assert.equal(snap.played.length, 1, "记牌器：打出去的牌都记在这一份里");
  assert.equal(snap.trick.length, 1, "这一墩里我先出了一手");
  assert.equal(snap.trick[0]?.seat, 0);

  snap = table.apply(B.node, { kind: "pass" }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.trick.length, 1, "不要的人不占出牌区");
  snap = table.apply(C.node, { kind: "pass" }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.lastPlay, null);
  assert.equal(snap.trick.length, 0, "两家都不要，墩清空，桌面上的牌收掉");
  const kinds = snap.events.map((e) => e.type);
  assert.ok(kinds.includes("play") && kinds.includes("pass") && kinds.includes("call"), "动画要用的事件都在");
  assert.equal(snap.turn, 0, "两家都不出，回到领出的人");

  assert.throws(
    () => table.apply(ME.node, { kind: "pass" }, { rev: snap.rev, roundId: snap.roundId }, clock.now),
    /领出/,
  );
});

test("超时自动出牌：领出时出最小单张，压牌时第一两次保守不出", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  let snap = quickStart(table, clock.now);
  assert.equal(snap.turn, 0, "地主先出");
  // 地主（0 号位）超时：自动化最小单张。
  const handBefore = table.handOf(0);
  clock.now += TURN_MS + 1;
  table.tick(clock.now);
  snap = table.snapshot(ME.node, clock.now);
  assert.equal(snap.lastPlay?.seat, 0);
  assert.equal(snap.lastPlay?.cards.length, 1);
  assert.equal(rankOf(snap.lastPlay!.cards[0]!), Math.min(...handBefore.map(rankOf)));

  // 下家超时：第一两次超时保守，能不出就不出。
  clock.now += TURN_MS + 1;
  table.tick(clock.now);
  snap = table.snapshot(B.node, clock.now);
  assert.equal(snap.lastPlay?.seat, 0, "乙没有压牌");
  assert.equal(snap.passCount, 1);
});

test("加倍阶段超时：一律不加倍，三个人走完就开打", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  let snap = readyAll(table, clock.now);
  snap = table.apply(ME.node, { kind: "call", yes: true }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  snap = table.apply(B.node, { kind: "rob", yes: false }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  snap = table.apply(C.node, { kind: "rob", yes: false }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.bidStage, "double");
  for (let i = 0; i < 3; i++) {
    clock.now += TURN_MS + 1;
    table.tick(clock.now);
  }
  snap = table.snapshot(ME.node, clock.now);
  assert.equal(snap.phase, "playing");
  assert.equal(snap.doubles, 0, "托管不替人加倍");
  assert.equal(snap.turn, 0);
});

test("明牌：牌对所有人可见、倍数 ×2，一局只能明一次", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  let snap = quickStart(table, clock.now);
  assert.equal(snap.seats[0]!.hand, null, "没明牌时看不到别人的牌");
  const mine = [...snap.hand];
  snap = table.apply(ME.node, { kind: "reveal" }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.seats[0]!.revealed, true);
  assert.equal(snap.reveals, 1);
  assert.deepEqual(snap.seats[0]!.hand, mine, "明牌后自己那手牌对所有人公开");
  assert.equal(snap.multiplier, 2, "明牌 ×2");
  assert.throws(
    () => table.apply(ME.node, { kind: "reveal" }, { rev: snap.rev, roundId: snap.roundId }, clock.now),
    /明过/,
  );
});

test("叫牌阶段不能明牌", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  const snap = readyAll(table, clock.now);
  assert.throws(
    () => table.apply(ME.node, { kind: "reveal" }, { rev: snap.rev, roundId: snap.roundId }, clock.now),
    /叫完/,
  );
});

test("45 秒没有请求进托管", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  readyAll(table, clock.now);
  clock.now += 46_000;
  table.tick(clock.now);
  const snap = table.snapshot(ME.node, clock.now);
  // 三家都超过 45 秒没请求，全部托管。
  assert.deepEqual(
    snap.seats.map((s) => s.auto),
    [true, true, true],
  );
});

test("只有两个人的桌子不能开局", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B]);
  let snap = table.snapshot(ME.node, clock.now);
  for (const p of [ME, B])
    snap = table.apply(p.node, { kind: "ready", on: true }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.phase, "room");
  assert.equal(snap.landlord, null);
});

test("局中离开：座位释放，牌交给托管", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  let snap = readyAll(table, clock.now);
  snap = table.apply(ME.node, { kind: "call", yes: true }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  snap = table.apply(B.node, { kind: "leave" }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.seats[1]!.nodeId, "");
  assert.equal(snap.phase, "bidding");
  // 桌面上轮到他，座位已经释放：定时器一拍把他这一手交出去，轮到下一家。
  table.tick(clock.now);
  snap = table.snapshot(ME.node, clock.now);
  assert.equal(snap.turn, 2);
});

test("房主关桌：桌子散了", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B]);
  const snap = table.apply(ME.node, { kind: "close" }, {}, clock.now);
  assert.equal(table.isClosed, true);
  assert.equal(snap.phase, "ended");
});

/** 让 B 当地主：ME 不叫、B 叫、C 与 ME 都不抢，然后三人都不加倍。 */
function startWithLandlordB(table: Table, now: number): TableSnapshot {
  let snap = readyAll(table, now);
  snap = table.apply(ME.node, { kind: "call", yes: false }, { rev: snap.rev, roundId: snap.roundId }, now);
  snap = table.apply(B.node, { kind: "call", yes: true }, { rev: snap.rev, roundId: snap.roundId }, now);
  snap = table.apply(C.node, { kind: "rob", yes: false }, { rev: snap.rev, roundId: snap.roundId }, now);
  snap = table.apply(ME.node, { kind: "rob", yes: false }, { rev: snap.rev, roundId: snap.roundId }, now);
  return snap;
}

/** 一直把时钟往后拨到某一局打完（托管会替离开的人出牌），返回 tick 抛过的错。 */
function runToEnd(table: Table, clock: { now: number }, limit = 400): string[] {
  const errors: string[] = [];
  for (let i = 0; i < limit && table.currentPhase !== "ended"; i++) {
    clock.now += TURN_MS + 1;
    try {
      table.tick(clock.now);
    } catch (err) {
      errors.push((err as Error).message);
    }
  }
  return errors;
}

test("局中离开：地主在领出时离开，托管接着打，不会把桌子钉死", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  let snap = startWithLandlordB(table, clock.now);
  snap = doubleAll(table, snap, clock.now, [false, false, false]);
  assert.equal(snap.phase, "playing");
  assert.equal(snap.turn, 1, "地主先领出");

  // 领出那一刻离开：手牌被清空的话，托管这手 pass 会抛错，tick 每 500ms 抛一次 → 整桌卡死。
  snap = table.apply(B.node, { kind: "leave" }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.seats[1]!.nodeId, "");

  clock.now += TURN_MS + 1;
  assert.doesNotThrow(() => table.tick(clock.now));
  snap = table.snapshot(ME.node, clock.now);
  assert.equal(snap.phase, "playing", "桌子还在打，不是卡死");
  assert.equal(snap.played.length > 0, true, "托管替他领出了一手");

  const errors = runToEnd(table, clock);
  assert.deepEqual(errors, [], "整局打下来 tick 一次都不该抛");
  snap = table.snapshot(ME.node, clock.now);
  assert.equal(snap.phase, "ended", "托管把这一局打完了");
  assert.notEqual(snap.result, null);
  assert.equal(
    snap.result!.deltas.reduce((sum, d) => sum + d, 0),
    0,
    "三个人仍然守恒",
  );
});

test("局中离开：叫过地主的人离开，底牌仍然归他，20 张不会被凭空吞掉", () => {
  const { table, clock } = makeTable();
  seatUp(table, [ME, B, C]);
  let snap = startWithLandlordB(table, clock.now);
  assert.equal(snap.bidStage, "double");

  // 加倍阶段就走：这时他已经是地主、底牌已经并进手牌。
  snap = table.apply(B.node, { kind: "leave" }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.seats[1]!.nodeId, "");
  // 他那一手加倍由定时器替他选「不加倍」，然后另外两家加倍。
  clock.now += TURN_MS + 1;
  table.tick(clock.now);
  snap = table.snapshot(ME.node, clock.now);
  assert.equal(snap.bidStage, "double", "还差另外两家的加倍");
  // 加倍的顺序是「地主先、然后按座位往后」：B 是 1 号位，所以接 C 再接 ME。
  snap = table.apply(C.node, { kind: "double", yes: false }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  snap = table.apply(ME.node, { kind: "double", yes: false }, { rev: snap.rev, roundId: snap.roundId }, clock.now);
  assert.equal(snap.phase, "playing");

  assert.equal(table.handOf(1).length, 20, "地主 20 张：17 张手牌 + 3 张底牌");
  assert.deepEqual(runToEnd(table, clock), []);
  assert.equal(table.snapshot(ME.node, clock.now).phase, "ended");
});
