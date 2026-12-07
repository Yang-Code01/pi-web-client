import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { handlePoolHttp } from "../src/game/pool/http.ts";
import { PoolService } from "../src/game/pool/service.ts";
import type { PoolInvite, PoolResultPayload } from "../src/game/pool/card.ts";

/**
 * #951：联机那一段落在服务层 —— 邀请卡怎么发、客人怎么出站找房主、
 * 房主那台的局域网入口怎么鉴权、房主走了客人看到什么。
 *
 * 权威始终在房主进程内存里；这里起真的 HTTP 服务当「房主那台 peer」，客人经 `discovery` 找过去。
 */

interface ErrShape {
  status?: number;
  message?: string;
  state?: { rev?: number; tableId?: string; shot?: { seq: number } | null };
}

function errOf(err: unknown): ErrShape {
  return typeof err === "object" && err !== null ? (err as ErrShape) : {};
}

interface Sent {
  to: string;
  text: string;
  opts?: { pool?: PoolInvite; poolResult?: PoolResultPayload };
}

function makeService(
  over: {
    nodeId?: string;
    nickname?: string;
    addr?: { addr: string; port: number };
    peers?: Record<string, { addr: string; port: number }>;
    file?: string;
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-lan-"));
  const logs: string[] = [];
  const sent: Sent[] = [];
  const clock = { now: 1_700_000_000_000 };
  // discovery 读一个可变的盒子：测试中途换「房主那台」的端口时不用重建服务。
  const seen = { addr: over.addr ?? null };
  const service = new PoolService({
    nodeId: over.nodeId ?? "n-host",
    nickname: () => over.nickname ?? "甲",
    log: (msg) => logs.push(msg),
    now: () => clock.now,
    file: over.file ?? path.join(dir, "pool-current.json"),
    // discovery 按 nodeId 认人：测试里可以拿 peers 模拟「同时知道两台房主」。
    discovery: { byId: (id: string) => over.peers?.[id] ?? seen.addr },
    messages: {
      send(to, text, _via, _replyTo, opts) {
        sent.push({ to, text, opts });
      },
    },
  });
  return { service, logs, sent, clock, dir, seen };
}

/** 把一台 `PoolService` 起成真的 HTTP 服务（房主那台 peer 的局域网入口）。 */
async function serve(service: PoolService) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const body = Buffer.concat(chunks).toString("utf8");
      const json = (r: http.ServerResponse, status: number, data: unknown) => {
        r.writeHead(status, { "content-type": "application/json" });
        r.end(JSON.stringify(data));
      };
      const readBody = async () => {
        if (!body) return null;
        try {
          return JSON.parse(body) as Record<string, unknown>;
        } catch {
          return null;
        }
      };
      void handlePoolHttp({ pool: service, url, req, res, loopback: false, readBody, json }).then((claimed) => {
        if (!claimed) json(res, 404, { error: "not found" });
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { server, addr: { addr: "127.0.0.1", port } };
}

const SHOT = { kind: "shoot", dirX: 1, dirY: 0, power: 30, tipX: 0, tipY: 0 } as const;

/** 房主开桌并把局域网入口起起来：返回房主、客人两台服务与邀请卡。 */
async function hosted() {
  const host = makeService({ nodeId: "n-host", nickname: "甲" });
  const opened = host.service.open();
  const { server, addr } = await serve(host.service);
  const guest = makeService({ nodeId: "n-guest", nickname: "乙", addr });
  return {
    host,
    guest,
    opened,
    server,
    addr,
    invite: {
      tableId: opened.current.tableId,
      token: opened.current.token,
      host: "n-host",
      hostName: "甲",
    },
  };
}

/** 双方都点准备：返回开打后的权威快照。 */
async function bothReady(
  host: PoolService,
  guest: PoolService,
  guestView: { state: { rev: number }; current: { key?: string } },
) {
  const hostView = await host.state();
  await host.act({ kind: "ready" }, hostView.state.rev, hostView.current.key);
  // 房主那一下把 rev 推进了一格：客人要点之前先轮询一次（页面也是这么做的）。
  const fresh = await guest.state();
  return guest.act({ kind: "ready" }, fresh.state.rev, guestView.current.key);
}

// ---------------------------------------------------------------- 邀请

test("邀请：发给指定的人，消息上挂独立的 pool 字段，正文是给旧版本看的一句话", () => {
  const { service, sent } = makeService({ nodeId: "n-host", nickname: "甲" });
  const opened = service.open();

  const reply = service.invite(["n-guest", "n-other"]);
  assert.deepEqual(reply, { ok: true, sent: 2, failed: [] });
  assert.deepEqual(
    sent.map((m) => m.to),
    ["n-guest", "n-other"],
  );
  for (const m of sent) {
    assert.equal(m.text, "甲 邀请你来打中八");
    // 独立字段：不是斗地主的 `game`。
    assert.equal(m.opts?.pool?.tableId, opened.current.tableId);
    assert.equal(m.opts?.pool?.token, opened.current.token);
    assert.equal(m.opts?.pool?.host, "n-host");
    assert.equal(m.opts?.pool?.hostName, "甲");
    assert.equal("game" in (m.opts ?? {}), false);
  }
});

test("邀请：没开桌不能邀请（409）；一张都没发出去算失败（400）", () => {
  const { service } = makeService();
  assert.throws(
    () => service.invite(["n-guest"]),
    (err) => errOf(err).status === 409,
  );

  const broken = new PoolService({
    nodeId: "n-host",
    nickname: () => "甲",
    log: () => {},
    discovery: { byId: () => null },
    messages: {
      send() {
        throw new Error("对方不在线");
      },
    },
  });
  broken.open();
  assert.throws(
    () => broken.invite(["n-guest"]),
    (err) => errOf(err).status === 400 && /没发出去/.test(errOf(err).message ?? ""),
  );
});

// ---------------------------------------------------------------- 加入

test("加入：客人经三跳通路坐上房主的桌，拿到自己的座位口令，权威快照来自房主", async () => {
  const { host, guest, opened, server, invite } = await hosted();
  try {
    const joined = await guest.service.join(invite);
    assert.equal(joined.current.role, "guest");
    assert.equal(joined.current.host, "n-host");
    assert.equal(joined.current.tableId, opened.current.tableId);
    assert.match(joined.current.key ?? "", /^[0-9a-f]{16}$/);
    assert.notEqual(joined.current.key, opened.current.key, "两座口令不同");
    assert.equal(joined.state.seats[0]?.nodeId, "n-host");
    assert.equal(joined.state.seats[1]?.nodeId, "n-guest");
    assert.equal(joined.state.rackSeed, opened.state.rackSeed, "同一个摆球种子 → 同一个摆法");
    assert.equal(joined.state.phase, "ready", "坐满两座：双方各点准备才开打");
    // 客人落盘：刷新页面还能回到这张桌。
    const saved = JSON.parse(fs.readFileSync(path.join(guest.dir, "pool-current.json"), "utf8")) as Record<
      string,
      unknown
    >;
    assert.equal(saved.role, "guest");
    assert.equal(saved.key, joined.current.key);
    void host;
  } finally {
    server.close();
  }
});

test("加入：邀请卡格式不对 400；已经坐在别人的桌上再点另一张邀请卡 → 先退旧桌", async () => {
  const { host, guest, server, invite, addr } = await hosted();
  try {
    await assert.rejects(
      () => guest.service.join({ tableId: "12", token: "x", host: "n-host" }),
      (err) => errOf(err).status === 400,
    );
    await guest.service.join(invite);

    const other = makeService({ nodeId: "n-host2", nickname: "丙" });
    const opened2 = other.service.open();
    const served2 = await serve(other.service);
    try {
      // 同一个 nodeId 的新服务实例（模拟刷新页面）：落盘里还坐着第一张桌。
      const again = makeService({
        nodeId: "n-guest",
        nickname: "乙",
        peers: { "n-host": addr, "n-host2": served2.addr },
        file: path.join(guest.dir, "pool-current.json"),
      });
      again.service.start();
      const moved = await again.service.join({
        tableId: opened2.current.tableId,
        token: opened2.current.token,
        host: "n-host2",
      });
      assert.equal(moved.current.host, "n-host2");
      // 旧桌那一座已经空出来了（空位在快照里是一个 nodeId 为空的占位）。
      const old = await host.service.state();
      assert.equal(old.state.seats[1]?.nodeId, "");
      assert.equal(old.state.phase, "waiting");
    } finally {
      served2.server.close();
    }
  } finally {
    server.close();
  }
});

test("加入：自己开着桌时不能进别人的桌（409）", async () => {
  const { guest, server, invite } = await hosted();
  try {
    guest.service.open();
    await assert.rejects(
      () => guest.service.join(invite),
      (err) => errOf(err).status === 409,
    );
  } finally {
    server.close();
  }
});

test("加入：邀请卡指向本机自己开的桌 → 不用出站，直接坐回去", async () => {
  const { service } = makeService({ nodeId: "n-host", nickname: "甲" });
  const opened = service.open();
  const joined = await service.join({
    tableId: opened.current.tableId,
    token: opened.current.token,
    host: "n-host",
  });
  assert.equal(joined.current.role, "host");
  assert.equal(joined.state.tableId, opened.current.tableId);
});

// ---------------------------------------------------------------- 对局

test("对局：双方各点准备 → 房主开球 → 客人出一杆，两端看到同一份权威快照", async () => {
  const { host, guest, server, invite } = await hosted();
  try {
    const joined = await guest.service.join(invite);
    const ready = await bothReady(host.service, guest.service, joined);
    assert.equal(ready.state.phase, "aiming");
    assert.equal(ready.state.turn, 0, "房主开球");

    const hostView = await host.service.state();
    assert.equal(hostView.state.turn, 0);
    const hostShot = await host.service.act(SHOT, hostView.state.rev, hostView.current.key);
    assert.equal(hostShot.state.shot?.seq, 1);
    assert.equal(hostShot.state.shot?.by, 0);

    const mine = await guest.service.act(SHOT, hostShot.state.rev, joined.current.key);
    assert.equal(mine.state.shot?.seq, 2);
    assert.equal(mine.state.shot?.by, 1);
    // 权威在房主：客人拿到的球位与房主那边逐位相同。
    assert.deepEqual(mine.state.balls, (await host.service.state()).state.balls);
  } finally {
    server.close();
  }
});

test("对局：不是自己回合 / 版本落后 / 口令不对都被房主拒（409 带最新快照 / 403）", async () => {
  const { host, guest, server, invite } = await hosted();
  try {
    const joined = await guest.service.join(invite);
    const ready = await bothReady(host.service, guest.service, joined);
    const hostKey = (await host.service.state()).current.key!;

    // 不是自己回合：房主开球，客人先出杆。
    await assert.rejects(
      () => guest.service.act(SHOT, ready.state.rev, joined.current.key),
      (err) => {
        const e = errOf(err);
        assert.equal(e.status, 409);
        assert.equal(e.state?.rev, ready.state.rev);
        return true;
      },
    );

    // 版本落后：房主先打了一杆，客人还拿旧 rev。
    const hostShot = await host.service.act(SHOT, ready.state.rev, hostKey);
    assert.equal(hostShot.state.shot?.seq, 1);
    await assert.rejects(
      () => guest.service.act(SHOT, ready.state.rev, joined.current.key),
      (err) => errOf(err).status === 409 && errOf(err).state?.rev === hostShot.state.rev,
    );

    // 口令不对：客人的 nodeId 是公开的，但口令只有他自己有。
    await assert.rejects(
      () => guest.service.act(SHOT, hostShot.state.rev, "ffffffffffffffff"),
      (err) => errOf(err).status === 403,
    );

    // 换成自己的口令、跟着最新 rev：这一杆才生效。
    const mine = await guest.service.act(SHOT, hostShot.state.rev, joined.current.key);
    assert.equal(mine.state.shot?.seq, 2);
  } finally {
    server.close();
  }
});

test("对局：同一杆只下发一次 —— 客人报出自己看过第几杆，没看过的才带 shot", async () => {
  const { host, guest, server, invite } = await hosted();
  try {
    const joined = await guest.service.join(invite);
    const ready = await bothReady(host.service, guest.service, joined);
    const hostKey = (await host.service.state()).current.key!;
    const shot = await host.service.act(SHOT, ready.state.rev, hostKey);
    assert.equal(shot.state.shot?.seq, 1);

    // 第一次轮询：没看过 → 带。
    const first = await guest.service.state(0);
    assert.equal(first.state.shot?.seq, 1);
    // 看过之后：不再带（不会重复播放）。
    const again = await guest.service.state(1);
    assert.equal(again.state.shot, null);
    // 不报 = 什么都没看过。
    assert.equal((await guest.service.state()).state.shot?.seq, 1);
  } finally {
    server.close();
  }
});

test("房主走了：客人拿到 410「房主已离开」，本机残留的座位清掉，不结算", async () => {
  const { host, guest, server, invite } = await hosted();
  try {
    const joined = await guest.service.join(invite);
    assert.equal(joined.state.phase, "ready");
    await host.service.leave();

    await assert.rejects(
      () => guest.service.state(),
      (err) => {
        const e = errOf(err);
        assert.equal(e.status, 410);
        assert.match(e.message ?? "", /房主已离开/);
        return true;
      },
    );
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(guest.dir, "pool-current.json"), "utf8")), {});
    // 房主那台自己也回到大厅。
    await assert.rejects(
      () => host.service.state(),
      (err) => errOf(err).status === 404,
    );
  } finally {
    server.close();
  }
});

test("房主进程重启：客人同样拿到 410（不是干等），不结算", async () => {
  const { guest, server, invite, addr } = await hosted();
  try {
    await guest.service.join(invite);
    // 房主那台重启：内存里的桌没了，换一台同 nodeId 的新实例（落盘里的房主桌按规矩作废）。
    const revived = makeService({ nodeId: "n-host", nickname: "甲", addr });
    revived.service.start();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // 新实例接着用客人的 discovery 指向的那个端口，但内存里没有那张桌。
    const next = await serve(revived.service);
    guest.seen.addr = next.addr;
    try {
      await assert.rejects(
        () => guest.service.state(),
        (err) => errOf(err).status === 410,
      );
    } finally {
      next.server.close();
    }
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------- 局域网入口（房主侧）

test("局域网入口：桌号 / 桌令牌 / 座位口令都要对；已有人坐的座位不带原口令不能抢（403）", async () => {
  const { host, server } = await hosted();
  try {
    const opened = await host.service.state();
    const { tableId, token } = opened.current;

    assert.throws(
      () => host.service.lanJoin({ tableId: "0000", token, nodeId: "n-x" }),
      (err) => errOf(err).status === 404,
    );
    assert.throws(
      () => host.service.lanJoin({ tableId, token: "ffffffffffffffff", nodeId: "n-x" }),
      (err) => errOf(err).status === 403,
    );
    assert.throws(
      () => host.service.lanJoin({ tableId, token }),
      (err) => errOf(err).status === 400,
    );

    const seated = host.service.lanJoin({ tableId, token, nodeId: "n-guest", nickname: "乙" });
    assert.match(seated.key, /^[0-9a-f]{16}$/);
    assert.equal(seated.state.seats[1]?.nodeId, "n-guest");

    // 同一个 nodeId 再 join（断线重连）：带原口令才行。
    assert.throws(
      () => host.service.lanJoin({ tableId, token, nodeId: "n-guest", nickname: "乙" }),
      (err) => errOf(err).status === 403,
    );
    const back = host.service.lanJoin({ tableId, token, nodeId: "n-guest", nickname: "乙", key: seated.key });
    assert.equal(back.key, seated.key);

    // 拉状态 / 出杆都要座位口令。
    assert.throws(
      () => host.service.lanState({ tableId, token, nodeId: "n-guest" }),
      (err) => errOf(err).status === 403,
    );
    assert.throws(
      () => host.service.lanState({ tableId, token, nodeId: "n-guest", key: "ffffffffffffffff" }),
      (err) => errOf(err).status === 403,
    );
    assert.equal(host.service.lanState({ tableId, token, nodeId: "n-guest", key: seated.key }).tableId, tableId);
  } finally {
    server.close();
  }
});

test("局域网入口：出杆必须带整数 rev；准备 / 离开这类房间态动作可以不带", async () => {
  const { host, server } = await hosted();
  try {
    const opened = await host.service.state();
    const { tableId, token } = opened.current;
    const hostKey = opened.current.key!;
    const guest = host.service.lanJoin({ tableId, token, nodeId: "n-guest", nickname: "乙" });
    host.service.lanAct({ tableId, token, nodeId: "n-host", key: hostKey, act: { kind: "ready" } });
    const ready = host.service.lanAct({ tableId, token, nodeId: "n-guest", key: guest.key, act: { kind: "ready" } });
    assert.equal(ready.phase, "aiming");

    assert.throws(
      () => host.service.lanAct({ tableId, token, nodeId: "n-host", key: hostKey, act: SHOT }),
      (err) => errOf(err).status === 400,
    );
    assert.throws(
      () => host.service.lanAct({ tableId, token, nodeId: "n-host", key: hostKey, act: SHOT, rev: "abc" }),
      (err) => errOf(err).status === 400,
    );
    const shot = host.service.lanAct({ tableId, token, nodeId: "n-host", key: hostKey, act: SHOT, rev: ready.rev });
    assert.equal(shot.shot?.seq, 1);
    // 打到一半离开不带 rev 也行：判本局负（#952）。
    const left = host.service.lanAct({ tableId, token, nodeId: "n-guest", key: guest.key, act: { kind: "leave" } });
    assert.equal(left.phase, "over");
    assert.deepEqual(left.result, { winner: 0, reason: "forfeit" });
  } finally {
    server.close();
  }
});

test("局域网入口：房主关掉的桌回 410（不是 404），好让客人知道是「散了」", async () => {
  const { host, server } = await hosted();
  try {
    const opened = await host.service.state();
    const { tableId, token } = opened.current;
    const guest = host.service.lanJoin({ tableId, token, nodeId: "n-guest", nickname: "乙" });
    host.service.close();

    assert.throws(
      () => host.service.lanState({ tableId, token, nodeId: "n-guest", key: guest.key }),
      (err) => errOf(err).status === 410,
    );
    // 桌号不对仍然是 404。
    assert.throws(
      () => host.service.lanState({ tableId: "0000", token, nodeId: "n-guest", key: guest.key }),
      (err) => errOf(err).status === 404,
    );
  } finally {
    server.close();
  }
});
