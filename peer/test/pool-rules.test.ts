import test from "node:test";
import assert from "node:assert/strict";

import { CUE_ID, type PoolBall, type PoolEvent } from "../src/game/pool/physics.ts";
import { judgeShot, groupOf, remainingOf, type JudgeInput, type PoolGroup } from "../src/game/pool/rules.ts";

/**
 * 规则层的测试缝就是 `judgeShot`（纯函数：这一杆的物理结果进，判定出）。
 * 期望值全部来自规格 §3.3 的判定表与 §3.4 的花色口径，不从实现反推。
 */

/** 造一颗在台面上的球。 */
function ball(id: number, pocketed = false): PoolBall {
  return { id, x: 500, y: 500, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, spin: 0, pocketed };
}

/** 母球 + 指定的在台球号。 */
function table(...onTable: number[]): PoolBall[] {
  return [ball(CUE_ID), ...onTable.map((id) => ball(id))];
}

const hit = (other: number, step = 10): PoolEvent => ({ type: "hit", a: CUE_ID, b: other, step });
const pocket = (id: number, step = 100): PoolEvent => ({ type: "pocket", ball: id, pocket: 0, step });
const off = (id: number, step = 100): PoolEvent => ({ type: "off", ball: id, step });

function judge(over: Partial<JudgeInput> & Pick<JudgeInput, "events">): ReturnType<typeof judgeShot> {
  const ballsBefore = over.ballsBefore ?? table(1, 2, 9, 10);
  return judgeShot({
    seat: 0,
    isBreak: false,
    groupsOpen: false,
    groups: [null, null],
    ballsBefore,
    ...over,
  });
}

/** 判定表里的「这一杆谁打」：0 号座赢了就是 winner 0，输了就是 winner 1。 */
const WINNER = (v: ReturnType<typeof judgeShot>): number | null => v.winner;

// ---------------------------------------------------------------- 花色

test("groupOf：1–7 全色、9–15 花色，母球与黑八不属于任何花色", () => {
  assert.equal(groupOf(1), "solid");
  assert.equal(groupOf(7), "solid");
  assert.equal(groupOf(9), "stripe");
  assert.equal(groupOf(15), "stripe");
  assert.equal(groupOf(8), null);
  assert.equal(groupOf(CUE_ID), null);
});

test("remainingOf：数的是还在台面上的球，落袋的不算", () => {
  const balls = [ball(1), ball(2, true), ball(9), ball(8)];
  assert.equal(remainingOf(balls, "solid"), 1);
  assert.equal(remainingOf(balls, "stripe"), 1);
});

// ---------------------------------------------------------------- 进球与换手

test("进了自己的球，无犯规 → 继续打", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(1), pocket(1)] });
  assert.equal(v.foul, null);
  assert.equal(v.next, "same");
  assert.equal(v.freeBall, false);
  assert.deepEqual(v.potted, [1]);
});

test("进了自己的球，同时也进了对方的球，无犯规 → 继续打（对方球算送）", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(1), pocket(1), pocket(9)] });
  assert.equal(v.foul, null);
  assert.equal(v.next, "same");
  assert.deepEqual(v.potted, [1, 9]);
});

test("一颗没进 → 换手，不罚", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(1)] });
  assert.equal(v.foul, null);
  assert.equal(v.next, "other");
  assert.equal(v.freeBall, false);
});

test("只进了对方的球 → 换手，不罚", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(1), pocket(9)] });
  assert.equal(v.foul, null);
  assert.equal(v.next, "other");
  assert.equal(v.freeBall, false);
});

// ---------------------------------------------------------------- 三种犯规

test("白球落袋 → 犯规，对手得自由球", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(1), pocket(CUE_ID)] });
  assert.equal(v.foul, "scratch");
  assert.equal(v.next, "other");
  assert.equal(v.freeBall, true);
  assert.equal(v.winner, null);
});

test("白球跳出台面 → 同样按落袋犯规", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(1), off(CUE_ID)] });
  assert.equal(v.foul, "scratch");
  assert.equal(v.freeBall, true);
  assert.deepEqual(v.off, [CUE_ID]);
});

test("白球没碰到任何球 → 空杆犯规，对手得自由球", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [] });
  assert.equal(v.foul, "noHit");
  assert.equal(v.firstHit, null);
  assert.equal(v.freeBall, true);
});

test("第一下碰到对方的球 → 犯规，对手得自由球", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(9), pocket(9)] });
  assert.equal(v.foul, "wrongBall");
  assert.equal(v.firstHit, 9);
  assert.equal(v.next, "other");
  assert.equal(v.freeBall, true);
});

test("自己花色没清完时第一下碰到黑八 → 犯规", () => {
  const v = judge({
    groups: ["solid", "stripe"],
    ballsBefore: table(1, 2, 8, 9),
    events: [hit(8)],
  });
  assert.equal(v.foul, "wrongBall");
  assert.equal(v.freeBall, true);
});

test("花色未定（groupsOpen）时第一下碰到黑八 → 犯规（黑八不是任何人的球）", () => {
  const v = judge({
    groupsOpen: true,
    ballsBefore: table(1, 2, 8, 9),
    events: [hit(8)],
  });
  assert.equal(v.foul, "wrongBall");
});

test("花色未定（groupsOpen）时先碰任意非黑八的球 → 不犯规", () => {
  const v = judge({ groupsOpen: true, events: [hit(9)] });
  assert.equal(v.foul, null);
});

test("自己花色清完后，第一下碰黑八是合法的", () => {
  const v = judge({
    groups: ["solid", "stripe"],
    ballsBefore: [ball(CUE_ID), ball(8), ball(9)],
    events: [hit(8), pocket(8)],
  });
  assert.equal(v.foul, null);
  assert.equal(WINNER(v), 0);
});

test("犯规那一杆进了自己的球 → 仍然是犯规，换手加自由球", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(9), pocket(1)] });
  assert.equal(v.foul, "wrongBall");
  assert.equal(v.next, "other");
  assert.equal(v.freeBall, true);
});

test("先碰自己的球、之后母球才落袋 → 仍然是白球落袋犯规", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(1), pocket(1), pocket(CUE_ID)] });
  assert.equal(v.foul, "scratch");
  assert.equal(v.next, "other");
});

// ---------------------------------------------------------------- 黑八

test("花色已清完，黑八进袋，无犯规 → 击球方胜（black8）", () => {
  const v = judge({
    groups: ["solid", "stripe"],
    ballsBefore: [ball(CUE_ID), ball(8), ball(9)],
    events: [hit(8), pocket(8)],
  });
  assert.equal(v.next, "over");
  assert.equal(WINNER(v), 0);
  assert.equal(v.reason, "black8");
});

test("花色没清完、而且第一下碰的就是黑八，打进黑八 → 负（foul8：这一杆本身犯规）", () => {
  const v = judge({
    groups: ["solid", "stripe"],
    ballsBefore: table(1, 8, 9),
    events: [hit(8), pocket(8)],
  });
  assert.equal(v.next, "over");
  assert.equal(WINNER(v), 1);
  assert.equal(v.reason, "foul8");
});

test("花色没清完、第一下碰的是自己的球，同杆黑八进袋 → 负（early8）", () => {
  const v = judge({
    groups: ["solid", "stripe"],
    ballsBefore: table(1, 8, 9),
    events: [hit(1), pocket(8)],
  });
  assert.equal(v.next, "over");
  assert.equal(WINNER(v), 1);
  assert.equal(v.reason, "early8");
  assert.equal(v.foul, null, "这一杆本身没犯规");
});

test("黑八与母球同杆落袋 → 击球方负（scratch8），即使花色已清完", () => {
  const v = judge({
    groups: ["solid", "stripe"],
    ballsBefore: [ball(CUE_ID), ball(8), ball(9)],
    events: [hit(8), pocket(8), pocket(CUE_ID)],
  });
  assert.equal(v.next, "over");
  assert.equal(WINNER(v), 1);
  assert.equal(v.reason, "scratch8");
});

test("犯规那一杆打进黑八 → 击球方负（foul8）", () => {
  const v = judge({
    groups: ["solid", "stripe"],
    ballsBefore: [ball(CUE_ID), ball(1), ball(8), ball(9)],
    events: [hit(9), pocket(8)],
  });
  assert.equal(v.next, "over");
  assert.equal(WINNER(v), 1);
  assert.equal(v.reason, "foul8");
});

test("花色未定（groupsOpen）时打进黑八 → 击球方负（foul8：第一下碰黑八就是犯规）", () => {
  const v = judge({
    groupsOpen: true,
    ballsBefore: table(1, 8, 9),
    events: [hit(8), pocket(8)],
  });
  assert.equal(v.next, "over");
  assert.equal(WINNER(v), 1);
  assert.equal(v.reason, "foul8");
});

test("花色未定（groupsOpen）时先碰别的球、黑八被带进袋 → 负（early8：谁的球都还没清）", () => {
  const v = judge({
    groupsOpen: true,
    ballsBefore: table(1, 8, 9),
    events: [hit(1), pocket(8)],
  });
  assert.equal(v.next, "over");
  assert.equal(WINNER(v), 1);
  assert.equal(v.reason, "early8");
});

test("开球那一杆打进黑八 → 重摆重开，不判胜负", () => {
  const v = judge({
    isBreak: true,
    groupsOpen: true,
    ballsBefore: table(1, 8, 9),
    events: [hit(1), pocket(8)],
  });
  assert.equal(v.next, "rerack");
  assert.equal(v.winner, null);
  assert.equal(v.reason, null);
  assert.equal(v.group, null, "重摆了就不定花色");
});

// ---------------------------------------------------------------- 开球

test("开球不判犯规：开球空杆", () => {
  const v = judge({ isBreak: true, groupsOpen: true, events: [] });
  assert.equal(v.foul, null);
  assert.equal(v.next, "other");
  assert.equal(v.freeBall, false);
});

test("开球不判犯规：开球母球落袋", () => {
  const v = judge({ isBreak: true, groupsOpen: true, events: [hit(1), pocket(CUE_ID)] });
  assert.equal(v.foul, null);
  assert.equal(v.freeBall, false);
});

test("开球第一颗进球定花色：单颗 → 击球方拿这一色，继续打", () => {
  const v = judge({ isBreak: true, groupsOpen: true, events: [hit(1), pocket(9)] });
  assert.equal(v.group, "stripe");
  assert.equal(v.next, "same");
});

test("开球一杆进多颗同一色 → 定这一色，继续打", () => {
  const v = judge({ isBreak: true, groupsOpen: true, events: [hit(1), pocket(9), pocket(11)] });
  assert.equal(v.group, "stripe");
  assert.equal(v.next, "same");
});

test("开球两色同进 → 取先进袋的那颗", () => {
  const v = judge({ isBreak: true, groupsOpen: true, events: [hit(1), pocket(3), pocket(12)] });
  assert.equal(v.group, "solid");
  const other = judge({ isBreak: true, groupsOpen: true, events: [hit(1), pocket(12), pocket(3)] });
  assert.equal(other.group, "stripe");
});

test("花色未定、这一杆没进球 → 不定花色，换手", () => {
  const v = judge({ groupsOpen: true, events: [hit(1)] });
  assert.equal(v.group, null);
  assert.equal(v.next, "other");
});

test("花色未定、这一杆犯规 → 不定花色", () => {
  const v = judge({ groupsOpen: true, ballsBefore: table(1, 8), events: [hit(8), pocket(1)] });
  assert.equal(v.group, null);
  assert.equal(v.foul, "wrongBall");
});

// ---------------------------------------------------------------- 出台

test("目标球跳出台面 → 记在 off 里，不算犯规", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(1), off(1)] });
  assert.equal(v.foul, null);
  assert.deepEqual(v.off, [1]);
  assert.deepEqual(v.potted, [], "出台的球不算进袋");
});

test("母球出台的那一杆，目标球也出台 → 仍然只算母球犯规", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(1), off(1), off(CUE_ID)] });
  assert.equal(v.foul, "scratch");
  assert.deepEqual(v.off, [1, CUE_ID]);
});

// ---------------------------------------------------------------- 事件顺序

test("firstHit 取的是母球参与的第一下碰撞，不是别的球互撞", () => {
  const events: PoolEvent[] = [
    { type: "hit", a: 1, b: 2, step: 5 },
    { type: "hit", a: CUE_ID, b: 9, step: 8 },
    { type: "hit", a: CUE_ID, b: 1, step: 40 },
  ];
  const v = judge({ groups: ["solid", "stripe"], events });
  assert.equal(v.firstHit, 9);
});

test("落袋顺序按事件先后，不按球号", () => {
  const v = judge({ groups: ["solid", "stripe"], events: [hit(1), pocket(9, 300), pocket(2, 100)] });
  assert.deepEqual(v.potted, [9, 2]);
});

test("清没清完看的是这一杆之前的球位：这一杆才把自己最后一颗打进、同杆又进了黑八 → 仍然负", () => {
  const v = judge({
    groups: ["solid", "stripe"],
    ballsBefore: [ball(CUE_ID), ball(1), ball(8), ball(9)],
    events: [hit(1), pocket(1), pocket(8)],
  });
  assert.equal(v.next, "over");
  assert.equal(WINNER(v), 1, "出杆时自己花色还没清完，黑八不能进");
  assert.equal(v.reason, "early8");
});

test("不传 groups（两座都没定）时按未定花色处理", () => {
  const v = judge({ groupsOpen: false, groups: [null, null], events: [hit(1), pocket(1)] });
  assert.equal(v.foul, null);
  assert.equal(v.group, "solid");
});

test("judgeShot 不改传入的球位与事件", () => {
  const before = table(1, 8);
  const events = [hit(1), pocket(1)];
  const snapshotBefore = JSON.stringify({ before, events });
  judge({ groups: ["solid", "stripe"], ballsBefore: before, events });
  assert.equal(JSON.stringify({ before, events }), snapshotBefore);
});

test("PoolGroup 只有两种取值", () => {
  const all: PoolGroup[] = ["solid", "stripe"];
  assert.equal(all.length, 2);
});
