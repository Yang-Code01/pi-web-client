/**
 * Probe：评审面板的「评什么」不许串会话。
 *
 * 用户报的样子：在会话 A 里把 PR 号填成 `#661`（或从链接卡上带过来），切到会话 B（另一个仓库）
 * 打开右栏第四颗页签，那个格里还是 `#661` —— 点「开始评审」就会去评 B 目录里的 661 号，
 * 而这个号属于 A。号、范围、分支、提交都是**这一次会话要评的东西**，换会话就得从默认值开始。
 *
 * 同一类毛病的第二处：**评审用的模型**。A 里挑过评审模型 X，切到 B 挑成 Y，再回 A ——
 * 面板上是 Y。模型是「这个会话拿什么去评」，跟号、范围一样属于会话，切走再回来要记得自己那个，
 * 别的会话挑什么不许带过来。
 *
 * 验的全是外部行为（真桥 + 假 gh + 真 Chromium）：
 *   1. A 里填好号，框里是 `#661`（基线：这一段路本身是通的）；
 *   2. 切到 B 的会话，再打开评审页签 → 框是空的；
 *   3. 没号时「开始评审」是灰的（人点不下去），桥上也没收到 review.run；
 *   4. A 里挑评审模型（走「模型与思考」弹层的 pick 模式）→ chip 换成挑中的那个；
 *   5. 切到 B：chip 必须是「默认模型」；B 也挑一个（与 A 不同）；
 *   6. 回到 A：chip 还是 A 自己挑的那个。
 *
 * Run: npm run build:bridge && npm run build:web && npm run probe:review-session（没装 playwright 时给 PW_PATH）
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();
const PORT = Number(process.env.PI_WEB_PORT ?? 7885);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(REPO, ".scratch", "review-session-leak-probe");
const STATE = path.join(ROOT, "state");
const SESSIONS = path.join(ROOT, "sessions");
const WORK_A = path.join(ROOT, "work-a");
const WORK_B = path.join(ROOT, "work-b");
const SID_A = "zz-leak-a";
const SID_B = "zz-leak-b";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, label) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${label}`);
}

let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

// ---------------------------------------------------------------- fixtures

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, SESSIONS, WORK_A, WORK_B]) fs.mkdirSync(d, { recursive: true });

const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true });
for (const [dir, remote] of [
  [WORK_A, "git@github.com:acme/widgets.git"],
  [WORK_B, "git@github.com:acme/gadgets.git"],
]) {
  git(dir, "init", "-q");
  git(dir, "remote", "add", "origin", remote);
  fs.writeFileSync(path.join(dir, "a.txt"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "init");
}

/** 两条会话，两个仓库：B 的目录里不该出现 A 的 PR 号。 */
const at = new Date().toISOString();
for (const [sid, cwd, name] of [
  [SID_A, WORK_A, "leak probe A"],
  [SID_B, WORK_B, "leak probe B"],
]) {
  const dir = path.join(SESSIONS, `--${sid}--`);
  fs.mkdirSync(dir, { recursive: true });
  const rows = [
    { type: "session", version: 3, id: sid, timestamp: at, cwd },
    {
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: at,
      message: { role: "user", content: [{ type: "text", text: `${name} 的第一句` }] },
    },
    { type: "session_info", id: "n1", parentId: "m1", timestamp: at, name },
  ];
  fs.writeFileSync(path.join(dir, `${sid}.jsonl`), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
}

const fakeGh = path.join(REPO, "bridge", "tests", "fixtures", "fake-gh.mjs");

// ---------------------------------------------------------------- 桥

const out = [];
// 从 pi 里跑探针时，父进程的「我在某个会话里」标记会漏给桥：`PI_HOST_LINK` 让它一起来就去连那个
// 生产壳的命名管道，握不上手就 exit 1（探针只能看到「timeout waiting for bridge healthz」）。
// 探针的桥必须是独立的一份：跟 bridge/src/paths.ts 的 `piChildEnv()` 一样剥掉这些标记。
const cleanEnv = () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key === "PI_HOST_LINK") delete env[key];
    else if (key.startsWith("PI_WEB_")) delete env[key];
    else if (/^PI_(CODING_AGENT|SESSION_ID$|SESSION_FILE$|MODEL$|PROVIDER$|REASONING_LEVEL$|SDK_)/.test(key))
      delete env[key];
  }
  return env;
};
const bridge = spawn(process.execPath, ["bridge/dist/index.js"], {
  cwd: REPO,
  env: {
    ...cleanEnv(),
    PI_WEB_PORT: String(PORT),
    PI_WEB_STATE: STATE,
    PI_WEB_TUNNEL: "0",
    // 刚起的实例会弹「更新日志」，它会盖住页面、把点击吃掉（探针里没有真人去关它）。
    PI_WEB_WHATS_NEW: "0",
    // 只从 fixture 目录列会话；不碰用户真的会话目录。
    PI_CODING_AGENT_SESSION_DIR: SESSIONS,
    // 假 gh：`pr list` 直接失败（这个探针不看列表，只要它别去打网络、别动真登录态）。
    PI_WEB_GH_JS: fakeGh,
    // 必须有账号：假 gh 不带账号时 `auth status` 只印「Logged in to github.com」，
    // 解析出来是 0 个账号 = 未登录，评审面板会在探测回来的那一刻把 PR 输入框换成登录卡，
    // 探针就得和这次重画抢时间（实测 10 次里有 3 次在输入途中被换掉）。
    FAKE_GH_ACCOUNTS: JSON.stringify([{ login: "probe", active: true }]),
  },
  stdio: ["ignore", "pipe", "pipe"],
});
bridge.stdout.on("data", (b) => out.push(String(b)));
bridge.stderr.on("data", (b) => out.push(String(b)));

async function login() {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 20000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 25000, "bridge healthz");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const res = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  if (!res.ok) throw new Error(`登录失败 HTTP ${res.status}`);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}

const chipTitle = async (page) => (await page.locator(".rv-model").first().getAttribute("title")) ?? "";

/**
 * 评审面板那颗模型 chip → 「模型与思考」弹层（pick 模式）→ 点一行 → 「用这个模型」。
 *
 * 行的 `data-id` 只有模型 id、不含 provider，而这个弹层自己就是按 id 认「使用中」的 —— 所以
 * 「这次挑的和上次不是同一个」只能拿 chip 的 `title`（`provider/id`）判断：`avoidTitle` 是上一次
 * 挑出来的那个，命中就换下一行；全表都是它，就明说挑不出来（那台机器的列表里确实只有一个模型）。
 */
const pickModelRow = async (page, avoidTitle = "") => {
  const openSheet = async () => {
    await page.locator(".rv-model").first().click();
    await page.locator(".model-sheet").waitFor({ timeout: 20000 });
  };
  await openSheet();
  const rows = page.locator(".model-sheet .pm-row");
  try {
    await rows.first().waitFor({ timeout: 20000 });
  } catch (err) {
    // 不吞原始的等待失败：模型目录没到 / 弹层没起来，原因就写在这句话里。
    throw new Error(`模型行没出来（${await rows.count()} 行）：${err?.message ?? err}`);
  }
  const n = await rows.count();
  for (let i = 0; i < n; i += 1) {
    if (i > 0) await openSheet();
    await rows.nth(i).click();
    await page.locator(".model-sheet .st-foot .btn.primary").click();
    await until(async () => (await page.locator(".model-sheet").count()) === 0, 10000, "model sheet closed");
    const title = await chipTitle(page);
    if (title && title !== avoidTitle) return title;
  }
  throw new Error(`模型列表里挑不出第二个不同的模型（${n} 行都落在 ${avoidTitle || "空"}）`);
};

const openReviewTab = async (page) => {
  const tab = page.locator('.exec-tabs button[data-exec-tab="review"]');
  await tab.waitFor({ timeout: 20000 });
  await tab.click();
  await page.locator(".review").waitFor({ timeout: 20000 });
};

const openSession = async (page, id) => {
  await page.locator(`.session-card[data-id="${id}"]`).click();
  await until(
    async () => (await page.locator(`.session-card.active[data-id="${id}"]`).count()) === 1,
    20000,
    `session ${id} active`,
  );
};

let browser = null;
try {
  const cookie = await login();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));

  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await until(async () => (await page.locator(".session-card").count()) >= 2, 30000, "two session cards");

  // ------------------------------------------------ 1) A 里填号：框里是 #661
  await openSession(page, SID_A);
  await openReviewTab(page);
  const input = page.locator(".rv-prq").first();
  await input.waitFor({ timeout: 20000 });
  // 真实逐键输入（不再直接塞 value 绕过重画）：第一下就会打开下拉、整栏重画一次。
  // 焦点接回输入框时若不还原光标，新节点一聚焦就会全选，下一个字把刚才的字整段替换 ——
  // 实测打 "661" 只剩 "61"（D485）。这条路径本身就是回归守卫：值不对就是又丢字了。
  await input.focus();
  await page.keyboard.type("661", { delay: 80 });
  await sleep(150);
  const typed = await input.inputValue();
  check("逐字打 661：一个字都不被吞掉", typed === "661", typed);
  await page.evaluate(() => {
    document.querySelector(".rv-prq").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await until(async () => (await input.inputValue()) === "#661", 8000, "PR #661 selected");
  check("A 里填好号：框里显示 #661", (await input.inputValue()) === "#661", await input.inputValue());

  // ------------------------------------------------ 2) 切到 B：那个格必须是空的
  await openSession(page, SID_B);
  await openReviewTab(page);
  const inputB = page.locator(".rv-prq").first();
  await inputB.waitFor({ timeout: 20000 });
  // 面板可能晚一拍重画（review.get 先到、refs 后到）：给它一小会儿，但**不许**一直等下去 ——
  // 串了就永远等不到。
  await until(async () => (await inputB.inputValue()) === "", 4000, "PR box cleared").catch(() => {});
  check("切到另一个会话：PR 号不该跟过来", (await inputB.inputValue()) === "", await inputB.inputValue());

  // ------------------------------------------------ 3) 没号就开不了跑：按钮就是灰的，桥收不到任何东西
  const runBtn = page.locator(".rv-run").first();
  await runBtn.waitFor({ timeout: 20000 });
  check("没号时「开始评审」是灰的（人点不下去）", await runBtn.isDisabled(), "");
  // 跑落在 review/jobs 里；review/<repo>/<session>.json 是「评什么」的存档，填号就会建，不能当跑。
  const jobsDir = path.join(STATE, "review", "jobs");
  const runs = fs.existsSync(jobsDir) ? fs.readdirSync(jobsDir) : [];
  check("桥上没收到 review.run（没拿 A 的号去评 B）", runs.length === 0, runs.join(","));

  // ------------------------------------------------ 4) A 里挑评审模型
  await openSession(page, SID_A);
  await openReviewTab(page);
  await page.locator(".rv-model").first().waitFor({ timeout: 20000 });
  // 没挑过时 title 是「用设置里的默认模型」那句（不是空串）：拿它自己当基准，别写死译文。
  const noPick = await chipTitle(page);
  const titleA = await pickModelRow(page, noPick);
  check("A 里挑完评审模型：chip 换成挑的那个", titleA !== noPick && titleA.length > 0, `${noPick} → ${titleA}`);

  // ------------------------------------------------ 5) 切到 B：模型不许跟过来
  await openSession(page, SID_B);
  await openReviewTab(page);
  await sleep(300);
  const titleB = await chipTitle(page);
  check("切到另一个会话：评审模型不该跟过来", titleB === noPick, `B 是 ${titleB}，没挑过应当是 ${noPick}`);

  // B 挑成另一个模型 —— 这才是「别的会话切了模型」那一步。
  const titleB2 = await pickModelRow(page, titleA);
  check("B 挑的是另一个模型（拿它去试串不串）", titleB2 !== titleA, `${titleA} vs ${titleB2}`);

  // ------------------------------------------------ 6) 回到 A：还是 A 自己那个
  await openSession(page, SID_A);
  await openReviewTab(page);
  await sleep(300);
  const back = await chipTitle(page);
  check("回到 A：评审模型还是 A 自己挑的那个", back === titleA, `现在是 ${back}，应当是 ${titleA}`);

  await page.screenshot({ path: path.join(ROOT, "review-session-leak.png") }).catch(() => {});
  await context.close();
} catch (err) {
  failures++;
  console.log(`FAIL 探针中断 — ${err?.message ?? err}`);
  console.log(out.join("").slice(-2500));
} finally {
  await browser?.close().catch(() => {});
  bridge.kill();
}

if (failures) {
  console.error(`\n${failures} 项失败`);
  process.exit(1);
}
console.log("\n全部通过");
