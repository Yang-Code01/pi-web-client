import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const { BilliardsService } = await import("../src/game/billiards/service.ts");
const { handleBilliardsHttp } = await import("../src/game/billiards/http.ts");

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
  const service = new BilliardsService({ nodeId: "n-a", nickname: () => "甲" });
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
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  return { service, server, base };
}

test("本地中八口：open → state → act(shoot) → act(reset) → leave → close", async () => {
  const { server, base } = await start();
  try {
    const open = await fetch(`${base}/game/billiards/open`, { method: "POST" });
    assert.equal(open.status, 200);
    const opened = (await open.json()) as { tableId: string; rev: number; snapshot: { balls: unknown[] } };
    assert.match(opened.tableId, /^\d{4}$/);
    assert.equal(opened.snapshot.balls.length, 16);

    const state = await fetch(`${base}/game/billiards/state`);
    assert.equal(state.status, 200);
    const snapshot = (await state.json()) as { rev: number };
    assert.equal(snapshot.rev, opened.rev);

    const shoot = await fetch(`${base}/game/billiards/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ act: { kind: "shoot", aim: { angle: 0, power: 0.8 } }, rev: snapshot.rev }),
    });
    assert.equal(shoot.status, 200);
    const rolling = (await shoot.json()) as { rev: number; snapshot: { phase: string; shot: number } };
    assert.equal(rolling.snapshot.phase, "rolling");
    assert.equal(rolling.snapshot.shot, 1);

    const stale = await fetch(`${base}/game/billiards/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ act: { kind: "reset" }, rev: snapshot.rev }),
    });
    assert.equal(stale.status, 409);
    const staleBody = (await stale.json()) as { error: string; state?: { rev?: number } };
    assert.equal(typeof staleBody.error, "string");
    assert.ok(staleBody.state?.rev);

    let latest = (await (await fetch(`${base}/game/billiards/state`)).json()) as {
      rev: number;
      snapshot: { phase: string };
    };
    for (let i = 0; i < 900 && latest.snapshot.phase === "rolling"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      latest = (await (await fetch(`${base}/game/billiards/state`)).json()) as typeof latest;
    }
    assert.equal(latest.snapshot.phase, "aim");
    const reset = await fetch(`${base}/game/billiards/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ act: { kind: "reset" }, rev: latest.rev }),
    });
    assert.equal(reset.status, 200);
    const resetBody = (await reset.json()) as { snapshot: { shot: number; phase: string } };
    assert.equal(resetBody.snapshot.shot, 0);
    assert.equal(resetBody.snapshot.phase, "aim");

    assert.equal((await fetch(`${base}/game/billiards/leave`, { method: "POST" })).status, 200);
    assert.equal((await fetch(`${base}/game/billiards/state`)).status, 404);
    // 已经离开再关桌：和斗地主一样 409「你没有开桌」，不是悄悄成功。
    assert.equal((await fetch(`${base}/game/billiards/close`, { method: "POST" })).status, 409);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("请求体：没 rev 的 act、不是对象的 act 都 400；不认识的路径交回上层（404）", async () => {
  const { server, base } = await start();
  try {
    await fetch(`${base}/game/billiards/open`, { method: "POST" });
    const missingRev = await fetch(`${base}/game/billiards/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ act: { kind: "reset" } }),
    });
    assert.equal(missingRev.status, 400);

    const badAct = await fetch(`${base}/game/billiards/act`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ act: "shoot", rev: 0 }),
    });
    assert.equal(badAct.status, 400);

    const wrongMethod = await fetch(`${base}/game/billiards/open`);
    assert.equal(wrongMethod.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
