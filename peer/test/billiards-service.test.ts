import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-peer-billiards-"));
process.env.PI_PEER_STATE = tmp;

const { BilliardsService } = await import("../src/billiards/service.ts");
const { GRACE_MS, OFFLINE_MS } = await import("../src/billiards/room.ts");
const { SHOT_TIMEOUT_MS } = await import("../src/billiards/table.ts");
import type { Messages } from "../src/messages.ts";
import type { BilliardsWireState } from "../src/billiards/room.ts";

type Service = InstanceType<typeof BilliardsService>;

function makeService(nodeId = "n-host", now?: () => number) {
  const sent: unknown[][] = [];
  const service = new BilliardsService({
    nodeId,
    nickname: () => "房主",
    discovery: { byId: () => null },
    messages: { send: (...args: unknown[]) => sent.push(args) } as unknown as Messages,
    log: () => {},
    ...(now ? { now } : {}),
  });
  return { service, sent };
}

const errorOf = (err: unknown): { status?: number; snapshot?: Partial<BilliardsWireState> } =>
  typeof err === "object" && err !== null ? (err as { status?: number; snapshot?: Partial<BilliardsWireState> }) : {};

const tick = (service: Service): void => {
  (service as unknown as { tick(): void }).tick();
};

const clearScores = (): void => {
  fs.rmSync(path.join(tmp, "billiards", "scores.json"), { force: true });
};

/** 开桌 + 双方准备，返回已开打的联机桌面与客人口令。 */
async function startedRoom(service: Service) {
  const cur = service.open();
  await service.join({ kind: "billiards", tableId: cur.tableId, token: cur.token, host: "n-host" });
  const guest = service.lanJoin({
    tableId: cur.tableId,
    token: cur.token,
    nodeId: "n-guest",
    nickname: "乙",
  });
  const key = guest.key ?? "";
  let state = guest.state;
  state = (await service.act({ kind: "ready", on: true }, state.rev, state.roundId)).state;
  state = service.lanAct({
    tableId: cur.tableId,
    token: cur.token,
    nodeId: "n-guest",
    key,
    act: { kind: "ready", on: true },
    rev: state.rev,
    roundId: state.roundId,
  });
  return { cur, key, state };
}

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

  let stale: ReturnType<typeof errorOf> = {};
  await assert.rejects(
    () => service.act({ kind: "ready", on: true }, 1, state.roundId),
    (err: unknown) => {
      stale = errorOf(err);
      return stale.status === 409;
    },
  );
  assert.equal(stale.snapshot?.rev, state.rev, "409 要带最新快照");
  assert.throws(
    () =>
      service.lanAct({
        tableId: current.tableId,
        token: current.token,
        nodeId: "n-guest",
        key,
        act: { kind: "ready", on: true },
        rev: state.rev - 1,
        roundId: state.roundId,
      }),
    (err: unknown) => {
      const e = errorOf(err);
      return e.status === 409 && e.snapshot?.rev === state.rev;
    },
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

test("中八：掉线先暂停，重连恢复计时；宽限超时判负并结算", async () => {
  clearScores();
  const NOW = 1_800_000_000_000;
  let now = NOW;
  const { service, sent } = makeService("n-host", () => now);
  const { cur, key, state: started } = await startedRoom(service);
  assert.equal(started.deadlineAt, NOW + SHOT_TIMEOUT_MS);

  // 客人停止心跳超过 OFFLINE_MS → tick 检测到掉线并暂停
  now += OFFLINE_MS + 500;
  tick(service);
  let paused = (await service.state()).state;
  assert.equal(paused.paused, true);
  assert.equal(paused.seats[1].online, false);
  assert.equal(paused.deadlineAt, null);
  assert.equal(paused.graceDeadlineAt, now + GRACE_MS);

  // 暂停期间出杆被拒 409，并返回最新快照
  let blocked: ReturnType<typeof errorOf> = {};
  await assert.rejects(
    () =>
      service.act(
        { kind: "shot", params: { aim: 0, power: 0.5, spinX: 0, spinY: 0, elevation: 0 } },
        paused.rev,
        paused.roundId,
      ),
    (err: unknown) => {
      blocked = errorOf(err);
      return blocked.status === 409;
    },
  );
  assert.equal(blocked.snapshot?.paused, true);
  assert.equal(blocked.snapshot?.rev, paused.rev);

  // 客人在宽限内回来轮询 → 恢复在线、恢复出杆 deadline
  paused = service.lanState({
    tableId: cur.tableId,
    token: cur.token,
    nodeId: "n-guest",
    key,
  });
  assert.equal(paused.paused, false);
  assert.equal(paused.graceDeadlineAt, null);
  assert.equal(paused.seats[1].online, true);
  assert.ok(paused.deadlineAt !== null && paused.deadlineAt > now);

  // 再次掉线直到 60 秒宽限到点 → 判掉线方负
  now += OFFLINE_MS + 500;
  tick(service);
  paused = (await service.state()).state;
  assert.equal(paused.paused, true);
  assert.ok(paused.graceDeadlineAt !== null);
  now = (paused.graceDeadlineAt ?? now) + 1;
  tick(service);
  const ended = (await service.state()).state;
  assert.equal(ended.phase, "ended");
  assert.equal(ended.winner, 0);
  assert.equal(ended.winReason, "timeout");
  assert.equal(ended.paused, false);
  assert.equal(ended.graceDeadlineAt, null);

  const scores = service.scoresView();
  assert.equal(scores.recent.length, 1);
  assert.equal(scores.recent[0].won, true);
  assert.equal(scores.recent[0].opponent, "乙");
  assert.ok(
    sent.some((m) => (m[4] as { gameResult?: { kind?: string } })?.gameResult?.kind === "billiards"),
    "宽限判负也要把成绩寄给客人",
  );
  service.stop();
});

test("中八：出杆超时按未进球换手，不计犯规", async () => {
  const NOW = 1_800_000_000_000;
  let now = NOW;
  const { service } = makeService("n-host", () => now);
  const { cur, key, state: started } = await startedRoom(service);
  const deadline = started.deadlineAt;
  assert.ok(deadline !== null && deadline > now);

  // 客人在截止前 100ms 还有心跳，确保掉线检测不会抢先触发暂停
  now = deadline - 100;
  service.lanState({ tableId: cur.tableId, token: cur.token, nodeId: "n-guest", key });
  now = deadline + 1;
  tick(service);

  const s = (await service.state()).state;
  assert.equal(s.phase, "aiming");
  assert.equal(s.turn, 1);
  assert.equal(s.ballInHand, false);
  assert.equal(s.lastShot?.shooter, 0);
  assert.deepEqual(s.lastShot?.potted, []);
  assert.equal(s.lastShot?.foul, null);
  assert.ok(s.deadlineAt !== null && s.deadlineAt > now);
  assert.ok(s.rev > started.rev);
  service.stop();
});

test("中八：结束时单方准备不开下一局，双方确认后开下一局并轮换先手", async () => {
  clearScores();
  const NOW = 1_800_000_000_000;
  let now = NOW;
  const { service } = makeService("n-host", () => now);
  const { cur, key, state: started } = await startedRoom(service);
  assert.equal(started.first, 0);
  assert.equal(started.turn, 0);
  assert.equal(started.roundId, `${cur.tableId}-1`);

  // 房主认输结束第一局
  let state = (await service.act({ kind: "resign" }, started.rev, started.roundId)).state;
  assert.equal(state.phase, "ended");
  assert.equal(state.winner, 1);
  assert.equal(state.score[1], 1);
  const endedRound = state.roundId;

  // 只有房主准备 → 不起下一局
  state = (await service.act({ kind: "ready", on: true }, state.rev, state.roundId)).state;
  assert.equal(state.phase, "ended");
  assert.equal(state.roundId, endedRound);
  assert.equal(state.seats[0].ready, true);
  assert.equal(state.seats[1].ready, false);

  // 客人也确认 → 开下一局，先手从 0 轮到 1
  now += 1000;
  state = service.lanAct({
    tableId: cur.tableId,
    token: cur.token,
    nodeId: "n-guest",
    key,
    act: { kind: "ready", on: true },
    rev: state.rev,
    roundId: state.roundId,
  });
  assert.equal(state.phase, "aiming");
  assert.equal(state.roundId, `${cur.tableId}-2`);
  assert.equal(state.first, 1);
  assert.equal(state.turn, 1);
  assert.equal(state.winner, null);
  assert.equal(state.seats[0].ready, false);
  assert.equal(state.seats[1].ready, false);
  assert.deepEqual(state.score, [0, 1]);

  // 结算只记一次，不因双方准备重复记账
  assert.equal(service.scoresView().recent.length, 1);
  service.stop();
});

test("中八：房主离开桌散，客人拿到 410，本机位置清掉", async () => {
  const { service } = makeService();
  const { cur, key } = await startedRoom(service);
  assert.deepEqual(await service.leave(), { ok: true });

  assert.throws(
    () => service.lanState({ tableId: cur.tableId, token: cur.token, nodeId: "n-guest", key }),
    (err: unknown) => errorOf(err).status === 410,
  );
  assert.throws(
    () =>
      service.lanAct({
        tableId: cur.tableId,
        token: cur.token,
        nodeId: "n-guest",
        key,
        act: { kind: "ready", on: true },
        rev: 0,
      }),
    (err: unknown) => errorOf(err).status === 410,
  );
  await assert.rejects(
    () => service.state(),
    (err: unknown) => errorOf(err).status === 404,
  );
  service.stop();
});

test("中八：练习成绩不入库，AI 成绩去重入库并支持清空", () => {
  clearScores();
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
