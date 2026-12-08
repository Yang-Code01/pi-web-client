/**
 * Probe D462 第 14 条：只有在**当前会话**的自动评审跑着时，按发送才该问「接管并发送」。
 *
 * 用户报的现场：在一个会话里发消息，弹出来的是**另一个会话**的自动评审提示（#…）。
 * 根因方向：页面手里那份 `review.reviewAuto` 只在「右栏画着代码评审」时才跟着换会话，
 * 于是「开会话 B（自动评审在跑）→ 右栏切走 → 切到会话 A → 发送」这一路上，A 还是拿着 B 的那份
 * `running`，弹框指着 B。
 *
 * 为什么不起真桥：验的是 DOM 与拦截判据，起一条真自动评审要 ocr + 真模型、跑十几分钟。
 * 用假 WS 把「B 正在自动评审」这一帧播进去就够（`review.auto.get` 的回包按 sessionId 分开答）。
 *
 * Run: npm --prefix web run build && node probes/auto-takeover-scope.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, DIST, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();
const { WebSocketServer } = await import(pathToFileURL(wsWrapper()).href);

const PORT = Number(process.env.PI_WEB_PORT ?? 0);
const OUT = path.join(REPO, ".scratch/auto-takeover-scope");
let BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(OUT, { recursive: true });

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const now = Date.now();
const CWD = path.join(REPO, ".scratch/probe-work");
const SID_A = "zz-takeover-a";
const SID_B = "zz-takeover-b";

const session = (id, name) => ({
  id,
  name,
  cwd: CWD,
  ws: "",
  file: null,
  owned: true,
  origin: "web",
  running: false,
  done: false,
  updatedAt: now,
  approvals: 0,
  asks: 0,
  preview: "",
  locked: false,
});
const SA = session(SID_A, "会话甲");
const SB = session(SID_B, "会话乙");

/**
 * 「B 正在自动评审」那一份状态：字段形状照真桥落的盘抄（`review/auto/<会话>.json`），
 * 但轮次留空 —— 这条探针只关心 status，画不画轮次时间线不影响判据。
 */
const AUTO_RUNNING = {
  session: SID_B,
  status: "running",
  wait: "review",
  cur: 1,
  rounds: [],
  reason: "",
  reasonCode: "",
  tokens: 1200,
  summary: "自动评审进行到第 1 轮",
  startedAt: new Date(now - 60_000).toISOString(),
  endedAt: "",
  stopping: false,
  merge: { pr: 0, state: "", note: "" },
  config: {
    mode: "worktree",
    base: "origin/main",
    target: "feat/x",
    commit: "",
    pr: 0,
    models: {
      a: { provider: "probe", model: "probe-a", label: "Probe A" },
      b: { provider: "probe", model: "probe-b", label: "Probe B" },
    },
    maxRounds: 10,
    autoMerge: false,
    repo: CWD,
    cwd: CWD,
    created: false,
    branch: "feat/x",
    slug: "probe/probe",
    baseSha: "",
    lang: "zh",
  },
};

const TUNNEL = { status: "off", url: null, error: null, updatedAt: now };
const ME = {
  version: "probe",
  pi: "probe",
  public: false,
  tunnel: TUNNEL,
  pushKey: null,
  pushCount: 0,
  sessionsRoot: "probe",
};
const manage = { pin: [SID_A, SID_B], order: [], archived: [] };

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
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/healthz") return json(200, { ok: true });
  if (url.pathname === "/api/login" && req.method === "POST") {
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "pwc=probe; Path=/; HttpOnly; SameSite=Lax",
    });
    return res.end('{"ok":true}');
  }
  if (url.pathname === "/api/me") return json(200, ME);
  if (url.pathname === "/api/git") return json(200, { repo: null });
  if (url.pathname === "/api/dirs") return json(200, { path: "", parent: "", dirs: [], files: [], error: "" });
  if (url.pathname.startsWith("/api/")) return json(200, {});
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
  if (!(req.url ?? "").startsWith("/ws")) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});

/** 页面发过来的一切帧（按类型记），断言「有没有真的发出去 / 发的是哪个会话」。 */
const sent = [];
let sock;
const sessionFrame = (s) =>
  JSON.stringify({ type: "session", sessionId: s.id, state: s, items: [], approvals: [], asks: [], budget: null });
wss.on("connection", (ws) => {
  sock = ws;
  ws.on("close", () => {
    if (sock === ws) sock = undefined;
  });
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    sent.push(msg);
    if (msg.type === "subscribe") {
      const id = String(msg.sessionId ?? "");
      const s = [SA, SB].find((x) => x.id === id);
      if (s) ws.send(sessionFrame(s));
      return;
    }
    // 桥那一侧的回包：只答「被问的那个会话」自己的状态（真桥是这么分的，见 index.ts 的 case）。
    if (msg.type === "review.auto.get") {
      const id = String(msg.sessionId ?? "");
      ws.send(
        JSON.stringify({
          type: "review.auto",
          sessionId: id,
          state: id === SID_B ? AUTO_RUNNING : null,
        }),
      );
    }
  });
  ws.send(JSON.stringify({ type: "hello", me: ME, sessions: [SA, SB], manage, trash: [], tunnel: TUNNEL }));
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(PORT, "127.0.0.1", resolve);
});
BASE = `http://127.0.0.1:${server.address().port}`;

const errors = [];
const modalOpen = (page) => page.evaluate(() => Boolean(document.querySelector(".modal.rv-auto-takeover")));
/** 发送按钮：`sendPrompt()` 的两条入口（回车 / 那颗钮）走的是同一道闸，探针只按其中一条。 */
const sendText = async (page, text) => {
  await page.fill(".composer textarea", text);
  await page.press(".composer textarea", "Enter");
  await sleep(300);
};

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e.message)));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector(".session-card[data-id]", { timeout: 10000 });

  // ---- 1. 会话乙：右栏停在「代码评审」，让页面真的拿到「乙在自动评审」那一份 ----
  await page.locator(`.session-card[data-id="${SID_B}"]`).first().click();
  await page.waitForSelector('.exec-tabs button[data-exec-tab="review"]', { timeout: 10000 });
  await page.locator('.exec-tabs button[data-exec-tab="review"]').click();
  await page.waitForFunction(
    () => Boolean(document.querySelector(".rv-auto, .rv-auto-card, .rv-autohead, .rv-auto-strip")),
    { timeout: 10000 },
  );
  check(
    "乙这边：评审栏拿到了「正在跑」",
    sent.some((m) => m.type === "review.auto.get" && m.sessionId === SID_B),
    JSON.stringify(sent.filter((m) => m.type === "review.auto.get").map((m) => m.sessionId)),
  );

  // ---- 2. 右栏切走（评审面板不再被画）再切到会话甲：这就是用户那条路 ----
  await page.locator('.exec-tabs button[data-exec-tab="needs"]').click();
  await sleep(150);
  await page.locator(`.session-card[data-id="${SID_A}"]`).first().click();
  await page.waitForFunction(() => document.querySelector(".composer textarea") !== null, { timeout: 10000 });
  await sleep(250);

  await sendText(page, "甲这边发一句话");
  // ---- 3. 甲自己没有自动评审：不许弹「接管并发送」，消息该照原样发出去 ----
  check("甲没有自动评审：不弹接管框", !(await modalOpen(page)), "弹了 = 拿到的是乙的那份 running");
  const prompts = () => sent.filter((m) => m.type === "prompt");
  check(
    "甲没有自动评审：消息进了甲的号",
    prompts().some((m) => m.sessionId === SID_A),
    JSON.stringify(prompts().map((m) => [m.sessionId, m.text?.slice(0, 12)])),
  );
  check(
    "甲没有自动评审：没发出接管帧",
    !sent.some((m) => m.type === "review.auto.handover"),
    JSON.stringify(sent.filter((m) => m.type === "review.auto.handover")),
  );
  // 红了（BUG 在）也要把上面那扇窗关掉，否则后面那几步的点击全被它拦着，报告变成一串超时。
  await page.screenshot({ path: path.join(OUT, "wrong-session.png") });
  if (await modalOpen(page)) {
    await page.locator(".modal.rv-auto-takeover button", { hasText: "取消" }).first().click();
    await sleep(200);
    await page.fill(".composer textarea", "");
  }

  // ---- 4. 对照组：切回乙、右栏又停在评审，发送就该拦下来问一次 ----
  await page.locator(`.session-card[data-id="${SID_B}"]`).first().click();
  await page.waitForSelector('.exec-tabs button[data-exec-tab="review"]', { timeout: 10000 });
  await page.locator('.exec-tabs button[data-exec-tab="review"]').click();
  await sleep(400);
  await page.fill(".composer textarea", "乙这边发一句话");
  await page.press(".composer textarea", "Enter");
  await page.waitForSelector(".modal.rv-auto-takeover", { timeout: 8000 }).catch(() => {});
  check("乙自己有自动评审：照样拦一下", await modalOpen(page), "没弹 = 拦得太狠，真正的接管问不出来了");
  await page.screenshot({ path: path.join(OUT, "takeover.png") });
  if (await modalOpen(page)) await page.locator(".modal.rv-auto-takeover button", { hasText: "取消" }).first().click();
  await sleep(200);
  check("取消后那扇窗关掉", !(await modalOpen(page)));
} finally {
  const real = errors.filter((e) => !/ResizeObserver/.test(e));
  check("没有页面异常", real.length === 0, real.slice(0, 3).join(" | "));
  await browser?.close();
  await new Promise((r) => server.close(r));
  console.log(bad ? `\n${bad} 项失败` : "\n全部通过");
  process.exitCode = bad ? 1 : 0;
}
