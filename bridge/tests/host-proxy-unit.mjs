/**
 * 壳 → 脑 的 HTTP 转发（`BrainProxy`）。
 *
 * 用户报的「内网通里点视频进度条会卡住」里有一条坑：浏览器把旧的 Range 请求掐掉后，
 * 壳的 `res` 已经关了，但转发没有跟着把去脑的 `up` 请求销毁 —— 脑的 `/api/peer/file`
 * 永远收不到 `res` 的 close，对 peer 的那条读流就 paused 在那儿不退。这里钉住两件事：
 * 正常响应照常转，浏览器半路断开时脑那头能收到 close。
 */
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { BrainProxy } from "../src/host/proxy.ts";

const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

const closeAll = async (...servers) => {
  for (const s of servers) {
    s.closeAllConnections?.();
    s.close();
  }
  await new Promise((r) => setTimeout(r, 20));
};

/** 等一个 Promise 在 ms 内 resolve；超时返回 false。 */
const within = (promise, ms) =>
  Promise.race([promise.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), ms))]);

test("正常响应原样转给浏览器（状态、头、body 都在）", async () => {
  const brain = http.createServer((req, res) => {
    res.writeHead(201, { "content-type": "application/json", "x-brain": "ok" });
    res.end(JSON.stringify({ hello: req.url }));
  });
  const brainPort = await listen(brain);
  const proxy = new BrainProxy({ targetPort: () => brainPort, log: () => {} });
  const host = http.createServer((req, res) => proxy.handle(req, res));
  const hostPort = await listen(host);
  try {
    const res = await fetch(`http://127.0.0.1:${hostPort}/api/echo?x=1`);
    assert.equal(res.status, 201);
    assert.equal(res.headers.get("x-brain"), "ok");
    assert.deepEqual(await res.json(), { hello: "/api/echo?x=1" });
  } finally {
    await closeAll(host, brain);
  }
});

test("浏览器半路断开时，壳把到脑的上游请求也掐掉（脑收到 res close）", async () => {
  let resolveClosed;
  const brainClosed = new Promise((resolve) => {
    resolveClosed = resolve;
  });
  const brain = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "video/mp4" });
    res.on("close", () => resolveClosed());
    const chunk = Buffer.alloc(64 * 1024, 1);
    const timer = setInterval(() => {
      if (!res.destroyed) res.write(chunk);
    }, 10);
    res.on("close", () => clearInterval(timer));
  });
  const brainPort = await listen(brain);
  const proxy = new BrainProxy({ targetPort: () => brainPort, log: () => {} });
  const host = http.createServer((req, res) => proxy.handle(req, res));
  const hostPort = await listen(host);
  try {
    let sawChunk;
    const gotChunk = new Promise((resolve) => {
      sawChunk = resolve;
    });
    const req = http.request({ host: "127.0.0.1", port: hostPort, path: "/api/peer/file?id=x" }, (res) => {
      res.once("data", () => {
        sawChunk();
        res.destroy();
        req.destroy();
      });
    });
    req.on("error", () => {});
    req.end();
    assert.equal(await within(gotChunk, 1500), true, "浏览器没收到第一段数据");
    assert.equal(await within(brainClosed, 1500), true, "浏览器断开后脑的响应没收到 close —— 上游没被掐断");
  } finally {
    await closeAll(host, brain);
  }
});
