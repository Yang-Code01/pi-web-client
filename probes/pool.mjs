/**
 * 中八端到端（#953）。两份真内网通、真桥、真页面：开桌 → 邀请 → 加入 → 准备 → 开球 → 换手 → 认输 → 再战。
 *
 * 要两份测试环境（同机、互相是好友）。先起：
 *   node .pi/skills/pi-web-client-test-dev/bin/env.mjs start --dir <worktree> --name pool1 --peers 1 --build --no-open
 *   … --name pool2 …
 * 端口从 instances.json 里按名字取（也可以 PI_POOL_BRIDGES=17900,17906 直接指定）。
 *
 * 同机多实例之间 UDP 组播不通（`/status` 的 `online` 是空的），所以脚本开头会把对方的 announce 口
 * 手动加进 discovery、再互加好友 —— 不做这一步，邀请与出站 join 都会失败。
 *
 * 验的东西：
 *   1. 协议：开桌 / 邀请卡（旧客户端只看到文字）/ 加入 / 已开桌再开桌 409 / 准备 / 回合校验 /
 *      版本号 409 带最新快照 / 口令 403 / 本杆只下发一次 / 本地确定性重算与权威球位一致；
 *   2. 页面：游戏页「中八」卡片 → 开桌 → 邀请浮层 → 聊天里的邀请卡加入 → 准备 → 鼠标拖动瞄准蓄力出杆 →
 *      两端看到同一杆（球位一致）→ 对方认输 → 结算层与成绩 → 再战需对方确认；
 *   3. 字号 150% 下球台、底栏与结算层都在视口里；
 *   4. 全程无 console 错误（`pageerror`）。
 *
 * Run: npm --prefix peer run build && npm --prefix bridge run build && npm --prefix web run build &&
 *      node probes/pool.mjs [--no-ui]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { simulateShot } from "../peer/src/game/pool/physics.ts";

const OUT = path.join(REPO, ".scratch/pool-e2e");
const SHOTS = path.join(OUT, "shots");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(SHOTS, { recursive: true });

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
/** 前置条件不成立就地收尾：后面的解构会抛 TypeError，整段探针崩掉就看不到后面的结论了。 */
const fatal = (name, extra = "") => {
  check(name, false, extra);
  console.log(`\n探针提前结束（${bad} 条失败）  截图：${SHOTS}`);
  process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------------------------------------------------------------- 找两份测试环境

/** instances.json 的两种形状（数组 / {instances: [...]}）统一成数组。 */
function instanceList(all) {
  if (!all) return [];
  return Array.isArray(all) ? all : (all.instances ?? Object.values(all));
}

/** 测试环境的 state 根：`PI_TEST_STATE_DIR` 可以整体挪盘，别只看家目录。 */
function stateRoot() {
  return process.env.PI_TEST_STATE_DIR ?? path.join(os.homedir(), ".pi/agent/state/pi-web-test-dev");
}

function instances() {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateRoot(), "instances.json"), "utf8"));
  } catch {
    return null;
  }
}

function targets() {
  const env = process.env.PI_POOL_BRIDGES;
  const all = instances();
  const list = instanceList(all);
  const root = stateRoot();
  if (env) {
    return env.split(",").map((raw, i) => {
      const [bridge, peer] = raw.split(":");
      // 端口指定的实例也在 instances.json 里登记着，名字与 state 目录按端口回查，别瞎猜。
      const hit = list.find((it) => Number(it.ports?.bridge ?? it.bridge) === Number(bridge));
      return {
        name: hit ? (hit.id ?? hit.name) : `t${i + 1}`,
        bridge: Number(bridge),
        peer: Number(peer || hit?.ports?.peer || hit?.peer || 0),
        announce: Number(hit?.ports?.announce ?? 0),
        state: hit?.state ?? path.join(root, `t${i + 1}`),
      };
    });
  }
  if (!all)
    throw new Error("找不到 instances.json；先用 test-dev 技能起 pool1/pool2，或设 PI_POOL_BRIDGES=17900,17906");
  const byName = new Map(list.map((it) => [it.id ?? it.name, it]));
  const out = [];
  for (const name of ["pool1", "pool2"]) {
    const it = byName.get(name);
    if (!it) throw new Error(`instances.json 里没有 ${name}；先起两份测试环境`);
    out.push({
      name,
      bridge: it.ports?.bridge ?? it.bridge,
      peer: it.ports?.peer ?? it.peer,
      announce: it.ports?.announce ?? 0,
      state: it.state,
    });
  }
  return out;
}

const IDS = targets();
const NO_UI = process.argv.includes("--no-ui");

// ---------------------------------------------------------------- 打桥 / 打 peer

const jars = new Map();
async function collect(res) {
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
  jars.set(id.name, await collect(res));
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

const poolApi = (i, pathname, body) => api(IDS[i], `/api/peer/pool${pathname}`, body);

/** 客人那台的快照：`since` 决定要不要把这一杆再发一遍（#951）。 */
async function snap(i, since) {
  const q = since === undefined ? "" : `?since=${since}`;
  const r = await poolApi(i, `/state${q}`);
  if (r.status !== 200) throw new Error(`state ${IDS[i].name} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.state;
}

async function act(i, action, s, key) {
  return poolApi(i, "/act", { act: action, rev: s.rev, key });
}

// ================================================================ 协议部分

log("bridge:", IDS.map((i) => `${i.name}=${i.bridge}`).join(" "));
for (const id of IDS) await login(id);

// 清掉上次留下的桌：房主关桌，客人离桌（只 leave 的话桌子还开着，下一轮开桌会在旧桌上继续）。
for (let i = 0; i < IDS.length; i++) {
  for (let n = 0; n < 2; n++) {
    const st = await poolApi(i, "/state");
    if (st.status !== 200 || !st.data.current) break;
    if (st.data.current.role === "host") await poolApi(i, "/close", {});
    else await poolApi(i, "/leave", {});
  }
}

const nodes = [];
for (const id of IDS) {
  const st = await peerOf(id);
  nodes.push(st.nodeId);
  check(`${id.name} 的 peer 在跑`, st.ok === true, st.nickname);
}

// 同机多实例 UDP 组播不通：互相把对方的 announce 口手动加进 discovery，再互加好友。
for (let i = 0; i < IDS.length; i++) {
  const other = IDS[1 - i];
  await api(IDS[i], "/api/peer/add", { addr: `127.0.0.1:${other.announce}` });
}
await sleep(3500);
for (let i = 0; i < IDS.length; i++) {
  const r = await api(IDS[i], "/api/peer/friend", { peer: nodes[1 - i], action: "quick" });
  check(`${IDS[i].name} 把对方加成了好友`, r.status === 200, r.data.error ?? "");
}

const opened = await poolApi(0, "/open", {});
check("开桌 200", opened.status === 200, JSON.stringify(opened.data).slice(0, 120));
if (opened.status !== 200) fatal("开桌失败，后面的断言没有对象");
const { tableId, token, host } = opened.data.current;
const key0 = opened.data.current.key;
check("桌号 4 位数字", /^\d{4}$/.test(String(tableId)), String(tableId));
check("桌令牌 16 位十六进制", /^[0-9a-f]{16}$/.test(String(token)), String(token));
check("房主自己坐 0 号位", opened.data.state.seats[0]?.nodeId === nodes[0] && opened.data.state.phase === "waiting");

const again = await poolApi(0, "/open", {});
check("已开桌再开桌 409", again.status === 409, again.data.error);

const invite = await poolApi(0, "/invite", { to: [nodes[1]] });
check("发邀请 200", invite.status === 200 && invite.data.sent === 1, JSON.stringify(invite.data));
const hist = await api(IDS[1], `/api/peer/messages?peer=${encodeURIComponent(host)}`);
const card = (hist.data.entries ?? []).filter((e) => e.pool).at(-1);
check("邀请卡落在收件方的历史里", Boolean(card), card ? "" : "没有 pool 字段");
check("邀请卡带桌号与令牌", card?.pool?.tableId === tableId && card?.pool?.token === token);
check("邀请卡仍是 text（旧版看得见）", card?.kind === "text" && /邀请/.test(card?.text ?? ""), card?.text);
check("邀请卡不带斗地主的 game 字段", card?.game === undefined);

const wrong = await poolApi(1, "/join", { invite: { tableId, token: "0".repeat(16), host } });
check("错令牌 403", wrong.status === 403, wrong.data.error);

const joined = await poolApi(1, "/join", { invite: { tableId, token, host } });
check("客人加入 200", joined.status === 200, JSON.stringify(joined.data).slice(0, 120));
if (joined.status !== 200) fatal("加入失败，后面的断言没有对象");
const key1 = joined.data.current.key;
const first = joined.data.state;
check("同桌", first.tableId === tableId && first.seats[0]?.nodeId === nodes[0] && first.seats[1]?.nodeId === nodes[1]);
check("同摆法", first.rackSeed === opened.data.state.rackSeed && first.balls.length === 16);
check("同先手（房主开球）", first.turn === 0);
check("坐满但没人准备", first.phase === "ready" && first.deadline === null);
check("两把座位口令不同", key0 !== key1 && /^[0-9a-f]{16}$/.test(key1));

const early = await act(0, { kind: "shoot", dirX: 1, dirY: 0, power: 60, tipX: 0, tipY: 0 }, first, key0);
check("没准备就出杆 409", early.status === 409, early.data.error);
await act(0, { kind: "ready" }, first, key0);
const half = await snap(1);
check("只有一方准备仍不开打", half.phase === "ready" && half.seats[0].ready && !half.seats[1].ready, half.phase);
const both = await act(1, { kind: "ready" }, half, key1);
check("双方都准备了才开打", both.status === 200 && both.data.state.phase === "aiming", both.data.error ?? "");

const SHOOT = { kind: "shoot", dirX: 1, dirY: 0, power: 60, tipX: 0, tipY: 0 };
const broke = await act(0, SHOOT, both.data.state, key0);
check("房主开球 200", broke.status === 200, broke.data.error ?? "");
const shot = broke.data.state.shot;
check("动作回带这一杆记录", shot?.seq === 1 && shot.by === 0 && shot.power === 60);
const seen0 = await snap(1, 0);
check("客人 since=0 拿到这一杆", seen0.shot?.seq === 1);
const seen1 = await snap(1, 1);
check("客人 since=1 不再下发（同一杆只发一次）", seen1.shot === null, JSON.stringify(seen1.shot));
check("换手到客人", seen0.turn === 1, `turn=${seen0.turn}`);

// 确定性：同一份输入跑两次逐位相同；浏览器端重算出来的球位与权威快照一致。
const input = { dirX: shot.dirX, dirY: shot.dirY, power: shot.power, tipX: shot.tipX, tipY: shot.tipY };
const runA = simulateShot(shot.balls0, input, { frameStride: 10 });
const runB = simulateShot(shot.balls0, input, { frameStride: 10 });
check("两次重算逐位相同", JSON.stringify(runA) === JSON.stringify(runB));
let worst = 0;
for (const b of broke.data.state.balls) {
  if (b.pocketed) continue;
  const local = runA.balls.find((x) => x.id === b.id);
  worst = Math.max(worst, Math.sqrt((b.x - local.x) ** 2 + (b.y - local.y) ** 2));
}
check("本地重算与权威球位 < 0.5mm", worst < 0.5, `最大偏差 ${worst.toFixed(6)}mm`);

const notMine = await act(0, SHOOT, seen0, key0);
check(
  "不是自己回合 409 带最新快照",
  notMine.status === 409 && notMine.data.state?.rev === seen0.rev,
  notMine.data.error,
);
const stale = await act(1, SHOOT, { rev: 1 }, key1);
check("版本落后 409 带最新快照", stale.status === 409 && stale.data.state?.rev >= seen0.rev, stale.data.error);
const badKey = await act(1, SHOOT, seen0, "0".repeat(16));
check("口令不对 403", badKey.status === 403, badKey.data.error);

// 客人出第二杆（同样的方向，力度小一点），房主那台 since=1 也能拿到第 2 杆。
const second = await act(1, { ...SHOOT, power: 30 }, seen0, key1);
check("客人出杆 200", second.status === 200, second.data.error ?? "");
const hostSees = await snap(0, 1);
check("房主拿到第 2 杆", hostSees.shot?.seq === 2 && hostSees.shot.by === 1);
check("第 2 杆后球位两端一致", JSON.stringify(hostSees.balls) === JSON.stringify(second.data.state.balls));

// 认输 → 结算 → 战绩与成绩条 → 再战要对方确认。
const before0 = (await poolApi(0, "/scores")).data;
const before1 = (await poolApi(1, "/scores")).data;
const give = await act(1, { kind: "forfeit" }, second.data.state, key1);
check("客人认输 200", give.status === 200, give.data.error ?? "");
const over = give.data.state;
check(
  "认输判房主胜",
  over.phase === "over" && over.result?.winner === 0 && over.result?.reason === "forfeit",
  JSON.stringify(over.result),
);
check("比分记到 0 号位", over.score[0] === 1 && over.score[1] === 0, JSON.stringify(over.score));
await sleep(1200);
const book0 = await poolApi(0, "/scores");
const book1 = await poolApi(1, "/scores");
// 战绩落在本机文件里、跨轮累计，所以量的是这一局的增量而不是绝对值。
check(
  "房主战绩记了一胜",
  book0.data.wins === before0.wins + 1 && book0.data.losses === before0.losses,
  JSON.stringify(book0.data).slice(0, 120),
);
check(
  "客人战绩记了一负",
  book1.data.wins === before1.wins && book1.data.losses === before1.losses + 1,
  JSON.stringify(book1.data).slice(0, 120),
);
const hostHist = await api(IDS[0], `/api/peer/messages?peer=${encodeURIComponent(nodes[1])}`);
const resultCard = (hostHist.data.entries ?? []).filter((e) => e.poolResult).at(-1);
check(
  "成绩条发给了客人",
  Boolean(resultCard) && resultCard.poolResult.won === false,
  resultCard ? resultCard.text : "没有 poolResult",
);

const ask = await act(0, { kind: "rematch" }, over, key0);
check("房主发起再战 200", ask.status === 200, ask.data.error ?? "");
check(
  "对方没确认前不开打",
  ask.data.state.phase === "over" && ask.data.state.rematch === 0,
  JSON.stringify(ask.data.state.rematch),
);
const agree = await act(1, { kind: "rematch" }, ask.data.state, key1);
check(
  "客人确认后重摆开打",
  agree.status === 200 && agree.data.state.phase === "aiming" && agree.data.state.shot === null,
  agree.data.error ?? "",
);
check(
  "先手逐局轮换（这一局客人开球）",
  agree.data.state.turn === 1 && agree.data.state.breaker === 1,
  `turn=${agree.data.state.turn}`,
);
check(
  "第 2 局清空花色与进袋",
  agree.data.state.groups.every((g) => g === null) && agree.data.state.potted.length === 0,
);

// ================================================================ 斗地主回归（#953 验收 ④）

// 中八与斗地主共用同一个桥与同一份消息历史：接进去之后，斗地主的开桌 / 邀请 / 加入不能坏，
// 斗地主的邀请卡也不能沾上中八的字段。两台都打完一局中八了，这里的断言才有意义。
{
  const open = await api(IDS[0], "/api/peer/game/open", {});
  check("斗地主开桌 200", open.status === 200, JSON.stringify(open.data).slice(0, 100));
  if (open.status === 200) {
    const { tableId, token, host } = open.data.current ?? open.data;
    const inv = await api(IDS[0], "/api/peer/game/invite", { to: [nodes[1]] });
    check("斗地主邀请 200", inv.status === 200 && inv.data.sent === 1, JSON.stringify(inv.data).slice(0, 100));
    const ddzHist = await api(IDS[1], `/api/peer/messages?peer=${encodeURIComponent(host)}`);
    const ddzCard = (ddzHist.data.entries ?? []).filter((e) => e.game).at(-1);
    check("斗地主邀请卡带的是 game 字段", Boolean(ddzCard), ddzCard ? ddzCard.text : "没有");
    check("斗地主邀请卡不带中八的 pool 字段", Boolean(ddzCard) && ddzCard.pool === undefined);
    const joinDdz = await api(IDS[1], "/api/peer/game/join", { tableId, token, host });
    check("斗地主加入 200", joinDdz.status === 200, joinDdz.data.error ?? "");
    const ddzState = await api(IDS[1], "/api/peer/game/state");
    check(
      "斗地主状态 200 且两座都有人",
      ddzState.status === 200 && (ddzState.data.state?.seats?.length ?? 0) >= 2,
      `seats=${ddzState.data.state?.seats?.length}`,
    );
    await api(IDS[0], "/api/peer/game/close", {});
  }
  // 中八那张桌还在打（第 2 局刚开打）：斗地主开桌再关桌，不能动它。
  const poolAfter = await poolApi(0, "/state");
  check(
    "斗地主开桌 / 关桌不动中八那张桌",
    poolAfter.status === 200 && poolAfter.data.state?.tableId === tableId && poolAfter.data.state?.phase === "aiming",
    `${poolAfter.status} ${poolAfter.data.state?.tableId} ${poolAfter.data.state?.phase}`,
  );
}

// ================================================================ 页面部分

if (!NO_UI) {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch();
  const fail = [];
  const pages = [];
  for (const id of IDS) {
    // 斗地主的教训：不带 locale 时默认 en-US，界面变英文，断言中文的用例会假失败。
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
    const login2 = await ctx.request.post(`http://127.0.0.1:${id.bridge}/api/login`, { data: { passphrase: "test" } });
    check(`${id.name} 页面登录`, login2.ok(), `HTTP ${login2.status()}`);
    const page = await ctx.newPage();
    // 页面是用 ctx.newPage() 建的，`browser.on("page")` 收不到；直接挂在这儿才会真收集。
    page.on("pageerror", (e) => fail.push(`${id.name} ${e.message}`));
    // 关桌 / 认输都会 confirm：不接的话 Playwright 默认 dismiss，点了等于没点。
    page.on("dialog", (d) => void d.accept());
    await page.addInitScript(() => window.localStorage.setItem("peer.gameUnlocked", "1"));
    await page.goto(`http://127.0.0.1:${id.bridge}/peer`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#rail button", { timeout: 15000 });
    pages.push({ id, page, ctx });
  }

  const railLabels = await pages[0].page.$$eval("#rail button", (els) => els.map((e) => e.getAttribute("aria-label")));
  check("导航里出现「游戏」", railLabels.includes("游戏"), railLabels.join(" / "));

  const openGame = async (page) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.locator('#rail button[aria-label="游戏"]').click();
      // 游戏页默认停在第一个 tab（斗地主），先切到「中八」。
      const tab = page.locator(".gp-tab", { hasText: "中八" }).last();
      await tab.waitFor({ timeout: 8000 }).catch(() => {});
      await tab.click().catch(() => {});
      const got = await page.waitForSelector(".pool-hall, .pool-board", { timeout: 8000 }).catch(() => null);
      if (!got) continue;
      if (!(await page.locator(".pool-board").count())) return;
      await page.evaluate(async () => {
        const j = await fetch("/api/peer/pool/state").then((r) => r.json());
        await fetch(j?.current?.role === "host" ? "/api/peer/pool/close" : "/api/peer/pool/leave", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
      });
      await page.waitForTimeout(600);
    }
    await page.waitForSelector(".pool-hall", { timeout: 8000 });
  };
  for (const { page } of pages) await openGame(page);
  await pages[0].page.screenshot({ path: path.join(SHOTS, "hall.png") });
  check("大厅画出了中八卡片", (await pages[0].page.locator(".pool-hall").count()) === 1);
  check("大厅显示战绩一行", /战绩/.test(await pages[0].page.locator(".pool-hall-book").innerText()));

  // 房主：开桌 → 邀请浮层 → 勾人 → 发送
  await pages[0].page.locator(".pool-hall button", { hasText: "开一桌" }).click();
  await pages[0].page.waitForSelector(".pool-board", { timeout: 8000 });
  check("开桌后进球台", (await pages[0].page.locator(".pool-canvas").count()) === 1);
  await pages[0].page.locator(".pool-tools button", { hasText: "邀请好友" }).click();
  await pages[0].page.waitForSelector(".pool-invite-box", { timeout: 5000 });
  const rows = pages[0].page.locator(".pool-invite-row input");
  check("邀请浮层里有联系人", (await rows.count()) >= 1, String(await rows.count()));
  await rows.first().check();
  await pages[0].page.screenshot({ path: path.join(SHOTS, "invite.png") });
  await pages[0].page.locator(".pool-invite-box button", { hasText: "发送邀请" }).click();

  // 客人：从聊天里的邀请卡进桌
  const guest = pages[1].page;
  await guest.locator('#rail button[aria-label="消息"]').click();
  await guest.waitForSelector("#list .row", { timeout: 8000 });
  await guest.locator("#list .row", { hasText: IDS[0].name }).first().click();
  await guest.waitForSelector(".pool-invite", { timeout: 8000 });
  await guest.screenshot({ path: path.join(SHOTS, "invite-card.png") });
  await guest.locator(".pool-invite button", { hasText: "加入球桌" }).last().click();
  await guest.waitForSelector(".pool-board", { timeout: 8000 });
  check("客人页面从邀请卡进了球台", (await guest.locator(".pool-canvas").count()) === 1);

  // 双方准备
  for (const { page } of pages) {
    const ready = page.locator(".pool-tools button", { hasText: "准备" });
    await ready
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => {});
    await ready.first().click();
  }
  await pages[0].page.waitForFunction(
    () => !document.querySelector(".pool-hint")?.textContent?.includes("准备"),
    null,
    {
      timeout: 8000,
    },
  );
  check("双方准备后提示不再是「准备」", !(await pages[0].page.locator(".pool-hint").innerText()).includes("准备"));

  // 房主在画布上按住蓄力、松手出杆（真实鼠标事件）。
  // 按住得够久：不到 MIN_POWER（8，约 120ms）的轻点不出杆（评审收口加的闸），所以这里按住 300ms。
  const box = await pages[0].page.locator(".pool-canvas").boundingBox();
  if (!box) fatal("球台画布没有尺寸");
  const cx = box.x + box.width * 0.35;
  const cy = box.y + box.height * 0.5;
  await pages[0].page.mouse.move(cx, cy);
  await pages[0].page.mouse.down();
  await pages[0].page.mouse.move(cx + 30, cy + 6, { steps: 4 });
  await sleep(300);
  await pages[0].page.mouse.up();
  await pages[0].page
    .waitForFunction(() => document.querySelector(".pool-hint")?.textContent?.includes("滚动"), null, {
      timeout: 8000,
    })
    .catch(() => {});
  check("松手后开始滚动动画", /滚动/.test(await pages[0].page.locator(".pool-hint").innerText()));
  await pages[0].page.screenshot({ path: path.join(SHOTS, "rolling.png") });

  // 等两端动画播完，两边球位一致（页面自己会按权威快照吸附，这里量页面里的状态）。
  await sleep(9000);
  const shotSeen = await snap(1, 0);
  check("客人那台也看到了这一杆", shotSeen.shot?.seq === 1, JSON.stringify(shotSeen.shot?.seq ?? null));
  await pages[0].page.screenshot({ path: path.join(SHOTS, "after-break.png") });
  await guest.screenshot({ path: path.join(SHOTS, "guest-after-break.png") });

  // 客人认输（连点两次确认）
  const forfeit = guest.locator(".pool-tools button", { hasText: "认输" });
  await forfeit
    .first()
    .waitFor({ timeout: 8000 })
    .catch(() => {});
  await forfeit.first().click();
  check("第一次点认输只是武装", /再点一次/.test(await forfeit.first().innerText()));
  await forfeit.first().click();
  await pages[0].page.waitForSelector(".pool-result:not([hidden])", { timeout: 10000 });
  await pages[0].page.screenshot({ path: path.join(SHOTS, "result.png") });
  check("房主页面出现结算层", (await pages[0].page.locator(".pool-result:not([hidden])").count()) === 1);
  check("结算层写明谁赢与原因", /赢了/.test(await pages[0].page.locator(".pool-result-text").innerText()));

  // 字号 150%：球台、底栏、结算层都在视口里（#950 验收第 9 条）。
  await pages[0].page.evaluate(() => document.documentElement.style.setProperty("--ui-scale", "1.5"));
  await pages[0].page.waitForTimeout(700);
  const overflow = await pages[0].page.evaluate(() => {
    const bad = [];
    for (const sel of [".pool-canvas", ".pool-controls", ".pool-result"]) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom > window.innerHeight + 1 || r.right > window.innerWidth + 1 || r.top < -1) bad.push(sel);
    }
    return bad;
  });
  check("字号 150% 下球台 / 底栏 / 结算层不溢出", overflow.length === 0, overflow.join(" / "));
  await pages[0].page.screenshot({ path: path.join(SHOTS, "scale-150.png") });

  check("全程无 console 错误", fail.length === 0, fail.slice(0, 3).join(" | "));
  await browser.close();
}

console.log(bad === 0 ? `\n全部通过` : `\n${bad} 条失败`);
console.log(`截图：${SHOTS}`);
process.exit(bad === 0 ? 0 : 1);
