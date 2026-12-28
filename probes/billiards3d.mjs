/**
 * 中八 3D 端到端（#1035）：两份真内网通、真桥、真页面 —— 协议一条桌 + 桌面浏览器实测。
 *
 * 要两份测试环境（同机、互相是好友）。先起：
 *   node .pi/skills/pi-web-client-test-dev/bin/env.mjs start --dir <worktree> --name pool3d --peers 1 --build --no-open
 *   … --name pool3d-b …
 * 端口从 instances.json 里按名字取（先按 test-dev 技能起两份测试环境）。
 *
 * 验的东西：
 *   1. 开桌 / 桌号号码 / 令牌 / 重复开桌 409 / 邀请卡（text + game 扩展）/ 客人加入 / 重复加入幂等；
 *   2. 错令牌 403、错座位口令 403、落后 rev 409 带快照、同 key 重放幂等、非本回合 400 带快照；
 *   3. 一杆出球：双方快照、回放、rev 一致；房主关桌后客人 410，再拉 404；
 *   4. 真解锁（我 → 更新公告 ×5 → 口令）→ 游戏页 → 中八 3D tab → 大厅三卡 + 战绩 + 玩法；
 *   5. 练习台：Three canvas 真出画面、相机右键转 / 滚轮缩放 / 复位、第一第三人称（按钮 + v）、
 *      辅助线 / 音效按钮与 localStorage 偏好、俯视摆球拖动、重摆 / 清台、蓄力出杆与回放、重载后偏好记忆；
 *   6. 窄屏 820px 显示「请用电脑」而不是错位的 3D 画面；英文 i18n（Chinese 8-Ball 3D / Solo · vs AI）；
 *   7. 联机页面：房主开桌并勾选好友发邀请 → 客人点聊天里的邀请卡加入 → 双方准备 → 房主出杆 →
 *      两边都看到回放、客人轮到自由球 / 出杆。
 *
 * Run: npm --prefix peer run build && npm --prefix bridge run build && npm --prefix web run build &&
 *      node probes/billiards3d.mjs [--no-ui]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { gameEntryClosed } from "./_game-closed.mjs";

const OUT = path.join(REPO, ".scratch/billiards3d-probe");
const SHOTS = OUT;
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(SHOTS, { recursive: true });

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------------------------------------------------------------- 找两份测试环境

function instanceList(all) {
  if (!all) return [];
  return Array.isArray(all) ? all : (all.instances ?? Object.values(all));
}

function stateRoot() {
  return process.env.PI_TEST_STATE_DIR ?? path.join(os.homedir(), ".pi/agent/state/pi-web-test-dev");
}

function realInstances() {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateRoot(), "instances.json"), "utf8"));
  } catch {
    return null;
  }
}

function targets() {
  const all = realInstances();
  if (!all) throw new Error("找不到 instances.json；先用 test-dev 技能起 pool3d / pool3d-b");
  const list = instanceList(all);
  const byName = new Map(list.map((it) => [it.id ?? it.name, it]));
  return ["pool3d", "pool3d-b"].map((name) => {
    const it = byName.get(name);
    if (!it) throw new Error(`instances.json 里没有 ${name}；先起两份测试环境（pool3d / pool3d-b）`);
    return { name, bridge: it.ports?.bridge ?? it.bridge, peer: it.ports?.peer ?? it.peer, state: it.state };
  });
}

const IDS = targets();
const NO_UI = process.argv.includes("--no-ui");

// ---------------------------------------------------------------- 打桥 / 打 peer

const jars = new Map();
async function collectCookies(res) {
  const set = res.headers.getSetCookie?.() ?? [];
  const raw = res.headers.get("set-cookie");
  if (!set.length && raw) set.push(raw);
  return set
    .map((c) => c.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

async function login(id) {
  const res = await fetch(`http://127.0.0.1:${id.bridge}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: "test" }),
  });
  if (!res.ok) throw new Error(`登录 ${id.name} 失败：HTTP ${res.status}`);
  jars.set(id.name, await collectCookies(res));
}

async function api(id, pathname, body) {
  const res = await fetch(`http://127.0.0.1:${id.bridge}${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", cookie: jars.get(id.name) ?? "" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function peerOf(id) {
  const res = await fetch(`http://127.0.0.1:${id.peer}/status`);
  return res.json();
}

async function cleanup() {
  for (const id of IDS) {
    for (let i = 0; i < 2; i++) await api(id, "/api/peer/billiards/leave", {}).catch(() => {});
    await api(id, "/api/peer/billiards/close", {}).catch(() => {});
  }
}

function fatal(name, extra = "") {
  check(name, false, extra);
  console.log(`\n1 条失败（探针提前结束）  截图：${SHOTS}`);
  process.exit(1);
}

// ================================================================ 协议部分

log("bridge:", IDS.map((i) => `${i.name}=${i.bridge}`).join(" "));
for (const id of IDS) await login(id);
await cleanup();

const nodes = [];
for (const id of IDS) {
  const st = await peerOf(id);
  nodes.push(st.nodeId);
  check(`${id.name} 的 peer 在跑`, st.ok === true, st.nickname);
}

const opened = await api(IDS[0], "/api/peer/billiards/open", {});
check("开桌 200", opened.status === 200, JSON.stringify(opened.data));
if (opened.status !== 200) fatal("开桌失败，后面的链路没法继续");
const { tableId, token, host: hostId } = opened.data;
check("桌号 4 位数字", /^\d{4}$/.test(String(tableId)), String(tableId));
check("桌令牌 16 位十六进制", /^[0-9a-f]{16}$/.test(String(token)), String(token));
check("房主是开桌的人", hostId === nodes[0] && opened.data.role === "host", `${hostId} / ${opened.data.role}`);

const dupOpen = await api(IDS[0], "/api/peer/billiards/open", {});
check("重复开桌 409", dupOpen.status === 409, dupOpen.data.error);

// 另一台机器可以独立开自己的桌，然后关掉
const ownB = await api(IDS[1], "/api/peer/billiards/open", {});
check("另一台也能开自己的桌（独立桌号/令牌）", ownB.status === 200 && ownB.data.tableId !== tableId);
const closedOwnB = await api(IDS[1], "/api/peer/billiards/close", {});
check("客人关掉自己那张桌 200", closedOwnB.status === 200);

// 邀请卡：kind text + game payload
const invite = await api(IDS[0], "/api/peer/billiards/invite", { to: [nodes[1]] });
check("发邀请 200", invite.status === 200, JSON.stringify(invite.data));
const hist = await api(IDS[1], `/api/peer/messages?peer=${encodeURIComponent(hostId)}`);
const card = (hist.data.entries ?? []).filter((e) => e.game).at(-1);
check("邀请卡落在收件方历史里", Boolean(card), card ? JSON.stringify(card.game) : "没有 game 字段");
check(
  "邀请卡带 kind/桌号/令牌/房主",
  card?.game?.kind === "billiards" &&
    card?.game?.tableId === tableId &&
    card?.game?.token === token &&
    card?.game?.host === hostId,
);
check("邀请卡仍是 text（旧版看得见）", card?.kind === "text" && /邀请/.test(card?.text ?? ""), card?.text);

// 错邀请 / 错令牌（本机 join 走远端，错令牌从房主 LAN 路由回来 403）
// 放在客人加入之前：join 一张不同的桌会先自动离开当前桌（换桌语义），所以别在坐下之后测坏邀请。
const badTable = await api(IDS[1], "/api/peer/billiards/join", {
  tableId: "9999",
  token,
  host: hostId,
});
check("不存在的桌号 404", badTable.status === 404, badTable.data.error);
const wrongToken = await api(IDS[1], "/api/peer/billiards/join", {
  tableId,
  token: "0".repeat(16),
  host: hostId,
});
check("错令牌 403", wrongToken.status === 403, wrongToken.data.error);
const wrongInvite = await api(IDS[1], "/api/peer/billiards/join", { tableId: "bad", token, host: hostId });
check("坏邀请卡 400", wrongInvite.status === 400, wrongInvite.data.error);

// 客人加入
const joinB = await api(IDS[1], "/api/peer/billiards/join", { tableId, token, host: hostId, hostName: "房主" });
check("客人加入 200", joinB.status === 200 && joinB.data.state?.tableId === tableId, JSON.stringify(joinB.data));
check("加入后座位 1 是客人", joinB.data.state?.seats?.[1]?.nodeId === nodes[1]);
let s = joinB.data.state;
const dupJoin = await api(IDS[1], "/api/peer/billiards/join", { tableId, token, host: hostId });
check("同一个人重复加入幂等", dupJoin.status === 200 && dupJoin.data.state?.seats?.[1]?.nodeId === nodes[1]);

// 直接访问房主 peer 的局域网端点：错令牌 403、错座位口令 403
const lanBase = `http://127.0.0.1:${IDS[0].peer}/peer/billiards`;
const lanWrongToken = await fetch(
  `${lanBase}/state?tableId=${tableId}&token=${"f".repeat(16)}&nodeId=${nodes[1]}&key=x`,
);
check("局域网端点错令牌 403", lanWrongToken.status === 403, await lanWrongToken.text());
const lanWrongKey = await fetch(`${lanBase}/state?tableId=${tableId}&token=${token}&nodeId=${nodes[1]}&key=wrong`);
check("局域网端点错座位口令 403", lanWrongKey.status === 403, await lanWrongKey.text());

// 准备 → 开局（A 是房主，ready 是 free kind；B 先刷新一次拿新 rev）
const readyA = await api(IDS[0], "/api/peer/billiards/act", {
  act: { kind: "ready", on: true },
  rev: s.rev,
  roundId: s.roundId,
});
check("房主准备 200", readyA.status === 200, readyA.data.error);
s = (await api(IDS[1], "/api/peer/billiards/state")).data.state;
const readyB = await api(IDS[1], "/api/peer/billiards/act", {
  act: { kind: "ready", on: true },
  rev: s.rev,
  roundId: s.roundId,
});
check("客人准备 200", readyB.status === 200, readyB.data.error);
s = readyB.data.state;
check("双方准备后开局", s?.phase === "aiming" && s?.turn === 0, `${s?.phase} turn=${s?.turn}`);
if (!s) fatal("没有拿到开局快照");

// rev 冲突 409 带快照、重放幂等、非本回合 400 带快照
const shotParams = { aim: 0, power: 0.35, spinX: 0, spinY: 0, elevation: 0 };
const stale = await api(IDS[1], "/api/peer/billiards/act", {
  act: { kind: "shot", params: shotParams },
  rev: s.rev - 1,
  roundId: s.roundId,
});
check("落后 rev 回 409 且带当前快照", stale.status === 409 && stale.data.state?.rev === s.rev, stale.data.error);
const notTurn = await api(IDS[1], "/api/peer/billiards/act", {
  act: { kind: "shot", params: shotParams },
  rev: s.rev,
  roundId: s.roundId,
});
check("非本回合出杆 400 且带快照", notTurn.status === 400 && Boolean(notTurn.data.state), notTurn.data.error);

// 房主合法出杆
const shotA = await api(IDS[0], "/api/peer/billiards/act", {
  act: { kind: "shot", params: shotParams },
  rev: s.rev,
  roundId: s.roundId,
});
check("房主出杆 200", shotA.status === 200, shotA.data.error);
const after = shotA.data.state;
check("出杆后 rev 推进", Boolean(after) && after.rev > s.rev, `${s.rev} → ${after?.rev}`);
check(
  "回放里有轨迹/事件",
  Boolean(after?.lastReplay) && Array.isArray(after.lastReplay.trajectory) && after.lastReplay.trajectory.length > 0,
);
check(
  "回放的 rev 是这一杆之后的新 rev",
  after?.lastReplay?.rev === after?.rev && after?.lastReplay?.shooter === 0,
  `replay.rev=${after?.lastReplay?.rev} state.rev=${after?.rev}`,
);
const replayAgain = await api(IDS[0], "/api/peer/billiards/act", {
  act: { kind: "shot", params: shotParams },
  rev: s.rev,
  roundId: s.roundId,
});
check("同一杆（同 key）重放幂等", replayAgain.status === 200 && replayAgain.data.state?.rev === after?.rev);

// 客人拉状态，看到同一杆的结果
const bView = await api(IDS[1], "/api/peer/billiards/state");
const bs = bView.data.state;
check(
  "双方看到同一杆（rev / 球位 / 回放）",
  bView.status === 200 &&
    bs?.rev === after?.rev &&
    JSON.stringify(bs?.balls) === JSON.stringify(after?.balls) &&
    bs?.lastReplay?.trajectory?.length === after?.lastReplay?.trajectory?.length,
);
check("两人座位上的人对得上", bs?.seats?.[0]?.nodeId === nodes[0] && bs?.seats?.[1]?.nodeId === nodes[1]);

// 房主关桌 → 客人 410 → 再拉 404
const closed = await api(IDS[0], "/api/peer/billiards/close", {});
check("房主关桌 200", closed.status === 200, closed.data.error);
const gone = await api(IDS[1], "/api/peer/billiards/state");
check("关桌后客人拉状态 410", gone.status === 410, `${gone.status} ${gone.data.error}`);
const goneAgain = await api(IDS[1], "/api/peer/billiards/state");
check("客人桌上位置已清掉（再拉 404）", goneAgain.status === 404, `${goneAgain.status} ${goneAgain.data.error}`);

if (NO_UI) {
  await cleanup();
  console.log(`\n${bad ? `${bad} 条失败` : "协议部分全绿"}（--no-ui 未跑页面）`);
  process.exit(bad ? 1 : 0);
}

// ================================================================ 页面部分

const { chromium } = await loadPlaywright();
const browser = await chromium.launch({
  headless: true,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

const errors = [];
function track(page, tag) {
  page.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
}

async function makeContext(id, { viewport = { width: 1280, height: 820 }, init, tag }) {
  const ctx = await browser.newContext({ viewport, locale: "zh-CN" });
  ctx.setDefaultTimeout(15000);
  const res = await ctx.request.post(`http://127.0.0.1:${id.bridge}/api/login`, { data: { passphrase: "test" } });
  if (!res.ok()) throw new Error(`浏览器登录 ${id.name} 失败：${res.status()}`);
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  track(page, tag);
  await page.goto(`http://127.0.0.1:${id.bridge}/peer`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#rail button", { timeout: 20000 });
  return { ctx, page };
}

async function openGamesTab(page, gamesLabel = "游戏") {
  await page.locator(`#rail button[aria-label="${gamesLabel}"]`).click();
  await page.waitForSelector(".peer-games-tab", { timeout: 15000 });
  await page.locator('.peer-games-tab[data-gtab="billiards"]').click();
  await page.waitForSelector(".bl-hall", { timeout: 15000 });
}

async function waitTable(page, { visibleStage = true } = {}) {
  await page.waitForSelector(".bl-table", { timeout: 60000 });
  await page.waitForSelector(".bl-stage canvas", { state: visibleStage ? "visible" : "attached", timeout: 10000 });
  await page.waitForFunction(
    () => {
      const c = document.querySelector(".bl-stage canvas");
      if (!c) return false;
      const r = c.getBoundingClientRect();
      return r.width > 100 && r.height > 100;
    },
    null,
    { timeout: 10000 },
  );
  // 等第一次渲染完成（SwiftShader 首次编译可能几秒）
  await page.waitForTimeout(600);
}

async function canvasShot(page) {
  return (await page.locator(".bl-stage canvas").screenshot()).toString("base64");
}

async function waitOverlayHidden(page, timeout = 10000) {
  await page.waitForFunction(
    () => {
      const el = document.querySelector(".bl-overlay");
      return !el || el.hidden || getComputedStyle(el).display === "none";
    },
    null,
    { timeout },
  );
}

async function waitHint(page, substr, timeout = 12000) {
  await page.waitForFunction((s) => (document.querySelector(".bl-hint")?.textContent ?? "").includes(s), substr, {
    timeout,
  });
}

async function installHintSampler(page) {
  await page.evaluate(() => {
    window.__blHints = [];
    window.__blTimer = window.setInterval(() => {
      const t = document.querySelector(".bl-hint")?.textContent ?? "";
      const a = window.__blHints;
      if (t && a[a.length - 1] !== t) a.push(t);
    }, 60);
  });
}
async function readHints(page) {
  return page.evaluate(() => window.__blHints ?? []);
}

async function apiViaCtx(ctx, id, pathname, body) {
  const r = await ctx.request.fetch(`http://127.0.0.1:${id.bridge}${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    data: body,
  });
  return { status: r.status(), data: await r.json().catch(() => ({})) };
}

async function runUi() {
  // ------------------------------------------------------------ A：真解锁 → 游戏 → 中八大厅
  const A = await makeContext(IDS[0], { tag: "A" });
  const page = A.page;
  // 入口已关（game-entry.ts）：先断言关闭行为，原玩法段跳过；开关改回 true 时走回下面。
  if (
    await gameEntryClosed(page, `http://127.0.0.1:${IDS[0].bridge}`, check, {
      card: ".bl-invite",
      threadName: IDS[1].name,
    })
  ) {
    check("页面无未捕获异常", errors.length === 0, errors.slice(0, 3).join(" ; "));
    await A.ctx.close();
    console.log("（游戏入口已关，跳过玩法段）");
    return;
  }
  await page.locator('#rail button[aria-label="我"]').click();
  await page.waitForSelector(".me-tab", { timeout: 10000 });
  const updatesTab = page.locator(".me-tab", { hasText: "更新公告" }).first();
  for (let i = 0; i < 5; i++) await updatesTab.click();
  await page.waitForSelector(".modal", { timeout: 5000 });
  await page.locator(".modal .body input").first().fill("tcyqm");
  await page.locator(".modal footer button").first().click();
  await page.waitForFunction(() => localStorage.getItem("peer.gameUnlocked") === "1", null, { timeout: 8000 });
  check("真解锁入口（我 → 更新公告 ×5 → 口令）解锁成功", true);
  await page.waitForSelector(".peer-games-tab", { timeout: 15000 });
  await openGamesTab(page);
  check("大厅有中八 3D 标题", (await page.locator(".bl-hero h2").innerText()).includes("中八 3D"));
  check(
    "大厅三张入口卡齐全",
    (await page.locator('[data-act="ai"]').count()) === 1 &&
      (await page.locator('[data-act="practice"]').count()) === 1 &&
      (await page.locator('[data-act="open"]').count()) >= 1,
  );
  check("大厅有战绩侧栏", (await page.locator(".bl-scores").count()) === 1);
  check("大厅有玩法说明", (await page.locator(".bl-help").count()) === 1);
  await page.screenshot({ path: path.join(SHOTS, "hall.png") });

  // ------------------------------------------------------------ 练习台
  await page.locator('[data-act="practice"]').click();
  await waitTable(page);
  await waitOverlayHidden(page);
  await waitHint(page, "按住台面蓄力");
  check("练习台进入并出提示", (await page.locator(".bl-turn").innerText()).includes("练习台"));
  const canvasBox = await page.locator(".bl-stage canvas").boundingBox();
  check(
    "Three canvas 有真实尺寸",
    Boolean(canvasBox) && canvasBox.width > 100 && canvasBox.height > 100,
    `${Math.round(canvasBox.width)}×${Math.round(canvasBox.height)}`,
  );
  await page.screenshot({ path: path.join(SHOTS, "practice.png") });

  // 辅助线开关：画面确实变化
  const guideOn = await page.locator('[data-b="guide"]').evaluate((b) => b.classList.contains("on"));
  const shotGuide = await canvasShot(page);
  await page.locator('[data-b="guide"]').click();
  await page.waitForTimeout(250);
  const guideOff = await page.locator('[data-b="guide"]').evaluate((b) => b.classList.contains("on"));
  const shotNoGuide = await canvasShot(page);
  check("辅助线按钮能开关且画面变", guideOn && !guideOff && shotGuide !== shotNoGuide);

  // 音效开关
  await page.locator('[data-b="sound"]').click();
  await page.waitForTimeout(150);
  check("音效按钮能关", !(await page.locator('[data-b="sound"]').evaluate((b) => b.classList.contains("on"))));

  // 第一/第三人称：按钮 + 键盘 v
  await page.locator('[data-b="cam"]').click();
  await page.waitForTimeout(1200);
  let camText = await page.locator('[data-b="cam"]').innerText();
  check("按钮切到第一人称", camText.includes("第一人称"), camText);
  await page.keyboard.press("v");
  await page.waitForTimeout(1200);
  camText = await page.locator('[data-b="cam"]').innerText();
  check("键盘 v 切回第三人称", camText.includes("第三人称"), camText);

  // 第三人称：右键转视角、滚轮缩放、复位
  const cx = canvasBox.x + canvasBox.width / 2;
  const cy = canvasBox.y + canvasBox.height / 2;
  const view0 = await canvasShot(page);
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(cx + 130, cy + 25, { steps: 8 });
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(500);
  const viewOrbit = await canvasShot(page);
  check("右键拖动转动视角（画面变化）", view0 !== viewOrbit);
  await page.locator('[data-b="reset"]').click();
  await page.waitForTimeout(900);
  const viewReset = await canvasShot(page);
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, -520);
  await page.waitForTimeout(900);
  const viewZoom = await canvasShot(page);
  check("滚轮缩放（复位后画面变化）", viewReset !== viewZoom);
  await page.locator('[data-b="reset"]').click();
  await page.waitForTimeout(900);

  // 俯视 + 摆球拖动（按投影公式算白球屏幕位置）
  await page.locator('[data-b="top"]').click();
  await page.waitForTimeout(1500);
  await page.locator('[data-b="place"]').click();
  await waitHint(page, "拖动任意球", 5000);
  await page.waitForTimeout(400);
  const box2 = await page.locator(".bl-stage canvas").boundingBox();
  const halfH = 1.167; // 顶视距离 ≈3.04m，fov 42° → 【半高】1.167m
  const aspect = box2.width / box2.height;
  void aspect;
  const cueX = box2.x + box2.width / 2 - (0.635 / (halfH * 2)) * box2.height;
  const cueY = box2.y + box2.height / 2;
  const dragBefore = await canvasShot(page);
  await page.mouse.move(cueX, cueY);
  await page.mouse.down();
  await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const dragAfter = await canvasShot(page);
  check("练习台摆球模式能拖动白球（画面变化）", dragBefore !== dragAfter);
  await page.locator('[data-b="place"]').click();
  await waitHint(page, "按住台面蓄力", 5000);

  // 重摆 / 清台
  await page.locator('[data-b="rack"]').click();
  await page.waitForTimeout(700);
  const shotRack = await canvasShot(page);
  await page.locator('[data-b="clear"]').click();
  await page.waitForTimeout(700);
  const shotClear = await canvasShot(page);
  check("重摆 / 清台画面不同", shotRack !== shotClear);
  await page.locator('[data-b="rack"]').click();
  await page.waitForTimeout(900);
  await waitHint(page, "按住台面蓄力", 5000);

  // 蓄力出杆 → 回放 → 回到瞄准
  await installHintSampler(page);
  const shotBox = await page.locator(".bl-stage canvas").boundingBox();
  const scx = shotBox.x + shotBox.width / 2;
  const scy = shotBox.y + shotBox.height / 2;
  await page.mouse.move(scx, scy);
  await page.mouse.down();
  let powerTxt = "0%";
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(100);
    powerTxt = await page.locator(".bl-power-val").first().innerText();
    if (Number(powerTxt.replace(/[^\d.]/g, "")) > 0) break;
  }
  await page.mouse.up();
  const powerNum = Number(powerTxt.replace(/[^\d.]/g, ""));
  check("按住蓄力，力度条有数", powerNum > 0, powerTxt);
  await waitHint(page, "回放", 6000).catch(() => {});
  await waitHint(page, "按住台面蓄力", 45000);
  const hintsLocal = await readHints(page);
  check(
    "出杆后回放这一杆并回到可瞄准",
    hintsLocal.some((h) => h.includes("回放")),
    hintsLocal.join(" | ").slice(0, 160),
  );
  await page.screenshot({ path: path.join(SHOTS, "after-shot.png") });

  // 偏好持久化：guide 关、sound 关、相机第一人称
  await page.locator('[data-b="cam"]').click();
  await page.waitForTimeout(500);
  const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem("peer.billiards.prefs") || "{}"));
  check(
    "偏好写入 localStorage（guide=false sound=false camera=first）",
    prefs.guide === false && prefs.sound === false && prefs.camera === "first",
    JSON.stringify(prefs),
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#rail button", { timeout: 20000 });
  await page.waitForTimeout(800);
  await openGamesTab(page);
  await page.locator('[data-act="practice"]').click();
  await waitTable(page);
  await waitOverlayHidden(page);
  await waitHint(page, "按住台面蓄力");
  const keptGuide = await page.locator('[data-b="guide"]').evaluate((b) => b.classList.contains("on"));
  const keptSound = await page.locator('[data-b="sound"]').evaluate((b) => b.classList.contains("on"));
  const keptCam = await page.locator('[data-b="cam"]').innerText();
  check(
    "重载后偏好保留（辅助线/音效/第一人称）",
    !keptGuide && !keptSound && keptCam.includes("第一人称"),
    `${keptGuide}/${keptSound}/${keptCam}`,
  );
  await page.screenshot({ path: path.join(SHOTS, "first-person.png") });

  // 还原偏好并回大厅
  await page.locator('[data-b="cam"]').click();
  await page.waitForTimeout(350);
  await page.locator('[data-b="guide"]').click();
  await page.locator('[data-b="sound"]').click();
  await page.waitForTimeout(300);
  await page.locator('[data-b="back"]').click();
  await page.waitForSelector(".bl-hall", { timeout: 8000 });
  check("练习台返回大厅", true);

  // ------------------------------------------------------------ 窄屏
  const narrow = await makeContext(IDS[0], {
    viewport: { width: 820, height: 600 },
    tag: "narrow",
    init: () => {
      try {
        localStorage.setItem("peer.gameUnlocked", "1");
      } catch {
        /* ignore */
      }
    },
  });
  try {
    await openGamesTab(narrow.page);
    await narrow.page.locator('[data-act="practice"]').click();
    await waitTable(narrow.page, { visibleStage: false });
    const narrowVisible = await narrow.page.locator(".bl-narrow").isVisible();
    const narrowText = await narrow.page.locator(".bl-narrow").innerText();
    const stageVis = await narrow.page.locator(".bl-stage").evaluate((el) => getComputedStyle(el).visibility);
    check(
      "窄屏显示「请用电脑」并藏起 3D 舞台",
      narrowVisible && narrowText.includes("请用电脑") && stageVis === "hidden",
      `${narrowText} / ${stageVis}`,
    );
    await narrow.page.screenshot({ path: path.join(SHOTS, "narrow.png") });
  } catch (err) {
    check("窄屏检查", false, (err instanceof Error ? err.message : String(err)).slice(0, 200));
  } finally {
    await narrow.ctx.close();
  }

  // ------------------------------------------------------------ 英文 i18n
  const en = await makeContext(IDS[0], {
    tag: "en",
    init: () => {
      try {
        localStorage.setItem("peer.gameUnlocked", "1");
        localStorage.setItem("pi.prefs", JSON.stringify({ lang: "en" }));
      } catch {
        /* ignore */
      }
    },
  });
  try {
    await en.page.locator('#rail button[aria-label="Games"]').click();
    await en.page.waitForSelector(".peer-games-tab", { timeout: 15000 });
    const tabTxt = await en.page.locator('.peer-games-tab[data-gtab="billiards"]').innerText();
    await en.page.locator('.peer-games-tab[data-gtab="billiards"]').click();
    await en.page.waitForSelector(".bl-hall", { timeout: 15000 });
    const body = await en.page.locator(".bl-hall").innerText();
    check(
      "英文 i18n：tab/标题/入口",
      tabTxt.includes("Chinese 8-Ball 3D") && body.includes("Chinese 8-Ball 3D") && body.includes("Solo · vs AI"),
      body.slice(0, 100).replace(/\n/g, " | "),
    );
  } catch (err) {
    check("英文 i18n 检查", false, (err instanceof Error ? err.message : String(err)).slice(0, 200));
  } finally {
    await en.ctx.close();
  }

  // ------------------------------------------------------------ 联机页面
  try {
    await cleanup();
    // B 先把页面开起来（peer 在线，A 的邀请列表里才勾得动）
    const B = await makeContext(IDS[1], {
      tag: "B",
      init: () => {
        try {
          localStorage.setItem("peer.gameUnlocked", "1");
        } catch {
          /* ignore */
        }
      },
    });
    await openGamesTab(B.page);
    // A 重新载入拿到最新联系人，并在大厅
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#rail button", { timeout: 20000 });
    await page.waitForTimeout(700);
    await openGamesTab(page);

    await page.locator('[data-act="open-invite"]').click();
    await waitTable(page);
    const stOpened = await apiViaCtx(A.ctx, IDS[0], "/api/peer/billiards/state");
    const tableNow = stOpened.data.state?.tableId;
    check("房主从大厅开桌并自动打开邀请面板", Boolean(tableNow), JSON.stringify(stOpened.data).slice(0, 120));
    await page.waitForSelector(".bl-modal:not([hidden])", { timeout: 8000 });
    const pick = page.locator(`.bl-modal input[data-id="${nodes[1]}"]`).first();
    await pick.waitFor({ timeout: 8000 });
    const disabled = await pick.isDisabled();
    if (disabled) throw new Error("邀请面板里好友选项是灰的（online=false？）");
    await pick.locator("xpath=..").click();
    await page.waitForFunction(
      () => {
        const btn = document.querySelector('.bl-modal [data-m="send"]');
        return btn && !btn.disabled;
      },
      null,
      { timeout: 5000 },
    );
    await page.locator('.bl-modal [data-m="send"]').click();
    await page.waitForSelector(".bl-modal", { state: "hidden", timeout: 6000 }).catch(() => {});
    await page.screenshot({ path: path.join(SHOTS, "online-a-table.png") });

    // B：聊天里的邀请卡 → 加入
    await B.page.locator('#rail button[aria-label="消息"]').click();
    await B.page.waitForTimeout(600);
    const row = B.page.locator("#list .row").filter({ hasText: "邀请你来打中八" }).last();
    await row.waitFor({ timeout: 8000 });
    await row.click();
    await B.page.waitForSelector(".bl-invite", { timeout: 8000 });
    const inviteCard = B.page
      .locator(".bl-invite")
      .filter({ hasText: String(tableNow) })
      .last();
    await inviteCard.waitFor({ timeout: 5000 });
    await inviteCard.locator("button").first().click();
    await waitTable(B.page);
    check("客人从聊天邀请卡加入并进入牌桌", true);

    // 双方准备（按服务端状态补点，避免轮询时序让 ready 失效）
    for (let i = 0; i < 20; i++) {
      const cur = await apiViaCtx(A.ctx, IDS[0], "/api/peer/billiards/state");
      const w = cur.data.state;
      if (!w) break;
      if (w.phase === "aiming") break;
      if (!w.seats?.[0]?.ready)
        await page
          .locator('[data-b="ready"]')
          .click({ force: true })
          .catch(() => {});
      if (!w.seats?.[1]?.ready)
        await B.page
          .locator('[data-b="ready"]')
          .click({ force: true })
          .catch(() => {});
      await sleep(450);
    }
    await page.waitForFunction(
      () => (document.querySelector(".bl-turn")?.textContent ?? "").includes("轮到你出杆"),
      null,
      { timeout: 12000 },
    );
    await B.page.waitForFunction(() => (document.querySelector(".bl-turn")?.textContent ?? "").includes("等待"), null, {
      timeout: 12000,
    });
    await waitOverlayHidden(page);
    await waitOverlayHidden(B.page);
    await waitHint(page, "按住台面蓄力", 12000);
    check("双方准备后房主先手、客人等待", true);

    // 两边采样 hint 历史，验证回放提示都出现
    await installHintSampler(page);
    await installHintSampler(B.page);
    const obox = await page.locator(".bl-stage canvas").boundingBox();
    const ocx = obox.x + obox.width / 2;
    const ocy = obox.y + obox.height / 2;
    await page.mouse.move(ocx, ocy);
    await page.mouse.down();
    let opower = "0%";
    for (let i = 0; i < 30; i++) {
      await page.waitForTimeout(100);
      opower = await page.locator(".bl-power-val").first().innerText();
      if (Number(opower.replace(/[^\d.]/g, "")) > 0) break;
    }
    await page.mouse.up();
    check("联机房主蓄力出杆", Number(opower.replace(/[^\d.]/g, "")) > 0, opower);

    // 等客人轮到自由球 / 出杆，且两边都不在回放
    let switched = false;
    for (let t = 0; t < 60; t++) {
      const bTurn = await B.page.locator(".bl-turn").innerText();
      const bHint = await B.page.locator(".bl-hint").innerText();
      const aHint = await page.locator(".bl-hint").innerText();
      const aTurn = await page.locator(".bl-turn").innerText();
      if (
        (/自由球|轮到你/.test(bTurn) || /自由球|轮到你/.test(bHint)) &&
        !bHint.includes("回放") &&
        !aHint.includes("回放")
      ) {
        switched = true;
        log(`联机交换回合：A=${aTurn} / ${aHint}  B=${bTurn} / ${bHint}`);
        break;
      }
      await sleep(700);
    }
    check("一杆后轮到客人（自由球或直接出杆）", switched);
    const aHints = await readHints(page);
    const bHints = await readHints(B.page);
    check(
      "房主看到回放这一杆",
      aHints.some((h) => h.includes("回放")),
      aHints.join(" | ").slice(0, 140),
    );
    check(
      "客人看到回放这一杆",
      bHints.some((h) => h.includes("回放")),
      bHints.join(" | ").slice(0, 140),
    );
    await page.screenshot({ path: path.join(SHOTS, "online-a-after-shot.png") });
    await B.page.screenshot({ path: path.join(SHOTS, "online-b-turn.png") });
    await B.ctx.close();
  } catch (err) {
    check("联机页面链路", false, (err instanceof Error ? err.message : String(err)).slice(0, 300));
    await page.screenshot({ path: path.join(SHOTS, "online-fail.png") }).catch(() => {});
  }

  check("页面无未捕获异常", errors.length === 0, errors.slice(0, 3).join(" ; "));
  await A.ctx.close();
}

try {
  await runUi();
} catch (err) {
  check("页面部分执行", false, (err instanceof Error ? (err.stack ?? err.message) : String(err)).slice(0, 500));
} finally {
  await browser.close().catch(() => {});
  await cleanup();
}

console.log(`\n${bad ? `${bad} 条失败` : "全绿"}  截图：${SHOTS}`);
process.exit(bad ? 1 : 0);
