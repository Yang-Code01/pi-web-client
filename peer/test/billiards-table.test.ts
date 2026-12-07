import test from "node:test";
import assert from "node:assert/strict";

const { BilliardsTable, BILLIARDS_TABLE } = await import("../src/game/billiards/table.ts");

test("开台：白球在开球点、15 颗目标球摆成三角，袋口坐标按 CBSA 九尺", () => {
  const table = new BilliardsTable();
  const snap = table.snapshot();
  assert.equal(snap.balls.length, 16);
  assert.equal(snap.phase, "aim");
  assert.equal(snap.shot, 0);
  const cue = snap.balls.find((b) => b.number === 0);
  assert.deepEqual({ x: cue?.x, y: cue?.y, z: cue?.z }, { x: -635, y: 0, z: 0 });
  const one = snap.balls.find((b) => b.number === 1);
  assert.equal(one?.x, 635);
  assert.equal(one?.y, 0);
  assert.equal(BILLIARDS_TABLE.ballRadius, 28.575);
});

test("击球：力气 / 旋转 / 杆头抬起都被夹回合法范围", () => {
  const table = new BilliardsTable();
  table.aim({ angle: 1.2, power: 5, spinX: 9, spinY: -9, elevation: 90 });
  const aim = table.snapshot().aim;
  assert.equal(aim.angle, 1.2);
  assert.equal(aim.power, 1);
  assert.equal(aim.spinX, 1);
  assert.equal(aim.spinY, -1);
  assert.equal(aim.elevation, 60);
});

test("开球：球都动起来，最多滚 6 秒后全部停下、回到瞄准、杆数 +1", () => {
  const table = new BilliardsTable();
  const before = table.snapshot();
  table.aim({ angle: 0, power: 0.9 });
  table.shoot();
  const rolling = table.snapshot();
  assert.equal(rolling.phase, "rolling");
  assert.equal(rolling.shot, 1);
  assert.ok(rolling.rev > before.rev);
  table.advance(0.1);
  const moved = table.snapshot();
  assert.ok(moved.balls.some((b) => b.x !== before.balls.find((o) => o.number === b.number)?.x));

  for (let i = 0; i < 12; i++) table.advance(1);
  const done = table.snapshot();
  assert.equal(done.phase, "aim");
  assert.equal(done.shot, 1);
  for (const b of done.balls) {
    assert.equal(b.z, 0, `球 ${b.number} 的 z 没有落回台面`);
    assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y));
    assert.ok(Math.abs(b.x) <= BILLIARDS_TABLE.length / 2);
    assert.ok(Math.abs(b.y) <= BILLIARDS_TABLE.width / 2);
  }
  assert.ok(done.result);
  assert.equal(done.remaining, 15 - done.result.potted.length);
});

test("白球落袋：判犯规，对手拿自由球，摆好白球能接着打", () => {
  const table = new BilliardsTable();
  table.aim({ angle: (-3 * Math.PI) / 4, power: 1 });
  table.shoot();
  for (let i = 0; i < 8; i++) table.advance(1);
  const snap = table.snapshot();
  assert.equal(snap.phase, "placing");
  assert.equal(snap.result?.cuePotted, true);
  assert.equal(snap.result?.foul, "cue-potted");
  const cue = snap.balls.find((b) => b.number === 0);
  assert.equal(cue?.potted, true, "等对手摆球，白球先离台");
  assert.equal(table.place(-635, 0), true);
  const placed = table.snapshot();
  assert.equal(placed.phase, "aim");
  assert.equal(placed.turn, 1);
  const again = placed.balls.find((b) => b.number === 0);
  assert.deepEqual({ x: again?.x, y: again?.y, potted: again?.potted }, { x: -635, y: 0, potted: false });
  table.shoot();
  assert.equal(table.snapshot().phase, "rolling");
});

test("重摆：杆数归零、球回原位、上一杆结果清掉", () => {
  const table = new BilliardsTable();
  table.shoot();
  for (let i = 0; i < 8; i++) table.advance(1);
  const rev = table.snapshot().rev;
  table.reset();
  const snap = table.snapshot();
  assert.equal(snap.shot, 0);
  assert.equal(snap.phase, "aim");
  assert.equal(snap.result, null);
  assert.ok(snap.rev > rev);
  const one = snap.balls.find((b) => b.number === 1);
  assert.deepEqual({ x: one?.x, y: one?.y }, { x: 635, y: 0 });
});
