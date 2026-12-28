#!/usr/bin/env node
/**
 * TK27 联机端到端探针（D637）。
 *
 * 先起命名隔离测试环境（--peers 1 起两个 peer 进程，测真实跨 peer 房间聚合 + 跨源静态资源 + WebSocket）：
 *   node .pi/skills/pi-web-client-test-dev/bin/env.mjs start --dir <worktree> --name tk27 --peers 1 --no-open
 *   node probes/tk27.mjs --name tk27
 *
 * 覆盖：
 *   1. 第四个页签「MiniCod」与大厅渲染、人机模式入口卡片；
 *   2. 邻居 peer（peer-2）开 piazza 房并向房主 peer 单播 `/peer/hello`，桥 `/api/peer/tk27/discover` 聚合出远端房；
 *   3. B 从大厅点「加入」直连远端 peer iframe 自动进房；C 也进同一房，双方 id 不同、roster 互见、`net.remotes` 插值出远端角色；
 *   4. B 前进产生服务端物理真实位移；
 *   5. ffa 房内 P1 真实寻路找通视位置开火，命中并击杀 P2，P2 随后自动重生；
 *   6. 切去别的游戏页签再切回，iframe `contentWindow` 不变且仍在线；
 *   7. 「返回大厅」无 beforeunload 弹窗并回到大厅；全程无 pageerror。
 */
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { gameEntryClosed } from "./_game-closed.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};
const NAME = opt("name", "tk27");
const HOME = process.env.HOME ?? process.env.USERPROFILE ?? "";
const STATE_BASE = process.env.PI_TEST_STATE_DIR || path.join(HOME, ".pi/agent/state/pi-web-test-dev");
const REG = JSON.parse(fs.readFileSync(path.join(STATE_BASE, "instances.json"), "utf8"));
const inst = REG.instances.find((x) => x.id === NAME);
if (!inst) throw new Error(`找不到测试实例 ${NAME}（先 env.mjs start --name ${NAME}）`);
const BRIDGE = inst.ports.bridge;
const PEER_A = inst.ports.peer;
const PEER_B = inst.ports.extra?.[0]?.http ?? inst.ports.extra?.[0];
if (!PEER_B) throw new Error(`实例 ${NAME} 没有额外 peer，请加 --peers 1`);
const STATE_DIR = path.join(STATE_BASE, NAME);
const peerBCfg = JSON.parse(fs.readFileSync(path.join(STATE_DIR, "peer-2", "config.json"), "utf8"));
let peerBNodeId = peerBCfg.nodeId || "";
try {
  peerBNodeId = fs.readFileSync(path.join(STATE_DIR, "peer-2", "nodeId"), "utf8").trim();
} catch {
  /* 忽略 */
}

const OUT = path.join(REPO, ".scratch/tk27");
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(label, ok, detail = "") {
  results.push({ label, ok: Boolean(ok), detail });
  console.log(`${ok ? "✔" : "✘"} ${label}${detail ? ` — ${detail}` : ""}`);
}

async function httpJson(base, pathname, body) {
  const r = await fetch(base + pathname, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

const { chromium } = await loadPlaywright();
const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"],
});

const errors = [];
async function makeCtx(tag) {
  const ctx = await browser.newContext({ viewport: { width: 960, height: 640 }, locale: "zh-CN" });
  ctx.setDefaultTimeout(20000);
  const res = await ctx.request.post(`http://127.0.0.1:${BRIDGE}/api/login`, {
    data: { passphrase: "test" },
  });
  if (!res.ok()) throw new Error(`${tag} 登录失败 ${res.status()}`);
  await ctx.addInitScript(() => {
    localStorage.setItem("peer.gameUnlocked", "1");
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  await page.goto(`http://127.0.0.1:${BRIDGE}/peer`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('#rail button[aria-label="游戏"]', { timeout: 20000 });
  await page.locator('#rail button[aria-label="游戏"]').click();
  await page.locator('.peer-games-tab[data-gtab="tk27"]').waitFor({ timeout: 15000 });
  await page.locator('.peer-games-tab[data-gtab="tk27"]').click();
  await page.locator(".tk27-create").waitFor({ timeout: 15000 });
  return { ctx, page };
}

async function frameState(page) {
  const f = page.locator(".tk27-frame");
  if (!(await f.count())) return null;
  const el = await f.elementHandle({ timeout: 8000 }).catch(() => null);
  if (!el) return { frame: false, missing: true };
  const fl = await el.contentFrame();
  if (!fl) return { frame: false };
  const st = await fl
    .evaluate(() => {
      const lan = window.__TK_LAN || null;
      const TK = window.TK;
      const list = [];
      TK?.net?.remotes?.(list);
      const actors = list.map((a) => ({ id: a.id, pos: [a.x, a.y, a.z], hp: a.hp, alive: a.alive }));
      return {
        lan: lan ? { ...lan } : null,
        actors,
        me: TK?.net
          ? { who: TK.net.who, alive: TK.net.alive, x: TK.net.s?.x, y: TK.net.s?.y, z: TK.net.s?.z, hp: TK.net.hp }
          : null,
      };
    })
    .catch((e) => ({ evalError: String(e?.message ?? e).slice(0, 160) }));
  return { frame: true, ...st };
}

async function frameEval(page, fn, arg) {
  const el = await page.locator(".tk27-frame").elementHandle();
  const fl = await el.contentFrame();
  return fl.evaluate(fn, arg);
}

async function waitJoinedFrame(page, label) {
  let st = null;
  for (let i = 0; i < 200; i++) {
    st = await frameState(page);
    if (st?.lan?.joined && st?.me?.who) return st;
    if (i % 20 === 19) console.log(`  … 等待 ${label} 进房 (${i}s)`);
    await page.waitForTimeout(1000);
  }
  return st;
}

async function backToLobby(page) {
  await frameEval(page, () => document.exitPointerLock?.()).catch(() => {});
  await page.evaluate(() => {
    const b = document.querySelector(".tk27-back");
    if (b && !b.hidden) b.click();
  });
  await page.locator(".tk27-lobby:not([hidden])").waitFor({ timeout: 10000 });
}

let A, B, C;
// 入口已关（game-entry.ts）：先断言关闭行为，原玩法段跳过；开关改回 true 时走回下面。
const probeCtx = await browser.newContext({ viewport: { width: 960, height: 640 }, locale: "zh-CN" });
const probeLogin = await probeCtx.request.post(`http://127.0.0.1:${BRIDGE}/api/login`, {
  data: { passphrase: "test" },
});
if (!probeLogin.ok()) throw new Error(`probe 登录失败 ${probeLogin.status()}`);
await probeCtx.addInitScript(() => {
  localStorage.setItem("peer.gameUnlocked", "1");
});
const probePage = await probeCtx.newPage();
await probePage.goto(`http://127.0.0.1:${BRIDGE}/peer`, { waitUntil: "domcontentloaded" });
await probePage.waitForSelector("#rail button", { timeout: 20000 });
if (await gameEntryClosed(probePage, `http://127.0.0.1:${BRIDGE}`, check)) {
  await probeCtx.close();
  await browser.close();
  const failedClosed = results.filter((r) => !r.ok);
  console.log(
    `\nTK27 探针：${results.length - failedClosed.length}/${results.length} 通过（游戏入口已关，跳过玩法段）`,
  );
  process.exit(failedClosed.length ? 1 : 0);
}
await probeCtx.close();
try {
  const openB = await httpJson(`http://127.0.0.1:${PEER_B}`, "/tk27/api/open", {
    map: "piazza",
    mode: "tdm",
    limit: 30,
    title: "邻居机器的房",
  });
  check(
    "邻居 peer 开房 API 成功",
    openB.status === 200 && openB.data?.ok && openB.data.room?.map === "piazza",
    JSON.stringify(openB.data).slice(0, 140),
  );
  const peerBRoom = openB.data.room;

  const peerStatus = await httpJson(`http://127.0.0.1:${PEER_B}`, "/status");
  const helloPacket = {
    proto: peerStatus.data.proto,
    t: "hello",
    nodeId: peerBNodeId,
    nickname: peerBCfg.nickname || "peer-b",
    hostname: "peer-b",
    port: PEER_B,
    version: peerStatus.data.version || "0",
  };
  for (let k = 0; k < 3; k++) {
    await fetch(`http://127.0.0.1:${PEER_A}/peer/hello`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(helloPacket),
    }).catch(() => {});
    await new Promise((r) => setTimeout(r, 250));
  }
  // 手动发现广播的 online TTL 约 30s：之后每 12s 续发一次 hello，保证大厅聚合始终找得到邻居
  const keepAliveTimer = setInterval(() => {
    void fetch(`http://127.0.0.1:${PEER_A}/peer/hello`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(helloPacket),
    }).catch(() => {});
  }, 12_000);
  keepAliveTimer.unref();

  const stA = await httpJson(`http://127.0.0.1:${PEER_A}`, "/status");
  check(
    "房主 peer 发现邻居 peer",
    (stA.data.online || []).some((p) => p.port === PEER_B),
    JSON.stringify(stA.data.online),
  );

  A = await makeCtx("A");
  const tabText = await A.page.locator('.peer-games-tab[data-gtab="tk27"]').textContent();
  check("第四个页签名为「MiniCod」", (tabText || "").trim() === "MiniCod", tabText);
  await A.page.locator('.tk27-solo[data-role="minicod-solo"]').waitFor({ timeout: 5000 });
  const soloBtns = await A.page.locator(".tk27-solo-start").count();
  check("大厅提供「人机模式」入口与开始按钮", soloBtns === 1);

  // 人机模式接口自检：开 bots 房不占局域网房间列表、花名册带 bot 标记
  const soloApi = await httpJson(`http://127.0.0.1:${PEER_A}`, "/tk27/api/open", {
    map: "switchyard",
    mode: "ffa",
    limit: 20,
    bots: 2,
    title: "探针人机房",
  });
  check("人机模式开房 API 返回房间", !!soloApi.data?.room?.id, JSON.stringify(soloApi.data).slice(0, 200));
  if (soloApi.data?.room?.id) {
    const pubRooms = await httpJson(`http://127.0.0.1:${PEER_A}`, "/tk27/api/rooms");
    check("人机房不出现在局域网公开房间列表", !(pubRooms.data?.rooms || []).some((r) => r.id === soloApi.data.room.id));
    await httpJson(`http://127.0.0.1:${PEER_A}`, "/tk27/api/close", { id: soloApi.data.room.id });
  }

  let disc = null;
  for (let i = 0; i < 12; i++) {
    disc = await httpJson(`http://127.0.0.1:${BRIDGE}`, "/api/peer/tk27/discover");
    if ((disc.data.rooms || []).some((r) => !r.local && r.peerPort === PEER_B)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const remote = (disc?.data?.rooms || []).find((r) => !r.local && r.peerPort === PEER_B);
  check(
    "桥 discover 聚合出邻居 peer 的房间且指向邻居端口",
    Boolean(remote && remote.gameUrl.startsWith(`http://127.0.0.1:${PEER_B}/tk27/`)),
    JSON.stringify(remote || disc?.data).slice(0, 200),
  );

  B = await makeCtx("B");
  let sawCard = false;
  for (let k = 0; k < 10; k++) {
    await B.page.locator(".tk27-bar button", { hasText: "刷新" }).click();
    await B.page.waitForTimeout(600);
    sawCard = (await B.page.locator(".tk27-card", { hasText: "邻居机器的房" }).count()) > 0;
    if (sawCard) break;
    await B.page.waitForTimeout(900);
  }
  check("B 大厅列表渲染出邻居房间的卡片", sawCard);
  await B.page.screenshot({ path: path.join(OUT, "b-lobby.png") });
  if (!sawCard) throw new Error("大厅没有出现远端房间卡片");

  await B.page
    .locator(".tk27-card", { hasText: "邻居机器的房" })
    .first()
    .locator("button", { hasText: "加入" })
    .click();
  const sb = await waitJoinedFrame(B.page, "B(远端房)");
  await B.page.screenshot({ path: path.join(OUT, "b-remote-ingame.png") });
  check(
    "B 从大厅点「加入」直连远端 peer iframe 并自动进房",
    Boolean(sb?.lan?.joined && sb?.me?.who),
    JSON.stringify({ joined: sb?.lan?.joined, id: sb?.me?.who, err: sb?.evalError }),
  );

  C = await makeCtx("C");
  // C 直接打开邻居 peer 的 /tk27/ 页（也验证不经大厅、纯 URL 直连进房）
  await C.page.goto(
    `http://127.0.0.1:${PEER_B}/tk27/?lan=1&room=${peerBRoom.id}&map=piazza&mode=tdm&sky=today&cls=vanguard&name=Ctester`,
    { waitUntil: "domcontentloaded", timeout: 90000 },
  );
  let sc = null;
  for (let i = 0; i < 200; i++) {
    sc = await C.page
      .evaluate(() => {
        const TK = window.TK;
        const list = [];
        TK?.net?.remotes?.(list);
        return {
          joined: !!window.__TK_LAN?.joined,
          id: TK?.net?.who || 0,
          names: TK?.names ? Array.from(TK.names().values()).map((p) => p.id) : [],
          actors: list.length,
          me: TK?.net ? { x: TK.net.s.x, y: TK.net.s.y, z: TK.net.s.z } : null,
        };
      })
      .catch(() => null);
    if (sc?.joined && sc.id) break;
    await C.page.waitForTimeout(1000);
  }
  check("第二个客户端 C 也进入同一远端房间", Boolean(sc?.joined && sc.id), JSON.stringify({ id: sc?.id }));

  const sbFinal = await frameState(B.page);
  const scFinal = await C.page.evaluate(() => {
    const TK = window.TK;
    const list = [];
    TK?.net?.remotes?.(list);
    return { names: Array.from(TK.names().values()).map((p) => p.id), actors: list.map((a) => a.id), id: TK.net.who };
  });
  const bIds = (sbFinal?.lan?.names || []).map((p) => p.id);
  check(
    "B 与 C 分到不同 id 且双方 roster 互见",
    sbFinal?.me?.who > 0 &&
      scFinal.id > 0 &&
      sbFinal.me.who !== scFinal.id &&
      bIds.includes(scFinal.id) &&
      scFinal.names.includes(sbFinal.me.who),
    `B.id=${sbFinal?.me?.who} C.id=${scFinal.id} B.names=${JSON.stringify(bIds)} C.names=${JSON.stringify(scFinal.names)}`,
  );

  let sawRemote = (sbFinal?.actors?.length ?? 0) >= 1;
  for (let i = 0; i < 30 && !sawRemote; i++) {
    await B.page.waitForTimeout(1000);
    const st = await frameState(B.page);
    sawRemote = (st?.actors?.length ?? 0) >= 1;
  }
  check("B 的快照流插值出远端角色（net.remotes 非空）", sawRemote, JSON.stringify(sbFinal?.actors?.slice(0, 3)));

  const pos0 = await frameEval(B.page, () => {
    const TK = window.TK;
    TK.input.begin();
    TK.input.held.add("F");
    return { x: TK.net.s.x, y: TK.net.s.y, z: TK.net.s.z };
  });
  await B.page.waitForTimeout(3500);
  const pos1 = await frameEval(B.page, () => {
    const TK = window.TK;
    TK.input.held.delete("F");
    return { x: TK.net.s.x, y: TK.net.s.y, z: TK.net.s.z };
  });
  const dist = Math.hypot(pos1.x - pos0.x, pos1.z - pos0.z);
  check("B 前进产生真实位移（服务端物理模拟推进）", dist > 1.5, `Δ=${dist.toFixed(2)}m`);

  // 关掉 B / C 的 3D 页面释放 GPU，另起 ffa 房做真实寻路交火测试
  await backToLobby(B.page);
  await C.page.goto(`http://127.0.0.1:${BRIDGE}/peer`, { waitUntil: "domcontentloaded" });
  const openFfa = await httpJson(`http://127.0.0.1:${PEER_B}`, "/tk27/api/open", {
    map: "switchyard",
    mode: "ffa",
    limit: 15,
  });
  const ffaId = openFfa.data?.room?.id;
  check("另开 ffa 测试房间", Boolean(ffaId));

  const mkDirect = async (name, ctx) => {
    const p = await ctx.newPage();
    p.setDefaultTimeout(90000);
    p.on("pageerror", (e) => errors.push(`${name} pageerror: ${e.message}`));
    await p.goto(
      `http://127.0.0.1:${PEER_B}/tk27/?lan=1&room=${ffaId}&map=switchyard&mode=ffa&sky=today&cls=vanguard&name=${name}`,
      { waitUntil: "domcontentloaded", timeout: 90000 },
    );
    let st = null;
    for (let i = 0; i < 200; i++) {
      st = await p
        .evaluate(() => ({
          joined: !!window.__TK_LAN?.joined,
          id: window.TK?.net?.who || 0,
          alive: !!window.TK?.net?.alive,
        }))
        .catch(() => null);
      if (st?.joined && st.id) return { page: p, st };
      await p.waitForTimeout(1000);
    }
    return { page: p, st };
  };
  // 串行加载地图，避免两张 WebGL 同时初始化抢显存
  const P1 = await mkDirect("Shooter1", A.ctx);
  const P2 = await mkDirect("Target2", B.ctx);
  check("两个 ffa 客户端均进房", Boolean(P1.st?.id && P2.st?.id), JSON.stringify({ P1: P1.st, P2: P2.st }));

  // P1 主动找通视位置开火：1.4m 细网格 A*（禁切角 + 胸口/头部净空校验）+ 路径拉直 + 卡住横移跳跃脱困；
  // 注意 Input.held 里放的是动作名（'F' 前进、'FIRE' 开火），不是键盘 code（'KeyF' 是 USE 开门）。
  const huntP1 = P1.page.evaluate(async () => {
    const TK = window.TK;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const input = TK.input;
    input.lock = function () {
      this.begin();
    };
    input.begin();
    const W = TK.world;
    // 与服务端洪泛出生点同款 1.0m 网格：上台阶 <=0.45m、下落 <=1.6m，0.35m/1.2m 两道水平净空射线
    const S = 1.0;
    const keyOf = (gx, gz) => gx + "," + gz;
    const groundCache = new Map();
    function groundAt(gx, gz, nearY) {
      const ck = gx + ":" + gz + ":" + Math.round(nearY * 2);
      if (groundCache.has(ck)) return groundCache.get(ck);
      const x = gx * S,
        z = gz * S;
      const top = nearY + 1.8,
        span = 5.5;
      const d = W.ray(x, top, z, 0, -1, 0, span);
      if (d >= span - 0.01) {
        groundCache.set(ck, null);
        return null;
      }
      const y = top - d;
      if (y - nearY > 0.45 || y - nearY < -1.6) {
        groundCache.set(ck, null);
        return null;
      }
      groundCache.set(ck, y);
      return y;
    }
    function walkable(x0, y0, z0, x1, y1, z1) {
      const dx = x1 - x0,
        dz = z1 - z0,
        len = Math.hypot(dx, dz);
      if (len < 0.05) return true;
      if (y1 - y0 > 0.45 || y0 - y1 > 1.6) return false;
      const ux = dx / len,
        uz = dz / len;
      return (
        W.ray(x0, y0 + 0.35, z0, ux, 0, uz, len) >= len - 0.1 && W.ray(x0, y0 + 1.2, z0, ux, 0, uz, len) >= len - 0.1
      );
    }
    function computePath(sx, sy, sz, tx, tz) {
      const gx0 = Math.round(sx / S),
        gz0 = Math.round(sz / S);
      const gx1 = Math.round(tx / S),
        gz1 = Math.round(tz / S);
      const startKey = keyOf(gx0, gz0);
      const startG = groundAt(gx0, gz0, sy) ?? sy;
      const open = [{ gx: gx0, gz: gz0, y: startG, g: 0, f: Math.hypot(gx1 - gx0, gz1 - gz0) }];
      const bestG = new Map([[startKey, 0]]);
      const prev = new Map();
      let found = null,
        expanded = 0;
      const dirs = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
      ];
      while (open.length && expanded < 9000) {
        let bi = 0;
        for (let i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
        const cur = open.splice(bi, 1)[0];
        const ck = keyOf(cur.gx, cur.gz);
        if (cur.g > (bestG.get(ck) ?? Infinity) + 1e-6) continue;
        expanded++;
        if (Math.hypot(cur.gx - gx1, cur.gz - gz1) <= 1.5) {
          found = ck;
          break;
        }
        for (const [dx, dz] of dirs) {
          const ngx = cur.gx + dx,
            ngz = cur.gz + dz,
            nk = keyOf(ngx, ngz);
          const ny = groundAt(ngx, ngz, cur.y);
          if (ny === null) continue;
          if (dx !== 0 && dz !== 0) {
            if (groundAt(cur.gx + dx, cur.gz, cur.y) === null || groundAt(cur.gx, cur.gz + dz, cur.y) === null)
              continue;
          }
          if (!walkable(cur.gx * S, cur.y, cur.gz * S, ngx * S, ny, ngz * S)) continue;
          const stepC = Math.hypot(dx, dz),
            ng = cur.g + stepC;
          if (ng < (bestG.get(nk) ?? Infinity) - 1e-6) {
            bestG.set(nk, ng);
            prev.set(nk, { from: ck, p: [ngx * S, ny, ngz * S] });
            open.push({ gx: ngx, gz: ngz, y: ny, g: ng, f: ng + Math.hypot(ngx - gx1, ngz - gz1) });
          }
        }
      }
      if (!found) return null;
      const out = [];
      let cur = found;
      while (cur && prev.get(cur)) {
        out.push(prev.get(cur).p);
        cur = prev.get(cur).from;
      }
      out.reverse();
      return out;
    }
    let shotsTicks = 0,
      clearTicks = 0,
      bestKills = 0;
    let path = [],
      pathAt = 0,
      pathGoalKey = "";
    let lastPos = null,
      lastPosAt = performance.now(),
      unstickUntil = 0,
      unstickDir = 1;
    const t0 = performance.now();
    while (performance.now() - t0 < 75000) {
      const me = TK.names().get(TK.net.who);
      if ((me?.kills ?? 0) > bestKills) bestKills = me.kills;
      if (bestKills >= 1) break;
      input.held.clear();
      if (!TK.net.alive) {
        await sleep(120);
        continue;
      }
      const arr = [];
      TK.net.remotes(arr);
      let best = null;
      for (const a of arr)
        if (a.alive && a.id !== TK.net.who) {
          best = a;
          break;
        }
      if (!best) {
        await sleep(100);
        continue;
      }
      const s = TK.net.s;
      const ex = s.x,
        ey = s.y + 1.45,
        ez = s.z;
      const dx = best.x - ex,
        dy = best.y + 1.05 - ey,
        dz = best.z - ez;
      const len = Math.hypot(dx, dy, dz) || 1;
      const clear = W.ray(ex, ey, ez, dx / len, dy / len, dz / len, len) >= len - 0.6;
      const now = performance.now();
      if (clear && Math.hypot(best.x - s.x, best.z - s.z) < 42) {
        input.yaw = Math.atan2(-dx, -dz);
        input.pitch = Math.max(-1.4, Math.min(1.4, Math.atan2(dy, Math.hypot(dx, dz))));
        input.held.add("FIRE");
        shotsTicks++;
        clearTicks++;
        path = [];
      } else {
        const goalKey = Math.round(best.x / 2) + "," + Math.round(best.z / 2);
        if (now - pathAt > 1500 || pathGoalKey !== goalKey) {
          pathAt = now;
          pathGoalKey = goalKey;
          path = computePath(s.x, s.y, s.z, best.x, best.z) || [];
        }
        let target = null;
        if (path.length) {
          for (let i = path.length - 1; i >= 0; i--) {
            const p = path[i];
            if (walkable(s.x, s.y, s.z, p[0], p[1], p[2])) {
              target = p;
              path = path.slice(i + 1);
              break;
            }
          }
          if (!target) target = path.shift();
        }
        const wp = target || [best.x, best.y, best.z];
        if (!lastPos || Math.hypot(s.x - lastPos[0], s.z - lastPos[1]) > 0.6) {
          lastPos = [s.x, s.z];
          lastPosAt = now;
        } else if (now - lastPosAt > 1200) {
          unstickUntil = now + 900;
          unstickDir = -unstickDir;
          lastPosAt = now;
        }
        input.yaw = Math.atan2(-(wp[0] - s.x), -(wp[2] - s.z));
        input.pitch = 0;
        input.held.add("F");
        if (now < unstickUntil) {
          input.held.add(unstickDir > 0 ? "R" : "L");
          if (Math.floor(now / 250) % 2 === 0) input.held.add("JUMP");
        }
      }
      await sleep(60);
    }
    input.held.clear();
    const me = TK.names().get(TK.net.who);
    const arr = [];
    TK.net.remotes(arr);
    return {
      bestKills,
      myKills: me?.kills ?? -1,
      shotsTicks,
      clearTicks,
      ms: Math.round(performance.now() - t0),
      remotesHp: arr.map((a) => ({ id: a.id, hp: a.hp, alive: a.alive })),
      myHp: TK.net.hp,
    };
  });
  const huntP2 = P2.page.evaluate(async () => {
    const TK = window.TK;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let deaths = 0,
      minHp = 100,
      respawnedAlive = 0,
      lastAlive = true;
    const t0 = performance.now();
    while (performance.now() - t0 < 78000) {
      const me = TK.names().get(TK.net.who);
      deaths = Math.max(deaths, me?.deaths ?? 0);
      if (TK.net.alive) {
        if (!lastAlive) respawnedAlive++;
        minHp = Math.min(minHp, TK.net.hp);
      }
      lastAlive = !!TK.net.alive;
      if (deaths >= 1 && respawnedAlive >= 1) break;
      await sleep(150);
    }
    return { deaths, minHp, respawnedAlive, myHp: TK.net.hp };
  });
  const [shootOut, targetOut] = await Promise.all([huntP1, huntP2]);
  await P1.page.screenshot({ path: path.join(OUT, "ffa-shooter.png") });
  check(
    "ffa 实弹交火命中并击杀（P1 击杀 >= 1）",
    (shootOut.bestKills ?? 0) >= 1 || (targetOut.deaths ?? 0) >= 1,
    JSON.stringify({ shootOut, targetOut }),
  );
  check("阵亡后服务端自动重生（P2 死亡后再次存活）", (targetOut.respawnedAlive ?? 0) >= 1, JSON.stringify(targetOut));

  await P2.page.close().catch(() => {});
  await P1.page.close().catch(() => {});

  // 切页签保持 iframe 不销毁：B 从大厅进本机 peer 的房
  await backToLobby(B.page);
  await httpJson(`http://127.0.0.1:${PEER_A}`, "/tk27/api/open", {
    map: "switchyard",
    mode: "ffa",
    limit: 30,
    title: "本机切页签测试房",
  });
  await B.page.locator(".tk27-bar button", { hasText: "刷新" }).click();
  await B.page.locator(".tk27-card", { hasText: "本机切页签测试房" }).waitFor({ timeout: 10000 });
  await B.page
    .locator(".tk27-card", { hasText: "本机切页签测试房" })
    .first()
    .locator("button", { hasText: "加入" })
    .click();
  const sbTab = await waitJoinedFrame(B.page, "B(切页签测试房)");
  check("切页签前 B 已进入本机房", Boolean(sbTab?.lan?.joined), `id=${sbTab?.me?.who}`);

  const winBefore = await B.page.evaluate(() => {
    const f = document.querySelector(".tk27-frame");
    window.__tkWinRef = f.contentWindow;
    return f.getAttribute("src");
  });
  // 切换页签前先让 iframe 释放鼠标捕获（真人是按 Esc），再点外层页签
  // 真实玩家切去别的页签前按 Esc 释放鼠标：Pointer Lock 模式下原版会弹出菜单（menu.open(true)），这是正常 FPS 行为
  const menuOpenBefore = await frameEval(
    B.page,
    () => Boolean(document.pointerLockElement) || Boolean(window.TK?.input?.free),
  );
  await frameEval(B.page, () => {
    if (document.pointerLockElement) document.exitPointerLock?.();
    else window.TK?.input?.end?.();
  });
  await B.page.locator('.peer-games-tab[data-gtab="fps"]').click();
  await B.page.waitForTimeout(1200);
  const rootHidden = await B.page.evaluate(() => document.querySelector(".tk27-root")?.hidden);
  await B.page.locator('.peer-games-tab[data-gtab="tk27"]').click();
  await B.page.waitForTimeout(1000);
  // 切回来后菜单开着就点「Resume」继续（真人操作）；Resume 会调 input.lock() 重新进入战斗
  if (await frameEval(B.page, () => Boolean(window.TK?.menu?.isOpen))) {
    await B.page.frameLocator(".tk27-frame").locator("#menu .go").first().click();
    await B.page.waitForTimeout(800);
  }
  const hadLock = await frameEval(B.page, () => Boolean(window.TK?.input?.locked && !window.TK?.menu?.isOpen));
  const keepAlive = await B.page.evaluate(() => {
    const f = document.querySelector(".tk27-frame");
    return { sameWin: f.contentWindow === window.__tkWinRef, src: f.getAttribute("src") };
  });
  const stillAliveAfterTab = (await frameState(B.page))?.lan?.joined === true;
  check(
    "切去别的游戏页签再切回（点 Resume）：iframe 不销毁、不重载且连接保持",
    menuOpenBefore === true &&
      rootHidden === true &&
      hadLock === true &&
      keepAlive.sameWin === true &&
      keepAlive.src === winBefore &&
      stillAliveAfterTab,
    JSON.stringify({ menuOpenBefore, rootHidden, hadLock, keepAlive, stillAliveAfterTab }),
  );
  // 真实键盘输入链：切回 TK27 页签后 iframe 应重新获得键盘焦点（tk27-panel 里 setActive(false) 把焦点交回外层 window），
  // Playwright keyboard 事件经浏览器派发进 iframe 的 input 监听（原版监听 window keydown）。
  // 先把朝向转向净空最远的一侧（出生点可能面朝集装箱壁），再通过外层 keyboard 发真实 W 键
  await frameEval(B.page, () => {
    const TK = window.TK;
    window.focus();
    let bestYaw = 0,
      bestD = -1;
    for (let k = 0; k < 16; k++) {
      const y = (k * Math.PI) / 8;
      const d = TK.world.ray(TK.net.s.x, TK.net.s.y + 0.9, TK.net.s.z, -Math.sin(y), 0, -Math.cos(y), 10);
      if (d > bestD) {
        bestD = d;
        bestYaw = y;
      }
    }
    TK.input.yaw = bestYaw;
    TK.input.pitch = 0;
  });
  await B.page.waitForTimeout(250);
  const posBeforeKey = await frameEval(B.page, () => ({ x: window.TK.net.s.x, z: window.TK.net.s.z }));
  await B.page.keyboard.down("w");
  await B.page.waitForTimeout(1500);
  await B.page.keyboard.up("w");
  const posAfterKey = await frameEval(B.page, () => ({ x: window.TK.net.s.x, z: window.TK.net.s.z }));
  const keyDelta = Math.hypot(posAfterKey.x - posBeforeKey.x, posAfterKey.z - posBeforeKey.z);
  const dbgKey = await frameEval(B.page, () => ({
    held: [...window.TK.input.held],
    codes: [...window.TK.input.codes.keys()],
    locked: window.TK.input.locked,
    free: window.TK.input.free,
    menuOpen: window.TK.menu?.isOpen,
    yaw: window.TK.input.yaw,
    alive: window.TK.net.alive,
    seq: window.TK.net.seq,
  }));
  check(
    "切回后真实键盘 W 驱动角色移动（键盘焦点正常）",
    keyDelta > 1,
    `Δ=${keyDelta.toFixed(2)}m pos0=${JSON.stringify(posBeforeKey)} pos1=${JSON.stringify(posAfterKey)} ${JSON.stringify(dbgKey)}`,
  );

  let dialogFired = false;
  B.page.once("dialog", (d) => {
    dialogFired = true;
    d.dismiss().catch(() => {});
  });
  await backToLobby(B.page);
  await B.page.waitForTimeout(600);
  check("「返回大厅」无 beforeunload 弹窗并回到大厅", !dialogFired);

  check("整个流程无页面 JS pageerror", errors.length === 0, errors.slice(0, 3).join(" | "));
  clearInterval(keepAliveTimer);
} catch (err) {
  console.error("探针异常中断：", err);
  check("探针流程未抛异常", false, String(err?.message ?? err));
  try {
    if (A?.page) await A.page.screenshot({ path: path.join(OUT, "fail-a.png") });
    if (B?.page) await B.page.screenshot({ path: path.join(OUT, "fail-b.png") });
  } catch {
    /* 截图失败忽略 */
  }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nTK27 探针：${results.length - failed.length}/${results.length} 通过，输出目录 ${OUT}`);
process.exit(failed.length ? 1 : 0);
