/**
 * 内网通「在文件选择器里点预览，预览画面没压在选择器之上」（用户 2026-12-05 反馈，附截图）。
 *
 * 症状：从「选择文件」浮层里某一行点「预览」，预览弹窗（`.modal.preview`）或表格浮窗（`.sd`）
 * 画在了选择器（`#picker`，z-index 60）**下面** —— 看得见选择器、看不见预览。
 *
 * 判据不看 z-index 数字（那只是实现），看**像素归属**：预览窗口中心那一点上，最顶上的元素必须
 * 属于预览自己；同时选择器还在下面（没被关掉）。
 *
 * 假 API + 真构建产物（和 `peer-compose-files.mjs` 一个套路），不用起 bridge：
 *   npm run build:web && node probes/peer-picker-preview.mjs
 * 全过退出 0；任何一项红退出 1。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const DIST = path.join(REPO, "web", "dist");
if (!fs.existsSync(path.join(DIST, "peer.html"))) {
  console.error(`没找到 ${path.join(DIST, "peer.html")}：先 npm run build:web`);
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
const BASE = `http://127.0.0.1:${server.address().port}`;

let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ME = "99999999-8888-4777-8666-555555555555";
const ZHANG = "aaaaaaaa-1111-4111-8111-111111111111";
const at = Date.now() - 60_000;
const base = (id, from, extra = {}) => ({
  id,
  at,
  from: { nodeId: from, nickname: from === ME ? "我" : "小张", hostname: "probe", port: 7865 },
  to: { kind: "node", id: from === ME ? ZHANG : ME },
  ...extra,
});
const PLAIN = "aaaaaaaa-0000-4000-8000-0000000000b3";
const messageEntries = [base(PLAIN, ZHANG, { kind: "text", text: "<p>在的</p>" })];
const thread = {
  nodeId: ZHANG,
  nickname: "小张",
  hostname: "小张-pc",
  port: 7865,
  last: messageEntries[0],
  count: 1,
  online: true,
  unread: 0,
};
const contact = {
  nodeId: ZHANG,
  nickname: "小张",
  hostname: "小张-pc",
  friend: true,
  favorite: false,
  incoming: false,
  outgoing: false,
  online: true,
  addr: "127.0.0.1",
  livePort: 7865,
  at,
};
const status = {
  ok: true,
  proto: 1,
  version: "0.1.0",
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
  config: { hidden: false, pauseFiles: false, dnd: false, inbox: "C:/inbox", manual: [] },
};

// 选择器里那两个文件：一个 txt（普通预览弹窗）、一个 xlsx（表格浮窗）。
const DIR = "C:\\probe";
const files = [
  { name: "说明.txt", path: `${DIR}\\说明.txt`, dir: false, size: 8200, mtime: at, mime: "text/plain" },
  {
    name: "台账.xlsx",
    path: `${DIR}\\台账.xlsx`,
    dir: false,
    size: 9600,
    mtime: at,
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
];
const TXT = "这是一份说明。\n第二行。\n";
/** 表格浮窗只要这两样：一张表的清单 + 一个可视窗口。 */
const sheetMeta = {
  name: "台账.xlsx",
  rows: 3,
  cols: 2,
  sheets: [{ name: "Sheet1", rows: 3, cols: 2, cells: 6, tier: "full", hidden: false }],
};
const sheetWindow = {
  sheet: "Sheet1",
  r0: 0,
  r1: 2,
  c0: 0,
  c1: 1,
  rows: [
    {
      r: 0,
      cells: [
        { r: 0, c: 0, k: "s", t: "项目" },
        { r: 0, c: 1, k: "s", t: "金额" },
      ],
    },
    {
      r: 1,
      cells: [
        { r: 1, c: 0, k: "s", t: "电费" },
        { r: 1, c: 1, k: "n", t: "128", v: 128 },
      ],
    },
    {
      r: 2,
      cells: [
        { r: 2, c: 0, k: "s", t: "水费" },
        { r: 2, c: 1, k: "n", t: "96", v: 96 },
      ],
    },
  ],
};

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1240, height: 820 } });
  const page = await ctx.newPage();
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (p === "/api/peer/fs/raw") return route.fulfill({ status: 200, contentType: "text/plain", body: TXT });
    let body;
    if (p === "/api/peer") body = { enabled: true, running: true, reason: "", status };
    else if (p === "/api/peer/threads") body = { threads: [thread] };
    else if (p === "/api/peer/contacts") body = { contacts: [contact] };
    else if (p === "/api/peer/messages") body = { entries: messageEntries };
    else if (p === "/api/peer/transfers") body = { transfers: [], free: 1e12 };
    else if (p === "/api/peer/ignored") body = { ignored: [] };
    else if (p === "/api/peer/fs")
      body = { path: DIR, parent: null, roots: [{ name: "C:", path: "C:\\" }], places: [], entries: files };
    else if (p === "/api/peer/sheet") body = { token: "probe-token", path: `${DIR}\\台账.xlsx` };
    else if (p === "/api/sheet/meta") body = sheetMeta;
    else if (p === "/api/sheet/window") body = sheetWindow;
    else body = { ok: true };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }).catch(() => {});
  });

  await page.goto(`${BASE}/peer.html`);
  await page.waitForSelector("#list [data-id]", { timeout: 15000 });
  await page.locator(`#list [data-id="${ZHANG}"]`).click();
  await page.waitForSelector(".compose .peer-rich", { timeout: 10000 });

  /** 打开选择器，等列表画出来。 */
  const openPicker = async () => {
    await page.locator('.bar2 [title="发文件"]').click();
    await page.waitForSelector("#files li button", { timeout: 5000 });
  };
  /** 在选择器里对某个文件点「预览」。 */
  const clickPreview = async (name) => {
    await page.locator("#files li", { hasText: name }).first().locator("button", { hasText: "预览" }).click();
  };
  /**
   * 同上，但直接派发 DOM click：表格浮窗（1180×772）盖住选择器时，真鼠标点不到选择器里那一行。
   * ⑥/⑦ 就是要「两层同时开着」这个状态，浮窗挪开与否与层带逻辑无关。
   */
  const dispatchPreview = async (name) => {
    await page.evaluate((n) => {
      const li = [...document.querySelectorAll("#files li")].find((el) => el.textContent.includes(n));
      const btn = [...li.querySelectorAll("button")].find((b) => b.textContent.includes("预览"));
      btn.click();
    }, name);
  };
  /**
   * 量一下「窗口中心那一点归谁」：返回最顶上那个元素离 `sel` 最近的是不是它自己，
   * 以及选择器还在不在。
   */
  const stack = (sel) =>
    page.evaluate((selector) => {
      const win = document.querySelector(selector);
      const picker = document.querySelector("#picker");
      if (!win) return { exists: false, pickerShown: !picker.hidden };
      const box = win.getBoundingClientRect();
      const x = Math.round(box.left + box.width / 2);
      const y = Math.round(box.top + box.height / 2);
      const top = document.elementFromPoint(x, y);
      return {
        exists: true,
        w: Math.round(box.width),
        h: Math.round(box.height),
        onTop: Boolean(top && win.contains(top)),
        topIsPicker: Boolean(top && picker.contains(top)),
        topTag: top ? `${top.tagName.toLowerCase()}.${top.className}` : "",
        pickerShown: !picker.hidden,
      };
    }, sel);

  // ---- ① 普通预览弹窗压在选择器之上 ----
  await openPicker();
  await clickPreview("说明.txt");
  await page.waitForSelector(".modal.preview", { timeout: 5000 });
  await sleep(250);
  const modal = await stack(".modal.preview");
  check("① 预览弹窗开出来了", modal.exists, JSON.stringify(modal));
  check("① 预览弹窗中心那一点归它自己（在选择器之上）", modal.onTop === true, JSON.stringify(modal));
  check("① 选择器没被关掉，还在下面", modal.pickerShown === true, JSON.stringify(modal));

  // ---- ② 预览里按 Esc：只关预览，选择器留着 ----
  await page.keyboard.press("Escape");
  await sleep(200);
  check("② Esc 关掉的是预览", (await page.locator(".modal.preview").count()) === 0);
  check("② 选择器还在", await page.evaluate(() => !document.querySelector("#picker").hidden));

  // ---- ③ 表格浮窗（xlsx）同样压在选择器之上 ----
  await clickPreview("台账.xlsx");
  await page.waitForSelector(".sd", { timeout: 10000 });
  await sleep(400);
  const sheet = await stack(".sd");
  check("③ 表格浮窗开出来了", sheet.exists, JSON.stringify(sheet));
  check("③ 表格浮窗中心那一点归它自己（在选择器之上）", sheet.onTop === true, JSON.stringify(sheet));
  check("③ 选择器还在下面", sheet.pickerShown === true, JSON.stringify(sheet));

  // ---- ④ 表格浮窗开着按 Esc：关的是浮窗，选择器留着 ----
  await page.keyboard.press("Escape");
  await sleep(250);
  check("④ Esc 关掉的是表格浮窗", (await page.locator(".sd").count()) === 0);
  check("④ 选择器还在", await page.evaluate(() => !document.querySelector("#picker").hidden));

  // ---- ⑤ 收尾：层带复原，选择器照旧能用 ----
  const band = await page.evaluate(() => ({
    layer: getComputedStyle(document.querySelector("#layer")).zIndex,
    picker: getComputedStyle(document.querySelector("#picker")).zIndex,
  }));
  check("⑤ `#layer` 回到选择器之下", Number(band.layer) < Number(band.picker), JSON.stringify(band));
  await page.locator("#files li", { hasText: "说明.txt" }).first().locator("button", { hasText: "选择" }).click();
  check("⑤ 选完之后「放进输入框」可点", await page.evaluate(() => !document.querySelector("#picker-send").disabled));

  // ---- ⑥ 两个预览同时开着：关掉浮窗，剩下的弹窗得还在选择器之上 ----
  // （PR #898 评审：浮窗的 `onClose` 里无条件 `drop()`，会把还开着的 `#layer` 一起落回 40。）
  await dispatchPreview("台账.xlsx");
  await page.waitForSelector(".sd", { timeout: 10000 });
  await sleep(300);
  await dispatchPreview("说明.txt");
  await page.waitForSelector(".modal.preview", { timeout: 5000 });
  await sleep(250);
  // 点浮窗自己的关闭按钮（不是 Esc：Esc 归 `#layer` 那层管）
  await page.locator(".sd .sd-close").first().click();
  await sleep(300);
  const afterSheet = await stack(".modal.preview");
  check("⑥ 浮窗关掉后，弹窗仍在选择器之上", afterSheet.exists && afterSheet.onTop === true, JSON.stringify(afterSheet));

  // ---- ⑦ 反方向：关掉 `#layer` 那层，剩下的浮窗得还在选择器之上 ----
  await dispatchPreview("台账.xlsx");
  await page.waitForSelector(".sd", { timeout: 10000 });
  await sleep(300);
  await dispatchPreview("说明.txt");
  await page.waitForSelector(".modal.preview", { timeout: 5000 });
  await sleep(250);
  await page.keyboard.press("Escape"); // 关的是弹窗（它在 `#layer` 里）
  await sleep(300);
  const afterLayer = await stack(".sd");
  check("⑦ 弹窗关掉后，浮窗仍在选择器之上", afterLayer.exists && afterLayer.onTop === true, JSON.stringify(afterLayer));
  await page.keyboard.press("Escape");
  await sleep(200);
  // 收尾：两个都关了，`#layer` 该落回 40
  const band2 = await page.evaluate(() => ({
    layer: getComputedStyle(document.querySelector("#layer")).zIndex,
    picker: getComputedStyle(document.querySelector("#picker")).zIndex,
    hi: Boolean(document.querySelector(".sd.hi")),
  }));
  check(
    "⑦ 两个都关掉后层带复原",
    Number(band2.layer) < Number(band2.picker) && band2.hi === false,
    JSON.stringify(band2),
  );
} finally {
  await browser.close();
  server.close();
}

if (bad) {
  console.log(`\n${bad} 项红`);
  process.exit(1);
}
console.log("\n全绿");
