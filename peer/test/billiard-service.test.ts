// 台球服务的「一人一张桌」规则：本机开着桌时加入别人的桌，页面必须看到别人的那张。
// 房主那一端用本地 HTTP 桩代替（只回固定快照），不需要真的起一个 peer。
import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { BilliardService } from "../src/billiard/service.ts";

const TOKEN = "0123456789abcdef";
const HOST_ID = "host-1";

/** 假装房主的 peer：/join 与 /state 回同一份快照，/leave 记一笔 */
async function stubHost(tableId: string) {
  const seen: string[] = [];
  const snap = {
    tableId,
    host: HOST_ID,
    hostName: "甲",
    guest: "me",
    guestName: "我",
    seat: "guest",
    turn: "host",
    phase: "playing",
    practice: false,
    rev: 1,
    shotsPerPlayer: 8,
    scores: { host: 0, guest: 0 },
    used: { host: 0, guest: 0 },
    result: null,
    tablePhase: "ready",
    balls: [],
    white: null,
    exits: [],
    aim: null,
    shot: null,
  };
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${new URL(req.url ?? "/", "http://x").pathname}`);
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(snap));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { seen, port, close: () => new Promise<void>((r) => server.close(() => r())) };
}

function service(port: number) {
  return new BilliardService({
    nodeId: "me",
    nickname: "我",
    send: () => ({ ok: true }),
    peers: () => [{ nodeId: HOST_ID, nickname: "甲", addr: "127.0.0.1", port }],
    timeoutMs: 2000,
  });
}

test("本机开着桌时加入别人的桌：state() 看到的是别人那张", async () => {
  const host = await stubHost("2602");
  try {
    const svc = service(host.port);
    svc.open(true);
    assert.equal((await svc.state())?.tableId !== "2602", true, "先确认本机的桌还在");
    const snap = await svc.join({ host: HOST_ID, tableId: "2602", token: TOKEN });
    assert.equal(snap.tableId, "2602");
    const after = await svc.state();
    assert.equal(after?.tableId, "2602", "加入后不能再返回本机那张旧桌");
    assert.equal(after?.seat, "guest");
  } finally {
    await host.close();
  }
});

test("加入后再开自己的桌：先退掉远桌的座位", async () => {
  const host = await stubHost("2602");
  try {
    const svc = service(host.port);
    await svc.join({ host: HOST_ID, tableId: "2602", token: TOKEN });
    const mine = svc.open(false);
    assert.equal(mine.seat, "host");
    const after = await svc.state();
    assert.notEqual(after?.tableId, "2602");
    // leave 是后台发的，给它一拍
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(host.seen.includes("POST /peer/billiard/leave"), `房主应当收到退座：${host.seen.join(", ")}`);
  } finally {
    await host.close();
  }
});

test("加入码形状不对时不打网络", async () => {
  const host = await stubHost("2602");
  try {
    const svc = service(host.port);
    await assert.rejects(() => svc.join({ host: HOST_ID, tableId: "26", token: TOKEN }));
    await assert.rejects(() => svc.join({ host: HOST_ID, tableId: "2602", token: "zz" }));
    assert.deepEqual(host.seen, []);
  } finally {
    await host.close();
  }
});
