/**
 * Probe D462 补记：自动评审修复轮的回复在对话里长什么样。
 *
 * 以前那条回复整段就是 `{"verdicts":[…]}`，一坨原始 JSON 摊在气泡里（用户截图那种）。
 * 现在：人话小结照常排开，回执折成一张概览卡 —— 三个大号数字 + 比例条 + 一句话小结，
 * 细节一行一条（点开看理由），原始 JSON 藏在右上角 JSON 按钮后面；老会话里整条只有 JSON 的回复也一样折。
 *
 * 为什么不起真桥：这里验的是 DOM（哪一段可见、卡有没有收起、普通回答有没有被误折），
 * 跑一轮真自动评审要 ocr + 真模型。用假 WS 把三条 assistant 消息播进去即可。
 *
 * Run: npm --prefix web run build && node probes/auto-receipt-chat.mjs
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
const OUT = path.join(REPO, ".scratch/auto-receipt-chat");
let BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(OUT, { recursive: true });

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const now = Date.now();
const RECEIPT = {
  verdicts: [
    { path: "bridge/src/github.ts", line: 849, verdict: "fixed", why: "缓存类型允许 row:null" },
    { path: "web/src/git-panel.ts", line: 298, verdict: "false-positive", why: "列表已标 truncated" },
    { path: "web/src/git-panel.ts", line: 460, verdict: "wontfix", why: "留到下一轮" },
  ],
  note: "6 条全部成立并修复；提交 9d04a7cb 已推送",
};
const LEGACY = {
  verdicts: [{ path: "web/src/github-cards.ts", line: 224, verdict: "fixed", why: "改名 dedupeKey" }],
  note: "提交 cedea8a 已推送",
};

const ITEMS = [
  { id: "u0", kind: "user", images: [], ts: new Date(now - 180000).toISOString(), text: "自动评审跑起来" },
  {
    id: "a0",
    kind: "assistant",
    thinking: "",
    model: "deepseek-v4.1-flash",
    ts: new Date(now - 120000).toISOString(),
    text: [
      "第 9 轮 6 条意见全部核实：缓存类型改成可空，视图详情缺失时回 repo+number；列表截断那条不成立，判误报。",
      "",
      "提交 9d04a7cb 已推送。",
      "",
      "```json",
      JSON.stringify(RECEIPT),
      "```",
    ].join("\n"),
  },
  // 老会话的形状：整条就是一个 JSON（模型只回了回执）
  {
    id: "a1",
    kind: "assistant",
    thinking: "",
    model: "deepseek-v4.1-flash",
    ts: new Date(now - 60000).toISOString(),
    text: JSON.stringify(LEGACY),
  },
  // 对照：普通回答里提到一段 JSON 示例，不该被折走
  {
    id: "a2",
    kind: "assistant",
    thinking: "",
    model: "deepseek-v4.1-flash",
    ts: new Date(now - 30000).toISOString(),
    text: '配置长这样：\n```json\n{"theme":"dark","size":14}\n```',
  },
];

const SID = "zz-auto-receipt";
const SESSION = {
  id: SID,
  name: "自动评审回执",
  cwd: path.join(REPO, ".scratch/probe-work"),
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
const manage = { pin: [SID], order: [], archived: [] };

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
let sock;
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
    if (msg.type === "subscribe") {
      ws.send(
        JSON.stringify({
          type: "session",
          sessionId: SID,
          state: SESSION,
          items: ITEMS,
          approvals: [],
          asks: [],
          budget: null,
        }),
      );
    }
  });
  ws.send(JSON.stringify({ type: "hello", me: ME, sessions: [SESSION], manage, trash: [], tunnel: TUNNEL }));
});
await new Promise((resolve, reject) => {
  // 端口被占时 listen 回调永远不会触发：不接 error 表现就像卡死。
  server.once("error", reject);
  server.listen(PORT, "127.0.0.1", resolve);
});
BASE = `http://127.0.0.1:${server.address().port}`;

const errors = [];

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
  await page.waitForSelector(".session-card", { timeout: 8000 }).catch(() => {});
  const card = page.locator(".session-card", { hasText: "自动评审回执" }).first();
  if (await card.count()) await card.click();
  await page.waitForSelector(".chat-scroll .msg.assistant", { timeout: 8000 });
  await sleep(700);

  const shape = await page.evaluate(() => {
    const msgs = [...document.querySelectorAll(".chat-scroll .msg.assistant")];
    return msgs.map((m) => {
      const body = m.querySelector(".body");
      const fd = m.querySelector(".auto-receipt");
      const raw = fd?.querySelector(".rc-raw");
      return {
        visible: (body?.innerText ?? "").trim(),
        hasCard: Boolean(fd),
        stats: [...(fd?.querySelectorAll(".rc-stat .rc-n") ?? [])].map((n) => n.textContent?.trim() ?? ""),
        sub: fd?.querySelector(".rc-sub")?.textContent?.trim() ?? "",
        rows: fd?.querySelectorAll(".rc-row").length ?? 0,
        firstPath: fd?.querySelector(".rc-path")?.textContent ?? "",
        cardRaw: raw?.textContent?.trim() ?? "",
        rawHidden: raw ? Boolean(raw.hidden) : null,
        rawShown: (m.innerText ?? "").includes('"verdicts"'),
      };
    });
  });

  const prose = shape[0];
  check("人话小结那条：有回执卡", prose?.hasCard === true);
  check("默认收起原始回执", prose?.rawHidden === true, JSON.stringify(prose?.rawHidden));
  check("三个数字是计数", (prose?.stats ?? []).join("/") === "1/1/1", JSON.stringify(prose?.stats));
  check("副标题是总条数与已修数", prose?.sub === "3 条意见 · 1 条已修", prose?.sub);
  check("一行一条列细节", prose?.rows === 3, String(prose?.rows));
  check("第一行是文件路径", prose?.firstPath === "bridge/src/github.ts", prose?.firstPath);
  check("卡里是原始回执", (prose?.cardRaw ?? "").includes('"path": "bridge/src/github.ts"'));
  check("正文看得见小结", (prose?.visible ?? "").includes("第 9 轮 6 条意见全部核实"), prose?.visible?.slice(0, 40));
  check("正文不再摊出原始 JSON", !(prose?.visible ?? "").includes("verdicts"), prose?.visible?.slice(0, 60));
  check("小结里的提交说明还在", (prose?.visible ?? "").includes("提交 9d04a7cb 已推送"));

  const legacy = shape[1];
  check("老会话纯 JSON 那条：也折成卡", legacy?.hasCard === true);
  check("老会话纯 JSON 那条：一行一条", legacy?.rows === 1, String(legacy?.rows));
  check(
    "老会话纯 JSON 那条：没有可见的 JSON 正文",
    !(legacy?.visible ?? "").includes("verdicts"),
    legacy?.visible?.slice(0, 60),
  );
  // 隐藏元素不进 innerText，整条消息扫一遍才证明真的没摊出来
  check(
    "收起时整条消息里看不到回执原文",
    prose?.rawShown === false && legacy?.rawShown === false,
    `prose=${prose?.rawShown} legacy=${legacy?.rawShown}`,
  );

  const plain = shape[2];
  check("普通回答里的 JSON 示例不被折走", plain?.hasCard === false);
  check("普通回答照旧显示示例", (plain?.visible ?? "").includes('"theme":"dark"'), plain?.visible?.slice(0, 40));

  // 流式期间就藏：delta 逐段追加时不能把回执原文一点点摊出来（#778 第 15 轮第 1 条）。
  // 等这轮结束 `replace()` 重建，才换成那张折叠卡。
  sock?.send(
    JSON.stringify({
      type: "item.add",
      sessionId: SID,
      item: {
        id: "live1",
        kind: "assistant",
        thinking: "",
        model: "deepseek-v4.1-flash",
        ts: new Date().toISOString(),
        text: "",
      },
    }),
  );
  await sleep(200);
  for (const text of [
    "正在改 3 处。\n",
    "```json\n",
    '{"verdicts":[{"path":"a.ts","line":3,',
    '"verdict":"fixed"}]}',
  ]) {
    sock?.send(JSON.stringify({ type: "delta", sessionId: SID, id: "live1", field: "text", text }));
    await sleep(80);
  }
  await sleep(250);
  const live = await page.evaluate(() => {
    const m = [...document.querySelectorAll(".chat-scroll .msg.assistant")].find((n) => n.querySelector(".stream"));
    return m ? (m.querySelector(".stream")?.textContent ?? "") : "no stream";
  });
  check("流式中：小结已经看得见", live.includes("正在改 3 处"), live.slice(-60));
  check("流式中：回执原文还没摊出来", !live.includes("verdicts"), live.slice(-60));

  // 留一张卡的近景，人眼复核用
  await page
    .locator(".chat-scroll .msg.assistant .auto-receipt")
    .first()
    .screenshot({ path: path.join(OUT, "card.png") });

  // 点 JSON 按钮：原文出来，数字不变
  const firstCard = page.locator(".chat-scroll .msg.assistant .auto-receipt").first();
  await firstCard.locator(".rc-json").click();
  await sleep(200);
  const expanded = await firstCard.evaluate((fd) => ({
    rawOpen: fd.querySelector(".rc-raw")?.hidden === false,
    raw: fd.querySelector(".rc-raw")?.textContent?.includes('"verdicts"') ?? false,
    stats: [...fd.querySelectorAll(".rc-n")].map((n) => n.textContent?.trim()),
  }));
  check("点 JSON 能看到回执原文", expanded.rawOpen === true && expanded.raw === true, JSON.stringify(expanded));
  check("展开原文后数字不变", (expanded.stats ?? []).join("/") === "1/1/1", JSON.stringify(expanded.stats));

  // 点一行展开理由：收起时单行省略，展开后换行
  const firstRow = firstCard.locator(".rc-row").first();
  const before = await firstRow.evaluate((r) => ({
    expanded: r.getAttribute("aria-expanded"),
    wrap: getComputedStyle(r.querySelector(".rc-why")).whiteSpace,
  }));
  await firstRow.click();
  await sleep(420);
  const after = await firstRow.evaluate((r) => ({
    expanded: r.getAttribute("aria-expanded"),
    wrap: getComputedStyle(r.querySelector(".rc-why")).whiteSpace,
    open: r.classList.contains("open"),
  }));
  check("行收起时理由不换行", before.expanded === "false" && before.wrap === "nowrap", JSON.stringify(before));
  check(
    "点行展开理由",
    after.expanded === "true" && after.open === true && after.wrap === "normal",
    JSON.stringify(after),
  );

  // 拖选 `path:line` 复制时 mouseup 也会派发 click：不能顺手把行收了（#786 第 3 轮第 1 条）
  const secondRow = firstCard.locator(".rc-row").nth(1);
  const pb = await secondRow.locator(".rc-path").boundingBox();
  if (pb) {
    await page.mouse.move(pb.x + 2, pb.y + pb.height / 2);
    await page.mouse.down();
    await page.mouse.move(pb.x + pb.width - 2, pb.y + pb.height / 2, { steps: 6 });
    await page.mouse.up();
    await sleep(120);
  }
  const dragged = await secondRow.evaluate((r) => ({
    expanded: r.getAttribute("aria-expanded"),
    sel: (window.getSelection()?.toString() ?? "").length,
  }));
  check("拖选行内文字不会把行收/展开", dragged.expanded === "false" && dragged.sel > 0, JSON.stringify(dragged));

  // 锚点在行外、落点在行内（先选正文再 Shift 点选）：同样不算点行（#786 第 4 轮）
  const para = firstCard.locator("xpath=..").locator(":scope > p").first();
  const pbox = await para.boundingBox();
  if (pbox && pb) {
    await page.mouse.move(pbox.x + 6, pbox.y + pbox.height / 2);
    await page.mouse.down();
    await page.mouse.move(pbox.x + Math.min(pbox.width - 6, 220), pbox.y + pbox.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.down("Shift");
    await page.mouse.click(pb.x + 6, pb.y + pb.height / 2);
    await page.keyboard.up("Shift");
    await sleep(120);
  }
  const crossSel = await secondRow.evaluate((r) => {
    const s = window.getSelection();
    const inside = (n) => Boolean(n && r.contains(n));
    return {
      expanded: r.getAttribute("aria-expanded"),
      anchorInside: inside(s?.anchorNode),
      focusInside: inside(s?.focusNode),
      len: s?.toString().length ?? 0,
    };
  });
  check(
    "锚点在行外时 Shift 点选也不展开行",
    crossSel.expanded === "false" && crossSel.anchorInside === false && crossSel.len > 0,
    JSON.stringify(crossSel),
  );

  // 双击选词复制 path：第一下 detail=1、选区还是空的，也不能把行 toggle 掉（#786 第 5 轮）
  const thirdRow = firstCard.locator(".rc-row").nth(2);
  const tb = await thirdRow.locator(".rc-path").boundingBox();
  // 取不到几何就等于没真点：不能靠上一步 Shift 选点留下的选区蒙过去
  check("双击用例拿到了行内 path 的几何", Boolean(tb && tb.width > 4), JSON.stringify(tb));
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  if (tb) await page.mouse.dblclick(tb.x + Math.min(tb.width / 2, 60), tb.y + tb.height / 2);
  await sleep(420);
  const dbl = await thirdRow.evaluate((r) => ({
    expanded: r.getAttribute("aria-expanded"),
    sel: (window.getSelection()?.toString() ?? "").length,
  }));
  check("双击选词不会把行收/展开", dbl.expanded === "false" && dbl.sel > 0, JSON.stringify(dbl));

  // 点完行立刻按回车：排队中的 toggle 必须作废，否则两次抵消、看上去「按了没反应」（#786 第 7 轮第 1 条）
  await thirdRow.click();
  await thirdRow.press("Enter");
  await sleep(420);
  const kb = await thirdRow.evaluate((r) => r.getAttribute("aria-expanded"));
  check("点后立刻回车只 toggle 一次", kb === "true", String(kb));

  // 小结那句话不能被 `.msg .body p` 的 margin 压掉（#786 评审第 1 条）：左右留白与上方间隙必须生效
  const note = await firstCard.evaluate((fd) => {
    const p = fd.querySelector(".rc-note");
    if (!p) return null;
    const cs = getComputedStyle(p);
    return { ml: cs.marginLeft, mr: cs.marginRight, mt: cs.marginTop };
  });
  check(
    "小结有左右留白与上方间隙（不被 .msg .body p 压掉）",
    note?.ml === "13px" && note?.mr === "13px" && note?.mt === "9px",
    JSON.stringify(note),
  );

  // 卡里不能再套一层 `.body`：`.msg.assistant .body` 会同时命中它，多出一层实线内框（#778 第 4 条）。
  const framed = await firstCard.evaluate((fd) => {
    const pre = fd.querySelector(".rc-raw");
    const cs = pre ? getComputedStyle(pre) : null;
    return {
      innerBody: Boolean(fd.querySelector(".body")),
      left: cs?.borderLeftWidth ?? "",
      top: cs?.borderTopWidth ?? "",
    };
  });
  check("卡里没有嵌套 .body", framed.innerBody === false, JSON.stringify(framed));
  check("回执原文只有上边一条分隔线", framed.left === "0px" && framed.top !== "0px", JSON.stringify(framed));

  // 字号 150% 下卡与正文不溢出、不被裁
  await page.evaluate(() => {
    const p = JSON.parse(localStorage.getItem("pi.prefs") ?? "{}");
    p.scale = 1.5;
    localStorage.setItem("pi.prefs", JSON.stringify(p));
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector(".chat-scroll .msg.assistant .auto-receipt", { timeout: 8000 });
  await sleep(600);
  const overflow = await page.evaluate(() => {
    const box = document.querySelector(".chat-scroll .msg.assistant .auto-receipt");
    if (!box) return "no card";
    const r = box.getBoundingClientRect();
    return r.right > innerWidth + 1 || r.left < -1 ? `${r.left.toFixed(0)}..${r.right.toFixed(0)} / ${innerWidth}` : "";
  });
  check("字号 150%：回执卡不出屏", overflow === "", String(overflow));
  // 深色下再留一张：三套主题共用 token，这里抽查最极端的深色底
  await page.evaluate(() => {
    const p = JSON.parse(localStorage.getItem("pi.prefs") ?? "{}");
    p.scale = 1;
    p.theme = "mac-dark";
    localStorage.setItem("pi.prefs", JSON.stringify(p));
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector(".chat-scroll .msg.assistant .auto-receipt", { timeout: 8000 });
  await sleep(400);
  await page
    .locator(".chat-scroll .msg.assistant .auto-receipt")
    .first()
    .screenshot({ path: path.join(OUT, "card-dark.png") });
  // 深色只是这张近景的存档：整页概览 chat.png 要浅色，把偏好恢复默认再截（#786 第 3 轮第 2 条）
  await page.evaluate(() => {
    const p = JSON.parse(localStorage.getItem("pi.prefs") ?? "{}");
    p.scale = 1;
    p.theme = "mac-light";
    localStorage.setItem("pi.prefs", JSON.stringify(p));
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector(".chat-scroll .msg.assistant .auto-receipt", { timeout: 8000 });
  await sleep(400);
  check("页面没有 JS 异常", errors.length === 0, errors.slice(0, 3).join(" | "));

  await page.screenshot({ path: path.join(OUT, "chat.png"), fullPage: false });
  console.log(`\n截图：${path.join(OUT, "chat.png")}`);
} finally {
  await browser?.close();
  server.close();
  wss.close();
}

if (bad) {
  console.log(`\n${bad} 项失败`);
  process.exitCode = 1;
} else {
  console.log("\n全部通过");
}
