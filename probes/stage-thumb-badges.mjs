/**
 * Probe: 台前调度左侧缩略卡的内容与「待回答 / 待确认」常显徽标。
 *
 * 起一个假桥（只发事件、不点桥，html 从 web/dist 静态服务；不碰 ~/.pi/agent），3 个 owned 会话进「正在工作」：
 *   1. 卡片只有真信息：会话名（.stage-thumb-name）+ 工作区名小字（.stage-thumb-ws）+ 状态；没有假 mini 窗与骨架条。
 *   2. 非当前会话挂上问卷（ask.add）→ 它的卡在非当前状态下也显示文字徽标「待回答」（不是只换个圆点颜色）。
 *   3. 同一会话两份问卷 → 徽标「待回答 2」。
 *   4. 另一个会话挂上审批（approval.add）→ 它的卡显示「待确认」；两枚徽标都在（.stage-thumb-badge 共 2 枚）。
 *   5. 其它状态（运行中）非当前卡只露小圆点，当前卡才补状态文字；切走当前卡后文字消失、换新当前卡显示。
 *   6. 卡片尺寸保持：非当前 86px、当前 108px（offsetHeight，布局 px）。
 *   7. 缩略卡重命名：铅笔按钮 → 名字变输入框、自动全选，Enter 提交并发 rename 消息，不切当前会话。
 *   8. Esc 取消重命名：名字回原名、不发 rename 消息。
 *   9. 编辑中点卡片空白处：失焦提交改名，但不切当前会话；点输入框本身不切会话、仍在编辑。
 *  10. 编辑中条目重排（别的会话来问卷导致顺序变）：输入框所在卡不挪节点，焦点与草稿不丢、不提前提交。
 *
 * Run: npm run build:web && node probes/stage-thumb-badges.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DIST, scratch, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();
const wsMod = await import(pathToFileURL(wsWrapper()).href);
const { WebSocketServer } = wsMod;

const PORT = Number(process.env.PI_WEB_PORT ?? 7914);
const OUT = scratch("stage-thumb-badges");
const BASE = `http://127.0.0.1:${PORT}`;
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const assert = (cond, msg) => {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
    throw new Error(msg);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${what}`);
};

const MIME = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};
const now = Date.now();
const base = {
  owned: true,
  origin: "disk",
  file: null,
  preview: "",
  locked: false,
  done: false,
  running: true,
  approvals: 0,
  asks: 0,
};
const SESSIONS = [
  { ...base, id: "s-ask", name: "等你回答的事", cwd: "/proj/alpha", updatedAt: now - 1000 },
  { ...base, id: "s-appr", name: "等你确认的事", cwd: "/proj/beta", updatedAt: now - 2000 },
  { ...base, id: "s-cur", name: "正在跑的事", cwd: "/proj/gamma", updatedAt: now - 3000 },
];
const TUNNEL = { status: "off", url: null, error: null, updatedAt: now };
const ASK = {
  id: "ask_probe1",
  sessionId: "s-ask",
  sessionName: "等你回答的事",
  createdAt: now,
  questions: [
    {
      id: "q1",
      label: "Q1",
      prompt: "这题怎么选？",
      options: [
        { value: "a", label: "甲" },
        { value: "b", label: "乙" },
      ],
      allowOther: true,
    },
  ],
};
const APPROVAL = {
  id: "appr_probe1",
  sessionId: "s-appr",
  title: "需要确认",
  message: "rm -rf build",
  createdAt: now,
};

const pending = {
  "s-ask": { approvals: [], asks: [] },
  "s-appr": { approvals: [], asks: [] },
  "s-cur": { approvals: [], asks: [] },
};
let sock = null;
/** 客户端发给（假）桥的 rename 消息：验证提交真的发了协议。 */
const renamed = [];
const send = (msg) => sock && sock.readyState === 1 && sock.send(JSON.stringify(msg));
const snapshot = (id) => {
  const s = SESSIONS.find((x) => x.id === id);
  const box = pending[id] ?? { approvals: [], asks: [] };
  return {
    type: "session",
    sessionId: id,
    state: { ...s, approvals: box.approvals.length, asks: box.asks.length },
    items: [{ kind: "user", id: "u1", text: "先看看这个。" }],
    approvals: box.approvals,
    asks: box.asks,
    budget: null,
  };
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  if (url.pathname === "/healthz") return res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
  if (url.pathname === "/api/login" && req.method === "POST") {
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "pwc=probe; Path=/; HttpOnly; SameSite=Lax",
    });
    return res.end('{"ok":true}');
  }
  if (url.pathname === "/api/me") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(
      JSON.stringify({
        version: "probe",
        pi: "probe",
        public: false,
        tunnel: TUNNEL,
        pushKey: null,
        pushCount: 0,
        sessionsRoot: "probe",
      }),
    );
  }
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
  const file = path.join(DIST, rel);
  if (!path.resolve(file).startsWith(path.resolve(DIST)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { "content-type": "text/plain" }).end("nope");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (!(req.url ?? "").startsWith("/ws")) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});
wss.on("connection", (ws) => {
  sock = ws;
  ws.on("close", () => {
    if (sock === ws) sock = null;
  });
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === "subscribe") {
      send(snapshot(String(msg.sessionId)));
      return;
    }
    if (msg.type === "rename") {
      renamed.push({ sessionId: msg.sessionId, name: msg.name });
      return;
    }
    if (msg.type === "answer") {
      const box = pending[msg.sessionId];
      if (box) box.asks = box.asks.filter((a) => a.id !== msg.askId);
      send({ type: "ask.remove", sessionId: msg.sessionId, id: msg.askId, reason: "已作答" });
      return;
    }
    if (msg.type === "approve") {
      const box = pending[msg.sessionId];
      if (box) box.approvals = box.approvals.filter((a) => a.id !== msg.approvalId);
      send({ type: "approval.remove", sessionId: msg.sessionId, id: msg.approvalId });
    }
  });
  send({
    type: "hello",
    me: {
      version: "probe",
      pi: "probe",
      public: false,
      tunnel: TUNNEL,
      pushKey: null,
      pushCount: 0,
      sessionsRoot: "probe",
    },
    sessions: SESSIONS.map((s) => ({ ...s })),
    manage: { pin: SESSIONS.map((s) => s.id), order: [], archived: [] },
    trash: [],
    tunnel: TUNNEL,
  });
});

await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
log("fake bridge on", BASE);

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: "zh-CN" });
  await context.addInitScript(() => localStorage.setItem("pi.stage", "1"));
  const page = await context.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));
  await page.goto(`${BASE}/#/s/s-cur`, { waitUntil: "networkidle" });
  await until(async () => (await page.locator(".stage-thumb").count()) === 3, 8000, "3 stage thumbs");
  await sleep(600);
  const thumb = (id) => page.locator(`.stage-thumb[data-id="${id}"]`);
  const badgeText = async (id) => {
    const b = thumb(id).locator(".stage-thumb-badge");
    return (await b.count()) ? (await b.first().innerText()).trim() : "";
  };

  // 1. 卡片只有真信息，没有假 mini 窗与骨架条。
  {
    // 卡片内容只有两行（名字行 + 元信息行）：没有旧假 mini 窗的圆点条 / 三根骨架线。
    assert((await thumb("s-ask").locator(".stage-thumb-main > *").count()) === 2, "卡片主体只有名字行与元信息行两块");
    assert(
      (await thumb("s-ask").locator(".stage-thumb-meta > *").count()) === 3,
      "元信息行只有工作区名 + 状态文字 + 徽标/圆点",
    );
    assert((await thumb("s-ask").locator(".stage-thumb-name").innerText()) === "等你回答的事", "会话名在第一行");
    const ws = (await thumb("s-ask").locator(".stage-thumb-ws").innerText()).trim();
    assert(ws.length > 0, "工作区名小字非空");
    const curName = await thumb("s-cur").locator(".stage-thumb-name").innerText();
    assert(curName === "正在跑的事", "当前卡名字正确");
    // 无待办时：非当前卡没有文字徽标、有圆点；当前卡有状态文字。
    assert((await badgeText("s-cur")) === "", "当前卡没待办就不该有徽标");
    assert((await thumb("s-cur").locator(".stage-thumb-dot").count()) === 1, "非待办状态仍是圆点");
    assert((await thumb("s-cur").locator(".stage-thumb-state").innerText()).trim() === "运行中", "当前卡补状态文字");
    assert(!(await thumb("s-ask").locator(".stage-thumb-state").isVisible()), "非当前卡不显示状态文字");
    log("1 OK 卡片只留真信息");
  }

  // 2. 非当前会话来问卷 → 文字徽标「待回答」常显（可见、非当前卡）。
  pending["s-ask"].asks = [{ ...ASK }];
  send({ type: "ask.add", sessionId: "s-ask", ask: ASK, tool: "question", toolCallId: "t1" });
  await until(async () => (await badgeText("s-ask")) === "待回答", 5000, "s-ask 待回答");
  assert(await thumb("s-ask").locator(".stage-thumb-badge").isVisible(), "非当前卡的待回答徽标必须可见");
  assert((await thumb("s-ask").locator(".stage-thumb-dot").count()) === 0, "徽标出现时不叠圆点");
  assert(!(await thumb("s-ask").getAttribute("class")).includes("active"), "这张卡不是当前卡");
  log("2 OK 非当前卡显示文字徽标：", await badgeText("s-ask"));

  // 3. 同一会话两份问卷 → 徽标带份数。
  const ASK2 = { ...ASK, id: "ask_probe2" };
  pending["s-ask"].asks.push(ASK2);
  send({ type: "ask.add", sessionId: "s-ask", ask: ASK2, tool: "question", toolCallId: "t2" });
  await until(async () => (await badgeText("s-ask")) === "待回答 2", 5000, "s-ask 待回答 2");
  log("3 OK 徽标带份数：", await badgeText("s-ask"));

  // 4. 另一个会话来审批 → 自己的卡显示「待确认」；两枚徽标同时都在。
  pending["s-appr"].approvals = [{ ...APPROVAL }];
  send({ type: "approval.add", sessionId: "s-appr", approval: APPROVAL });
  await until(async () => (await badgeText("s-appr")) === "待确认", 5000, "s-appr 待确认");
  assert((await page.locator(".stage-thumb-badge").count()) === 2, "待回答 + 待确认 两枚徽标都在");
  log("4 OK 待确认徽标：", await badgeText("s-appr"));

  // 5. 切到待回答的会话：它变成当前卡，徽标仍在；原当前卡退回非当前只露圆点、状态文字消失。
  await thumb("s-ask").locator(".stage-thumb-main").click();
  await until(async () => (await thumb("s-ask").getAttribute("class")).includes("active"), 5000, "s-ask active");
  assert((await badgeText("s-ask")) === "待回答 2", "当前卡的徽标也不消失");
  assert(!(await thumb("s-cur").locator(".stage-thumb-state").isVisible()), "切走后旧当前卡状态文字收起");
  assert((await thumb("s-cur").locator(".stage-thumb-dot").count()) === 1, "旧当前卡剩圆点");
  await sleep(600);
  log("5 OK 切换后徽标 / 圆点不串位");

  // 6. 尺寸仍是约定值：非当前 86px、当前 108px（布局 px）。
  {
    const curH = await thumb("s-ask").evaluate((e) => e.offsetHeight);
    const otherH = await thumb("s-cur").evaluate((e) => e.offsetHeight);
    assert(curH === 108 && otherH === 86, `卡片尺寸应保持当前 108 / 非当前 86，实际 ${curH} / ${otherH}`);
    log("6 OK 尺寸保持", `${curH} / ${otherH}`);
  }

  // 7. 缩略卡重命名：铅笔按钮 → 名字变输入框并全选，Enter 提交，不切会话。
  {
    await thumb("s-appr").hover();
    await thumb("s-appr").locator(".stage-thumb-act.rename").click();
    const input = page.locator(".stage-thumb-rename");
    await until(async () => (await input.count()) === 1, 4000, "rename input");
    await until(() => input.evaluate((e) => document.activeElement === e), 3000, "rename input focused");
    assert((await input.inputValue()) === "等你确认的事", "输入框预填当前名字");
    await page.keyboard.type("改好名字");
    assert((await thumb("s-ask").getAttribute("class")).includes("active"), "开始重命名不切走当前会话");
    await page.keyboard.press("Enter");
    await until(
      async () => (await thumb("s-appr").locator(".stage-thumb-rename").count()) === 0,
      3000,
      "rename closed",
    );
    await until(
      async () => (await thumb("s-appr").locator(".stage-thumb-name").innerText()) === "改好名字",
      3000,
      "renamed card name",
    );
    assert(
      renamed.some((m) => m.sessionId === "s-appr" && m.name === "改好名字"),
      "rename 消息已发给桥",
    );
    assert((await thumb("s-ask").getAttribute("class")).includes("active"), "重命名后当前会话不变");
    log("7 OK 缩略卡重命名");
  }

  // 8. Esc 取消重命名：保持原名、不发 rename 消息。
  {
    await thumb("s-ask").hover();
    await thumb("s-ask").locator(".stage-thumb-act.rename").click();
    const input = page.locator(".stage-thumb-rename");
    await until(async () => (await input.count()) === 1, 4000, "rename input 2");
    await until(() => input.evaluate((e) => document.activeElement === e), 3000, "rename input 2 focused");
    await page.keyboard.type("不要这个");
    await page.keyboard.press("Escape");
    await until(
      async () => (await thumb("s-ask").locator(".stage-thumb-rename").count()) === 0,
      3000,
      "rename cancelled",
    );
    assert((await thumb("s-ask").locator(".stage-thumb-name").innerText()) === "等你回答的事", "Esc 保持原名");
    assert(renamed.filter((m) => m.sessionId === "s-ask").length === 0, "Esc 取消不发 rename");
    log("8 OK Esc 取消重命名");
  }

  // 9. 编辑中点卡片空白处：失焦提交改名，但不切走当前会话；点输入框本身不切会话、仍在编辑。
  {
    await thumb("s-appr").hover();
    await thumb("s-appr").locator(".stage-thumb-act.rename").click();
    const input = page.locator(".stage-thumb-rename");
    await until(() => input.evaluate((e) => document.activeElement === e), 3000, "rename input 3 focused");
    await page.keyboard.type("失焦名字");
    await thumb("s-appr").locator(".stage-thumb-ws").click();
    await until(
      async () => (await thumb("s-appr").locator(".stage-thumb-rename").count()) === 0,
      3000,
      "rename committed by blur",
    );
    await until(
      async () => (await thumb("s-appr").locator(".stage-thumb-name").innerText()) === "失焦名字",
      3000,
      "blur committed name",
    );
    assert(
      renamed.some((m) => m.sessionId === "s-appr" && m.name === "失焦名字"),
      "失焦提交发了 rename 消息",
    );
    assert((await thumb("s-ask").getAttribute("class")).includes("active"), "编辑中点卡片不切走当前会话");

    await thumb("s-appr").hover();
    await thumb("s-appr").locator(".stage-thumb-act.rename").click();
    await until(() => input.evaluate((e) => document.activeElement === e), 3000, "rename input 4 focused");
    await input.click();
    assert((await input.count()) === 1, "点输入框仍在编辑");
    assert((await thumb("s-ask").getAttribute("class")).includes("active"), "点输入框不切会话");
    await page.keyboard.press("Escape");
    await until(
      async () => (await thumb("s-appr").locator(".stage-thumb-rename").count()) === 0,
      3000,
      "rename 4 closed",
    );
    log("9 OK 编辑中点击卡片 / 输入框都不切会话、失焦提交");
  }

  // 10. 编辑中条目重排：别的卡拿到问卷会排到前面，被编辑的卡不挪 DOM 节点（否则 blur 会提前提交、丢光标）。
  {
    await thumb("s-cur").hover();
    await thumb("s-cur").locator(".stage-thumb-act.rename").click();
    const input = page.locator(".stage-thumb-rename");
    await until(() => input.evaluate((e) => document.activeElement === e), 3000, "rename input 5 focused");
    await page.keyboard.type("不半截提交");
    const ASK3 = { ...ASK, id: "ask_probe3", sessionId: "s-cur" };
    pending["s-cur"].asks.push(ASK3);
    send({ type: "ask.add", sessionId: "s-cur", ask: ASK3, tool: "question", toolCallId: "t3" });
    await until(async () => (await page.locator(".stage-thumb-badge").count()) >= 3, 4000, "s-cur got pending badge");
    await sleep(300);
    assert((await input.count()) === 1, "重排后输入框还在（没被提前提交）");
    assert(await input.evaluate((e) => document.activeElement === e), "重排后输入框仍在前台");
    assert((await input.inputValue()) === "不半截提交", "重排后草稿不丢");
    assert(renamed.filter((m) => m.name === "不半截提交").length === 0, "重排不得触发 blur 提前提交");
    await page.keyboard.press("Enter");
    await until(
      async () => (await thumb("s-cur").locator(".stage-thumb-name").innerText()) === "不半截提交",
      3000,
      "enter commits after reorder",
    );
    await sleep(200);
    const ids = await page.$$eval(".stage-thumb", (els) => els.map((e) => e.dataset.id));
    assert(ids.indexOf("s-cur") < ids.indexOf("s-appr"), `提交后卡片按新顺序归位（got ${ids.join(",")}）`);
    log("10 OK 重排不打断编辑、提交后按新顺序归位");
  }

  await page.screenshot({ path: path.join(OUT, "stage-thumb-badges.png") });
  log("ALL OK");
} finally {
  await browser.close();
  server.close();
  wss.close();
}
