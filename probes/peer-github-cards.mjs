/**
 * Probe：#808 / #961 —— 内网通里的 PR / issue 链接折成卡：气泡里有，混合消息里也有；
 * 点开是本页的详情弹层，右缘那颗「代码评审」把号交给主界面。
 *
 * 真桥 + 真 Chromium + 一份**播种好的** peer state（`PI_PEER_STATE` 指到临时目录：
 * `nodeId` / `config.json` / `history/<对方>.jsonl` 都是探针自己写的），不需要第二份实例。
 * 卡的标题与详情由 `page.route` 顶（与 `github-card-review.mjs` 同一个口径：这一层不验真网络）。
 *
 * 验的是外部行为：
 *   1. 对方发的 PR / issue 链接各出一张卡，标题 / 状态取到；
 *   2. 只写裸号（没有 URL）不出卡 —— 内网通没有会话仓库可补，不猜；
 *   3. 自己发的气泡也出卡；
 *   4. 卡上文案是弹层版（「点开看详情」），不是右栏版（「在右栏里看」）；
 *   5. 点卡 → 本页 `.modal.ghdetail`，里面是聊天右栏同一份报告（文件 / checks / 讨论），
 *      弹层是滚动容器、宽度不再是 `.modal` 那 460px；
 *   6. 点卡不会被气泡的「点击复制全文」吃掉；
 *   7. 折叠的长消息里卡一直露着（折的只是正文）；
 *   8. Esc 关掉弹层，`#layer` 清空；
 *   9. issue 卡点开画 issue 详情，且没有「交给当前会话 / 新会话」（内网通没有会话可交接）；
 *  10. **混合消息**（一条里既有字又有附件）里的链接：整段就是一个 GitHub 链接时文字被卡替掉，
 *      夹在正文里时文字留着、卡追加；两种情况下链接都得看得见（下划线 + 强调色）；
 *  11. 卡右缘有「代码评审」钮，说明指向主界面；嵌在父页里时点它 → 父页收到 `pi-review-open`
 *      （不发新标签、也不顺带开详情弹层）；
 *  12. 独立标签页那条路的深链 `?review=…` 会被主界面取走（不在地址栏留着、不报错）。
 *
 * Run: npm run build && PW_PATH=<playwright> node probes/peer-github-cards.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();
const PORT = Number(process.env.PI_WEB_PORT ?? 7884);
const PEER_PORT = Number(process.env.PI_PEER_TEST_PORT ?? 17765);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(REPO, ".scratch", "peer-gh-probe");
const STATE = path.join(ROOT, "state");
const SESSIONS = path.join(ROOT, "sessions");
const PEER_STATE = path.join(ROOT, "peer");
const SHOTS = path.join(REPO, ".scratch", "shots");

const ME = "11111111-2222-7333-8444-555555555555";
const FRIEND = "66666666-7777-7888-8999-aaaaaaaaaaaa";
const PR = "https://github.com/acme/widgets/pull/661";
const ISSUE = "https://github.com/acme/widgets/issues/7";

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

// ---------------------------------------------------------------- peer 的种子状态

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, SESSIONS, PEER_STATE, path.join(PEER_STATE, "history"), SHOTS])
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
const mine = { nodeId: ME, nickname: "探针自己", hostname: "probe", port: PEER_PORT };
const text = (id, who, body, offset) => ({
  id,
  at: at + offset,
  from: who,
  to: { kind: "node", id: who.nodeId === ME ? FRIEND : ME },
  kind: "text",
  text: body,
});
const long = `这条先说点别的：${`正文很长，所以会折叠起来。`.repeat(120)}\n\n然后才是链接 ${PR}`;
/** 混合消息：一段文字 + 一个附件（截图里那种）。 */
const mixed = (id, who, html, offset) => ({
  id,
  at: at + offset,
  from: who,
  to: { kind: "node", id: who.nodeId === ME ? FRIEND : ME },
  kind: "mixed",
  parts: [
    { kind: "text", text: html },
    {
      kind: "file",
      fileId: `${id}-file`,
      file: {
        name: "CASPH30INC-18725_ケース書_海隆エビデンス.xlsx",
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        size: 6917823,
      },
    },
  ],
});
const entries = [
  text("e1", from, `看看这个 ${PR} 要不要一起做`, 0),
  // 裸号：内网通里没有「本会话仓库」，不该猜出一张卡来。
  text("e2", from, "顺带一提，PR：#661 已经合了", 1_000),
  text("e3", from, `还有个老 issue：${ISSUE}`, 2_000),
  // 自己发的也要出卡（群发 / 转述给自己看的那种）。
  text("e4", mine, `我刚提的：${PR}`, 3_000),
  // 长消息（会折叠）+ 自己发的链接：折的只是正文，卡一直露着。
  text("e5", mine, long, 4_000),
  // #961：混合消息（截图那种「一条里既有字又有附件」）里的 PR 链接。链接文字是 GitHub 的**页标题**
  // （从浏览器拖 / 复制标题过来就是这个形状）：整段就是一个链接，画成卡、不再重复那串标题。
  mixed(
    "e6",
    from,
    `<p><a href="${PR}/changes">CASPH30INC-18725 発注先担当者チェック by xchen · Pull Request #661 · acme/widgets</a><br></p>`,
    5_000,
  ),
  // 同一个链接夹在正文里：文字留着，卡追加在后面。
  mixed("e7", from, `<p>看下这个 <a href="${PR}">#661</a> 的两条改动</p>`, 6_000),
  // 链接文字是**自己写的话**（`[fix the crash](url)` 那种）：整段只有一个 GitHub 链接，但绝不能
  // 把这句话换成卡 —— 那是作者的解释，删掉就等于改了他的消息。
  mixed("e8", from, `<p><a href="${PR}">fix the crash</a></p>`, 7_000),
];
fs.writeFileSync(
  path.join(PEER_STATE, "history", `${FRIEND}.jsonl`),
  `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`,
);

// ---------------------------------------------------------------- 桥

const out = [];
const { PI_HOST_LINK: _hostLink, ...baseEnv } = process.env;
const bridge = spawn(process.execPath, ["bridge/dist/index.js"], {
  cwd: REPO,
  env: {
    ...baseEnv,
    PI_WEB_PORT: String(PORT),
    PI_WEB_STATE: STATE,
    PI_WEB_TUNNEL: "0",
    PI_WEB_WHATS_NEW: "0",
    PI_CODING_AGENT_SESSION_DIR: SESSIONS,
    // peer 子进程：state 指到临时目录，端口换掉，组播地址也换掉，不碰本机真在跑的那一份。
    // PI_PEER_STATE 三个都得给：漏了它 peer 会去读写真的 `~/.pi-peer`（播种的历史也就看不见了）。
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

const pullRow = {
  number: 661,
  title: "链接卡上加一颗「代码评审」",
  draft: false,
  author: "acme",
  head: "feat/gh-card",
  base: "main",
  updatedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
  url: PR,
  additions: 105,
  deletions: 21,
  changedFiles: 2,
};
const issueRow = {
  number: 7,
  title: "issue 卡片也要能点开预览",
  author: "acme",
  labels: [{ name: "enhancement", color: "a2eeef" }],
  comments: 1,
  updatedAt: new Date(Date.now() - 26 * 60_000).toISOString(),
  url: ISSUE,
};
const pullDetail = {
  ok: true,
  pull: pullRow,
  body: "把「在右栏打开」换成跟宿主走的那句。",
  state: "open",
  merged: false,
  mergedAt: null,
  mergeable: true,
  files: [
    { path: "web/src/github-cards.ts", status: "modified", additions: 88, deletions: 20, patch: "" },
    { path: "web/src/peer/main.ts", status: "modified", additions: 17, deletions: 1, patch: "" },
  ],
  checks: [
    { name: "web", state: "success" },
    { name: "bridge", state: "failure" },
  ],
  comments: [
    {
      kind: "issue",
      author: "bob",
      body: "弹层里能读到差量就行。",
      at: new Date(Date.now() - 9 * 60_000).toISOString(),
    },
  ],
};

let browser = null;

try {
  const cookie = await login();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: BASE }]);
  // 内网通嵌在主界面弹框里是常见用法（「新标签页」才是另一条路）。这一扇只当父页：
  // 记录 iframe 喊上来的每一句，用来验「交给主界面评审」那一帧。
  await context.route("**/probe-peer-host", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><meta charset="utf-8"><title>host</title>
<iframe id="f" src="/peer" style="width:1200px;height:900px"></iframe>
<script>window.__msgs = []; addEventListener("message", (e) => window.__msgs.push(e.data));</script>`,
    }),
  );
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));

  await page.route("**/api/github/card*", (route) => {
    const url = new URL(route.request().url());
    const number = Number(url.searchParams.get("number")) || 0;
    if (url.searchParams.get("kind") === "issue") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ ok: true, issue: { ...issueRow, number } }),
      });
    }
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        pull: { ...pullRow, number, title: number === 661 ? pullRow.title : `另一个 PR #${number}` },
      }),
    });
  });
  await page.route(/\/api\/github\/pr\?/, (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(pullDetail) }),
  );
  await page.route(/\/api\/github\/issue\?/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        kind: "issue",
        issue: issueRow,
        body: "现在点开直接跳浏览器，希望也能在弹层里读。",
        state: "open",
        stateReason: null,
        comments: [{ author: "bob", body: "同意。", at: new Date(Date.now() - 10 * 60_000).toISOString() }],
      }),
    }),
  );

  await page.goto(`${BASE}/peer`, { waitUntil: "domcontentloaded" });
  const row = page.locator(`.row[data-id="${FRIEND}"]`);
  await row.waitFor({ timeout: 30000 });
  await row.click();

  // ------------------------------------------------ 1) 卡片：谁发的都出，裸号不出
  await page.locator(".bub .ghlink").first().waitFor({ timeout: 20000 });
  // 卡是懒加载的（进视口才去问标题）。这一屏现在有混合消息，最早那条已经滚到视口上面 ——
  // 先把它滚进来，否则等的是一场永远不会来的回调（不是卡坏了）。
  await page.locator('.msg[data-id="e1"]').scrollIntoViewIfNeeded();
  const prCards = page.locator(".bub .ghlink", { hasText: "#661" });
  await until(
    async () => ((await prCards.first().locator(".ghlink-title").textContent()) ?? "").includes("代码评审"),
    15000,
    "pr card title",
  );
  const friendBub = page.locator(".msg", { hasText: "要不要一起做" });
  check(
    "对方发的 PR 链接出卡并取到标题",
    (await friendBub.locator(".ghlink").count()) === 1,
    `count=${await friendBub.locator(".ghlink").count()}`,
  );
  const issueCard = page.locator(".bub .ghlink", { hasText: "#7" });
  await until(async () => (await issueCard.count()) === 1, 15000, "issue card");
  check("issue 链接也出卡，标签画在卡上", (await issueCard.locator(".ghlink-labels .gh-label").count()) > 0, "");
  check("自己发的气泡也出卡（e4 + e5 两条 PR 卡）", (await prCards.count()) >= 2, `count=${await prCards.count()}`);

  // 裸号那条：气泡里有「#661」但没有 .ghlink。
  const bare = page.locator(".msg", { hasText: "PR：#661 已经合了" });
  check("只写裸号不出卡（没有会话仓库可补）", (await bare.locator(".ghlink").count()) === 0, "");

  // ------------------------------------------------ 2) 文案是弹层版，不是右栏版
  const title = (await prCards.first().getAttribute("title")) ?? "";
  check("卡的 title 用弹层文案", title.includes("打开") && !title.includes("右栏"), title);
  const meta = (await prCards.first().locator(".ghlink-meta").textContent()) ?? "";
  check("卡内提示也不说「右栏」", !meta.includes("右栏"), meta);

  // ------------------------------------------------ 3) 点开 PR 卡 → 本页弹层
  await page.screenshot({ path: path.join(SHOTS, "peer-gh-cards.png") });
  await prCards.first().click();
  const modal = page.locator(".modal.ghdetail");
  await modal.waitFor({ timeout: 15000 });
  check("点卡开的是本页弹层，不是新标签", (await context.pages().length) === 1, `pages=${context.pages().length}`);
  check("弹层标题写着仓库与号", ((await modal.locator("header").textContent()) ?? "").includes("acme/widgets#661"), "");
  await until(async () => (await modal.locator(".ghp-doc-title").count()) === 1, 15000, "detail painted");
  check(
    "弹层里是右栏那份报告：标题 / 文件 / checks / 讨论",
    (await modal.locator(".ghp-doc-title").textContent()) === pullRow.title,
    "",
  );
  check("文件行画出来了", (await modal.locator(".ghp-frow").count()) === 2, "");
  check("checks 计数在 kicker 里", ((await modal.locator(".ghp-kicker").textContent()) ?? "").includes("1/2"), "");
  check("讨论也列出来了", ((await modal.locator(".body").textContent()) ?? "").includes("差量"), "");
  const overflow = await modal.locator(".body").evaluate((el) => getComputedStyle(el).overflowY);
  check("弹层正文是个滚动容器（长 PR 不会顶出屏幕）", overflow === "auto", overflow);
  const box = await modal.evaluate((el) => el.getBoundingClientRect().width);
  check("弹层比 .modal 那 460px 宽", box > 600, `${Math.round(box)}px`);

  // 卡片不吃气泡的「点击复制全文」：弹层开的那一下，气泡没有换文案 / 没出复制提示。
  const toastShown = await page.locator(".toast.on").count();
  check("点卡没有触发「点击复制全文」", toastShown === 0, `toast=${toastShown}`);

  await page.screenshot({ path: path.join(SHOTS, "peer-gh-detail.png") });

  // ------------------------------------------------ 3b) 外壳：拖得动 / 能最大化 / 右下角能拉大小
  // 2026-12-08 用户报的正是这三样（`feat/peer-pr-card` 自己拼的 `.modal`，没接上 dialog-shell）。
  // 每一步都先判「元素还在、量得到几何」再动鼠标：这个探针要守的回归就是「外壳缺了一块」，
  // 缺了的时候应当逐条报红，而不是在 `.x` 上抛 TypeError 变成一句「探针中断」。
  const r0 = await modal.boundingBox();
  const hb = await modal.locator("header").boundingBox();
  check("弹层与标题栏量得到几何", r0 !== null && hb !== null, `modal=${r0 !== null} header=${hb !== null}`);
  let dragged = r0;
  if (r0 && hb) {
    await page.mouse.move(hb.x + 30, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + 150, hb.y + hb.height / 2 + 40, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(80);
    const r1 = await modal.boundingBox();
    check(
      "顶栏拖动整扇窗",
      r1 !== null && Math.abs(r1.x - r0.x - 120) <= 3 && Math.abs(r1.y - r0.y - 40) <= 3,
      r1 ? `Δ ${Math.round(r1.x - r0.x)},${Math.round(r1.y - r0.y)}` : "量不到几何",
    );
    if (r1) dragged = r1;
  } else {
    check("顶栏拖动整扇窗", false, "量不到几何");
  }
  // `.modal-acts` 里同时装着「关掉」：只数按钮个数的话，最大化漏挂时这条照样绿，
  // 接着一点就点到关闭、红会落在后面「量不到几何」上，报的位置和原因都对不上。按 aria-label 认人。
  const maxBtn = modal.locator(".modal-acts button").first();
  const firstBtnLabel = (await maxBtn.count()) === 1 ? ((await maxBtn.getAttribute("aria-label")) ?? "") : "";
  const hasMax = firstBtnLabel === "最大化";
  check("标题栏有最大化按钮", hasMax, firstBtnLabel ? `第一颗=${firstBtnLabel}` : "没有按钮");
  if (hasMax) {
    await maxBtn.click();
    await page.waitForTimeout(200);
    const vp = page.viewportSize();
    const rMax = await modal.boundingBox();
    check(
      "最大化铺满视口",
      vp !== null && rMax !== null && rMax.width >= vp.width - 24 && rMax.height >= vp.height - 24,
      rMax && vp ? `${Math.round(rMax.width)}×${Math.round(rMax.height)} / 视口 ${vp.width}×${vp.height}` : "量不到",
    );
    await maxBtn.click();
    await page.waitForTimeout(200);
    const rBack = await modal.boundingBox();
    check(
      "还原回最大化前的位置",
      rBack !== null && dragged !== null && Math.abs(rBack.x - dragged.x) <= 3 && Math.abs(rBack.y - dragged.y) <= 3,
      "",
    );
  } else {
    // 没有按钮 = 外壳没接上：后两条（铺满 / 还原）无从谈起，明确记红而不是静默跳过。
    check("最大化铺满视口", false, "没有最大化按钮");
    check("还原回最大化前的位置", false, "没有最大化按钮");
  }
  const grip = modal.locator(".win-grip");
  const hasGrip = (await grip.count()) === 1;
  check("右下角有抓手", hasGrip, "");
  const gb = hasGrip ? await grip.boundingBox() : null;
  if (gb) {
    await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
    await page.mouse.down();
    await page.mouse.move(gb.x + gb.width / 2 + 80, gb.y + gb.height / 2 + 60, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(80);
    const rResized = await modal.boundingBox();
    const vpNow = page.viewportSize();
    // 宽度跟着鼠标走；高度已被拖到靠下，只剩那么多空间（`fitSize` 按「当前位置还能长多少」夹），
    // 所以这里验的是「不会拉出视口」，而不是死盯高了多少。
    check(
      "抓手拉大改宽高且不出视口",
      rResized !== null &&
        dragged !== null &&
        rResized.width >= dragged.width + 70 &&
        vpNow !== null &&
        rResized.x + rResized.width <= vpNow.width + 1 &&
        rResized.y + rResized.height <= vpNow.height + 1,
      rResized && dragged
        ? `${Math.round(dragged.width)}×${Math.round(dragged.height)} → ${Math.round(rResized.width)}×${Math.round(rResized.height)}，右下 ${Math.round(rResized.x + rResized.width)},${Math.round(rResized.y + rResized.height)}`
        : "量不到几何",
    );
  } else {
    check("抓手拉大改宽高且不出视口", false, "抓手没挂出来或量不到几何");
  }

  // ------------------------------------------------ 4) Esc 关掉
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
  check("Esc 关掉弹层", (await page.locator(".modal.ghdetail").count()) === 0, "");
  check("关掉后 #layer 清空", (await page.locator("#layer").innerHTML()).trim() === "", "");

  // ------------------------------------------------ 5) issue 卡：不画交接钮
  await issueCard.first().click();
  await page.locator(".modal.ghdetail").waitFor({ timeout: 15000 });
  const issueModal = page.locator(".modal.ghdetail");
  await until(async () => (await issueModal.locator(".ghp-doc-title").count()) === 1, 15000, "issue detail painted");
  check("issue 卡开的是 issue 详情", (await issueModal.locator(".ghp-doc-title").textContent()) === issueRow.title, "");
  check(
    "弹层里没有「交给当前会话 / 新会话」（内网通没有会话可交接）",
    (await issueModal.locator(".ghp-merge").count()) === 0 &&
      (await issueModal.locator(".ghp-btn").count()) === 1 &&
      (await issueModal.locator(".ghp-foot-note").count()) === 0,
    "",
  );
  await page.screenshot({ path: path.join(SHOTS, "peer-gh-issue.png") });

  // ------------------------------------------------ 6) 折叠的长消息：卡还在
  await page.keyboard.press("Escape");
  const folded = page.locator(".bub", { hasText: "正文很长" }).first();
  check("长消息折起来了（正文里有「显示全文」）", (await folded.locator(".bub-more").count()) === 1, "");
  check("折起来之后卡还露着", await folded.locator(".ghlink").first().isVisible(), "");

  // ------------------------------------------------ 7) 混合消息（#961）：一条里既有字又有附件
  // 截图里那条就是这种：富文本一段（链接文字是 GitHub 页标题）+ 一个附件。
  const mixedWhole = page.locator('.msg[data-id="e6"]');
  await until(async () => (await mixedWhole.locator(".ghlink").count()) >= 1, 15000, "混合消息里的卡");
  const wholeSeg = mixedWhole.locator(".mixed-text.card-only");
  check("混合消息里整段就是一个链接：文字被卡替掉", (await wholeSeg.locator("a").count()) === 0, "");
  check("替掉的那一段里是一张真卡（不是空段）", (await wholeSeg.locator(".ghlink").count()) === 1, "");
  check("附件照旧在卡里（一条消息一件事）", (await mixedWhole.locator(".fcard").count()) === 1, "");
  check(
    "文字被替掉的那段不再显示那串 GitHub 页标题",
    !((await mixedWhole.locator(".mixed-text").first().textContent()) ?? "").includes("by xchen"),
    "",
  );

  // 链接夹在正文里：文字留着，卡追加在下面；链接得看得见（带下划线 + 强调色，不是普通正文）。
  const inline = page.locator('.msg[data-id="e7"]').locator(".mixed-text").first();
  check("夹在正文里的链接：文字留着", (await inline.locator("a").count()) === 1, "");
  check("夹在正文里的链接：卡追加在后面", (await inline.locator(".ghlink").count()) === 1, "");
  const linkStyle = await inline.locator("a").evaluate((a) => {
    const cs = getComputedStyle(a);
    return { deco: cs.textDecorationLine, color: cs.color };
  });
  check("混合消息里的链接带下划线", linkStyle.deco.includes("underline"), linkStyle.deco);
  // 对着**这一段自己的正文色**比：以前拿 `color !== ""` 当判据，任何元素都不会是空串，
  // 链接还是正文色也照样绿 —— 那等于没守住「看不出能点」这条 bug。
  const bodyColor = await inline.evaluate((el) => getComputedStyle(el).color);
  check(
    "混合消息里的链接用强调色（不是正文色）",
    linkStyle.color !== bodyColor,
    `${linkStyle.color} vs 正文 ${bodyColor}`,
  );

  // 自己写的链接文字要留着：换成卡等于把作者的话删掉。
  const own = page.locator('.msg[data-id="e8"]').locator(".mixed-text").first();
  check("链接文字是自己写的话：文字原样留着", (await own.locator("a").textContent()) === "fix the crash", "");
  check(
    "链接文字是自己写的话：不套 card-only（没把整段换掉）",
    (await page.locator('.msg[data-id="e8"] .card-only').count()) === 0,
    "",
  );
  check("链接文字是自己写的话：卡照旧追加在后面", (await own.locator(".ghlink").count()) === 1, "");

  // ------------------------------------------------ 8) 右缘那颗「代码评审」（#961）
  // 评审钮是卡片主区的**兄弟**（`button` 不能套 `button`），所以从 `.ghcard` 那一层找。
  const reviewBtn = page.locator(".ghcard .ghlink-review").first();
  check("PR 卡上有「代码评审」钮", (await page.locator(".ghlink-review").count()) >= 1, "");
  const reviewTitle = (await reviewBtn.getAttribute("title")) ?? "";
  check(
    "钮的说明指向主界面，不谈内网通没有的右栏",
    reviewTitle.includes("主界面") && !reviewTitle.includes("右栏"),
    reviewTitle,
  );

  // 嵌在父页里：点钮 → 父页收到一帧，不发新标签、也不开详情弹层。
  const hostPage = await context.newPage();
  await hostPage.goto(`${BASE}/probe-peer-host`, { waitUntil: "domcontentloaded" });
  const frame = hostPage.frameLocator("#f");
  await frame.locator(`div.row[data-id="${FRIEND}"]`).click();
  const mixReview = frame.locator('.msg[data-id="e7"]').locator(".ghlink-review").first();
  await mixReview.waitFor({ timeout: 30000 });
  const pagesBefore = context.pages().length;
  await mixReview.click();
  const msgs = await until(
    async () => {
      const got = await hostPage.evaluate(() => window.__msgs ?? []);
      return got.find((m) => m?.t === "pi-review-open") ?? null;
    },
    8000,
    "父页收到评审帧",
  );
  check("父页收到的帧带着仓库与号", msgs.repo === "acme/widgets" && msgs.number === 661, JSON.stringify(msgs));
  check(
    "没开新标签（嵌在弹框里就不该另开一页）",
    context.pages().length === pagesBefore,
    `${pagesBefore} → ${context.pages().length}`,
  );
  check("点评审钮不该顺带开详情弹层", (await frame.locator(".modal.ghdetail").count()) === 0, "");
  await hostPage.close();

  // ------------------------------------------------ 8b) 独立标签页那条路：深链交给主界面
  // 本探针的状态里没有任何会话：新流程下 0 条会话也直接弹「开新会话」层（默认名 RV-分支），不再只是
  // 取走深链、也不弹红字；这里验「主界面认这条深链、取走了就不再留在地址栏、弹层名字对、页面不报错」。
  // 真挑到会话那一段在 `web/tests/peer-handoff-unit.mjs` 里测（`pickReviewSession` / `takeReviewRequest`）。
  const appPage = await context.newPage();
  const appErrors = [];
  appPage.on("pageerror", (e) => appErrors.push(e.message));
  await appPage.goto(`${BASE}/?review=acme%2Fwidgets&number=661&head=feat%2Fx`, { waitUntil: "domcontentloaded" });
  await until(async () => !new URL(appPage.url()).searchParams.has("review"), 15000, "深链被取走");
  check(
    "主界面把深链取走，不在地址栏里留着（刷新不该再切一次会话）",
    !new URL(appPage.url()).searchParams.has("review"),
    appPage.url(),
  );
  await appPage.waitForSelector(".sheet.new-sheet", { timeout: 30000 });
  check("深链无同仓库会话 → 弹出新会话层", (await appPage.locator(".sheet.new-sheet").count()) === 1, "");
  const deepName = await appPage.locator(".sheet.new-sheet input.ns-name").inputValue();
  check("深链弹层默认名用旧深链的 head 回退 RV-分支名", deepName === "RV-feat/x", deepName);
  await appPage.locator(".sheet.new-sheet .sheet-head .btn", { hasText: "关闭" }).click();
  await until(async () => (await appPage.locator(".sheet.new-sheet").count()) === 0, 5000, "深链弹层关掉");
  check("带深链打开主界面不报错", appErrors.length === 0, appErrors.join(" / "));
  await appPage.close();

  // ------------------------------------------------ 9) 主题：弹层跟着主题走（不写死颜色）
  // peer 页主题是 `mac-dark` / `mac-midnight`（不是 `dark`）：随便写个 data-theme 值等于把变量全拿掉，
  // 那时 `var(--panel-2)` 解析不出来，底色会变成透明 —— 这条也会跟着红，别误以为是弹层没上色。
  const dyes = [];
  const themeBefore = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  for (const theme of ["mac-light", "mac-dark"]) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await prCards.first().click();
    const m = page.locator(".modal.ghdetail");
    await m.waitFor({ timeout: 15000 });
    const bg = await m.evaluate((el) => getComputedStyle(el).backgroundColor);
    dyes.push(bg);
    check(`${theme} 主题下弹层底色不是全透明`, bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent", bg);
    await page.keyboard.press("Escape");
    await page
      .locator(".modal.ghdetail")
      .waitFor({ state: "detached", timeout: 10000 })
      .catch(() => {});
  }
  check("两套主题的弹层底色不一样（没写死颜色）", dyes[0] !== dyes[1], dyes.join(" vs "));
  if (themeBefore) await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), themeBefore);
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
