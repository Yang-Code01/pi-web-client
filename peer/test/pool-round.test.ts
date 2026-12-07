import test from "node:test";
import assert from "node:assert/strict";
import { PoolTable, PoolTableError, SHOT_MS, OFFLINE_MS } from "../src/game/pool/table.ts";
import { PHRASES } from "../src/game/pool/pool-types.ts";
import { rackBalls } from "../src/game/pool/physics.ts";

/** 开桌并让两座都坐上、各点一次准备（进入 aiming）。 */
function playing(rackSeed = 7) {
  const table = new PoolTable({
    tableId: "1234",
    token: "0123456789abcdef",
    host: "node-host",
    hostNickname: "房主",
    rackSeed,
  });
  const keys = [table.join("node-host", "房主", 1_000), table.join("node-guest", "乙", 1_000)];
  table.act("node-host", { kind: "ready" }, { key: keys[0] }, 1_000);
  table.act("node-guest", { kind: "ready" }, { key: keys[1] }, 1_000);
  return { table, keys };
}

function errorOf(err: unknown): { status?: number; message?: string } {
  return typeof err === "object" && err !== null ? (err as { status?: number; message?: string }) : {};
}

function shootBy(table: PoolTable, node: string, key: string, now: number) {
  return table.act(node, { kind: "shoot", dirX: 1, dirY: 0, power: 15, tipX: 0, tipY: 0 }, { key }, now);
}

/** 模拟页面那 500ms 轮询：除了 `except` 以外的座位都还在心跳。 */
function keepAlive(table: PoolTable, now: number, except?: string): void {
  for (const node of ["node-host", "node-guest"]) if (node !== except) table.heartbeat(node, now);
}

// ---------------------------------------------------------------- 计时

test("计时：每杆从轮到谁开始算 120 秒，超时自动让杆且不额外判罚", () => {
  const { table } = playing();
  const t0 = 1_000;
  assert.equal(table.snapshot(t0).deadline, t0 + SHOT_MS);
  const before = table.snapshot(t0);
  // 页面一直在轮询（500ms 一次），所以到点时两座都还在线。
  keepAlive(table, t0 + SHOT_MS);
  table.tick(t0 + SHOT_MS);
  const after = table.snapshot(t0 + SHOT_MS);
  assert.equal(after.turn, 1, "超时换手");
  assert.equal(after.last, before.last, "超时不算一杆，没有判定");
  assert.equal(after.freeBall, false, "超时不让对手得自由球");
  assert.equal(after.deadline, t0 + SHOT_MS + SHOT_MS, "换手后重新计时");
  assert.equal(after.result, null);
});

test("计时：滚动期间不计时 —— 出杆那一刻才起新一轮的表", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  // 拖到快超时才出杆：这一杆算完，新一轮从出杆时刻起算，不从旧截止时刻起算。
  const shotAt = t0 + SHOT_MS - 1;
  const after = shootBy(table, "node-host", keys[0], shotAt);
  assert.equal(after.deadline, shotAt + SHOT_MS);
});

// ---------------------------------------------------------------- 暂停 / 恢复 / 判负

test("暂停：一方 60 秒无心跳 → 暂停，不计时、谁都不能出杆", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  // 房主一直在轮询，只有客人掉线。
  keepAlive(table, t0 + OFFLINE_MS + 1, "node-guest");
  table.tick(t0 + OFFLINE_MS + 1);
  const snap = table.snapshot(t0 + OFFLINE_MS + 1);
  assert.equal(snap.phase, "paused");
  assert.equal(snap.pausedFor, "node-guest");
  assert.equal(snap.deadline, null, "暂停期间不计时");
  assert.equal(snap.result, null);
  assert.throws(
    () => shootBy(table, "node-host", keys[0], t0 + OFFLINE_MS + 2),
    (err) => {
      assert.equal(errorOf(err).status, 409);
      return true;
    },
  );
});

test("恢复：掉线那方心跳回来 → 回到 aiming 并重新计时", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  keepAlive(table, t0 + OFFLINE_MS + 1, "node-guest");
  table.tick(t0 + OFFLINE_MS + 1);
  const back = t0 + OFFLINE_MS + 5_000;
  keepAlive(table, back);
  table.heartbeat("node-guest", back);
  const snap = table.snapshot(back);
  assert.equal(snap.phase, "aiming");
  assert.equal(snap.pausedFor, null);
  assert.equal(snap.result, null);
  // 回来之后又能出杆。
  assert.equal(shootBy(table, "node-host", keys[0], back).phase, "aiming");
});

test("判负：暂停超过 60 秒还没回来 → 掉线那方判负（reason = offline）", () => {
  const { table } = playing();
  const t0 = 1_000;
  const pausedAt = t0 + OFFLINE_MS + 1;
  keepAlive(table, pausedAt, "node-guest");
  table.tick(pausedAt);
  assert.equal(table.snapshot(pausedAt).phase, "paused");
  const gone = pausedAt + OFFLINE_MS + 1;
  keepAlive(table, gone, "node-guest");
  table.tick(gone);
  const snap = table.snapshot(gone);
  assert.equal(snap.phase, "over");
  assert.deepEqual(snap.result, { winner: 0, reason: "offline" });
  assert.deepEqual(snap.score, [1, 0]);
  assert.equal(snap.deadline, null);
  assert.equal(snap.pausedFor, null);
});

test("判负：还没到「暂停满 60 秒」时不判负，只是一直暂停着", () => {
  const { table } = playing();
  const t0 = 1_000;
  const pausedAt = t0 + OFFLINE_MS + 1;
  keepAlive(table, pausedAt, "node-guest");
  table.tick(pausedAt);
  keepAlive(table, pausedAt + OFFLINE_MS - 1, "node-guest");
  table.tick(pausedAt + OFFLINE_MS - 1);
  const snap = table.snapshot(pausedAt + OFFLINE_MS - 1);
  assert.equal(snap.phase, "paused");
  assert.equal(snap.result, null);
});

// ---------------------------------------------------------------- 认输 / 离开

test("认输：判本局负（reason = forfeit），比分记给对手，之后不能再出杆", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  const snap = table.act("node-guest", { kind: "forfeit" }, { key: keys[1] }, t0);
  assert.equal(snap.phase, "over");
  assert.deepEqual(snap.result, { winner: 0, reason: "forfeit" });
  assert.deepEqual(snap.score, [1, 0]);
  assert.equal(snap.deadline, null);
  assert.throws(
    () => shootBy(table, "node-host", keys[0], t0 + 1),
    (err) => {
      assert.equal(errorOf(err).status, 409);
      return true;
    },
  );
});

test("认输：没开打（waiting / ready）时不能认输 —— 还没有「这一局」", () => {
  const table = new PoolTable({
    tableId: "1234",
    token: "0123456789abcdef",
    host: "node-host",
    hostNickname: "房主",
    rackSeed: 7,
  });
  const key = table.join("node-host", "房主", 1_000);
  assert.throws(
    () => table.act("node-host", { kind: "forfeit" }, { key }, 1_000),
    (err) => {
      assert.equal(errorOf(err).status, 409);
      return true;
    },
  );
  assert.equal(table.snapshot(1_000).result, null);
});

test("客人离开：打到一半走人 = 判负（reason = forfeit）；房主那座留着", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  const snap = table.act("node-guest", { kind: "leave" }, { key: keys[1] }, t0);
  assert.equal(snap.phase, "over");
  assert.deepEqual(snap.result, { winner: 0, reason: "forfeit" });
  assert.deepEqual(snap.score, [1, 0]);
  assert.equal(snap.seats[1]?.nodeId, "node-guest", "座位留着：这一局的结果要有人认");
});

test("客人离开：还没开打就走 = 只是空出座位，不判负、不记分", () => {
  const table = new PoolTable({
    tableId: "1234",
    token: "0123456789abcdef",
    host: "node-host",
    hostNickname: "房主",
    rackSeed: 7,
  });
  table.join("node-host", "房主", 1_000);
  const guestKey = table.join("node-guest", "乙", 1_000);
  const snap = table.act("node-guest", { kind: "leave" }, { key: guestKey }, 1_000);
  assert.equal(snap.phase, "waiting");
  assert.equal(snap.result, null);
  assert.deepEqual(snap.score, [0, 0]);
  assert.equal(snap.seats[1]?.nodeId, "");
});

test("房主离开 / 关桌：桌散、不结算、不记分", () => {
  const { table, keys } = playing();
  const snap = table.act("node-host", { kind: "leave" }, { key: keys[0] }, 1_000);
  assert.equal(snap.phase, "closed");
  assert.equal(snap.result, null);
  assert.deepEqual(snap.score, [0, 0]);
  assert.equal(snap.deadline, null);
  assert.throws(
    () => table.join("node-other", "丙", 1_000),
    (err) => {
      assert.equal(errorOf(err).status, 410);
      return true;
    },
  );
});

// ---------------------------------------------------------------- 再战

test("再战：一方发起要等对方确认，对方确认后才开新一局", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  table.act("node-guest", { kind: "forfeit" }, { key: keys[1] }, t0);
  const asked = table.act("node-guest", { kind: "rematch" }, { key: keys[1] }, t0);
  assert.equal(asked.phase, "over", "只有一方发起：还没开");
  assert.equal(asked.rematch, 1, "记下是谁发起的");
  assert.equal(asked.round, 0);
  const started = table.act("node-host", { kind: "rematch" }, { key: keys[0] }, t0 + 1);
  assert.equal(started.phase, "aiming");
  assert.equal(started.round, 1);
  assert.equal(started.rematch, null);
  assert.equal(started.result, null);
  assert.equal(started.shot, null);
  assert.equal(started.last, null);
  assert.deepEqual(started.potted, []);
  assert.deepEqual(started.groups, [null, null]);
  assert.equal(started.freeBall, false);
  assert.equal(started.deadline, t0 + 1 + SHOT_MS);
});

test("再战：同一方重复点不会自己开起来；没打完时不能发起", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  assert.throws(
    () => table.act("node-host", { kind: "rematch" }, { key: keys[0] }, t0),
    (err) => {
      assert.equal(errorOf(err).status, 409);
      return true;
    },
  );
  table.act("node-guest", { kind: "forfeit" }, { key: keys[1] }, t0);
  table.act("node-guest", { kind: "rematch" }, { key: keys[1] }, t0);
  const again = table.act("node-guest", { kind: "rematch" }, { key: keys[1] }, t0 + 1);
  assert.equal(again.phase, "over");
  assert.equal(again.round, 0);
});

test("再战：先手逐局轮换 —— 第一局房主开球，第二局轮到客人", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  assert.equal(table.snapshot(t0).breaker, 0);
  assert.equal(table.snapshot(t0).turn, 0);
  table.act("node-guest", { kind: "forfeit" }, { key: keys[1] }, t0);
  table.act("node-guest", { kind: "rematch" }, { key: keys[1] }, t0);
  const next = table.act("node-host", { kind: "rematch" }, { key: keys[0] }, t0 + 1);
  assert.equal(next.breaker, 1);
  assert.equal(next.turn, 1);
  assert.deepEqual(next.balls, rackBalls(7 + 1), "新一局重新摆球（种子带上局数）");
  assert.deepEqual(next.score, [1, 0], "比分跨局累计");
});

test("再战：第三局先手又换回房主", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  table.act("node-guest", { kind: "forfeit" }, { key: keys[1] }, t0);
  table.act("node-guest", { kind: "rematch" }, { key: keys[1] }, t0);
  table.act("node-host", { kind: "rematch" }, { key: keys[0] }, t0 + 1);
  table.act("node-host", { kind: "forfeit" }, { key: keys[0] }, t0 + 2);
  table.act("node-host", { kind: "rematch" }, { key: keys[0] }, t0 + 2);
  const third = table.act("node-guest", { kind: "rematch" }, { key: keys[1] }, t0 + 3);
  assert.equal(third.round, 2);
  assert.equal(third.breaker, 0);
  assert.equal(third.turn, 0);
  assert.deepEqual(third.score, [1, 1]);
});

// ---------------------------------------------------------------- 局内短语

test("短语：只能发白名单里的那几句，快照里记下谁说的", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  const snap = table.act("node-guest", { kind: "say", text: PHRASES[0] }, { key: keys[1] }, t0);
  assert.deepEqual(snap.said, { seat: 1, text: PHRASES[0], at: t0 });
  assert.deepEqual(PHRASES, ["好球", "侥幸", "手下留情", "快点呀"]);
});

test("短语：白名单之外的内容一律 400（不提供输入框，也别让人借短语发任意文字）", () => {
  const { table, keys } = playing();
  assert.throws(
    () => table.act("node-guest", { kind: "say", text: "加个微信" }, { key: keys[1] }, 1_000),
    (err) => {
      assert.equal(errorOf(err).status, 400);
      return true;
    },
  );
  assert.throws(
    () => table.act("node-guest", { kind: "say" }, { key: keys[1] }, 1_000),
    (err) => {
      assert.equal(errorOf(err).status, 400);
      return true;
    },
  );
  assert.equal(table.snapshot(1_000).said, null);
});

test("短语：口令不对发不出去；暂停中也能发（不卡住）", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  assert.throws(
    () => table.act("node-guest", { kind: "say", text: PHRASES[1] }, { key: "ffffffffffffffff" }, t0),
    (err) => {
      assert.equal(errorOf(err).status, 403);
      return true;
    },
  );
  table.tick(t0 + OFFLINE_MS + 1);
  const snap = table.act("node-host", { kind: "say", text: PHRASES[1] }, { key: keys[0] }, t0 + OFFLINE_MS + 2);
  assert.equal(snap.phase, "paused");
  assert.equal(snap.said?.text, PHRASES[1]);
});

// ---------------------------------------------------------------- 形状

test("快照：round 从 0 起；said / rematch 初始为 null；能 JSON 往返", () => {
  const { table } = playing();
  const snap = table.snapshot(1_000);
  assert.equal(snap.round, 0);
  assert.equal(snap.said, null);
  assert.equal(snap.rematch, null);
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
});

test("快照：认输 / 离开 / 再战都不带 rev 也能做（房间态动作）", () => {
  const { table, keys } = playing();
  const t0 = 1_000;
  assert.equal(table.act("node-host", { kind: "say", text: PHRASES[2] }, { key: keys[0] }, t0).said?.seat, 0);
  const over = table.act("node-guest", { kind: "forfeit" }, { key: keys[1] }, t0);
  assert.equal(over.phase, "over");
});

test("报错形状：认输 / 再战 / 短语出错都带状态码", () => {
  const { table, keys } = playing();
  try {
    table.act("node-host", { kind: "say", text: "x" }, { key: keys[0] }, 1_000);
    assert.fail("应当抛错");
  } catch (err) {
    assert.ok(err instanceof PoolTableError);
    assert.equal(errorOf(err).status, 400);
  }
});
