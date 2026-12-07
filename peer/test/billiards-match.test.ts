import test from "node:test";
import assert from "node:assert/strict";

const { BilliardsService } = await import("../src/game/billiards/service.ts");

interface SentCard {
  to: string;
  text: string;
  game: unknown;
}

function makeHost(clock = { now: 1_000_000 }): {
  service: InstanceType<typeof BilliardsService>;
  clock: { now: number };
  sent: SentCard[];
} {
  const sent: SentCard[] = [];
  const messages = {
    send: (to: string, text: string, _via?: unknown, _replyTo?: unknown, opts?: { game?: unknown }) => {
      sent.push({ to, text, game: opts?.game });
    },
  };
  const service = new BilliardsService({
    nodeId: "node-host",
    nickname: () => "甲",
    messages,
    now: () => clock.now,
  });
  return { service, clock, sent };
}

function statusOf(err: unknown): { status?: number; message?: string; state?: { rev?: number; turn?: number } } {
  return typeof err === "object" && err !== null
    ? (err as { status?: number; message?: string; state?: { rev?: number; turn?: number } })
    : {};
}

/** 出杆后按 16ms 一帧把球推到停稳，返回最后的状态。 */
async function settle(
  service: InstanceType<typeof BilliardsService>,
  clock: { now: number },
  state: { snapshot: { phase: string } },
) {
  let current = state;
  for (let i = 0; i < 2_000 && current.snapshot.phase === "rolling"; i++) {
    clock.now += 16;
    current = await service.state();
  }
  return current;
}

test("邀请：卡片带 kind:billiards 与桌号 / 令牌 / 房主，正文给旧客户端看的是「中八」", () => {
  const { service, sent } = makeHost();
  const opened = service.open();
  const out = service.invite(["node-b", "group-1"]);
  assert.deepEqual(out, { ok: true, sent: 2, failed: [] });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].to, "node-b");
  assert.match(sent[0].text, /邀请你来打中八/);
  const card = sent[0].game as { kind: string; tableId: string; token: string; host: string; hostName: string };
  assert.equal(card.kind, "billiards");
  assert.equal(card.tableId, opened.tableId);
  assert.equal(card.token, opened.token);
  assert.equal(card.host, "node-host");
  assert.equal(card.hostName, "甲");
});

test("邀请：没开桌就邀请 409；一张都没发出去时 400 并说明原因", () => {
  const { service } = makeHost();
  assert.throws(
    () => service.invite(["node-b"]),
    (err) => {
      assert.equal(statusOf(err).status, 409);
      return true;
    },
  );
  service.open();
  const broken = new BilliardsService({
    nodeId: "node-host",
    nickname: () => "甲",
    messages: {
      send: () => {
        throw new Error("对方不在线");
      },
    } as never,
  });
  broken.open();
  assert.throws(
    () => broken.invite(["node-b"]),
    (err) => {
      const e = statusOf(err);
      assert.equal(e.status, 400);
      assert.match(String(e.message), /一张都没发出去/);
      return true;
    },
  );
});

test("加入自己的桌：斗地主邀请卡 400、令牌不对 403，号与令牌都对自己坐回 0 号座", async () => {
  const { service } = makeHost();
  const opened = service.open();
  await assert.rejects(
    service.join({ tableId: opened.tableId, token: opened.token, host: "node-host", kind: "doudizhu" }),
    (err) => {
      assert.equal(statusOf(err).status, 400);
      return true;
    },
  );
  await assert.rejects(
    service.join({ tableId: opened.tableId, token: "0123456789abcdef", host: "node-host", kind: "billiards" }),
    (err) => {
      assert.equal(statusOf(err).status, 403);
      return true;
    },
  );
  const joined = await service.join({
    tableId: opened.tableId,
    token: opened.token,
    host: "node-host",
    kind: "billiards",
  });
  assert.equal(joined.seat, 0);
  assert.equal(joined.role, "host");
});

test("客房：第二个座位发一把 16 位口令，重连必须带原口令（不带/带错都 403），第三个人坐满 409", () => {
  const { service } = makeHost();
  const opened = service.open();
  const seat = service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", nickname: "乙" });
  assert.match(seat.key, /^[0-9a-f]{16}$/);
  assert.equal(seat.state.seat, 1);
  assert.equal(seat.state.role, "guest");
  assert.equal(seat.state.seats.length, 2);

  assert.throws(
    () => service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-b" }),
    (err) => {
      assert.equal(statusOf(err).status, 403);
      return true;
    },
  );
  const again = service.lanJoin({
    tableId: opened.tableId,
    token: opened.token,
    nodeId: "node-b",
    key: seat.key,
  });
  assert.equal(again.key, seat.key);
  assert.equal(again.state.seat, 1);

  assert.throws(
    () =>
      service.lanJoin({
        tableId: opened.tableId,
        token: opened.token,
        nodeId: "node-b",
        key: "ffffffffffffffff",
      }),
    (err) => {
      assert.equal(statusOf(err).status, 403);
      return true;
    },
  );
  assert.throws(
    () => service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-c", nickname: "丙" }),
    (err) => {
      assert.equal(statusOf(err).status, 409);
      return true;
    },
  );
});

test("先后手：一杆停稳才换手，没轮到的打 409；座位口令不对看不到状态", async () => {
  const { service, clock } = makeHost();
  const opened = service.open();
  const seat = service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", nickname: "乙" });

  let host = await service.act({ kind: "shoot", aim: { angle: Math.PI / 2, power: 0.2 } }, opened.rev);
  assert.equal(host.turn, 0, "出杆的那一下还没换手");
  host = await settle(service, clock, host);
  assert.equal(host.snapshot.phase, "placing");
  assert.equal(host.turn, 1);
  assert.equal(host.seats[1].seat, 1);

  await assert.rejects(service.act({ kind: "shoot", aim: { angle: 0, power: 0.4 } }, host.rev), (err) => {
    assert.equal(statusOf(err).status, 409);
    return true;
  });
  assert.throws(
    () =>
      service.lanState({
        tableId: opened.tableId,
        token: opened.token,
        nodeId: "node-b",
        key: "ffffffffffffffff",
      }),
    (err) => {
      assert.equal(statusOf(err).status, 403);
      return true;
    },
  );

  // 轮到客人：先摆自由球，再出杆；他的杆经房主的 lanAct 进桌，杆数接着往前走。
  let guest = service.lanAct({
    tableId: opened.tableId,
    token: opened.token,
    nodeId: "node-b",
    key: seat.key,
    act: { kind: "place", x: 0, y: 0 },
    rev: host.rev,
  });
  guest = service.lanAct({
    tableId: opened.tableId,
    token: opened.token,
    nodeId: "node-b",
    key: seat.key,
    act: { kind: "shoot", aim: { angle: Math.PI, power: 0.1 } },
    rev: guest.rev,
  });
  assert.equal(guest.snapshot.shot, 2);
  guest = await settle(service, clock, guest);
  assert.equal(guest.turn, 0);
  // 落伍的 rev 一律 409 并带上最新一杆：谁也别想拿旧快照顶两次。
  assert.throws(
    () =>
      service.lanAct({
        tableId: opened.tableId,
        token: opened.token,
        nodeId: "node-b",
        key: seat.key,
        act: { kind: "shoot", aim: { angle: 0, power: 0.5 } },
        rev: guest.rev - 1,
      }),
    (err) => {
      const e = statusOf(err);
      assert.equal(e.status, 409);
      assert.equal(e.state?.rev, guest.rev);
      return true;
    },
  );
});

test("客人离开：这一局判房主胜、座位留着，之后双方都不能再出杆", async () => {
  const { service } = makeHost();
  const opened = service.open();
  const seat = service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", nickname: "乙" });
  const left = service.lanAct({
    tableId: opened.tableId,
    token: opened.token,
    nodeId: "node-b",
    key: seat.key,
    act: { kind: "leave" },
  });
  assert.deepEqual(left.result, { winner: 0, reason: "left" });
  assert.equal(left.seats[1].left, true);
  assert.equal(left.seats[1].nickname, "乙");

  const host = await service.state();
  assert.deepEqual(host.result, { winner: 0, reason: "left" });
  await assert.rejects(service.act({ kind: "shoot", aim: { angle: 0, power: 0.3 } }, host.rev), (err) => {
    assert.equal(statusOf(err).status, 409);
    return true;
  });
});

test("房主关桌 / 离开：客人 410「桌主已离开」，30 秒后墓碑过期变 404", async () => {
  const { service, clock } = makeHost();
  const opened = service.open();
  service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", nickname: "乙" });
  service.close();

  assert.throws(
    () => service.lanState({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", key: "" }),
    (err) => {
      const e = statusOf(err);
      assert.equal(e.status, 410);
      assert.match(String(e.message), /桌主已离开/);
      return true;
    },
  );
  clock.now += 31_000;
  assert.throws(
    () => service.lanState({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", key: "" }),
    (err) => {
      assert.equal(statusOf(err).status, 404);
      return true;
    },
  );

  // 房主 leave 等于关桌：重开一张，客人照样收到 410。
  const reopened = service.open();
  service.lanJoin({ tableId: reopened.tableId, token: reopened.token, nodeId: "node-b", nickname: "乙" });
  await service.leave();
  assert.throws(
    () => service.lanState({ tableId: reopened.tableId, token: reopened.token, nodeId: "node-b", key: "" }),
    (err) => {
      assert.equal(statusOf(err).status, 410);
      return true;
    },
  );
  assert.throws(
    () => service.close(),
    (err) => statusOf(err).status === 409,
  );
});
