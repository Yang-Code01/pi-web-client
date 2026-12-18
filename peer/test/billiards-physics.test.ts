import test from "node:test";
import assert from "node:assert/strict";
import { PHYSICS, rackBalls, simulateShot, ball, type ShotParams } from "../src/billiards/physics.ts";

const R = PHYSICS.R;
function shot(over: Partial<ShotParams> = {}): ShotParams {
  return { aim: 0, power: 0.5, spinX: 0, spinY: 0, elevation: 0, ...over };
}

test("固定步长物理可重复：同输入同结果", () => {
  const balls = rackBalls(12345);
  const p = shot({ aim: 0, power: 0.95 });
  const a = simulateShot(balls, p);
  const b = simulateShot(balls, p);
  assert.deepEqual(a.finalBalls, b.finalBalls);
  assert.deepEqual(a.pots, b.pots);
  assert.equal(a.firstHit, b.firstHit);
  assert.ok(a.duration > 0 && a.duration < 30);
});

test("直线定杆：母球碰目标球后把动量传出去，球最终停稳", () => {
  const balls = [ball(0, -0.4, 0), ball(1, 0, 0)];
  const res = simulateShot(balls, shot({ power: 0.45, spinY: 0 }));
  assert.equal(res.firstHit, 1);
  const cue = res.finalBalls.find((b) => b.num === 0)!;
  const target = res.finalBalls.find((b) => b.num === 1)!;
  assert.ok(target.x > 0.05, "目标球应当被推向前");
  assert.ok(cue.x < target.x);
  assert.ok(Math.abs(cue.vx) < 0.01 && Math.abs(target.vx) < 0.01);
});

test("高杆跟进、低杆回缩：同一杆法中心点的母球终位不同", () => {
  const balls = [ball(0, -0.4, 0), ball(1, 0, 0)];
  const hi = simulateShot(balls, shot({ power: 0.5, spinY: 0.7 }));
  const mid = simulateShot(balls, shot({ power: 0.5, spinY: 0 }));
  const lo = simulateShot(balls, shot({ power: 0.5, spinY: -0.7 }));
  const cx = (r: typeof hi) => r.finalBalls.find((b) => b.num === 0)!.x;
  assert.equal(hi.firstHit, 1);
  assert.equal(lo.firstHit, 1);
  assert.ok(cx(hi) > cx(mid));
  assert.ok(cx(lo) < cx(mid));
});

test("左右塞改变母球撞库后的反弹方向", () => {
  const balls = [ball(0, 0.3, -0.2)];
  // 朝 +z 打，斜向撞长库后弹回
  const base = { aim: Math.PI / 2, power: 0.5, elevation: 0 };
  const left = simulateShot(balls, { ...shot(base), spinX: -0.6 });
  const right = simulateShot(balls, { ...shot(base), spinX: 0.6 });
  const lx = left.finalBalls[0]!.x;
  const rx = right.finalBalls[0]!.x;
  assert.ok(Math.abs(lx - rx) > 0.01, "侧塞至少要让终位差出一截");
});

test("抬杆跳球：母球离地越过台面，再落回停稳", () => {
  const balls = [ball(0, -0.5, 0)];
  const res = simulateShot(balls, shot({ power: 0.85, elevation: 30 }));
  const maxY = Math.max(...res.trajectory[0]!.frames.map((f) => f[2]));
  assert.ok(maxY > R + 0.005, `最大高度 ${maxY}`);

  const cue = res.finalBalls.find((b) => b.num === 0)!;
  assert.ok(!cue.pocketed);
});

test("抬杆加侧塞产生弧线：有无侧塞的横向终位不同", () => {
  const balls = [ball(0, -0.5, 0)];
  const straight = simulateShot(balls, shot({ power: 0.6, elevation: 20 }));
  const curve = simulateShot(balls, shot({ power: 0.6, elevation: 20, spinX: 0.7 }));
  const zs = straight.finalBalls[0]!.z;
  const zc = curve.finalBalls[0]!.z;
  assert.ok(Math.abs(zc - zs) > 0.01, `弧线横向位移差 ${zc - zs}`);
});

test("中路碰库不落袋；袋口圆形判定能正常吃球", () => {
  const middle = simulateShot([ball(0, -0.4, 0)], shot({ aim: Math.PI / 2, power: 0.4 }));
  assert.ok(!middle.finalBalls[0]!.pocketed, "长库中段不该算进袋");
  assert.ok(Math.abs(middle.finalBalls[0]!.z) <= PHYSICS.Z_MAX + 1e-6);
  assert.ok(middle.events.some((e) => e.kind === "rail"));

  const cornerAngle = Math.atan2(PHYSICS.HALF_W, PHYSICS.HALF_L + 1.0);
  const corner = simulateShot([ball(0, -1.0, 0)], shot({ aim: cornerAngle, power: 0.55 }));
  assert.ok(corner.pots.includes(0), "朝角袋打进的球应当落袋");
});

test("开球不穿库不穿球，球间不重叠", () => {
  const balls = rackBalls(7);
  const res = simulateShot(balls, shot({ aim: 0, power: 1 }));
  const alive = res.finalBalls.filter((b) => !b.pocketed);
  for (const b of alive) {
    assert.ok(Math.abs(b.x) <= PHYSICS.HALF_L + 0.01, `x=${b.x}`);
    assert.ok(Math.abs(b.z) <= PHYSICS.HALF_W + 0.01, `z=${b.z}`);
    assert.ok(b.y >= R - 0.002);
  }
  for (let i = 0; i < alive.length; i++) {
    for (let j = i + 1; j < alive.length; j++) {
      const a = alive[i]!;
      const b = alive[j]!;
      const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      assert.ok(d >= 2 * R - 0.002, `球 ${a.num} 与 ${b.num} 重叠：${d}`);
    }
  }
  assert.ok(res.duration < 25);
});
