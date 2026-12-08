import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { BilliardsService } = await import("../src/game/billiards/service.ts");
const { handleBilliardsHttp } = await import("../src/game/billiards/http.ts");

type Service = InstanceType<typeof BilliardsService>;
type State = Awaited<ReturnType<Service["state"]>>;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(raw) });
  res.end(raw);
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(raw || "{}");
}

function serve(service: Service) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const claimed = await handleBilliardsHttp({
      billiards: service,
      url,
      req,
      res,
      loopback: true,
      readBody,
      json,
    });
    if (!claimed) json(res, 404, { error: "not found" });
  });
  return new Promise<{ server: http.Server; port: number }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      resolve({ server, port: address.port });
    });
  });
}

async function settle(host: Service, clock: { now: number }, from: State): Promise<State> {
  let current = from;
  for (let i = 0; i < 2_000 && current.snapshot.phase === "rolling"; i++) {
    clock.now += 16;
    current = await host.state();
  }
  assert.notEqual(current.snapshot.phase, "rolling", "球应该在 32 秒模拟内停稳");
  return current;
}

function statusOf(err: unknown): number | undefined {
  return typeof err === "object" && err !== null ? (err as { status?: number }).status : undefined;
}

test("两台 peer：邀请卡加入 → 双方看到同一张桌 → 各出一杆 → 离开判负、关桌 410", async () => {
  const clock = { now: 1_000_000 };
  const scoreDir = mkdtempSync(join(tmpdir(), "pi-billiards-remote-scores-"));
  const sent: { to: string; text: string; game: Record<string, unknown> }[] = [];
  const host = new BilliardsService({
    nodeId: "node-host",
    nickname: () => "甲",
    now: () => clock.now,
    scorePath: join(scoreDir, "host.json"),
    messages: {
      send: (
        to: string,
        text: string,
        _via?: unknown,
        _replyTo?: unknown,
        opts?: { game?: Record<string, unknown>; gameResult?: Record<string, unknown> },
      ) => {
        // 邀请卡挂在 game 上、中八成绩条挂在 gameResult 上，这里两份都收。
        sent.push({ to, text, game: (opts?.game ?? opts?.gameResult ?? {}) as Record<string, unknown> });
      },
    } as never,
  });
  const guest = new BilliardsService({
    nodeId: "node-b",
    nickname: () => "乙",
    now: () => clock.now,
    scorePath: join(scoreDir, "guest.json"),
    discovery: {
      byId: (id: string) => (id === "node-host" ? { addr: "127.0.0.1", port: hostPort } : null),
    } as never,
  });
  let hostPort = 0;
  const hostServer = await serve(host);
  hostPort = hostServer.port;

  try {
    const opened = host.open();
    const out = host.invite(["node-b"]);
    assert.deepEqual(out, { ok: true, sent: 1, failed: [] });
    assert.equal(sent[0].game.kind, "billiards");
    assert.match(sent[0].text, /邀请你来打中八/);

    // 客人从邀请卡加入：请求先到本机 peer，再由它出站到房主，带回座位口令。
    const joinedGuest = await guest.join(sent[0].game);
    assert.equal(joinedGuest.tableId, opened.tableId);
    assert.equal(joinedGuest.seat, 1);
    assert.equal(joinedGuest.role, "guest");

    const hostView = await host.state();
    const guestView = await guest.state();
    assert.equal(guestView.rev, hostView.rev);
    assert.deepEqual(guestView.snapshot.balls, hostView.snapshot.balls);
    assert.deepEqual(
      guestView.seats.map((seat) => seat.nickname),
      ["甲", "乙"],
    );

    // 房主一杆：客人从本机 peer 读到同一张桌上的同一杆。
    const afterHostShot = await host.act({ kind: "shoot", aim: { angle: Math.PI / 2, power: 0.2 } }, hostView.rev);
    assert.equal(afterHostShot.snapshot.shot, 1);
    const guestSawShot = await guest.state();
    assert.equal(guestSawShot.rev, afterHostShot.rev);
    assert.equal(guestSawShot.snapshot.phase, "rolling");
    const settled = await settle(host, clock, afterHostShot);
    assert.equal(settled.turn, 1);
    const guestAfterSettle = await guest.state();
    assert.equal(guestAfterSettle.rev, settled.rev);
    assert.equal(guestAfterSettle.snapshot.phase, "placing");

    // 客人的一杆：先摆自由球，再出杆，照样三跳回房主，杆数与回合都落在房主进程里。
    const placed = await guest.act({ kind: "place", x: 0, y: 0 }, guestAfterSettle.rev);
    assert.equal(placed.snapshot.phase, "aim");
    const afterGuestShot = await guest.act({ kind: "shoot", aim: { angle: Math.PI, power: 0.1 } }, placed.rev);
    assert.equal(afterGuestShot.snapshot.shot, 2);
    const hostSawGuestShot = await host.state();
    assert.equal(hostSawGuestShot.rev, afterGuestShot.rev);
    const settledAgain = await settle(host, clock, hostSawGuestShot);
    assert.equal(settledAgain.turn, 0);

    // 旧 rev 不许重放，409 里带最新快照让页面跟上。
    await assert.rejects(guest.act({ kind: "shoot", aim: { angle: 0, power: 0.5 } }, settledAgain.rev - 1), (err) => {
      assert.equal(statusOf(err), 409);
      const state = (err as { state?: State }).state;
      assert.equal(state?.rev, settledAgain.rev);
      return true;
    });

    // 拿 nodeId 冒充客人、不带口令直接打房主的局域网口：403。
    const seat = settledAgain.seats[1];
    assert.equal(seat.nodeId, "node-b");
    const forged = await fetch(
      `http://127.0.0.1:${hostPort}/peer/game/billiards/state?tableId=${opened.tableId}&token=${opened.token}&nodeId=node-b&key=ffffffffffffffff`,
    );
    assert.equal(forged.status, 403);

    // 客人离开：房主判这一局房主胜，座位留着且标记离开；客人的本机座位清掉。
    await guest.leave();
    const hostAfterLeave = await host.state();
    assert.deepEqual(hostAfterLeave.result, { winner: 0, reason: "left" });
    assert.equal(hostAfterLeave.seats[1].left, true);
    await assert.rejects(guest.state(), (err) => statusOf(err) === 404);
    await assert.rejects(guest.act({ kind: "shoot", aim: { angle: 0, power: 0.3 } }, hostAfterLeave.rev), (err) => {
      assert.equal(statusOf(err), 404);
      return true;
    });

    // 战绩（#946）：房主这一场记一胜，成绩条投给客人；客人只认「坐过这张桌 + 发件人是房主」的成绩。
    assert.equal(host.scoresView().wins, 1);
    assert.equal(host.scoresView().losses, 0);
    const card = sent.at(-1);
    assert.ok(card);
    assert.equal(card.to, "node-b");
    assert.equal(card.game.kind, "billiards");
    assert.equal(card.game.seat, 1);
    assert.equal(card.game.reason, "left");
    assert.match(card.text, /^中八成绩：你输给 甲（对手离开）$/);
    assert.equal(guest.recordResult(card.game, "node-host"), true);
    assert.equal(guest.scoresView().losses, 1);
    // 同一条成绩重投一次不再加一场（host:tableId:roundId 去重）。
    assert.equal(guest.recordResult(card.game, "node-host"), true);
    assert.equal(guest.scoresView().losses, 1);
    // 冒充房主发来的成绩不写。
    assert.equal(guest.recordResult({ ...card.game, roundId: "ffffffffffff" }, "node-evil"), false);
    assert.equal(guest.scoresView().losses, 1);

    // 房主关桌：客人拿着旧邀请卡再进就是 410「桌主已离开」，不是悄悄重开。
    host.close();
    await assert.rejects(guest.join(sent[0].game), (err) => {
      const status = statusOf(err);
      assert.equal(status, 410);
      assert.match(String((err as Error).message), /桌主已离开/);
      return true;
    });

    // 斗地主邀请卡不会被中八口吃下。
    await assert.rejects(guest.join({ ...sent[0].game, kind: "doudizhu" }), (err) => statusOf(err) === 400);
  } finally {
    await new Promise<void>((resolve) => hostServer.server.close(() => resolve()));
    rmSync(scoreDir, { recursive: true, force: true });
  }
});

test("两台 peer：房主不在网上时客人加入 503，不会留半个座位", async () => {
  const guest = new BilliardsService({
    nodeId: "node-b",
    nickname: () => "乙",
    discovery: { byId: () => null } as never,
  });
  await assert.rejects(
    guest.join({
      kind: "billiards",
      tableId: "1234",
      token: "0123456789abcdef",
      host: "node-host",
    }),
    (err) => {
      assert.equal(statusOf(err), 503);
      return true;
    },
  );
  await assert.rejects(guest.state(), (err) => statusOf(err) === 404);
});

test("两台 peer：客人重连回原座（同一把口令），第三个人坐满 409", async () => {
  const clock = { now: 1_000_000 };
  const host = new BilliardsService({ nodeId: "node-host", nickname: () => "甲", now: () => clock.now });
  const hostServer = await serve(host);
  const deps = (nodeId: string, nickname: string) => ({
    nodeId,
    nickname: () => nickname,
    now: () => clock.now,
    discovery: {
      byId: (id: string) => (id === "node-host" ? { addr: "127.0.0.1", port: hostServer.port } : null),
    } as never,
  });
  const guest = new BilliardsService(deps("node-b", "乙"));
  const third = new BilliardsService(deps("node-c", "丙"));
  try {
    const opened = host.open();
    const invite = { kind: "billiards", tableId: opened.tableId, token: opened.token, host: "node-host" };
    await guest.join(invite);
    const reconnected = await guest.join(invite);
    assert.equal(reconnected.seat, 1);
    assert.equal(reconnected.seats.length, 2);
    // 知道 nodeId 但没有座位口令：不能把别人的座位拿走（D516）。
    assert.throws(
      () => host.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-b" }),
      (err) => statusOf(err) === 403,
    );
    assert.throws(
      () =>
        host.lanJoin({
          tableId: opened.tableId,
          token: opened.token,
          nodeId: "node-b",
          key: "0000000000000000",
        }),
      (err) => statusOf(err) === 403,
    );
    await assert.rejects(third.join(invite), (err) => statusOf(err) === 409);
  } finally {
    await new Promise<void>((resolve) => hostServer.server.close(() => resolve()));
  }
});

test("客人座位口令落盘：peer 重启后还能拿原口令回原座", async () => {
  const clock = { now: 1_000_000 };
  const dir = mkdtempSync(join(tmpdir(), "pi-billiards-"));
  const storePath = join(dir, "guest.json");
  const host = new BilliardsService({ nodeId: "node-host", nickname: () => "甲", now: () => clock.now });
  const hostServer = await serve(host);
  const deps = {
    nodeId: "node-b",
    nickname: () => "乙",
    now: () => clock.now,
    storePath,
    discovery: {
      byId: (id: string) => (id === "node-host" ? { addr: "127.0.0.1", port: hostServer.port } : null),
    } as never,
  };
  try {
    const opened = host.open();
    const invite = { kind: "billiards", tableId: opened.tableId, token: opened.token, host: "node-host" };
    const guest = new BilliardsService(deps);
    await guest.join(invite);

    // 模拟客人这台 peer 重启：新的 service 只从落盘口令恢复。
    const restarted = new BilliardsService(deps);
    const state = await restarted.state();
    assert.equal(state.seat, 1);
    assert.equal(state.seats.length, 2);
    assert.equal(state.role, "guest");
  } finally {
    await new Promise<void>((resolve) => hostServer.server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("两台 peer：客人这台不轮询 45 秒，房主托管替它出杆；带原口令回来就交还", async () => {
  const clock = { now: 1_000_000 };
  const host = new BilliardsService({ nodeId: "node-host", nickname: () => "甲", now: () => clock.now });
  const hostServer = await serve(host);
  const guest = new BilliardsService({
    nodeId: "node-b",
    nickname: () => "乙",
    now: () => clock.now,
    discovery: {
      byId: (id: string) => (id === "node-host" ? { addr: "127.0.0.1", port: hostServer.port } : null),
    } as never,
  });
  try {
    const opened = host.open();
    const invite = { kind: "billiards", tableId: opened.tableId, token: opened.token, host: "node-host" };
    await guest.join(invite);

    // 房主开球，停稳后轮到客人（自由球）。
    const hostView = await host.state();
    const afterBreak = await host.act({ kind: "shoot", aim: { angle: Math.PI / 2, power: 0.2 } }, hostView.rev);
    const settled = await settle(host, clock, afterBreak);
    assert.equal(settled.turn, 1);
    assert.equal(settled.hostTakeover, null);

    // 客人这台不再轮询（页面关了 / peer 没了）：45 秒后房主替它摆球出杆。
    clock.now += 46_000;
    const taken = await host.state();
    assert.equal(taken.hostTakeover, 1);
    assert.equal(taken.seats[1].online, false);
    assert.equal(taken.result, null);
    clock.now += 1_000;
    const shot = await host.state();
    assert.equal(shot.snapshot.shot, 2);
    assert.equal(shot.snapshot.phase, "rolling");

    // 客人带原口令回原座：托管交还，页面又能自己出杆。
    const back = await guest.join(invite);
    assert.equal(back.seat, 1);
    assert.equal(back.hostTakeover, null);
    assert.equal(back.seats[1].online, true);
  } finally {
    await new Promise<void>((resolve) => hostServer.server.close(() => resolve()));
  }
});
