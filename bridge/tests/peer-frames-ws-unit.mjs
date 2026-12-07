/**
 * 中八滚球帧的 WS 路由（#943，bridge/src/peer-frames-ws.ts）：真起两条 HTTP 服务 —— 一条扮演本机 peer
 * 往 `/game/billiards/frames` 写 NDJSON，一条是桥的 `/peer-ws` —— 用真 WS 客户端走完升级、转发、断流重连。
 *
 * 跑法：node --experimental-strip-types --test bridge/tests/peer-frames-ws-unit.mjs
 */
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { WebSocket } from "ws";
import { PeerFramesHub } from "../src/peer-frames-ws.ts";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 扮演本机 peer：滚球时每 16ms 写一帧；`endAfter` 那次请求写够就断（模拟 peer 重启）。 */
function fakePeer() {
  const state = { closed: 0, streams: 0, frames: 0 };
  const server = http.createServer((req, res) => {
    if (req.url !== "/game/billiards/frames") {
      res.writeHead(404).end();
      return;
    }
    state.streams += 1;
    const first = state.streams === 1;
    res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" });
    const timer = setInterval(() => {
      state.frames += 1;
      const frame = {
        tableId: "1234",
        rev: 5,
        shot: 1,
        t: Date.now(),
        phase: "rolling",
        balls: [{ number: 0, x: state.frames, y: 0, z: 28.6, potted: false }],
      };
      res.write(`${JSON.stringify(frame)}\n`);
      // 第一条流故意断掉一次：桥应当自己重连，页面那边不该觉得断了。
      if (first && state.frames >= 4) {
        clearInterval(timer);
        res.end();
      }
    }, 16);
    req.on("close", () => {
      clearInterval(timer);
      state.closed += 1;
    });
  });
  return { server, state };
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return port;
}

/** 桥：一条只认 `/peer-ws` 的升级口，其余路径一律断（真实实现里那是会话总线）。 */
async function startBridge(peerPort, opts = {}) {
  const hub = new PeerFramesHub({
    open: (signal) => fetch(`http://127.0.0.1:${peerPort}/game/billiards/frames`, { signal }),
    authorized: (cookie) => Boolean(cookie && cookie.includes("sid=ok")),
    retryMs: 50,
    ...opts,
  });
  const server = http.createServer((req, res) => {
    res.writeHead(404).end();
  });
  server.on("upgrade", (req, socket, head) => {
    if (hub.claim(req, socket, head)) return;
    socket.destroy();
  });
  const port = await listen(server);
  return { hub, server, port };
}

function connect(port, path = "/peer-ws", cookie = "sid=ok") {
  return new WebSocket(`ws://127.0.0.1:${port}${path}`, cookie ? { headers: { cookie } } : {});
}

function inbox(ws) {
  const messages = [];
  ws.on("message", (data) => {
    try {
      messages.push(JSON.parse(data.toString()));
    } catch {
      messages.push(null);
    }
  });
  return messages;
}

async function until(predicate, ms = 2000) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (predicate()) return true;
    await sleep(10);
  }
  return false;
}

test("桥的 /peer-ws：没 cookie 就 401，认领了才转发帧，别的路径照旧留给会话总线", async () => {
  const peer = fakePeer();
  const peerPort = await listen(peer.server);
  const bridge = await startBridge(peerPort);
  try {
    const denied = connect(bridge.port, "/peer-ws", null);
    const status = await new Promise((resolve) => {
      denied.on("unexpected-response", (_req, res) => resolve(res.statusCode));
      denied.on("error", () => resolve(0));
      denied.on("open", () => resolve(200));
    });
    assert.equal(status, 401);

    // `/ws` 不是这条口的：真实现里交给会话总线，这里就是「没被认领 → 关掉」。
    const other = connect(bridge.port, "/ws");
    const closedCode = await new Promise((resolve) => {
      other.on("close", (code) => resolve(code));
      other.on("error", () => resolve(-1));
    });
    assert.notEqual(closedCode, 0, "`/ws` 不该被这条口接走");

    assert.equal(peer.state.streams, 0, "没人连着就不该去拉 peer 的帧流");
  } finally {
    bridge.hub.close();
    bridge.server.close();
    peer.server.close();
  }
});

test("桥的 /peer-ws：帧按 NDJSON 转成 gameFrame 推下来，peer 断流自己重连，最后一个人走就停止拉流", async () => {
  const peer = fakePeer();
  const peerPort = await listen(peer.server);
  const bridge = await startBridge(peerPort);
  const client = connect(bridge.port);
  const messages = inbox(client);
  try {
    await new Promise((resolve) => client.on("open", resolve));
    assert.ok(await until(() => messages.length >= 6), "应当收到 6 条以上 gameFrame");
    for (const msg of messages) {
      assert.equal(msg.type, "gameFrame");
      assert.equal(msg.frame.tableId, "1234");
      assert.equal(msg.frame.rev, 5);
      assert.equal(msg.frame.phase, "rolling");
      assert.equal(msg.frame.balls.length, 1);
    }
    const first = messages[0].frame.balls[0].x;
    const last = messages[messages.length - 1].frame.balls[0].x;
    assert.ok(last > first, "球位在往前推进");

    // 第一条流被 peer 断掉之后，桥自己重连：消息继续来，客户端不用重订阅。
    assert.ok(await until(() => peer.state.streams >= 2, 3000), "peer 断流后桥应当重连");
    const before = messages.length;
    assert.ok(await until(() => messages.length > before + 2, 3000), "重连后帧继续");

    client.close();
    assert.ok(await until(() => peer.state.closed >= 1, 3000), "最后一个订阅者断开后要停止拉流");
  } finally {
    bridge.hub.close();
    bridge.server.close();
    peer.server.close();
  }
});
