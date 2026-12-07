import test from "node:test";
import assert from "node:assert/strict";

import { SHOT_MS, type PoolSnapshot } from "../src/game/pool/pool-types.ts";
import { PoolTable } from "../src/game/pool/table.ts";

/**
 * #951：联机对局要的三件事落在牌桌状态机上（动作进、快照出）——
 * 双方各点「准备」才开打、同一杆的记录只下发一次、房主离开桌就散（不结算）。
 */

const ME = { node: "node-host", name: "房主" };
const B = { node: "node-b", name: "乙" };
const T0 = 1_000;
const SHOOT = { kind: "shoot", dirX: 1, dirY: 0, power: 40, tipX: 0, tipY: 0 } as const;

function errorOf(err: unknown): { status?: number; message?: string; snapshot?: PoolSnapshot } {
  return typeof err === "object" && err !== null
    ? (err as { status?: number; message?: string; snapshot?: PoolSnapshot })
    : {};
}

function openTable(): PoolTable {
  return new PoolTable({
    tableId: "1234",
    token: "0123456789abcdef",
    host: ME.node,
    hostNickname: ME.name,
    rackSeed: 7,
  });
}

/** 两座都坐上、但都还没点准备。 */
function seated() {
  const table = openTable();
  const keys = [table.join(ME.node, ME.name, T0), table.join(B.node, B.name, T0)] as const;
  return { table, keys };
}

function act(table: PoolTable, node: string, key: string, action: Parameters<PoolTable["act"]>[1], now = T0) {
  return table.act(node, action, { key }, now);
}

// ---------------------------------------------------------------- 准备

test("坐满两座但没人点准备：phase 是 ready，谁也不能出杆", () => {
  const { table, keys } = seated();
  const snap = table.snapshot(T0);

  assert.equal(snap.phase, "ready");
  assert.equal(snap.deadline, null, "没开打就不计时");
  assert.deepEqual(
    snap.seats.map((s) => s.ready),
    [false, false],
  );
  assert.throws(
    () => act(table, ME.node, keys[0], SHOOT),
    (err: unknown) => errorOf(err).status === 409 && /准备/.test(errorOf(err).message ?? ""),
  );
});

test("只有一方点了准备：还是 ready，另一方照样不能出杆", () => {
  const { table, keys } = seated();
  const snap = act(table, ME.node, keys[0], { kind: "ready" });

  assert.equal(snap.phase, "ready");
  assert.deepEqual(
    snap.seats.map((s) => s.ready),
    [true, false],
  );
  assert.equal(snap.deadline, null);
  assert.throws(
    () => act(table, B.node, keys[1], SHOOT),
    (err: unknown) => errorOf(err).status === 409,
  );
});

test("双方都点了准备：进入 aiming、开始计时、这一杆归先手（房主开球）", () => {
  const { table, keys } = seated();
  act(table, ME.node, keys[0], { kind: "ready" });
  const snap = act(table, B.node, keys[1], { kind: "ready" });

  assert.equal(snap.phase, "aiming");
  assert.equal(snap.turn, 0);
  assert.equal(snap.deadline, T0 + SHOT_MS);
  assert.deepEqual(
    snap.seats.map((s) => s.ready),
    [true, true],
  );
  assert.doesNotThrow(() => act(table, ME.node, keys[0], SHOOT));
});

test("准备：同一座重复点准备不改变状态；已经开打后再点准备被拒", () => {
  const { table, keys } = seated();
  const once = act(table, ME.node, keys[0], { kind: "ready" });
  const twice = act(table, ME.node, keys[0], { kind: "ready" });
  assert.deepEqual(twice.seats, once.seats);
  assert.equal(twice.phase, "ready");

  act(table, B.node, keys[1], { kind: "ready" });
  assert.throws(
    () => act(table, ME.node, keys[0], { kind: "ready" }),
    (err: unknown) => errorOf(err).status === 409,
  );
});

test("准备：口令不对的人点不了准备（403）", () => {
  const { table, keys } = seated();
  assert.throws(
    () => act(table, ME.node, keys[1], { kind: "ready" }),
    (err: unknown) => errorOf(err).status === 403,
  );
  assert.deepEqual(
    table.snapshot(T0).seats.map((s) => s.ready),
    [false, false],
  );
});

test("准备：只坐了房主一座（本机练习）不用点准备也能直接打", () => {
  const table = openTable();
  const key = table.join(ME.node, ME.name, T0);

  assert.equal(table.snapshot(T0).phase, "waiting");
  assert.doesNotThrow(() => act(table, ME.node, key, SHOOT));
});

test("准备：客人后到时牌桌回到 ready，两边都要重新点准备", () => {
  const table = openTable();
  const hostKey = table.join(ME.node, ME.name, T0);
  act(table, ME.node, hostKey, SHOOT);
  const guestKey = table.join(B.node, B.name, T0 + 10);

  const snap = table.snapshot(T0 + 10);
  assert.equal(snap.phase, "ready");
  assert.deepEqual(
    snap.seats.map((s) => s.ready),
    [false, false],
  );
  assert.equal(snap.deadline, null);
  assert.throws(
    () => act(table, B.node, guestKey, SHOOT, T0 + 10),
    (err: unknown) => errorOf(err).status === 409,
  );
});

// ---------------------------------------------------------------- 同一杆只下发一次

test("本杆记录只下发一次：since 不落后于 shot.seq 的快照不带 shot", () => {
  const { table, keys } = seated();
  act(table, ME.node, keys[0], { kind: "ready" });
  act(table, B.node, keys[1], { kind: "ready" });
  const shot = act(table, ME.node, keys[0], SHOOT);
  assert.equal(shot.shot?.seq, 1, "刚出杆的人拿得到这一杆");

  // 已经看过第 1 杆的人再轮询：不再带。
  assert.equal(table.snapshot(T0 + 100, 1).shot, null);
  // 没看过的（比如刚重连）照常带。
  assert.equal(table.snapshot(T0 + 100, 0).shot?.seq, 1);
  // 不传 since 等于「什么都没看过」。
  assert.equal(table.snapshot(T0 + 100).shot?.seq, 1);
});

test("本杆记录只下发一次：第二杆出来时，since=1 的人拿得到第 2 杆", () => {
  const { table, keys } = seated();
  act(table, ME.node, keys[0], { kind: "ready" });
  act(table, B.node, keys[1], { kind: "ready" });
  act(table, ME.node, keys[0], SHOOT);
  const second = act(table, B.node, keys[1], SHOOT, T0 + 10);

  assert.equal(second.shot?.seq, 2);
  assert.equal(table.snapshot(T0 + 20, 1).shot?.seq, 2);
  assert.equal(table.snapshot(T0 + 20, 2).shot, null);
});

// ---------------------------------------------------------------- 离开

test("客人离开：打到一半走人 = 判负（#952）；没开打就走才是只空出座位", () => {
  // 还没开打（两座坐满但还没都点准备）：只是空出座位，不判负、不记分。
  const { table, keys } = seated();
  const before = act(table, B.node, keys[1], { kind: "leave" }, T0 + 5);
  assert.equal(before.phase, "waiting");
  assert.equal(before.seats[1]!.nodeId, "");
  assert.equal(before.result, null);
  assert.deepEqual(before.score, [0, 0]);
  // 空出来的座位别人可以坐。
  assert.doesNotThrow(() => table.join("node-c", "丙", T0 + 20));

  // 两座都点了准备（牌局已经在打）：客人走人 = 判负，比分记给对手。
  const again = seated();
  act(again.table, ME.node, again.keys[0], { kind: "ready" });
  act(again.table, B.node, again.keys[1], { kind: "ready" });
  const snap = act(again.table, B.node, again.keys[1], { kind: "leave" }, T0 + 10);
  assert.equal(snap.phase, "over");
  assert.deepEqual(snap.result, { winner: 0, reason: "forfeit" });
  assert.deepEqual(snap.score, [1, 0]);
});

test("房主离开：桌散（closed），不结算、不记分；之后谁也不能再动作", () => {
  const { table, keys } = seated();
  act(table, ME.node, keys[0], { kind: "ready" });
  act(table, B.node, keys[1], { kind: "ready" });

  const snap = act(table, ME.node, keys[0], { kind: "leave" }, T0 + 10);

  assert.equal(snap.phase, "closed");
  assert.equal(snap.result, null, "房主离开不算谁赢");
  assert.deepEqual(snap.score, [0, 0]);
  assert.equal(snap.deadline, null);
  assert.throws(
    () => act(table, B.node, keys[1], SHOOT, T0 + 20),
    (err: unknown) => errorOf(err).status === 409,
  );
  assert.throws(
    () => table.join("node-c", "丙", T0 + 20),
    (err: unknown) => errorOf(err).status === 410,
  );
});

test("离开：打完的局（over）也能离开；口令不对的人离不开", () => {
  const { table, keys } = seated();
  assert.throws(
    () => act(table, ME.node, keys[1], { kind: "leave" }),
    (err: unknown) => errorOf(err).status === 403,
  );
  const snap = act(table, B.node, keys[1], { kind: "leave" });
  assert.equal(snap.phase, "waiting");
});

test("离开：暂停中（有人掉线）也能离开，桌不会卡在 paused", () => {
  const { table, keys } = seated();
  act(table, ME.node, keys[0], { kind: "ready" });
  act(table, B.node, keys[1], { kind: "ready" });
  const gone = T0 + 61_000;
  table.heartbeat(ME.node, gone);
  table.tick(gone);
  assert.equal(table.snapshot(gone).phase, "paused");

  const snap = act(table, ME.node, keys[0], { kind: "leave" }, gone);
  assert.equal(snap.phase, "closed");
});
