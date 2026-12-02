/**
 * Probe: 会话里的「特殊格式」能一键复制，并且贴到别处还是那个样子（`docs/DECISIONS.md` D500）。
 *
 * 桩桥（照 `sel-ask-chip.mjs`）：一条带 powershell 围栏 + 表格的助手回复。量的是用户真会做的动作：
 *   - 代码块右上角那颗 ⧉ 平时隐着、鼠标移进去才出现，触屏设备常显；
 *   - 点它 → 剪贴板里两份载荷：`text/plain` 逐字符等于源码，`text/html` 带内联颜色与 `&nbsp;` 缩进、
 *     不含按钮（角标不许被自己拷进去）；
 *   - 表格角标 → TSV 能贴 Excel、HTML 贴 Word 还是表格；
 *   - 消息头主按钮仍是 markdown 原文，▾ 菜单里「复制为富文本」给的是有样式的正文，且不带
 *     「谁说的 · 几点 · 哪个模型」那行；
 *   - 非安全上下文（拿不到 `navigator.clipboard`）时降级仍然成功。
 *
 * 截图：`.scratch/rich-copy/shots/pasted.png` —— 把剪贴板里的 HTML 摊在白底页面上拍一张，
 * 「贴到别处长什么样」这件事只能看图确认。
 *
 * Run: npm --prefix web run build && node probes/rich-copy.mjs
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO, DIST, wsWrapper } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();
const { WebSocketServer } = await import(pathToFileURL(wsWrapper()).href);

const PORT = Number(process.env.PI_WEB_PORT ?? 7931);
const OUT = path.join(REPO, ".scratch/rich-copy");
const SHOTS = path.join(OUT, "shots");
const BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(SHOTS, { recursive: true });

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CODE = [
  "# 停用 node.exe 的阻止规则",
  "Get-NetFirewallRule -Direction Inbound -Action Block -Enabled True |",
  "  Where-Object { ($_ | Get-NetFirewallApplicationFilter).Program -match 'node' } |",
  "  Disable-NetFirewallRule",
  "",
  "# 确认：这条应该没有输出",
  "Get-NetFirewallRule -Direction Inbound -Action Block -Enabled True",
].join("\n");

const now = Date.now();
const ITEMS = [
  { id: "u0", kind: "user", images: [], ts: new Date(now - 120000).toISOString(), text: "怎么才能把这条命令直接拷走" },
  {
    id: "a0",
    kind: "assistant",
    thinking: "",
    model: "claude-opus-5.5-probe",
    ts: new Date(now - 100000).toISOString(),
    text: [
      "**请他用管理员 PowerShell 跑：**",
      "",
      "```powershell",
      CODE,
      "```",
      "",
      "跑完不用重启内网通，应该马上就通。**另外**这张表是规则：",
      "",
      "| 规则 | 方向 | 状态 |",
      "| --- | --- | --- |",
      "| pi-peer | Inbound | 被盖住 |",
      "| node | Inbound | 阻止 |",
    ].join("\n"),
  },
];

const mk = (id, name, extra) => ({
  id,
  name,
  cwd: path.join(REPO, ".scratch/probe-work"),
  file: null,
  owned: true,
  origin: "web",
  running: false,
  done: false,
  updatedAt: now,
  approvals: 0,
  asks: 0,
  locked: false,
  preview: "",
  ...extra,
});
const SESSIONS = [mk("s-1", "富文本复制")];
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
const manage = { pin: ["s-1"], order: [], archived: [] };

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
wss.on("connection", (ws) => {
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
          sessionId: "s-1",
          state: SESSIONS[0],
          items: ITEMS,
          approvals: [],
          asks: [],
          budget: null,
        }),
      );
    }
  });
  ws.send(JSON.stringify({ type: "hello", me: ME, sessions: SESSIONS, manage, trash: [], tunnel: TUNNEL }));
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

/** 读剪贴板两份载荷。 */
async function readClip(page) {
  return page.evaluate(async () => {
    // 复制真失败时剪贴板可能是空的：这里返回空载荷让断言给出 FAIL，而不是抛 TypeError 把整条探针打断。
    const items = await navigator.clipboard.read().catch(() => []);
    const first = items[0];
    if (!first) return { types: [], text: "", html: "" };
    const out = { types: first.types, text: "", html: "" };
    out.text = await (await first.getType("text/plain")).text();
    if (first.types.includes("text/html")) out.html = await (await first.getType("text/html")).text();
    return out;
  });
}

/** 桩桥 + 点开会话：每开一页都要走这一遍（触屏 / 降级页也一样）。 */
async function openChat(page) {
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector(".session-card", { timeout: 15000 });
  await page.locator(".session-card", { hasText: "富文本复制" }).first().click();
  await page.waitForSelector(".chat-scroll .msg.assistant pre", { timeout: 15000 });
  await sleep(300);
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 950 }, locale: "zh-CN" });
await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
const page = await ctx.newPage();
await openChat(page);

// --- 1. 角标在不在、平时隐着 ----------------------------------------------------------------
const chip = page.locator(".msg.assistant .md-code .md-copy").first();
check("代码块上有复制角标", (await chip.count()) === 1);
const idle = await chip.evaluate((el) => getComputedStyle(el).opacity);
check("平时隐着（opacity 0）", idle === "0", idle);
await page.locator(".msg.assistant .md-code pre").first().hover();
await sleep(320);
const hovered = Number(await chip.evaluate((el) => getComputedStyle(el).opacity));
check("鼠标移进去就出现", hovered > 0.95, String(hovered));

// --- 2. 点角标：两份载荷 --------------------------------------------------------------------
await chip.click();
await sleep(250);
const code = await readClip(page);
check(
  "剪贴板里 text/plain 与 text/html 都在",
  code.types.includes("text/plain") && code.types.includes("text/html"),
  code.types.join(","),
);
check("text/plain 逐字符等于源码", code.text.replace(/\r\n/g, "\n") === CODE, JSON.stringify(code.text.slice(0, 80)));
check("text/html 带 &nbsp; 缩进", code.html.includes("&nbsp;"));
check("text/html 带内联颜色", /color:\s*rgb\(/.test(code.html), code.html.slice(0, 200));
check("text/html 里没有按钮 / ⧉", !/<button/i.test(code.html) && !code.html.includes("⧉"));
check(
  "行数与源码一致",
  (code.html.match(/white-space:pre/g) ?? []).length === CODE.split("\n").length,
  String((code.html.match(/white-space:pre/g) ?? []).length),
);
const feedback = await chip.textContent();
check("角标给出复制成功的反馈", feedback === "✓", feedback);

// --- 3. 右键角标拿到围栏版（贴回聊天能重新上色） --------------------------------------------
await chip.click({ button: "right" });
await sleep(250);
const fence = await readClip(page);
const fenceText = fence.text.replace(/\r\n/g, "\n");
check(
  "右键给的是 markdown 围栏版",
  fenceText.startsWith("```powershell\n") && fenceText.trimEnd().endsWith("```"),
  JSON.stringify(fenceText.slice(0, 40)),
);

// --- 4. 表格角标 ----------------------------------------------------------------------------
const tableChip = page.locator(".msg.assistant .md-table-wrap .md-copy").first();
check("表格上也有复制角标", (await tableChip.count()) === 1);
check(
  "表格角标在横向滚动容器外面（宽表拖右也不丢）",
  (await page.locator(".msg.assistant .md-table .md-copy").count()) === 0,
);
await page.locator(".msg.assistant .md-table-wrap").first().hover();
await sleep(150);
await tableChip.click();
await sleep(250);
const table = await readClip(page);
const rows = table.text.split("\n");
check("TSV 三行（表头 + 两行）", rows.length === 3, table.text);
check(
  "每行三列（制表符分隔）",
  rows.every((r) => r.split("\t").length === 3),
  table.text,
);
check("表格 HTML 里有 th 与表头底色", /<th[^>]*background/.test(table.html), table.html.slice(0, 200));
check(
  "表格 HTML 的 td 数量 = 2 行 × 3 列",
  (table.html.match(/<td/g) ?? []).length === 6,
  String((table.html.match(/<td/g) ?? []).length),
);

// --- 5. 消息头：主按钮原文 / ▾ 富文本 -------------------------------------------------------
const main = page.locator(".msg.assistant .msg-copy-group .msg-copy").first();
await page.locator(".msg.assistant").first().hover();
await sleep(150);
await main.click();
await sleep(250);
const raw = await readClip(page);
check(
  "消息头主按钮还是 markdown 原文（含围栏）",
  raw.text.includes("```powershell") && raw.text.includes("| 规则 |"),
  JSON.stringify(raw.text.slice(0, 60)),
);

await page.locator(".msg.assistant").first().hover();
// 头部那行「模型 · 时间」由页面自己算，别在断言里写死某个时刻（写死了平时永远为真、凑巧跑到那分钟才红）。
const whoText = await page
  .locator(".msg.assistant .who")
  .first()
  .evaluate((el) => (el.textContent ?? "").trim());
const whoTime = whoText.split("·").pop()?.trim() ?? "";

await page.locator(".msg.assistant .msg-copy-more").first().click();
await sleep(200);
const focusedInMenu = await page.evaluate(() =>
  Boolean(document.querySelector(".msg-copy-menu")?.contains(document.activeElement)),
);
check("菜单一打开焦点就在里面（键盘可达）", focusedInMenu);
await page.keyboard.press("ArrowDown");
const focusMoved = await page.evaluate(() => document.activeElement?.classList.contains("msg-copy-item") ?? false);
check("方向键在菜单项之间走", focusMoved);
const items = page.locator(".msg-copy-menu .msg-copy-item");
check("▾ 菜单两项：原文 / 富文本", (await items.count()) === 2, String(await items.count()));
check(
  "菜单第一项是复制原文",
  (await items.nth(0).textContent())?.includes("原文"),
  String(await items.nth(0).textContent()),
);
await items.nth(1).click();
await sleep(300);
const rich = await readClip(page);
check("富文本里有加粗", rich.html.includes("<strong>"), rich.html.slice(0, 200));
check("富文本里有表格", rich.html.includes("<table"));
check("富文本里代码块还是代码块", /font-family:[^"]*monospace/.test(rich.html));
check(
  "富文本不含「谁说的 / 几点 / 哪个模型」那行",
  !rich.html.includes("claude-opus") && whoTime !== "" && !rich.html.includes(whoTime),
  `head=${whoText} | ${rich.html.slice(0, 120)}`,
);
check("富文本不含 ⧉ / 按钮", !rich.html.includes("⧉") && !/<button/i.test(rich.html));
await sleep(700);
check("菜单点完自己收起来", (await page.locator(".msg-copy-menu").count()) === 0);
// Esc 收起菜单后焦点要回到那颗 ▾，不是掉到 body 上。
await page.locator(".msg.assistant").first().hover();
await page.locator(".msg.assistant .msg-copy-more").first().click();
await sleep(150);
await page.keyboard.press("Escape");
await sleep(150);
const backToAnchor = await page.evaluate(() => document.activeElement?.classList.contains("msg-copy-more") ?? false);
check("Esc 关菜单后焦点回到 ▾", backToAnchor);
await page.setViewportSize({ width: 1200, height: 900 });
await page.locator(".msg.assistant .msg-copy-more").first().click();
await sleep(150);
await page.setViewportSize({ width: 1100, height: 800 });
await sleep(200);
check("窗口尺寸一变菜单就收（不留在旧坐标）", (await page.locator(".msg-copy-menu").count()) === 0);

// --- 6. 触屏设备：没有 hover，角标常显 -------------------------------------------------------
const touch = await browser.newContext({
  viewport: { width: 900, height: 800 },
  hasTouch: true,
  isMobile: true,
  locale: "zh-CN",
});
const touchPage = await touch.newPage();
await openChat(touchPage);
const touchOpacity = await touchPage
  .locator(".msg.assistant .md-code .md-copy")
  .first()
  .evaluate((el) => getComputedStyle(el).opacity);
check("触屏设备上角标常显", touchOpacity === "1", touchOpacity);

// --- 7. 非安全上下文降级 --------------------------------------------------------------------
const legacy = await ctx.newPage();
await legacy.addInitScript(() => {
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
});
await openChat(legacy);
await legacy.locator(".msg.assistant .md-code pre").first().hover();
await sleep(150);
await legacy.locator(".msg.assistant .md-code .md-copy").first().click();
await sleep(300);
const legacyState = await legacy.locator(".msg.assistant .md-code .md-copy").first().textContent();
check("拿不到 clipboard API 时仍然复制成功（execCommand 降级）", legacyState === "✓", String(legacyState));

// --- 8. 截图：把剪贴板里的 HTML 摊在白底页面上，看「贴到别处长什么样」 ------------------------
const preview = await ctx.newPage();
await preview.setViewportSize({ width: 900, height: 700 });
await preview.setContent(
  `<!doctype html><html><body style="margin:0;background:#fff;font-family:system-ui">
     <div id="doc" style="padding:24px;color:#111;max-width:820px">
       <p style="font:14px/1.6 system-ui;margin:0 0 12px">下面是从聊天里复制出来的内容，粘贴在白底文档里的样子：</p>
       ${code.html}
       ${table.html}
     </div></body></html>`,
);
await preview.locator("#doc").screenshot({ path: path.join(SHOTS, "pasted.png") });
check("截图落盘 pasted.png", fs.existsSync(path.join(SHOTS, "pasted.png")));
await page.screenshot({ path: path.join(SHOTS, "chat.png") });
await browser.close();
server.close();
console.log(bad === 0 ? `\n全部通过（截图在 ${path.relative(REPO, SHOTS)}）` : `\n${bad} 条失败`);
process.exit(bad === 0 ? 0 : 1);
