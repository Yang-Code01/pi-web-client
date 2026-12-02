import assert from "node:assert/strict";
import test from "node:test";
import { BilliardRoom, RoomError } from "../src/billiard/room.ts";

const TOKEN = "0123456789abcdef";

function room(practice = false, shots = 8): BilliardRoom {
  const r = new BilliardRoom("1234", TOKEN, { nodeId: "host-1", nickname: "甲", lastSeen: 0 }, practice, shots);
  if (!practice) r.join("guest-1", "乙");
  return r;
}

test("开球：满力打向球阵，有球入袋、记 1 分、换手给对手", () => {
  const r = room();
  r.shoot("host-1", 1, -1, 0.02);
  const snap = r.snapshot("host");
  assert.ok(snap.balls.some((b) => b.sunk) || snap.scores.host >= 1, "开球至少要碰到球");
  assert.equal(snap.used.host, 1);
  assert.equal(snap.turn, "guest");
  assert.notEqual(snap.shot, null);
  assert.ok((snap.shot?.frames.length ?? 0) > 10);
});

test("轨迹只下发一次：since >= shotSeq 时不再带 frames", () => {
  const r = room();
  r.shoot("host-1", 0.8, -1, 0.1);
  const first = r.snapshot("guest", 0);
  assert.ok(first.shot);
  const again = r.snapshot("guest", first.shot!.seq);
  assert.equal(again.shot, null);
});

test("没轮到的人出杆被拒（409）", () => {
  const r = room();
  r.shoot("host-1", 0.4, -1, 0);
  assert.throws(
    () => r.shoot("host-1", 0.4, -1, 0),
    (err: unknown) => err instanceof RoomError && err.status === 409,
  );
});

test("不在桌上的人出杆被拒（403）", () => {
  const r = room();
  assert.throws(
    () => r.shoot("stranger", 0.5, 1, 0),
    (err: unknown) => err instanceof RoomError && err.status === 403,
  );
});

test("单人练习：不换手、不计杆数、可以一直打", () => {
  const r = room(true, 3);
  for (let i = 0; i < 5; i += 1) r.shoot("host-1", 0.35, -1, 0.2 * (i - 2));
  const snap = r.snapshot("host");
  assert.equal(snap.turn, "host");
  assert.equal(snap.used.host, 5, "练习桌不扣杆数，只记打了几杆");
  assert.equal(snap.phase, "playing");
});

test("杆数用完就判胜负（先结束的人多者胜）", () => {
  const r = room(false, 1);
  r.shoot("host-1", 0.5, -1, 0);
  r.shoot("guest-1", 0.5, 1, 0);
  const snap = r.snapshot("host");
  assert.equal(snap.phase, "finished");
  assert.ok(snap.result);
  assert.equal(snap.result!.win, snap.scores.host === snap.scores.guest ? "draw" : snap.scores.host > snap.scores.guest ? "host" : "guest");
});

test("对手加入后房才能开局；同一个人再来只刷心跳", () => {
  const r = new BilliardRoom("5678", TOKEN, { nodeId: "host-1", nickname: "甲", lastSeen: 0 }, false);
  assert.equal(r.snapshot("host").phase, "waiting");
  r.join("guest-1", "乙");
  const snap = r.snapshot("guest");
  assert.equal(snap.phase, "playing");
  assert.equal(snap.seat, "guest");
  r.join("guest-1", "乙（改名）");
  assert.equal(r.snapshot("guest").guestName, "乙（改名）");
  assert.throws(() => r.join("someone-else", "丙"), (err: unknown) => err instanceof RoomError && err.status === 409);
});

test("练习桌不接受别人加入", () => {
  const r = room(true);
  assert.throws(() => r.join("guest-1", "乙"), (err: unknown) => err instanceof RoomError && err.status === 409);
});

test("重开：比分与杆数清零、桌号不变", () => {
  const r = room();
  r.shoot("host-1", 1, -1, 0);
  r.restart();
  const snap = r.snapshot("host");
  assert.equal(snap.scores.host, 0);
  assert.equal(snap.used.host, 0);
  assert.equal(snap.tableId, "1234");
  assert.equal(snap.shot, null);
  assert.equal(snap.turn, "host");
});
