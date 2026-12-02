import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFrames, PoolTable, TABLE } from "../src/pool/table.ts";

/**
 * 缝：`PoolTable` 的公开面（快照 + 出杆 + 帧解码）。这一份只管「一杆」——
 * 座位、判罚、手中球都还没长上来时，这里也必须已经说得清「这一杆把球摆到了哪儿、发生了什么」。
 */

test("标准开局的台面上有 16 颗球，白球在开球线后，其余静止在置球点一侧", () => {
  const table = new PoolTable();
  const snap = table.snapshot();

  assert.equal(snap.balls.length, 16);
  assert.deepEqual(
    snap.balls.map((b) => b.id).sort((a, b) => a - b),
    Array.from({ length: 16 }, (_, i) => i),
  );
  const cue = snap.balls.find((b) => b.id === 0)!;
  assert.ok(cue.onTable);
  assert.ok(cue.x > TABLE.R && cue.x < 635, "白球要落在开球线后");
  assert.equal(snap.lastShot, null);

  // 三角框的顶角压在置球点上，8 号球在第三排正中（中线上，比置球点靠后）
  const apex = snap.balls.filter((b) => b.id !== 0).sort((a, b) => a.x - b.x)[0]!;
  assert.ok(Math.abs(apex.x - 1905) < 1, "三角框顶角在置球点上");
  const eight = snap.balls.find((b) => b.id === 8)!;
  assert.ok(Math.abs(eight.y - TABLE.H / 2) < 1, "8 号球在中线上");
  assert.ok(eight.x > 1980 && eight.x < 2040, `8 号球在第三排（x=${eight.x}）`);
});

test("出一杆：白球动起来、所有球始终在台面内、录到帧、而且一定会停", () => {
  const table = new PoolTable();
  const before = table.snapshot();
  const after = table.apply({ kind: "shoot", angle: 0, power: 0.6, spin: { fwd: 0, side: 0 } });

  const cueStart = before.balls.find((b) => b.id === 0)!;
  const cue = after.balls.find((b) => b.id === 0)!;
  assert.ok(cue.x > cueStart.x + 100, "白球应该往前跑了一截");

  const shot = after.lastShot!;
  assert.ok(shot, "出杆之后要有回放数据");
  assert.equal(shot.fps, 30);
  assert.ok(shot.durMs > 200 && shot.durMs <= 20_000, `一次出杆不该是 0 秒也不该超过 20 秒（${shot.durMs}ms）`);
  assert.equal(shot.rev, before.rev, "回放记的是这一杆执行前的版本");
  assert.equal(after.rev, before.rev + 1, "一杆只推进一版");

  const frames = decodeFrames(
    shot,
    after.balls.map((b) => b.id),
  );
  assert.ok(frames.length >= 2, "帧不能是空的");

  for (const frame of frames) {
    for (const b of after.balls) {
      const at = frame[b.id];
      if (!at) continue; // 这一帧里它已经离台
      assert.ok(at.x >= TABLE.R - 0.5 && at.x <= TABLE.W - TABLE.R + 0.5, `${b.id} 号球在帧里跑出台面（x=${at.x}）`);
      assert.ok(at.y >= TABLE.R - 0.5 && at.y <= TABLE.H - TABLE.R + 0.5, `${b.id} 号球在帧里跑出台面（y=${at.y}）`);
    }
  }

  // 「停了」这件事要能从帧上看出来：最后两帧球位完全一致
  assert.deepEqual(frames[frames.length - 1], frames[frames.length - 2], "最后两帧球位应该一样");
});
