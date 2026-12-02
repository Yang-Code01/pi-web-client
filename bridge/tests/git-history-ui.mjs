/**
 * D235: 分支 chip 已经从「只读历史」升级成「分支操作工作台」。
 *
 * 这个测试自己起一份 bridge（临时口令 / 临时 state / fake pi），再在临时 git 仓库里开一个会话，
 * 用真实浏览器点一遍：三 tab、全部动词、cherry-pick 常驻、交给 AI 两出口、对照分支输入检索、
 * 居中操作卡、红色确认、真实写操作后 chip 刷新、结构化失败卡、冲突态只放行中止 / 继续、
 * 公网 / 局域网可读写、窄屏单列。
 *
 * 先 `npm run build`（bridge/dist + web/dist 都是这里的输入），再：
 *   npm run test:githist:ui
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { REPO } from "../../tools/paths.mjs";
import { loadPlaywright } from "../../tools/playwright.mjs";
import { freePort } from "../../tools/free-port.mjs";

const { chromium } = await loadPlaywright();
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-gitops-ui-"));
const STATE = path.join(ROOT, "state");
const DIST = path.join(REPO, "bridge", "dist", "index.js");
const FAKE_PI = path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs");
const PORT = Number(process.env.GITOPS_UI_PORT ?? (await freePort()));
const BASE = `http://127.0.0.1:${PORT}`;
const PASS = "gitops-ui-pass";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "  ok   " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) throw new Error(`gitops-ui failed: ${name}${detail ? ` — ${detail}` : ""}`);
};
/**
 * 图解帧必须真的按 SVG 画出来。`opFrames()` 返回的字符串由 `branchsheet.ts` 里 `svgNode()`
 * 用 DOMParser 以 `image/svg+xml` 解析：`<svg>` 少了 `xmlns` 就落进**无命名空间**，于是
 * `<style>` 的文字被当正文画进卡片（满屏 `.n{fill:var(--accent)}`）、圆和线也不渲染。
 * 一把量一簇帧：命名空间、CSS 文本有没有漏成可见文字、形状有没有真占面积。
 */
const framesState = (page, sel, boxSel) =>
  page.evaluate(
    ([s, b]) => {
      const svgs = [...document.querySelectorAll(s)];
      return {
        total: svgs.length,
        badNs: svgs.filter((svg) => svg.namespaceURI !== "http://www.w3.org/2000/svg").length,
        leaked: /fill:var\(/.test(document.querySelector(b)?.innerText ?? ""),
        tiny: svgs.filter((svg) => {
          const shape = svg.querySelector("rect, circle");
          return !shape || Math.round(shape.getBoundingClientRect().width) <= 1;
        }).length,
      };
    },
    [sel, boxSel],
  );

/** 所有 git 调用固定身份与时间，免得依赖跑这台机器的 ~/.gitconfig。 */
const git = (cwd, ...args) =>
  execFileSync(
    "git",
    [
      "-C",
      cwd,
      "-c",
      "core.fsmonitor=false",
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { encoding: "utf8" },
  ).trim();

const put = (cwd, file, text) => {
  fs.writeFileSync(path.join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", `ui: ${file}`);
};

// 会话的 cwd 必须是真仓库：有 origin/main、两条以上提交、且 main 与 feat/x 改了同一个文件（后面造冲突）。
const bare = path.join(ROOT, "origin.git");
const dir = path.join(ROOT, "work");
execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare], { encoding: "utf8" });
execFileSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
git(dir, "remote", "add", "origin", bare);
put(dir, "a.txt", "one");
put(dir, "b.txt", "two");
git(dir, "push", "-q", "-u", "origin", "main");
git(dir, "remote", "set-head", "origin", "-a");
git(dir, "checkout", "-q", "-b", "feat/x");
put(dir, "a.txt", "from-feat");
git(dir, "checkout", "-q", "main");
put(dir, "a.txt", "from-main");
git(dir, "checkout", "-q", "feat/x");
check(
  "测试仓库干净且有远程对照",
  git(dir, "status", "--porcelain") === "" &&
    Boolean(git(dir, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/main")),
);
// 分支多的时候右栏要能滚动，不能被 flex 压扁（实测 122 个分支时行高从 24px 掉到 10px，文字只剩中间一条）。
for (let i = 0; i < 40; i += 1) git(dir, "branch", `bulk/${i}`);

fs.mkdirSync(STATE, { recursive: true });
const env = {
  ...process.env,
  PI_WEB_STATE: STATE,
  PI_WEB_WHATS_NEW: "0",
  PI_AGENT_DIR: path.join(ROOT, "agent"),
  PI_WEB_PORT: String(PORT),
  PI_WEB_HOST: "0.0.0.0", // D240: 让局域网非回环地址也能连回来，验「不再只认 127.0.0.1」。
  PI_WEB_TUNNEL: "0",
  PI_WEB_ROOT: path.join(REPO, "web", "dist"),
  PI_BIN: FAKE_PI,
};
execFileSync(process.execPath, [DIST, "--passphrase", PASS], { env, stdio: "ignore" });
const bridge = spawn(process.execPath, [DIST], { env, stdio: ["ignore", "pipe", "pipe"] });
let bridgeLog = "";
bridge.stdout.on("data", (chunk) => (bridgeLog += chunk.toString()));
bridge.stderr.on("data", (chunk) => (bridgeLog += chunk.toString()));
let browser;
let socket;

try {
  let healthy = false;
  for (let i = 0; i < 100; i += 1) {
    try {
      healthy = (await fetch(`${BASE}/healthz`)).ok;
      if (healthy) break;
    } catch {
      /* starting */
    }
    await sleep(200);
  }
  check("自建 bridge 起来了", healthy);

  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  check("登录成功", login.ok, `HTTP ${login.status}`);
  const [cookieName, cookieValue] = (login.headers.get("set-cookie") ?? "").split(";")[0].split("=");
  const cookie = `${cookieName}=${cookieValue}`;

  socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie } });
  const frames = [];
  socket.on("message", (chunk) => frames.push(JSON.parse(chunk.toString())));
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  socket.send(JSON.stringify({ type: "create", cwd: dir, name: "gitops-ui" }));
  let sessionId = null;
  for (let i = 0; i < 100 && !sessionId; i += 1) {
    sessionId = frames.find((f) => f.type === "session" && f.state?.id)?.state.id ?? null;
    if (!sessionId) await sleep(100);
  }
  check("临时仓库上的会话建好了", Boolean(sessionId));

  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookieName, value: cookieValue, domain: "127.0.0.1", path: "/" }]);
  const page = await context.newPage();
  await page.goto(`${BASE}/#/s/${sessionId}`);
  await page.waitForSelector(".app", { timeout: 20000 });
  await page.waitForSelector(".git-chip", { timeout: 20000 });
  check("状态行显示分支 chip", (await page.textContent(".git-chip .git-branch"))?.includes("feat/x") === true);

  await page.click(".git-chip");
  await page.waitForSelector(".branch-sheet.go-sheet", { timeout: 20000 });
  await page.waitForSelector(".go-tabs [data-tab]", { timeout: 20000 });
  await page.waitForSelector(".bc-row", { timeout: 20000 });
  check("弹窗标题是操作工作台", (await page.textContent(".branch-title"))?.includes("分支操作工作台") === true);
  check("三 tab", (await page.locator(".go-tabs [data-tab]").count()) === 3);
  for (const id of ["history", "diff", "manual"]) {
    check(`tab ${id} 存在`, (await page.locator(`.go-tabs [data-tab="${id}"]`).count()) === 1);
  }
  await page.waitForSelector(".go-branch-side [data-group]", { timeout: 20000 });
  const groups = await page.evaluate(() => {
    const heads = [...document.querySelectorAll(".go-branch-side [data-group]")];
    return {
      names: heads.map((n) => n.dataset.group),
      expanded: heads.map((n) => n.getAttribute("aria-expanded")),
      rows: document.querySelectorAll(".go-branch-side .go-branch-row").length,
    };
  });
  check("右栏两组都在（本地 + 远程）", groups.names.join() === "本地,远程");
  check("右栏两组首次全部折叠", groups.rows === 0 && groups.expanded.every((v) => v === "false"));
  await page.click('.go-branch-side [data-group="本地"]');
  await page.waitForSelector(".go-branch-side .go-branch-row", { timeout: 20000 });
  const rowBox = await page.evaluate(() => {
    const rows = [...document.querySelectorAll(".go-branch-side .go-branch-row")];
    const heights = rows.map((n) => Math.round(n.getBoundingClientRect().height));
    return { count: heights.length, min: Math.min(...heights), names: rows.slice(0, 4).map((n) => n.textContent) };
  });
  // 行里有 overflow:hidden，flex 的自动最小尺寸是 0；子项不认 flex:none 时会一起压成几像素，文字只剩中间一条。
  check(`右栏 ${rowBox.count} 个分支行没被 flex 压扁`, rowBox.count > 30 && rowBox.min >= 18);
  check(
    "右栏分支行文字完整",
    rowBox.names.every((t) => /^●? ?[\w./-]+$/.test(t)),
  );
  check(
    "展开只影响本地组",
    (await page.locator('.go-branch-side [data-group="远程"]').getAttribute("aria-expanded")) === "false",
  );
  check(
    "折叠状态记进 localStorage",
    /"本地":false/.test((await page.evaluate(() => localStorage.getItem("pi.goGroupsFolded"))) ?? ""),
  );
  await page.click('.go-branch-side [data-group="本地"]');
  await page.waitForSelector(".go-branch-side .go-branch-row", { state: "detached", timeout: 20000 });
  check("再点一次收起", (await page.locator(".go-branch-side .go-branch-row").count()) === 0);
  await page.click('.go-branch-side [data-group="本地"]');
  await page.waitForSelector(".go-branch-side .go-branch-row", { timeout: 20000 });
  check("stamp 不再谎称只读", /操作后会刷新/.test((await page.textContent(".branch-stamp")) ?? ""));
  check("↑↓ 计数还在", (await page.locator(".bc-pill").count()) === 2);
  check(
    "cherry-pick 常驻标题栏（m00401 反馈 1）",
    (await page.locator('.go-tool-row [data-op="cherry_pick"]').count()) === 1,
  );
  for (const id of ["revert", "tag", "switch", "merge"]) {
    check(`快捷入口 ${id}`, (await page.locator(`.go-tool-row [data-op="${id}"]`).count()) === 1);
  }

  // 全部动词：24 个一个不少，红色组也列得出来。
  await page.click(".go-tool-row [data-verbs='1']");
  await page.waitForSelector(".go-verbs-grid [data-op]");
  check("全部动词 · 24", (await page.locator(".go-verbs-grid [data-op]").count()) === 24);
  for (const id of ["cherry_pick", "revert", "tag", "stash", "rebase", "reset_hard", "restore", "abort", "continue"]) {
    check(`动词表里有 ${id}`, (await page.locator(`.go-verbs-grid [data-op="${id}"]`).count()) === 1);
  }
  check("红色动词分组可见", (await page.locator(".go-verbs-grid .go-verb.red").count()) === 8);
  await page.click(".go-verbs [data-cancel='1']");

  // 交给 AI：选分支 + 写要求 → 实时预览 → 只预填到当前会话，不自动发送。
  await page.click(".go-tool-row [data-ai='1']");
  await page.waitForSelector(".go-ai-card .go-textarea");
  check(
    "AI 入口分支改成可输入",
    (await page.locator(".go-ai-card .go-cmp-input").count()) === 1 &&
      (await page.locator(".go-ai-card select.go-select").count()) === 0,
  );
  check("AI 分支框默认当前分支", (await page.inputValue(".go-ai-card .go-cmp-input")) === "feat/x");
  const branchBox = await page.evaluate(() => {
    const input = document.querySelector(".go-ai-card .go-cmp-input");
    const body = document.querySelector(".go-ai-card .go-card-body");
    return input instanceof HTMLElement && body instanceof HTMLElement
      ? { input: Math.round(input.getBoundingClientRect().width), body: Math.round(body.getBoundingClientRect().width) }
      : null;
  });
  check("AI 分支框铺满整行", Boolean(branchBox) && branchBox.input > branchBox.body * 0.7, JSON.stringify(branchBox));
  check("打开卡不自动弹分支菜单", (await page.locator(".go-ai-card .go-cmp-menu:not([hidden])").count()) === 0);
  await page.click(".go-ai-card .go-cmp-toggle");
  await page.waitForSelector(".go-ai-card .go-cmp-menu:not([hidden]) [data-aib-pick]");
  await page.fill(".go-ai-card .go-cmp-input", "");
  check("AI 分支菜单不含「自动」", (await page.locator('.go-ai-card .go-cmp-menu [data-aib-pick=""]').count()) === 0);
  check("AI 分支菜单铺出全部候选", (await page.locator(".go-ai-card .go-cmp-menu [data-aib-pick]").count()) >= 43);
  await page.click('.go-ai-card .go-cmp-menu [data-aib-pick="main"]');
  check("点候选后菜单收起", (await page.locator(".go-ai-card .go-cmp-menu:not([hidden])").count()) === 0);
  check("点候选回填输入框", (await page.inputValue(".go-ai-card .go-cmp-input")) === "main");
  check("换分支后预览跟着变", ((await page.textContent(".go-ai-card pre")) ?? "").includes("选中的分支：main"));
  await page.fill(".go-ai-card .go-cmp-input", "HEAD~1");
  check("手输任意 ref 预览也认", ((await page.textContent(".go-ai-card pre")) ?? "").includes("选中的分支：HEAD~1"));
  check(
    "输入时菜单打开并有「用输入的分支」",
    (await page.locator('.go-ai-card .go-cmp-menu:not([hidden]) [data-aib-use="1"]').count()) === 1,
  );
  await page.press(".go-ai-card .go-cmp-input", "Enter");
  check("回车收起菜单", (await page.locator(".go-ai-card .go-cmp-menu:not([hidden])").count()) === 0);
  await page.fill(".go-ai-card .go-cmp-input", "feat/x");
  await page.press(".go-ai-card .go-cmp-input", "Enter");
  check("AI 入口有两个出口", (await page.locator(".go-ai-card [data-ai-go]").count()) === 2);
  await page.fill(".go-ai-card .go-textarea", "先别动 git，告诉我该不该合并 main");
  const preview = await page.textContent(".go-ai-card pre");
  check("提示词含用户要求", preview?.includes("先别动 git，告诉我该不该合并 main") === true);
  check("提示词打包了仓库与分支", preview?.includes("仓库：") === true && preview?.includes("选中的分支：") === true);
  // 回归：全量分支清单会把 105 条 ref / 2735 字符塞进上下文，已整行删掉。
  check("提示词不列可用分支", preview?.includes("可用分支") === false);
  check("提示词保持十几行短", (preview?.length ?? 0) < 400, `len=${preview?.length}`);
  // #487：分支出口也要把名字带进新会话面板 —— 名字是点下去那一刻输入框里的 ref（上面刚设回 feat/x）。
  // 点「新会话」会把卡收掉（handoffGo 末尾 closeOp），所以这条先验，之后再重开卡走「预填到当前会话」。
  await page.click(".go-ai-card [data-ai-go='new']");
  await page.waitForSelector(".sheet.new-sheet");
  check("新会话面板的名字就是这条分支 ref", (await page.inputValue(".sheet.new-sheet input.ns-input")) === "feat/x");
  await page.click('.sheet.new-sheet .sheet-head .btn.ghost:has-text("取消")');
  await page.waitForSelector(".sheet.new-sheet", { state: "detached" });
  await page.click(".go-tool-row [data-ai='1']");
  await page.waitForSelector(".go-ai-card .go-textarea");
  await page.fill(".go-ai-card .go-textarea", "先别动 git，告诉我该不该合并 main");
  await page.click(".go-ai-card [data-ai-go='current']");
  await page.waitForSelector(".composer-input textarea");
  const filled = await page.inputValue(".composer-input textarea");
  check("提示词预填进输入框", filled.includes("先别动 git，告诉我该不该合并 main"));
  check("没有自动发送（提示词还在输入框里）", filled.length > 40);
  check("给了「已放进输入框」回执", /已放进输入框/.test((await page.textContent(".branch-hint")) ?? ""));

  // 对照分支：关键词检索 + 直接输入任意 ref（HEAD~1）+ 回车生效。
  await page.fill(".go-cmp-input", "main");
  await page.waitForSelector(".go-cmp-menu:not([hidden]) [data-cmp-pick]");
  check("检索出 origin/main", (await page.locator('.go-cmp-menu [data-cmp-pick="origin/main"]').count()) === 1);
  check("检索有「用输入的 ref 对照」", (await page.locator(".go-cmp-menu [data-cmp-use='1']").count()) === 1);
  // 报告的那条：输入框里有分支名时列表只剩一两条，想挑别的分支得先清空输入。
  // 补一折「全部 N 个分支」：默认收起，点开铺全量，再点收回。
  const foldedPicks = await page.locator(".go-cmp-menu [data-cmp-pick]").count();
  check("检索后列表被筛短", foldedPicks < 5, `picks=${foldedPicks}`);
  check("底部有一折「全部」", (await page.locator(".go-cmp-menu [data-cmp-fold='1']").count()) === 1);
  check("折叠默认收起", (await page.getAttribute(".go-cmp-menu [data-cmp-fold='1']", "aria-expanded")) === "false");
  const foldText = (await page.textContent(".go-cmp-menu [data-cmp-fold='1']")) ?? "";
  check("折头写着总数与匹配数", /全部 \d+ 个分支/.test(foldText) && /匹配 \d+/.test(foldText), foldText.trim());
  await page.click(".go-cmp-menu [data-cmp-fold='1']");
  const allPicks = await page.locator(".go-cmp-menu [data-cmp-pick]").count();
  check("展开后铺全量（含 40 条 bulk）", allPicks >= 43, `picks=${allPicks}`);
  check(
    "展开态 aria 说得对",
    (await page.getAttribute(".go-cmp-menu [data-cmp-fold='1']", "aria-expanded")) === "true",
  );
  await page.click(".go-cmp-menu [data-cmp-fold='1']");
  check("再点收回", (await page.locator(".go-cmp-menu [data-cmp-pick]").count()) === foldedPicks);
  await page.fill(".go-cmp-input", "HEAD~1");
  await page.press(".go-cmp-input", "Enter");
  await page.waitForFunction(
    () => {
      const el = document.querySelector(".go-cmp-input");
      return el instanceof HTMLInputElement && el.value === "HEAD~1";
    },
    null,
    { timeout: 20000 },
  );
  await page.waitForSelector(".bc-row", { timeout: 20000 });
  check("任意 ref 对照没被吞掉", (await page.inputValue(".go-cmp-input")) === "HEAD~1");
  check("任意 ref 对照没进错误态", !/读取失败/.test((await page.textContent(".branch-stamp")) ?? ""));
  await page.fill(".go-cmp-input", "origin/main");
  await page.press(".go-cmp-input", "Enter");
  await page.waitForFunction(
    () => {
      const el = document.querySelector(".go-cmp-input");
      return el instanceof HTMLInputElement && el.value === "origin/main";
    },
    null,
    { timeout: 20000 },
  );
  // 报告里的原样复现：已选好对照，再点 ▾ 打开下拉。重载完 menu 会换成收起的新元素，
  // 先等它收起来再点，否则点的是旧菜单（看到「打开」其实是把它关了）。
  await page.waitForFunction(() => document.querySelector(".go-cmp-menu")?.hidden === true, null, { timeout: 20000 });
  await page.click(".go-cmp-toggle");
  await page.waitForSelector(".go-cmp-menu:not([hidden]) [data-cmp-fold='1']");
  const picked = await page.locator(".go-cmp-menu [data-cmp-pick]").count();
  check("已选对照后点 ▾ 也只有匹配项 + 一折", picked <= 3, `picks=${picked}`);
  await page.click(".go-cmp-menu [data-cmp-fold='1']");
  check("这一折也能铺全量", (await page.locator(".go-cmp-menu [data-cmp-pick]").count()) >= 43);
  await page.click(".go-cmp-toggle");

  // D289：历史里点一行 → 提交详情小窗；关掉它回到工作台，焦点还给那一行。
  await page.click('.go-tabs [data-tab="history"]');
  await page.waitForSelector('.bc-col[data-side="left"] .bc-row', { timeout: 20000 });
  // D289：先验「不适合」的那一类 —— 左列第一行就是 HEAD 自己，摘提交该是禁用 + 说清理由。
  const tipSel = '.bc-col[data-side="left"] .bc-row:first-child';
  await page.click(tipSel);
  await page.waitForSelector(".go-card.go-commit", { timeout: 20000 });
  await page.waitForSelector('[data-commit-op="cherry_pick"][disabled]', { timeout: 20000 });
  check("顶点提交的摘提交是禁用的", await page.isDisabled('[data-commit-op="cherry_pick"]'));
  check(
    "禁用按钮说明了为什么",
    /已经在当前分支/.test((await page.getAttribute('[data-commit-op="cherry_pick"]', "title")) ?? ""),
  );
  await page.keyboard.press("Escape");
  check(
    "顶点那一窗关干净了",
    (await page.locator(".go-card.go-commit").count()) === 0 && (await page.locator(".bc-row.is-open").count()) === 0,
  );

  // 换到 main 当对照：右栏于是有「当前分支还没有的提交」，那才是摘提交真正的用武之地。
  const cmpTo = async (ref) => {
    await page.click(".go-cmp-toggle");
    await page.fill(".go-cmp-input", ref);
    await page.click(".go-cmp-menu [data-cmp-use='1']");
    await page.waitForTimeout(400);
  };
  await cmpTo("main");
  await page.waitForSelector('.bc-col[data-side="right"] .bc-row.onlyR', { timeout: 20000 });
  // 右栏只取「只在对侧分支上」的行，并跳过 merge（merge 摘/回滚都要 -m，按钮同样禁用）。
  const rowSel = '.bc-col[data-side="right"] .bc-row.onlyR:not(:has(.bc-badge))';
  check(
    "历史行是 role=button 且在 Tab 序列里",
    (await page.getAttribute(rowSel, "role")) === "button" && (await page.getAttribute(rowSel, "tabindex")) === "0",
  );
  await page.click(rowSel);
  await page.waitForSelector(".go-card.go-commit", { timeout: 20000 });
  check("点一行弹出提交详情小窗", (await page.locator(".go-card.go-commit").count()) === 1);
  check("小窗开着时工作台还在下面", (await page.locator(".branch-sheet.go-sheet").count()) === 1);
  await page.waitForSelector(".go-commit-file", { timeout: 20000 });
  const fullSha = (await page.textContent(".go-meta-sha"))?.trim() ?? "";
  check("详情列出完整 SHA", /^[0-9a-f]{40}$/.test(fullSha), fullSha.slice(0, 12));
  check(
    "详情写着作者与父提交",
    /\S/.test((await page.textContent(".go-commit-meta")) ?? "") && (await page.locator(".go-meta-row").count()) >= 4,
  );
  await page.waitForSelector(".go-commit-diff .go-codegrid .go-code", { timeout: 20000 });
  check("详情自动展开第一个文件的并排差异", (await page.locator(".go-commit-diff .go-codegrid .go-code").count()) >= 2);
  check("差异按变更块给，不贴整篇文件", (await page.locator(".go-commit-diff .go-code.hunk").count()) >= 2);
  const hunkHead = (await page.textContent(".go-commit-diff .go-code.hunk"))?.trim() ?? "";
  check("块头是 @@ 行", hunkHead.startsWith("@@"), hunkHead);
  check("打开的那一行有高亮", (await page.locator(".bc-row.is-open").count()) === 1);
  check("文件清单带增删数", /\+\d+/.test((await page.textContent(".go-commit-files-head")) ?? ""));

  // 换一个文件：右侧内容跟着换（懒加载那一份差异）。
  const fileCount = await page.locator(".go-commit-file").count();
  if (fileCount > 1) {
    await page.click('.go-commit-file[data-commit-file="1"]');
    check(
      "点另一个文件换成它的差异",
      (await page.locator(".go-commit-file.on").getAttribute("data-commit-file")) === "1",
    );
  }

  // 摘提交：小窗先关，回工作台打开现有的操作卡，哈希已预填。
  await page.click('[data-commit-op="cherry_pick"]');
  await page.waitForSelector('[data-op-card="cherry_pick"]', { timeout: 20000 });
  check(
    "摘提交关掉小窗改开操作卡",
    (await page.locator(".go-card.go-commit").count()) === 0 &&
      (await page.locator('[data-op-card="cherry_pick"]').count()) === 1,
  );
  check(
    "摘提交把哈希预填进操作卡",
    (await page.inputValue('[data-op-card="cherry_pick"] [data-field="hashes"]')) === fullSha,
  );
  await page.keyboard.press("Escape");
  check("Esc 收起操作卡", (await page.locator(".go-op-layer:not([hidden])").count()) === 0);

  // 键盘也能开：Tab 到行上敲 Enter，Esc 关掉后焦点回到那一行。
  await page.focus(rowSel);
  await page.keyboard.press("Enter");
  await page.waitForSelector(".go-card.go-commit", { timeout: 20000 });
  check("Enter 也能打开详情", (await page.locator(".go-card.go-commit").count()) === 1);
  await page.keyboard.press("Escape");
  check(
    "Esc 关掉详情、回到工作台",
    (await page.locator(".go-card.go-commit").count()) === 0 &&
      (await page.locator(".branch-sheet.go-sheet").count()) === 1,
  );
  check(
    "关掉后焦点回到那一行",
    await page.evaluate(() => {
      const a = document.activeElement;
      return Boolean(a && a.classList.contains("bc-row") && a.getAttribute("data-h"));
    }),
  );
  check("关掉后高亮也收了", (await page.locator(".bc-row.is-open").count()) === 0);

  // 收尾把对照换回 origin/main —— 后面「差异」那一节要断言文件栏标的就是它。
  await cmpTo("origin/main");
  await page.waitForSelector('.bc-col[data-side="right"] .bc-row', { timeout: 20000 });

  // 点遮罩不关（D437：防误触，遮罩就是 opLayer 自己），Esc 才关。换回 origin/main 之后右栏全是
  // 「两边都有」的提交（.onlyR 为 0），所以这一步随便点左栏第一行 —— 关窗跟从哪一行进来无关。
  await page.click('.bc-col[data-side="left"] .bc-row:first-child');
  await page.waitForSelector(".go-card.go-commit", { timeout: 20000 });
  await page.click(".go-op-layer", { position: { x: 8, y: 8 } });
  await page.waitForTimeout(250);
  check("点遮罩不关详情（D437）", (await page.locator(".go-card.go-commit").count()) === 1);
  await page.keyboard.press("Escape");
  await page.waitForSelector(".go-card.go-commit", { state: "detached", timeout: 10000 });
  check("Esc 关掉详情", (await page.locator(".go-card.go-commit").count()) === 0);

  // 差异 tab：文件列表 + 并排文本行。
  await page.click('.go-tabs [data-tab="diff"]');
  await page.waitForSelector(".go-diff-files [data-file]", { timeout: 20000 });
  check("差异列出变更文件", (await page.locator(".go-diff-files [data-file]").count()) >= 1);
  await page.click('.go-diff-files [data-file="0"]');
  await page.waitForSelector(".go-codegrid .go-code", { timeout: 20000 });
  check("并排 diff 有行", (await page.locator(".go-codegrid .go-code").count()) >= 2);
  check("差异文件栏标注当前对照", /origin\/main/.test((await page.textContent(".go-diff-files")) ?? ""));

  // 图解手册：24 张卡、红色筛选 8 张、每卡有前后两帧 SVG。
  await page.click('.go-tabs [data-tab="manual"]');
  await page.waitForSelector(".go-manual-grid .go-mcard", { timeout: 20000 });
  check("手册列全 24 个动词", (await page.locator(".go-manual-grid .go-mcard").count()) === 24);
  check(
    "每张卡有两帧图解",
    (await page.locator(".go-manual-grid .go-mcard").first().locator(".go-ill-cell svg").count()) === 2,
  );
  const ill = await framesState(page, ".go-manual-grid .go-mcard .go-ill-cell svg", ".go-manual-grid");
  // 24 张卡 × 2 帧；三种图形（文件/丢弃/分支）都要走到，所以整簇量一遍，不只量第一张。
  check("手册 24 张卡共 48 帧", ill.total === 48, `total=${ill.total}`);
  check("图解帧都在 SVG 命名空间里", ill.badNs === 0, JSON.stringify(ill));
  check("图解帧没把 CSS 文本画成字", ill.leaked === false);
  check("图解帧的图形真有尺寸", ill.tiny === 0, `tiny=${ill.tiny}`);
  await page.locator(".go-filters button").nth(1).click();
  check("只看红色筛出 8 个", (await page.locator(".go-manual-grid .go-mcard.red").count()) === 8);
  await page.locator(".go-filters button").first().click();
  await page.waitForSelector('.go-manual-grid [data-op="cherry_pick"]', { timeout: 20000 });

  // 普通操作卡：cherry-pick 有字段、命令预览、两帧图解。
  await page.click('.go-manual-grid [data-op="cherry_pick"]');
  await page.waitForSelector('[data-op-card="cherry_pick"]');
  check(
    "cherry-pick 卡居中打开",
    (await page.locator('.go-op-layer:not([hidden]) [data-op-card="cherry_pick"]').count()) === 1,
  );
  check(
    "cherry-pick 卡有哈希字段",
    (await page.locator('[data-op-card="cherry_pick"] [data-field="hashes"]').count()) === 1,
  );
  check(
    "cherry-pick 卡有命令预览",
    /cherry-pick/.test((await page.textContent('[data-op-card="cherry_pick"] pre')) ?? ""),
  );
  check("操作卡有两帧图解", (await page.locator('[data-op-card="cherry_pick"] .go-frame svg').count()) === 2);
  const cardFrame = await framesState(
    page,
    '[data-op-card="cherry_pick"] .go-frame svg',
    '[data-op-card="cherry_pick"] .go-frame',
  );
  check(
    "操作卡图解也按 SVG 渲染",
    cardFrame.total === 2 && cardFrame.badNs === 0 && !cardFrame.leaked && cardFrame.tiny === 0,
    JSON.stringify(cardFrame),
  );
  await page.click('[data-op-card="cherry_pick"] [data-cancel="1"]');

  // 红色动作：先出确认卡（丢失清单 + 回退命令），不点执行。
  await page.click('.go-manual-grid [data-op="reset_hard"]');
  await page.waitForSelector('[data-op-card="reset_hard"]');
  check(
    "红色按钮写「查看确认卡」",
    (await page.textContent('[data-op-card="reset_hard"] [data-run="1"]'))?.includes("查看确认卡") === true,
  );
  await page.click('[data-op-card="reset_hard"] [data-run="1"]');
  await page.waitForSelector('[data-confirm="reset_hard"]');
  check("红色确认卡列出会丢什么", (await page.locator('[data-confirm="reset_hard"] .go-lose li').count()) >= 1);
  check(
    "红色确认卡给可复制回退命令",
    /git reset --hard ORIG_HEAD/.test((await page.textContent('[data-confirm="reset_hard"] pre')) ?? ""),
  );
  check("真执行按钮是 data-force", (await page.locator('[data-confirm="reset_hard"] [data-force="1"]').count()) === 1);
  await page.click('[data-confirm="reset_hard"] [data-cancel="1"]');

  // 真实写操作：新建并切到 feat/ui-test，成功后状态行 chip 跟着刷新。
  await page.click('.go-tool-row [data-op="switch"]');
  await page.waitForSelector('[data-op-card="switch"]');
  await page.fill('[data-op-card="switch"] [data-field="branch"]', "feat/ui-test");
  await page.check('[data-op-card="switch"] [data-switch="create"]');
  await page.click('[data-op-card="switch"] [data-run="1"]');
  await page.waitForSelector(".go-result-card.ok", { timeout: 20000 });
  check("写操作给成功卡", /执行成功/.test((await page.textContent(".go-result-card.ok")) ?? ""));
  await page.waitForFunction(
    () => {
      const el = document.querySelector(".git-chip .git-branch");
      return el?.textContent?.includes("feat/ui-test") === true;
    },
    null,
    { timeout: 20000 },
  );
  check("chip 刷新到新分支", (await page.textContent(".git-chip .git-branch"))?.includes("feat/ui-test") === true);
  await page.keyboard.press("Escape"); // 收起结果卡

  // 结构化失败卡：干净仓库上 commit 必然失败，卡里要有 exit / argv / handoff。
  await page.click('.go-tool-row [data-op="commit"]');
  await page.waitForSelector('[data-op-card="commit"]');
  await page.fill('[data-op-card="commit"] [data-field="message"]', "nothing staged");
  await page.click('[data-op-card="commit"] [data-run="1"]');
  await page.waitForSelector(".go-result-card.bad", { timeout: 20000 });
  check("失败卡写 exit 码", /执行失败 · exit/.test((await page.textContent(".go-result-card.bad")) ?? ""));
  check("失败卡列出已执行命令", /\$ git .*/.test((await page.textContent(".go-result-card.bad")) ?? ""));
  check("失败卡有交给 agent", (await page.locator('.go-result-card.bad [data-agent="result"]').count()) === 1);
  // 失败卡曾经把两份完整提示词用空行拼成一条；现在只产出一份，且字段不丢。
  await page.click('.go-result-card.bad [data-agent="result"]');
  await page.waitForSelector(".go-handoff pre");
  const failedPrompt = (await page.textContent(".go-handoff pre")) ?? "";
  check("失败提示词只有一份", failedPrompt.split("请帮我判断下一步 git 操作，先别直接执行。").length - 1 === 1);
  check("失败提示词不列可用分支", !failedPrompt.includes("可用分支"));
  // 桥端返回的 argv 带 `-C <dir> -c …` 前缀（paintResult 里补 `git` 展示），这里只校验关键片段。
  const failedHasParts =
    failedPrompt.includes("刚才这条命令失败了：") &&
    /\$ .*commit -m nothing staged/.test(failedPrompt) &&
    /exit 1/.test(failedPrompt);
  check(
    "失败提示词带原始命令与退出码",
    failedHasParts,
    failedHasParts ? "" : JSON.stringify(failedPrompt.slice(0, 600)),
  );
  check("失败提示词仍带选中分支与要求", failedPrompt.includes("选中的分支：") && failedPrompt.includes("我的要求："));
  await page.keyboard.press("Escape");

  // 冲突态：merge main 撞 a.txt → 只放行中止 / 继续、逐文件勾完才让继续。
  await page.click('.go-tool-row [data-op="merge"]');
  await page.waitForSelector('[data-op-card="merge"]');
  await page.fill('[data-op-card="merge"] [data-field="branch"]', "main");
  await page.click('[data-op-card="merge"] [data-run="1"]');
  await page.waitForSelector(".go-result-card.warn", { timeout: 20000 });
  check("冲突结果卡", /仓库停在冲突状态/.test((await page.textContent(".go-result-card.warn")) ?? ""));
  check("冲突卡列冲突文件", (await page.locator(".go-conflict-row").count()) >= 1);
  check("冲突卡的中止按钮", (await page.locator('.go-result-card.warn [data-op="abort"]').count()) === 1);
  check("冲突卡的继续按钮", (await page.locator('.go-result-card.warn [data-op="continue"]').count()) === 1);
  // 继续按钮直接打开逐文件标记卡，别先按 Esc（那会把结果卡连同状态一起收掉）。
  await page.click('.go-result-card.warn [data-op="continue"]');
  await page.waitForSelector(".go-conflict [data-continue='1']", { timeout: 20000 });
  check("逐文件勾完才能继续", await page.locator('.go-conflict [data-continue="1"]').isDisabled());
  await page.check('.go-conflict [data-conflict="a.txt"]');
  check("勾完一个冲突文件后放行", !(await page.locator('.go-conflict [data-continue="1"]').isDisabled()));
  await page.click('.go-conflict [data-cancel="1"]');
  await page.click('.go-tool-row [data-op="commit"]');
  check("冲突态拒绝普通动词", /仓库停在冲突状态/.test((await page.textContent(".branch-hint")) ?? ""));
  // 用 HTTP 收口冲突，避免把测试仓库留在 merge 态。
  const abort = await fetch(`${BASE}/api/git/op`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ dir, id: "abort", params: {} }),
  });
  check("冲突已收口", (await abort.json()).ok === true);
  // 关掉并重新打开弹窗，让 UI 重新读到「没有 pending」的状态。
  await page.keyboard.press("Escape");
  await page.waitForSelector(".branch-sheet.go-sheet", { state: "detached", timeout: 20000 });
  await page.click(".git-chip");
  await page.waitForSelector(".bc-row", { timeout: 20000 });

  // D240: 双闸已拆。cookie 闸之后，公网隧道头与非回环（局域网）对端都必须能读写。
  // 这里不真打标签：unknown_op 让 gitops 在跑 git 之前就结构化返回，验证的是「路由放不放行」。
  const remoteBodies = [
    {
      name: "公网隧道头",
      base: BASE,
      headers: { cookie, "content-type": "application/json", "x-forwarded-proto": "https" },
    },
  ];
  // 让桥听 0.0.0.0 后，用本机一张非回环网卡地址连回去：socket.remoteAddress 就不再是 127.0.0.1。
  // 一张张试到能连通为止（Hyper-V / WSL 的虚拟网卡经常在那但连不上），全连不上就明说，不静默跳过。
  const lanIps = Object.values(os.networkInterfaces())
    .flat()
    .filter((net) => net && net.family === "IPv4" && !net.internal)
    .map((net) => net.address);
  let lanBase = null;
  for (const ip of lanIps) {
    const candidate = `http://${ip}:${PORT}`;
    try {
      if ((await fetch(`${candidate}/healthz`, { signal: AbortSignal.timeout(1200) })).ok) {
        lanBase = candidate;
        break;
      }
    } catch {
      /* 试下一张网卡 */
    }
  }
  check("有可用的局域网地址做非回环测试", Boolean(lanBase), lanIps.join(",") || "无");
  if (lanBase)
    remoteBodies.push({ name: "局域网非回环", base: lanBase, headers: { cookie, "content-type": "application/json" } });
  const opBody = JSON.stringify({ dir, id: "no-such-op", params: {} });
  // macOS 的 tmpdir 是 `/var/folders/…`，git 报回来的根目录是 `/private/var/folders/…` —— 同一个地方、
  // 两条路径。拉平到 realpath 再比，否则这条断言只在 Windows 上成立（本机第一次跑就红在这）。
  const dirAlts = new Set([dir, fs.realpathSync(dir)].map((p) => p.replace(/\\/g, "/").toLowerCase()));
  for (const entry of remoteBodies) {
    const read = await fetch(`${entry.base}/api/git/state`, {
      method: "POST",
      headers: entry.headers,
      body: JSON.stringify({ dir }),
    });
    const readBody = await read.json();
    check(
      `${entry.name}读仓库状态 200`,
      read.status === 200 &&
        typeof readBody.repo === "string" &&
        dirAlts.has(readBody.repo.toLowerCase()) &&
        readBody.branch === "feat/ui-test",
      `HTTP ${read.status} ${JSON.stringify(readBody).slice(0, 160)}`,
    );
    const op = await fetch(`${entry.base}/api/git/op`, { method: "POST", headers: entry.headers, body: opBody });
    const opJson = await op.json();
    check(
      `${entry.name}写操作放行到白名单`,
      op.status === 200 && opJson.code === "unknown_op",
      `HTTP ${op.status} ${JSON.stringify(opJson).slice(0, 160)}`,
    );
  }
  // 只读 REST 的 publicReq 早退也拆了：带隧道头仍要拿到真实分支，fetch 仍走本地 origin。
  const tunnelGit = await fetch(`${BASE}/api/git?dir=${encodeURIComponent(dir)}&fresh=1`, {
    headers: { cookie, "x-forwarded-proto": "https" },
  });
  const tunnelGitBody = await tunnelGit.json();
  check(
    "隧道头读分支 chip 数据",
    tunnelGit.status === 200 && tunnelGitBody.repo !== null && tunnelGitBody.branch === "feat/ui-test",
    JSON.stringify(tunnelGitBody).slice(0, 160),
  );
  const tunnelHistory = await fetch(`${BASE}/api/git/history?dir=${encodeURIComponent(dir)}&n=10&fresh=1`, {
    headers: { cookie, "x-forwarded-proto": "https" },
  });
  const tunnelHistoryBody = await tunnelHistory.json();
  check(
    "隧道头读提交历史",
    tunnelHistory.status === 200 && tunnelHistoryBody.repo !== null && Array.isArray(tunnelHistoryBody.left),
    `HTTP ${tunnelHistory.status}`,
  );
  const tunnelFetch = await fetch(`${BASE}/api/git/fetch`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json", "x-forwarded-proto": "https" },
    body: JSON.stringify({ dir }),
  });
  const tunnelFetchBody = await tunnelFetch.json();
  check(
    "隧道头 fetch 不再 403",
    tunnelFetch.status === 200 && tunnelFetchBody.ok === true,
    `HTTP ${tunnelFetch.status} ${JSON.stringify(tunnelFetchBody).slice(0, 160)}`,
  );
  check(
    "本机回环读仓库状态 200",
    (
      await (
        await fetch(`${BASE}/api/git/state`, {
          method: "POST",
          headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify({ dir }),
        })
      ).json()
    ).repo !== undefined,
  );

  // Esc 逐层收起：先操作卡，再整个弹窗。
  await page.click('.go-tool-row [data-op="fetch"]');
  await page.waitForSelector('[data-op-card="fetch"]');
  await page.keyboard.press("Escape");
  check("Esc 先收起操作卡", (await page.locator(".go-op-layer:not([hidden])").count()) === 0);
  await page.keyboard.press("Escape");
  check("再按 Esc 关掉弹窗", (await page.locator(".branch-sheet.go-sheet").count()) === 0);

  // 窄屏：历史两列退化成单列 tab。
  const narrow = await browser.newContext({ viewport: { width: 430, height: 860 }, locale: "zh-CN" });
  await narrow.addCookies([{ name: cookieName, value: cookieValue, domain: "127.0.0.1", path: "/" }]);
  const small = await narrow.newPage();
  await small.goto(`${BASE}/#/s/${sessionId}`);
  await small.waitForSelector(".git-chip", { timeout: 20000 });
  await small.click(".git-chip");
  await small.waitForSelector(".bc-row", { timeout: 20000 });
  check("窄屏出现两列切换 tab", (await small.locator(".go-side-tabs button").count()) === 2);
  check("窄屏只显示一列", (await small.locator(".bc-col:visible").count()) === 1);
  await narrow.close();

  // 字号缩放（D263）：`#app` 上挂着 zoom，样式里写裸 vh / vw 会被乘第二次 —— 底栏曾经整条被推到
  // 屏幕外，「拉取最新」点不到。这里按 150% / 200% 各点一次 chip，量的都是**真实 rect**：
  // 卡在不在视口里、底栏那颗按钮在不在、头行标题有没有画到动词按钮身上。
  // 150% 的卡 902 宽（宽版），200% 的卡 677 宽（容器查询判窄版）：两个状态都得撑得住。
  for (const scale of [1.5, 2]) {
    const zoomed = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
    await zoomed.addCookies([{ name: cookieName, value: cookieValue, domain: "127.0.0.1", path: "/" }]);
    await zoomed.addInitScript((s) => localStorage.setItem("pi.prefs", JSON.stringify({ scale: s })), scale);
    const zpage = await zoomed.newPage();
    await zpage.goto(`${BASE}/#/s/${sessionId}`);
    await zpage.waitForSelector(".git-chip", { timeout: 20000 });
    await zpage.click(".git-chip");
    await zpage.waitForSelector(".bc-row", { timeout: 20000 });
    const zoomBox = await zpage.evaluate(() => {
      const rect = (el) => el?.getBoundingClientRect().toJSON() ?? null;
      const verble = [...document.querySelectorAll(".go-tool-row .btn")].filter(
        (b) => getComputedStyle(b).display !== "none",
      );
      return {
        vw: innerWidth,
        vh: innerHeight,
        sheet: rect(document.querySelector(".branch-sheet")),
        fetch: rect(document.querySelector(".branch-fetch")),
        title: rect(document.querySelector(".branch-title")),
        firstVerb: rect(verble[0]),
      };
    });
    const label = `${Math.round(scale * 100)}% 字号`;
    const s = zoomBox.sheet;
    check(
      `${label}：卡片整张落在视口里`,
      s.left >= -1 && s.top >= -1 && s.right <= zoomBox.vw + 1 && s.bottom <= zoomBox.vh + 1,
      `${Math.round(s.width)}x${Math.round(s.height)} @ ${Math.round(s.left)},${Math.round(s.top)}，视口 ${zoomBox.vw}x${zoomBox.vh}`,
    );
    check(
      `${label}：「拉取最新」还在视口内`,
      zoomBox.fetch.top >= 0 && zoomBox.fetch.bottom <= zoomBox.vh + 1,
      `y ${Math.round(zoomBox.fetch.top)}–${Math.round(zoomBox.fetch.bottom)}，视口高 ${zoomBox.vh}`,
    );
    check(
      `${label}：头行标题没画到动词按钮上`,
      zoomBox.title.right <= zoomBox.firstVerb.left + 1,
      `title.right=${Math.round(zoomBox.title.right)} ⇄ 第一颗动词 left=${Math.round(zoomBox.firstVerb.left)}`,
    );
    // 24 条动词的入口永远要在：卡窄了收进「全部动词 · 24」，宽了就在头行常驻。
    check(`${label}：「全部动词」入口可见`, await zpage.locator('[data-verbs="1"]').isVisible());
    // 卡宽 < 720 时才该进窄版（容器查询，D263）：200% 的卡 677 宽 → 两列退化成顶部 tab。
    const sideTabsVisible = await zpage.locator(".go-side-tabs button").first().isVisible();
    check(`${label}：窄版判据跟的是卡自己的宽度`, sideTabsVisible === scale >= 1.9, `sideTabs=${sideTabsVisible}`);
    await zoomed.close();
  }

  console.log(
    "gitops-ui: ok — 三 tab / 24 动词 / AI 两出口 / 对照检索 / 操作卡 / 红色确认 / chip 刷新 / 失败卡 / 冲突态 / 公网·局域网可读写 / 窄屏",
  );
} finally {
  try {
    await browser?.close();
  } catch {
    /* ignore */
  }
  try {
    if (socket?.readyState === WebSocket.OPEN) socket.close();
  } catch {
    /* ignore */
  }
  bridge.kill();
  await sleep(150);
  fs.rmSync(ROOT, { recursive: true, force: true });
  if (bridgeLog.includes("Error:")) console.error(bridgeLog.slice(-3000));
}
