/**
 * 技能面板的两枚按钮（issue #462）：每行右边追加「使用」「查看」。
 *
 *  · 每行都有两枚按钮；「使用」= 整行点击的老行为（往输入框插 `/skill:<名字> `）；
 *  · 「查看」把技能的 `SKILL.md` 开在 viewer 里，面板随即关掉；**看不算用**（uses 不动）；
 *  · 桥报了、盘上没有文件的技能（扩展自带的）：查看置灰，行里给出说明，使用照常；
 *  · 技能商店「已安装」行也能查看，同名时打开的是**项目里的那一份**（pi 的遮蔽规则）。
 *
 * 面板的查看把名字交给桥（`skill:<名字>`），由桥按 pi 的目录顺序解析成文件；商店行用自己的
 * 绝对路径 —— 两条来源故意不同，所以这里按名字撞车的场景单独看一眼。
 *
 *   npm run build:bridge && npm run build:web && node bridge/tests/skill-view-ui.mjs
 *
 * 截图落在 `.scratch/skill-view-shots/`。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { loadPlaywright } from "../../tools/playwright.mjs";
import { freePort } from "../../tools/free-port.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = Number(process.env.PI_WEB_PORT ?? (await freePort()));
const ROOT = path.join(REPO, ".scratch", "skill-view-ui");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const HOME = path.join(ROOT, "home");
const PROJECT = path.join(ROOT, "project");
const SHOTS = path.join(REPO, ".scratch", "skill-view-shots");
const BASE = `http://127.0.0.1:${PORT}`;
const SESSION_NAME = "技能面板测试";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failed = false;
const check = (cond, msg) => {
  if (cond) log("  ok  ", msg);
  else {
    failed = true;
    console.error("  FAIL", msg);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, what = "") {
  const end = Date.now() + ms;
  for (;;) {
    let v = false;
    try {
      v = await fn();
    } catch {
      /* not yet */
    }
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(120);
  }
}

delete process.env.PI_BIN;
const { resolvePi } = await import("../dist/pi.js");
const realPkg = path.dirname(path.dirname(path.dirname(resolvePi().cli)));

fs.rmSync(ROOT, { recursive: true, force: true });
fs.rmSync(SHOTS, { recursive: true, force: true });
for (const dir of [STATE, path.join(AGENT, "skills"), path.join(HOME, ".agents", "skills"), PROJECT, SHOTS])
  fs.mkdirSync(dir, { recursive: true });

/** 一个技能目录：frontmatter + 正文里带一句只有它自己才有的标记。 */
function skillDir(dir, name, description, marker) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${marker}\n`,
  );
}

// 面板里的那个技能：项目里，盘上真的有文件。
skillDir(path.join(PROJECT, ".pi", "skills", "panel-skill"), "panel-skill", "面板里的那个", "面板正文标记-PANEL");
// `/` 菜单里「连续查看两个技能」用：第二个盘上真有文件的技能。
skillDir(path.join(PROJECT, ".pi", "skills", "second-skill"), "second-skill", "第二个能看的", "第二个正文标记-SECOND");
// 同名撞车：用户目录一份、项目里一份 —— pi 的规则是项目那份先被看见。
skillDir(path.join(AGENT, "skills", "shadowed"), "shadowed", "用户目录里的同名技能", "用户版本-USER");
skillDir(path.join(PROJECT, ".pi", "skills", "shadowed"), "shadowed", "项目里的同名技能", "项目版本-PROJECT");

// fake-pi 一个技能都不报，桥就会退回磁盘扫描（全都「可查看」）。这里让它像扩展那样多报一个
// 盘上没有的技能，好让「查看置灰」这条路也有得测。
const FAKE_COMMANDS = JSON.stringify([
  { name: "skill:panel-skill", description: "面板里的那个", source: "skill" },
  { name: "skill:phantom-skill", description: "扩展报上来的那个", source: "skill" },
  { name: "skill:second-skill", description: "第二个能看的", source: "skill" },
  { name: "to-notes", description: "把这件事整理成笔记模板", source: "prompt" },
]);

const env = { ...process.env };
for (const k of Object.keys(env)) if (/_API_KEY$|_TOKEN$/.test(k)) delete env[k];
// 这个 e2e 可能从某个正在跑的 pi 会话里被调起：那套 PI_HOST_LINK / PI_SESSION_FILE /
// 回环地址 / 允许清单 都是**宿主**桥的，带进临时环境会让测试桥去找宿主的壳（实测
// `host: 连不上壳 \\.\pipe\pi-web-brain-7864：壳拒绝握手`，bridge up 一路超时）。
for (const k of [
  "PI_HOST_LINK",
  "PI_HOST_PID",
  "PI_WEB_LOOPBACK",
  "PI_WEB_LOOPBACK_TOKEN",
  "PI_SESSION_FILE",
  "PI_SESSION_ID",
  "PI_WEB_ALLOW_FILE",
  "PI_WEB_SETTINGS_FILE",
  "PI_PEER_PORT",
  "PI_BUILD_ID",
])
  delete env[k];
const bridgeOut = [];
const bridge = spawn(process.execPath, ["bridge/dist/index.js"], {
  cwd: REPO,
  env: {
    ...env,
    PI_WEB_PORT: String(PORT),
    PI_WEB_STATE: STATE,
    PI_WEB_TUNNEL: "0",
    PI_AGENT_DIR: AGENT,
    PI_CODING_AGENT_DIR: AGENT,
    PI_BIN: path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs"),
    PI_WEB_PI_PKG: realPkg,
    PI_OFFLINE: "1",
    USERPROFILE: HOME,
    HOME,
    FAKE_PI_COMMANDS: FAKE_COMMANDS,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));

const { chromium } = await loadPlaywright();
let browser;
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
  check(login.status === 200 && cookie, "登录");

  // 会话自己建（像 browser.mjs 那样走 WS `create`）：pi 立刻被拉起来，`get_commands` 才有个活的
  // 回答 —— 「置灰」那条路要的正是 pi 报了、盘上没有。cwd 指向临时工程，项目里的技能才找得到。
  const SID = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws`, { headers: { cookie } });
    // 这个 watchdog 不清理的话，进程会在测试做完之后又干等到 60 秒才退出（实测 65 s → 11 s）。
    const timeout = setTimeout(() => reject(new Error("create timeout")), 60000);
    ws.on("open", () => ws.send(JSON.stringify({ type: "create", cwd: PROJECT, name: SESSION_NAME })));
    ws.on("message", (b) => {
      const m = JSON.parse(b.toString());
      if (m.type === "session.state" && m.session?.name === SESSION_NAME) {
        clearTimeout(timeout);
        resolve(m.session.id);
        ws.close();
      }
      if (m.type === "error") {
        clearTimeout(timeout);
        reject(new Error(m.message));
      }
    });
  });
  log("会话已建", SID);

  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 880 }, locale: "zh-CN" });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => {
    failed = true;
    console.error("  FAIL pageerror:", e.message, "\n", e.stack);
  });
  await page.goto(`${BASE}/#/s/${SID}`, { waitUntil: "domcontentloaded" });

  const composer = page.locator(".composer");
  const textarea = composer.locator("textarea");
  const skillsBtn = composer.locator('[data-act="skills"]');
  const palette = page.locator(".skill-pop");
  const row = (name) => page.locator(".skill-row").filter({ has: page.locator(".sk-name", { hasText: name }) });
  const rowNames = async () => page.locator(".skill-row .sk-name").allInnerTexts();
  const viewerName = page.locator(".viewer .viewer-name");
  const viewerBody = page.locator(".viewer .viewer-body");

  await until(async () => (await skillsBtn.count()) === 1, 20000, "composer 里的技能按钮");
  check(true, "会话打开，输入框在");

  // 会话历史 reset 完再发。`ChatView.push()` 把节点插在 jump 按钮前面，而 jump 要等 reset 的
  // `mountChrome()` 才挂进 DOM —— 打开会话后立刻发送会撞上 `insertBefore` 的 NotFoundError
  // （既有 race，与 #799 无关，但会让 prepare 这一步随机失败）。
  await page.waitForSelector(".chat-jump", { state: "attached", timeout: 20000 });

  // 先说一句：`get_commands` 的回答带缓存，pi 得真跑过一轮才稳。
  await textarea.fill("你好");
  await textarea.press("Enter");
  await until(async () => (await page.locator(".msg.assistant").count()) > 0, 60000, "pi 回话");

  // ---- A. 每行两枚按钮 ---------------------------------------------------
  log("A. 每行「使用」「查看」");
  await skillsBtn.click();
  await until(async () => (await palette.count()) === 1, 5000, "面板打开");
  await until(async () => (await rowNames()).length >= 2, 10000, "技能列表到齐");
  check(
    (await rowNames()).sort().join(",") === "panel-skill,phantom-skill,second-skill",
    `列出桥给的三条：${JSON.stringify(await rowNames())}`,
  );
  for (const name of await rowNames()) {
    const r = row(name);
    check((await r.locator("button.sk-use").count()) === 1, `${name}：有「使用」`);
    check((await r.locator("button.sk-view").count()) === 1, `${name}：有「查看」`);
    check((await r.locator("button.sk-use").innerText()).trim() === "使用", `${name}：使用按钮写着使用`);
    check((await r.locator("button.sk-view").innerText()).trim() === "查看", `${name}：查看按钮写着查看`);
  }
  await page.screenshot({ path: path.join(SHOTS, "1-panel.png") });

  // ---- B. 使用 = 老行为（插 /skill:） -----------------------------------
  log("B. 「使用」插 /skill:<名字>");
  await row("panel-skill").locator("button.sk-use").click();
  await until(async () => (await palette.count()) === 0, 3000, "面板关掉");
  check(
    (await textarea.inputValue()) === "/skill:panel-skill ",
    `输入框插入了命令：${JSON.stringify(await textarea.inputValue())}`,
  );
  check((await palette.count()) === 0, "用完之后面板关掉");

  // ---- C. 查看：SKILL.md 开在 viewer 里，面板关掉，看不算用 -----------------
  log("C. 「查看」开 SKILL.md");
  await textarea.fill("");
  await skillsBtn.click();
  await until(async () => (await palette.count()) === 1, 5000, "面板再开");
  await row("panel-skill").locator("button.sk-view").click();
  await until(async () => (await viewerName.count()) === 1, 8000, "viewer 打开");
  await until(
    async () => ((await viewerBody.innerText().catch(() => "")) || "").includes("面板正文标记-PANEL"),
    10000,
    "SKILL.md 渲染出来",
  );
  check(
    (await viewerName.innerText()).trim() === "SKILL.md",
    `viewer 标题是 SKILL.md：${JSON.stringify(await viewerName.innerText())}`,
  );
  check((await viewerBody.innerText()).includes("panel-skill"), "viewer 里是那个技能的正文");
  check((await palette.count()) === 0, "查看之后面板关掉");
  const usageFile = path.join(STATE, "skill-usage.json");
  const usage = fs.existsSync(usageFile) ? JSON.parse(fs.readFileSync(usageFile, "utf8")) : {};
  check(
    !usage["panel-skill"] || (Number(usage["panel-skill"].count) || 0) === 0,
    `看不算用：${JSON.stringify(usage["panel-skill"] ?? null)}`,
  );
  await page.screenshot({ path: path.join(SHOTS, "2-view.png") });
  // viewer 是盖在对话上的；不先关掉，后面点不到输入框那排按钮。
  await page.locator('.viewer .viewer-btn[title*="关闭"]').click();
  await until(async () => (await page.locator(".viewer").count()) === 0, 5000, "viewer 关掉");

  // ---- D. 盘上没有文件的技能：查看置灰、有说明、使用照常 -------------------
  log("D. 扩展技能：置灰 + 说明");
  await skillsBtn.click();
  await until(async () => (await palette.count()) === 1, 5000, "面板再开");
  const phantom = row("phantom-skill");
  check(await phantom.locator("button.sk-view").isDisabled(), "phantom-skill 的查看是置灰的");
  check(!(await row("panel-skill").locator("button.sk-view").isDisabled()), "panel-skill 的查看可以点");
  const note = (await phantom.locator(".sk-note").count()) ? await phantom.locator(".sk-note").innerText() : "";
  check(note.trim().length > 0, `行里有说明：${JSON.stringify(note)}`);
  await page.screenshot({ path: path.join(SHOTS, "3-grey.png") });
  await phantom.locator("button.sk-use").click();
  await until(async () => (await textarea.inputValue()) === "/skill:phantom-skill ", 3000, "扩展技能仍可使用");
  check((await textarea.inputValue()) === "/skill:phantom-skill ", "置灰只挡查看，不挡使用");

  // ---- E. 商店「已安装」也能查看；同名打开项目那一份 ----------------------
  log("E. 商店已安装行「查看」");
  await textarea.fill("");
  await skillsBtn.click();
  await until(async () => (await palette.count()) === 1, 5000, "面板再开");
  await page.locator(".skill-store-open").click();
  await until(async () => (await page.locator(".skill-sheet").count()) === 1, 8000, "商店打开");
  await page.locator(".skill-sheet .settings-tabs .chip", { hasText: "已安装" }).click();
  const shopRow = page
    .locator(".skill-sheet .login-row")
    .filter({ has: page.locator(".login-name", { hasText: "shadowed" }) });
  await until(async () => (await shopRow.count()) === 1, 8000, "已安装里出现 shadowed");
  await shopRow.locator("button.sk-view").click();
  await until(
    async () => ((await viewerBody.innerText().catch(() => "")) || "").includes("项目版本-PROJECT"),
    10000,
    "打开项目那一份",
  );
  const shopText = await viewerBody.innerText();
  check(shopText.includes("项目版本-PROJECT"), "同名技能打开的是项目里的那一份（pi 的遮蔽规则）");
  check(!shopText.includes("用户版本-USER"), "没有打开用户目录里的另一份");
  check((await page.locator(".skill-sheet").count()) === 1, "查看之后商店还在（D308：预览压在商店上面）");
  await page.keyboard.press("Escape");
  await until(async () => (await page.locator(".viewer").count()) === 0, 5000, "Esc 收掉预览");
  check((await page.locator(".skill-sheet").count()) === 1, "Esc 只收预览，回到商店那一页");
  await page.screenshot({ path: path.join(SHOTS, "4-store.png") });

  // ---- F. 桥这一侧：`skill:` 只在 /api/preview 认，公网不递技能目录 ----------------
  log("F. 桥：skill: 的归属与公网遮掩");
  const callPreview = async (body, headers = {}) => {
    const r = await fetch(`${BASE}/api/preview`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, ...headers },
      body: JSON.stringify({ sessionId: SID, ...body }),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const local = await callPreview({ path: "skill:panel-skill" });
  check(
    local.status === 200 && local.body?.kind === "markdown",
    `本机 /api/preview 认得 skill:panel-skill：${JSON.stringify(local.body?.error ?? local.body?.kind)}`,
  );
  check(
    String(local.body?.abs ?? "").endsWith("SKILL.md"),
    `本机回的是那份 SKILL.md 的路径：${JSON.stringify(local.body?.abs)}`,
  );
  // 公网页签与回环页签吃同一张 cookie（token 只签了过期时间），所以这个头一挂就是公网那一路。
  const pub = await callPreview({ path: "skill:panel-skill" }, { "cf-connecting-ip": "203.0.113.9" });
  check(
    pub.status === 200 && pub.body?.kind === "markdown",
    `公网也能看正文：${JSON.stringify(pub.body?.error ?? pub.body?.kind)}`,
  );
  check(
    (pub.body?.abs ?? "x") === "" && (pub.body?.root ?? "x") === "",
    `公网不递技能目录：abs=${JSON.stringify(pub.body?.abs)} root=${JSON.stringify(pub.body?.root)}`,
  );
  const gone = await callPreview({ path: "skill:phantom-skill" });
  check(
    gone.status === 400 && /不在盘上/.test(String(gone.body?.error ?? "")),
    `盘上没有的名字被拒：${JSON.stringify(gone.body?.error)}`,
  );

  // ---- G. `/` 菜单里的技能行：「查看」（#799） ----------------------------
  log("G. `/` 菜单：技能行带查看");
  const menu = page.locator(".complete-pop");
  const menuRow = (name) =>
    menu.locator(".complete-row").filter({ has: page.locator(".complete-label", { hasText: name }) });
  const menuView = (name) => menuRow(name).locator("button.complete-view");

  // E 段留下的商店 sheet 还开着（D308：Esc 只收预览，商店留在那儿）。不关它输入框点不到。
  await page.keyboard.press("Escape");
  await until(async () => (await page.locator(".skill-sheet").count()) === 0, 5000, "商店关掉");

  // 内建行不带查看：`/model` 只命中内建（`/scoped-models` 也是内建）。
  await textarea.fill("");
  await textarea.click();
  await textarea.type("/model");
  await until(async () => (await menu.locator(".complete-row").count()) > 0, 8000, "`/model` 菜单");
  check((await menu.locator(".complete-view").count()) === 0, "内建行没有查看");

  // 模板行也不带查看：查询精确命中模板名，行在、按钮不在。
  await textarea.fill("");
  await textarea.click();
  await textarea.type("/to-notes");
  await until(async () => (await menuRow("/to-notes").count()) === 1, 8000, "`/to-notes` 模板行");
  check((await menu.locator(".complete-view").count()) === 0, "模板行没有查看");

  // 技能查询下列表全是技能行，每行都有查看。
  await textarea.fill("");
  await textarea.click();
  await textarea.type("/skill");
  await until(async () => (await menu.locator(".complete-row").count()) >= 3, 8000, "`/skill` 菜单");
  const rowsWithView = await menu.locator(".complete-row:has(.complete-view)").count();
  const skillRows = await menu.locator(".complete-row").count();
  check(rowsWithView === skillRows && skillRows === 3, `技能行都带查看：${rowsWithView}/${skillRows}`);

  await textarea.fill("");
  await textarea.click();
  await textarea.type("/skill:pan");
  await until(async () => (await menuRow("/skill:panel-skill").count()) === 1, 8000, "`/` 菜单列出 panel-skill");
  check((await menuRow("/skill:panel-skill").locator("button.complete-view").count()) === 1, "技能行有「查看」");
  check((await menuView("/skill:panel-skill").innerText()).trim() === "查看", "按钮写着查看");
  await page.screenshot({ path: path.join(SHOTS, "5-slash-menu.png") });

  // 看不算用：打开后输入框不动，菜单钉住（真失焦 400ms 也不关）
  await menuView("/skill:panel-skill").click();
  await until(
    async () => ((await viewerBody.innerText().catch(() => "")) || "").includes("面板正文标记-PANEL"),
    10000,
    "`/` 菜单的查看打开了 SKILL.md",
  );
  check((await menu.count()) === 1, "查看之后 `/` 菜单还开着");
  check(
    (await textarea.inputValue()) === "/skill:pan",
    `查看不改输入框：${JSON.stringify(await textarea.inputValue())}`,
  );
  await textarea.blur(); // 真失焦：预览面板占住了对话区，点 .msg 会先撞上它
  await sleep(400);
  check((await menu.count()) === 1, "失焦 400ms 后仍钉住");
  await page.screenshot({ path: path.join(SHOTS, "6-slash-pinned.png") });

  // 连续查看：预览换成第二个技能那份（替换，不是叠两个）
  await textarea.fill("");
  await textarea.click();
  await textarea.type("/skill:second");
  await until(async () => (await menuRow("/skill:second-skill").count()) === 1, 8000, "second-skill 行");
  await menuView("/skill:second-skill").click();
  await until(
    async () => ((await viewerBody.innerText().catch(() => "")) || "").includes("第二个正文标记-SECOND"),
    10000,
    "预览换成 second-skill",
  );
  check((await page.locator(".viewer").count()) === 1, "预览只有一扇，换掉了上一份");
  check((await menu.count()) === 1, "连看第二个时菜单仍钉住");

  // 预览自己的「←」能退回上一份（历史栈照旧走 pushStep）：连看两份之后退回去还是第一份的正文。
  await page.locator(".viewer .viewer-nav button").first().click();
  await until(
    async () => ((await viewerBody.innerText().catch(() => "")) || "").includes("面板正文标记-PANEL"),
    10000,
    "「←」退回 panel-skill",
  );
  check((await menu.count()) === 1, "点预览的「←」不会把钉住的菜单收掉");

  // 打字解除钉住：这之后失焦 150ms 就该关
  await textarea.click();
  await textarea.type("x");
  await textarea.blur();
  await until(async () => (await menu.count()) === 0, 5000, "打字解除钉住后，失焦即关");

  // 盘上没有的那个：查看置灰、有说明、点了不动输入框
  await textarea.fill("");
  await textarea.click();
  await textarea.type("/skill:pha");
  await until(async () => (await menuRow("/skill:phantom-skill").count()) === 1, 8000, "phantom 行");
  check(await menuView("/skill:phantom-skill").isDisabled(), "phantom-skill 的查看置灰");
  check(
    (await menuView("/skill:phantom-skill").getAttribute("title")) === "扩展提供的技能，本机没有它的 SKILL.md",
    "置灰时说明原因",
  );
  // 真点一下：`disabled` 的按钮既不派发鼠标事件、也不往祖先合成一遍 —— 但它下面的
  // `.complete-row` 绑着 `pickComplete`（点行 = 使用）。这一条钉住「点置灰的查看不会被当成使用」。
  const greyBox = await menuView("/skill:phantom-skill").boundingBox();
  check(greyBox !== null, "置灰的查看算得出点击位置");
  const cx = greyBox.x + greyBox.width / 2;
  const cy = greyBox.y + greyBox.height / 2;
  // 先确认那一点下面真是那枚置灰的按钮 —— 否则「点了没变」可能只是点空了，假绿。
  const hit = await page.evaluate(
    ({ x, y }) => {
      const e = document.elementFromPoint(x, y);
      return e ? `${e.tagName.toLowerCase()}.${e.className}` : "null";
    },
    { x: cx, y: cy },
  );
  check(hit.includes("complete-view"), `点击位置下面是置灰的查看按钮：${hit}`);
  await page.mouse.click(cx, cy);
  await sleep(300);
  check((await textarea.inputValue()) === "/skill:pha", "点置灰的查看没有动输入框");
  await page.screenshot({ path: path.join(SHOTS, "7-slash-grey.png") });

  // 行本身还是「使用」：点名字就把命令插进输入框
  await textarea.fill("");
  await textarea.click();
  await textarea.type("/skill:pan");
  await until(async () => (await menuRow("/skill:panel-skill").count()) === 1, 8000, "再列 panel-skill");
  await menuRow("/skill:panel-skill").locator(".complete-label").click();
  await until(async () => (await textarea.inputValue()) === "/skill:panel-skill ", 3000, "点行 = 使用");
  check((await menu.count()) === 0, "选完之后菜单关掉");

  // 钉住状态下 Esc 也能关
  await textarea.fill("");
  await textarea.click();
  await textarea.type("/skill:pan");
  await until(async () => (await menuRow("/skill:panel-skill").count()) === 1, 8000, "第三次列 panel-skill");
  await menuView("/skill:panel-skill").click();
  await until(async () => (await menu.count()) === 1, 3000, "菜单还开着");
  await page.keyboard.press("Escape");
  await until(async () => (await menu.count()) === 0, 3000, "Esc 关掉钉住的菜单");

  // 看不算用：连着看了两份 SKILL.md，两个技能的计数都还是 0。
  const usageAfterViews = fs.existsSync(usageFile) ? JSON.parse(fs.readFileSync(usageFile, "utf8")) : {};
  for (const name of ["panel-skill", "second-skill"]) {
    check(
      (Number(usageAfterViews[name]?.count) || 0) === 0,
      `看不算用：${name} ${JSON.stringify(usageAfterViews[name] ?? null)}`,
    );
  }

  await ctx.close();
} catch (e) {
  failed = true;
  console.error("  FAIL", e?.message ?? e);
  if (bridgeOut.length) console.error(bridgeOut.join("").slice(-2000));
} finally {
  await browser?.close();
  bridge.kill();
}

if (failed) {
  console.error("\nskill-view-ui: FAILED");
  process.exit(1);
}
console.log(`\nskill-view-ui: ok — 截图在 ${SHOTS}`);
