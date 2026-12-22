/**
 * Probe：内网通 PR 卡「代码评审」找不到同仓库会话时 —— 弹标准「开新会话」弹层 → 默认名 RV-分支、
 * 默认目录按仓库名从已知目录预选 → 建好后输入框预填 /skill:code-review + PR 信息（只填不发），
 * 以及取消、已有会话老路不变、独立标签页 0 会话深链接手。
 *
 * 真桥（隔离 state / agent / 播种内网通状态）+ 真 Chromium：
 *  - 主界面的内网通弹层里点 PR 卡右缘「代码评审」→ 卡片 PR 信息还在路上时先出「等 PR 信息…」，
 *    取回后弹 `.sheet.new-sheet`，名字框 `RV-feat/gh-card`，默认目录命中最近目录里同名那份；
 *  - 关闭 / Esc 取消：回主界面、没建会话、输入框不预填；
 *  - 再点「新会话」：建好后 composer 值恰为预填文案、聊天里没有这条用户消息（没自动发）；
 *    等 pi 启动完按 Enter 才出现 `.msg.user`；
 *  - 已有同仓库会话时老路：切到那个会话、右栏「代码评审」选中且 PR 号 `#661`，不弹新会话层；
 *  - 独立标签页 `?review=…` 深链：0 条会话也能弹层（不再等 30 秒 / 不弹红字），地址栏参数被抹掉。
 *
 * Run: npm run build && node probes/peer-review-new-session.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const BRIDGE = path.join(REPO, "bridge", "dist", "index.js");
const DIST = path.join(REPO, "web", "dist");
const ROOT = path.join(REPO, ".scratch", "peer-review-new-session-probe");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const PEER_STATE = path.join(ROOT, "peer");
const WORK = path.join(ROOT, "work", "acme", "widgets");
const SHOTS = path.join(ROOT, "shots");

const PORT = Number(process.env.PI_WEB_PORT ?? 7897);
const PEER_PORT = Number(process.env.PI_PEER_TEST_PORT ?? 17767);
const BASE = `http://127.0.0.1:${PORT}`;
const ME = "11111111-2222-7333-8444-555555555555";
const FRIEND = "66666666-7777-7888-8999-aaaaaaaaaaaa";
const REPO_SLUG = "acme/widgets";
const PR_NO = 661;
const PR_URL = `https://github.com/${REPO_SLUG}/pull/${PR_NO}`;
const BRANCH = "feat/gh-card";
const PR_TITLE = "链接卡上加一颗「代码评审」";
const EXPECTED_PREFILL = `/skill:code-review\n\n仓库：${REPO_SLUG}；PR #${PR_NO} ${PR_TITLE}（${BRANCH} → main）\n${PR_URL}`;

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
    await sleep(120);
  }
  throw new Error(`timeout waiting for ${label}`);
}

let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

// ---------------------------------------------------------------- 种子：内网通状态 + 同名目录

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, AGENT, WORK, PEER_STATE, path.join(PEER_STATE, "history"), SHOTS])
  fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(PEER_STATE, "nodeId"), `${ME}\n`);
fs.writeFileSync(
  path.join(PEER_STATE, "config.json"),
  JSON.stringify({
    port: PEER_PORT,
    nickname: "探针自己",
    bind: "127.0.0.1",
    hidden: true,
    dnd: true,
    pauseFiles: true,
  }),
);
const at = Date.now() - 60_000;
const from = { nodeId: FRIEND, nickname: "老李", hostname: "li-pc", port: 17999 };
const entries = [
  {
    id: "e1",
    at,
    from,
    to: { kind: "node", id: ME },
    kind: "text",
    text: `看看这个 ${PR_URL} 要不要一起做`,
  },
];
fs.writeFileSync(
  path.join(PEER_STATE, "history", `${FRIEND}.jsonl`),
  `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`,
);

// ---------------------------------------------------------------- 桥

const out = [];
const env = { ...process.env };
delete env.PI_HOST_LINK;
delete env.PI_HOST_PID;
const bridge = spawn(process.execPath, [BRIDGE], {
  cwd: REPO,
  env: {
    ...env,
    PI_WEB_PORT: String(PORT),
    PI_WEB_STATE: STATE,
    PI_WEB_ROOT: DIST,
    PI_WEB_TUNNEL: "0",
    PI_WEB_WHATS_NEW: "0",
    PI_WEB_NO_EXT: "1",
    PI_AGENT_DIR: AGENT,
    PI_PEER_STATE: PEER_STATE,
    PI_PEER_PORT: String(PEER_PORT),
    PI_PEER_ANNOUNCE_PORT: String(PEER_PORT + 1),
    PI_PEER_GROUP: "239.255.42.199",
    PI_PEER_BIND: "127.0.0.1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
bridge.stdout.on("data", (b) => out.push(String(b)));
bridge.stderr.on("data", (b) => out.push(String(b)));

async function login() {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 20000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`)).ok, 25000, "healthz");
  const pass = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();
  const res = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: pass }),
  });
  if (!res.ok) throw new Error(`login failed HTTP ${res.status}`);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}

const pullRow = {
  number: PR_NO,
  title: PR_TITLE,
  draft: false,
  author: "acme",
  head: BRANCH,
  headRepo: REPO_SLUG,
  base: "main",
  updatedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
  url: PR_URL,
  additions: 105,
  deletions: 21,
  changedFiles: 2,
};

let browser = null;
try {
  const cookie = await login();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  // 最近用过的目录里放一份末节叫 widgets 的目录：弹层的默认目录应该命中它。
  await context.addInitScript((dir) => {
    try {
      if (!localStorage.getItem("pi.recentCwds")) localStorage.setItem("pi.recentCwds", JSON.stringify([dir]));
    } catch {
      /* about:blank */
    }
  }, WORK);

  // 卡片 PR 信息请求可以被按住，用来验「等 PR 信息…」那一拍。
  let holdCard = false;
  let cardHeld = false;
  let resolveCardHeld = null;
  let resolveCardGate = null;
  const cardGate = new Promise((r) => (resolveCardGate = r));
  await context.route("**/api/github/card*", async (route) => {
    const url = new URL(route.request().url());
    const number = Number(url.searchParams.get("number")) || PR_NO;
    if (holdCard) {
      holdCard = false;
      cardHeld = true;
      resolveCardHeld?.();
      await cardGate;
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ok: true, pull: { ...pullRow, number } }),
    });
  });

  const errors = [];
  const composer = (page) => page.evaluate(() => document.querySelector(".composer textarea")?.value ?? "");
  const openPeerSheet = async (page) => {
    await page.click('[data-act="peer"]');
    await page.waitForSelector(".peer-sheet .peer-frame", { timeout: 15000 });
    const frame = page.frameLocator(".peer-sheet .peer-frame");
    await frame.locator(`.row[data-id="${FRIEND}"]`).first().waitFor({ timeout: 25000 });
    // 外层 #app 有 zoom，Playwright 在 iframe 里的命中测试会被带偏（同 peer-badge-read.mjs）：
    // 用 dispatch 走同一个 click 处理函数。
    await frame.locator(`.row[data-id="${FRIEND}"]`).first().dispatchEvent("click");
    return frame;
  };

  // ------------------------------------------------ 1) 独立标签页深链：0 条会话也能弹新会话层
  const deepPage = await context.newPage();
  deepPage.on("pageerror", (e) => errors.push(`deep: ${e.message}`));
  const deepQs = new URLSearchParams({
    review: REPO_SLUG,
    number: String(PR_NO),
    head: BRANCH,
    branch: BRANCH,
    title: PR_TITLE,
    base: "main",
  });
  await deepPage.goto(`${BASE}/?${deepQs}`, { waitUntil: "domcontentloaded" });
  await deepPage.waitForSelector(".sheet.new-sheet", { timeout: 30000 });
  check("深链 0 条会话也弹出新会话弹层", (await deepPage.locator(".sheet.new-sheet").count()) === 1, "");
  check("深链参数已从地址栏抹掉", !new URL(deepPage.url()).searchParams.has("review"), deepPage.url());
  check(
    "深链弹层默认名是 RV-分支名",
    (await deepPage.locator(".sheet.new-sheet input.ns-name").inputValue()) === "RV-feat/gh-card",
    await deepPage.locator(".sheet.new-sheet input.ns-name").inputValue(),
  );
  check(
    "深链弹层默认目录命中同名目录",
    (await deepPage.locator(".sheet.new-sheet .ns-where").innerText()).includes("widgets"),
    await deepPage.locator(".sheet.new-sheet .ns-where").innerText(),
  );
  await deepPage.locator(".sheet.new-sheet .sheet-head .btn", { hasText: "关闭" }).click();
  await until(async () => (await deepPage.locator(".sheet.new-sheet").count()) === 0, 5000, "deep dialog closed");
  await deepPage.close();

  // ------------------------------------------------ 2) 主界面打开内网通 → 无同仓库会话：先等 PR 信息 → 弹层 → 取消
  const appPage = await context.newPage();
  appPage.on("pageerror", (e) => errors.push(`app: ${e.message}`));
  await appPage.goto(BASE, { waitUntil: "domcontentloaded" });
  await appPage.waitForSelector('[data-act="peer"]', { timeout: 25000 });
  await until(async () => (await appPage.locator(".session-card").count()) === 0, 10000, "no sessions yet");

  holdCard = true;
  const frame = await openPeerSheet(appPage);
  await frame.locator(".ghcard .ghlink-review").waitFor({ timeout: 25000 });
  await until(async () => cardHeld, 15000, "PR card info requested");
  await frame.locator(".ghcard .ghlink-review").first().dispatchEvent("click");
  await until(
    async () => (await frame.locator(".ghlink-review").first().innerText()) === "等 PR 信息…",
    5000,
    "waiting label",
  );
  check("PR 信息没回来时评审钮显示等 PR 信息…", true, "");
  check("等待期间评审钮被禁用", await frame.locator(".ghlink-review").first().isDisabled(), "");
  check("等待期间还没弹新会话层", (await appPage.locator(".sheet.new-sheet").count()) === 0, "");
  resolveCardGate();
  await appPage.waitForSelector(".sheet.new-sheet", { timeout: 15000 });
  check("PR 信息取回后弹出新会话弹层", (await appPage.locator(".sheet.new-sheet").count()) === 1, "");
  check("弹层替换了内网通面板", (await appPage.locator(".peer-sheet").count()) === 0, "");
  const nameVal = await appPage.locator(".sheet.new-sheet input.ns-name").inputValue();
  check("弹层默认名是 RV-分支名（保留斜杠）", nameVal === "RV-feat/gh-card", nameVal);
  const where = await appPage.locator(".sheet.new-sheet .ns-where").innerText();
  check("弹层默认目录命中最近目录里同名那份", where.includes("widgets"), where);

  await appPage.locator(".sheet.new-sheet .sheet-head .btn", { hasText: "关闭" }).click();
  await until(async () => (await appPage.locator(".sheet.new-sheet").count()) === 0, 5000, "dialog closed");
  check("取消后没建出会话", (await appPage.locator(".session-card").count()) === 0, "");
  check("取消后输入框没预填", (await composer(appPage)) === "", await composer(appPage));

  // ------------------------------------------------ 3) 再点一次评审 → 新建会话 → 输入框预填、不自动发送
  const frame2 = await openPeerSheet(appPage);
  await frame2.locator(".ghcard .ghlink-review").waitFor({ timeout: 25000 });
  await until(
    async () => ((await frame2.locator(".ghlink-title").first().textContent()) ?? "").includes("链接卡"),
    15000,
    "card title hydrated",
  );
  await frame2.locator(".ghcard .ghlink-review").first().dispatchEvent("click");
  await appPage.waitForSelector(".sheet.new-sheet", { timeout: 15000 });
  await appPage.locator(".sheet.new-sheet .sheet-foot .btn.primary").click();
  await until(async () => (await appPage.locator(".sheet.new-sheet").count()) === 0, 60000, "session created");
  await until(async () => (await composer(appPage)) === EXPECTED_PREFILL, 20000, "composer prefilled");
  check("建好后输入框预填 /skill:code-review + PR 信息", true, "");
  check(
    "新会话名字沿用弹层的 RV-分支名",
    ((await appPage.locator(".topbar .title").innerText()) ?? "").includes("RV-feat/gh-card"),
    await appPage.locator(".topbar .title").innerText(),
  );
  check("预填后没有自动发送（聊天里没有这条用户消息）", (await appPage.locator(".msg.user").count()) === 0, "");
  check(
    "没有自动打开右栏代码评审页签",
    (await appPage.locator('.exec-tabs button[data-exec-tab="review"][aria-selected="true"]').count()) === 0,
    "",
  );
  await appPage.screenshot({ path: path.join(SHOTS, "peer-review-prefilled.png") }).catch(() => {});

  // 等 pi 启动完再按 Enter：发送得由用户触发。
  await until(async () => (await appPage.locator(".hint-status.starting").count()) === 0, 30000, "pi started");
  await appPage.locator(".composer textarea").press("Enter");
  await until(async () => (await appPage.locator(".msg.user").count()) >= 1, 15000, "sent user message");
  const sentText = await appPage.locator(".msg.user").first().innerText();
  check("按发送后这条预填文案才作为用户消息发出去", sentText.includes("acme/widgets"), sentText.slice(0, 120));

  // ------------------------------------------------ 4) 已有同仓库会话：老路不变
  const frame3 = await openPeerSheet(appPage);
  await frame3.locator(".ghcard .ghlink-review").waitFor({ timeout: 25000 });
  await frame3.locator(".ghcard .ghlink-review").first().dispatchEvent("click");
  await until(
    async () =>
      (await appPage.locator('.exec-tabs button[data-exec-tab="review"]').first().getAttribute("aria-selected")) ===
      "true",
    15000,
    "review tab selected",
  );
  check("已有同仓库会话：不弹新会话层", (await appPage.locator(".sheet.new-sheet").count()) === 0, "");
  await appPage.locator(".rv-prq").first().waitFor({ timeout: 8000 });
  check(
    "已有同仓库会话：右栏代码评审填好 PR 号",
    (await appPage.locator(".rv-prq").first().inputValue()) === "#661",
    await appPage.locator(".rv-prq").first().inputValue(),
  );

  check("全程没有页面报错", errors.length === 0, errors.join(" / "));
} catch (err) {
  failures++;
  console.log("FAIL 探针中断：", err?.message ?? err);
  console.log(out.join("").split("\n").slice(-30).join("\n"));
} finally {
  await browser?.close().catch(() => {});
  bridge.kill();
}

console.log(failures === 0 ? "\n全部通过" : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
