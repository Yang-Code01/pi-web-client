import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { PoolService } = await import("../src/game/pool/service.ts");
const { handlePoolHttp } = await import("../src/game/pool/http.ts");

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

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-http-"));
  const service = new PoolService({
    nodeId: "n-host",
    nickname: () => "甲",
    log: () => {},
    file: path.join(dir, "c.json"),
    discovery: { byId: () => null },
    messages: { send: () => {} },
  });
  let loopback = true;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const claimed = await handlePoolHttp({ pool: service, url, req, res, loopback, readBody, json });
    if (!claimed) json(res, 404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  return {
    base,
    setLoopback(value: boolean) {
      loopback = value;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const SHOT = { kind: "shoot", dirX: 1, dirY: 0, power: 50, tipX: 0, tipY: 0 };

test("本机中八口：open → state → act(shoot) → close，409 把最新快照一起带回来", async () => {
  const { base, close } = await start();
  try {
    const open = await fetch(`${base}/pool/open`, { method: "POST" });
    assert.equal(open.status, 200);
    const opened = (await open.json()) as {
      current: { tableId: string; token: string; role: string; key: string };
      state: { rev: number; balls: unknown[]; phase: string };
    };
    assert.match(opened.current.tableId, /^\d{4}$/);
    assert.match(opened.current.token, /^[0-9a-f]{16}$/);
    assert.match(opened.current.key, /^[0-9a-f]{16}$/);
    assert.equal(opened.current.role, "host");
    assert.equal(opened.state.balls.length, 16);
    assert.equal(opened.state.phase, "waiting");

    const state = await fetch(`${base}/pool/state`);
    assert.equal(state.status, 200);
    const latest = (await state.json()) as { state: { rev: number } };
    assert.equal(latest.state.rev, opened.state.rev);

    const shoot = await fetch(`${base}/pool/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ act: SHOT, rev: opened.state.rev, key: opened.current.key }),
    });
    assert.equal(shoot.status, 200);
    const rolled = (await shoot.json()) as { state: { rev: number; shot: { seq: number; by: number } | null } };
    assert.equal(rolled.state.rev, opened.state.rev + 1);
    assert.equal(rolled.state.shot?.seq, 1);
    assert.equal(rolled.state.shot?.by, 0);

    // 同一个 rev 再发一次：幂等，不再算一遍物理。
    const replay = await fetch(`${base}/pool/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ act: SHOT, rev: opened.state.rev, key: opened.current.key }),
    });
    assert.equal(replay.status, 200);
    const replayed = (await replay.json()) as { state: { rev: number; shot: { seq: number } | null } };
    assert.equal(replayed.state.rev, rolled.state.rev);
    assert.equal(replayed.state.shot?.seq, 1);

    // 拿旧 rev 发一个别的动作：409，body 里带着最新快照。
    const stale = await fetch(`${base}/pool/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        act: { kind: "place", x: 200, y: 100 },
        rev: opened.state.rev - 1,
        key: opened.current.key,
      }),
    });
    assert.equal(stale.status, 409);
    const staleBody = (await stale.json()) as { error: string; state?: { rev?: number; tableId?: string } };
    assert.equal(typeof staleBody.error, "string");
    assert.equal(staleBody.state?.rev, rolled.state.rev);
    assert.equal(staleBody.state?.tableId, opened.current.tableId);

    // 座位口令不对：403。
    const forged = await fetch(`${base}/pool/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ act: SHOT, rev: rolled.state.rev, key: "ffffffffffffffff" }),
    });
    assert.equal(forged.status, 403);

    assert.equal((await fetch(`${base}/pool/close`, { method: "POST" })).status, 200);
    assert.equal((await fetch(`${base}/pool/state`)).status, 404);
  } finally {
    await close();
  }
});

test("请求体：缺 rev / act 不是对象 / 读不出请求体都 400；方法与路径对不上交回上层（404）", async () => {
  const { base, close } = await start();
  try {
    await fetch(`${base}/pool/open`, { method: "POST" });
    const post = (body: string) =>
      fetch(`${base}/pool/act`, { method: "POST", headers: { "content-type": "application/json" }, body });

    assert.equal((await post(JSON.stringify({ act: SHOT }))).status, 400);
    assert.equal((await post(JSON.stringify({ act: "shoot", rev: 0 }))).status, 400);
    assert.equal((await post("not json at all")).status, 400);

    assert.equal((await fetch(`${base}/pool/open`)).status, 404);
    assert.equal((await fetch(`${base}/pool/nope`)).status, 404);
  } finally {
    await close();
  }
});

test("非回环：一律 403，不泄漏牌局", async () => {
  const { base, close, setLoopback } = await start();
  try {
    setLoopback(false);
    for (const p of ["/pool/state", "/pool/open", "/pool/act"]) {
      const res = await fetch(`${base}${p}`, { method: p === "/pool/state" ? "GET" : "POST" });
      assert.equal(res.status, 403);
      assert.equal(((await res.json()) as { error: string }).error, "只对回环开放");
    }
    // 别的路径不归中八管，仍然交回上层。
    assert.equal((await fetch(`${base}/game/state`)).status, 404);
  } finally {
    await close();
  }
});
