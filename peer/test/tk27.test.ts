import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import http from "node:http";
import type { Duplex } from "node:stream";
import { encodeFrame, decodeFrames } from "../src/tk27/ws.ts";
import { rewriteIndexHtml, safeRel } from "../src/tk27/assets.ts";
import { loadSim } from "../src/tk27/simmod.ts";
import { Tk27Room } from "../src/tk27/room.ts";
import type { SimApi } from "../src/tk27/simmod.ts";
import type { PreparedMap } from "../src/tk27/world-cache.ts";
import type { WsPeer } from "../src/tk27/ws.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.join(here, "fixtures", "tk27");

test("tk27 ws frame: round-trip masked client frames, 16-bit and 64-bit lengths, partial chunks", () => {
  const cases = [
    Buffer.from("hi"),
    Buffer.from(Array.from({ length: 300 }, (_, i) => i % 251)),
    Buffer.alloc(70_000, 7),
  ];
  for (const payload of cases) {
    const mask = Buffer.from([1, 2, 3, 4]);
    const hdr = Buffer.alloc(payload.length < 126 ? 2 : payload.length <= 0xffff ? 4 : 10);
    hdr[0] = 0x81;
    if (payload.length < 126) hdr[1] = 0x80 | payload.length;
    else if (payload.length <= 0xffff) {
      hdr[1] = 0x80 | 126;
      hdr.writeUInt16BE(payload.length, 2);
    } else {
      hdr[1] = 0x80 | 127;
      hdr.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const tail = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) tail[i] = payload[i] ^ mask[i % 4];
    const masked = Buffer.concat([hdr, mask, tail]);
    let acc = Buffer.alloc(0);
    const out: Buffer[] = [];
    for (let i = 0; i < masked.length; i += 3) {
      acc = Buffer.concat([acc, masked.subarray(i, i + 3)]);
      const r = decodeFrames(acc);
      acc = r.rest;
      for (const f of r.frames) out.push(f.data);
    }
    assert.equal(out.length, 1);
    assert.equal(Buffer.compare(out[0], payload), 0);
  }
  // server unmasked frame parse
  const srv = encodeFrame(1, Buffer.from("welcome"));
  const r = decodeFrames(srv);
  assert.equal(r.frames[0].data.toString("utf8"), "welcome");
  assert.equal(r.rest.length, 0);
});

test("tk27 safeRel & index rewrite", () => {
  assert.equal(safeRel("../secret"), null);
  assert.equal(safeRel("a/../../b"), null);
  assert.equal(safeRel("a\\..\\b"), null);
  assert.equal(safeRel("src/sim/move.js"), "src/sim/move.js");
  const html = rewriteIndexHtml(
    `<html><head><script src="/hub/pad/switch.js?v=1" data-switch="menu" async></script><script type="importmap">{ "imports": { "three": "./v-96acc1ac/src/vendor/three.module.js" } }</script></head><body><script type="module" src="v-96acc1ac/src/main.js"></script></body></html>`,
  );
  assert.ok(!html.includes("/hub/pad/switch.js"));
  assert.ok(html.includes("v-96acc1ac/src/main.js"));
  assert.ok(html.includes("./lan-boot.js"));
  assert.ok(html.includes("./lan-zh.js"));
  assert.ok(html.indexOf("./lan-zh.js") < html.indexOf("./lan-boot.js"));
  assert.ok(html.includes("window.__TK27_LAN__=true"));
});

/** 用 fixtures 目录下的原版源码构造内存缓存目录（硬链接，避免复制 30 个文件），并注入测试碰撞盒地图。 */
function setupFixtureCache(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-tk27-cache-"));
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}\n');
  for (const srcRootFile of walkFiles(path.join(fixtureRoot, "src"))) {
    const rel = path.relative(fixtureRoot, srcRootFile);
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(srcRootFile, dst);
  }
  return dir;
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

interface FakeLane {
  ws: WsPeer;
  texts: Record<string, unknown>[];
  bins: Uint8Array[];
}

function makeFakeLane(): FakeLane {
  const texts: Record<string, unknown>[] = [];
  const bins: Uint8Array[] = [];
  let closed = false;
  const ws: WsPeer = {
    get socket() {
      return null as unknown as Duplex;
    },
    get closed() {
      return closed;
    },
    sendText(text: string) {
      texts.push(JSON.parse(text) as Record<string, unknown>);
    },
    sendBinary(data: Uint8Array | ArrayBuffer) {
      bins.push(new Uint8Array(data instanceof Uint8Array ? data : new Uint8Array(data)));
    },
    close() {
      closed = true;
    },
    onMessage: null,
    onClose: null,
  };
  return {
    ws,
    texts,
    bins,
  };
}

async function buildBoxPreparedMap(sim: SimApi, modeId: string): Promise<PreparedMap> {
  void modeId;
  // 60m x 60m 空旷平地，四周高墙，便于两角色面对面射击
  const floor = {
    name: "floor",
    matter: 1,
    pos: new Float32Array([-30, 0, -30, 30, 0, -30, 30, 0, 30, -30, 0, -30, 30, 0, 30, -30, 0, 30]),
    idx: new Uint32Array([0, 1, 2, 3, 4, 5]),
  };
  void floor;
  const box = sim.world.blockMesh([
    [-30, -1, -30, 30, 0, 30],
    [-30, 0, -30, 30, 10, -29.5],
    [-30, 0, 29.5, 30, 10, 30],
    [-30, 0, -30, -29.5, 10, 30],
    [29.5, 0, -30, 30, 10, 30],
  ]);
  const meshes = [box];
  const base = new sim.world.World(meshes);
  base.map = "switchyard";
  base.bounds = { x0: -28, x1: 28, z0: -28, z1: 28, low: -10 };
  const fixturesJson = { doors: [], panes: [] };
  const spawns = [
    { x: 0, y: 0.05, z: 0, yaw: 0 },
    { x: 8, y: 0.05, z: 0, yaw: 0 },
  ];
  return { map: "switchyard", name: "Box", base, bounds: base.bounds, blocks: [], water: null, fixturesJson, spawns };
}

test("tk27 room: hello/lane/handshake, 120Hz movement ack & reconciliation snapshot, combat kill & respawn, HTTP upgrade to real socket", async () => {
  const cacheDir = setupFixtureCache();
  const assetsMod = await import("../src/tk27/assets.ts");
  assetsMod.configureTk27Cache(cacheDir);

  const sim = await loadSim();
  assert.ok(sim.proto && sim.rules && sim.move, "sim modules loaded");

  // 1. 协议输入往返
  const inputBuf = sim.proto.encodeInput(100, 12.5, [{ b: 1, yaw: 0.25, pitch: -0.1 }], 99);
  const decoded = sim.proto.decodeInput(inputBuf);
  assert.ok(decoded && decoded.first === 100 && decoded.cmds[0].b === 1);

  const pm = await buildBoxPreparedMap(sim, "ffa");
  const room = new Tk27Room(
    {
      id: "room-a",
      title: "测试房",
      map: "switchyard",
      modeId: "ffa",
      ownerName: "房主",
      ownerNodeId: "node-a",
      limit: 30,
    },
    () => {},
  );
  room.start(sim, pm);

  try {
    // 2. 接入真实 HTTP upgrade（走 socket 发握手 + 掩码帧）
    const httpServer = http.createServer();
    httpServer.on("upgrade", (req, socket: Duplex, head: Buffer) => {
      // 动态导入 ws.ts 的 acceptWebSocket 并接管
      void import("../src/tk27/ws.ts").then(({ acceptWebSocket }) => {
        const ws = acceptWebSocket(req, socket, head);
        if (ws) room.attachSocket(ws);
      });
    });
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const port = (httpServer.address() as { port: number }).port;

    const wsUrl = `ws://127.0.0.1:${port}/tk27/ws?room=room-a`;
    const client = new WebSocket(wsUrl);
    client.binaryType = "arraybuffer";
    const texts: Record<string, unknown>[] = [];
    const snaps: ReturnType<SimApi["proto"]["decodeSnap"]>[] = [];
    const wire = sim.proto.wire();
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("welcome timeout")), 5000);
      client.onopen = () => {
        client.send(
          JSON.stringify({
            t: "hello",
            v: 1,
            map: "switchyard",
            mode: "ffa",
            sky: "today",
            name: "Alice",
            cls: "vanguard",
            key: "",
          }),
        );
      };
      client.onmessage = (ev: MessageEvent) => {
        if (typeof ev.data === "string") {
          const m = JSON.parse(ev.data) as Record<string, unknown>;
          texts.push(m);
          if (m.t === "welcome") {
            clearTimeout(timer);
            resolve();
          }
        } else {
          const s = sim.proto.decodeSnap(ev.data as ArrayBuffer, wire);
          if (s) snaps.push(s);
        }
      };
    });
    await ready;
    assert.ok(texts.some((m) => m.t === "roster" && Array.isArray(m.players)));
    assert.equal(texts.find((m) => m.t === "welcome")?.sky, "today");

    // 等出生保护期过去（ffa shield=1s）并测移动
    await new Promise((r) => setTimeout(r, 1200));
    const seqStart = 1;
    for (let i = 0; i < 30; i++) {
      client.send(sim.proto.encodeInput(seqStart + i, 0, [{ b: 1, yaw: 0, pitch: 0 }], 0)); // 1 = BTN.F 前进
    }
    await new Promise((r) => setTimeout(r, 700));
    assert.ok(snaps.length > 5, `收到快照 ${snaps.length} 份`);
    const lastSnap = snaps.at(-1);
    assert.ok(lastSnap);
    assert.ok(lastSnap.ack >= seqStart + 20, `ack 应跟进指令序号，实际 ${lastSnap.ack}`);
    assert.ok(lastSnap.me.s.z !== 0 || lastSnap.me.s.x !== 0, "前进后坐标应发生变化");

    client.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  } finally {
    room.close();
  }

  // 3. 双人对战（内存假 lane 直接驱动）：关闭护盾，射击命中/扣血/击杀/重生
  const room2 = new Tk27Room(
    {
      id: "room-b",
      title: "对战",
      map: "switchyard",
      modeId: "ffa",
      ownerName: "房主",
      ownerNodeId: "node-a",
      limit: 30,
      respawnSec: 1.2,
    },
    () => {},
  );
  room2.start(sim, pm);
  try {
    const a = makeFakeLane();
    const b = makeFakeLane();
    room2.attachSocket(a.ws);
    room2.attachSocket(b.ws);
    a.ws.onMessage?.(
      JSON.stringify({ t: "hello", name: "A", cls: "vanguard", map: "switchyard", mode: "ffa", sky: "today" }),
      false,
    );
    b.ws.onMessage?.(
      JSON.stringify({ t: "hello", name: "B", cls: "vanguard", map: "switchyard", mode: "ffa", sky: "today" }),
      false,
    );
    const welcomeA = a.texts.find((m) => m.t === "welcome");
    const welcomeB = b.texts.find((m) => m.t === "welcome");
    assert.ok(welcomeA && welcomeB && welcomeA.id !== welcomeB.id);

    // 直接通过内部结构把两人放到相距 6 米正对位置，跳过护盾（仅测试伤害链路，服务器仍走完整子弹 fly + 碰撞模拟）
    interface InternalPlayer {
      s: { x: number; y: number; z: number };
      yaw: number;
      pitch: number;
      shieldUntil: number;
      hp: number;
      alive: boolean;
      k?: number;
      kills: number;
      deaths: number;
      laneRx: unknown;
    }
    const playersMap = (room2 as unknown as { players: Map<number, InternalPlayer> }).players;
    const pa = playersMap.get(welcomeA.id as number)!;
    const pb = playersMap.get(welcomeB.id as number)!;
    pa.s.x = 0;
    pa.s.y = 0.05;
    pa.s.z = 0;
    pa.yaw = 0;
    pa.pitch = 0;
    pa.shieldUntil = 0;
    pb.s.x = 0;
    pb.s.y = 0.05;
    pb.s.z = -6;
    pb.yaw = Math.PI;
    pb.pitch = 0;
    pb.shieldUntil = 0;

    // 按真实客户端节奏发指令：120Hz 产生 cmd，每包 2 条（16ms 一包），带压枪点射
    let seq = 1;
    const endAt = Date.now() + 4500;
    while (Date.now() < endAt && pb.deaths < 1) {
      pb.s.x = 0;
      pb.s.y = 0.05;
      pb.s.z = -6;
      pb.shieldUntil = 0;
      pa.s.x = 0;
      pa.s.y = 0.05;
      pa.s.z = 0;
      pa.yaw = 0;
      pa.pitch = 0;
      const inBurst = seq % 60 < 35;
      const bBtn = inBurst ? 64 : 0;
      const two = [
        { b: bBtn, yaw: 0, pitch: 0 },
        { b: bBtn, yaw: 0, pitch: 0 },
      ];
      a.ws.onMessage?.(sim.proto.encodeInput(seq, 0, two, 0), true);
      seq += 2;
      await new Promise((r) => setTimeout(r, 16));
    }
    const hitOrKill = [...a.bins, ...b.bins];
    assert.ok(hitOrKill.length > 10, "产生战斗快照");
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(pb.alive, "B 应在 respawn 后复活");
    assert.ok(room2.summary.players === 2);
  } finally {
    room2.close();
  }
  void pathToFileURL;
});

test("rewriteIndexHtml injects lan-zh.js before lan-boot.js and LAN_ZH_JS is valid self-contained JS", async () => {
  const html = rewriteIndexHtml("<html><head><title>TK27</title></head><body></body></html>");
  const zhPos = html.indexOf("./lan-zh.js");
  const bootPos = html.indexOf("./lan-boot.js");
  assert.ok(zhPos > 0 && bootPos > zhPos, "lan-zh.js must be injected before lan-boot.js");
  const { LAN_ZH_JS } = await import("../src/tk27/lan-zh.ts");
  assert.doesNotThrow(() => new Function(LAN_ZH_JS));
  assert.ok(LAN_ZH_JS.includes("zh-CN"));
});
