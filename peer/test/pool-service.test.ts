import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { PoolService } = await import("../src/game/pool/service.ts");

interface ErrShape {
  status?: number;
  message?: string;
  state?: { rev?: number; tableId?: string };
}

function errOf(err: unknown): ErrShape {
  return typeof err === "object" && err !== null ? (err as ErrShape) : {};
}

function makeService(overrides: { file?: string; now?: () => number } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-service-"));
  const clock = { now: 1_700_000_000_000 };
  const logs: string[] = [];
  const service = new PoolService({
    nodeId: "n-host",
    nickname: () => "甲",
    log: (msg) => logs.push(msg),
    now: overrides.now ?? (() => clock.now),
    file: overrides.file ?? path.join(dir, "pool-current.json"),
    // 这一份只测本机那一半：联机那一半在 pool-lan.test.ts。
    discovery: { byId: () => null },
    messages: { send: () => {} },
  });
  return { service, clock, logs, dir };
}

/** 一杆合法的出杆参数：朝右打，力度 50，不加塞。 */
const SHOT = { kind: "shoot", dirX: 1, dirY: 0, power: 50, tipX: 0, tipY: 0 } as const;

test("开桌：桌号 4 位数字、桌令牌 16 位十六进制，房主自己坐 0 号位并拿到座位口令", () => {
  const { service } = makeService();
  const opened = service.open();
  assert.match(opened.current.tableId, /^\d{4}$/);
  assert.match(opened.current.token, /^[0-9a-f]{16}$/);
  assert.equal(opened.current.role, "host");
  assert.equal(opened.current.host, "n-host");
  assert.match(opened.current.key ?? "", /^[0-9a-f]{16}$/);
  assert.equal(opened.state.balls.length, 16);
  assert.equal(opened.state.phase, "waiting");
  assert.equal(opened.state.seats[0]?.nodeId, "n-host");
  assert.equal(opened.state.seats[1]?.nodeId, "");
});

test("已经开着一张桌再开桌：409，不会悄悄换成第二张", async () => {
  const { service } = makeService();
  const first = service.open();
  assert.throws(
    () => service.open(),
    (err) => {
      assert.equal(errOf(err).status, 409);
      return true;
    },
  );
  assert.equal((await service.state()).current.tableId, first.current.tableId);
});

test("没开桌就查状态 / 出杆：404，页面据此显示「还没开桌」", async () => {
  const { service } = makeService();
  await assert.rejects(
    () => service.state(),
    (err) => {
      assert.equal(errOf(err).status, 404);
      return true;
    },
  );
  await assert.rejects(
    () => service.act(SHOT, 1, "0000000000000000"),
    (err) => {
      assert.equal(errOf(err).status, 404);
      return true;
    },
  );
});

test("轮询即心跳：隔了比离线阈值更久再来轮询，座位仍然在线（state 会刷新存在感）", async () => {
  const { service, clock } = makeService();
  service.open();
  const first = await service.state();
  assert.equal(first.state.seats[0]?.online, true);
  // 60 秒没人说话才算掉线；这里隔 61 秒再轮询一次。
  clock.now += 61_000;
  const later = await service.state();
  assert.equal(later.state.seats[0]?.online, true);
  assert.equal(later.state.phase, "waiting");
  assert.equal(later.state.now, clock.now);
});

test("同一进程内重新拉状态：还是同一张桌（桌号 / 令牌 / 口令 / 球位 / rev 都没变）", async () => {
  const { service } = makeService();
  const opened = service.open();
  const again = await service.state();
  assert.equal(again.current.tableId, opened.current.tableId);
  assert.equal(again.current.token, opened.current.token);
  assert.equal(again.current.key, opened.current.key);
  assert.equal(again.state.rev, opened.state.rev);
  assert.deepEqual(again.state.balls, opened.state.balls);
});

test("出杆：rev 往前走，一杆被记成 ShotRecord（序号 1、出自 0 号位、带着这一杆开始时的球位）", async () => {
  const { service } = makeService();
  const opened = service.open();
  const before = opened.state.balls;
  const shot = await service.act(SHOT, opened.state.rev, opened.current.key);
  assert.equal(shot.state.rev, opened.state.rev + 1);
  assert.equal(shot.state.shot?.seq, 1);
  assert.equal(shot.state.shot?.by, 0);
  assert.deepEqual(shot.state.shot?.balls0, before);
  assert.equal(shot.state.shot?.power, 50);
  assert.equal(shot.state.balls.length, 16);
});

test("同一个 rev 重发同一个动作：幂等，不会再算一遍物理", async () => {
  const { service } = makeService();
  const opened = service.open();
  const first = await service.act(SHOT, opened.state.rev, opened.current.key);
  const replay = await service.act(SHOT, opened.state.rev, opened.current.key);
  assert.equal(replay.state.rev, first.state.rev);
  assert.equal(replay.state.shot?.seq, 1);
  assert.deepEqual(replay.state.balls, first.state.balls);
});

test("rev 落后：409 并把最新快照一起带回来，页面可以拿它重放", async () => {
  const { service } = makeService();
  const opened = service.open();
  await service.act(SHOT, opened.state.rev, opened.current.key);
  await assert.rejects(
    () => service.act(SHOT, opened.state.rev - 1, opened.current.key),
    (err) => {
      const e = errOf(err);
      assert.equal(e.status, 409);
      assert.equal(e.state?.rev, opened.state.rev + 1);
      assert.equal(e.state?.tableId, opened.current.tableId);
      return true;
    },
  );
});

test("座位口令不对 / 缺口令：403（桌令牌与 nodeId 都是公开的，不能靠它们替别人出杆）", async () => {
  const { service } = makeService();
  const opened = service.open();
  await assert.rejects(
    () => service.act(SHOT, opened.state.rev, "ffffffffffffffff"),
    (err) => {
      assert.equal(errOf(err).status, 403);
      return true;
    },
  );
  await assert.rejects(
    () => service.act(SHOT, opened.state.rev, undefined),
    (err) => {
      assert.equal(errOf(err).status, 403);
      return true;
    },
  );
});

test("动作不合法：缺 rev / 不认识的动作 / 参数不是数字都 400，且不动牌桌", async () => {
  const { service } = makeService();
  const opened = service.open();
  const rev = opened.state.rev;
  const bad: [unknown, number][] = [
    [SHOT, Number.NaN],
    [{ kind: "teleport" }, rev],
    [{ kind: "shoot", dirX: "右", dirY: 0, power: 50, tipX: 0, tipY: 0 }, rev],
  ];
  for (const [act, r] of bad) {
    await assert.rejects(
      () => service.act(act as never, r, opened.current.key),
      (err) => {
        assert.equal(errOf(err).status, 400);
        return true;
      },
    );
  }
  assert.equal((await service.state()).state.rev, rev);
});

test("关桌：当前桌立刻清掉落盘，再查状态是 404；之后可以重新开一张新桌", async () => {
  const { service, dir } = makeService();
  const opened = service.open();
  assert.equal(service.close().ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "pool-current.json"), "utf8")), {});
  await assert.rejects(
    () => service.state(),
    (err) => {
      assert.equal(errOf(err).status, 404);
      return true;
    },
  );
  // 没有桌时再关一次：409（不是房主也没有桌）。
  assert.throws(
    () => service.close(),
    (err) => {
      assert.equal(errOf(err).status, 409);
      return true;
    },
  );
  const next = service.open();
  assert.match(next.current.tableId, /^\d{4}$/);
  assert.equal(next.state.balls.length, 16);
  assert.equal(next.state.shot, null);
  assert.equal(next.state.seats[0]?.nodeId, "n-host");
  assert.equal(next.state.seats[1]?.nodeId, "");
  assert.equal(opened.state.phase, "waiting");
});

test("离开：当前桌立刻清掉，再查状态是 404", async () => {
  const { service, dir } = makeService();
  service.open();
  assert.equal((await service.leave()).ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "pool-current.json"), "utf8")), {});
  await assert.rejects(
    () => service.state(),
    (err) => {
      assert.equal(errOf(err).status, 404);
      return true;
    },
  );
  // 没有桌时再离开一次不算错（页面刷新时可能重复点）。
  assert.equal((await service.leave()).ok, true);
});

test("落盘：开桌后文件里有桌号 / 令牌 / 口令；房主进程重启后那桌作废（桌子只活在内存里）", async () => {
  const { service, dir } = makeService();
  const opened = service.open();
  const file = path.join(dir, "pool-current.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  assert.equal(saved.tableId, opened.current.tableId);
  assert.equal(saved.token, opened.current.token);
  assert.equal(saved.key, opened.current.key);
  assert.equal(saved.role, "host");

  const revived = new PoolService({
    nodeId: "n-host",
    nickname: () => "甲",
    log: () => {},
    file,
    discovery: { byId: () => null },
    messages: { send: () => {} },
  });
  revived.start();
  await assert.rejects(
    () => revived.state(),
    (err) => {
      assert.equal(errOf(err).status, 404);
      return true;
    },
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {});
});

test("落盘里是客人座位：重启后留着，出站去找房主；房主不在网上时 503（不是干等）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-guest-"));
  const file = path.join(dir, "pool-current.json");
  fs.writeFileSync(
    file,
    JSON.stringify({ tableId: "4321", token: "0123456789abcdef", host: "n-other", role: "guest", key: "k-1" }),
  );
  const service = new PoolService({
    nodeId: "n-me",
    nickname: () => "乙",
    log: () => {},
    file,
    discovery: { byId: () => null },
    messages: { send: () => {} },
  });
  service.start();
  await assert.rejects(
    () => service.state(),
    (err) => {
      assert.equal(errOf(err).status, 503);
      return true;
    },
  );
  // 座位留着：房主回来之后还能接着打。
  assert.equal((JSON.parse(fs.readFileSync(file, "utf8")) as { role: string }).role, "guest");
  // 坏掉的落盘（桌号不是 4 位数字）直接当没有。
  fs.writeFileSync(file, JSON.stringify({ tableId: "12", token: "0123456789abcdef", host: "n", role: "guest" }));
  const broken = new PoolService({
    nodeId: "n-me",
    nickname: () => "乙",
    log: () => {},
    file,
    discovery: { byId: () => null },
    messages: { send: () => {} },
  });
  broken.start();
  await assert.rejects(
    () => broken.state(),
    (err) => {
      assert.equal(errOf(err).status, 404);
      return true;
    },
  );
});
