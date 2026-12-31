/**
 * 探针：设置 → 连接与设置 →「存储位置」（D658），真壳 + 真脑 + 真内网通 + 真 Chromium，从头点到尾。
 *
 * 覆盖：
 *  1. 深链 `?settings=storage` 直达；占用统计出来；三张卡、明细都在。
 *  2. 选目录：输入路径回车 → 页脚说清会放在哪、要多少、剩多少；选到 git 仓库里当场说不行、按钮不可点；
 *     选到一半时占用统计刚好回来，输入框不许丢焦点。
 *  3. 复制：进度条在走；轮询期间按钮节点不被换掉（换掉的话悬停会闪、点一半会落空）。
 *  4. 切换：确认框说清影响；WS 断开期间面板还在报进度；完了自己接上，位置变成新的。
 *  5. 切换途中新开的标签页看到小页，做完自己刷新成正常页面。
 *  6. 删旧数据、搬回默认位置的入口。
 *  7. 字号 150% 时按钮还在面板里；三套主题、三种语言各截一张。
 *
 * 前置：`npm run build`。跑法：`node probes/storage-location.mjs`；截图在 `.scratch/storage-shots/`。
 * `--keep` 跑完不停，留着给人看。
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { freePort } from "../tools/free-port.mjs";
import { REPO, scratch } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

// 先确认有浏览器再起桥：反过来的话，找不到 playwright 时会留下一套没人收的进程。
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const SHOTS = scratch("storage-shots");
fs.rmSync(SHOTS, { recursive: true, force: true });
fs.mkdirSync(SHOTS, { recursive: true });
const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pwc-storage-ui-")));
const STATE = path.join(TMP, "state");
const PEER_STATE = path.join(TMP, "peer");
const DISK = path.join(TMP, "数据盘");
const BASE = path.join(DISK, "pi-web-client");
fs.mkdirSync(DISK, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${what}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed += 1;
};
const put = (file, body) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
};

// 一份像样的数据：几千个小文件 + 一个大文件，复制要花几秒，看得见进度
for (let i = 0; i < 4000; i += 1)
  put(path.join(STATE, "e2e-artifacts", `run-${i % 40}`, `${i}.json`), Buffer.alloc(6000, 1));
put(path.join(STATE, "ctxlog", "ab", "big.jsonl"), Buffer.alloc(260 * 1024 * 1024, 2));
put(path.join(STATE, "notes", "items", "n1", "body.html"), "<p>hi</p>");
put(path.join(PEER_STATE, "inbox", "收到的.zip"), Buffer.alloc(40 * 1024 * 1024, 3));

const port = await freePort();
const env = {
  ...process.env,
  PI_WEB_PORT: String(port),
  PI_WEB_STATE: STATE,
  PI_AGENT_DIR: path.join(TMP, "agent"),
  PI_PEER_STATE: PEER_STATE,
  PI_PEER_PORT: String(await freePort()),
  PI_PEER_BIND: "127.0.0.1",
  PI_PEER_GROUP: "239.255.42.98",
  PI_PEER_ANNOUNCE_PORT: String(await freePort()),
  PI_BIN: path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs"),
  PI_WEB_OPEN: "0",
  PI_WEB_WHATS_NEW: "0",
};
delete env.PI_HOST_LINK;
execFileSync(process.execPath, [path.join(REPO, "bridge", "dist", "index.js"), "--passphrase", "test"], {
  env,
  stdio: "ignore",
});
const host = spawn(process.execPath, [path.join(REPO, "bridge", "dist", "host.js")], {
  env,
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
host.stdout.on("data", (c) => (logs += c));
host.stderr.on("data", (c) => (logs += c));
const url = `http://127.0.0.1:${port}`;
const stopAll = () => {
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(host.pid), "/T", "/F"], { stdio: "ignore" });
  else host.kill("SIGKILL");
};

try {
  for (let i = 0; i < 300; i += 1) {
    const body = await fetch(`${url}/healthz`)
      .then((r) => r.json())
      .catch(() => null);
    if (body?.brain?.ready) break;
    await sleep(100);
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => check(false, "页面异常", e.message));
  await ctx.addInitScript(() => {
    if (!localStorage.getItem("pi.prefs"))
      localStorage.setItem("pi.prefs", JSON.stringify({ lang: "zh-Hans", scale: 1, theme: "mac-light" }));
  });
  await ctx.request.post(`${url}/api/login`, { data: { passphrase: "test" } });
  // 等面板与确认框的出场动画走完再拍，不然拍到的是半透明的中间帧
  const shot = async (name) => {
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished.catch(() => {})),
      ),
    );
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  };
  const sto = page.locator(".sto");
  const open = async () => {
    await page.goto(`${url}/?settings=storage`);
    await sto.waitFor({ state: "visible", timeout: 20_000 });
  };

  // ------------------------------------------------------------ 1. 打开
  await open();
  await sto.locator(".sto-use__name").first().waitFor({ timeout: 20_000 });
  await shot("1-默认位置");
  check((await sto.locator(".st-card").count()) === 3, "三张卡");
  check((await sto.locator(".sto-path").first().textContent()) === STATE, "写着现在的完整路径");
  const names = await sto.locator(".sto-use__name").allTextContents();
  check(names[0] === "上下文与运行日志" && names.length >= 4, "占用按大小排", names.join(" / "));

  // ------------------------------------------------------------ 2. 选目录
  await sto.getByRole("button", { name: "换个位置…" }).click();
  const input = sto.locator(".dir-jump-input");
  await input.waitFor();
  await sto.locator(".sto-choose .dir-row, .sto-choose .vol-row, .sto-choose .dir-list > *").first().waitFor();
  await shot("2-选盘");
  const start = sto.getByRole("button", { name: "开始复制" });
  check(await start.isDisabled(), "没选之前不能开始");
  const note = sto.locator(".sto-choose__note");
  await input.fill(REPO);
  await input.press("Enter");
  await note.filter({ hasText: "git" }).waitFor({ timeout: 10_000 });
  check(await start.isDisabled(), "选到 git 仓库里：说清为什么不行，按钮不可点", await note.textContent());
  await input.fill(DISK);
  await input.press("Enter");
  await note.filter({ hasText: "会放在" }).waitFor({ timeout: 10_000 });
  check((await note.textContent()).includes(BASE), "页脚说清会放在哪、要多少、剩多少", await note.textContent());
  await shot("3-选好");
  await input.focus();
  await input.fill("正在输入");
  await page.evaluate(() => document.querySelector(".sto").dispatchEvent(new Event("noop")));
  await sleep(1500);
  check(
    await input.evaluate((n) => document.activeElement === n && n.value === "正在输入"),
    "轮询回来不抢走输入框的焦点",
  );
  await input.fill(DISK);
  await input.press("Enter");
  await note.filter({ hasText: "会放在" }).waitFor();

  // ------------------------------------------------------------ 3. 复制
  await start.click();
  const title = sto.locator(".sto-job__title");
  await title.filter({ hasText: "正在复制到" }).waitFor({ timeout: 10_000 });
  await page.evaluate(() => (window.__stop = document.querySelector(".sto-job__ctl .btn")));
  await sto.locator(".sto-job__meta").filter({ hasText: "%" }).waitFor({ timeout: 20_000 });
  await shot("4-复制中");
  const seen = new Set();
  let swapped = false;
  while (await title.filter({ hasText: "正在复制到" }).count()) {
    seen.add(
      await sto
        .locator(".sto-job__meta")
        .textContent()
        .catch(() => ""),
    );
    swapped ||= await page.evaluate(
      () => window.__stop.isConnected === false && document.querySelector(".sto-bar") !== null,
    );
    await sleep(120);
  }
  check(seen.size >= 3, "进度在走", [...seen].slice(0, 4).join(" | "));
  await title.filter({ hasText: "已经复制好了" }).waitFor({ timeout: 60_000 });
  await shot("5-等切换");

  // ------------------------------------------------------------ 4. 切换
  await sto.getByRole("button", { name: "停下来切换" }).click();
  await page.locator(".choose").waitFor();
  await shot("6-确认切换");
  check((await page.locator(".choose-note").textContent()).includes("没有会话在跑"), "确认框说清影响");
  await page.locator(".choose").getByRole("button", { name: "停下来切换" }).click();
  await title.filter({ hasText: "正在切换到" }).waitFor({ timeout: 10_000 });

  // 5. 这时新开一个标签页
  const late = await ctx.newPage();
  let small = false;
  for (let i = 0; i < 200 && !small; i += 1) {
    await late.goto(url, { waitUntil: "domcontentloaded" }).catch(() => {});
    small = (await late.title().catch(() => "")) === "正在切换存储位置";
    if (small) await late.screenshot({ path: path.join(SHOTS, "7-途中打开的小页.png") });
    else await sleep(30);
  }
  check(small, "切换途中打开页面：看到说明，不是报错");
  await shot("8-切换中");

  await sto.getByText("旧数据还没删").waitFor({ timeout: 60_000 });
  const sent = await page
    .locator(".fail-toast")
    .textContent({ timeout: 3000 })
    .catch(() => "");
  check(sent.includes(BASE), "提示搬好了、在哪（浮条，压得住设置面板）", sent);
  check((await sto.locator(".sto-path").first().textContent()) === BASE, "做完自己接上，位置变成新的");
  await sto
    .locator(".settings-name")
    .filter({ hasText: /旧数据还没删：\d/ })
    .waitFor({ timeout: 20_000 });
  await shot("9-搬好了");
  await late.waitForFunction(() => document.title !== "正在切换存储位置", null, { timeout: 30_000 }).catch(() => {});
  check((await late.title()) !== "正在切换存储位置", "小页自己刷新成正常页面", await late.title());
  await late.close();

  // ------------------------------------------------------------ 7. 字号、主题、语言
  for (const [name, prefs, size] of [
    ["10-深色", { theme: "mac-dark", scale: 1, lang: "zh-Hans" }],
    ["11-午夜蓝", { theme: "mac-midnight", scale: 1, lang: "zh-Hans" }],
    ["12-字号150", { theme: "mac-light", scale: 1.5, lang: "zh-Hans" }],
    ["13-窄屏", { theme: "mac-light", scale: 1, lang: "zh-Hans" }, { width: 420, height: 800 }],
    ["14-English", { theme: "mac-light", scale: 1, lang: "en" }],
    ["15-日本語", { theme: "mac-dark", scale: 1, lang: "ja" }],
  ]) {
    await page.evaluate((p) => {
      const now = JSON.parse(localStorage.getItem("pi.prefs") ?? "{}");
      localStorage.setItem("pi.prefs", JSON.stringify({ ...now, ...p }));
    }, prefs);
    await page.setViewportSize(size ?? { width: 1280, height: 900 });
    await open();
    await sto.locator(".sto-use__name").first().waitFor({ timeout: 20_000 });
    const out = await page.evaluate(() => {
      const pane = document.querySelector(".st-console").getBoundingClientRect();
      return [...document.querySelectorAll(".sto .btn, .sto .sto-path, .sto .sto-use__size")]
        .map((n) => ({ text: n.textContent.slice(0, 24), r: n.getBoundingClientRect() }))
        .filter(({ r }) => r.left < pane.left - 1 || r.right > pane.right + 1)
        .map((x) => x.text);
    });
    check(out.length === 0, `${name}：没有东西横着顶出面板`, out.join(" / "));
    const piled = await page.evaluate(() => {
      const box = (n) => n.getBoundingClientRect();
      const hit = (a, b) =>
        a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
      const texts = [...document.querySelectorAll(".sto .sto-path, .sto .settings-name, .sto .settings-hint")];
      return [...document.querySelectorAll(".sto .btn")]
        .filter((b) => texts.some((t) => hit(box(b), box(t))))
        .map((b) => b.textContent);
    });
    check(piled.length === 0, `${name}：按钮没有压在文字上`, piled.join(" / "));
    await shot(name);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() =>
    localStorage.setItem("pi.prefs", JSON.stringify({ lang: "zh-Hans", scale: 1, theme: "mac-light" })),
  );
  await open();

  // ------------------------------------------------------------ 6. 删旧数据
  await sto.getByRole("button", { name: "删除旧数据" }).click();
  await page.locator(".choose").waitFor();
  await shot("16-确认删除");
  await page.locator(".choose").getByRole("button", { name: "删除旧数据" }).click();
  await sto.getByText("旧数据还没删").waitFor({ state: "detached", timeout: 60_000 });
  await title.filter({ hasText: "正在删除" }).waitFor({ state: "detached", timeout: 60_000 });
  check(!fs.readdirSync(STATE).some((n) => n.startsWith(".old-")), "旧数据真的没了");
  check(fs.existsSync(path.join(STATE, "notes", "items", "n1", "body.html")), "新位置那份还在、老路径读得到");
  check(await sto.getByRole("button", { name: "搬回默认位置" }).isVisible(), "有搬回去的入口");
  await shot("17-收尾完");
  assert.equal(swapped, false, "轮询期间按钮节点被换掉了");
  if (process.argv.includes("--keep")) {
    console.log(`留着给人看：${url}（口令 test），Ctrl-C 结束`);
    await new Promise((r) => process.once("SIGINT", r));
  }
} catch (err) {
  failed += 1;
  console.error(err);
  const pages = browser.contexts().flatMap((ctx) => ctx.pages());
  for (const [i, page] of pages.entries())
    await page.screenshot({ path: path.join(SHOTS, `失败时-${i + 1}.png`) }).catch(() => {});
  console.error(logs.split("\n").slice(-40).join("\n"));
} finally {
  await browser.close();
  stopAll();
  await sleep(500);
  const { removeTree } = await import("../bridge/dist/storage/tree.js");
  await removeTree(TMP).catch(() => {});
}
console.log(failed ? `\n${failed} 项没过` : `\n全部通过；截图：${SHOTS}`);
process.exit(failed ? 1 : 0);
