/**
 * 内网通「文件正在传」的进度必须画在对话里（用户 2026-11-30 报「发送大文件没有进度提示，发图片、
 * 视频时不知道当前进度」）。
 *
 * 现状（改之前的实测）：peer 的 `run()` 只在整份文件传完、核对完哈希之后才往历史里写卡片，
 * 所以传输期间对话流里一条都没有 —— 只有「传输」那一页画着进度条，而人正盯着聊天窗口。
 *
 * 这个探针跑真构建产物（web/dist），API 用 page.route 假造，只测「拿到 /transfers 之后怎么画」：
 *
 *   1. 正在发的大文件在对话里有一条「发送中」，写着百分比与进度条，左栏那一行也写「发送中 12%」。
 *   2. 进度往前走了，那条原地改字、改条，**不整段重画对话**（输入框里打的字还在）。
 *   3. 发图片时先拿本机那份字节当缩略图（`/api/peer/file?id=<传输 id>`），不是空白框；
 *      取不到时退回 16px 居中的图标（不能按 64px 铺满那格）。
 *   4. 传完、历史里出现真卡片之后，占位那条消失、只剩一张真卡片（不重复画）；传失败的那条
 *      原地变红、写清原因；重开页面不会把旧失败又翻出来。
 *   5. 收别人的大文件时那条写「接收中」。
 *   6. 连轮询都没看见 `sending` 的那种失败（对方离线 / 只读群，`run()` 开头就抛）也要留红卡。
 *
 * 用法：node probes/peer-send-progress.mjs   （先 npm run build:web）
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const DIST = path.join(REPO, "web", "dist");
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
if (!fs.existsSync(path.join(DIST, "peer.html"))) {
  console.error(`没找到 ${path.join(DIST, "peer.html")}：先跑 npm run build:web`);
  process.exit(1);
}

const { chromium } = await loadPlaywright();
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const rel = url.pathname === "/" || url.pathname === "/peer" ? "peer.html" : url.pathname.slice(1);
  const file = path.join(DIST, rel);
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory())
    return res.writeHead(404).end("not found");
  res.writeHead(200, {
    "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
    "cache-control": "no-store",
  });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
fs.mkdirSync(path.join(REPO, ".scratch", "shots"), { recursive: true });
const BASE = `http://127.0.0.1:${server.address().port}`;

const ME = "99999999-8888-4777-8666-555555555555";
const ZHANG = "aaaaaaaa-1111-4111-8111-111111111111";
const at = Date.now() - 20_000;
const MB = 1024 * 1024;

const me = { nodeId: ME, nickname: "我", hostname: "probe", port: 17965 };
const zhang = { ...me, nodeId: ZHANG, nickname: "小张" };
const status = {
  ok: true,
  proto: 1,
  version: "0.2.0",
  nodeId: ME,
  nickname: "我",
  hostname: "probe",
  port: 17965,
  online: [
    {
      nodeId: ZHANG,
      nickname: "小张",
      hostname: "小张-pc",
      addr: "127.0.0.1",
      port: 7865,
      lastSeen: at,
      ips: ["127.0.0.1"],
    },
  ],
  config: { hidden: false, pauseFiles: false, dnd: false, inbox: "/tmp/inbox", manual: [] },
};

const textEntry = {
  id: "11111111-0000-4000-8000-000000000001",
  at,
  from: { ...zhang },
  to: { kind: "node", id: ME },
  kind: "text",
  text: "我要发个视频给你",
};

/** 正在传的文件：`/transfers` 的口径（peer/src/files.ts 的 `Transfer`）。 */
const VIDEO = {
  id: "tvideo000-0000-4000-8000-000000000001",
  peerId: ZHANG,
  direction: "out",
  name: "假期视频.mp4",
  size: 40 * MB,
  bytes: 0,
  status: "sending",
  at,
};
const PIC = {
  id: "tpicture0-0000-4000-8000-000000000002",
  peerId: ZHANG,
  direction: "out",
  name: "海边.png",
  size: 2 * MB,
  bytes: 0,
  status: "sending",
  at,
};
/** 连轮询都没看见 sending 的那一类失败（对方离线 / 只读群 / 不在名册）。 */
const QUICK_FAIL = {
  id: "tquickfail-0000-4000-8000-000000000005",
  peerId: ZHANG,
  direction: "out",
  name: "大包.zip",
  size: 80 * MB,
  bytes: 0,
  status: "failed",
  error: "这个人已经不在线了",
  at,
};
/** 缩略图取不到的那一条：用它量「兜底图标」有没有尺寸（评审 3）。 */
const NO_ICON = {
  id: "tnoicon00-0000-4000-8000-000000000006",
  peerId: ZHANG,
  direction: "out",
  name: "坏图.png",
  size: 1 * MB,
  bytes: 0,
  status: "sending",
  at,
};
const INCOMING = {
  id: "tbarecomi-0000-4000-8000-000000000003",
  peerId: ZHANG,
  direction: "in",
  name: "对方的录像.mov",
  size: 20 * MB,
  bytes: 0,
  status: "receiving",
  at,
};

/** 场景状态：谁来当 in-flight、历史里已经有哪些文件卡。 */
const live = new Set();
const historyFiles = [];

let transfersHits = 0;
let sentFile = null;
const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};

/** 等某个条件成立（轮询间隔是 1.2 s / 2.5 s，给够两轮）。 */
async function until(fn, ms = 5200) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
}

try {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1240, height: 820 } });
  const page = await ctx.newPage();
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const q = new URL(req.url()).searchParams;
    let body = {};
    if (p === "/api/peer") body = { enabled: true, running: true, reason: "", status };
    else if (p === "/api/peer/threads")
      body = {
        threads: [
          {
            nodeId: ZHANG,
            nickname: "小张",
            hostname: "小张-pc",
            port: 7865,
            last: textEntry,
            count: 1,
            online: true,
            status: "online",
            lastSeen: at,
            unread: 0,
            pinned: false,
            muted: false,
            draft: "",
            lastMine: false,
          },
        ],
      };
    else if (p === "/api/peer/contacts") body = { contacts: [] };
    else if (p === "/api/peer/transfers") {
      transfersHits += 1;
      body = { transfers: [...live], free: 1e12 };
    } else if (p === "/api/peer/messages") body = { entries: [textEntry, ...historyFiles] };
    else if (p === "/api/peer/fs")
      body = {
        ok: true,
        path: "/pick",
        parent: null,
        roots: [],
        places: [],
        entries: [
          { name: "大包.zip", path: "/pick/大包.zip", dir: false, size: 80 * MB, mtime: at, mime: "application/zip" },
        ],
      };
    else if (p === "/api/peer/sendfile") {
      sentFile = JSON.parse(req.postData() ?? "{}");
      body = { ok: true, id: QUICK_FAIL.id };
    } else if (p === "/api/peer/file" && q.get("id") === NO_ICON.id) {
      route.fulfill({ status: 404, contentType: "text/plain", body: "no such file" }).catch(() => {});
      return;
    } else if (p === "/api/peer/file") {
      // 本机那份字节：发图片时缩略图就取它（`<img src>`，不是 JSON）。
      route
        .fulfill({
          status: 200,
          contentType: "image/png",
          body: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
            "base64",
          ),
        })
        .catch(() => {});
      return;
    }
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }).catch(() => {});
  });

  await page.goto(`${BASE}/peer.html`);
  await page.waitForSelector(".listbox .row");
  await page.click('.listbox .row:has-text("小张")');
  await page.waitForSelector('.msg:has-text("我要发个视频给你")');

  // ---- 1. 正在发的大文件：对话里有一条「发送中」，左栏那一行也写着 ----
  VIDEO.bytes = Math.round(VIDEO.size * 0.12);
  live.add(VIDEO);
  const bubble = page.locator(`.stream .fsend[data-tid="${VIDEO.id}"]`);
  const appeared = await until(async () => (await bubble.count()) === 1);
  const bubbleText = appeared ? (await bubble.innerText()).replace(/\s+/g, " ").trim() : "";
  check("对话里出现「正在发」的那条", appeared, bubbleText || "（没有 .fsend）");
  check(
    "写着文件名与 12%",
    bubbleText.includes("假期视频.mp4") && bubbleText.includes("12%") && bubbleText.includes("发送中"),
    bubbleText,
  );
  const ratio = async () => {
    const box = await bubble.locator(".prog").boundingBox();
    const fill = await bubble.locator(".prog i").boundingBox();
    return box && fill && box.width ? fill.width / box.width : -1;
  };
  const r1 = appeared ? await ratio() : -1;
  check("进度条画到 12% 左右", r1 > 0.08 && r1 < 0.16, `fill/prog=${r1.toFixed(3)}`);
  const rowSub = (await page.locator(".listbox .row").first().locator(".s").innerText()).replace(/\s+/g, " ").trim();
  check("左栏那一行也写「发送中 12%」", /发送中\s*12%/.test(rowSub), rowSub);

  // ---- 2. 进度往前走：原地改字改条，不整段重画 ----
  await page.click(".peer-rich");
  await page.keyboard.type("草稿不能丢");
  const typedBefore = await page.locator(".peer-rich").innerText();
  VIDEO.bytes = Math.round(VIDEO.size * 0.6);
  const advanced = await until(async () => (await bubble.count()) === 1 && (await bubble.innerText()).includes("60%"));
  const r2 = advanced ? await ratio() : -1;
  const typedAfter = await page.locator(".peer-rich").innerText();
  check(
    "进度跟着轮询走到 60%",
    advanced,
    (await bubble.count()) ? (await bubble.innerText()).replace(/\s+/g, " ").trim() : "（那条不见了）",
  );
  check("进度条一起变长", r2 > 0.55 && r2 < 0.65, `fill/prog=${r2.toFixed(3)}`);
  check(
    "改进度不重画对话（输入框里打的字还在）",
    typedBefore.includes("草稿不能丢") && typedAfter.includes("草稿不能丢"),
    `「${typedBefore}」→「${typedAfter}」`,
  );

  // ---- 3. 发图片：缩略图用本机那份字节 ----
  PIC.bytes = Math.round(PIC.size * 0.3);
  live.add(PIC);
  const picBubble = page.locator(`.stream .fsend[data-tid="${PIC.id}"]`);
  const picShown = await until(async () => (await picBubble.count()) === 1);
  const picSrc = picShown ? await picBubble.locator("img").first().getAttribute("src") : null;
  const picText = picShown ? (await picBubble.innerText()).replace(/\s+/g, " ").trim() : "";
  check("发图片时那条自己带缩略图", Boolean(picSrc) && picSrc.includes(`id=${PIC.id}`), `src=${picSrc}`);
  check("图片那条也写文件名与进度", /30%/.test(picText) && picText.includes(PIC.name), picText);

  // ---- 4b. 缩略图取不到：兜底图标要有尺寸、居中、走 --dim，不能按 64px 铺满 ----
  live.add(NO_ICON);
  const noIcon = page.locator(`.stream .fsend[data-tid="${NO_ICON.id}"]`);
  await until(async () => (await noIcon.locator(".thumb svg").count()) === 1);
  const iconBox = (await noIcon.locator(".thumb svg").boundingBox()) ?? null;
  const thumbBox = (await noIcon.locator(".thumb").boundingBox()) ?? null;
  const centered =
    iconBox && thumbBox
      ? Math.abs(iconBox.x + iconBox.width / 2 - (thumbBox.x + thumbBox.width / 2)) <= 2 &&
        Math.abs(iconBox.y + iconBox.height / 2 - (thumbBox.y + thumbBox.height / 2)) <= 2
      : false;
  check(
    "缩略图坏了退回 16px 居中的图标",
    Boolean(iconBox) && iconBox.width >= 12 && iconBox.width <= 20 && centered,
    `svg=${iconBox ? `${Math.round(iconBox.width)}×${Math.round(iconBox.height)}` : "没有兜底图标"}，居中=${centered}`,
  );

  // ---- 5. 收别人的大文件：写「接收中」 ----
  INCOMING.bytes = Math.round(INCOMING.size * 0.45);
  live.add(INCOMING);
  const inBubble = page.locator(`.stream .fsend[data-tid="${INCOMING.id}"]`);
  const inShown = await until(async () => (await inBubble.count()) === 1);
  const inText = inShown ? (await inBubble.innerText()).replace(/\s+/g, " ").trim() : "";
  check(
    "收文件时那条写「接收中」",
    inShown && /接收中/.test(inText) && /45%/.test(inText),
    inText || "（没有 .fsend）",
  );

  // ---- 4. 传完：占位消失，历史里的真卡片接手 ----
  VIDEO.status = "done";
  VIDEO.bytes = VIDEO.size;
  live.delete(VIDEO);
  historyFiles.push({
    id: VIDEO.id,
    at: Date.now(),
    from: { ...me },
    to: { kind: "node", id: ZHANG },
    kind: "file",
    state: "sent",
    file: { name: VIDEO.name, size: VIDEO.size, mime: "video/mp4" },
  });
  const cards = page.locator(`.stream .fcard:has-text("${VIDEO.name}")`);
  const placeholders = page.locator(`.stream .fsend[data-tid="${VIDEO.id}"]`);
  // 两条轮询各跑各的（/transfers 1.2 s、消息 2.5 s），所以「占到真卡片、占位撤掉」不保证同一帧；
  // 要求的是它能收敛到「只剩一张真卡片」。
  await until(async () => (await cards.count()) === 1 && (await placeholders.count()) === 0);
  const left = await placeholders.count();
  const cardCount = await cards.count();
  check("传完之后占位那条撤掉", left === 0, `还剩 ${left} 条`);
  check("换成历史里那张真卡片，只有一张", cardCount === 1, `fcard=${cardCount}`);

  // ---- 6. 传失败了：不会变成真卡片，原地留一张红的说清原因 ----
  // 先把另外两条收掉，不然左栏那一行还挂着它们的进度，看不出失败这条有没有被盖成「发送中」。
  live.clear();
  const BROKEN = {
    id: "tbroken000-0000-4000-8000-000000000004",
    peerId: ZHANG,
    direction: "out",
    name: "另一个大包.zip",
    size: 80 * MB,
    bytes: 30 * MB,
    status: "sending",
    at,
  };
  live.add(BROKEN);
  const badBubble = page.locator(`.stream .fsend[data-tid="${BROKEN.id}"]`);
  const started = await until(async () => (await badBubble.count()) === 1);
  // 传着传着断了：/transfers 原地把它改成 failed（历史里永远不会有真卡片）。
  BROKEN.status = "failed";
  BROKEN.error = "对方没开内网通（连接被拒绝）";
  const reddened = await until(async () => ((await badBubble.getAttribute("class")) ?? "").includes("bad"));
  const badText = reddened ? (await badBubble.innerText()).replace(/\s+/g, " ").trim() : "";
  const badRow = (await page.locator(".listbox .row").first().locator(".s").innerText()).replace(/\s+/g, " ").trim();
  check(
    "传失败的那条留在原地并标红",
    started && reddened,
    `started=${started}，class=${reddened ? "fsend bad" : "（没变红）"}`,
  );
  check(
    "失败那条写「发送失败」与原因",
    /发送失败/.test(badText) && /连接被拒绝/.test(badText),
    badText || "（没有 .fsend）",
  );
  check("左栏不再挂一行「发送中」", !/发送中/.test(badRow), badRow);

  // 重开页面：昨天的失败不该又冒出来（只留「这一次看着它开始传」的那几条）。
  await page.reload();
  await page.waitForSelector(".listbox .row", { timeout: 15000 });
  await page.click(`.listbox .row:has-text("小张")`);
  await page.waitForSelector('.msg:has-text("我要发个视频给你")');
  await page.waitForTimeout(1600);
  const ghosts = await page.locator(".stream .fsend").count();
  check("重开页面后不复活旧失败", ghosts === 0, `还剩 ${ghosts} 条占位`);

  // ---- 7. 连轮询都没看见的那类失败：自己刚发出去的那条也要留红卡 ----
  // 「发给已离线的人 / 只读更新组 / 不在名册」在 Files.run() 开头就抛，状态从 sending 直接跳到
  // failed —— 1.2 秒一轮的轮询一次都看不到它 sending。这一段的 /transfers 里从头到尾只有最后
  // 那个 failed 版本，所以能绿的只有「自己发出去的 id 记过账」这一条路。
  live.clear();
  await page.click('#main button[title="发文件"]');
  await page.waitForSelector('#files li:has-text("大包.zip")', { timeout: 15000 });
  await page.click('#files li:has-text("大包.zip")');
  await page.click("#picker-send");
  await page.click("#main button.send");
  for (let i = 0; i < 60 && !sentFile; i++) await page.waitForTimeout(50);
  check("选择器里挑的文件真的走了 sendfile", sentFile?.path === "/pick/大包.zip", JSON.stringify(sentFile));
  live.add(QUICK_FAIL);
  const quickBubble = page.locator(`.stream .fsend[data-tid="${QUICK_FAIL.id}"]`);
  const quickShown = await until(async () => (await quickBubble.count()) === 1);
  const quickText = quickShown ? (await quickBubble.innerText()).replace(/\s+/g, " ").trim() : "";
  check(
    "没被轮询看见 sending 的失败也留一张红卡",
    quickShown && /发送失败/.test(quickText) && /不在线/.test(quickText),
    quickText || "（没有 .fsend）",
  );

  await page.screenshot({ path: path.join(REPO, ".scratch", "shots", "peer-send-progress.png") });
  await ctx.close();
} catch (err) {
  check("脚本跑完", false, err?.message ?? String(err));
} finally {
  await browser.close();
  server.close();
}

const bad = results.filter((r) => !r.ok);
if (bad.length) {
  console.error(
    `\npeer-send-progress：${bad.length}/${results.length} 项失败（/transfers 被问了 ${transfersHits} 次）`,
  );
  process.exit(1);
}
log(`peer-send-progress 全过（${results.length} 项）`);
process.exit(0);
