/**
 * 内网通未读徽标：**看完消息之后那个数字必须当场掉**，不许等主页面 12 秒一轮的轮询。
 *
 * 守的是「立刻」这件事，不是「最后会清掉」：主页面每 12 秒问一次 `/api/peer/threads`，只要肯等，
 * 谁都能绿。所以「1.2 秒内掉了」这条不能单独用 —— 12 秒那一轮要是恰好落在窗口里，链路全坏也能绿。
 * 做法是先把「这一刻定时器还远」变成前提：先**等**主页面 12 秒那一轮真的到点（那一刻还没有人看过会话，
 * 所以主页面取 threads 只可能是定时器来的），拿它当锚点 + 12s 就是下一轮的下界（间隔只会往后漂），
 * 要求它离打水位那一刻还有 2 秒以上；离得不够远就直接红，而不是侥幸绿。锚点用**请求到达的时刻**
 * （route 里记的 `mains()[1].t`），不用「探到条件那一刻」（那会晚 0–60ms+，又把这笔账算宽了）。一共六条：
 *   1. 前提成立：主页面轮到自己那次轮询，徽标上是 2；
 *   2. 弹层开着、还没看那个会话时徽标仍是 2（跨过内网通页面 2.5 秒的那一轮，不能白送一次清零）；
 *   3. 同源**别的** iframe 喊 `peer-read` 不算数（只认内网通那一扇，否则同源页面就能把 12 秒一轮
 *      催成 120ms 一轮）；
 *   4. 点开会话（`POST /api/peer/read` → `reportPeerRead` 喊一声）之后 **1.2 秒内**徽标消失、主页面
 *      又取了一次 threads，且那一刻离 12 秒定时器还有 2 秒以上 —— 所以是喊话催的，不是定时器到点；
 *   5. 乱序不发疯：第 2 步把定时那一轮的响应压住 1.8 秒（它的快照里未读还是 2），它姗姗来迟落地后
 *      徽标不许被画回 2（旧快照整份丢掉，`seen` 也不许回退）；
 *   6. 关掉弹层，徽标不会又冒回来。
 *
 * 夹具里放两条会话：**未读那条排在第二个**。内网通页面 boot 时会把 `threads[0]` 记成当前会话
 * （`peer/main.ts` 的 `boot()`，列表视图下也会按 2.5 秒一轮给它打水位），所以第一个必须是未读 0
 * 的那条，否则弹层一开就自己清掉了，第 2 条断言没法测。
 *
 * Run: npm run build && node probes/peer-badge-read.mjs
 * （自起一份 bridge（临时状态目录 + 桩会话），`/api/peer*` 全走 route 桩，不碰 7864、不需要第二个实例。）
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const DIST = path.join(REPO, "bridge/dist/index.js");
if (!fs.existsSync(DIST)) {
  console.error("bridge/dist/index.js 不存在：先 npm run build");
  process.exit(2);
}

const PORT = Number(process.env.PI_WEB_PORT ?? 7942);
const ROOT = path.join(REPO, ".scratch/peer-badge-read");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const WORK = path.join(ROOT, "work");
const BASE = `http://127.0.0.1:${PORT}`;
const SID = "zz-peer-badge";
const PASS = "peer-badge-probe";

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, SESSIONS, WORK]) fs.mkdirSync(d, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 桩会话：顶栏那颗「内网通」按钮不属于会话，但空工作区会把整条顶栏收掉，所以给一个能开的会话。
const dir = path.join(SESSIONS, `--${SID}--`);
fs.mkdirSync(dir, { recursive: true });
const at = new Date().toISOString();
const rows = [
  { type: "session", version: 3, id: SID, timestamp: at, cwd: WORK },
  {
    type: "message",
    id: "m1",
    parentId: null,
    timestamp: at,
    message: { role: "user", content: [{ type: "text", text: "未读徽标探针" }] },
  },
  { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name: "未读徽标探针" },
];
fs.writeFileSync(path.join(dir, `${SID}.jsonl`), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);

const salt = crypto.randomBytes(16).toString("hex");
fs.writeFileSync(
  path.join(STATE, "passphrase.hash"),
  `scrypt$${salt}$${crypto.scryptSync(PASS, salt, 32).toString("hex")}`,
);
fs.writeFileSync(path.join(STATE, "passphrase.txt"), `${PASS}\n`);

// ---------------------------------------------------------------- /api/peer 的桩
const ME = "probe-me";
/** 未读那条：排在第二个（见文件头），点它才算「看过了」。 */
const UNREAD_PEER = "probe-peer-1";
/** 内网通页面 boot 记成当前会话的那条：未读 0，免得弹层一开就把水位打了。 */
const QUIET_PEER = "probe-peer-2";
let unread = 2;
/** 内网通页面**第一次**打水位的时刻（`POST /api/peer/read`），0 = 还没打。 */
let readAt = 0;
/** 每次取 `/api/peer/threads` 的时刻，以及它是谁问的（`main` = 主页面自己，false = 弹层里那个 iframe）。 */
const threadsAt = [];

const VIEW = {
  enabled: true,
  running: true,
  reason: "",
  status: {
    nodeId: ME,
    nickname: "探头",
    hostname: "probe-host",
    port: 7865,
    online: [],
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
const entryOf = (peer, text, ageMs) => ({
  id: `e-${peer}`,
  at: Date.now() - ageMs,
  from: { nodeId: peer, nickname: peer === UNREAD_PEER ? "对方" : "旁人" },
  to: { kind: "node", id: ME },
  kind: "text",
  text,
});
const threadOf = (peer, nickname, unreadOf) => ({
  nodeId: peer,
  nickname,
  hostname: "peer-host",
  port: 7865,
  last: entryOf(peer, "在吗", peer === UNREAD_PEER ? 60_000 : 600_000),
  count: 1,
  online: true,
  status: "",
  lastSeen: Date.now(),
  unread: unreadOf,
  pinned: false,
  muted: false,
  draft: "",
  lastMine: false,
  sending: false,
  typing: false,
});

/** 把「下一轮主页面 threads」的响应压后多久发出去（ms）：用来造乱序，验旧快照会被丢掉。 */
let holdNextMainThreads = 0;

/** `/api/peer*` 的桩：按 pathname 分发，没列到的一律 `{ok:true}`。 */
async function stubPeer(route) {
  const p = new URL(route.request().url()).pathname;
  const json = (body) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  if (p === "/api/peer/read") {
    // 只记第一次：点开会话与那个 2.5 秒的贴底轮次可能各打一次，取第一次才是「刚看完」的起点。
    if (!readAt) readAt = Date.now();
    unread = 0;
    return json({ ok: true });
  }
  if (p === "/api/peer/threads") {
    // 弹层里的 iframe 自己也会取一次（打完水位紧接着 `loadThreads()`），但那不证明主页面知道。
    let main = false;
    try {
      main = route.request().frame()?.parentFrame() === null;
    } catch {
      /* 取不到 frame 就当不是主页面 */
    }
    threadsAt.push({ t: Date.now(), main });
    // 快照在**请求到达那一刻**就取好：压后发出去的必须是「读之前」的那份，才叫旧快照。
    const body = JSON.stringify({
      threads: [threadOf(QUIET_PEER, "旁人", 0), threadOf(UNREAD_PEER, "对方", unread)],
    });
    if (main && holdNextMainThreads > 0) {
      const ms = holdNextMainThreads;
      holdNextMainThreads = 0;
      await sleep(ms);
    }
    return route.fulfill({ status: 200, contentType: "application/json", body });
  }
  if (p === "/api/peer/messages") {
    const who = new URL(route.request().url()).searchParams.get("peer") ?? UNREAD_PEER;
    return json({ entries: [entryOf(who, "在吗", 60_000)] });
  }
  if (p === "/api/peer") return json(VIEW);
  if (p === "/api/peer/transfers") return json({ transfers: [], free: 1 << 30 });
  if (p === "/api/peer/contacts") return json({ contacts: [] });
  if (p === "/api/peer/stickers") return json({ stickers: [] });
  if (p === "/api/peer/custom-avatars") return json({ uploads: [] });
  if (p === "/api/peer/ignored") return json({ nodeIds: [] });
  return json({ ok: true });
}

let bridge = null;
let bridgeOut = [];
function startBridge() {
  // `PI_HOST_LINK` 是从起探针的那一层继承下来的（在 pi-web 的终端里跑时，它指向正在跑的那只壳）：
  // 不拆掉的话这份 bridge 会以为自己是那只壳的「脑子」，去连别人的管道，然后起不来。
  const env = { ...process.env };
  delete env.PI_HOST_LINK;
  bridge = spawn(process.execPath, [DIST], {
    cwd: REPO,
    env: {
      ...env,
      PI_WEB_PORT: String(PORT),
      PI_WEB_STATE: STATE,
      PI_WEB_TUNNEL: "0",
      PI_AGENT_DIR: AGENT,
      // 这一探针的 peer 全走 route 桩：真开 peer 只是多一个 LAN 监听，没好处还可能撞上机器上跑着的那份。
      PI_PEER: "0",
      PI_WEB_WHATS_NEW: "0",
      PI_WEB_FILEINDEX_ROOTS: WORK,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  bridgeOut = [];
  bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
  bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));
}
async function stopBridge() {
  if (!bridge) return;
  bridge.kill();
  bridge = null;
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`${BASE}/healthz`);
      await sleep(80);
    } catch {
      return;
    }
  }
}
async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      // 返回 `fn` 的真值，**不是**「探到条件那一刻」：锚点这类需要真实时刻的地方要拿它自己给的数，
      // 拿「探到的那一刻」会整体偏晚（轮询间隔 60ms + 检查耗时），判据就被算宽了（评审 ①）。
      if (v) return v;
    } catch {
      /* 还没好，接着等 */
    }
    await sleep(60);
  }
  console.error(bridgeOut.join("").slice(-3000));
  throw new Error(`timeout: ${label}`);
}

const fails = [];
const ok = (cond, label) => {
  console.log(`  ${cond ? "✔" : "✖"} ${label}`);
  if (!cond) fails.push(label);
};

/** 徽标：主页面顶栏那颗（`.peer-unread`），读它的可见性与文字。 */
const badge = (page) =>
  page.evaluate(() => {
    const n = document.querySelector("[data-act='peer'] .peer-unread");
    if (!n) return { there: false, hidden: true, text: "" };
    return { there: true, hidden: n.hidden || n.offsetWidth === 0, text: (n.textContent ?? "").trim() };
  });

let browser = null;
try {
  startBridge();
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  if (!cookie) throw new Error(`登录没拿到 cookie（HTTP ${login.status}）`);

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  await context.route("**/api/peer**", stubPeer);
  // 第 3 条用：一张与宿主同源、但**不是**内网通那一扇的 iframe（`srcdoc` 的 `location.origin` 是
  // `"null"`，喊话会被浏览器直接拒，所以得给一个真的同源地址）。
  await context.route("**/probe-other-frame", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: '<script>parent.postMessage({ type: "peer-read" }, location.origin); document.title = "sent";</script>',
    }),
  );
  const page = await context.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));
  await page.goto(`${BASE}/#/s/${SID}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-act='peer']", { timeout: 20000 });

  log("1) 主页面自己轮询到 2 条未读");
  await until(
    async () => {
      const b = await badge(page);
      return b.there && !b.hidden && b.text === "2";
    },
    15000,
    "徽标显示 2",
  );
  const first = await badge(page);
  ok(!first.hidden && first.text === "2", `徽标显示 2 条未读（${JSON.stringify(first)}）`);

  log("2) 打开弹层、还没看那个会话：徽标不动，并等 12 秒那一轮真的到点");
  await page.click("[data-act='peer']");
  const frame = page.frameLocator(".peer-frame");
  await frame.locator(`div.row[data-id="${UNREAD_PEER}"]`).waitFor({ timeout: 20000 });
  // 锚点必须用**真的到点**的那一轮：`start()` 是先 `setInterval(…, 12_000)` 再 `setTimeout(…, 2500)`，
  // 所以主页面第一次真去取 threads 的时刻（2.5 秒那次）比间隔的起点**晚 2.5 秒** —— 拿它加 12s 算
  // 「下一轮」会整体晚 2.5 秒，离得最近的那一轮就会被当成「还很远」（评审 ①）。现在改成等第二次取
  // threads：那一刻 `readAt` 还是 0，主页面拿到的每一次都只可能是定时器来的，这一次就是锚点，
  // 间隔只会往后漂、不会早到，所以「锚点 + 12s」是下一轮的下界。锚点取 route 里记的**请求到达时刻**，
  // 不是 `until()` 探到条件那一刻（后者晚 0–60ms+，又把这笔账算宽了）。
  // 同时把这一轮的响应压住 1.8 秒：它带的是「读之前」的快照（未读还是 2），「已读」喊话催来的那一轮
  // 会追在它前面落地 —— 第 5 步要看这份旧快照姗姗来迟时会不会把徽标又画回 2（评审 ③）。
  holdNextMainThreads = 1800;
  const mains = () => threadsAt.filter((x) => x.main);
  const timerFireAt = await until(() => Promise.resolve(mains()[1]?.t ?? 0), 20000, "12 秒那一轮到点");
  const stillThere = await badge(page);
  ok(readAt === 0, `没看会话时没有打水位（readAt=${readAt ? Date.now() - readAt : "无"}）`);
  ok(!stillThere.hidden && stillThere.text === "2", `弹层开着时徽标仍是 2（${JSON.stringify(stillThere)}）`);

  log("3) 同源别的 iframe 喊「已读」不算数");
  const mainCount = () => threadsAt.filter((x) => x.main).length;
  const beforeInjected = mainCount();
  const injected = await page.evaluate(async () => {
    const f = document.createElement("iframe");
    f.src = "/probe-other-frame";
    document.body.append(f);
    await new Promise((r) => f.addEventListener("load", () => r(null), { once: true }));
    await new Promise((r) => setTimeout(r, 700));
    const sent = f.contentDocument?.title === "sent";
    f.remove();
    return sent;
  });
  ok(injected, "注入的同源 iframe 确实喊了一声（消息真的发出去了，不是白测）");
  ok(mainCount() === beforeInjected, `那一声没让主页面重取 threads（${beforeInjected} → ${mainCount()}）`);
  const afterInjected = await badge(page);
  ok(!afterInjected.hidden && afterInjected.text === "2", `徽标没被那一声动过（${JSON.stringify(afterInjected)}）`);

  log("4) 点开会话 = 打水位 → 外层徽标当场掉");
  // 用 dispatch 而不是真鼠标：外层 `#app` 上有 zoom，Playwright 在 iframe 里的命中测试会被它带偏，
  // 报「`.listbox` 拦截了指针」而永远点不下去（真机上点得动）。这里要验的是打完水位之后徽标的时序，
  // 行本身的点击由 `row.addEventListener("click", …)` 接，dispatch 走的就是同一个处理函数。
  await frame.locator(`div.row[data-id="${UNREAD_PEER}"]`).dispatchEvent("click");
  await until(() => Promise.resolve(readAt > 0), 12000, "打水位");
  // 「不是定时器到点」当结论算出来：拿上一次**真的到点**的那一轮当锚点，`+12s` 就是下一轮（下界）。
  // 要是打水位的这一刻离下一轮不足 2 秒，这个探针当场红（而不是侥幸绿）。
  const nextTimer = timerFireAt + 12_000;
  const slack = nextTimer - (readAt + 1200);
  ok(slack >= 800, `打水位那一刻离 12 秒那一轮还远（定时器在 ${nextTimer - readAt} ms 之后）`);
  const clearedAt = await until(async () => ((await badge(page)).hidden ? Date.now() : 0), 1200, "徽标消失").catch(
    () => 0,
  );
  const gone = await badge(page);
  ok(clearedAt > 0 && gone.hidden, `打完水位后徽标消失（${clearedAt ? `${clearedAt - readAt} ms` : "1.2 秒内没掉"}）`);
  // 主页面得**再**取一次 threads 才知道该清零 —— 这一次是不是「已读」催来的，看它离打水位有多近。
  const after = threadsAt.filter((x) => x.main && x.t >= readAt - 50);
  const lag = after.length ? after[0].t - readAt : -1;
  ok(lag >= 0 && lag <= 1200, `打完水位后主页面又取了一次 threads（${lag >= 0 ? `${lag} ms` : "没取"}）`);

  log("5) 压住的旧快照落地：徽标不许被画回 2");
  // 那份响应里未读还是 2（读之前的快照），现在才落地。旧快照必须整份丢掉：徽标不许回退，
  // `seen` 也不许退回旧 id（否则同一条消息会被再弹一次通知）。
  await sleep(Math.max(0, timerFireAt + 1800 + 600 - Date.now()));
  const afterStale = await badge(page);
  ok(afterStale.hidden, `旧快照落地后徽标仍是隐藏的（${JSON.stringify(afterStale)}）`);

  log("6) 关掉弹层，徽标不回来");
  await page.click(".peer-sheet .peer-head-acts button:last-child");
  await sleep(900);
  const closed = await badge(page);
  ok(closed.hidden, `关掉弹层后徽标仍是隐藏的（${JSON.stringify(closed)}）`);
} catch (err) {
  console.error(err);
  fails.push(String(err?.message ?? err));
} finally {
  if (browser) await browser.close().catch(() => {});
  await stopBridge();
  if (fails.length) {
    console.log(`✖ ${fails.length} 项没过：\n - ${fails.join("\n - ")}`);
    process.exit(1);
  }
  console.log("✔ 全部通过");
}
