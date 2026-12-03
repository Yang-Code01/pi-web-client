import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 成绩默认落在 `~/.pi-peer/game/scores.json`；测试绝不能碰用户的真目录。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-peer-game-"));
process.env.PI_PEER_STATE = tmp;

const { GameService } = await import("../src/game/service.ts");
import type { Messages } from "../src/messages.ts";

/** 断言用的错误形状：`GameError` 带 status，409 还会把最新快照带回来。 */
function errorOf(err: unknown): { status?: number; snapshot?: { rev?: number } } {
  return typeof err === "object" && err !== null ? (err as { status?: number; snapshot?: { rev?: number } }) : {};
}

function makeService(clock = { now: 5_000_000 }) {
  const sent: unknown[][] = [];
  const service = new GameService({
    nodeId: "n-host",
    nickname: () => "房主",
    discovery: { byId: () => null },
    messages: { send: (...args: unknown[]) => sent.push(args) } as unknown as Messages,
    log: () => {},
  });
  return { service, sent, clock };
}

test("开桌：桌号 4 位、令牌 16 位十六进制，再开一张会被拒", () => {
  const { service } = makeService();
  const current = service.open();
  assert.match(current.tableId, /^\d{4}$/);
  assert.match(current.token, /^[0-9a-f]{16}$/);
  assert.equal(current.role, "host");
  service.stop();
});

test("邀请：每张卡都是 text + game payload，卡片里带桌号与令牌", () => {
  const { service, sent } = makeService();
  const current = service.open();
  service.invite(["n-b", "n-c"]);
  assert.equal(sent.length, 2);
  const [to, text, , , opts] = sent[0]!;
  assert.equal(to, "n-b");
  assert.match(text, /邀请你/);
  assert.equal(opts.game.tableId, current.tableId);
  assert.equal(opts.game.token, current.token);
  assert.equal(opts.game.host, "n-host");
  service.stop();
});

test("房主自己坐上桌，两个客人经 LAN 口进来，三家准备后开叫", async () => {
  const { service } = makeService();
  const current = service.open();
  let state = (await service.join({ tableId: current.tableId, token: current.token, host: "n-host" })).state;
  assert.equal(state.seat, 0);

  const keyOf: Record<string, string> = { "n-host": current.key ?? "" };
  const joinedB = service.lanJoin({ tableId: current.tableId, token: current.token, nodeId: "n-b", nickname: "乙" });
  keyOf["n-b"] = joinedB.key;
  const joinedC = service.lanJoin({ tableId: current.tableId, token: current.token, nodeId: "n-c", nickname: "丙" });
  keyOf["n-c"] = joinedC.key;
  state = joinedC.state;
  assert.equal(state.seats.filter((s: { nodeId?: string }) => s.nodeId).length, 3);

  // 桌令牌是全桌共用的，nodeId 又在快照里公开：没有座位口令就能替别人拉牌。
  assert.throws(
    () => service.lanState({ tableId: current.tableId, token: current.token, nodeId: "n-b", key: keyOf["n-c"] }),
    (err: unknown) => errorOf(err).status === 403,
  );
  assert.equal(
    service.lanState({ tableId: current.tableId, token: current.token, nodeId: "n-b", key: keyOf["n-b"] }).seats.length,
    3,
  );

  const seatNode = (seat: number) => state.seats[seat].nodeId;
  for (const seat of [0, 1, 2]) {
    state = service.lanAct({
      tableId: current.tableId,
      token: current.token,
      nodeId: seatNode(seat),
      key: keyOf[seatNode(seat)],
      act: { kind: "ready", on: true },
      rev: state.rev,
      roundId: state.roundId,
    });
  }
  assert.equal(state.phase, "bidding");
  assert.equal(
    state.seats.every((s: { cardCount?: unknown }) => typeof s.cardCount === "number"),
    true,
  );
  service.stop();
});

test("桌令牌不对回 403，桌号不对回 404", () => {
  const { service } = makeService();
  const current = service.open();
  assert.throws(
    () => service.lanJoin({ tableId: current.tableId, token: "0000000000000000", nodeId: "n-b" }),
    (err: unknown) => errorOf(err).status === 403,
  );
  assert.throws(
    () => service.lanJoin({ tableId: "9999", token: current.token, nodeId: "n-b" }),
    (err: unknown) => errorOf(err).status === 404,
  );
  service.stop();
});

test("成绩：只认房主本人投来的、而且我确实坐在那张桌上；同一轮只记一次，最近 20 局", async () => {
  const service = new GameService({
    nodeId: "n-guest",
    nickname: () => "客人",
    discovery: { byId: () => ({ addr: "127.0.0.1", port: 9 }) },
    messages: { send: () => undefined } as unknown as Messages,
    log: () => {},
  });
  // 先坐进 n-host 的 1234 桌：成绩的「来路」校验要拿 current 对。
  const orig = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ state: { tableId: "1234", rev: 1, phase: "room" }, key: "k1" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  try {
    await service.join({ tableId: "1234", token: "0123456789abcdef", host: "n-host" });
  } finally {
    globalThis.fetch = orig;
  }

  const base = { host: "n-host", tableId: "1234", multiplier: 2, landlordWin: true, seat: 1 };
  assert.equal(service.recordResult({ ...base, roundId: "1234-1", delta: 4 }, "n-host"), true);
  assert.equal(service.recordResult({ ...base, roundId: "1234-1", delta: 4 }, "n-host"), false);
  // 别的联系人冒充房主发的成绩一律不记（评审 #10）。
  assert.equal(service.recordResult({ ...base, roundId: "1234-2", delta: 99 }, "n-evil"), false);
  for (let i = 2; i <= 25; i++) service.recordResult({ ...base, roundId: `1234-${i}`, delta: 1 }, "n-host");
  const view = service.scoresView();
  assert.equal(view.me, "n-guest");
  assert.equal(view.recent.length, 20, "只留最近 20 局");
  assert.equal(view.total, 4 + 24);
  service.stop();
});

test("没有牌局时取状态回 404", async () => {
  const { service } = makeService();
  await assert.rejects(
    () => service.state(),
    (err: unknown) => errorOf(err).status === 404,
  );
  service.stop();
});

test("做客时房主回 409，最新快照要一起带回来（不然页面没法重放那一下）", async () => {
  const service = new GameService({
    nodeId: "n-guest",
    nickname: () => "客人",
    discovery: { byId: () => ({ addr: "127.0.0.1", port: 9 }) },
    messages: { send: () => undefined } as unknown as Messages,
    log: () => {},
  });
  const snapshot = { tableId: "1234", rev: 9, phase: "room" };
  const orig = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: "状态落后了，已经刷新", state: snapshot }), {
      status: 409,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  try {
    await assert.rejects(
      () => service.join({ tableId: "1234", token: "0123456789abcdef", host: "n-host" }),
      (err: unknown) => errorOf(err).status === 409 && errorOf(err).snapshot?.rev === 9,
    );
  } finally {
    globalThis.fetch = orig;
    service.stop();
  }
});
