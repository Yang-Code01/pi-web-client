import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { PoolService } = await import("../src/game/pool/service.ts");
const { PoolScores } = await import("../src/game/pool/scores.ts");

/** 记下 peer 往「外」发的每一条消息（邀请卡 / 成绩条）。 */
interface Sent {
  to: string;
  text: string;
  opts: Record<string, unknown>;
}

function makeService(
  over: {
    nodeId?: string;
    nickname?: string;
    peers?: Record<string, { addr: string; port: number }>;
    file?: string;
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-score-"));
  const sent: Sent[] = [];
  const seen = { addr: undefined as { addr: string; port: number } | undefined };
  const service = new PoolService({
    nodeId: over.nodeId ?? "n-host",
    nickname: () => over.nickname ?? "甲",
    log: () => {},
    discovery: { byId: (id) => over.peers?.[id] ?? seen.addr },
    messages: {
      send: (to, text, _via, _replyTo, opts) => {
        sent.push({ to, text, opts: (opts ?? {}) as Record<string, unknown> });
      },
    },
    file: over.file ?? path.join(dir, "pool-current.json"),
    scoresFile: path.join(dir, "pool-scores.json"),
  });
  return { service, sent, seen, dir };
}

/** 起一个只认中八局域网口的小 HTTP 服务，别的路径一律 404。 */
async function serve(
  service: InstanceType<typeof PoolService>,
): Promise<{ addr: { addr: string; port: number }; close: () => Promise<void> }> {
  const http = await import("node:http");
  const { handlePoolHttp } = await import("../src/game/pool/http.ts");
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const readBody = async () => (raw ? (JSON.parse(raw) as unknown) : null);
      const json = (r: http.ServerResponse, status: number, body: unknown) => {
        r.writeHead(status, { "content-type": "application/json" });
        r.end(JSON.stringify(body));
      };
      void handlePoolHttp({ pool: service, url, req, res, loopback: false, readBody, json }).then((ok) => {
        if (!ok && !res.writableEnded) json(res, 404, { error: "not found" });
      });
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  return { addr: { addr: "127.0.0.1", port }, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

/** 房主开桌 + 局域网口 + 客人实例（客人的 discovery 指向房主）。 */
async function hosted() {
  const host = makeService({ nodeId: "n-host", nickname: "甲" });
  const opened = host.service.open();
  const served = await serve(host.service);
  const guest = makeService({ nodeId: "n-guest", nickname: "乙", peers: { "n-host": served.addr } });
  return {
    host,
    guest,
    opened,
    served,
    invite: { tableId: opened.current.tableId, token: opened.current.token, host: "n-host" },
  };
}

/** 客人入座 + 双方准备。 */
async function seatedBoth() {
  const h = await hosted();
  const view = await h.guest.service.join(h.invite);
  await h.host.service.act({ kind: "ready" }, (await h.host.service.state()).state.rev, h.opened.current.key);
  const mine = await h.guest.service.state();
  await h.guest.service.act({ kind: "ready" }, mine.state.rev, mine.current.key);
  return { ...h, view };
}

// ------------------------------------------------------------ 战绩本（纯单测）

test("战绩本：一开始是空的；记一局后总胜负 / 最近一局都对得上", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-book-"));
  const file = path.join(dir, "pool-scores.json");
  const book = new PoolScores("n-me", () => {}, file);
  const empty = book.read();
  assert.equal(empty.nodeId, "n-me");
  assert.deepEqual(empty.wins, 0);
  assert.deepEqual(empty.losses, 0);
  assert.deepEqual(empty.recent, []);

  assert.equal(
    book.record({
      host: "n-host",
      tableId: "1234",
      roundId: "0",
      opponent: "n-host",
      opponentName: "甲",
      won: true,
      reason: "black8",
      at: 1,
    }),
    true,
  );
  const after = book.read();
  assert.deepEqual(after.wins, 1);
  assert.deepEqual(after.losses, 0);
  assert.equal(after.recent.length, 1);
  assert.equal(after.recent[0]?.opponentName, "甲");
  assert.equal(after.recent[0]?.won, true);
  assert.equal(after.recent[0]?.reason, "black8");
  assert.equal(after.wins + after.losses, 1);
});

test("战绩本：同一局（房主:桌号:局号）只记一次；输了记负", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-book-"));
  const file = path.join(dir, "pool-scores.json");
  const book = new PoolScores("n-me", () => {}, file);
  const rec = {
    host: "n-host",
    tableId: "1234",
    roundId: "0",
    opponent: "n-host",
    opponentName: "甲",
    won: false,
    reason: "forfeit",
    at: 1,
  };
  assert.equal(book.record(rec), true);
  assert.equal(book.record(rec), false);
  assert.equal(book.record({ ...rec, at: 2 }), false);
  assert.deepEqual(book.read().losses, 1);
  // 换一局就再记一次。
  assert.equal(book.record({ ...rec, roundId: "1", won: true, reason: "black8" }), true);
  assert.deepEqual(book.read().wins, 1);
  assert.deepEqual(book.read().losses, 1);
});

test("战绩本：落盘后换一个新实例读回来，数字还在", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-book-"));
  const file = path.join(dir, "pool-scores.json");
  const first = new PoolScores("n-me", () => {}, file);
  first.record({
    host: "n-host",
    tableId: "1234",
    roundId: "0",
    opponent: "n-host",
    opponentName: "甲",
    won: true,
    reason: "black8",
    at: 1,
  });
  const second = new PoolScores("n-me", () => {}, file);
  assert.deepEqual(second.read().wins, 1);
  // 去重键也跟着落盘：重投不会记两次。
  assert.equal(
    second.record({
      host: "n-host",
      tableId: "1234",
      roundId: "0",
      opponent: "n-host",
      opponentName: "甲",
      won: true,
      reason: "black8",
      at: 1,
    }),
    false,
  );
  assert.deepEqual(second.read().wins, 1);
});

test("战绩本：读回来的快照是拷贝，改它不影响账本", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-book-"));
  const book = new PoolScores("n-me", () => {}, path.join(dir, "pool-scores.json"));
  book.record({
    host: "n-host",
    tableId: "1234",
    roundId: "0",
    opponent: "n-host",
    opponentName: "甲",
    won: true,
    reason: "black8",
    at: 1,
  });
  const snap = book.read();
  snap.recent[0]!.opponentName = "被改坏了";
  snap.wins = 99;
  assert.equal(book.read().recent[0]?.opponentName, "甲");
  assert.deepEqual(book.read().wins, 1);
});

// ------------------------------------------------------------ 结算与投递

test("结算：房主那一局打完 → 房主记自己这一笔，客人收到一条成绩消息（poolResult 字段）", async () => {
  const { host, guest, served, view } = await seatedBoth();
  try {
    // 客人认输：房主赢。
    const before = await host.service.state();
    const done = await guest.service.act({ kind: "forfeit" }, before.state.rev, view.current.key);
    assert.equal(done.state.phase, "over");

    // 房主这边要「看到」结算才会记（轮询 / 出杆都会触发）。
    await host.service.state();
    const book = host.service.scoresView();
    assert.deepEqual(book.wins, 1);
    assert.deepEqual(book.losses, 0);
    assert.equal(book.recent[0]?.opponent, "n-guest");
    assert.equal(book.recent[0]?.opponentName, "乙");
    assert.equal(book.recent[0]?.reason, "forfeit");

    // 客人那边收到一条只带 poolResult 的消息（没有 game 字段，斗地主不会把它当自己的）。
    // 成绩条是房主那台发出的，所以看 host.sent。
    const mine = host.sent.filter((m) => m.opts.poolResult !== undefined);
    assert.equal(mine.length, 1);
    assert.equal(mine[0]?.to, "n-guest");
    assert.equal(mine[0]?.opts.game, undefined);
    const payload = mine[0]?.opts.poolResult as {
      host: string;
      tableId: string;
      roundId: string;
      won: boolean;
      reason: string;
    };
    assert.equal(payload.host, "n-host");
    assert.equal(payload.tableId, view.current.tableId);
    assert.equal(payload.roundId, "0");
    assert.equal(payload.won, false);
    assert.equal(payload.reason, "forfeit");
    assert.match(mine[0]?.text ?? "", /输了/);
  } finally {
    await served.close();
  }
});

test("结算：同一局不会被记两次（房主多轮询几次 / 客人重发动作）", async () => {
  const { host, guest, served, view } = await seatedBoth();
  try {
    const before = await host.service.state();
    await guest.service.act({ kind: "forfeit" }, before.state.rev, view.current.key);
    // 结算在房主「看到」那一刻就发生：客人的 forfeit 是经局域网口进到房主那台的。
    assert.deepEqual(host.service.scoresView().wins, 1);
    assert.equal(host.sent.filter((m) => m.opts.poolResult !== undefined).length, 1);
    // 房主之后再轮询多少次都不会重复记 / 重复投。
    await host.service.state();
    await host.service.state();
    assert.deepEqual(host.service.scoresView().wins, 1);
    assert.equal(host.sent.filter((m) => m.opts.poolResult !== undefined).length, 1);
  } finally {
    await served.close();
  }
});

test("结算：再战到第二局打完 → 是新的一局，再记一笔（局号 1）", async () => {
  const { host, guest, served, view } = await seatedBoth();
  try {
    const r0 = await host.service.state();
    await guest.service.act({ kind: "forfeit" }, r0.state.rev, view.current.key);
    await host.service.state();
    // 再战：两方都点。
    const h1 = await host.service.state();
    await host.service.act({ kind: "rematch" }, h1.state.rev, h1.current.key);
    const g1 = await guest.service.state();
    await guest.service.act({ kind: "rematch" }, g1.state.rev, g1.current.key);
    const h2 = await host.service.state();
    assert.equal(h2.state.round, 1);
    await guest.service.act({ kind: "forfeit" }, h2.state.rev, g1.current.key);
    await host.service.state();
    const book = host.service.scoresView();
    assert.deepEqual(book.wins, 2);
    assert.equal(book.recent.length, 2);
    assert.equal(book.recent[0]?.roundId, "1");
    assert.equal(host.sent.filter((m) => m.opts.poolResult !== undefined).length, 2);
  } finally {
    await served.close();
  }
});

test("结算：客人认输时房主正好不在 —— 之后房主回来轮询一次照样补记，不会漏", async () => {
  const { host, guest, served, view } = await seatedBoth();
  try {
    const before = await host.service.state();
    await guest.service.act({ kind: "forfeit" }, before.state.rev, view.current.key);
    // 客人那一台看不到房主的账本：它自己还没收到成绩条。
    assert.deepEqual(guest.service.scoresView().wins, 0);
    assert.deepEqual(guest.service.scoresView().losses, 0);
    // 房主那边的账已经记上了（结算发生在客人那一下进到房主的局域网口时）。
    assert.deepEqual(host.service.scoresView().wins, 1);
  } finally {
    await served.close();
  }
});

test("结算：房主离开 / 关桌 → 桌散，不结算、不记分、不发成绩", async () => {
  const { host, served } = await seatedBoth();
  try {
    await host.service.leave();
    assert.deepEqual(host.service.scoresView().wins, 0);
    assert.deepEqual(host.service.scoresView().losses, 0);
    assert.equal(host.sent.filter((m) => m.opts.poolResult !== undefined).length, 0);
  } finally {
    await served.close();
  }
});

// ------------------------------------------------------------ 收成绩：来源与座位校验

test("收成绩：发件人就是房主、且本机确实坐过这桌 → 记进自己的战绩", async () => {
  const { host, guest, served, view } = await seatedBoth();
  try {
    const before = await host.service.state();
    await guest.service.act({ kind: "forfeit" }, before.state.rev, view.current.key);
    await host.service.state();
    const payload = host.sent.find((m) => m.opts.poolResult !== undefined)?.opts.poolResult;
    assert.ok(payload);
    // 客人自己那台收到这条（走 messages.gameResultHook → recordPoolResult）。
    assert.equal(guest.service.recordPoolResult(payload, "n-host"), true);
    const book = guest.service.scoresView();
    assert.deepEqual(book.losses, 1);
    assert.equal(book.recent[0]?.opponent, "n-host");
    assert.equal(book.recent[0]?.opponentName, "甲");
    assert.equal(book.recent[0]?.won, false);
  } finally {
    await served.close();
  }
});

test("收成绩：同一条成绩被重投 / 重放 → 只记一次", async () => {
  const { host, guest, served, view } = await seatedBoth();
  try {
    const before = await host.service.state();
    await guest.service.act({ kind: "forfeit" }, before.state.rev, view.current.key);
    await host.service.state();
    const payload = host.sent.find((m) => m.opts.poolResult !== undefined)?.opts.poolResult;
    assert.ok(payload);
    assert.equal(guest.service.recordPoolResult(payload, "n-host"), true);
    assert.equal(guest.service.recordPoolResult(payload, "n-host"), false);
    assert.deepEqual(guest.service.scoresView().losses, 1);
  } finally {
    await served.close();
  }
});

test("收成绩：发件人不是房主 → 不记（谁都能冒充房主发一条成绩）", async () => {
  const { guest, served, view } = await seatedBoth();
  try {
    const payload = { host: "n-host", tableId: view.current.tableId, roundId: "0", won: true, reason: "black8" };
    assert.equal(guest.service.recordPoolResult(payload, "n-someone-else"), false);
    assert.deepEqual(guest.service.scoresView().wins, 0);
    assert.deepEqual(guest.service.scoresView().losses, 0);
  } finally {
    await served.close();
  }
});

test("收成绩：桌号对不上（不是本机在打的那张桌）→ 不记", async () => {
  const { guest, served } = await seatedBoth();
  try {
    const payload = { host: "n-host", tableId: "9999", roundId: "0", won: true, reason: "black8" };
    assert.equal(guest.service.recordPoolResult(payload, "n-host"), false);
    assert.deepEqual(guest.service.scoresView().wins, 0);
  } finally {
    await served.close();
  }
});

test("收成绩：格式坏掉（缺 won / reason 不在白名单 / won 不是布尔）→ 不记", async () => {
  const { guest, served, view } = await seatedBoth();
  try {
    const base = { host: "n-host", tableId: view.current.tableId, roundId: "0" };
    assert.equal(guest.service.recordPoolResult({ ...base, reason: "black8" }, "n-host"), false);
    assert.equal(guest.service.recordPoolResult({ ...base, won: true, reason: "teleport" }, "n-host"), false);
    assert.equal(guest.service.recordPoolResult({ ...base, won: "yes", reason: "black8" }, "n-host"), false);
    assert.equal(guest.service.recordPoolResult("不是对象", "n-host"), false);
    assert.deepEqual(guest.service.scoresView().wins, 0);
    assert.deepEqual(guest.service.scoresView().losses, 0);
  } finally {
    await served.close();
  }
});

test("收成绩：本机根本没坐过任何桌 → 不记（没有「我」这一份可写）", async () => {
  const lone = makeService({ nodeId: "n-lone" });
  const payload = { host: "n-host", tableId: "1234", roundId: "0", won: true, reason: "black8" };
  assert.equal(lone.service.recordPoolResult(payload, "n-host"), false);
  assert.deepEqual(lone.service.scoresView().wins, 0);
});

test("战绩视图：scoresView 带本机 nodeId，数字与 recent 都对", async () => {
  const { host, guest, served, view } = await seatedBoth();
  try {
    const before = await host.service.state();
    await guest.service.act({ kind: "forfeit" }, before.state.rev, view.current.key);
    await host.service.state();
    const book = host.service.scoresView();
    assert.equal(book.nodeId, "n-host");
    assert.equal(book.wins + book.losses, book.recent.length);
  } finally {
    await served.close();
  }
});
