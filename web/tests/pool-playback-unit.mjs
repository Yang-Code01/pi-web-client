/**
 * 中八回放（`pool-playback.ts`）的单测：本地重算与权威快照的对齐、事件补音效、帧进度。
 *
 * `replayShot` 本身只是把 `simulateShot` 的参数接对，物理正确性在 `peer/test/pool-physics.test.ts`；
 * 这里钉住的是页面独有的三件事：对齐会不会把权威球位改掉、事件按 `step` 切分、进度与时长。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { PHYS, rackBalls, simulateShot } from "../../peer/src/game/pool/physics.ts";
import {
  DRIFT_TOLERANCE_MM,
  FRAME_MS,
  FRAME_STRIDE,
  alignToAuthority,
  durationMs,
  eventsBefore,
  playbackKey,
  progressOf,
  replayShot,
} from "../src/peer/pool/pool-playback.ts";

const SHOT = { dirX: 1, dirY: 0, power: 60, tipX: 0, tipY: 0 };

function shotRecord() {
  const balls0 = rackBalls(7);
  return { seq: 1, by: 0, balls0, ...SHOT };
}

test("replayShot：本地重算与权威终态逐位相同（同一份物理代码）", () => {
  const shot = shotRecord();
  const truth = simulateShot(shot.balls0, SHOT);
  const playback = replayShot(shot);

  assert.deepEqual(playback.final, truth.balls);
  assert.equal(playback.steps, truth.steps);
  assert.ok(playback.frames.length > 0, "应录到帧");
});

test("replayShot：帧数与步长对得上，且最后一帧就是终态", () => {
  const playback = replayShot(shotRecord());
  const last = playback.frames[playback.frames.length - 1];

  assert.equal(last.step, playback.steps);
  assert.ok(playback.frames.length <= Math.ceil(playback.steps / FRAME_STRIDE) + 1);
});

test("replayShot：帧里只带显示需要的字段（id/x/y/z/pocketed）", () => {
  const playback = replayShot(shotRecord());
  const ball = playback.frames[0].balls[0];

  assert.deepEqual(Object.keys(ball).sort(), ["id", "pocketed", "x", "y", "z"]);
});

test("alignToAuthority：偏差为零时原样返回权威球位", () => {
  const truth = simulateShot(rackBalls(7), SHOT).balls;
  const { balls, driftMm } = alignToAuthority(truth, truth);

  assert.equal(driftMm, 0);
  assert.deepEqual(balls, truth);
});

test("alignToAuthority：本地球位偏了 2mm → 对齐到权威，偏差如实报出来", () => {
  const truth = simulateShot(rackBalls(7), SHOT).balls;
  const local = truth.map((b) => ({ ...b, x: b.x + 2 }));
  const { balls, driftMm } = alignToAuthority(local, truth);

  assert.ok(Math.abs(driftMm - 2) < 1e-9, `偏差 ${driftMm}`);
  assert.ok(driftMm > DRIFT_TOLERANCE_MM, "2mm 超过容差，应当触发警告");
  assert.deepEqual(balls, truth, "返回的是权威球位");
});

test("alignToAuthority：落袋的球不参与比较（动画里已落袋、快照里也落袋）", () => {
  const truth = simulateShot(rackBalls(7), SHOT).balls;
  const local = truth.map((b) => (b.pocketed ? { ...b, x: b.x + 500 } : { ...b }));
  const { driftMm } = alignToAuthority(local, truth);

  assert.equal(driftMm, 0);
});

test("alignToAuthority：快照里少一颗球时保留本地那颗（不凭空删球）", () => {
  const truth = simulateShot(rackBalls(7), SHOT).balls;
  const local = truth.map((b) => ({ ...b }));
  const { balls } = alignToAuthority(local, truth.slice(1));

  assert.equal(balls.length, local.length);
});

test("eventsBefore：按 step 切出「这一帧之前已经发生」的事件", () => {
  const events = [
    { type: "hit", a: 0, b: 1, step: 30 },
    { type: "rail", ball: 0, step: 120 },
    { type: "pocket", ball: 3, pocket: 0, step: 400 },
  ];

  assert.equal(eventsBefore(events, 10).length, 0);
  assert.deepEqual(eventsBefore(events, 30), [events[0]]);
  assert.equal(eventsBefore(events, 399).length, 2);
  assert.equal(eventsBefore(events, 400).length, 3);
  assert.equal(eventsBefore(events, 9999).length, 3);
  assert.equal(eventsBefore([], 500).length, 0);
});

test("progressOf：首帧 0、末帧 1、单帧直接 1", () => {
  assert.equal(progressOf(0, 10), 0);
  assert.equal(progressOf(9, 10), 1);
  assert.equal(progressOf(0, 1), 1);
  assert.equal(progressOf(0, 0), 1);
  assert.equal(progressOf(-5, 10), 0);
  assert.equal(progressOf(99, 10), 1);
});

test("durationMs：帧数 × 帧时长，帧时长 = DT × 步长", () => {
  const playback = replayShot(shotRecord());

  assert.ok(Math.abs(FRAME_MS - PHYS.DT * FRAME_STRIDE * 1000) < 1e-9);
  assert.equal(durationMs(playback), playback.frames.length * FRAME_MS);
  assert.ok(durationMs(playback) > 0);
});

test("playbackKey：同一桌同一杆只播一次，换一杆就换键", () => {
  const base = { tableId: "1234", shot: { seq: 3 } };
  assert.equal(playbackKey(base), "1234:3");
  assert.equal(playbackKey({ tableId: "1234", shot: { seq: 4 } }), "1234:4");
  assert.equal(playbackKey({ tableId: "1234", shot: null }), null);
});
