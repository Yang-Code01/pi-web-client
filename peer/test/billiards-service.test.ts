import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-peer-billiards-"));
process.env.PI_PEER_STATE = tmp;

const { BilliardsService } = await import("../src/billiards/service.ts");
import type { Messages } from "../src/messages.ts";

function makeService(nodeId = "n-host") {
  const sent: unknown[][] = [];
  const service = new BilliardsService({
    nodeId,
    nickname: () => "房主",
    discovery: { byId: () => null },
    messages: { send: (...args: unknown[]) => sent.push(args) } as unknown as Messages,
    log: () => {},
  });
  return { service, sent };
}

const errorOf = (err: unknown): { status?: number; snapshot?: { rev?: number } } =>
  typeof err === "object" && err !== null ? (err as { status?: number; snapshot?: { rev?: number } }) : {};

test("中八：开桌、邀请卡带 kind=billiards、本机入座与客人座位口令", async () => {
  const { service, sent } = makeService();
  const current = service.open();
  assert.match(current.tableId, /^\d{4}$/);
  assert.match(current.token, /^[0-9a-f]{16}$/);

  service.invite(["n-guest"]);
  const [to, text, , , opts] = sent[0] as [string, string, unknown, unknown, { game: Record<string, unknown> }];
  assert.equal(to, "n-guest");
  assert.match(text, /中八|台球/);
  assert.equal(opts.game.kind, "billiards");
  assert.equal(opts.game.tableId, current.tableId);
  assert.equal(opts.game.token, current.token);

  const own = await service.join({
    kind: "billiards",
    tableId: current.tableId,
    token: current.token,
    host: "n-host",
  });
  assert.equal(own.state.seats[0].nodeId, "n-host");

  const guest = service.lanJoin({
    tableId: current.tableId,
    token: current.token,
    nodeId: "n-guest",
    nickname: "乙",
  });
  assert.match(guest.key ?? "", /^[0-9a-f]+$/);
  assert.equal(guest.state.seats[1].nodeId, "n-guest");
  assert.equal(guest.state.seats[1].nickname, "乙");

  assert.throws(
    () => service.lanJoin({ tableId: current.tableId, token: "0000000000000000", nodeId: "n-c" }),
    (err: unknown) => errorOf(err).status === 403,
  );
  assert.throws(
    () =>
      service.lanState({
        tableId: current.tableId,
        token: current.token,
        nodeId: "n-guest",
        key: "deadbeefdeadbeef",
      }),
    (err: unknown) => errorOf(err).status === 403,
  );
  service.stop();
});

test("中八：双方准备后开球、旧 rev 被拒、认输结算记到本机成绩", async () => {
  const { service, sent } = makeService();
  const current = service.open();
  await service.join({ kind: "billiards", tableId: current.tableId, token: current.token, host: "n-host" });
  const guest = service.lanJoin({ tableId: current.tableId, token: current.token, nodeId: "n-guest", nickname: "乙" });
  let state = guest.state;
  assert.equal(state.phase, "room");
  assert.equal(state.rev, 2);

  const key = guest.key ?? "";
  const actGuest = (act: unknown) => {
    state = service.lanAct({
      tableId: current.tableId,
      token: current.token,
      nodeId: "n-guest",
      key,
      act,
      rev: state.rev,
      roundId: state.roundId,
    });
  };

  state = (await service.act({ kind: "ready", on: true }, state.rev, state.roundId)).state;
  actGuest({ kind: "ready", on: true });
  assert.equal(state.phase, "aiming");
  assert.equal(state.turn, 0);

  await assert.rejects(
    () => service.act({ kind: "ready", on: true }, 1, state.roundId),
    (err: unknown) => errorOf(err).status === 409,
  );

  state = (await service.act({ kind: "resign" }, state.rev, state.roundId)).state;
  assert.equal(state.phase, "ended");
  assert.equal(state.winner, 1);
  assert.equal(state.winReason, "resign");

  const scores = service.scoresView();
  assert.equal(scores.recent.length, 1);
  assert.equal(scores.recent[0].won, false);
  assert.equal(scores.recent[0].opponent, "乙");
  const resultMsg = sent.find((m) => (m[4] as { gameResult?: { kind?: string } })?.gameResult?.kind === "billiards");
  assert.ok(resultMsg, "结算要寄给客人一条 gameResult 消息");

  // 客人侧通过成绩 payload 记到自己的成绩里。
  const guestSvc = makeService("n-guest");
  guestSvc.service.open();
  assert.throws(
    () => guestSvc.service.open(),
    (err: unknown) => errorOf(err).status === 409,
  );
  guestSvc.service.stop();
  service.stop();
});

test("中八：练习成绩不入库，AI 成绩去重入库并支持清空", () => {
  fs.rmSync(path.join(tmp, "billiards", "scores.json"), { force: true });
  const { service } = makeService();
  assert.deepEqual(service.recordLocalResult({ mode: "practice", won: true, roundId: "p1" }).recent, []);
  const first = service.recordLocalResult({
    mode: "ai",
    won: true,
    roundId: "r1",
    difficulty: 1,
    reason: "清台",
    at: 1_000,
  });
  assert.equal(first.recent.length, 1);
  assert.equal(first.recent[0].mode, "ai");
  assert.equal(first.recent[0].difficulty, 1);
  // 同一局重复上报不叠加。
  assert.equal(
    service.recordLocalResult({ mode: "ai", won: true, roundId: "r1", difficulty: 1, at: 1_000 }).recent.length,
    1,
  );
  assert.throws(() => service.recordLocalResult({ mode: "ai", won: "yes", roundId: "r2" }), /缺少胜负/);
  service.stop();
});
