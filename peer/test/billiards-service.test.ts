import test from "node:test";
import assert from "node:assert/strict";

const { BilliardsService } = await import("../src/game/billiards/service.ts");

function makeService() {
  const clock = { now: 1_000_000 };
  const service = new BilliardsService({ nodeId: "node-a", nickname: () => "甲", now: () => clock.now });
  return { service, clock };
}

function stateOf(err: unknown): { status?: number; message?: string; state?: { rev?: number } } {
  return typeof err === "object" && err !== null
    ? (err as { status?: number; message?: string; state?: { rev?: number } })
    : {};
}

test("开台：本机练球只有一桌，桌号 4 位、令牌 16 位十六进制，重复开台回到同一桌", () => {
  const { service } = makeService();
  const first = service.open();
  assert.match(first.tableId, /^\d{4}$/);
  assert.match(first.token, /^[0-9a-f]{16}$/);
  assert.equal(first.seat, 0);
  assert.equal(first.role, "host");
  assert.equal(first.snapshot.balls.length, 16);
  const again = service.open();
  assert.equal(again.tableId, first.tableId);
  assert.equal(again.rev, first.rev);
});

test("没开台就查状态：404，页面据此显示「还没开台」而不是当作空桌", async () => {
  const { service } = makeService();
  await assert.rejects(service.state(), (err) => {
    const e = stateOf(err);
    assert.equal(e.status, 404);
    assert.match(String(e.message), /开台/);
    return true;
  });
  assert.equal((await service.leave()).ok, true);
});

test("练球一杆：act 出杆，时钟推进到球停下，杆数 +1、rev 往前走", async () => {
  const { service, clock } = makeService();
  let state = service.open();
  const rev = state.rev;
  state = await service.act({ kind: "shoot", aim: { angle: 0, power: 0.85 } }, rev);
  assert.equal(state.snapshot.phase, "rolling");
  assert.equal(state.snapshot.shot, 1);
  assert.ok(state.rev > rev);

  for (let i = 0; i < 900 && state.snapshot.phase === "rolling"; i++) {
    clock.now += 16;
    state = await service.state();
  }
  assert.equal(state.snapshot.phase, "aim");
  assert.equal(state.snapshot.shot, 1);
  assert.ok(state.snapshot.result);
});

test("rev 落后：409 并把最新状态带回来，而不是悄悄按旧状态再打一杆", async () => {
  const { service } = makeService();
  const state = service.open();
  await assert.rejects(service.act({ kind: "reset" }, state.rev - 1), (err) => {
    const e = stateOf(err);
    assert.equal(e.status, 409);
    assert.equal(e.state?.rev, state.rev);
    return true;
  });
});

test("重摆与离开：reset 清杆数，leave 之后桌上没人、再查 404", async () => {
  const { service, clock } = makeService();
  let state;
  const opened = service.open();
  state = await service.act({ kind: "shoot", aim: { angle: 0, power: 0.8 } }, opened.rev);
  for (let i = 0; i < 900 && state.snapshot.phase === "rolling"; i++) {
    clock.now += 16;
    state = await service.state();
  }
  state = await service.act({ kind: "reset" }, state.rev);
  assert.equal(state.snapshot.shot, 0);
  assert.equal(state.snapshot.phase, "aim");

  assert.equal((await service.leave()).ok, true);
  await assert.rejects(service.state(), /开台/);
  assert.throws(() => service.close(), /开桌/);
});

test("非法 place / call / next：400 并把最新状态带回来", async () => {
  const { service } = makeService();
  const opened = service.open();
  const bad = async (action: Parameters<typeof service.act>[0]) =>
    assert.rejects(service.act(action, opened.rev), (err) => {
      const e = stateOf(err);
      assert.equal(e.status, 400);
      assert.equal(e.state?.rev, opened.rev);
      return true;
    });
  await bad({ kind: "place", x: 99_999, y: 0 });
  await bad({ kind: "call", pocket: 99 });
  await bad({ kind: "next" });
});

test("加入：拿着本桌桌号 / 令牌 / 房主 nodeId 能坐回自己的练习桌，别的桌 409", async () => {
  const { service } = makeService();
  const table = service.open();
  const joined = await service.join({ tableId: table.tableId, token: table.token, host: "node-a", kind: "billiards" });
  assert.equal(joined.seat, 0);
  assert.equal(joined.tableId, table.tableId);
  await assert.rejects(
    service.join({ tableId: "0000", token: table.token, host: "node-a", kind: "billiards" }),
    (err) => {
      assert.equal(stateOf(err).status, 409);
      return true;
    },
  );
});
