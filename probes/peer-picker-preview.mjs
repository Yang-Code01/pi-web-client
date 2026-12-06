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
const CHAT_XLSX = "aaaaaaaa-0000-4000-8000-0000000000b4";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const messageEntries = [
  base(PLAIN, ZHANG, { kind: "text", text: "<p>在的</p>" }),
  // ⑨ 要用：聊天里对方发来的一张 xlsx（从卡片点预览 = 选择器**没开**时开的浮窗）。
  base(CHAT_XLSX, ZHANG, {
    kind: "file",
    file: { name: "台账.xlsx", size: 9600, mime: XLSX_MIME },
    at: at + 1000,
  }),
];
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
    mime: XLSX_MIME,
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
   * ⑥/⑦/⑧ 就是要「两层同时开着」这个状态，浮窗挪开与否与层带逻辑无关。
   *
   * 找不到那一行 / 那颗「预览」按钮时报一条 FAIL 而不是抛 TypeError —— 抛堆栈会让后面想验的
   * 层带状态无从判断（PR #898 评审）。
   */
  const dispatchPreview = async (name) => {
    const ok = await page.evaluate((n) => {
      const li = [...document.querySelectorAll("#files li")].find((el) => el.textContent.includes(n));
      const btn = li && [...li.querySelectorAll("button")].find((b) => b.textContent.includes("预览"));
      if (!btn) return false;
      btn.click();
      return true;
    }, name);
    check(`选择器里找得到「${name}」那一行的「预览」`, ok === true);
  };
  /** 同上，但直接派发 DOM click：⑨ 里那扇浮窗（46/47）盖住了输入区，真鼠标点不到「发文件」。 */
  const openPickerViaDom = async () => {
    const ok = await page.evaluate(() => {
      const btn = document.querySelector('.bar2 [title="发文件"]');
      if (!btn) return false;
      btn.click();
      return true;
    });
    check("找得到「发文件」按钮", ok === true);
    await page.waitForSelector("#files li button", { timeout: 5000 });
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
  // （两层同开时 Esc 先关最上面的浮窗——见 ⑧——所以这里用预览弹窗自己的关闭按钮关 `#layer`。）
  await dispatchPreview("台账.xlsx");
  await page.waitForSelector(".sd", { timeout: 10000 });
  await sleep(300);
  await dispatchPreview("说明.txt");
  await page.waitForSelector(".modal.preview", { timeout: 5000 });
  await sleep(250);
  // 浮窗（83）盖住弹窗（65）时真鼠标点不到弹窗的关闭按钮，直接派发 DOM click。
  // 顶栏里现在还有一颗「最大化」（用户 2026-12-06），关掉的是那一组里的最后一颗。
  await page.evaluate(() => document.querySelector(".modal.preview .modal-acts button:last-child")?.click());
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
  // ---- ⑧ 两层同开（浮窗 83 压在弹窗 65 之上）时按 Esc：关的是最上面那层（浮窗）----
  // （PR #898 评审：早先按 `#layer` 是否为空排顺序，按一下关掉的是被盖住的弹窗；而且弹窗自己
  //   捕获阶段的 `stopPropagation()` 会把这一下吃掉，浮窗的查找栏 / 单元格编辑的 Esc 也跟着失效。）
  await dispatchPreview("台账.xlsx");
  await page.waitForSelector(".sd", { timeout: 10000 });
  await sleep(300);
  await dispatchPreview("说明.txt");
  await page.waitForSelector(".modal.preview", { timeout: 5000 });
  await sleep(250);
  // 先验浮窗自己的 Esc：两层同开时开查找栏（Ctrl+F）再按 Esc，查找栏要收起来。
  // 焦点得放进浮窗里（`.sd-view` 是 `tabIndex=0` 的网格），浮窗的 keydown 挂在它自己根上。
  await page.locator(".sd .sd-view").first().focus();
  await page.keyboard.press("Control+f");
  await sleep(200);
  const findOpen = await page.evaluate(() => {
    const bar = document.querySelector(".sd .sd-find");
    return Boolean(bar && !bar.hidden);
  });
  check("⑧ 两层同开时 Ctrl+F 开出了浮窗的查找栏", findOpen === true);
  // 焦点得回到浮窗的查找框里再按 Esc：peer 自己那个「Ctrl+F 搜聊天记录」的 document 监听
  // （`openSearch()`）和浮窗的 Ctrl+F 同时命中，那一下之后焦点被聊天搜索框抢走（与本轮层带
  // 修复无关的既有行为），Esc 就落到聊天搜索框上而不是浮窗。
  await page.locator(".sd .sd-find-in").focus();
  await page.keyboard.press("Escape");
  await sleep(250);
  const findClosed = await page.evaluate(() => {
    const bar = document.querySelector(".sd .sd-find");
    return Boolean(bar && bar.hidden);
  });
  check("⑧ Esc 先收浮窗的查找栏（没被弹窗的捕获监听截断）", findClosed === true);
  // 查找栏已经收起来了，再按一下：现在才轮到关浮窗。
  await page.keyboard.press("Escape");
  await sleep(300);
  const afterEsc = await page.evaluate(() => ({
    sheet: document.querySelectorAll(".sd").length,
    modal: document.querySelectorAll(".modal.preview").length,
    pickerShown: !document.querySelector("#picker").hidden,
  }));
  check(
    "⑧ 再按一次 Esc 关的是最上面的浮窗，弹窗与选择器都还在",
    afterEsc.sheet === 0 && afterEsc.modal === 1 && afterEsc.pickerShown === true,
    JSON.stringify(afterEsc),
  );
  // 收尾：只剩弹窗，再按一下关它。
  await page.keyboard.press("Escape");
  await sleep(200);
  check("⑧ 最后一下 Esc 关的是弹窗", (await page.locator(".modal.preview").count()) === 0);

  // ---- ⑨ 选择器没开时从聊天卡片开的浮窗：之后点「发文件」，浮窗该压在选择器**下面** ----
  // （PR #898 第三轮评审：早先 `sync()` / `sheetOnTop()` 把「选择器开着」当成「浮窗该抬到 83」的
  //   唯一判据，而 `openPicker()` 只改 `picker.hidden` 不调 `sync()`：浮窗实际还在 46/47、看得见的
  //   是选择器，Esc 却先关掉那扇看不见的浮窗；在选择器里再点别的「预览」还会给它补上 `.hi`。）
  await page.keyboard.press("Escape");
  await sleep(200);
  check("⑨ 先把选择器关掉", await page.evaluate(() => document.querySelector("#picker").hidden));
  // 聊天里那张 xlsx 卡片：点卡片本身就是预览（`fileCard()` 的 click → `previewEntry`）。
  await page.locator(`.fcard`).first().click();
  await page.waitForSelector(".sd", { timeout: 10000 });
  await sleep(400);
  const chatSheet = await page.evaluate(() => ({
    sheet: document.querySelectorAll(".sd").length,
    hi: Boolean(document.querySelector(".sd.hi")),
    pickerShown: !document.querySelector("#picker").hidden,
  }));
  check(
    "⑨ 从聊天卡片开出了浮窗，选择器没开、没抬层",
    chatSheet.sheet === 1 && chatSheet.hi === false && chatSheet.pickerShown === false,
    JSON.stringify(chatSheet),
  );
  await openPickerViaDom();
  await sleep(300);
  const under = await stack(".sd");
  check("⑨ 选择器开了之后，浮窗压在选择器下面", under.exists && under.onTop === false, JSON.stringify(under));
  check("⑨ 选择器在上面", under.topIsPicker === true, JSON.stringify(under));
  await page.keyboard.press("Escape");
  await sleep(250);
  const afterPickerEsc = await page.evaluate(() => ({
    sheet: document.querySelectorAll(".sd").length,
    pickerShown: !document.querySelector("#picker").hidden,
  }));
  check(
    "⑨ Esc 关的是看得见的选择器，浮窗还在",
    afterPickerEsc.sheet === 1 && afterPickerEsc.pickerShown === false,
    JSON.stringify(afterPickerEsc),
  );
  await openPickerViaDom();
  await dispatchPreview("说明.txt");
  await page.waitForSelector(".modal.preview", { timeout: 5000 });
  await sleep(250);
  const stray = await page.evaluate(() => ({
    hi: Boolean(document.querySelector(".sd.hi")),
    sheet: document.querySelectorAll(".sd").length,
  }));
  check(
    "⑨ 选择器里点别的预览，不会把那扇不相干的浮窗抬上来",
    stray.hi === false && stray.sheet === 1,
    JSON.stringify(stray),
  );
  const overStray = await stack(".modal.preview");
  check("⑨ 新开的预览压在选择器之上", overStray.exists && overStray.onTop === true, JSON.stringify(overStray));
  // 收尾
  await page.locator(".modal.preview .modal-acts button:last-child").first().click();
  await sleep(200);
  await page.keyboard.press("Escape");
  await sleep(200);
  await page.locator(".sd .sd-close").first().click();
  await sleep(250);
  check("⑨ 收尾：浮窗关掉、选择器关掉", await page.evaluate(() => document.querySelector("#picker").hidden));

  // ---- ⑩ 预览弹窗能拖、能最大化（用户 2026-12-06：「无法最大化，也无法拖动」）----
  await openPickerViaDom();
  await dispatchPreview("说明.txt");
  await page.waitForSelector(".modal.preview", { timeout: 5000 });
  // mac 主题的 `mac-window-in` 是 460ms 的 spring（translate + scale）：入场没完就量/拖，
  // 量到的是动画中间态，鼠标与窗口的位移对不上。等它跑完再动。
  await sleep(650);
  const maxBtn = page.locator(".modal.preview .modal-acts button").first();
  check("⑩ 顶栏有「最大化」按钮", (await maxBtn.getAttribute("aria-label")) === "最大化");

  const before = await page.evaluate(() => {
    const m = document.querySelector(".modal.preview");
    const r = m.getBoundingClientRect();
    const hr = m.querySelector("header").getBoundingClientRect();
    // 靠左那段拖，避开右上两颗按钮。
    return { x: r.x, y: r.y, w: r.width, h: r.height, hx: hr.x + 40, hy: hr.y + hr.height / 2 };
  });
  await page.mouse.move(before.hx, before.hy);
  await page.mouse.down();
  await page.mouse.move(before.hx + 80, before.hy + 60, { steps: 6 });
  await page.mouse.up();
  await sleep(200);
  const moved = await page.evaluate(() => {
    const r = document.querySelector(".modal.preview").getBoundingClientRect();
    return { x: r.x, y: r.y };
  });
  check(
    "⑩ 拖顶栏能挪窗",
    Math.abs(moved.x - before.x - 80) <= 2 && Math.abs(moved.y - before.y - 60) <= 2,
    `${before.x},${before.y} → ${moved.x},${moved.y}`,
  );

  await page.locator(".modal.preview .modal-acts button").first().click();
  await sleep(250);
  const maxed = await page.evaluate(() => {
    const m = document.querySelector(".modal.preview");
    const r = m.getBoundingClientRect();
    return { max: m.classList.contains("max"), x: r.x, y: r.y, w: r.width, h: r.height };
  });
  check("⑩ 点最大化后铺满视口", maxed.max && maxed.w > 1200 && maxed.h > 780, JSON.stringify(maxed));
  check("⑩ 最大化后按钮叫「还原」", (await maxBtn.getAttribute("aria-label")) === "还原");
  await page.locator(".modal.preview .modal-acts button").first().click();
  await sleep(250);
  const back = await page.evaluate(() => {
    const m = document.querySelector(".modal.preview");
    const r = m.getBoundingClientRect();
    return { max: m.classList.contains("max"), w: r.width, h: r.height };
  });
  check(
    "⑩ 还原回原来的大小",
    !back.max && Math.abs(back.w - before.w) <= 1 && Math.abs(back.h - before.h) <= 1,
    JSON.stringify(back),
  );

  // 收尾：弹窗、选择器都关掉。
  await page.locator(".modal.preview .modal-acts button:last-child").click();
  await sleep(200);
  await page.keyboard.press("Escape");
  await sleep(200);
} finally {
  await browser.close();
  server.close();
}

if (bad) {
  console.log(`\n${bad} 项红`);
  process.exit(1);
}
console.log("\n全绿");
