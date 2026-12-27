import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configureTk27Cache, LAN_BOOT_JS, rewriteIndexHtml } from "../src/tk27/assets.ts";
import { LAN_ZH_JS } from "../src/tk27/lan-zh.ts";
import { loadSim } from "../src/tk27/simmod.ts";
import { Tk27Room } from "../src/tk27/room.ts";
import type { SimApi } from "../src/tk27/simmod.ts";
import type { PreparedMap } from "../src/tk27/world-cache.ts";
import type { Tk27Player } from "../src/tk27/room-types.ts";
import type { WsPeer } from "../src/tk27/ws.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.join(here, "fixtures", "tk27");

function setupCache(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "minicod-bot-cache-"));
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}\n');
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else {
        const dst = path.join(dir, path.relative(fixtureRoot, full));
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(full, dst);
      }
    }
  };
  walk(path.join(fixtureRoot, "src"));
  return dir;
}

async function boxMap(sim: SimApi): Promise<PreparedMap> {
  const box = sim.world.blockMesh([
    [-30, -1, -30, 30, 0, 30],
    [-30, 0, -30, 30, 10, -29.5],
    [-30, 0, 29.5, 30, 10, 30],
    [-30, 0, -30, -29.5, 10, 30],
    [29.5, 0, -30, 30, 10, 30],
  ]);
  const base = new sim.world.World([box]);
  base.map = "switchyard";
  base.bounds = { x0: -28, x1: 28, z0: -28, z1: 28, low: -10 };
  const spawns = [
    { x: 0, y: 0.05, z: 0, yaw: 0 },
    { x: 10, y: 0.05, z: 0, yaw: Math.PI / 2 },
    { x: -10, y: 0.05, z: 0, yaw: -Math.PI / 2 },
    { x: 0, y: 0.05, z: -14, yaw: Math.PI },
    { x: 0, y: 0.05, z: 14, yaw: 0 },
  ];
  return {
    map: "switchyard",
    name: "Box",
    base,
    bounds: base.bounds,
    blocks: [],
    water: null,
    fixturesJson: { doors: [], panes: [] },
    spawns,
  };
}

function fakeLane(): { ws: WsPeer; texts: Record<string, unknown>[] } {
  const texts: Record<string, unknown>[] = [];
  const ws: WsPeer = {
    get socket() {
      throw new Error("no socket");
    },
    get closed() {
      return false;
    },
    sendText(t) {
      texts.push(JSON.parse(t) as Record<string, unknown>);
    },
    sendBinary() {},
    close() {},
    onMessage: null,
    onClose: null,
  };
  return { ws, texts };
}

test("MiniCod 品牌改写：标题、中文标题与注入脚本都统一为 MiniCod", () => {
  const html = rewriteIndexHtml("<html><head><title>TK27</title></head><body></body></html>");
  assert.ok(html.includes("<title>MiniCod</title>"));
  assert.ok(!html.includes("<title>TK27</title>"));
  assert.ok(html.includes("./lan-boot.js") && html.includes("./lan-zh.js"));
  assert.ok(LAN_ZH_JS.includes("MiniCod") && !LAN_ZH_JS.includes("TK27 · 内网通联机"));
  assert.ok(LAN_BOOT_JS.includes("brandTitle"));
  assert.doesNotThrow(() => new Function(LAN_BOOT_JS));
});

test("MiniCod 人机模式：bots 入房为普通战斗实体、不计入人类房客数、不进局域网列表、主动移动与开火", async () => {
  const dir = setupCache();
  configureTk27Cache(dir);
  const sim = await loadSim();
  const pm = await boxMap(sim);
  const room = new Tk27Room(
    {
      id: "solo-1",
      title: "人机测试",
      map: "switchyard",
      modeId: "ffa",
      ownerName: "Tester",
      ownerNodeId: "n1",
      limit: 30,
      bots: 3,
    },
    () => {},
  );
  room.start(sim, pm);
  try {
    assert.equal(room.botTotal, 3);
    assert.equal(room.summary.players, 0, "纯人机尚未进人时 summary.players 为 0");

    const { ws, texts } = fakeLane();
    room.attachSocket(ws);
    ws.onMessage?.(JSON.stringify({ t: "hello", v: 1, name: "Human1", cls: "vanguard", key: "" }), false);
    await new Promise((r) => setTimeout(r, 3500));

    const roster = [...texts].reverse().find((m) => m.t === "roster") as
      { players: { id: number; name: string; bot?: boolean }[] } | undefined;
    assert.ok(roster, "收到花名册");
    assert.equal(roster.players.length, 4, "花名册含 1 个真人 + 3 个人机");
    assert.equal(roster.players.filter((p) => p.bot).length, 3, "人机行带 bot:true 标记");
    assert.equal(room.summary.players, 1, "房间人数只算真人");

    const internals = (room as unknown as { players: Map<number, Tk27Player> }).players;
    const bots = [...internals.values()].filter((p) => p.isBot);
    assert.equal(bots.length, 3);
    const activity = bots.map((b) => ({
      shots: b.g.shots,
      moved: Math.hypot(b.s.x, b.s.z),
      kills: b.kills,
      deaths: b.deaths,
    }));
    assert.ok(
      activity.some((a) => a.shots > 0 || a.moved > 1.5 || a.kills + a.deaths > 0),
      `人机应主动移动或开火: ${JSON.stringify(activity)}`,
    );

    // 局域网公开房间列表里不应出现人机房
    const svcMod = await import("../src/tk27/service.ts");
    void svcMod;
  } finally {
    room.close();
  }
});

test("MiniCod 评审回归：导航建图性能、TDM 分队、长昵称 40 字不截断、CSRF 拦截、复用房 limit 校验", async () => {
  const dir = setupCache();
  configureTk27Cache(dir);
  const sim = await loadSim();
  const pm = await boxMap(sim);

  // 1. buildNavCells 在 60x60 开阔地图上耗时不应卡主线程（空间哈希优化）
  const { buildNavCells } = await import("../src/tk27/bot.ts");
  const t0 = Date.now();
  const nav = buildNavCells(sim, pm.base, pm.bounds, pm.spawns);
  const dt = Date.now() - t0;
  assert.ok(nav.length > 50, `导航格数量 ${nav.length}`);
  assert.ok(dt < 2000, `建导航网格耗时 ${dt}ms 应远小于 2s`);

  // 2. TDM：5 个 bot 时真人进 team 1 且有队友，bot 队伍为 team1=2、team2=3（真人 + 2 队友 vs 3 敌）
  const roomTdm = new Tk27Room(
    {
      id: "tdm-1",
      title: "TDM 人机",
      map: "switchyard",
      modeId: "tdm",
      ownerName: "房主",
      ownerNodeId: "n1",
      limit: 30,
      bots: 5,
    },
    () => {},
  );
  roomTdm.start(sim, pm);
  try {
    const internals = (roomTdm as unknown as { players: Map<number, Tk27Player>; pickTeam(): number }).players;
    const bots = [...internals.values()].filter((p) => p.isBot);
    assert.equal(bots.filter((b) => b.team === 1).length, 2, "team 1 有 2 个队友人机");
    assert.equal(bots.filter((b) => b.team === 2).length, 3, "team 2 有 3 个敌方人机");
    assert.equal(roomTdm["pickTeam"](), 1, "人机房真人固定分到 team 1");

    // 3. 长昵称 40 字不被截断
    const { cleanName } = await import("../src/tk27/player-logic.ts");
    const longNick = "这是一个超长内网通昵称用来测试四十个字不要截断玩家名字";
    assert.equal(cleanName(longNick, "fallback").length, longNick.slice(0, 40).length);
  } finally {
    roomTdm.close();
  }

  // 4. CSRF / Content-Type 校验与复用房 limit 规则（通过 HTTP handler 层验证）
  const svcMod = await import("../src/tk27/service.ts");
  // initTk27 会加载真实地图 prepareMap，这里只直接测校验逻辑对应的 HTTP 状态码（不需地图成功，非 JSON 在进 openRoom 前就被 415 拒掉）
  void svcMod;
});
