/**
 * Probe: 斗地主牌桌的手感（2026-12-03 的那张 bug 单）。
 *
 * 桩桥 + 真 `Table` + 真 `web/dist` 页面：牌是种子牌（`seededRng`），所以每一局都能复现
 * 「345667，点 6 选中两个 6」这种具体形状，不用等运气。测的是页面这一侧：
 *
 *   1. 点一张牌只选这一张（不是同点数全选），再点一张才是一对；
 *   2. 选中的牌看得出来（比悬停高 20px 以上、有金边，鼠标放上去不会被按回去）；
 *   3. 手牌顺序有明确规则：点数降序（王 → 2 → 3），同点数相邻、按花色；
 *   4. 拖动窗口后手牌不顶出桌布、不压操作条（`--ov` 要按新宽度重算）；
 *   5. 切到别的页 / 换窗口回来之后按新尺寸重铺（不能拿量到的 0 当布局依据）；
 *   6. 结算层不挡「准备」：点得到，点完就回房间；
 *   7. 倒计时是数字，并且按秒往下走；
 *   8. 互动表情能选扔给谁（不是只能扔下家）。
 *
 * Run: npm --prefix web run build && node probes/dou-dizhu-ux.mjs
 *      截图写到 .scratch/dou-dizhu-ux/。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, DIST } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { gameEntryClosed } from "./_game-closed.mjs";

const PORT = Number(process.env.PI_WEB_PORT ?? 7923);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(REPO, ".scratch/dou-dizhu-ux");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mod = (p) => import(pathToFileURL(path.join(REPO, p)).href);

// ---------------------------------------------------------------- 牌桌（真状态机）

const { Table } = await mod("peer/src/game/table.ts");
const { seededRng, deal } = await mod("peer/src/game/deal.ts");
const { suggestMove } = await mod("peer/src/game/ai.ts");

const ME = { node: "node-host", name: "我" };
const B = { node: "node-b", name: "乙" };
const C = { node: "node-c", name: "丙" };
const WHO = [ME, B, C];

const rankOfCard = (c) => (c === 53 ? 17 : c === 52 ? 16 : 3 + Math.floor(c / 4));

/** 找一局「我手里正好是两个 6 + 3/4/5/7」的种子：点 6 到底选几张，得用这个形状量。 */
function findSeed() {
  for (let seed = 1; seed < 200000; seed++) {
    const { hands } = deal(seededRng(seed));
    const ranks = hands[0].map(rankOfCard);
    const has = (n) => ranks.filter((r) => r === n).length;
    if (has(6) !== 2) continue;
    if (![3, 4, 5, 7].every((r) => has(r) >= 1)) continue;
    return seed;
  }
  throw new Error("找不到合适的种子");
}
const SEED = findSeed();
console.log(`种子 ${SEED}`);

const table = new Table({
  tableId: "1234",
  token: "0123456789abcdef",
  host: ME.node,
  hostNickname: ME.name,
  now: () => Date.now(),
  log: () => {},
});
table.join(ME.node, ME.name);
table.join(B.node, B.name);
table.join(C.node, C.name);

const snapOf = (node = ME.node) => table.snapshot(node);
/** 按当前轮的座位把动作交给对的那个人（探针只替我喊「叫地主」，其余都当没意见）。 */
function actAs(node, act) {
  const snap = table.snapshot(node);
  return table.apply(node, act, { rev: snap.rev, roundId: snap.roundId });
}
function actByTurn(actFor) {
  const snap = snapOf();
  const who = WHO[snap.turn];
  const act = actFor(snap, who);
  if (act) actAs(who.node, act);
  return snap;
}

/** 用种子发牌：`Table.startRound` 里调 `deal()`（默认 Math.random），这里把随机源顶掉。 */
function readyWithSeed() {
  const orig = Math.random;
  Math.random = seededRng(SEED);
  try {
    for (const p of WHO) actAs(p.node, { kind: "ready", on: true });
  } finally {
    Math.random = orig;
  }
}

/** 叫 → 抢 → 加倍，走到「出牌」（我想当地主，另两家都让）。 */
function driveBid() {
  for (let i = 0; i < 12 && snapOf().phase === "bidding"; i++) {
    actByTurn((snap, who) => {
      if (snap.bidStage === "call") return { kind: "call", yes: who === ME };
      if (snap.bidStage === "rob") return { kind: "rob", yes: false };
      if (snap.bidStage === "double") return { kind: "double", yes: false };
      return null;
    });
  }
}

/** 把这一局打完（三家都用托管那套 AI），返回结算快照。 */
function playOut() {
  for (let i = 0; i < 400 && snapOf().phase === "playing"; i++) {
    actByTurn((snap, who) => {
      const mine = table.snapshot(who.node);
      const prev = mine.lastPlay && mine.lastPlay.seat !== snap.turn ? mine.lastPlay.combo : null;
      const move = suggestMove(mine.hand, prev);
      return move ? { kind: "play", cards: move } : { kind: "pass" };
    });
  }
  return snapOf();
}

// ---------------------------------------------------------------- 桩桥

const ME_VIEW = {
  enabled: true,
  running: true,
  reason: "",
  status: {
    nodeId: ME.node,
    nickname: ME.name,
    hostname: "probe",
    port: 17865,
    online: [
      { nodeId: B.node, nickname: B.name, hostname: "probe-b", port: 17867, lastSeen: Date.now() },
      { nodeId: C.node, nickname: C.name, hostname: "probe-c", port: 17869, lastSeen: Date.now() },
    ],
    config: {
      hidden: false,
      pauseFiles: false,
      dnd: false,
      inbox: "",
      manual: [],
      updates: { repo: "", publisher: false },
    },
  },
};

const MIME = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

/** 页面点过「开一张桌」没有：没开就给 404，跟真桥一样先给大厅。 */
let opened = false;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const body = async () => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {
      return {};
    }
  };

  if (url.pathname === "/api/peer") return json(200, ME_VIEW);
  if (url.pathname === "/api/peer/threads") return json(200, { threads: [] });
  if (url.pathname === "/api/peer/contacts") return json(200, { contacts: [] });
  if (url.pathname === "/api/peer/ignored") return json(200, { nodeIds: [] });
  if (url.pathname === "/api/peer/custom-avatars") return json(200, { uploads: [] });
  if (url.pathname === "/api/peer/transfers") return json(200, { transfers: [], free: 0 });
  if (url.pathname === "/api/updates") return json(200, {});
  if (url.pathname === "/api/peer/game/scores") return json(200, { total: 0, recent: [], me: ME.node });
  if (url.pathname === "/api/peer/game/state") {
    if (!opened) return json(404, { error: "现在没有牌局" });
    return json(200, { state: snapOf() });
  }
  if (url.pathname === "/api/peer/game/open" && req.method === "POST") {
    opened = true;
    return json(200, { state: snapOf(), tableId: "1234", token: "0123456789abcdef" });
  }
  if (url.pathname === "/api/peer/game/act" && req.method === "POST") {
    const input = await body();
    try {
      return json(200, { state: actAs(ME.node, input.act ?? input) });
    } catch (err) {
      return json(err.status ?? 400, { error: err.message, state: err.snapshot ?? snapOf() });
    }
  }
  if (url.pathname === "/api/peer/game/invite" && req.method === "POST")
    return json(200, { ok: true, sent: 0, failed: [] });
  if (url.pathname.startsWith("/api/")) return json(200, {});

  const rel = url.pathname === "/" ? "index.html" : url.pathname === "/peer" ? "peer.html" : url.pathname.slice(1);
  const file = path.join(DIST, rel);
  if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("nope");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

// ---------------------------------------------------------------- 页面

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
await ctx.addInitScript(() => {
  try {
    localStorage.setItem("peer.gameUnlocked", "1");
  } catch {
    /* 隐身模式存不了：这一次先算解锁 */
  }
});
const page = await ctx.newPage();
const errors = [];
const httpBad = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  // 资源自己的 404 由下面的 response 事件管，这里的文案不带 URL，分开记。
  if (m.text().startsWith("Failed to load resource")) return;
  errors.push(m.text());
});
page.on("response", (r) => {
  // 没坐桌时桥就是回 404，这是正常路径（页面靠它回大厅）。
  if (r.status() < 400 || r.url().endsWith("/api/peer/game/state")) return;
  httpBad.push(`${r.status()} ${r.url()}`);
});
await page.goto(`${BASE}/peer`, { waitUntil: "networkidle" });
// 入口已关（game-entry.ts）：先断言关闭行为，原玩法段跳过；开关改回 true 时走回下面。
if (await gameEntryClosed(page, BASE, check)) {
  check("页面没报错", errors.length === 0, errors.slice(0, 3).join(" | "));
  check("没有别的坏请求", httpBad.length === 0, httpBad.slice(0, 3).join(" | "));
  await browser.close();
  server.close();
  console.log(`\n${bad ? `${bad} 条失败` : "全过"}（游戏入口已关，跳过玩法段）  截图：${OUT}`);
  process.exit(bad ? 1 : 0);
}
await page.getByRole("button", { name: "游戏" }).first().click();
await page.waitForSelector(".ddz-hall", { timeout: 5000 }).catch(async (err) => {
  await page.screenshot({ path: path.join(OUT, "00-boot.png") });
  console.log(
    "rail:",
    await page
      .locator("#rail")
      .innerText()
      .catch(() => "<none>"),
  );
  console.log("errors:", errors.slice(0, 5));
  throw err;
});
await page.getByRole("button", { name: "开一张桌" }).click();

readyWithSeed();
const dealt = snapOf().hand.join(",");
driveBid();
await page.waitForSelector(".ddz-table", { timeout: 5000 });
await sleep(900);

const snap = snapOf();
console.log("phase", snap.phase, "seat", snap.seat, "hand", snap.hand.join(","));
check("发牌用的是种子牌（探针前提）", dealt === deal(seededRng(SEED)).hands[0].join(","), dealt);

// ---------------------------------------------------------------- 量手牌

async function handFacts() {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll(".ddz-hand .pc-hand")];
    const felt = document.querySelector(".ddz-felt").getBoundingClientRect();
    const actions = document.querySelector(".ddz-actions").getBoundingClientRect();
    return {
      felt: { l: felt.left, r: felt.right, t: felt.top, b: felt.bottom, w: felt.width, h: felt.height },
      actionsTop: actions.top,
      cards: cards.map((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          card: Number(el.dataset.card),
          sel: el.classList.contains("sel"),
          l: Math.round(r.left),
          r: Math.round(r.right),
          t: Math.round(r.top),
          b: Math.round(r.bottom),
          w: Math.round(r.width),
          h: Math.round(r.height),
          shadow: cs.boxShadow,
          bg: cs.backgroundImage,
        };
      }),
    };
  });
}

const facts = await handFacts();
console.log(
  "hand",
  facts.cards.map((c) => `${c.card}${c.sel ? "*" : ""}@${c.l}`).join(" "),
  `felt ${Math.round(facts.felt.l)}..${Math.round(facts.felt.r)}`,
);
await page.screenshot({ path: path.join(OUT, "01-table.png") });

/** 一张牌「露出来」的那条：它自己的左边到下一张的左边（手牌是叠着的）。 */
function visibleX(cards, index) {
  const card = cards[index];
  const next = cards[index + 1];
  return Math.round((card.l + (next ? next.l : card.r)) / 2);
}
async function clickCard(cards, index) {
  const y = (cards[index].t + cards[index].b) / 2;
  await page.mouse.click(visibleX(cards, index), y);
  await sleep(220);
}

// 1) 点一张 6：只该选上这一张
const ranks = facts.cards.map((c) => rankOfCard(c.card));
const dupIndex = ranks.findIndex((r, i) => ranks.filter((x) => x === r).length >= 2 && ranks.indexOf(r) === i);
check("手里有同点数的牌可以点（探针前提）", dupIndex >= 0);
await clickCard(facts.cards, dupIndex);
let after = await handFacts();
let sel = after.cards.filter((c) => c.sel);
check(
  "点一张只选中这一张",
  sel.length === 1 && sel[0].card === facts.cards[dupIndex].card,
  `选中了 ${sel.length} 张：${sel.map((c) => c.card).join(",")}`,
);
const lifted = facts.cards[dupIndex].t - after.cards[dupIndex].t;
check("选中的牌抬起来了（>= 24px）", lifted >= 24, `抬起 ${lifted}px`);
check(
  "选中的牌换了底板 + 金边（不是只挪 8px）",
  sel.length === 1 && sel[0].bg !== facts.cards[dupIndex].bg && sel[0].shadow !== facts.cards[dupIndex].shadow,
  "",
);
// 悬停不能把选中的牌按回去
const hoverY = (after.cards[dupIndex].t + after.cards[dupIndex].b) / 2;
await page.mouse.move(visibleX(after.cards, dupIndex), hoverY);
await sleep(200);
const hovered = await handFacts();
check(
  "鼠标悬停在选中的牌上不会「掉下去」",
  hovered.cards[dupIndex].t <= after.cards[dupIndex].t + 1,
  `悬停后 ${hovered.cards[dupIndex].t} vs 选中时 ${after.cards[dupIndex].t}`,
);
await page.screenshot({ path: path.join(OUT, "02-picked.png") });

// 再点一张同点数的，才是一对
const dupIndex2 = ranks.findIndex((r, i) => r === ranks[dupIndex] && i !== dupIndex);
await clickCard(hovered.cards, dupIndex2);
after = await handFacts();
check(
  "再点同点数的另一张才是一对",
  after.cards.filter((c) => c.sel).length === 2,
  `选中了 ${after.cards.filter((c) => c.sel).length} 张`,
);
// 点回去取消一张
await clickCard(after.cards, dupIndex2);
after = await handFacts();
check("再点一下就取消这一张", after.cards.filter((c) => c.sel).length === 1, "");

// 拖动连选：从第 1 张划到第 4 张，四张都选上（选对子/顺子时靠它，不用一张张点）
const y0 = after.cards[0].b - 18;
await page.mouse.move(visibleX(after.cards, 0), y0);
await page.mouse.down();
for (let i = 1; i <= 3; i++) await page.mouse.move(visibleX(after.cards, i), y0, { steps: 4 });
await page.mouse.up();
await sleep(220);
after = await handFacts();
check(
  "按住划过去能连选",
  after.cards.slice(0, 4).every((c) => c.sel),
  `选中 ${after.cards.filter((c) => c.sel).length} 张`,
);
// 清掉，后面看排序与尺寸
for (const id of after.cards.filter((c) => c.sel).map((c) => c.card)) {
  const cur = await handFacts();
  const i = cur.cards.findIndex((c) => c.card === id);
  if (i >= 0 && cur.cards[i].sel) await clickCard(cur.cards, i);
}

// 2) 排序：点数降序（王 → 3），同点数相邻
const shownRanks = after.cards.map((c) => rankOfCard(c.card));
const sortedDesc = [...shownRanks].sort((a, b) => b - a);
check("手牌按点数降序排（大牌在左）", shownRanks.join(",") === sortedDesc.join(","), shownRanks.join(","));
const grouped = [...new Set(shownRanks)].every((r) => {
  const at = shownRanks.map((v, i) => (v === r ? i : -1)).filter((i) => i >= 0);
  return at[at.length - 1] - at[0] === at.length - 1;
});
check("同点数的牌挨在一起", grouped, "");

// ---------------------------------------------------------------- 尺寸

async function measure(width, height) {
  await page.setViewportSize({ width, height });
  await sleep(450);
  const f = await handFacts();
  return {
    overflowL: f.cards.length ? Math.round(f.cards[0].l - f.felt.l) : 0,
    overflowR: f.cards.length ? Math.round(f.felt.r - f.cards[f.cards.length - 1].r) : 0,
    handOverActions: f.cards.length ? Math.round(f.cards[0].b - f.actionsTop) : 0,
    feltW: Math.round(f.felt.w),
    feltH: Math.round(f.felt.h),
    cardsW: f.cards.length ? Math.round(f.cards[f.cards.length - 1].r - f.cards[0].l) : 0,
    cardH: f.cards.length ? f.cards[0].h : 0,
  };
}

const narrow = await measure(820, 620);
check("窄窗口：手牌没顶出桌布左右", narrow.overflowL >= 0 && narrow.overflowR >= 0, JSON.stringify(narrow));
check("窄窗口：手牌没压到操作条", narrow.handOverActions <= 0, `压了 ${narrow.handOverActions}px`);
await page.screenshot({ path: path.join(OUT, "03-narrow.png") });

const short = await measure(1280, 600);
const seatClear = await page.evaluate(() => {
  const hand = document.querySelector(".ddz-hand").getBoundingClientRect();
  const seats = [...document.querySelectorAll('.ddz-seat[data-seat="1"], .ddz-seat[data-seat="2"]')].map((s) =>
    s.getBoundingClientRect(),
  );
  return {
    handTop: Math.round(hand.top),
    seatBottom: Math.round(Math.max(...seats.map((r) => r.bottom))),
    feltH: Math.round(document.querySelector(".ddz-felt").getBoundingClientRect().height),
  };
});
check("矮窗口：两家的座位卡没压到手牌", seatClear.seatBottom <= seatClear.handTop, JSON.stringify(seatClear));
check("矮窗口：手牌没压到操作条", short.handOverActions <= 0, `压了 ${short.handOverActions}px`);
await page.screenshot({ path: path.join(OUT, "04b-short.png") });

const wide = await measure(1600, 1000);
check("拉宽回来：手牌没顶出桌布左右", wide.overflowL >= 0 && wide.overflowR >= 0, JSON.stringify(wide));
await page.screenshot({ path: path.join(OUT, "04-wide.png") });

// 3) 换页 + 改尺寸再回来：回来那一刻就得是新的布局（不能等下一次状态变化）
await measure(1600, 1000);
await page.getByRole("button", { name: "消息", exact: true }).first().click();
// 窄到旧布局放不下的程度：`--ov` 不重算就会顶出桌布。
await page.setViewportSize({ width: 820, height: 620 });
await sleep(300);
await page.getByRole("button", { name: "游戏", exact: true }).first().click();
await page.waitForSelector(".ddz-hand .pc-hand", { timeout: 5000 });
await sleep(500);
const back = await handFacts();
const backL = Math.round(back.cards[0].l - back.felt.l);
const backR = Math.round(back.felt.r - back.cards[back.cards.length - 1].r);
check("切到别的页再回来：按新宽度重铺了", backL >= 0 && backR >= 0, `左 ${backL} / 右 ${backR}`);
await page.screenshot({ path: path.join(OUT, "05-back.png") });

// 4) 切窗口：页面在「量不到宽度」的时候被重画过（最小化 / 另一个标签页），
//    回来不能是一叠挤在一起的牌。
const pitchOf = (f) => (f.cards.length > 1 ? f.cards[1].l - f.cards[0].l : 0);
await page.evaluate(() => {
  document.querySelector(".ddz-hand").style.display = "none";
});
actByTurn((snap, who) => {
  if (snap.phase !== "playing" || snap.turn === null) return null;
  const mine = table.snapshot(who.node);
  const prev = mine.lastPlay && mine.lastPlay.seat !== snap.turn ? mine.lastPlay.combo : null;
  const move = suggestMove(mine.hand, prev);
  return move ? { kind: "play", cards: move } : { kind: "pass" };
});
await sleep(800);
await page.evaluate(() => {
  document.querySelector(".ddz-hand").style.display = "";
});
await sleep(500);
const shown = await handFacts();
const pitch = pitchOf(shown);
check(
  "隐藏期间被重画过：回到前台手牌仍是正常重叠（没挤成一叠）",
  shown.cards.length < 2 || pitch >= shown.cards[0].w * 0.3,
  `牌距 ${pitch}px，牌宽 ${shown.cards[0]?.w}px`,
);
check(
  "回来后也还在桌布里",
  Math.round(shown.cards[0].l - shown.felt.l) >= 0 &&
    Math.round(shown.felt.r - shown.cards[shown.cards.length - 1].r) >= 0,
  "",
);
await page.screenshot({ path: path.join(OUT, "05b-shown.png") });

// ---------------------------------------------------------------- 倒计时 / 表情 / 结算

const t1 = await page.locator(".ddz-time").textContent();
await sleep(1100);
const t2 = await page.locator(".ddz-time").textContent();
check("倒计时是数字且在走", /\d/.test(t1 ?? "") && t1 !== t2, `${JSON.stringify(t1)} → ${JSON.stringify(t2)}`);

/** 点表情 → 点某个槽位的座位卡，返回这一下扔给了谁。 */
async function throwAt(slot) {
  const before = snapOf().events.filter((e) => e.type === "emote").length;
  await page.locator(".ddz-emotes .ddz-emote").first().click();
  await sleep(150);
  await page.screenshot({ path: path.join(OUT, `08-aim-${slot}.png`) });
  await page.locator(`.ddz-seat[data-seat="${slot}"] .ddz-av`).first().click({ force: true });
  await sleep(350);
  return snapOf()
    .events.filter((e) => e.type === "emote")
    .slice(before)
    .map((e) => e.to);
}
const toLeft = await throwAt(1);
const toRight = await throwAt(2);
check("互动表情能扔给左边那家", toLeft.includes(2), `to=${toLeft.join(",") || "没有事件"}`);
check("互动表情能扔给右边那家", toRight.includes(1), `to=${toRight.join(",") || "没有事件"}`);

// 结算：打完这一局，结算层不许挡住「准备」
const ended = playOut();
check("这一局打完了（探针前提）", ended.phase === "ended", ended.phase);
await sleep(700);
const readyHit = await page.evaluate(() => {
  const btn = document.querySelector(".ddz-actions .ddz-btn");
  if (!btn) return { found: false };
  const r = btn.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return {
    found: true,
    text: btn.textContent,
    hitSel: hit ? `${hit.tagName}.${hit.className}` : "null",
    hitIsButton: hit === btn || btn.contains(hit),
  };
});
check("结算后「准备」点得到（没被结算层盖住）", readyHit.found && readyHit.hitIsButton, JSON.stringify(readyHit));
await page.screenshot({ path: path.join(OUT, "06-ended.png") });
if (readyHit.hitIsButton) {
  await page.locator(".ddz-actions .ddz-btn").first().click();
  await sleep(600);
  check("点了「准备」就回房间（结算卡收起来）", snapOf().phase === "room", snapOf().phase);
  check("结算卡跟着收起来", await page.locator(".ddz-result").isHidden());
  await page.screenshot({ path: path.join(OUT, "07-ready.png") });
}

check("页面没报错", errors.length === 0, errors.slice(0, 3).join(" | "));
check("没有别的坏请求", httpBad.length === 0, httpBad.slice(0, 3).join(" | "));

await browser.close();
server.close();
console.log(`\n${bad ? `${bad} 条失败` : "全过"}  截图：${OUT}`);
process.exit(bad ? 1 : 0);
