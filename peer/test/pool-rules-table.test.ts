import test from "node:test";
import assert from "node:assert/strict";

import { CUE_ID, PHYS, footSpot, rackBalls, type PoolBall } from "../src/game/pool/physics.ts";
import { SHOT_MS, type PoolSnapshot } from "../src/game/pool/pool-types.ts";
import { PoolTable, respotBalls } from "../src/game/pool/table.ts";

/**
 * #950：规则落在牌桌状态机上（动作进、快照出）。
 * 每条场景都用 `balls` 选项摆一个确定的残局，所以期望值来自规格 §3.3 的判定表，不靠物理碰运气。
 */

const R = PHYS.BALL_R;
const ME = { node: "node-host", name: "房主" };
const B = { node: "node-b", name: "乙" };
const T0 = 1_000;

function errorOf(err: unknown): { status?: number; snapshot?: PoolSnapshot } {
  return typeof err === "object" && err !== null ? (err as { status?: number; snapshot?: PoolSnapshot }) : {};
}

function at(id: number, x: number, y: number): PoolBall {
  return { id, x, y, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, spin: 0, pocketed: false };
}

/** 直线球：目标球在 `obj`，要送进 `pocket`；返回贴着目标球站位的母球位置与出杆方向。 */
function potLine(obj: readonly [number, number], pocket: readonly [number, number]) {
  const dx = pocket[0] - obj[0];
  const dy = pocket[1] - obj[1];
  const len = Math.sqrt(dx * dx + dy * dy);
  const dirX = dx / len;
  const dirY = dy / len;
  const gap = 2 * R * 1.05;
  return { cue: [obj[0] - dirX * gap, obj[1] - dirY * gap] as const, dirX, dirY };
}

const CORNER_TL: readonly [number, number] = [0, 0];

interface Scenario {
  balls: PoolBall[];
  breakPending?: boolean;
  groups?: readonly ["solid" | "stripe" | null, "solid" | "stripe" | null];
  turn?: 0 | 1;
  rackSeed?: number;
}

/** 坐满两座并按残局摆好：返回牌桌、两座口令与出杆方向（由 `aim` 给出）。 */
function setup(sc: Scenario, aim: { dirX: number; dirY: number; power?: number; tipX?: number; tipY?: number }) {
  const table = new PoolTable({
    tableId: "1234",
    token: "0123456789abcdef",
    host: ME.node,
    hostNickname: ME.name,
    rackSeed: sc.rackSeed ?? 7,
    balls: sc.balls,
    breakPending: sc.breakPending ?? false,
    groups: sc.groups,
    turn: sc.turn,
  });
  const keys = [table.join(ME.node, ME.name, T0), table.join(B.node, B.name, T0)] as const;
  // #951：联机要双方各点一次「准备」才开打；这些场景只看规则判定，直接把准备点满。
  table.act(ME.node, { kind: "ready" }, { key: keys[0] }, T0);
  table.act(B.node, { kind: "ready" }, { key: keys[1] }, T0);
  const shoot = {
    kind: "shoot" as const,
    dirX: aim.dirX,
    dirY: aim.dirY,
    power: aim.power ?? 60,
    tipX: aim.tipX ?? 0,
    tipY: aim.tipY ?? 0,
  };
  return { table, keys, shoot };
}

/** 坐 0 号位的人出这一杆。 */
function shootAs0(table: PoolTable, key: string, shoot: ReturnType<typeof setup>["shoot"], now = T0) {
  return table.act(ME.node, shoot, { rev: table.snapshot(now).rev, key }, now);
}

// ---------------------------------------------------------------- 快照形状

test("快照：带花色 / 自由球 / 比分 / 胜负 / 最近一杆的判定，进袋球按先后列出", () => {
  const line = potLine([1500, 635], CORNER_TL);
  const { table, keys, shoot } = setup(
    {
      balls: [at(CUE_ID, line.cue[0], line.cue[1]), at(1, 1500, 635), at(2, 2300, 1100)],
      breakPending: true,
    },
    line,
  );

  const snap = shootAs0(table, keys[0], shoot);

  assert.equal(snap.groupsOpen, false, "开球进了球，花色就定了");
  assert.deepEqual(snap.groups, ["solid", "stripe"], "对手拿另一色");
  assert.equal(snap.freeBall, false);
  assert.deepEqual(snap.score, [0, 0]);
  assert.equal(snap.result, null);
  assert.equal(snap.breaker, 0, "第一局房主开球");
  assert.deepEqual(snap.potted, [1]);
  assert.deepEqual(
    snap.seats.map((s) => s.group),
    ["solid", "stripe"],
  );
  assert.equal(snap.seats[0]!.remaining, 1, "残局里摆了两颗全色球，进了 1 颗，还剩 1 颗");
  assert.equal(snap.seats[1]!.remaining, 0, "台面上没有花色球");
  assert.equal(snap.last!.seq, 1);
  assert.equal(snap.last!.by, 0);
  assert.equal(snap.last!.foul, null);
  assert.equal(snap.last!.next, "same");
  // 快照是纯数据：能直接 JSON 往返。
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
});

// ---------------------------------------------------------------- 开球

test("开球：进了第一颗球 → 定花色、继续打", () => {
  const line = potLine([1500, 635], CORNER_TL);
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, line.cue[0], line.cue[1]), at(9, 1500, 635)], breakPending: true },
    line,
  );

  const snap = shootAs0(table, keys[0], shoot);

  assert.equal(snap.last!.foul, null);
  assert.equal(snap.last!.group, "stripe");
  assert.equal(snap.turn, 0, "进了自己的球继续打");
  assert.equal(snap.freeBall, false);
  assert.deepEqual(snap.potted, [9]);
});

test("开球：空杆不判犯规，只换手", () => {
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, 600, 635), at(1, 2000, 635)], breakPending: true },
    { dirX: -1, dirY: 0, power: 15 },
  );

  const snap = shootAs0(table, keys[0], shoot);

  assert.equal(snap.last!.foul, null, "开球不判犯规");
  assert.equal(snap.last!.firstHit, null);
  assert.equal(snap.turn, 1);
  assert.equal(snap.freeBall, false);
  assert.equal(snap.groupsOpen, true, "没进球就不定花色");
});

test("开球：母球落袋不判犯规", () => {
  // 母球贴着左上角袋口，朝袋口出杆。
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, 160, 160), at(1, 2000, 635)], breakPending: true },
    { dirX: -1, dirY: -1, power: 40 },
  );

  const snap = shootAs0(table, keys[0], shoot);

  assert.equal(snap.last!.foul, null, "开球不判犯规");
  assert.equal(snap.freeBall, false);
  assert.equal(snap.turn, 1);
  assert.equal(snap.potted.length, 0, "母球不算进袋球");
});

test("开球：把黑八打进 → 重摆重开，不判胜负，花色不定、先手不变", () => {
  const line = potLine([1500, 635], CORNER_TL);
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, line.cue[0], line.cue[1]), at(8, 1500, 635), at(1, 2200, 900)], breakPending: true },
    line,
  );

  const snap = shootAs0(table, keys[0], shoot);

  assert.equal(snap.last!.next, "rerack");
  assert.equal(snap.last!.winner, null);
  assert.equal(snap.result, null);
  assert.equal(snap.phase, "aiming");
  assert.deepEqual(snap.score, [0, 0]);
  assert.deepEqual(snap.groups, [null, null], "重摆了就不定花色");
  assert.equal(snap.turn, 0, "先手不变");
  assert.deepEqual(snap.balls, rackBalls(7), "球位回到 rackBalls(rackSeed)");
  assert.deepEqual(snap.potted, []);
  assert.equal(snap.shot!.seq, 1, "这一杆照样记下来，对方能重放动画");
});

// ---------------------------------------------------------------- 进球与换手

test("进了自己的球继续打；一颗没进换手；只进对方球换手且不罚", () => {
  const own = potLine([1500, 635], CORNER_TL);
  const a = setup(
    { balls: [at(CUE_ID, own.cue[0], own.cue[1]), at(1, 1500, 635), at(9, 2300, 1100)], groups: ["solid", "stripe"] },
    own,
  );
  const kept = shootAs0(a.table, a.keys[0], a.shoot);
  assert.equal(kept.turn, 0);
  assert.equal(kept.last!.foul, null);
  assert.equal(kept.freeBall, false);

  const none = setup(
    { balls: [at(CUE_ID, 600, 635), at(1, 2000, 635)], groups: ["solid", "stripe"] },
    { dirX: -1, dirY: 0, power: 30 },
  );
  const switched = shootAs0(none.table, none.keys[0], none.shoot);
  assert.equal(switched.turn, 1);
  assert.equal(switched.last!.foul, null);
  assert.equal(switched.freeBall, false);

  const theirs = potLine([1500, 635], CORNER_TL);
  const b = setup(
    {
      balls: [at(CUE_ID, theirs.cue[0], theirs.cue[1]), at(9, 1500, 635), at(1, 2300, 1100)],
      groups: ["solid", "stripe"],
    },
    theirs,
  );
  const potted = shootAs0(b.table, b.keys[0], b.shoot);
  // 直接打对方的球：第一下碰的就是它 → 犯规（规格 §3.3「第一下碰到对方的球」）。
  // 「只进对方球但不罚」要靠先碰自己的球再传进去，规则层 `pool-rules.test.ts` 已覆盖那条。
  assert.equal(potted.turn, 1);
  assert.equal(potted.last!.foul, "wrongBall");
  assert.equal(potted.freeBall, true);
  assert.deepEqual(potted.potted, [9], "对方的球照样记进进袋球列表");
});

// ---------------------------------------------------------------- 三种犯规

test("白球落袋 → 犯规，对手得自由球；母球回到台面", () => {
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, 160, 160), at(1, 2000, 635)], groups: ["solid", "stripe"] },
    { dirX: -1, dirY: -1, power: 40 },
  );

  const snap = shootAs0(table, keys[0], shoot);

  assert.equal(snap.last!.foul, "scratch");
  assert.equal(snap.turn, 1);
  assert.equal(snap.freeBall, true);
  assert.equal(snap.result, null);
  const cue = snap.balls.find((b) => b.id === CUE_ID)!;
  assert.equal(cue.pocketed, false, "母球要摆回台面才能让对手摆");
});

test("白球落袋 + 开球点被占 → 母球挪到最近的合法点，不与别的球重叠", () => {
  // 开球点正上方站一颗球（1 号）。母球落袋后按规则回到开球点，那儿被占着。
  const { table, keys, shoot } = setup(
    {
      balls: [at(CUE_ID, 160, 160), at(1, PHYS.HEAD_X / 2, PHYS.TABLE_H / 2), at(2, 2000, 635)],
      groups: ["solid", "stripe"],
    },
    { dirX: -1, dirY: -1, power: 40 },
  );

  const snap = shootAs0(table, keys[0], shoot);

  const cue = snap.balls.find((b) => b.id === CUE_ID)!;
  const one = snap.balls.find((b) => b.id === 1)!;
  assert.equal(cue.pocketed, false);
  assert.equal(one.pocketed, false, "1 号球不该被母球撞走 —— 母球压根没碰到它");
  const gap = Math.sqrt((cue.x - one.x) ** 2 + (cue.y - one.y) ** 2);
  assert.ok(gap >= 2 * R, `两颗球不能重叠（实测球心距 ${gap}，直径 ${2 * R}）`);
});

test("空杆 → 犯规，对手得自由球", () => {
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, 600, 635), at(1, 2000, 635)], groups: ["solid", "stripe"] },
    { dirX: -1, dirY: 0, power: 15 },
  );

  const snap = shootAs0(table, keys[0], shoot);

  assert.equal(snap.last!.foul, "noHit");
  assert.equal(snap.last!.firstHit, null);
  assert.equal(snap.turn, 1);
  assert.equal(snap.freeBall, true);
});

test("先碰对方的球 → 犯规，对手得自由球", () => {
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, 600, 635), at(9, 900, 635), at(1, 2000, 1000)], groups: ["solid", "stripe"] },
    { dirX: 1, dirY: 0, power: 40 },
  );

  const snap = shootAs0(table, keys[0], shoot);

  assert.equal(snap.last!.foul, "wrongBall");
  assert.equal(snap.last!.firstHit, 9);
  assert.equal(snap.turn, 1);
  assert.equal(snap.freeBall, true);
});

test("自由球：对手能把母球拖到开球线以外的合法位置；非法位置被拒（400）", () => {
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, 160, 160), at(1, 2000, 635)], groups: ["solid", "stripe"] },
    { dirX: -1, dirY: -1, power: 40 },
  );
  let snap = shootAs0(table, keys[0], shoot);
  assert.equal(snap.freeBall, true);

  // 自由球：开球线以外也行。
  snap = table.act(B.node, { kind: "place", x: 1800, y: 900 }, { rev: snap.rev, key: keys[1] }, T0 + 10);
  const cue = snap.balls.find((b) => b.id === CUE_ID)!;
  assert.deepEqual([cue.x, cue.y], [1800, 900]);
  assert.equal(snap.freeBall, false, "摆完就不再是自由球");

  // 非法：压球 / 出界 / 袋口上。
  const bad: [number, number][] = [
    [2000, 635], // 压在 1 号球上
    [5, 635], // 贴库出界
    [0, 0], // 袋口上
  ];
  for (const [x, y] of bad) {
    const fresh = setup(
      { balls: [at(CUE_ID, 160, 160), at(1, 2000, 635)], groups: ["solid", "stripe"] },
      { dirX: -1, dirY: -1, power: 40 },
    );
    const after = shootAs0(fresh.table, fresh.keys[0], fresh.shoot);
    assert.throws(
      () => fresh.table.act(B.node, { kind: "place", x, y }, { rev: after.rev, key: fresh.keys[1] }, T0 + 10),
      (err: unknown) => errorOf(err).status === 400,
      `(${x}, ${y}) 应被拒`,
    );
  }
});

test("自由球超时没摆 → 母球自动放到开球线中点（被占就挪到最近的合法点），仍是对手的回合", () => {
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, 160, 160), at(1, 2000, 635)], groups: ["solid", "stripe"] },
    { dirX: -1, dirY: -1, power: 40 },
  );
  const snap = shootAs0(table, keys[0], shoot);
  assert.equal(snap.freeBall, true);
  const revBefore = snap.rev;

  table.heartbeat(ME.node, T0 + SHOT_MS);
  table.heartbeat(B.node, T0 + SHOT_MS);
  table.tick(T0 + SHOT_MS);
  const after = table.snapshot(T0 + SHOT_MS);

  assert.equal(after.freeBall, false, "超时自动摆位，自由球作废");
  assert.equal(after.turn, 1, "还是对手的回合");
  assert.equal(after.rev, revBefore + 1);
  assert.equal(after.deadline, T0 + SHOT_MS + SHOT_MS, "重新计时");
  const cue = after.balls.find((b) => b.id === CUE_ID)!;
  assert.equal(cue.pocketed, false);
  assert.ok(cue.x <= PHYS.HEAD_X, "自动摆位落在开球线之后");
});

// ---------------------------------------------------------------- 黑八

test("黑八：自己花色清完后打进 → 胜，结算进快照，比分加一", () => {
  const line = potLine([1500, 635], CORNER_TL);
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, line.cue[0], line.cue[1]), at(8, 1500, 635)], groups: ["solid", "stripe"] },
    line,
  );

  const snap = shootAs0(table, keys[0], shoot);

  assert.equal(snap.phase, "over");
  assert.deepEqual(snap.result, { winner: 0, reason: "black8" });
  assert.equal(snap.last!.next, "over");
  assert.equal(snap.last!.winner, 0);
  assert.deepEqual(snap.score, [1, 0]);
  assert.equal(snap.deadline, null, "打完了不再计时");
});

test("黑八：犯规那一杆打进（花色没定时先碰黑八）→ 负", () => {
  const line = potLine([1500, 635], CORNER_TL);
  const { table, keys, shoot } = setup({ balls: [at(CUE_ID, line.cue[0], line.cue[1]), at(8, 1500, 635)] }, line);

  const snap = shootAs0(table, keys[0], shoot);

  assert.equal(snap.phase, "over");
  assert.deepEqual(snap.result, { winner: 1, reason: "foul8" });
  assert.deepEqual(snap.score, [0, 1]);
});

test("黑八：与母球同杆落袋 → 负（scratch8）", () => {
  const line = potLine([1500, 635], CORNER_TL);
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, line.cue[0], line.cue[1]), at(8, 1500, 635)], groups: ["solid", "stripe"] },
    { ...line, power: 100, tipY: 0.7 },
  );

  const snap = shootAs0(table, keys[0], shoot);

  assert.equal(snap.phase, "over");
  assert.deepEqual(snap.result, { winner: 1, reason: "scratch8" });
  assert.equal(snap.last!.foul, "scratch", "母球同落本身也算犯规，但胜负由 scratch8 说了算");
  assert.deepEqual(snap.score, [0, 1]);
});

test("一局打完后不能再出杆 / 摆位（409），tick 也不再暂停", () => {
  const line = potLine([1500, 635], CORNER_TL);
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, line.cue[0], line.cue[1]), at(8, 1500, 635)], groups: ["solid", "stripe"] },
    line,
  );
  const snap = shootAs0(table, keys[0], shoot);
  assert.equal(snap.phase, "over");

  assert.throws(
    () => table.act(B.node, shoot, { rev: snap.rev, key: keys[1] }, T0 + 10),
    (err: unknown) => errorOf(err).status === 409,
  );
  table.tick(T0 + 10 + 10 * 60_000);
  assert.equal(table.snapshot(T0 + 10 + 10 * 60_000).phase, "over", "打完的局不会因为没人轮询而暂停");
});

// ---------------------------------------------------------------- 回合

test("不是自己的回合不能出杆（409，带最新快照）", () => {
  const { table, keys, shoot } = setup(
    { balls: [at(CUE_ID, 600, 635), at(1, 2000, 635)], groups: ["solid", "stripe"], turn: 0 },
    { dirX: -1, dirY: 0, power: 30 },
  );
  const before = table.snapshot(T0);

  assert.throws(
    () => table.act(B.node, shoot, { rev: before.rev, key: keys[1] }, T0),
    (err: unknown) => errorOf(err).status === 409 && errorOf(err).snapshot?.rev === before.rev,
  );
  assert.deepEqual(table.snapshot(T0), before, "状态一个字节都不改");
});

test("摆白球：只有轮到自己、且在开球或自由球时才行", () => {
  const { table, keys } = setup(
    { balls: [at(CUE_ID, 600, 635), at(1, 2000, 635)], groups: ["solid", "stripe"], turn: 0 },
    { dirX: -1, dirY: 0, power: 30 },
  );
  const before = table.snapshot(T0);

  // 不是自己的回合。
  assert.throws(
    () => table.act(B.node, { kind: "place", x: 300, y: 300 }, { rev: before.rev, key: keys[1] }, T0),
    (err: unknown) => errorOf(err).status === 409,
  );
  // 自己的回合、但既不是开球也不是自由球。
  assert.throws(
    () => table.act(ME.node, { kind: "place", x: 300, y: 300 }, { rev: before.rev, key: keys[0] }, T0),
    (err: unknown) => errorOf(err).status === 400,
  );
  assert.deepEqual(table.snapshot(T0), before);
});

test("开球摆白球：只能在线后；自由球之后母球摆位范围变宽", () => {
  const { table, keys } = setup(
    { balls: [at(CUE_ID, 600, 635), at(1, 2000, 635)], breakPending: true },
    { dirX: -1, dirY: 0, power: 30 },
  );
  const rev = table.snapshot(T0).rev;

  assert.throws(
    () => table.act(ME.node, { kind: "place", x: 2000, y: 300 }, { rev, key: keys[0] }, T0),
    (err: unknown) => errorOf(err).status === 400,
    "开球摆位越不过开球线",
  );
  const snap = table.act(ME.node, { kind: "place", x: 300, y: 300 }, { rev, key: keys[0] }, T0);
  const cue = snap.balls.find((b) => b.id === CUE_ID)!;
  assert.deepEqual([cue.x, cue.y], [300, 300]);
});

// ---------------------------------------------------------------- 出台

test("目标球出台：放回置球点，不算犯规", () => {
  const balls = [at(CUE_ID, 300, 300), at(1, PHYS.FOOT_X, PHYS.TABLE_H / 2), at(2, 1200, 900)];
  const out = respotBalls(balls, [1]);
  const one = out.find((b) => b.id === 1)!;

  assert.equal(one.pocketed, false);
  assert.deepEqual([one.x, one.y], [PHYS.FOOT_X, PHYS.TABLE_H / 2], "置球点空着就直接放回去");
  // 其它球一颗不动。
  assert.deepEqual(
    out.filter((b) => b.id !== 1),
    balls.filter((b) => b.id !== 1),
  );
  // 不改传入的数组。
  assert.deepEqual(balls[1], at(1, PHYS.FOOT_X, PHYS.TABLE_H / 2));
});

test("目标球出台：置球点被占 → 挪到最近的合法位置；母球出台不在放回之列", () => {
  const balls = [
    at(CUE_ID, 300, 300),
    at(1, PHYS.FOOT_X, PHYS.TABLE_H / 2),
    at(2, PHYS.FOOT_X + 3 * R, PHYS.TABLE_H / 2),
  ];
  const out = respotBalls(balls, [2, CUE_ID]);
  const two = out.find((b) => b.id === 2)!;

  assert.equal(two.pocketed, false);
  assert.notDeepEqual([two.x, two.y], [PHYS.FOOT_X, PHYS.TABLE_H / 2], "置球点被 1 号占着");
  assert.ok(Math.abs(two.x - PHYS.FOOT_X) >= 2 * R, "不压 1 号球");
  // 母球不在放回名单里：原样留着（由自由球规则处理）。
  assert.deepEqual(
    out.find((b) => b.id === CUE_ID),
    balls[0],
  );
  assert.deepEqual(footSpot(), { x: PHYS.FOOT_X, y: PHYS.TABLE_H / 2 });
});
