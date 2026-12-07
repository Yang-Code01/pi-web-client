import test from "node:test";
import assert from "node:assert/strict";
import { PHYS, rackBalls, simulateShot } from "../src/game/pool/physics.ts";
import { OFFLINE_MS, SHOT_MS, TABLE_ID_RE, TOKEN_RE, type PoolSnapshot } from "../src/game/pool/pool-types.ts";
import { PoolTable } from "../src/game/pool/table.ts";

/** 断言用的错误形状：`PoolTableError` 带 status，409 还会把最新快照带回来。 */
function errorOf(err: unknown): { status?: number; snapshot?: PoolSnapshot } {
  return typeof err === "object" && err !== null ? (err as { status?: number; snapshot?: PoolSnapshot }) : {};
}

function openTable(rackSeed = 7): PoolTable {
  return new PoolTable({
    tableId: "1234",
    token: "0123456789abcdef",
    host: "node-host",
    hostNickname: "房主",
    rackSeed,
  });
}

test("开桌：桌号 4 位数字、桌令牌 16 位十六进制，两个空座位，rev 从 1 起，球位来自 rackBalls(seed)", () => {
  const table = openTable();
  const snap = table.snapshot();

  assert.match(table.tableId, TABLE_ID_RE);
  assert.match(table.token, TOKEN_RE);
  assert.equal(snap.tableId, "1234");
  assert.equal(snap.host, "node-host");
  assert.equal(snap.rev, 1);
  assert.equal(snap.phase, "waiting");
  assert.equal(snap.seats.length, 2);
  assert.deepEqual(
    snap.seats.map((s) => s.nodeId),
    ["", ""],
  );
  assert.equal(snap.rackSeed, 7);
  // 球位不自己摆：直接来自物理引擎的摆球函数。
  assert.deepEqual(snap.balls, rackBalls(7));
  assert.equal(snap.shot, null);
  assert.equal(snap.deadline, null);
  // 快照是纯数据：能直接 JSON 往返。
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
});

const ME = { node: "node-host", name: "房主" };
const B = { node: "node-b", name: "乙" };

test("加入：房主坐 0 号位、客人坐 1 号位，每座拿到自己的 key，rev 递增", () => {
  const table = openTable();
  const hostKey = table.join(ME.node, ME.name, 1_000);
  const guestKey = table.join(B.node, B.name, 1_000);

  const snap = table.snapshot(1_000);
  assert.deepEqual(
    snap.seats.map((s) => [s.seat, s.nodeId, s.nickname, s.isHost, s.online]),
    [
      [0, "node-host", "房主", true, true],
      [1, "node-b", "乙", false, true],
    ],
  );
  assert.equal(snap.rev, 3, "两座各让 rev 加一");
  assert.equal(snap.phase, "ready", "坐满两座之后要双方各点一次准备才开打（#951）");
  assert.deepEqual(
    snap.seats.map((s) => s.ready),
    [false, false],
  );
  // 每座一个口令：不是桌令牌、也不互相通用。
  assert.match(hostKey, /^[0-9a-f]{16}$/);
  assert.match(guestKey, /^[0-9a-f]{16}$/);
  assert.notEqual(hostKey, guestKey);
  assert.notEqual(hostKey, table.token);
  // 快照里不泄漏任何一座的口令。
  assert.equal(JSON.stringify(snap).includes(hostKey), false);
  assert.equal(JSON.stringify(snap).includes(guestKey), false);
});

test("加入：同一座重复 join 只是刷新心跳，不占第二个座位、不改 rev", () => {
  const table = openTable();
  const key = table.join(ME.node, ME.name, 1_000);
  const rev = table.snapshot(1_000).rev;

  assert.equal(table.join(ME.node, "房主改名", 2_000), key);
  const snap = table.snapshot(2_000);
  assert.equal(snap.rev, rev);
  assert.equal(snap.seats[1]!.nodeId, "");
  assert.equal(snap.seats[0]!.nickname, "房主改名");
});

test("加入：第三个人坐不上来", () => {
  const table = openTable();
  table.join(ME.node, ME.name, 1_000);
  table.join(B.node, B.name, 1_000);

  assert.throws(
    () => table.join("node-c", "丙", 1_000),
    (err: unknown) => errorOf(err).status === 409,
  );
});

/** 坐满两座并双方都点了准备（#951）：返回牌桌与两座各自的 key。 */
function seated(rackSeed = 7) {
  const table = openTable(rackSeed);
  const keys = [table.join(ME.node, ME.name, 1_000), table.join(B.node, B.name, 1_000)] as const;
  table.act(ME.node, { kind: "ready" }, { key: keys[0] }, 1_000);
  table.act(B.node, { kind: "ready" }, { key: keys[1] }, 1_000);
  return { table, keys };
}

test("口令：key 不对的动作被拒（403），状态一个字节都不改", () => {
  const { table, keys } = seated();
  const before = table.snapshot(1_000);

  // 拿别人的 key 替人出杆。
  assert.throws(
    () => table.act(ME.node, { kind: "place", x: 200, y: 200 }, { rev: before.rev, key: keys[1] }, 1_000),
    (err: unknown) => errorOf(err).status === 403,
  );
  // 不带 key 也不行。
  assert.throws(
    () => table.act(ME.node, { kind: "place", x: 200, y: 200 }, { rev: before.rev }, 1_000),
    (err: unknown) => errorOf(err).status === 403,
  );

  assert.deepEqual(table.snapshot(1_000), before);
});

test("出杆：快照里出现 ShotRecord（参数 + 这一杆开始时的球位）与停稳后的球位，rev 递增", () => {
  const { table, keys } = seated();
  const before = table.snapshot(1_000);
  const action = { kind: "shoot", dirX: 0.6, dirY: 0.8, power: 100, tipX: 0, tipY: 0 } as const;

  const snap = table.act(ME.node, action, { rev: before.rev, key: keys[0] }, 1_000);

  assert.equal(snap.rev, before.rev + 1);
  const shot = snap.shot!;
  assert.equal(shot.seq, 1);
  assert.equal(shot.by, 0);
  assert.equal(shot.dirX, 0.6);
  assert.equal(shot.dirY, 0.8);
  assert.equal(shot.power, 100);
  assert.equal(shot.tipX, 0);
  assert.equal(shot.tipY, 0);
  // 这一杆开始时的球位就是提交前那一刻的球位。
  assert.deepEqual(shot.balls0, before.balls);
  // 停稳后的球位：直接等于物理引擎拿同一份输入算出来的结果。
  assert.deepEqual(
    snap.balls,
    simulateShot(before.balls, { dirX: 0.6, dirY: 0.8, power: 100, tipX: 0, tipY: 0 }).balls,
  );
  // 满力开球：三角肯定被撞散。
  assert.notDeepEqual(
    snap.balls.map((b) => b.x),
    before.balls.map((b) => b.x),
  );
  for (const b of snap.balls) {
    if (b.pocketed) continue;
    assert.deepEqual([b.z, b.vx, b.vy, b.vz, b.wx, b.wy, b.spin], [0, 0, 0, 0, 0, 0, 0], `球 ${b.id} 没停稳`);
  }
});

test("出杆：下一杆的 seq 递增，balls0 是上一杆停稳后的球位", () => {
  const { table, keys } = seated();
  let snap = table.snapshot(1_000);
  const shoot = { kind: "shoot", dirX: 1, dirY: 0, power: 60, tipX: 0, tipY: 0 } as const;
  snap = table.act(ME.node, shoot, { rev: snap.rev, key: keys[0] }, 1_000);
  const afterFirst = snap.balls;
  snap = table.act(B.node, shoot, { rev: snap.rev, key: keys[1] }, 2_000);

  assert.equal(snap.shot!.seq, 2);
  assert.equal(snap.shot!.by, 1);
  assert.deepEqual(snap.shot!.balls0, afterFirst);
});

test("幂等：同一个 rev 重复提交同一杆，球位不变、rev 不变、不再算一次物理", () => {
  const { table, keys } = seated();
  const rev = table.snapshot(1_000).rev;
  const shoot = { kind: "shoot", dirX: 1, dirY: 0, power: 80, tipX: 0.5, tipY: -0.5 } as const;

  const first = table.act(ME.node, shoot, { rev, key: keys[0] }, 1_000);
  const again = table.act(ME.node, shoot, { rev, key: keys[0] }, 1_100);

  assert.equal(again.rev, first.rev);
  assert.deepEqual(again.balls, first.balls);
  assert.deepEqual(again.shot, first.shot);
  assert.equal(again.shot!.seq, 1, "没有第二杆");
});

test("冲突：rev 落后时抛 409，错误里带最新快照", () => {
  const { table, keys } = seated();
  const stale = table.snapshot(1_000).rev;
  const shoot = { kind: "shoot", dirX: 1, dirY: 0, power: 50, tipX: 0, tipY: 0 } as const;
  const fresh = table.act(ME.node, shoot, { rev: stale, key: keys[0] }, 1_000);

  // 另一座拿着旧版本号出杆。
  assert.throws(
    () => table.act(B.node, shoot, { rev: stale, key: keys[1] }, 1_100),
    (err: unknown) => errorOf(err).status === 409 && errorOf(err).snapshot?.rev === fresh.rev,
  );
  // 409 之后状态一个字节都没改。
  assert.deepEqual(table.snapshot(1_100).balls, fresh.balls);
});

test("出杆参数非法：零向量、力度越界、击球点越界都被拒（400），状态不变", () => {
  const { table, keys } = seated();
  const before = table.snapshot(1_000);
  const bad = [
    { dirX: 0, dirY: 0, power: 50, tipX: 0, tipY: 0 },
    { dirX: 1, dirY: 0, power: 101, tipX: 0, tipY: 0 },
    { dirX: 1, dirY: 0, power: -1, tipX: 0, tipY: 0 },
    { dirX: 1, dirY: 0, power: 50, tipX: 1.5, tipY: 0 },
    { dirX: 1, dirY: 0, power: 50, tipX: 0, tipY: -1.5 },
    { dirX: Number.NaN, dirY: 0, power: 50, tipX: 0, tipY: 0 },
  ];

  for (const params of bad) {
    assert.throws(
      () => table.act(ME.node, { kind: "shoot", ...params }, { rev: before.rev, key: keys[0] }, 1_000),
      (err: unknown) => errorOf(err).status === 400,
      `${JSON.stringify(params)} 应被拒`,
    );
  }

  assert.deepEqual(table.snapshot(1_000), before);
  // 合法参数的边界：力度 0 / 100、击球点 ±1 都收。
  assert.doesNotThrow(() =>
    table.act(
      ME.node,
      { kind: "shoot", dirX: 1, dirY: 0, power: 0, tipX: -1, tipY: 1 },
      { rev: before.rev, key: keys[0] },
      1_000,
    ),
  );
});

test("回合推进：球全停后轮到下一座，谁出杆都继续打", () => {
  const { table, keys } = seated();
  let snap = table.snapshot(1_000);
  assert.equal(snap.turn, 0);

  const shoot = { kind: "shoot", dirX: 1, dirY: 0, power: 40, tipX: 0, tipY: 0 } as const;
  snap = table.act(ME.node, shoot, { rev: snap.rev, key: keys[0] }, 1_000);
  assert.equal(snap.turn, 1, "一杆打完就换手");
  assert.equal(snap.shot!.by, 0);

  snap = table.act(B.node, shoot, { rev: snap.rev, key: keys[1] }, 2_000);
  assert.equal(snap.turn, 0, "再打一杆又换回来");
  assert.equal(snap.shot!.by, 1);
});

test("tick：本杆到了 SHOT_MS 还没出杆 → 换手、重新计时、rev 递增", () => {
  const { table, keys } = seated();
  const startedAt = 1_000;
  const shoot = { kind: "shoot", dirX: 1, dirY: 0, power: 40, tipX: 0, tipY: 0 } as const;
  let snap = table.act(ME.node, shoot, { rev: table.snapshot(startedAt).rev, key: keys[0] }, startedAt);
  assert.equal(snap.deadline, startedAt + SHOT_MS);
  assert.equal(snap.turn, 1);
  const revBefore = snap.rev;
  // 两座都在轮询，不让离线判定抢在超时前面。
  const keepAlive = (now: number) => {
    table.heartbeat(ME.node, now);
    table.heartbeat(B.node, now);
  };

  // 截止之前：什么都不变。
  keepAlive(startedAt + SHOT_MS - 1);
  table.tick(startedAt + SHOT_MS - 1);
  snap = table.snapshot(startedAt + SHOT_MS - 1);
  assert.equal(snap.deadline, startedAt + SHOT_MS);
  assert.equal(snap.turn, 1);
  assert.equal(snap.rev, revBefore);

  // 到点：出杆窗口超时 → 换手（等同「一颗没进」），下一杆重新计时。
  keepAlive(startedAt + SHOT_MS);
  table.tick(startedAt + SHOT_MS);
  snap = table.snapshot(startedAt + SHOT_MS);
  assert.equal(snap.deadline, startedAt + 2 * SHOT_MS, "下一杆重新计时");
  assert.equal(snap.turn, 0);
  assert.equal(snap.rev, revBefore + 1);
  assert.equal(snap.phase, "aiming");
});

test("tick：还没到截止时刻时 tick 不动状态", () => {
  const { table } = seated();
  const now = 1_000 + OFFLINE_MS;
  table.heartbeat(ME.node, now);
  table.heartbeat(B.node, now);
  const before = table.snapshot(now);
  assert.equal(before.deadline, 1_000 + SHOT_MS, "两座坐齐就开始计时");

  table.tick(now);

  const after = table.snapshot(now);
  assert.equal(after.deadline, before.deadline);
  assert.equal(after.rev, before.rev);
  assert.equal(after.turn, before.turn);
  assert.equal(after.phase, "aiming");
});

test("tick：某一座超过 OFFLINE_MS 没请求 → 快照里那座离线、牌局暂停（判负是 #952）", () => {
  const { table, keys } = seated();
  let snap = table.snapshot(1_000);
  snap = table.act(
    ME.node,
    { kind: "shoot", dirX: 1, dirY: 0, power: 40, tipX: 0, tipY: 0 },
    { rev: snap.rev, key: keys[0] },
    1_000,
  );

  // 乙整整一分钟没任何请求：2 号位离线，牌局暂停（暂停期间不计时）。
  table.tick(2_000 + OFFLINE_MS + 1);
  snap = table.snapshot(2_000 + OFFLINE_MS + 1);
  assert.deepEqual(
    snap.seats.map((s) => s.online),
    [false, false],
    "两座都超过 60 秒没请求（房主也没轮询）",
  );
  assert.equal(snap.phase, "paused");
  assert.equal(snap.pausedFor, B.node);
  assert.equal(snap.deadline, null, "暂停期间不计时");

  // 暂停期间谁都不能出杆。
  assert.throws(
    () =>
      table.act(
        B.node,
        { kind: "shoot", dirX: 1, dirY: 0, power: 40, tipX: 0, tipY: 0 },
        { rev: snap.rev, key: keys[1] },
        2_000 + OFFLINE_MS + 1,
      ),
    (err: unknown) => errorOf(err).status === 409,
  );
});

test("tick：持续心跳的座位不算离线，牌局不暂停", () => {
  const { table } = seated();
  table.heartbeat(ME.node, 40_000);
  table.heartbeat(B.node, 40_000);
  const now = 40_000 + OFFLINE_MS;
  table.tick(now);

  const snap = table.snapshot(now);
  assert.equal(snap.phase, "aiming");
  assert.equal(snap.pausedFor, null);
  assert.deepEqual(
    snap.seats.map((s) => s.online),
    [true, true],
  );
});

test("tick：暂停后离线那座心跳回来 → 恢复 aiming、pausedFor 清空、又能出杆", () => {
  const { table, keys } = seated();
  // 房主一直在轮询，只有乙掉线。
  const gone = 2_000 + OFFLINE_MS + 1;
  table.heartbeat(ME.node, gone);
  table.tick(gone);
  assert.equal(table.snapshot(gone).phase, "paused");
  assert.equal(table.snapshot(gone).pausedFor, B.node);
  assert.deepEqual(
    table.snapshot(gone).seats.map((s) => s.online),
    [true, false],
  );

  // 乙回来。
  table.heartbeat(B.node, gone);
  const snap = table.snapshot(gone);
  assert.equal(snap.phase, "aiming");
  assert.equal(snap.pausedFor, null);
  assert.deepEqual(
    snap.seats.map((s) => s.online),
    [true, true],
  );
  assert.doesNotThrow(() =>
    table.act(
      ME.node,
      { kind: "shoot", dirX: 1, dirY: 0, power: 40, tipX: 0, tipY: 0 },
      { rev: snap.rev, key: keys[0] },
      gone,
    ),
  );
});

test("摆白球：合法位置生效，母球移过去，rev 递增，其它球一颗不动", () => {
  const { table, keys } = seated();
  const before = table.snapshot(1_000);

  const snap = table.act(ME.node, { kind: "place", x: 300, y: 400 }, { rev: before.rev, key: keys[0] }, 1_000);

  assert.equal(snap.rev, before.rev + 1);
  const cue = snap.balls.find((b) => b.id === 0)!;
  assert.deepEqual([cue.x, cue.y], [300, 400]);
  assert.equal(cue.pocketed, false);
  // 其它 15 颗球一颗不动。
  const others = (s: PoolSnapshot) => s.balls.filter((b) => b.id !== 0);
  assert.deepEqual(others(snap), others(before));
  assert.equal(snap.shot, null, "摆位不算一杆");
});

test("摆白球：压球 / 出界 / 越过开球线被拒（400），状态不变", () => {
  const { table, keys } = seated();
  const before = table.snapshot(1_000);
  const apex = before.balls.find((b) => b.id !== 0 && Math.abs(b.x - PHYS.FOOT_X) < 1e-6)!;

  const bad: [number, number][] = [
    [apex.x, apex.y], // 压在三角顶点上
    [10, 635], // 贴库即出界
    [300, PHYS.TABLE_H - 10], // 下库出界
    [PHYS.HEAD_X + PHYS.BALL_R, 635], // 越过开球线
  ];
  for (const [x, y] of bad) {
    assert.throws(
      () => table.act(ME.node, { kind: "place", x, y }, { rev: before.rev, key: keys[0] }, 1_000),
      (err: unknown) => errorOf(err).status === 400,
      `(${x}, ${y}) 应被拒`,
    );
  }

  assert.deepEqual(table.snapshot(1_000), before);
});

test("单人桌（本机练习）：只坐了房主也能出杆，回合不换到空座上", () => {
  const table = openTable();
  const key = table.join(ME.node, ME.name, 1_000);
  const before = table.snapshot(1_000);
  assert.equal(before.phase, "waiting", "只坐一座还没开打");
  assert.equal(before.turn, 0);

  const shoot = { kind: "shoot", dirX: 1, dirY: 0, power: 40, tipX: 0, tipY: 0 } as const;
  const after = table.act(ME.node, shoot, { rev: before.rev, key }, 1_000);
  assert.equal(after.turn, 0, "只有一座时不换手：换到空座上就谁也打不了了");

  // 第二座坐上来之后才按两人规则换手；先手仍是房主（开球）。
  const guestKey = table.join(B.node, B.name, 2_000);
  assert.equal(table.snapshot(2_000).phase, "ready", "客人后到：双方都要重新点一次准备（#951）");
  table.act(ME.node, { kind: "ready" }, { key }, 2_000);
  const snap = table.act(B.node, { kind: "ready" }, { key: guestKey }, 2_000);
  assert.equal(snap.phase, "aiming");
  assert.equal(snap.turn, 0, "两人到齐后先手不变：房主开球");
  const next = table.act(ME.node, shoot, { rev: snap.rev, key }, 2_000);
  assert.equal(next.turn, 1, "两座都有人时出杆才换手");
});

test("单人桌：超时也不换到空座上（#949 不判胜负，只是不把回合交给没人坐的座位）", () => {
  const table = openTable();
  const key = table.join(ME.node, ME.name, 1_000);
  const shoot = { kind: "shoot", dirX: 1, dirY: 0, power: 40, tipX: 0, tipY: 0 } as const;
  table.act(ME.node, shoot, { rev: table.snapshot(1_000).rev, key }, 1_000);

  table.tick(1_000 + SHOT_MS + 1);
  assert.equal(table.snapshot(1_000 + SHOT_MS + 1).turn, 0);
});
