import test from "node:test";
import assert from "node:assert/strict";
import { BilliardsTable } from "../src/billiards/table.ts";
import type { BallState, ShotOutcome } from "../src/billiards/physics.ts";

const NOW = 1_700_000_000_000;

function makeTable(mode: "match" | "practice" = "match", seed = "seed-1"): BilliardsTable {
  const t = new BilliardsTable({
    mode,
    players: [
      { nodeId: "p0", nickname: "甲" },
      { nodeId: "p1", nickname: "乙" },
    ],
    first: 0,
    clock: () => NOW,
  });
  t.startRound(seed);
  return t;
}

/** 按当前球位构造一杆结果：给哪些球落袋、首碰、白球状态。 */
function outcome(
  t: BilliardsTable,
  o: {
    pots?: number[];
    firstHit?: number | null;
    cuePotted?: boolean;
    cueOffTable?: boolean;
    move?: Record<number, { x: number; z: number }>;
  },
): ShotOutcome {
  const current = t.snapshot().balls;
  const pots = o.pots ?? [];
  const finalBalls: BallState[] = current.map((b) => {
    const moved = o.move?.[b.num];
    const pocketed = b.pocketed || pots.includes(b.num) || (b.num === 0 && Boolean(o.cuePotted));
    return {
      ...b,
      x: moved?.x ?? b.x,
      z: moved?.z ?? b.z,
      vx: 0,
      vy: 0,
      vz: 0,
      wx: 0,
      wy: 0,
      wz: 0,
      pocketed,
    };
  });
  return {
    firstHit: o.firstHit === undefined ? { firstPot: pots[0], ball: 1 }.ball : o.firstHit,
    pots,
    cuePotted: Boolean(o.cuePotted),
    cueOffTable: Boolean(o.cueOffTable),
    finalBalls,
    trajectory: [],
    events: [],
    duration: 1,
  };
}

function pottedTo(t: BilliardsTable, nums: number[]): void {
  for (const num of nums) {
    const b = t.snapshot().balls.find((x) => x.num === num)!;
    t.placeBall(num, b.x, b.z, true);
  }
}

test("开球定花色：第一颗合法进袋决定我的花色，进多颗取先进袋", () => {
  const t = makeTable();
  const snap = t.applyOutcome(0, outcome(t, { pots: [3, 10], firstHit: 1 }));
  assert.equal(snap.groups[0], "solid");
  assert.equal(snap.groups[1], "stripe");
  assert.equal(snap.turn, 0, "进了自己的球继续打");
  assert.ok(snap.potted.includes(3) && snap.potted.includes(10));
});

test("进对方球不犯规，只看自己有没有进自己的球决定是否继续", () => {
  const t = makeTable();
  t.applyOutcome(0, outcome(t, { pots: [2], firstHit: 1 }));
  // 0 号是全色，1 号是花色
  const next = t.applyOutcome(0, outcome(t, { pots: [10], firstHit: 2 }));
  assert.equal(next.lastShot?.foul, null);
  assert.equal(next.lastShot?.foul, null);
  assert.equal(next.turn, 1, "只进了对方的球，换手");
  assert.equal(next.ballInHand, false);
});

test("三种犯规都给对手自由球：没碰球、先碰错球、白球落袋", () => {
  const noHit = makeTable();
  // 开球不判犯规：先打完开球（没进球 → 换手），再用乙的回合测试没碰球
  noHit.applyOutcome(0, outcome(noHit, { firstHit: null, pots: [] }));
  let s = noHit.applyOutcome(1, outcome(noHit, { firstHit: null, pots: [] }));
  assert.equal(s.lastShot?.foul, "noHit");
  assert.equal(s.turn, 0);
  assert.equal(s.ballInHand, true);

  const wrong = makeTable();
  wrong.applyOutcome(0, outcome(wrong, { pots: [2], firstHit: 1 }));
  wrong.applyOutcome(0, outcome(wrong, { firstHit: 1, pots: [] }));
  s = wrong.applyOutcome(1, outcome(wrong, { firstHit: 3, pots: [] }));
  assert.equal(s.lastShot?.foul, "wrongHit");
  assert.equal(s.turn, 0);
  assert.equal(s.ballInHand, true);

  const cue = makeTable();
  cue.applyOutcome(0, outcome(cue, { pots: [2], firstHit: 1 }));
  s = cue.applyOutcome(0, outcome(cue, { firstHit: 2, cuePotted: true }));
  assert.equal(s.lastShot?.foul, "cuePotted");
  assert.equal(s.turn, 1);
  assert.equal(s.ballInHand, true);
  assert.equal(s.balls.find((b) => b.num === 0)!.pocketed, false);
});

test("开球不判犯规：没碰球/白球落袋只换手，不给自由球", () => {
  const t = makeTable();
  let s = t.applyOutcome(0, outcome(t, { firstHit: null, pots: [] }));
  assert.equal(s.lastShot?.foul, null);
  assert.equal(s.turn, 1);
  assert.equal(s.ballInHand, false);

  const t2 = makeTable();
  s = t2.applyOutcome(0, outcome(t2, { firstHit: 1, cuePotted: true }));
  assert.equal(s.lastShot?.foul, null);
  assert.equal(s.turn, 1);
  assert.equal(s.ballInHand, false);
  assert.equal(s.balls.find((b) => b.num === 0)!.pocketed, false);
});

test("黑八四条：开球进黑八重摆重开", () => {
  const t = makeTable();
  t.applyOutcome(0, outcome(t, { pots: [8], firstHit: 1 }));
  const snap = t.applyOutcome(0, outcome(t, { pots: [8], firstHit: 1 }));
  assert.equal(snap.phase, "aiming");
  assert.equal(snap.winner, null);
  assert.equal(snap.potted.length, 0);
  assert.equal(snap.roundId, t.snapshot().roundId);
});

test("黑八四条：清完自己组打进黑八胜；未清组打进黑八负", () => {
  const win = makeTable();
  win.applyOutcome(0, outcome(win, { pots: [2], firstHit: 1 }));
  pottedTo(win, [1, 3, 4, 5, 6, 7]);
  const w = win.applyOutcome(0, outcome(win, { pots: [8], firstHit: 8 }));
  assert.equal(w.winner, 0);
  assert.equal(w.winReason, "black8");
  assert.equal(w.phase, "ended");
  assert.equal(w.score[0], 1);

  const early = makeTable();
  early.applyOutcome(0, outcome(early, { pots: [2], firstHit: 1 }));
  const l = early.applyOutcome(0, outcome(early, { pots: [8], firstHit: 8 }));
  assert.equal(l.winner, 1);
  assert.equal(l.winReason, "black8");
});

test("黑八四条：犯规杆进黑八负；黑白同杆落袋负", () => {
  const foul = makeTable();
  foul.applyOutcome(0, outcome(foul, { pots: [2], firstHit: 1 }));
  pottedTo(foul, [1, 3, 4, 5, 6, 7]);
  const s1 = foul.applyOutcome(0, outcome(foul, { pots: [8], firstHit: 8, cuePotted: true }));
  assert.equal(s1.winner, 1);

  const both = makeTable();
  both.applyOutcome(0, outcome(both, { pots: [2], firstHit: 1 }));
  pottedTo(both, [1, 3, 4, 5, 6, 7]);
  const s2 = both.applyOutcome(0, outcome(both, { pots: [8], firstHit: 8, cuePotted: true }));
  assert.equal(s2.winner, 1);
});

test("自由球摆位：合法位置可摆、出界/重叠/袋口被拒；别人不能摆也不能出杆", () => {
  const t = makeTable();
  t.applyOutcome(0, outcome(t, { pots: [2], firstHit: 1 }));
  t.applyOutcome(0, outcome(t, { firstHit: null, pots: [] }));
  const s = t.snapshot();
  assert.equal(s.ballInHand, true);
  assert.equal(s.turn, 1);
  assert.throws(() => t.placeCue(0, 0, 0), /不是你的回合|自由球/);
  assert.throws(() => t.placeCue(1, 5, 0), /出界|位置/);
  assert.throws(() => t.placeCue(1, 0, PHYSICS_HALF_W), /位置|出界/);
  const target = s.balls.find((b) => b.num === 1)!;
  assert.throws(() => t.placeCue(1, target.x, target.z), /重叠/);
  const ok = t.placeCue(1, -0.3, 0.1);
  assert.equal(ok.balls.find((b) => b.num === 0)!.x, -0.3);
  assert.throws(() => t.submitShot(0, { aim: 0, power: 0.5, spinX: 0, spinY: 0, elevation: 0 }), /回合/);
});

test("练习台：任意摆球、清台、重摆，不计战绩", () => {
  const t = makeTable("practice");
  const s0 = t.snapshot();
  assert.equal(s0.mode, "practice");
  t.placeBall(9, 0.2, 0.1);
  assert.equal(t.snapshot().balls.find((b) => b.num === 9)!.x, 0.2);
  const cleared = t.clearTable();
  assert.equal(cleared.balls.filter((b) => b.num !== 0 && !b.pocketed).length, 0);
  const racked = t.rack();
  assert.equal(racked.balls.filter((b) => !b.pocketed).length, 16);
  assert.equal(racked.winner, null);
});

test("练习台：打进黑八不结束、不计分、不判胜，白球落袋自动复位继续练", () => {
  const t = makeTable("practice");
  const s = t.applyOutcome(0, outcome(t, { pots: [8], firstHit: 8 }));
  assert.equal(s.phase, "aiming");
  assert.equal(s.winner, null);
  assert.equal(s.winReason, null);
  assert.deepEqual(s.score, [0, 0]);
  assert.deepEqual(s.groups, [null, null]);
  assert.ok(s.potted.includes(8));
  const s2 = t.applyOutcome(0, outcome(t, { pots: [0], firstHit: 1, cuePotted: true }));
  assert.equal(s2.phase, "aiming");
  assert.equal(s2.ballInHand, false);
  assert.equal(s2.balls.find((b) => b.num === 0)!.pocketed, false);
  assert.deepEqual(s2.score, [0, 0]);
});

test("超时按未进球换手、认输对手胜；再来一局轮换先手", () => {
  const t = makeTable();
  const s = t.timeout(0);
  assert.equal(s.turn, 1);
  assert.equal(s.lastShot?.foul, null);
  assert.equal(s.ballInHand, false);

  const r = t.resign(1);
  assert.equal(r.winner, 0);
  assert.equal(r.winReason, "resign");
  assert.equal(r.phase, "ended");

  const next = t.startRound("seed-2", { first: 1, roundId: "r2" });
  assert.equal(next.first, 1);
  assert.equal(next.turn, 1);
  assert.equal(next.roundId, "r2");
  assert.equal(next.winner, null);
  assert.equal(next.roundId, "r2");
});

test("非法击球参数被拒", () => {
  const t = makeTable();
  assert.throws(() => t.submitShot(0, { aim: 0, power: 2, spinX: 0, spinY: 0, elevation: 0 }), /参数|力度/);
  assert.throws(() => t.submitShot(0, { aim: 0, power: 0.5, spinX: 0, spinY: 0, elevation: 61 }), /参数|杆角/);
  assert.throws(() => t.submitShot(1, { aim: 0, power: 0.5, spinX: 0, spinY: 0, elevation: 0 }), /回合/);
});

test("一局真实物理击球：开球能走完整流程并留下轨迹", () => {
  const t = makeTable();
  const res = t.strike(0, { aim: 0, power: 0.9, spinX: 0, spinY: 0, elevation: 0 });
  assert.ok(res.trajectory.length > 0);
  assert.ok(res.events.length > 0);
  const s = t.snapshot();
  assert.ok(["aiming", "ended"].includes(s.phase));
  assert.equal(s.rev > 1, true);
});

// 从 physics 模块拿常量，避免在规则测试里重复常量定义
import { PHYSICS } from "../src/billiards/physics.ts";
const PHYSICS_HALF_W = PHYSICS.HALF_W;
