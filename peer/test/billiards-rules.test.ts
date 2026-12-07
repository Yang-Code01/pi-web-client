import test from "node:test";
import assert from "node:assert/strict";

const { BilliardsTable, BILLIARDS_POCKETS } = await import("../src/game/billiards/table.ts");
const { judgeShot } = await import("../src/game/billiards/rules.ts");
type Table = InstanceType<typeof BilliardsTable>;
type Snapshot = ReturnType<Table["snapshot"]>;

/** 出杆并一直推进到停下来（最多 200 秒，正常一杆几秒）。 */
function play(table: Table, aim: { angle: number; power: number }): Snapshot {
  table.aim(aim);
  assert.equal(table.shoot(), true, "这一杆应该出得去");
  let snap = table.snapshot();
  for (let i = 0; i < 400 && snap.phase === "rolling"; i++) snap = table.advance(0.5);
  assert.notEqual(snap.phase, "rolling", "一杆 200 秒还没停");
  return snap;
}

const ball = (snap: Snapshot, number: number) => snap.balls.find((b) => b.number === number);

test("开球：满力正对 1 号球，四颗以上碰库，不是犯规，开球权转给下一杆", () => {
  const table = new BilliardsTable();
  const snap = play(table, { angle: 0, power: 1 });
  assert.equal(snap.result?.foul, null);
  assert.equal(snap.breakShot, false);
  assert.equal(snap.open, true, "开球进的球不定组，台面仍然开放");
  assert.notEqual(snap.phase, "over");
});

test("开球：没碰到 1 号球是犯规，对手拿自由球", () => {
  const table = new BilliardsTable();
  const snap = play(table, { angle: Math.PI / 2, power: 0.3 });
  assert.equal(snap.result?.foul, "no-contact");
  assert.equal(snap.turn, 1);
  assert.equal(snap.phase, "placing");
});

test("开球：先碰到的不是 1 号球是 break-first 犯规", () => {
  const table = new BilliardsTable({
    breakShot: true,
    balls: [
      { number: 0, x: 0, y: 0 },
      { number: 1, x: -800, y: 0 },
      { number: 9, x: 300, y: 0 },
      { number: 8, x: 600, y: 400 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.5 });
  assert.equal(snap.result?.foul, "break-first");
  assert.equal(snap.turn, 1);
  assert.equal(snap.phase, "placing");
});

test("开球：碰到 1 号球但没球落袋、碰库不足四颗是犯规", () => {
  const table = new BilliardsTable({
    breakShot: true,
    balls: [
      { number: 0, x: 0, y: 0 },
      { number: 1, x: 200, y: 0 },
      { number: 9, x: 400, y: 600 },
      { number: 8, x: 600, y: -600 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.15 });
  assert.equal(snap.result?.foul, "break-cushion");
  assert.equal(snap.turn, 1);
  assert.equal(snap.phase, "placing");
});

test("开球进袋：不犯规、继续打、台面仍然开放", () => {
  const table = new BilliardsTable({
    breakShot: true,
    balls: [
      { number: 0, x: 700, y: -600 },
      { number: 1, x: 1000, y: -600 },
      { number: 9, x: 0, y: 400 },
      { number: 8, x: -700, y: 400 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.1 });
  assert.deepEqual(snap.result?.potted, [1]);
  assert.equal(snap.result?.foul, null);
  assert.equal(snap.turn, 0);
  assert.equal(snap.open, true);
});

test("台面开放：第一颗合法落袋给自己的组定组，对手拿另一组，继续打", () => {
  const table = new BilliardsTable({
    balls: [
      { number: 0, x: 700, y: -600 },
      { number: 1, x: 1000, y: -600 },
      { number: 9, x: 0, y: 400 },
      { number: 8, x: -700, y: 400 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.1 });
  assert.deepEqual(snap.result?.potted, [1]);
  assert.equal(snap.open, false);
  assert.equal(snap.seats[0].group, "solid");
  assert.equal(snap.seats[1].group, "stripe");
  assert.equal(snap.seats[0].remaining, 0);
  assert.equal(snap.turn, 0, "进了自己的球就继续打");
});

test("没进球换人：碰到自己的球、有球碰库、没落袋，换对手且不罚", () => {
  const table = new BilliardsTable({
    groups: ["solid", "stripe"],
    balls: [
      { number: 0, x: 0, y: 0 },
      { number: 1, x: 200, y: 0 },
      { number: 9, x: 900, y: 500 },
      { number: 8, x: -900, y: 500 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.13 });
  assert.equal(snap.result?.foul, null);
  assert.deepEqual(snap.result?.potted, []);
  assert.equal(snap.turn, 1);
  assert.equal(snap.phase, "aim");
});

test("白球落袋：犯规、换人、对手自由球；摆白球位置上球 / 出台都拒绝", () => {
  const table = new BilliardsTable({
    balls: [
      { number: 0, x: 1100, y: -606 },
      { number: 8, x: 0, y: 400 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.3 });
  assert.equal(snap.result?.foul, "cue-potted");
  assert.equal(snap.turn, 1);
  assert.equal(snap.phase, "placing");
  assert.equal(table.shotBlocker(), "place-cue");
  assert.equal(table.shoot(), false);

  assert.equal(table.place(1000, 700), false, "出台的位置不能摆");
  assert.equal(table.place(0, 600), false, "压着 8 号球的位置不能摆");
  assert.equal(table.place(0, 0), true);
  const placed = table.snapshot();
  assert.equal(placed.phase, "aim");
  assert.equal(placed.clock, 60);
  assert.deepEqual({ x: ball(placed, 0)?.x, y: ball(placed, 0)?.y }, { x: 0, y: 0 });
});

test("空杆：白球什么都没碰到，判犯规并给对手自由球", () => {
  const table = new BilliardsTable({
    balls: [
      { number: 0, x: 0, y: 0 },
      { number: 8, x: 800, y: 400 },
    ],
  });
  const snap = play(table, { angle: Math.PI / 2, power: 0.02 });
  assert.equal(snap.result?.foul, "no-contact");
  assert.equal(snap.turn, 1);
  assert.equal(snap.phase, "placing");
});

test("先碰错球：该打全色先碰到花色，判犯规", () => {
  const table = new BilliardsTable({
    groups: ["solid", "stripe"],
    balls: [
      { number: 0, x: 0, y: 0 },
      { number: 9, x: 200, y: 0 },
      { number: 1, x: 0, y: 400 },
      { number: 8, x: -600, y: -400 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.2 });
  assert.equal(snap.result?.foul, "wrong-ball");
  assert.equal(snap.turn, 1);
  assert.equal(snap.phase, "placing");
});

test("碰球后没有球碰库：力道太小、只是撞了一下，判犯规", () => {
  const table = new BilliardsTable({
    groups: ["solid", "stripe"],
    balls: [
      { number: 0, x: 0, y: 0 },
      { number: 1, x: 200, y: 0 },
      { number: 9, x: 900, y: 500 },
      { number: 8, x: -900, y: 500 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.09 });
  assert.equal(snap.result?.foul, "no-cushion");
  assert.equal(snap.turn, 1);
  assert.equal(snap.phase, "placing");
});

test("白球跳出台面：判 cue-off-table 犯规，对手自由球", () => {
  const verdict = judgeShot({
    shooter: 0,
    breakShot: false,
    openTable: false,
    group: "solid",
    onEight: false,
    calledPocket: null,
    potted: [],
    cuePotted: false,
    cueOffTable: true,
    offTable: [],
    firstHit: 1,
    cushionAfterContact: true,
    cushionBalls: [1],
  });
  assert.equal(verdict.kind, "shot");
  if (verdict.kind !== "shot") return;
  assert.equal(verdict.foul, "cue-off-table");
  assert.equal(verdict.next, 1);
  assert.equal(verdict.ballInHand, true);
  assert.equal(verdict.continue, false);
});

test("目标球出台：判犯规，出台的球重摆回脚点，不算进袋", () => {
  const table = new BilliardsTable({
    groups: ["solid", "stripe"],
    balls: [
      { number: 0, x: 0, y: 0 },
      { number: 1, x: 1200, y: 0, z: 100, vx: 3000 },
      { number: 2, x: 100, y: 0 },
      { number: 8, x: -900, y: 500 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.06 });
  assert.equal(snap.result?.foul, "object-off-table");
  assert.equal(snap.turn, 1);
  assert.equal(snap.phase, "placing");
  const one = ball(snap, 1);
  assert.equal(one?.potted, false);
  assert.deepEqual({ x: one?.x, y: one?.y }, { x: 635, y: 0 });
  assert.equal(snap.remaining, 3);
});

test("8 号提前落袋：自己的组没清完就进 8 号，本局判负", () => {
  const table = new BilliardsTable({
    groups: ["solid", "stripe"],
    balls: [
      { number: 0, x: 0, y: 0 },
      { number: 1, x: 200, y: 0 },
      { number: 8, x: 1200, y: -635, vx: 3000 },
      { number: 9, x: 400, y: 600 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.06 });
  assert.equal(snap.phase, "over");
  assert.equal(snap.winner, 1);
  assert.equal(snap.reason, "eight-early");
  assert.deepEqual(
    snap.seats.map((s) => s.score),
    [0, 1],
  );
  assert.equal(table.shotBlocker(), "over");
});

test("8 号指袋：不指袋不能出杆，指对了袋口清台算胜", () => {
  const table = new BilliardsTable({
    groups: ["solid", "stripe"],
    balls: [
      { number: 0, x: 700, y: -600 },
      { number: 9, x: 0, y: 400 },
      { number: 8, x: 1000, y: -600 },
    ],
  });
  const before = table.snapshot();
  assert.equal(before.seats[0].onEight, true);
  assert.equal(before.blocked, "call-pocket");
  assert.equal(table.shotBlocker(), "call-pocket");
  assert.equal(table.shoot(), false, "没指袋不许出杆");
  assert.equal(table.call(9), false, "没有这个袋口");

  assert.equal(table.call(1), true);
  const snap = play(table, { angle: 0, power: 0.1 });
  assert.equal(snap.phase, "over");
  assert.equal(snap.winner, 0);
  assert.equal(snap.reason, "eight-called");
  assert.deepEqual(
    snap.seats.map((s) => s.score),
    [1, 0],
  );
  assert.equal(snap.matchOver, false);
});

test("8 号进非指袋：指了 0 号袋却进 1 号袋，本局判负", () => {
  const table = new BilliardsTable({
    groups: ["solid", "stripe"],
    balls: [
      { number: 0, x: 700, y: -600 },
      { number: 9, x: 0, y: 400 },
      { number: 8, x: 1000, y: -600 },
    ],
  });
  assert.equal(table.call(0), true);
  const snap = play(table, { angle: 0, power: 0.1 });
  assert.equal(snap.phase, "over");
  assert.equal(snap.winner, 1);
  assert.equal(snap.reason, "eight-wrong-pocket");
});

test("8 号与白球同落：本局判负", () => {
  const table = new BilliardsTable({
    groups: ["solid", "stripe"],
    balls: [
      { number: 0, x: 900, y: -635 },
      { number: 9, x: 0, y: 400 },
      { number: 8, x: 1200, y: -635, vx: 3000 },
    ],
  });
  assert.equal(table.call(1), true);
  const snap = play(table, { angle: 0, power: 1 });
  assert.equal(snap.result?.cuePotted, true);
  assert.equal(snap.phase, "over");
  assert.equal(snap.winner, 1);
  assert.equal(snap.reason, "eight-cue-same");
});

test("犯规同时进 8 号：空杆但 8 号落袋，本局判负", () => {
  const table = new BilliardsTable({
    groups: ["solid", "stripe"],
    balls: [
      { number: 0, x: 0, y: 0 },
      { number: 1, x: -700, y: -400 },
      { number: 9, x: 0, y: 400 },
      { number: 8, x: 1200, y: -635, vx: 3000 },
    ],
  });
  const snap = play(table, { angle: Math.PI, power: 0.02 });
  assert.equal(snap.phase, "over");
  assert.equal(snap.winner, 1);
  assert.equal(snap.reason, "eight-with-foul");
});

test("8 号出台：本局判负", () => {
  const table = new BilliardsTable({
    groups: ["solid", "stripe"],
    balls: [
      { number: 0, x: 0, y: 0 },
      { number: 1, x: -700, y: -400 },
      { number: 9, x: 0, y: 400 },
      { number: 8, x: 1200, y: 300, z: 100, vx: 3000 },
    ],
  });
  const snap = play(table, { angle: Math.PI, power: 0.02 });
  assert.equal(snap.phase, "over");
  assert.equal(snap.winner, 1);
  assert.equal(snap.reason, "eight-off-table");
});

test("开球进 8 号：按 SPEC 默认判开球方胜（CBSA）", () => {
  const table = new BilliardsTable({
    breakShot: true,
    balls: [
      { number: 0, x: 0, y: 0 },
      { number: 1, x: 200, y: 0 },
      { number: 8, x: 1200, y: -635, vx: 3000 },
      { number: 9, x: 400, y: 600 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.2 });
  assert.equal(snap.phase, "over");
  assert.equal(snap.winner, 0);
  assert.equal(snap.reason, "eight-break");
});

test("开球进 8 号且白球同落：判对手胜", () => {
  const table = new BilliardsTable({
    breakShot: true,
    balls: [
      { number: 0, x: 1100, y: -606 },
      { number: 1, x: 100, y: 0 },
      { number: 8, x: 1200, y: 635, vx: 3000 },
      { number: 9, x: -400, y: 600 },
    ],
  });
  const snap = play(table, { angle: 0, power: 0.3 });
  assert.equal(snap.result?.cuePotted, true);
  assert.equal(snap.phase, "over");
  assert.equal(snap.winner, 1);
  assert.equal(snap.reason, "eight-break-cue");
});

test("抢 2：第二局胜出整场结束，再来一场比分归零", () => {
  const table = new BilliardsTable({
    score: [1, 0],
    groups: ["solid", "stripe"],
    balls: [
      { number: 0, x: 700, y: -600 },
      { number: 9, x: 0, y: 400 },
      { number: 8, x: 1000, y: -600 },
    ],
  });
  assert.equal(table.call(1), true);
  const snap = play(table, { angle: 0, power: 0.1 });
  assert.deepEqual(
    snap.seats.map((s) => s.score),
    [2, 0],
  );
  assert.equal(snap.matchOver, true);

  assert.equal(table.next(), true);
  const next = table.snapshot();
  assert.deepEqual(
    next.seats.map((s) => s.score),
    [0, 0],
  );
  assert.equal(next.matchOver, false);
  assert.equal(next.rack, 1);
  assert.equal(next.breakShot, true);
  assert.equal(next.turn, 0);
});

test("下一局：上一局赢的人开球", () => {
  const table = new BilliardsTable({
    score: [0, 0],
    groups: ["solid", "stripe"],
    turn: 1,
    balls: [
      { number: 0, x: 700, y: -600 },
      { number: 1, x: 0, y: 400 },
      { number: 8, x: 1000, y: -600 },
    ],
  });
  assert.equal(table.call(1), true);
  const snap = play(table, { angle: 0, power: 0.1 });
  assert.equal(snap.winner, 1);
  assert.equal(table.next(), true);
  const next = table.snapshot();
  assert.equal(next.rack, 2);
  assert.equal(next.turn, 1);
  assert.equal(next.breakShot, true);
  assert.equal(next.balls.filter((b) => !b.potted).length, 16);
});

test("每杆 60 秒：到点自动按 12% 力度轻推，这一杆照规则判", () => {
  const table = new BilliardsTable();
  table.aim({ angle: 0, power: 1 });
  table.advance(61);
  const shot = table.snapshot();
  assert.equal(shot.shot, 1, "超时也要出一杆");
  assert.equal(shot.aim.power, 1, "超时那杆用的是 12% 力度，不改玩家原来的瞄准");

  let snap = shot;
  for (let i = 0; i < 400 && snap.phase === "rolling"; i++) snap = table.advance(0.5);
  assert.equal(snap.result?.foul, "break-cushion");
  assert.equal(snap.turn, 1);
});

test("自由球超时：自动把白球摆到合法位置，球钟重开", () => {
  const table = new BilliardsTable({
    balls: [
      { number: 0, x: 1100, y: -606 },
      { number: 8, x: 0, y: 400 },
    ],
  });
  play(table, { angle: 0, power: 0.3 });
  assert.equal(table.snapshot().phase, "placing");
  table.advance(61);
  const snap = table.snapshot();
  assert.equal(snap.phase, "aim");
  const cue = ball(snap, 0);
  assert.equal(cue?.potted, false);
  assert.ok(cue && Math.abs(cue.x) <= 1270 && Math.abs(cue.y) <= 635);
  assert.ok(snap.clock > 55 && snap.clock <= 60, "摆完球球钟重开");
});

test("袋口坐标：6 个袋口，角袋比中袋小", () => {
  assert.equal(BILLIARDS_POCKETS.length, 6);
  assert.equal(BILLIARDS_POCKETS[0].r, 58);
  assert.equal(BILLIARDS_POCKETS[4].r, 60);
});
