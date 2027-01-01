/**
 * Probe: 问卷开着时，输入框里「文字 + 图片」作答，答案要算数，不能漏进「排队中」。
 *
 * 复现的是：问卷一题、用户在输入框里打字并粘了一张图、回车 → 修复前图片让门失效，
 * 整条消息当成普通 prompt 排进队列，问卷还挂着。修好之后：
 *   1. 回车后问卷当场结束，发起方（POST /api/ask 的响应）收到这题的答案；
 *   2. 答案文字里有「看这张」与一条 `[附图] <路径>`，那个文件真的写进了磁盘、内容就是粘的那张图；
 *   3. 队列里没有「排队中」那一条，输入框与附件条都清空了。
 *
 * 自带丢弃式 bridge + 脚本化 pi（同 ask-preview.mjs），不花模型 turn、不碰 7864。
 *
 *   npm --prefix web run build && npm --prefix bridge run build && node probes/ask-image-answer.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { WebSocket } from "ws";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";
import { freePort } from "../tools/free-port.mjs";

const { chromium } = await loadPlaywright();
const { resolvePi } = await import("../bridge/dist/pi.js");

const DIST = path.join(REPO, "bridge", "dist", "index.js");
const PORT = Number(process.env.ASK_IMAGE_PORT ?? (await freePort()));
const ROOT = path.join(REPO, ".scratch", "ask-image-answer");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const WORK = path.join(ROOT, "work");
const PI_LOG = path.join(ROOT, "fake-pi.jsonl");
const BASE = `http://127.0.0.1:${PORT}`;
const PASS = "ask-image-pass";
// 1x1 透明 PNG
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, AGENT, WORK]) fs.mkdirSync(d, { recursive: true });

const env = {
  // 继承的 PI_WEB_* 来自当前的桌面壳（会话里跑探针时会被当成子进程），探针自己的桥一个都不要。
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("PI_WEB_") && !k.startsWith("PI_HOST_")),
  ),
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_TUNNEL: "0",
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_ROOT: path.join(REPO, "web", "dist"),
  PI_AGENT_DIR: AGENT,
  PI_BIN: path.join(REPO, "bridge", "tests", "fixtures", "fake-pi.mjs"),
  FAKE_PI_LOG: PI_LOG,
  // 脚本化 pi 只代替对话；权限等模块仍要真 pi 的包（同 bridge/tests/default-permission.mjs）。
  PI_WEB_PI_PKG: path.dirname(path.dirname(path.dirname(resolvePi().cli))),
};
execFileSync(process.execPath, [DIST, "--passphrase", PASS], { env, stdio: "ignore" });
const bridge = spawn(process.execPath, [DIST], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
const bridgeOut = [];
bridge.stdout.on("data", (b) => bridgeOut.push(b.toString()));
bridge.stderr.on("data", (b) => bridgeOut.push(b.toString()));

const piLog = () =>
  fs.existsSync(PI_LOG)
    ? fs
        .readFileSync(PI_LOG, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const spawnLine = (sid) => piLog().find((l) => l.t === "argv" && (l.argv ?? []).includes(sid) && l.loopback);

let browser = null;
let page = null;
try {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) break;
    } catch {
      /* wait */
    }
    await sleep(200);
  }
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASS }),
  });
  const [cookieName, cookieValue] = (login.headers.get("set-cookie") ?? "").split(";")[0].split("=");

  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: `${cookieName}=${cookieValue}` } });
  const seen = [];
  ws.on("message", (b) => seen.push(JSON.parse(b.toString())));
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ type: "create", cwd: WORK, name: "ask-image" }));
  let sid = null;
  for (let i = 0; i < 300 && !sid; i++) {
    sid = seen.find((m) => m.type === "session" && m.state?.id)?.state.id ?? null;
    if (!sid) await sleep(100);
  }
  if (!sid) throw new Error(`no session:\n${bridgeOut.join("").slice(-2000)}`);
  for (let i = 0; i < 100 && !spawnLine(sid); i++) await sleep(100);
  const token = spawnLine(sid)?.loopbackToken;
  if (!token) throw new Error("no loopback credential");

  browser = await chromium.launch({ headless: !process.env.PW_HEADFUL });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookieName, value: cookieValue, url: BASE }]);
  page = await context.newPage();
  page.on("pageerror", (e) => console.log("page error:", e.message));
  await page.goto(`${BASE}/#/s/${sid}`, { waitUntil: "domcontentloaded" });
  await page.locator("textarea").first().waitFor({ timeout: 15000 });
  if (await page.locator(".whatsnew-back").count()) {
    await page.keyboard.press("Escape");
    await page
      .locator(".whatsnew-back")
      .waitFor({ state: "detached", timeout: 5000 })
      .catch(() => {});
  }

  // 一题单选：发起方在等这题的答案。
  const asked = fetch(`${BASE}/api/ask`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token,
      tool: "ask_user_question",
      questions: [
        {
          label: "看图",
          prompt: "这个报错是哪种情况？",
          options: [{ label: "甲：配置错" }, { label: "乙：代码错" }],
        },
      ],
    }),
  }).then((r) => r.json());

  const panel = page.locator(".ask-slot").first();
  await panel.waitFor({ timeout: 15000 });
  check("问卷到了（1 题）", (await panel.locator(".ask-opt").count()) === 2);

  // 输入框里打字 + 粘一张图（和真人 Ctrl+V 走同一条 paste 事件）。
  const ta = page.locator("textarea").first();
  await ta.click();
  await ta.fill("看这张");
  await page.evaluate((b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "shot.png", { type: "image/png" }));
    document
      .querySelector("textarea")
      ?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG_B64);
  await sleep(600);

  // 回车发送：这条应当作答，而不是排队。
  await ta.press("Enter");
  const outcome = await Promise.race([asked, sleep(10000).then(() => null)]);
  const answer = outcome?.answers?.[0];
  check("带图回车后问卷当场结束（发起方收到答案）", Boolean(answer), JSON.stringify(outcome)?.slice(0, 200));
  check("答案文字含你打的字", Boolean(answer?.value?.includes("看这张")), JSON.stringify(answer?.value));

  const m = /\[附图\] (.+)$/m.exec(answer?.value ?? "");
  check("答案里有 [附图] 路径", Boolean(m));
  const file = m?.[1]?.trim() ?? "";
  check("图片已落盘", Boolean(file) && fs.existsSync(file), file);
  check(
    "落盘内容是图片（魔数对得上）",
    Boolean(file) &&
      (() => {
        const head = fs.readFileSync(file).subarray(0, 4);
        return (head[0] === 0xff && head[1] === 0xd8) || head.toString("hex") === "89504e47";
      })(),
  );
  check("没有「排队中」那一条", (await page.locator(".queue-title").count()) === 0);
  check("输入框已清空", (await ta.inputValue()) === "");
  check(
    "附件条已清空",
    (await page.locator(".image-badge").count()) === 0 || !(await page.locator(".image-badge").first().isVisible()),
  );

  ws.close();
} catch (err) {
  if (page) await page.screenshot({ path: path.join(ROOT, "fail.png") }).catch(() => {});
  console.error(bridgeOut.join("").slice(-3000));
  check(`unexpected: ${err?.message ?? String(err)}`, false);
} finally {
  await browser?.close();
  bridge.kill();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed) process.exitCode = 1;
}
