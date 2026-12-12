/**
 * Probe: 文件搜索面板（D321）在真浏览器里走一遍 —— 顶栏入口 → 建索引 → 输入 → 出结果 →
 * 点一行引用到输入框 → Ctrl+Enter 在预览里打开。
 *
 * 起一份隔离 bridge，索引范围只指到这个探针自己的临时目录（`PI_WEB_FILEINDEX_ROOTS`），
 * 不碰真机上的其它盘，也不会去读 ~/.pi/agent 的会话。
 *
 * Run: node probes/filesearch.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { execSync, spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const PORT = Number(process.env.PI_WEB_PORT ?? 7882);
const ROOT = path.join(REPO, ".scratch/filesearch-ui");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const SESSIONS = path.join(AGENT, "sessions");
const WORK = path.join(ROOT, "work");
const OUT = path.join(ROOT, "shots");
const BASE = `http://127.0.0.1:${PORT}`;
const SID = "zz-filesearch";

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, SESSIONS, WORK, OUT]) fs.mkdirSync(d, { recursive: true });

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const assert = (cond, msg) => {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
    throw new Error(msg);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    message: { role: "user", content: [{ type: "text", text: "文件搜索验证" }] },
  },
  { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name: "文件搜索" },
];
fs.writeFileSync(path.join(dir, `${SID}.jsonl`), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);

// 被索引的内容：三条要能被 "report" 命中，一条在 node_modules 里不许命中。
fs.mkdirSync(path.join(WORK, "docs", "guide"), { recursive: true });
// 一个目录（2c 段验「目录行 = 打开目录」）：名字不命中 report，不干扰第 2 段。
fs.mkdirSync(path.join(WORK, "docs", "subfolder"), { recursive: true });
fs.mkdirSync(path.join(WORK, "node_modules", "pkg"), { recursive: true });
fs.writeFileSync(path.join(WORK, "quarterly-report.md"), `# 季报\n\n${"a".repeat(400)}`, "utf8");
fs.writeFileSync(path.join(WORK, "docs", "guide", "install-report.txt"), "b".repeat(80), "utf8");
fs.writeFileSync(path.join(WORK, "notes.txt"), "c", "utf8");
fs.writeFileSync(path.join(WORK, "node_modules", "pkg", "hidden-report.js"), "d", "utf8");

// 上一轮崩在端口上的 bridge 会拖住旧 dist，先清掉。
function killPort(port) {
  try {
    const pids = new Set();
    const out = execSync("netstat -ano", { encoding: "utf8" });
    for (const line of out.split(/\r?\n/)) {
      const m = line.trim().match(/^TCP\s+\S+:(\d+)\s+(\S+)\s+\S+\s+(\d+)$/);
      if (m && Number(m[1]) === port && /:0$/.test(m[2])) pids.add(Number(m[3]));
    }
    for (const pid of pids) {
      try {
        execSync(`taskkill /PID ${pid} /F`, { stdio: "ignore" });
      } catch {
        /* 已经没了 */
      }
    }
    if (pids.size) console.log(`cleared stale bridge on :${port} (pid ${[...pids].join(",")})`);
  } catch {
    /* netstat 不可用就算了 */
  }
}
killPort(PORT);

const bridge = spawn(process.execPath, ["bridge/dist/index.js"], {
  cwd: REPO,
  env: {
    ...process.env,
    PI_WEB_PORT: String(PORT),
    PI_WEB_STATE: STATE,
    PI_WEB_TUNNEL: "0",
    PI_AGENT_DIR: AGENT,
    PI_WEB_FILEINDEX_ROOTS: WORK,
    // D395：临时状态目录默认不扫盘（测试 / 探针 / 第二实例几百份会一起扫满盘）。
    // 这个探针就是要验索引，必须把它打开，否则面板永远停在「未建索引」。
    PI_WEB_FILEINDEX: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const bridgeOut = [];
bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));

async function until(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* 还没好 */
    }
    await sleep(150);
  }
  console.error(bridgeOut.join("").slice(-3000));
  assert(false, `timeout waiting for ${label}`);
}

let browser = null;
try {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 20000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 20000, "bridge up");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  const page = await context.newPage();
  page.on("pageerror", (e) => log("page error:", e.message));
  await page.goto(BASE, { waitUntil: "networkidle" });

  await until(async () => (await page.locator(".session-card").count()) >= 1, 15000, "one card");
  await page.locator(".session-card").first().click();

  // ---- 0. Everything 默认画在顶栏（D332，2026-11-19 与文件管理器对调）：不用先去设置里点亮
  const fsearchBtn = page.locator('.topbar .icon-btn[data-act="filesearch"]');
  await until(async () => fsearchBtn.isVisible(), 8000, "Everything 默认出现在顶栏");
  assert(
    (await page.locator('.topbar .icon-btn[data-act="files"]').isVisible()) === false,
    "文件管理器应默认不画在顶栏（D332）",
  );
  log("0 文件管理器默认不画、Everything 默认就在顶栏");

  // ---- 1. 顶栏入口 → 面板打开，索引就绪
  const btn = fsearchBtn;
  await until(async () => (await btn.count()) > 0, 10000, "顶部「Everything」按钮");
  await btn.first().click();
  await page.locator(".fse-back .fse-console").waitFor({ timeout: 10000 });
  await page.locator('.fse-back .sys-badge[data-state="ready"]').waitFor({ timeout: 30000 });
  await until(async () => (await page.locator(".fse-body .fse-row").count()) >= 3, 15000, "打开即列出");
  const count = await page.locator(".fse-back .sys-foot__meta").textContent();
  log("1 面板打开，状态行：", count.trim());
  await page.screenshot({ path: path.join(OUT, "1-open.png"), animations: "disabled" });

  // ---- 2. 输入 → 结果出现，且 node_modules 里的不出现
  await page.locator(".fse-input").fill("report");
  // 等「高亮」而不是等「行数」：打开面板时已经按修改时间列过一遍，行数早就够了。
  await until(async () => (await page.locator(".fse-row mark.fse-hit").count()) >= 1, 15000, "高亮出现");
  await until(async () => (await page.locator(".fse-body .fse-row").count()) === 2, 15000, "两行结果");
  // 读 `.fse-label`（纯名字）：`.fse-name` 里现在还有图标与类型徽章。
  const names = await page.$$eval(".fse-row .fse-label", (els) => els.map((e) => e.textContent.trim()));
  assert(names.includes("quarterly-report.md"), `应命中 quarterly-report.md（实际 ${names.join(",")}）`);
  assert(names.includes("install-report.txt"), `子串段应补上 install-report.txt（实际 ${names.join(",")}）`);
  assert(!names.some((n) => n.includes("hidden-report")), "node_modules 里的不该出现");
  assert((await page.locator(".fse-row mark.fse-hit").count()) >= 1, "命中片段应有高亮");
  const foot = await page.locator(".fse-back .sys-foot__meta").textContent();
  assert(/ms/.test(foot), `页脚应报耗时（${foot.trim()}）`);
  log("2 结果：", names.join(", "), "|", foot.trim());
  await page.screenshot({ path: path.join(OUT, "2-results.png"), animations: "disabled" });

  // ---- 2b. 行尾三颗动作（D321）：引用 / 打开 / 位置 —— 与文件弹层的 `.fc-acts` 同一套
  const actLabels = await page.$$eval(".fse-row .fse-acts .fse-act", (els) => els.map((e) => e.textContent.trim()));
  assert(actLabels.length === 2 * 3, `两行应有 6 颗按钮（实际 ${actLabels.length}）`);
  for (const want of ["引用", "打开", "位置"]) {
    assert(actLabels.includes(want), `缺「${want}」：${actLabels.join(",")}`);
  }
  // 「位置」不关面板：只验 title 写清了目标，不去点（点了会真的弹出资源管理器窗口）。
  const revealTitle = await page.locator(".fse-row .fse-acts .fse-act").last().getAttribute("title");
  assert(revealTitle && revealTitle.includes("文件管理器"), `「位置」的 title 没写清去哪（${revealTitle}）`);
  // 文件行的类型徽章 = 后缀大写（名称列被截断也看得见）。
  const kinds = await page.$$eval(".fse-row .fse-kind", (els) => els.map((e) => e.textContent.trim()));
  for (const want of ["MD", "TXT"]) assert(kinds.includes(want), `缺后缀徽章 ${want}：${kinds.join(",")}`);
  // 行尾动作不许压到「修改时间」列（用户 2026-11-19 报的重叠）：按钮左沿不能跨过时间列右沿。
  const overlap = await page.$$eval(".fse-row", (rows) =>
    rows.map((row) => {
      const time = row.querySelector(".fse-c4").getBoundingClientRect();
      const acts = row.querySelector(".fse-acts").getBoundingClientRect();
      return acts.left < time.right - 0.5;
    }),
  );
  assert(
    !overlap.some(Boolean),
    `行尾动作压到了修改时间（重叠行：${overlap
      .map((v, i) => (v ? i : -1))
      .filter((i) => i >= 0)
      .join(",")}）`,
  );
  log("2b 行尾动作：", [...new Set(actLabels)].join(" / "), "| 徽章", kinds.join(","));

  // ---- 2c. 目录行：引用 / 打开目录（应用内文件管理器） / 位置（本机系统文件管理器）
  await page.locator(".fse-input").fill("subfolder");
  await until(async () => (await page.locator(".fse-body .fse-row").count()) === 1, 15000, "一个目录结果");
  const dirActs = await page.$$eval(".fse-row .fse-acts .fse-act", (els) => els.map((e) => e.textContent.trim()));
  assert(dirActs.join("/") === "引用/打开目录/位置", `目录行应是 引用/打开目录/位置（实际 ${dirActs.join("/")}）`);
  const dirRevealTitle = await page.locator(".fse-row .fse-acts .fse-act").last().getAttribute("title");
  assert(
    dirRevealTitle && dirRevealTitle.includes("文件管理器"),
    `目录「位置」的 title 没写清去哪（${dirRevealTitle}）`,
  );
  // 目录行三颗按钮也不许压到「修改时间」列。
  const dirOverlap = await page.$$eval(".fse-row", (rows) =>
    rows.map((row) => {
      const time = row.querySelector(".fse-c4").getBoundingClientRect();
      const acts = row.querySelector(".fse-acts").getBoundingClientRect();
      return acts.left < time.right - 0.5;
    }),
  );
  assert(!dirOverlap.some(Boolean), "目录行尾动作压到了修改时间");
  // 类型徽章：目录写「文件夹」，文件写后缀（用户 2026-11-19 分不清一坨名字是文件夹还是文件）。
  const dirKind = await page.locator(".fse-row .fse-kind").textContent();
  assert(dirKind.trim() === "文件夹", `目录的类型徽章应是「文件夹」（实际「${dirKind.trim()}」）`);
  log("2c 目录行动作：", dirActs.join(" / "), "| 徽章", dirKind.trim());

  // ---- 2d. 弹层变窄（@container ≤620px）：只剩名称 / 行尾动作两列，两列也不许压在一起
  await page.setViewportSize({ width: 600, height: 900 });
  await sleep(400);
  const narrow = await page.$$eval(".fse-row", (els) =>
    els.map((row) => {
      const name = row.querySelector(".fse-c1").getBoundingClientRect();
      const acts = row.querySelector(".fse-acts").getBoundingClientRect();
      return { overlap: acts.left < name.right - 0.5, badge: !!row.querySelector(".fse-kind") };
    }),
  );
  const hiddenCols = await page.locator(".fse-row .fse-c2").first().isVisible();
  assert(narrow.length > 0, "窄版应该还有行");
  assert(!hiddenCols, "窄版应藏掉「位置」列");
  assert(!narrow.some((r) => r.overlap), "窄版名称与行尾动作重叠了");
  assert(
    narrow.every((r) => r.badge),
    "窄版类型徽章应该还在",
  );
  // 窄版藏掉的是列表里的两列，表头不能跟着藏 —— 藏了之后「大小 / 修改时间」再也点不到，
  // 而默认排序就是修改时间（评审提的回归）。窄版表头是一条三颗按钮的排序条。
  const narrowHeads = await page
    .locator(".fse-headrow .fse-hbtn")
    .evaluateAll((els) => els.filter((e) => e.offsetParent !== null).length);
  assert(narrowHeads === 3, `窄版表头应仍有三颗排序按钮（实际 ${narrowHeads}）`);
  await page.screenshot({ path: path.join(OUT, "2d-narrow.png"), animations: "disabled" });
  log("2d 窄版：名称与行尾动作不重叠，徽章仍在");
  await page.setViewportSize({ width: 1280, height: 860 });
  await sleep(300);

  // ---- 2e. 表头排序（#777）：三列常驻 ⇅、位置列不是按钮、点一下换序、同列再点反向
  await page.locator(".fse-clear").click();
  await until(async () => (await page.locator(".fse-body .fse-row").count()) >= 4, 15000, "空查询列表");
  const headInfo = await page.$$eval(".fse-headrow [role='columnheader']", (cells) =>
    cells.map((cell) => {
      const b = cell.querySelector(".fse-hbtn");
      return {
        sort: b?.getAttribute("data-sort") ?? null,
        label: (cell.querySelector(".fse-hbtn__label") ?? cell).textContent.trim(),
        icon: cell.querySelector(".fse-sort-ic")?.textContent.trim() ?? "",
        // aria-sort 只在 role="columnheader" 上有效，挂在 button 上读屏器不理。
        aria: cell.getAttribute("aria-sort"),
      };
    }),
  );
  const sortable = headInfo.filter((h) => h.sort);
  assert(sortable.length === 3, `表头应有三颗排序按钮（实际 ${sortable.length}）`);
  assert(
    sortable.map((h) => h.sort).join(",") === "name,size,mtime",
    `三列顺序不对：${sortable.map((h) => h.sort).join(",")}`,
  );
  assert(
    sortable.every((h) => h.icon),
    `没选中的列也应常驻 ⇅（实际 ${JSON.stringify(sortable)}）`,
  );
  assert(
    headInfo.some((h) => !h.sort && h.label === "位置"),
    "位置列应仍是纯文字",
  );
  assert(
    (await page.locator('.fse-headrow .fse-hbtn[data-sort="pos"]').count()) === 0,
    "位置列不该是按钮（没有 path 索引）",
  );
  // 从没选过时 = 修改时间 ↓（最新改动的在上）
  assert(
    sortable.find((h) => h.sort === "mtime").aria === "descending",
    `默认应按修改时间倒序（实际 ${JSON.stringify(sortable)}）`,
  );
  const cellAria = (col) =>
    page.locator(`.fse-headrow [role='columnheader']:has(button[data-sort="${col}"])`).getAttribute("aria-sort");
  const firstRowName = async () => (await page.locator(".fse-body .fse-row .fse-label").first().textContent()).trim();
  const lastRowName = async () => (await page.locator(".fse-body .fse-row .fse-label").last().textContent()).trim();
  await page.locator('.fse-hbtn[data-sort="size"]').click();
  await until(async () => (await firstRowName()) === "quarterly-report.md", 15000, "大小倒序首行");
  assert((await cellAria("size")) === "descending", "点一下「大小」应是 descending");
  await page.locator('.fse-hbtn[data-sort="size"]').click();
  await until(async () => (await lastRowName()) === "quarterly-report.md", 15000, "大小升序末行");
  assert((await cellAria("size")) === "ascending", "再点一下应反转成 ascending");
  assert((await cellAria("mtime")) === null, "没选中的列不该带 aria-sort");
  // 目录的体积不采集：显示「—」而不是 0 B
  const dirSizeText = await page.locator(".fse-row", { hasText: "subfolder" }).first().locator(".fse-c3").textContent();
  assert(dirSizeText.trim() === "—", `目录的体积应显示「—」（实际「${dirSizeText.trim()}」）`);
  await page.screenshot({ path: path.join(OUT, "2e-sort.png"), animations: "disabled" });
  log("2e 表头排序 ok：常驻 ⇅、大小 ↓ / ↑、位置列不可点、目录体积「—」");

  // ---- 2f. 检索中（D579）：发查询到回包之间有一段自己的状态，而不是「旧结果 / 没找到」。
  //
  // 怎么造出一个可观测的「检索中」窗口：本机的索引查询是微秒级的，真实界面上根本看不到。
  // 所以包一层 WebSocket.prototype.send，把 filesearch.query 帧延后发出（只延这一种帧，
  // 其余照旧）—— 前端已经画了「检索中」，回包晚到，这段窗口就是确定可复现的。
  // 不为测试给产品代码或 bridge 加开关。
  const setFseDelay = (ms) =>
    page.evaluate((v) => {
      const w = window;
      if (!w.__fseOrigSend) {
        w.__fseOrigSend = WebSocket.prototype.send;
        w.__fseDelayMs = 0;
        WebSocket.prototype.send = function (data) {
          const delay = w.__fseDelayMs;
          if (delay > 0 && typeof data === "string" && data.includes('"filesearch.query"')) {
            const self = this;
            setTimeout(() => w.__fseOrigSend.call(self, data), delay);
            return;
          }
          return w.__fseOrigSend.call(this, data);
        };
      }
      w.__fseDelayMs = v;
    }, ms);
  const clearFseDelay = () =>
    page.evaluate(() => {
      if (window.__fseOrigSend) WebSocket.prototype.send = window.__fseOrigSend;
      delete window.__fseOrigSend;
    });
  const badgeText = async () => (await page.locator(".fse-back .sys-badges .sys-badge").first().textContent()).trim();
  const footText = async () => (await page.locator(".fse-back .sys-foot__meta").textContent()).trim();
  // 表头下那条细进度条：检索期必须真的在（不是只把文案换掉就算完）。
  const barShown = async () => (await page.locator(".fse-bar").isVisible()) === true;

  // A. 普通查询：延后 1200ms 回包（防抖 120ms，所以窗口约 1.3s）。
  await setFseDelay(1200);
  await page.locator(".fse-input").fill("report");
  await sleep(450);
  assert((await page.locator(".fse-body .fse-row").count()) === 0, "检索中不该留着上一个词的行冒充这次的结果");
  assert(await barShown(), "检索期表头下应出现细进度条");
  assert((await page.locator(".fse-spin").count()) >= 1, "检索期表体里应有 spinner");
  assert((await badgeText()) === "检索中…", `顶栏计数徐章应写「检索中…」（实际「${await badgeText()}」）`);
  assert((await footText()).includes("正在检索"), `页脚应写正在检索（实际「${await footText()}」）`);
  const emptyText = await page.locator(".fse-empty").innerText();
  assert(!emptyText.includes("没找到"), `检索中不得显示「没找到」（实际「${emptyText.replace(/\s+/g, " ")}」）`);
  await page.screenshot({ path: path.join(OUT, "2f-searching.png"), animations: "disabled" });
  log("2f-A 检索中 ok：旧行清空 + 细条 + spinner + 「检索中…」，没提前说「没找到」");

  // B. 回包一直不来（延后 4000ms > SLOW_MS 2000）：2 秒后换成「仍在检索」并说清缘由。
  await setFseDelay(4000);
  await page.locator(".fse-input").fill("install");
  await sleep(2700);
  assert((await badgeText()) === "仍在检索…", `2 秒后顶栏应换成「仍在检索…」（实际「${await badgeText()}」）`);
  assert((await footText()).includes("同步"), `兑底文案要说清桥被同步查询占住（实际「${await footText()}」）`);
  const slowText = await page.locator(".fse-empty").innerText();
  assert(slowText.includes("还在查"), `兑底时表体应写「还在查」（实际「${slowText.replace(/\s+/g, " ")}」）`);
  assert(!slowText.includes("没找到"), `兑底时不得说「没找到」（实际「${slowText.replace(/\s+/g, " ")}」）`);
  await page.screenshot({ path: path.join(OUT, "2f-slow.png"), animations: "disabled" });
  log("2f-B 慢查询兑底 ok：2 秒后「仍在检索…」+ 同步查询的缘由");

  // C. 回包到了：细条收掉、徐章换回计数、结果正常。
  await until(async () => (await page.locator(".fse-body .fse-row").count()) === 1, 15000, "install 结果");
  assert(!(await barShown()), "回包后细进度条应消失");
  assert(!((await badgeText()) === "检索中…"), `回包后顶栏不该还写着「检索中…」（实际「${await badgeText()}」）`);
  log("2f-C 回包后 ok：", await badgeText(), "|", await footText());

  await setFseDelay(0);
  await clearFseDelay();

  // ---- 3. 点一行 → 引用到输入框（路径进 composer）
  await page.locator(".fse-input").fill("quarterly");
  await until(
    async () => (await page.locator(".fse-row", { hasText: "quarterly-report.md" }).count()) === 1,
    15000,
    "quarterly 行",
  );
  await page.locator(".fse-row", { hasText: "quarterly-report.md" }).first().click();
  await sleep(400);
  const composer = await page.locator(".composer-input textarea").first().inputValue();
  assert(composer.includes("quarterly-report.md"), `点一行应引用路径（composer 现在是「${composer}」）`);
  assert((await page.locator(".fse-back").count()) === 0, "引用之后面板应关掉");
  log("3 引用 ok：", composer.trim());
  await page.screenshot({ path: path.join(OUT, "3-quoted.png"), animations: "disabled" });

  // ---- 4. 再开一次：上次填的搜索内容应被记住并自动搜出结果；Ctrl+Enter 在预览里打开
  const btn2 = fsearchBtn;
  await btn2.first().click();
  await page.locator(".fse-back .fse-console").waitFor({ timeout: 10000 });
  const remembered = await page.locator(".fse-input").inputValue();
  assert(remembered === "quarterly", `重开面板应记住上次搜索词 "quarterly"（实际「${remembered}」）`);
  await until(
    async () => (await page.locator(".fse-row", { hasText: "quarterly-report.md" }).count()) === 1,
    15000,
    "记忆词自动搜出结果",
  );
  await page.locator(".fse-input").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Control+Enter");
  // 预览是层叠在搜索面板之上的：面板关不关归 openPreview 管，这里只验 Ctrl+Enter 真把文件打开了。
  await until(async () => (await page.locator(".viewer, .image-view").count()) > 0, 10000, "预览层出现");
  const shownFile = await page.locator(".viewer").filter({ hasText: "quarterly-report" }).count();
  assert(shownFile > 0, `预览里应是 quarterly-report.md（实际找到了 ${shownFile} 个）`);
  await page.screenshot({ path: path.join(OUT, "4-preview.png"), animations: "disabled" });
  log("4 搜索词记忆 + Ctrl+Enter 预览 ok");

  // ---- 5. 刷新后仍记住搜索词；点清空后再开应为空；目录 → 打开目录：真进到那一层（应用内文件管理器）
  // 预览面板盖住顶栏，点了也没反应 —— 重新加载一次最稳（偏好与索引都在桥端）。
  await page.reload({ waitUntil: "networkidle" });
  await until(async () => (await page.locator(".session-card").count()) >= 1, 15000, "one card");
  await page.locator(".session-card").first().click();
  await until(async () => fsearchBtn.isVisible(), 8000, "顶栏 Everything");
  await fsearchBtn.first().click();
  await page.locator(".fse-back .fse-console").waitFor({ timeout: 10000 });
  const afterReload = await page.locator(".fse-input").inputValue();
  assert(afterReload === "quarterly", `刷新页面后也应记住搜索词 "quarterly"（实际「${afterReload}」）`);
  // 排序偏好也在 localStorage：上一步停在「大小 ↑」，刷新后应还是它（#777）。
  const keptSort = await page
    .locator('.fse-headrow [role="columnheader"]:has(button[data-sort="size"])')
    .getAttribute("aria-sort");
  assert(keptSort === "ascending", `刷新后应记住排序（大小 ↑，实际 ${keptSort}）`);
  await page.locator(".fse-clear").click();
  assert((await page.locator(".fse-input").inputValue()) === "", "点 × 应清空搜索词");
  await page.locator(".fse-input").fill("subfolder");
  await until(async () => (await page.locator(".fse-body .fse-row").count()) === 1, 15000, "目录结果");
  await page.locator(".fse-row .fse-act", { hasText: "打开目录" }).first().click();
  // app.ts 里的 openDir 是故意的：文件管理器压在搜索面板**之上**，搜索面板留着当「← / Esc 回退」。
  // 所以这里等项目录真的进到那一层，而不是等搜索面板消失（那条断言跟实现对不上，主检出上也跑不过）。
  await until(
    async () => (await page.locator(".viewer").filter({ hasText: "subfolder" }).count()) > 0,
    15000,
    "文件管理器落在 subfolder",
  );
  const shown = await page.locator(".viewer").first().innerText();
  assert(shown.includes("subfolder"), `文件管理器应落在 subfolder 这一层（实际：${shown.slice(0, 200)}）`);
  log("5 刷新记忆 + 目录 → 打开目录 ok");
  await page.screenshot({ path: path.join(OUT, "5-dir.png"), animations: "disabled" });
} catch (err) {
  console.error("FAIL:", err?.message ?? err);
  console.error(bridgeOut.join("").slice(-2000));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  bridge.kill();
  await sleep(200);
  if (process.exitCode) process.exit(process.exitCode);
  console.log("\nfilesearch probe: ok");
}
