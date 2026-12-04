/**
 * 斗地主端到端（D509–D516）。三份真内网通、真桥、真页面，跑完一局。
 *
 * 要三份测试环境（同机、互相是好友）。先起：
 *   node .pi/skills/pi-web-client-test-dev/bin/env.mjs start --dir <worktree> --name dz1 --peers 1 --build --no-open
 *   … --name dz2 … / --name dz3 …
 * 端口从 instances.json 里按名字取（也可以 PI_DDZ_BRIDGES=17888,17894,17900 直接指定）。
 *
 * 验的东西：
 *   1. 开桌 / 加入 / 准备 → 叫牌 → 出牌 → 结算的整条链路（三家走各自的桥与 peer）；
 *   2. 邀请卡是 `kind:"text"` + `game` payload，旧版照常显示文字；
 *   3. 手牌只自己看得见（别人那条只有剩牌数）、底牌确定地主前不下发；
 *   4. rev 冲突回 409 带快照、同一手重放幂等、错令牌 403、坐满 409、关桌后 410；
 *   5. 三家守恒、各自那台机器上落了成绩（含远端投递过来的）；
 *   6. 页面：解锁 → 游戏页 → 开桌 → 从聊天里的邀请卡加入 → 准备 → 叫牌 → 手牌/倒计时/选牌。
 *
 * Run: npm --prefix peer run build && npm --prefix bridge run build && npm --prefix web run build &&
 *      node probes/dou-dizhu.mjs [--no-ui]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { parseCombo } from "../peer/src/game/rules.ts";
import { suggestMove } from "../peer/src/game/ai.ts";

const OUT = path.join(REPO, ".scratch/dou-dizhu");
const SHOTS = path.join(OUT, "shots");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(SHOTS, { recursive: true });

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
/** 前置条件不成立就地收尾：后面的 snap(null) 会抛 TypeError，整段探针崩掉就看不到后面的结论了。 */
const fatal = (name, extra = "") => {
  check(name, false, extra);
  console.log(`
1 条失败（探针提前结束）  截图：${SHOTS}`);
  process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 轮询某个选择器的数量，最多等 `ms`：一次性演出（气泡、道具）别用固定 sleep 赌时序。 */
async function pollCount(page, selector, ms) {
  for (let t = 0; t < ms; t += 100) {
    if ((await page.locator(selector).count()) > 0) return true;
    await sleep(100);
  }
  return false;
}
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------------------------------------------------------------- 找三份测试环境

/** instances.json 的两种形状（数组 / {instances: [...]}）统一成数组。 */
function instanceList(all) {
  if (!all) return [];
  return Array.isArray(all) ? all : (all.instances ?? Object.values(all));
}

/** 测试环境的 state 根：`PI_TEST_STATE_DIR` 可以整体挪盘（技能文档里就是这么写的），别只看家目录。 */
function stateRoot() {
  return process.env.PI_TEST_STATE_DIR ?? path.join(os.homedir(), ".pi/agent/state/pi-web-test-dev");
}

function instances() {
  const file = path.join(stateRoot(), "instances.json");
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function targets() {
  const env = process.env.PI_DDZ_BRIDGES;
  if (env) {
    const list = instanceList(instances());
    return env.split(",").map((raw, i) => {
      const [bridge, peer] = raw.split(":");
      const root = stateRoot();
      // 端口指定的实例也在 instances.json 里登记着，名字与 state 目录按端口回查，别瞎猜 t1/t2/t3。
      const hit = list.find((it) => Number(it.ports?.bridge ?? it.bridge) === Number(bridge));
      // 手写端口时可以只给 bridge（`PI_DDZ_BRIDGES=17888,17894,17900` 就是这么用的）：
      // peer 端口从回查到的 instances.json 那条记录里补，否则 peer 变成 0，后面 fetch /status 直接抛。
      const peerPort = Number(peer || hit?.ports?.peer || hit?.peer || 0);
      return {
        name: hit ? (hit.id ?? hit.name) : `t${i + 1}`,
        bridge: Number(bridge),
        peer: peerPort,
        state: hit?.state ?? path.join(root, `t${i + 1}`),
      };
    });
  }
  const all = instances();
  if (!all)
    throw new Error("找不到 instances.json；先用 test-dev 技能起 dz1/dz2/dz3，或设 PI_DDZ_BRIDGES=17888,17894,17900");
  const list = instanceList(all);
  const byName = new Map(list.map((it) => [it.id ?? it.name, it]));
  const out = [];
  for (const name of ["dz1", "dz2", "dz3"]) {
    const it = byName.get(name);
    if (!it) throw new Error(`instances.json 里没有 ${name}；先起三份测试环境`);
    out.push({ name, bridge: it.ports?.bridge ?? it.bridge, peer: it.ports?.peer ?? it.peer, state: it.state });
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

async function snap(i) {
  const r = await api(IDS[i], "/api/peer/game/state");
  if (r.status !== 200) throw new Error(`state ${IDS[i].name} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.state;
}

async function act(i, action, s) {
  const r = await api(IDS[i], "/api/peer/game/act", { act: action, rev: s.rev, roundId: s.roundId });
  return r;
}

async function actOrThrow(i, action, s) {
  let r = await act(i, action, s);
  // 409 = 手上那份 rev 过期（托管 tick 或别人的动作刚推进过）：重拉一次再试，仍不行才算失败。
  if (r.status === 409) {
    const fresh = await snap(i);
    r = await act(i, action, fresh);
  }
  if (r.status !== 200)
    throw new Error(`act ${IDS[i].name} ${JSON.stringify(action)} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.state;
}

async function peerOf(id) {
  const res = await fetch(`http://127.0.0.1:${id.peer}/status`);
  return res.json();
}

/** 这份测试环境的 peer state 目录（instances.json 里登记的 `state`）。 */
function statePathOf(id) {
  return path.join(id.state, "peer-a", "game", "scores.json");
}

// ================================================================ 协议部分

log("bridge:", IDS.map((i) => `${i.name}=${i.bridge}`).join(" "));
for (const id of IDS) await login(id);

// 清掉上次留下的「我在那张桌」：客人离开，房主把桌关了（只 leave 的话桌子还开着，
// 下一轮开桌会在旧桌上继续，UI 段一进去就是牌桌、等不到大厅）。
for (const id of IDS) {
  for (let i = 0; i < 2; i++) {
    const st = await api(id, "/api/peer/game/state");
    if (st.status !== 200 || !st.data.state) break;
    const s = st.data.state;
    if (s.seat !== null && s.seats?.[s.seat]?.isHost) await api(id, "/api/peer/game/close", {});
    else await api(id, "/api/peer/game/leave", {});
  }
}

const nodes = [];
for (const id of IDS) {
  const st = await peerOf(id);
  nodes.push(st.nodeId);
  check(`${id.name} 的 peer 在跑`, st.ok === true, st.nickname);
}

const opened = await api(IDS[0], "/api/peer/game/open", {});
check("开桌 200", opened.status === 200, JSON.stringify(opened.data));
const { tableId, token, host } = opened.data;
check("桌号 4 位数字", /^\d{4}$/.test(String(tableId)), String(tableId));
check("桌令牌 16 位十六进制", /^[0-9a-f]{16}$/.test(String(token)), String(token));
check("开桌的人自己坐 0 号位", (await snap(0)).seat === 0);

const joinB = await api(IDS[1], "/api/peer/game/join", { tableId, token, host });
check("第二个人加入 200", joinB.status === 200, `seat=${joinB.data.state?.seat}`);
const joinC = await api(IDS[2], "/api/peer/game/join", { tableId, token, host });
check("第三个人加入 200", joinC.status === 200, `seat=${joinC.data.state?.seat}`);

let s = await snap(0);
check("三家坐满", s.seats.filter((x) => x.nodeId).length === 3, s.seats.map((x) => x.nickname).join(" / "));
check("房主标记在 0 号位", s.seats[0].isHost === true);

const wrongToken = await api(IDS[1], "/api/peer/game/join", { tableId, token: "0".repeat(16), host });
check("错令牌 403", wrongToken.status === 403, wrongToken.data.error);
const dupJoin = await api(IDS[1], "/api/peer/game/join", { tableId, token, host });
check("同一个人重复加入幂等", dupJoin.status === 200 && dupJoin.data.state.seat === 1);

// 邀请卡：kind:"text" + game payload（旧版照常显示文字）
const invite = await api(IDS[0], "/api/peer/game/invite", { to: [nodes[1]] });
check("发邀请 200", invite.status === 200, JSON.stringify(invite.data));
const hist = await api(IDS[1], `/api/peer/messages?peer=${encodeURIComponent(host)}`);
const card = (hist.data.entries ?? []).filter((e) => e.game).at(-1);
check("邀请卡落在收件方的历史里", Boolean(card), card ? JSON.stringify(card.game) : "没有 game 字段");
check("邀请卡带桌号与令牌", card?.game?.tableId === tableId && card?.game?.token === token);
check("邀请卡仍是 text（旧版看得见）", card?.kind === "text" && /邀请/.test(card?.text ?? ""), card?.text);

// 准备 → 叫牌
for (let i = 0; i < 3; i++) {
  const me = await snap(i);
  await actOrThrow(i, { kind: "ready", on: true }, me);
}
s = await snap(0);
check("三家准备后进入叫牌", s.phase === "bidding", s.phase);
check("发牌 17 张", (await snap(0)).hand.length === 17);
check("底牌确定地主前不下发", s.bottom === null);
const others = s.seats.filter((x) => x.seat !== 0);
check(
  "别人那条只有剩牌数、没有手牌",
  others.every((x) => x.cardCount === 17 && (x.hand === null || x.hand === undefined)),
  JSON.stringify(others.map((x) => [x.cardCount, x.hand ?? null])),
);

// rev 冲突与幂等
const stale = await act(0, { kind: "ready", on: false }, { rev: 1, roundId: s.roundId });
check("落后 rev 回 409", stale.status === 409, stale.data.error);

// 叫地主：先叫，再让下家抢一次（倍数 ×2），第三家不抢
let turn = s.turn;
if (turn === null) fatal("发牌后有人轮到叫牌", "turn=null");
let sc = await snap(turn);
const beforeRev = sc.rev;
const c1 = await act(turn, { kind: "call", yes: true }, sc);
check("叫地主 200", c1.status === 200);
const replay = await act(turn, { kind: "call", yes: true }, sc);
check(
  "同一手重放幂等（同一个 rev）",
  replay.status === 200 && replay.data.state.rev === c1.data.state.rev,
  `rev ${beforeRev} → ${replay.data.state.rev}`,
);

s = c1.data.state;
check("叫完进入抢地主", s.bidStage === "rob", String(s.bidStage));
const robber = s.turn;
sc = await snap(robber);
s = await actOrThrow(robber, { kind: "rob", yes: true }, sc);
check("抢一次后倍数 ×2", s.multiplier === 2, String(s.multiplier));
sc = await snap(s.turn);
s = await actOrThrow(sc.seat, { kind: "rob", yes: false }, sc);

// 叫完地主之后是「加倍」阶段（D510）：三家各自点一下，全部走完才开打。
for (let i = 0; i < 8; i++) {
  const st = await snap(0);
  if (st.phase === "playing") break;
  if (st.bidStage !== "double") {
    await sleep(80);
    continue;
  }
  const seat = st.turn;
  if (seat === null) break;
  const mine = await snap(seat);
  s = await actOrThrow(seat, { kind: "double", yes: seat === st.landlord }, mine);
}
check("加倍阶段三家走完", s.bidStage === null && s.doubles >= 1, `doubles=${s.doubles}`);
if (s.landlord === null || s.phase !== "playing") fatal("地主确定", `landlord=${s.landlord} phase=${s.phase}`);
check("地主手牌 20 张", (await snap(s.landlord)).hand.length === 20);
check("底牌亮出", Array.isArray(s.bottom) && s.bottom.length === 3);
check(
  "农民仍是 17 张",
  s.seats.filter((x) => x.seat !== s.landlord).every((x) => x.cardCount === 17),
);

// 打完这一局（托管那套贪心出牌，走真桥）
let steps = 0;
while (s.phase === "playing" && steps++ < 300) {
  const turnSeat = s.turn;
  if (turnSeat === null) {
    await sleep(100);
    s = await snap(0);
    continue;
  }
  const me = await snap(turnSeat);
  if (me.phase !== "playing") {
    s = await snap(0);
    continue;
  }
  const prev = me.lastPlay && me.lastPlay.seat !== turnSeat ? parseCombo(me.lastPlay.cards) : null;
  const pick = suggestMove(me.hand, prev);
  if (pick) {
    if (!prev) check("领出的是合法牌型", parseCombo(pick) !== null);
    s = await actOrThrow(turnSeat, { kind: "play", cards: pick }, me);
  } else {
    check("压不住时不出", prev !== null);
    s = await actOrThrow(turnSeat, { kind: "pass" }, me);
  }
}
check("一局打完", s.phase === "ended", `${steps} 手`);
const result = s.result;
check("有结算结果", Boolean(result));
if (result) {
  check("三家守恒", result.deltas.reduce((a, b) => a + b, 0) === 0, JSON.stringify(result.deltas));
  const lord = result.landlord;
  const others = result.deltas.map((d, i) => ({ d, i })).filter((x) => x.i !== lord);
  const sign = result.landlordWin ? -1 : 1; // 农民这一侧的方向
  check(
    "地主与两农民按各人倍数结算",
    result.deltas[lord] === -others.reduce((a, x) => a + x.d, 0) &&
      others.every(({ d, i }) => d === sign * (result.multipliers?.[i] ?? result.multiplier)),
    `mult=${JSON.stringify(result.multipliers)} deltas=${JSON.stringify(result.deltas)}`,
  );
  check("倍数与抢地主一致", result.multiplier >= 2, String(result.multiplier));
}

// 成绩：各自那台上都有（远端那两份是房主投递过来的）
for (let i = 0; i < 3; i++) {
  const sc2 = await api(IDS[i], "/api/peer/game/scores");
  const row = (sc2.data.recent ?? []).find((r) => r.roundId === result?.roundId);
  check(`${IDS[i].name} 落了自己的成绩`, Boolean(row), JSON.stringify(sc2.data.total));
  check(`${IDS[i].name} 的成绩与结算一致`, row?.delta === result?.deltas[i], `${row?.delta} vs ${result?.deltas[i]}`);
  const file = statePathOf(IDS[i]);
  const persisted = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  check(
    `${IDS[i].name} 写进了 game/scores.json`,
    Boolean(persisted) && (persisted.recent ?? []).some((r) => r.roundId === result?.roundId),
    file,
  );
}

// 第一局结束后：三个人都还坐着，还得再点准备
check("结算后回到房间阶段", (await snap(0)).phase === "ended" || (await snap(0)).phase === "room");

// 关桌 → 另外两台立刻 410，并且忘掉这张桌
const closed = await api(IDS[0], "/api/peer/game/close", {});
check("房主关桌 200", closed.status === 200);
const afterClose = await api(IDS[1], "/api/peer/game/state");
check("关桌后别人再拉状态是 410", afterClose.status === 410, afterClose.data.error);
const again = await api(IDS[1], "/api/peer/game/state");
check("且已经忘掉那张桌（再拉是 404 没有牌局）", again.status === 404, again.data.error);

// ================================================================ 页面部分

if (!NO_UI) {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch();
  const pages = [];
  const fail = [];

  for (const id of IDS) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
    const login2 = await ctx.request.post(`http://127.0.0.1:${id.bridge}/api/login`, {
      data: { passphrase: "test" },
    });
    check(`${id.name} 页面登录`, login2.ok(), `HTTP ${login2.status()}`);
    const page = await ctx.newPage();
    // 页面是用 ctx.newPage() 建的，`browser.on("page")` 根本收不到；直接挂在这儿才会真收集。
    page.on("pageerror", (e) => fail.push(`${id.name} ${e.message}`));
    // 关桌 / 换桌都会 confirm：不接的话 Playwright 默认 dismiss，点了等于没点。
    page.on("dialog", (d) => void d.accept());
    await page.addInitScript(() => window.localStorage.setItem("peer.gameUnlocked", "1"));
    await page.goto(`http://127.0.0.1:${id.bridge}/peer`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#rail button", { timeout: 15000 });
    pages.push({ id, page, ctx });
  }

  // 解锁后导航里应有第 5 页「游戏」
  const railLabels = await pages[0].page.$$eval("#rail button", (els) => els.map((e) => e.getAttribute("aria-label")));
  check("导航里出现「游戏」", railLabels.includes("游戏"), railLabels.join(" / "));

  // 上次中途失败可能把页面留在牌桌上（不是大厅）：直接从页面里打 API 退桌/关桌，再重进。
  const openGame = async (page) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.locator('#rail button[aria-label="游戏"]').click();
      const got = await page.waitForSelector(".ddz-hall, .ddz-table", { timeout: 8000 }).catch(() => null);
      if (!got) continue;
      if (!(await page.locator(".ddz-table").count())) return;
      await page.evaluate(async () => {
        const j = await fetch("/api/peer/game/state")
          .then((r) => r.json())
          .catch(() => null);
        const st = j?.state;
        const me = st?.seat;
        const isHost = me !== null && me !== undefined && st?.seats?.[me]?.isHost;
        await fetch(isHost ? "/api/peer/game/close" : "/api/peer/game/leave", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }).catch(() => {});
      });
      await page.waitForTimeout(500);
    }
    await page.waitForSelector(".ddz-hall", { timeout: 8000 });
  };

  for (const { page } of pages) await openGame(page);
  await pages[0].page.screenshot({ path: path.join(SHOTS, "hall.png") });
  check("大厅画出了斗地主卡片", (await pages[0].page.locator(".ddz-game").count()) >= 1);

  await pages[0].page.locator(".ddz-game button", { hasText: "开一张桌" }).click();
  await pages[0].page.waitForSelector(".ddz-table", { timeout: 8000 });
  check("开桌后进牌桌", (await pages[0].page.locator(".ddz-table").count()) === 1);
  check("牌桌上两个空座位", (await pages[0].page.locator(".ddz-seat.empty").count()) === 2);
  const tid = (await pages[0].page.locator(".ddz-tid").innerText()).match(/\d{4}/)?.[0] ?? "";
  check("牌桌显示桌号", /^\d{4}$/.test(tid), tid);

  // 邀请：从牌桌的「邀请好友」勾两个人
  await pages[0].page.locator(".ddz-actions button", { hasText: "邀请好友" }).click();
  await pages[0].page.waitForSelector(".ddz-invite-pop", { timeout: 5000 });
  const rows = pages[0].page.locator(".ddz-invite-row input");
  const n = await rows.count();
  check("邀请浮层里有联系人", n >= 2, String(n));
  for (let i = 0; i < Math.min(2, n); i++) await rows.nth(i).check();
  await pages[0].page.screenshot({ path: path.join(SHOTS, "invite.png") });
  await pages[0].page.locator(".ddz-invite-foot button", { hasText: "发邀请" }).click();

  // 收件人从聊天里的邀请卡进桌
  for (const { page } of pages.slice(1)) {
    await page.locator('#rail button[aria-label="消息"]').click();
    await page.waitForSelector("#list .row", { timeout: 8000 });
    await page.locator("#list .row", { hasText: IDS[0].name }).first().click();
    await page.waitForSelector(".ddz-invite", { timeout: 8000 });
    // 聊天里可能躺着一张老邀请：点最新那张（老的桌早就散了，点了是 404）。
    await page.locator(".ddz-invite button", { hasText: "加入牌桌" }).last().click();
    await page.waitForSelector(".ddz-table", { timeout: 8000 });
  }
  check(
    "三台页面都在牌桌上",
    (await Promise.all(pages.map(({ page }) => page.locator(".ddz-table").count()))).every((c) => c === 1),
  );
  // 座位要等宿主那页轮询回来（500ms 一轮），别立刻数。
  await pages[0].page
    .waitForFunction(() => document.querySelectorAll(".ddz-seat:not(.empty)").length === 3, null, { timeout: 10000 })
    .catch(() => {});
  check("牌桌坐满三格", (await pages[0].page.locator(".ddz-seat:not(.empty)").count()) === 3);

  // 都点准备（按钮在主栏里，等它出现再点）
  for (const { page } of pages) {
    const ready = page.locator(".ddz-actions button", { hasText: "准备" });
    await ready
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => {});
    if (await ready.count()) await ready.first().click();
    await sleep(250);
  }
  // 三家准备齐了才发牌：按钮点完到页面看到「叫地主」还差一轮轮询，这里按服务端状态等。
  let dealt = false;
  for (let i = 0; i < 30 && !dealt; i++) {
    dealt = (
      await Promise.all(
        pages.map(({ page }) =>
          page
            .evaluate(() =>
              fetch("/api/peer/game/state")
                .then((r) => r.json())
                .then((j) => j.state?.phase ?? null)
                .catch(() => null),
            )
            .catch(() => null),
        ),
      )
    ).some((ph) => ph === "bidding");
    if (!dealt) await sleep(400);
  }
  check("三家准备后发牌", dealt);
  // 三家准备齐了才发牌：等到页面真的画出叫牌按钮（轮询 500ms，别抢跑）。
  await pages[0].page
    .waitForFunction(
      () =>
        /叫地主|抢地主/.test(
          [...document.querySelectorAll(".ddz-actions button")]
            .filter((b) => !b.hidden)
            .map((b) => b.textContent)
            .join(" "),
        ),
      null,
      { timeout: 12000 },
    )
    .catch(() => {});

  const bidding = await pages[0].page.locator(".ddz-actions").innerText();
  check("进入叫牌阶段", /叫地主|抢地主|等别人叫牌/.test(bidding), bidding.replace(/\s+/g, " "));

  // 谁轮到了谁点：按服务端给的 turn 找那一页，点「叫地主」或「抢地主」。
  // 注意别用「手上有没有牌」判断阶段 —— 叫牌阶段页面已经在画 17 张手牌了，
  // 地主拿到 20 张要等抢完；底牌（.ddz-holes）才是「地主定了」的信号。
  const stateOf = (page) =>
    page.evaluate(() =>
      fetch("/api/peer/game/state")
        .then((r) => r.json())
        .then((j) => j.state ?? null)
        .catch(() => null),
    );
  let callerSeen = false;
  for (let step = 0; step < 12; step++) {
    const states = await Promise.all(pages.map(({ page }) => stateOf(page)));
    if (states.some((s) => s?.phase === "playing" || s?.bidStage === "double")) break;
    // 挑「轮到谁」的那一页：`turn` 三张快照都一样，只有 `seat === turn` 才算轮到我。
    const idx = states.findIndex((s) => s?.phase === "bidding" && s.turn !== null && s.seat === s.turn);
    if (idx < 0) {
      await sleep(400);
      continue;
    }
    const st = states[idx];
    const label = st.bidStage === "rob" ? "抢地主" : "叫地主";
    const btn = pages[idx].page.locator(".ddz-actions button", { hasText: label }).first();
    await btn.waitFor({ state: "visible", timeout: 6000 }).catch(() => {});
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      if (label === "叫地主") callerSeen = true;
    }
    await sleep(400);
  }
  check("有人叫过地主", callerSeen);

  // 叫完地主之后是「加倍」阶段（D510）：三家各自点「加倍 / 不加倍」才开打。
  let doubled = 0;
  for (let step = 0; step < 12; step++) {
    const states = await Promise.all(pages.map(({ page }) => stateOf(page)));
    if (states.some((s) => s?.phase === "playing")) break;
    const idx = states.findIndex((s) => s?.phase === "bidding" && s.bidStage === "double" && s.seat === s.turn);
    if (idx < 0) {
      await sleep(400);
      continue;
    }
    const want = doubled % 2 === 0 ? /^加倍$/ : /^不加倍$/;
    const btn = pages[idx].page.locator(".ddz-actions button", { hasText: want }).first();
    await btn.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      doubled += 1;
      if (doubled === 1) await pages[idx].page.screenshot({ path: path.join(SHOTS, "double.png") });
    }
    await sleep(300);
  }
  check("加倍阶段有人点过", doubled >= 1, String(doubled));
  await pages[0].page
    .waitForFunction(() => /出牌|等别人出牌/.test(document.querySelector(".ddz-actions")?.textContent ?? ""), null, {
      timeout: 15000,
    })
    .catch(() => {});
  await pages[0].page
    .waitForFunction(() => document.querySelectorAll(".ddz-hand .pc").length >= 17, null, { timeout: 15000 })
    .catch(() => {});
  const hands = await Promise.all(pages.map(({ page }) => page.locator(".ddz-hand .pc").count()));
  check(
    "手牌画出来了（17 或 20 张）",
    hands.every((h) => h === 17 || h === 20),
    JSON.stringify(hands),
  );
  check(
    "地主那家 20 张",
    hands.some((h) => h === 20),
    JSON.stringify(hands),
  );
  check("底牌亮出 3 张", (await pages[0].page.locator(".ddz-holes .pc").count()) === 3);

  // 牌面照欢乐斗地主复刻（D524）：一张牌只有「大点数 + 花色」，没有四个角标。
  // 关键不是长得像，而是**内容必须落在露出来的那半张里**：手牌重叠 48%，
  // 点数一宽就会被下一张压住 —— 那正是照抄截图时最容易翻车的地方。
  const cardFace = await pages[0].page.evaluate(() => {
    const cards = [...document.querySelectorAll(".ddz-hand .pc")];
    const paint = (el) => {
      const r = el.getBoundingClientRect();
      return { l: r.left, r: r.right, t: r.top, b: r.bottom };
    };
    let over = 0;
    let missing = 0;
    let outside = 0;
    const jokers = cards.filter((c) => c.classList.contains("joker")).length;
    let jokerWords = 0;
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      const rank = card.querySelector(".pc-rank");
      const suit = card.querySelector(".pc-suit");
      if (card.classList.contains("joker")) {
        if (card.querySelector(".pc-joker-word")) jokerWords += 1;
        continue;
      }
      if (!rank || !suit) {
        missing += 1;
        continue;
      }
      const cr = paint(card);
      const rr = paint(rank);
      const sr = paint(suit);
      // 下一张压过来的左沿 = 这张牌实际能被看见的右边界（最后一张整张露着）
      const edge = i + 1 < cards.length ? paint(cards[i + 1]).l : cr.r;
      if (rr.r > edge + 1 || sr.r > edge + 1) over += 1;
      if (rr.l < cr.l - 1 || sr.b > cr.b + 1) outside += 1;
    }
    const f = document.querySelector(".ddz-hand .pc:not(.joker)");
    const style = f ? getComputedStyle(f) : null;
    const box = document.querySelector(".ddz-holes .pc.back, .ddz-seat .pc.back, .pc.back");
    return {
      cards: cards.length,
      missing,
      over,
      outside,
      jokers,
      jokerWords,
      radius: style ? parseFloat(style.borderTopLeftRadius) : 0,
      faceShadow: style ? style.boxShadow : "",
      hasBackFrame: Boolean(box && getComputedStyle(box, "::after").borderTopWidth !== "0px"),
      hasEmblem: Boolean(box && box.querySelector(".pc-emblem")),
    };
  });
  check(
    "牌面：每张都有大点数 + 花色（王是竖排 JOKER）",
    cardFace.missing === 0 && cardFace.jokerWords === cardFace.jokers,
    JSON.stringify({ missing: cardFace.missing, jokers: cardFace.jokers, words: cardFace.jokerWords }),
  );
  check(
    "牌面：点数不越过下一张牌压过来的边",
    cardFace.over === 0 && cardFace.outside === 0,
    JSON.stringify({ over: cardFace.over, outside: cardFace.outside }),
  );
  check(
    "牌面：大圆角 + 一条亮边（不是纯白硬片）",
    cardFace.radius >= 6 && /inset/.test(cardFace.faceShadow),
    JSON.stringify(cardFace),
  );
  check("牌背：内框 + 中间那个小丑都在", cardFace.hasBackFrame && cardFace.hasEmblem, JSON.stringify(cardFace));

  // 出牌按钮要等页面拿到「轮到我」的那份快照（500ms 轮询），最多等 5 秒。
  const myTurn = await (async () => {
    for (let round = 0; round < 20; round++) {
      for (let i = 0; i < 3; i++) {
        const shown = await pages[i].page
          .evaluate(() => {
            const play = [...document.querySelectorAll(".ddz-actions button")].find((b) => b.textContent === "出牌");
            return Boolean(play && !play.hidden);
          })
          .catch(() => false);
        if (shown) return i;
      }
      await sleep(250);
    }
    return -1;
  })();
  check("某一家轮到自己出牌", myTurn >= 0, String(myTurn));
  if (myTurn >= 0) {
    const page = pages[myTurn].page;
    // 手牌是扇形重叠的（右边那张盖住左边那张的右半截），中心点会被邻居接走，
    // 所以点「露出来的左上角」——人也只能点这里。
    // 牌是叠着的：每张只露出左边一条（约 34–45px），点这一条才落到自己身上。
    const clickCard = (n = 0) =>
      page
        .locator(".ddz-hand .pc")
        .nth(n)
        .click({ position: { x: 20, y: 18 } });
    const cards = () =>
      page.evaluate(() => [...document.querySelectorAll(".ddz-hand .pc")].map((x) => Number(x.dataset.card)));
    const sel = () =>
      page.evaluate(() => [...document.querySelectorAll(".ddz-hand .pc.sel")].map((x) => Number(x.dataset.card)));
    const rankOf = (card) => Math.floor(card / 4);
    const all = await cards();
    const before = (await sel()).length;
    // 点一张只选这一张（D518：原来的「同点数整组选中」让 34567 这种顺子选不出来）。
    await page.locator(`.ddz-hand .pc[data-card="${all[0]}"]`).click({ position: { x: 20, y: 18 } });
    await sleep(250);
    const got = await sel();
    check("点一张只选中这一张", before === 0 && got.length === 1 && got[0] === all[0], `${before} → ${got.length} 张`);
    // 再点同点数的另一张，才是一对。
    const sibling = all.find((c) => c !== all[0] && rankOf(c) === rankOf(all[0]));
    if (sibling !== undefined) {
      await page.locator(`.ddz-hand .pc[data-card="${sibling}"]`).click({ position: { x: 20, y: 18 } });
      await sleep(200);
      check("再点同点数的另一张才是一对", (await sel()).length === 2, `${(await sel()).length} 张`);
      await page.locator(`.ddz-hand .pc[data-card="${sibling}"]`).click({ position: { x: 20, y: 18 } });
      await sleep(150);
    }
    check(
      "选中之后「出牌」可点",
      (await page.locator(".ddz-actions button", { hasText: "出牌" }).isDisabled()) === false,
    );
    await page.screenshot({ path: path.join(SHOTS, "table.png") });
    await clickCard();
    await sleep(150);
    check("再点一下取消选中", (await sel()).length === 0);

    // 拖选：按住从左往右划，划过的牌一起选上（QQ 的手感）
    const boxOf = (card) =>
      page.evaluate((c) => {
        const r = document.querySelector(`.ddz-hand .pc[data-card="${c}"]`).getBoundingClientRect();
        return { x: r.x + 16, y: r.y + 18 };
      }, card);
    const from = await boxOf(all[0]);
    const to = await boxOf(all[2]);
    const drag = async (a, b) => {
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      for (let k = 1; k <= 8; k++) {
        await page.mouse.move(a.x + ((b.x - a.x) * k) / 8, a.y + ((b.y - a.y) * k) / 8);
      }
      await page.mouse.up();
      await sleep(200);
    };
    await drag(from, to);
    const dragged = await sel();
    check("按住拖动能连选", dragged.length >= 2, `${dragged.length} 张`);
    await drag(to, from); // 从选中的牌往回划 = 一起取消
    check("往回划能一起取消", (await sel()).length === 0);

    // 出牌按钮不灰：选中两个不同点数（各一张）→ 点了抖一下 + 一句提示，牌不出
    const counts = new Map();
    for (const c of all) counts.set(rankOf(c), (counts.get(rankOf(c)) ?? 0) + 1);
    const soloes = all.filter((c) => counts.get(rankOf(c)) === 1);
    if (soloes.length >= 2) {
      const pickOne = (c) => page.locator(`.ddz-hand .pc[data-card="${c}"]`).click({ position: { x: 20, y: 18 } });
      await pickOne(soloes[0]);
      await pickOne(soloes[1]);
      await sleep(120);
      const handBefore = (await cards()).length;
      await page.locator(".ddz-actions button", { hasText: "出牌" }).click();
      await sleep(250);
      const toast = await page.evaluate(() => document.querySelector("#toast")?.textContent ?? "");
      check("不合法时出牌按钮照样能点并说明原因", toast.includes("不能这么出"), toast);
      check("被拒的牌没出去", (await cards()).length === handBefore);
      await pickOne(soloes[0]);
      await pickOne(soloes[1]);
      await sleep(120);
    }

    // 表情与快捷语只作为牌桌事件，不进聊天记录（D515）
    const emote = page.locator(".ddz-emotes button").first();
    if (await emote.count()) {
      // D518：点表情先选目标，再点座位卡才扔出去（原来只会扔下家）。
      await emote.click();
      await sleep(150);
      check("点表情后亮出可选目标", (await page.locator(".ddz-table.aiming .ddz-seat.aim").count()) === 2);
      await page.locator('.ddz-seat[data-seat="2"] .ddz-av').click({ force: true });
      // 事件要等服务端那一轮快照回来（500ms 轮询 + busy 时还会推迟一拍），别只等 400ms。
      check("点表情后牌桌上冒出一条", await pollCount(page, ".ddz-bubble", 2500));
    }
    // 互动道具：托盘里选一样 → 点座位卡扔过去，本体和落地演出各自认自己的东西
    // （D521：扔番茄不再是「emoji 落点溅一圈」，咖啡/花/蛋都有各自的演法）
    const gift = page.locator(".ddz-emotes .ddz-prop-open");
    if (await gift.count()) {
      const throwProp = async (label, selector, what, slug) => {
        await gift.click();
        await page.locator(".ddz-prop-item", { hasText: label }).click();
        await sleep(120);
        await page.locator('.ddz-seat[data-seat="1"] .ddz-av').click({ force: true });
        const seen = await pollCount(page, selector, 4000);
        check(`${label}：${what}`, seen);
        // 留一张演出中的图：这类改动光看断言看不出好不好看
        if (seen) await page.screenshot({ path: path.join(SHOTS, `prop-${slug}.png`) });
        // 穿模 / 出界：道具得画在座位卡之上、且整只留在毡面里（D521 修过一次：z-index 忘了写、
        // 壶比毡面上沿还高，结果被 overflow 切半截、卡片把道具挡住）
        const geom = await page.evaluate(() => {
          const felt = document.querySelector(".ddz-felt");
          const fr = felt.getBoundingClientRect();
          const zOf = (el) => {
            for (let n = el; n && n !== document.body; n = n.parentElement) {
              const z = getComputedStyle(n).zIndex;
              if (z !== "auto" && z !== "") return Number(z);
            }
            return 0;
          };
          const boxes = [...document.querySelectorAll(".ddz-felt > [class*='ddz-fx-']")].map((el) => {
            const r = el.getBoundingClientRect();
            return {
              cls: el.className,
              l: r.left - fr.left,
              t: r.top - fr.top,
              r: r.right - fr.left,
              b: r.bottom - fr.top,
              z: zOf(el),
            };
          });
          const seatZ = zOf(document.querySelector(".ddz-seat"));
          let out = 0;
          let under = 0;
          for (const b of boxes) {
            if (b.l < -1 || b.t < -1 || b.r > fr.width + 1 || b.b > fr.height + 1) out += 1;
            if (b.z < seatZ) under += 1;
          }
          return { count: boxes.length, out, under, seatZ, z: boxes.map((b) => b.z) };
        });
        check(`${label}：不出毡面、不断在座位卡下面`, geom.out === 0 && geom.under === 0, JSON.stringify(geom));
        // 队列化的演出（咖啡要浇、蛋要裂）别让下一发压上来
        await sleep(2600);
      };
      await throwProp("请喝咖啡", ".ddz-fx-cup.full", "咖啡倒进杯里", "coffee");
      await throwProp("送花", ".ddz-fx-petal", "花瓣散开", "rose");
      await throwProp("砸鸡蛋", ".ddz-fx-shell", "蛋壳裂成两瓣", "egg");
      await throwProp("扔番茄", ".ddz-fx-juice", "汁摊开", "tomato");
      await sleep(1200);
      // 查全部 `.ddz-fx-*`（壶、籽、果皮、壳屑、蛋黄、蛋清、光晕、涟漪、蒸汽、那捧花的 emoji 都在内）：
      // 只列几类的话，早退 / fadeLater 没跑到时这些节点会留在毡面上而断言照样绿
      const leftovers = await page.locator(".ddz-felt > [class*='ddz-fx-']").count();
      check("道具演完收干净", leftovers === 0, `还剩 ${leftovers} 个`);
    }
    // 记牌器：钉在右侧空地，不许压在手牌 / 操作行上（用户报过「记牌器会挡住牌」）
    await page.locator(".ddz-bar button", { hasText: "记牌器" }).click();
    await page.waitForSelector(".ddz-counter:not([hidden])", { timeout: 5000 });
    await sleep(250);
    const counterGeom = await page.evaluate(() => {
      const felt = document.querySelector(".ddz-felt").getBoundingClientRect();
      const rel = (el) => {
        const r = el.getBoundingClientRect();
        return { l: r.left - felt.left, t: r.top - felt.top, r: r.right - felt.left, b: r.bottom - felt.top };
      };
      const ov = (a, b) =>
        Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
      const counter = rel(document.querySelector(".ddz-counter"));
      const cards = [...document.querySelectorAll(".ddz-hand .pc")].map(rel);
      return {
        cards: cards.reduce((n, c) => n + ov(counter, c), 0),
        actions: ov(counter, rel(document.querySelector(".ddz-actions"))),
        outside:
          Math.max(0, -counter.l) +
          Math.max(0, -counter.t) +
          Math.max(0, counter.r - felt.width) +
          Math.max(0, counter.b - felt.height),
      };
    });
    check(
      "记牌器不压手牌 / 操作行、不出毡面",
      counterGeom.cards === 0 && counterGeom.actions === 0 && counterGeom.outside === 0,
      JSON.stringify(counterGeom),
    );
    await page.locator(".ddz-bar button", { hasText: "记牌器" }).click();
    const quick = page.locator(".ddz-quick");
    if (await quick.count()) {
      const opts = await quick.locator("option").count();
      if (opts > 1) await quick.selectOption({ index: 1 });
      check("快捷语能发出去", await pollCount(page, ".ddz-bubble", 2500));
    }
  }

  check("页面没有脚本异常", fail.length === 0, fail.slice(0, 3).join(" | "));
  for (const { ctx } of pages) await ctx.close();
  await browser.close();
}

// 收尾：关桌
await api(IDS[0], "/api/peer/game/close", {});
for (const id of IDS) await api(id, "/api/peer/game/leave", {}).catch(() => {});

console.log(`\n${bad === 0 ? "全部通过" : `${bad} 条失败`}  截图：${SHOTS}`);
if (bad) process.exitCode = 1;
