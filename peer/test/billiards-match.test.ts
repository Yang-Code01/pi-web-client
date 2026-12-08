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

test("45 秒没人动：房主按电脑那一套替那一座摆球出杆，人一带口令回来就交还", async () => {
  const { service, clock } = makeHost();
  const opened = service.open();
  const seat = service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", nickname: "乙" });
  // 房主开球，停稳后轮到客人（自由球）；客人从此一声不响。
  let host = await service.act({ kind: "shoot", aim: { angle: Math.PI / 2, power: 0.2 } }, opened.rev);
  host = await settle(service, clock, host);
  assert.equal(host.turn, 1);
  assert.equal(host.hostTakeover, null, "刚停稳还不到托管");
  assert.equal(host.seats[1].online, true);

  // 客人最后拉了一次状态，从这一刻开始算 45 秒。
  const lan = { tableId: opened.tableId, token: opened.token, nodeId: "node-b", key: seat.key };
  service.lanState(lan);
  clock.now += 44_000;
  const waiting = await service.state();
  assert.equal(waiting.hostTakeover, null, "44 秒还在等他");
  assert.equal(waiting.seats[1].online, true);

  clock.now += 2_000;
  const taken = await service.state();
  assert.equal(taken.hostTakeover, 1, "45 秒一过房主替 1 号座打");
  assert.equal(taken.seats[1].online, false);
  assert.equal(taken.seats[0].online, true, "房主自己一直在轮询");
  assert.equal(taken.result, null, "托管不算判负，这一局接着打");
  assert.equal(taken.snapshot.phase, "placing");

  // 和电脑同一道门：先「想」1 秒，再把自由球摆上台面、aim + shoot。
  clock.now += 1_000;
  const shot = await service.state();
  assert.equal(shot.snapshot.shot, 2);
  assert.equal(shot.snapshot.phase, "rolling");
  assert.equal(shot.hostTakeover, 1, "这一杆还在滚的时候仍标着托管");

  // 客人带原口令回原座：心跳一到，托管当场交还（不用等下一次 tick）。
  const back = service.lanJoin({
    tableId: opened.tableId,
    token: opened.token,
    nodeId: "node-b",
    nickname: "乙",
    key: seat.key,
  });
  assert.equal(back.state.seat, 1);
  assert.equal(back.state.hostTakeover, null);
  assert.equal(back.state.seats[1].online, true);
});

test("托管只管轮到谁：不在轮的那一座只标离线；房主自己不动也照样被托管", async () => {
  const { service, clock } = makeHost();
  const opened = service.open();
  const seat = service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", nickname: "乙" });
  const lan = { tableId: opened.tableId, token: opened.token, nodeId: "node-b", key: seat.key };

  // 轮到房主开球、房主在轮询、客人不吭声：只标离线，不替它出杆。
  clock.now += 46_000;
  const waiting = await service.state();
  assert.equal(waiting.turn, 0);
  assert.equal(waiting.seats[1].online, false);
  assert.equal(waiting.hostTakeover, null);

  // 房主这边不拉状态（页面关了）：客人拉状态的那一台替 0 号座开球。
  clock.now += 46_000;
  const taken = service.lanState(lan);
  assert.equal(taken.hostTakeover, 0);
  assert.equal(taken.seats[0].online, false);
  assert.equal(taken.seats[1].online, true, "这一拍刚心跳过");
  clock.now += 1_000;
  const shot = service.lanState(lan);
  assert.equal(shot.snapshot.shot, 1);
  assert.equal(shot.snapshot.phase, "rolling");
});

test("60 秒球钟：在线但一直不出杆，table 自己 12% 轻推", async () => {
  const { service, clock } = makeHost();
  const opened = service.open();
  service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", nickname: "乙" });
  // 两个人都开着页面轮询，但谁都不出杆。
  for (let i = 0; i < 12; i++) {
    clock.now += 5_000;
    await service.state();
  }
  clock.now += 1_000;
  const snap = await service.state();
  assert.equal(snap.hostTakeover, null, "在线不出杆不该被 45 秒托管");
  assert.ok(snap.snapshot.shot >= 1, "60 秒球钟到 0 应该轻推");
  assert.equal(snap.snapshot.phase, "rolling");
});

test("客户端的 aim 会写进服务端快照（60 秒轻推按这个角度走）", async () => {
  const { service } = makeHost();
  const opened = service.open();
  service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", nickname: "乙" });
  const state = await service.state();
  const next = await service.act({ kind: "aim", aim: { angle: 1.1 } }, state.rev);
  assert.equal(next.snapshot.aim.angle, 1.1);
});

test("练习桌不托管；离线的那一座离开照样判房主胜，托管跟着清掉", async () => {
  const { service, clock } = makeHost();
  const solo = new BilliardsService({ nodeId: "node-solo", nickname: () => "甲", now: () => clock.now });
  solo.open({ ai: true });
  clock.now += 60_000;
  const practice = await solo.state();
  assert.equal(practice.hostTakeover, null, "电脑那一座本来就在打，没有托管");
  assert.equal(practice.seats[1].online, true);

  const opened = service.open();
  const seat = service.lanJoin({ tableId: opened.tableId, token: opened.token, nodeId: "node-b", nickname: "乙" });
  let host = await service.act({ kind: "shoot", aim: { angle: Math.PI / 2, power: 0.2 } }, opened.rev);
  host = await settle(service, clock, host);
  assert.equal(host.turn, 1);

  clock.now += 46_000;
  assert.equal((await service.state()).hostTakeover, 1);
  const left = service.lanAct({
    tableId: opened.tableId,
    token: opened.token,
    nodeId: "node-b",
    key: seat.key,
    act: { kind: "leave" },
  });
  assert.deepEqual(left.result, { winner: 0, reason: "left" });
  assert.equal(left.seats[1].left, true);
  assert.equal(left.hostTakeover, null);
  // T3 的语义不变：这一局已经结束，拿原口令也回不来。
  assert.throws(
    () =>
      service.lanJoin({
        tableId: opened.tableId,
        token: opened.token,
        nodeId: "node-b",
        nickname: "乙",
        key: seat.key,
      }),
    (err) => statusOf(err).status === 409,
  );
});
