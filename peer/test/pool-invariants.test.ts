import assert from "node:assert/strict";
import { test } from "node:test";
import { TABLE } from "../src/pool/geom.ts";
import { decodeFrames, PoolTable, standardRack } from "../src/pool/table.ts";

/**
 * 不变量（D503）：完整刚体只能证明「一直成立的那几条」，不能证明「这一杆一定进」。
 * 这几条是任何参数组合下都必须成立的 —— 调参调坏了，先看它们红没红。
 */

const SHOTS = [
  { angle: 0, power: 0.85, spin: { fwd: 0, side: 0 } },
  { angle: 0.4, power: 0.5, spin: { fwd: -0.5, side: 0.6 } },
  { angle: Math.PI, power: 0.4, spin: { fwd: 0.7, side: -0.3 } },
];

for (const shot of SHOTS) {
  test(`不变量：开球角度 ${shot.angle.toFixed(2)} / 力度 ${shot.power}`, () => {
    const table = new PoolTable({ balls: standardRack() });
    const after = table.apply({ kind: "shoot", ...shot });
    const frames = decodeFrames(after.lastShot!);

    // 1. 一定会停：帧不超过 20 秒的量
    assert.ok(after.lastShot!.durMs > 0 && after.lastShot!.durMs <= 20_000);

    for (const frame of frames) {
      const live = frame
        .map((p, id) => ({ id, p }))
        .filter((x): x is { id: number; p: { x: number; y: number } } => x.p !== null);

      // 2. 没有一颗球跑出台面
      for (const { id, p } of live) {
        assert.ok(p.x >= TABLE.R - 1 && p.x <= TABLE.W - TABLE.R + 1, `${id} 号球出台（x=${p.x.toFixed(1)}）`);
        assert.ok(p.y >= TABLE.R - 1 && p.y <= TABLE.H - TABLE.R + 1, `${id} 号球出台（y=${p.y.toFixed(1)}）`);
      }

      // 3. 两颗球不会叠在一起（30 fps 采样下留一点余量）
      for (let i = 0; i < live.length; i++) {
        for (let j = i + 1; j < live.length; j++) {
          const a = live[i]!.p;
          const b = live[j]!.p;
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          assert.ok(d > TABLE.R * 2 - 2, `${live[i]!.id} 与 ${live[j]!.id} 号球叠在一起了（${d.toFixed(1)}mm）`);
        }
      }
    }
  });
}
