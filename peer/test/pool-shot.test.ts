import assert from "node:assert/strict";
import { test } from "node:test";
import { TABLE } from "../src/pool/geom.ts";
import { decodeFrames, PoolTable, type Ball } from "../src/pool/table.ts";

/**
 * 一杆里真正会发生的事：撞球、进袋、拉杆/跟杆、侧旋碰库。
 * 这些是**行为**（球最后在哪儿、事件流里先发生了什么），不是内部公式 ——
 * 换个积分器、改个参数默认值，这些断言依然该成立。
 */

function tableWith(balls: Ball[]): PoolTable {
  return new PoolTable({ balls });
}

const cue = (x: number, y: number): Ball => ({ id: 0, x, y, onTable: true });
const ball = (id: number, x: number, y: number): Ball => ({ id, x, y, onTable: true });

test("白球撞上一颗静止球：目标球沿心线走出去，事件流第一件事是这次接触", () => {
  const table = tableWith([cue(500, 635), ball(1, 1200, 635)]);
  const after = table.apply({ kind: "shoot", angle: 0, power: 0.5, spin: { fwd: 0, side: 0 } });

  const target = after.balls.find((b) => b.id === 1)!;
  assert.ok(target.x > 1300, `目标球该被打出去（x=${target.x.toFixed(0)}）`);
  assert.ok(Math.abs(target.y - 635) < 2, "正撞应该是沿心线，不该歪");

  const first = after.lastShot!.events.find((e) => e.type !== "stop")!;
  assert.equal(first.type, "hit");
  assert.ok(first.type === "hit" && first.a === 0 && first.b === 1, "第一下必须是白球撞 1 号球");
});

test("球心进袋口圆：这颗球离台，事件流里记下是哪个袋", () => {
  // 正对着上边中袋推：白球撞 1 号球，1 号球顺着同一个方向进 "tm"
  const table = tableWith([cue(TABLE.W / 2, 420), ball(1, TABLE.W / 2, 140)]);
  const after = table.apply({ kind: "shoot", angle: -Math.PI / 2, power: 0.4, spin: { fwd: 0, side: 0 } });

  const potted = after.balls.find((b) => b.id === 1)!;
  assert.equal(potted.onTable, false, "1 号球该进袋");

  const events = after.lastShot!.events.filter((e) => e.type !== "stop");
  const hitIndex = events.findIndex((e) => e.type === "hit");
  const potIndex = events.findIndex((e) => e.type === "pot" && e.ball === 1);
  assert.ok(hitIndex >= 0, "先得碰到它");
  assert.ok(potIndex > hitIndex, "进袋必须排在那次接触之后");

  const pot = events[potIndex]!;
  assert.equal(pot.type === "pot" && pot.pocket, "tm");
});

test("低杆（后旋）让白球撞完往回走，跟杆让它继续往前", () => {
  const shot = (fwd: number) => {
    const table = tableWith([cue(500, 635), ball(1, 1100, 635)]);
    const after = table.apply({ kind: "shoot", angle: 0, power: 0.55, spin: { fwd, side: 0 } });
    return after.balls.find((b) => b.id === 0)!.x;
  };

  const draw = shot(-1);
  const follow = shot(1);
  assert.ok(draw < 1100 - TABLE.R * 2, `低杆之后白球应该退回来（x=${draw.toFixed(0)}）`);
  assert.ok(follow > draw + 100, `跟杆应该比低杆往前得多（跟杆 ${follow.toFixed(0)} vs 低杆 ${draw.toFixed(0)}）`);
});

test("侧旋让白球从库上弹回来的方向偏掉，左右塞偏相反的两边", () => {
  // 正对着下库打，没塞的话应该原路返回；右塞应该带出一点 +x
  const bounce = (side: number) => {
    const table = tableWith([cue(1200, 900)]);
    const after = table.apply({ kind: "shoot", angle: Math.PI / 2, power: 0.4, spin: { fwd: 0, side } });
    const ballNow = after.balls.find((b) => b.id === 0)!;
    return ballNow.x - 1200;
  };

  const left = bounce(-1);
  const right = bounce(1);
  assert.ok(Math.abs(left) > 5 || Math.abs(right) > 5, "带塞的反弹应该不是原路返回");
  assert.ok(
    Math.sign(left) === -Math.sign(right),
    `左右塞该偏相反的两边（左 ${left.toFixed(1)} / 右 ${right.toFixed(1)}）`,
  );
  assert.ok(Math.sign(left) !== 0 || Math.sign(right) !== 0);
});

test("同一局面同一杆算两次，落定位置与事件流逐位一致", () => {
  const once = tableWith([cue(500, 635), ball(1, 1200, 635), ball(2, 1210, 700)]).apply({
    kind: "shoot",
    angle: 0.05,
    power: 0.7,
    spin: { fwd: -0.3, side: 0.4 },
  });
  const twice = tableWith([cue(500, 635), ball(1, 1200, 635), ball(2, 1210, 700)]).apply({
    kind: "shoot",
    angle: 0.05,
    power: 0.7,
    spin: { fwd: -0.3, side: 0.4 },
  });
  assert.deepEqual(once.balls, twice.balls);
  assert.deepEqual(once.lastShot!.events, twice.lastShot!.events);
  assert.deepEqual(decodeFrames(once.lastShot!), decodeFrames(twice.lastShot!));
});
