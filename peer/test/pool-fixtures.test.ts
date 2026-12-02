import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeFrames, PoolTable, type Ball, type ShotReplay, type TableAction } from "../src/pool/table.ts";

/**
 * 基准杆（D503）：一杆的落定结果逐条录下来当回归。
 *
 * 这些数**不是**「真台球应该长这样」的证明 —— 完整刚体的参数还没有人用真台校过；
 * 它们锁的是「改了一行之后，原本会的那些杆还是不是原来那个结果」。
 * 所以出问题时要先看「是不是我想让它变成这样」，而不是直接刷新期望值。
 */

interface Fixture {
  name: string;
  balls: { id: number; x: number; y: number }[];
  shot: { angle: number; power: number; spin: { fwd: number; side: number } };
  expect: {
    cue: { x: number; y: number };
    potted: number[];
    firstHit: number | null;
  };
}

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "pool");
const files = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .sort();

test("基准杆至少要有一套够用的", () => {
  assert.ok(files.length >= 6, `基准杆太少（${files.length} 条）`);
});

for (const file of files) {
  const fixture = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as Fixture;
  test(`基准杆：${fixture.name}`, () => {
    const balls: Ball[] = fixture.balls.map((b) => ({ ...b, onTable: true }));
    const table = new PoolTable({ balls });
    const action: TableAction = { kind: "shoot", ...fixture.shot };
    const after = table.apply(action);
    const shot: ShotReplay = after.lastShot!;

    const cue = after.balls.find((b) => b.id === 0);
    if (cue) {
      assert.ok(
        Math.abs(cue.x - fixture.expect.cue.x) < 1 && Math.abs(cue.y - fixture.expect.cue.y) < 1,
        `白球停位跑掉了（现在 ${cue.x.toFixed(1)}, ${cue.y.toFixed(1)}；录下来的是 ${fixture.expect.cue.x}, ${fixture.expect.cue.y}）`,
      );
    }

    const potted = shot.events.flatMap((e) => (e.type === "pot" ? [e.ball] : [])).sort((a, b) => a - b);
    assert.deepEqual(
      potted,
      [...fixture.expect.potted].sort((a, b) => a - b),
      "进袋的球对不上",
    );

    const firstHit = shot.events.find((e) => e.type === "hit");
    const hitId = firstHit && firstHit.type === "hit" ? firstHit.b : null;
    assert.equal(hitId, fixture.expect.firstHit, "第一个碰到的球对不上");

    // 帧必须解得开，而且最后一帧就是快照里的球位
    const frames = decodeFrames(shot);
    const last = frames[frames.length - 1]!;
    for (const b of after.balls) {
      if (!b.onTable) continue;
      const at = last[b.id]!;
      assert.ok(Math.abs(at.x - b.x) < 0.2 && Math.abs(at.y - b.y) < 0.2, `${b.id} 号球最后一帧与快照对不上`);
    }
  });
}
