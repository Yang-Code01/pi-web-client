/**
 * 产物弹窗里看得见「脚本生成、open_preview 交付」的文件（#451 / D275）。
 *
 * 场景照用户报的那次：只在 `write` 里写过构建脚本，xlsx 是脚本跑出来的，最后用
 * `open_preview` 打开。旧行为只收 write 系工具，弹窗里只有 py、没有 xlsx。
 *
 * 自带丢弃式 bridge + 一个手写会话文件（不花模型 turn、不碰 7864），断言：
 *   - 两条都在列表里，xlsx 的工具列是 `open_preview×1`；
 *   - xlsx 的状态是「未知」，但说明是「脚本 / 程序生成」那条，不是「桥没在运行」；
 *   - 点 xlsx 那一行不弹空的 diff，而是直接开预览（这里只验它没有 diff 按钮）；
 *   - 新（2026-12-02）：点**有可比改动的** py 行（非按钮位置）也是预览而不是 diff，产物面板仍在下面；
 *     键盘 Enter 落在行上也走预览；「看改动」那颗按钮仍然通到 diff。
 *     可比改动靠预置一份「写入前原文」造出来（不花模型 turn）。
 *
 * 两个 Windows 上的坑（已修，写在这里免得下个人再踩）：手写会话头行要 `version: 3`、`session_info`
 * 与 `model_change` 开头、条目用 `parentId` 串成链、工具调用后面跟 `toolResult`，否则桥会把它当成
 * 另一份空会话（id 都给你改掉、产物一个没有）；`os.tmpdir()` 在 Windows 上是 8.3 短名，`mkdtemp`
 * 会照抄，必须先用 `realpathSync.native` 展开。桥刚起步时还偶尔抢在 ws 前面读到空历史，所以整页重试最多三次。
 *
 *   node probes/artifacts-delivered.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const DIST = path.join(REPO, "bridge", "dist", "index.js");
const PORT = Number(process.env.ARTIFACTS_UI_PORT ?? 7897);
const ROOT = path.join(REPO, ".scratch", "artifacts-delivered");
const STATE = path.join(ROOT, "state");
const AGENT = path.join(ROOT, "agent");
const OUT = path.join(ROOT, "shots");
const BASE = `http://127.0.0.1:${PORT}`;
const PASS = "artifacts-delivered-pass";
const SID = crypto.randomUUID();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [STATE, AGENT, OUT]) fs.mkdirSync(d, { recursive: true });
// 工作目录放在仓库外：不是 git 仓库，才不会走「按 git 估算」那条兜底。
// `os.tmpdir()` 在 Windows 上是 8.3 短名（`C:/Users/YANGQM~1.HYR/…`），mkdtemp 会照抄：
// 桥按长名算会话目录，两边对不上就把这份手写会话当成外来的、改写它（id 也换成新的），
// 页面于是打开一份空会话、一个产物都没有。先 realpathSync.native 展开成长名。
const TMP = fs.realpathSync.native(os.tmpdir());
const WORK = fs.mkdtempSync(path.join(TMP, "pwc-artifacts-ui-"));
const SCRIPT = path.join(WORK, "build_xlsx.py");
const BOOK = path.join(WORK, "期末成绩单.xlsx");
fs.writeFileSync(SCRIPT, "print('saved 期末成绩单.xlsx')\n");
fs.writeFileSync(BOOK, "not really a workbook\n");

// 给 py 预置一份「会话开始前的原文」：真跑时是桥的扩展在 write 之前采的，探针不花模型 turn，
// 就把那份快照直接摆进 state（口径同 `bridge/src/artifacts.ts` 的 snapshotDir / origFile）。
// 有它 py 行才是「修改」+ 有「看改动」，下面「点行 = 预览、不开 diff」那条才不是空过。
const snapAbs = SCRIPT;
const snapKey = process.platform === "win32" ? snapAbs.toLowerCase() : snapAbs;
const snapDir = path.join(STATE, "artifacts", SID.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80));
const beforeText = "print('saving 期末成绩单.xlsx')\n";
fs.mkdirSync(snapDir, { recursive: true });
fs.writeFileSync(path.join(snapDir, `${crypto.createHash("sha256").update(snapKey).digest("hex")}.orig`), beforeText);
fs.writeFileSync(
  path.join(snapDir, "index.json"),
  JSON.stringify({
    v: 1,
    bytes: Buffer.byteLength(beforeText),
    files: {
      [snapKey]: {
        abs: snapAbs,
        existed: true,
        size: Buffer.byteLength(beforeText),
        mtime: Date.now(),
        stored: true,
        binary: false,
        at: Date.now(),
      },
    },
  }),
);

// 会话文件：pi 的默认布局 `<root>/--<cwd>--/<ts>_<id>.jsonl`。头行要 `version: 3`，
// 条目要 `parentId` 串成一条链、工具调用后面要跟 toolResult —— 否则桥会把这份手写会话
// 当成「另一份空会话」，面上一个产物都出不来（实测：没有它们时 `chat.artifacts()` 是空的）。
const enc = `--${WORK.replace(/^\/+/, "").replace(/[\\/:]/g, "-")}--`;
const dir = path.join(AGENT, "sessions", enc);
fs.mkdirSync(dir, { recursive: true });
const at = (s) => `2026-11-15T10:00:${String(s).padStart(2, "0")}.000Z`;
const baseMs = Date.parse(at(0));
const ms = (s) => baseMs + s * 1000;
const entries = [
  { type: "session", version: 3, id: SID, cwd: WORK, timestamp: at(0) },
  { type: "session_info", id: "a1b2c3d4", parentId: null, timestamp: at(0), name: "artifacts" },
  {
    type: "model_change",
    id: "b1c2d3e4",
    parentId: "a1b2c3d4",
    timestamp: at(1),
    provider: "wb2api",
    modelId: "cn:deepseek-v4.1-flash",
  },
  {
    type: "message",
    id: "e1",
    parentId: "b1c2d3e4",
    timestamp: at(1),
    message: { role: "user", content: [{ type: "text", text: "做一个期末成绩单表格" }], timestamp: ms(1) },
  },
  {
    type: "message",
    id: "e2",
    parentId: "e1",
    timestamp: at(2),
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: "call_1", name: "write", arguments: { path: "build_xlsx.py" } }],
      timestamp: ms(2),
    },
  },
  {
    type: "message",
    id: "e2r",
    parentId: "e2",
    timestamp: at(2),
    message: {
      role: "toolResult",
      toolCallId: "call_1",
      toolName: "write",
      isError: false,
      content: [{ type: "text", text: "written" }],
      timestamp: ms(2),
    },
  },
  {
    type: "message",
    id: "e3",
    parentId: "e2r",
    timestamp: at(3),
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: "call_2", name: "open_preview", arguments: { path: "期末成绩单.xlsx" } }],
      timestamp: ms(3),
    },
  },
  {
    type: "message",
    id: "e3r",
    parentId: "e3",
    timestamp: at(3),
    message: {
      role: "toolResult",
      toolCallId: "call_2",
      toolName: "open_preview",
      isError: false,
      content: [{ type: "text", text: "opened" }],
      timestamp: ms(3),
    },
  },
  {
    type: "message",
    id: "e4",
    parentId: "e3r",
    timestamp: at(4),
    message: {
      role: "assistant",
      content: [{ type: "text", text: "已生成并在预览中打开：期末成绩单.xlsx" }],
      timestamp: ms(4),
    },
  },
];
fs.writeFileSync(
  path.join(dir, `${at(0).replace(/[:.]/g, "-")}_${SID}.jsonl`),
  entries.map((e) => JSON.stringify(e)).join("\n") + "\n",
);

/** 上次崩掉留下的 bridge 会占着端口：先清掉，免得跑在旧 dist 上。 */
function killPort(port) {
  try {
    const pids = execFileSync("lsof", ["-ti", `tcp:${port}`], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    for (const pid of pids) {
      try {
        execFileSync("kill", ["-9", pid.trim()], { stdio: "ignore" });
      } catch {}
    }
  } catch {}
}
killPort(PORT);

const env = {
  ...process.env,
  PI_WEB_PORT: String(PORT),
  PI_WEB_STATE: STATE,
  PI_WEB_TUNNEL: "0",
  PI_WEB_HOST: "127.0.0.1",
  PI_WEB_ROOT: path.join(REPO, "web", "dist"),
  PI_AGENT_DIR: AGENT,
};
execFileSync(process.execPath, [DIST, "--passphrase", PASS], { env, stdio: "ignore" });
const bridge = spawn(process.execPath, [DIST], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
const log = [];
bridge.stdout.on("data", (b) => log.push(b.toString()));
bridge.stderr.on("data", (b) => log.push(b.toString()));

let browser = null;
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

  browser = await chromium.launch({ headless: !process.env.PW_HEADFUL });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
  await context.addCookies([{ name: cookieName, value: cookieValue, url: BASE }]);
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("page error:", e.message));
  await page.goto(`${BASE}/#/s/${SID}`, { waitUntil: "domcontentloaded" });
  // networkidle 等不到（桥的轮询 / WS 一直有动静，Windows 上实测 30s 超时），改成等元素。
  await page.waitForFunction((id) => location.hash.includes(id), SID, { timeout: 20000 });

  const btn = page.locator('.topbar [data-act="artifacts"]');
  await btn.waitFor({ timeout: 15000 });
  check("会话在浏览器里打开，产物按钮在", true);
  // 桥刚起步（ws / 会话索引还没热）时，页面会读到空的一份历史，产物列表就一行也没有。
  // 实测同一份 fixture 会随机 0 行，所以整页重来最多试三次 —— 别把偶发当成「列表不工作」。
  const openList = async () => {
    await page.locator('.topbar [data-act="artifacts"]').click();
    await page.locator(".art-sheet").waitFor({ timeout: 15000 });
    await page.locator(".art-row").first().waitFor({ timeout: 12000 });
  };
  let opened = false;
  for (let attempt = 1; attempt <= 3 && !opened; attempt++) {
    try {
      await openList();
      opened = true;
    } catch {
      const info = await page.evaluate(async () => {
        const r = await fetch("/api/sessions");
        const j = await r.json().catch(() => null);
        const list = Array.isArray(j) ? j : (j?.sessions ?? j?.items ?? []);
        return { msgs: document.querySelectorAll(".msg").length, n: list.length, hash: location.hash };
      });
      console.log(`  重试 ${attempt}/3：产物列表还没出来 ${JSON.stringify(info)}`);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction((id) => location.hash.includes(id), SID, { timeout: 20000 });
      await page.locator('.topbar [data-act="artifacts"]').waitFor({ timeout: 15000 });
    }
  }
  check("产物列表出来了", opened);
  if (!opened) throw new Error("产物列表三次都没出来");

  const rows = await page.$$eval(".art-row", (els) =>
    els.map((el) => ({
      name: el.querySelector(".art-name")?.textContent ?? "",
      tools: el.querySelector(".art-tools")?.textContent ?? "",
      badge: el.querySelector(".art-badge")?.textContent ?? "",
      why: el.querySelector(".art-why")?.textContent ?? "",
      hasDiff: Boolean(el.querySelector(".art-go")),
    })),
  );
  const book = rows.find((r) => r.name === "期末成绩单.xlsx");
  const script = rows.find((r) => r.name === "build_xlsx.py");
  check("xlsx（open_preview 交付）出现在产物列表里", Boolean(book), JSON.stringify(rows.map((r) => r.name)));
  check("工具列说它是打开过的（open_preview×1）", book?.tools === "open_preview×1", book?.tools ?? "");
  check("徽章是「未知」（没有写入前原文）", book?.badge === "未知", book?.badge ?? "");
  check(
    "说明是脚本产物那条，不是「桥没在运行」",
    Boolean(book?.why.includes("脚本") && !book.why.includes("桥没在运行")),
    book?.why ?? "",
  );
  check("没有可对比的改动 → 不给空的 diff 入口", book?.hasDiff === false);
  check("写入过的 py 仍在列表里（write×1）", script?.tools === "write×1", script?.tools ?? "");
  check("有可比改动的 py 行给「看改动」（预置了写入前原文）", script?.hasDiff === true, String(script?.hasDiff));
  await page.screenshot({ path: path.join(OUT, "1-artifacts.png"), animations: "disabled" });
  // 点行本身（非按钮位置）= 在查看器里预览这个文件；diff 只留给行里的「看改动」。
  // 用户 2026-12-02 报的就是这条：有可比改动的行点下去开的是 diff，而他想看文件本身。
  const pyRow = page.locator(".art-row", { hasText: "build_xlsx.py" }).first();
  // 先试键盘（此时刚打开列表，焦点与面板都是干净的）：焦点在行上按 Enter 走同一条路
  // （role=button + onkeydown → row.click()，D289；空格同一个分支）。
  await pyRow.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".viewer") || document.querySelector(".diff-sheet"), null, {
    timeout: 15000,
  });
  const afterKey = await page.evaluate(() => ({
    name: document.querySelector(".viewer-name")?.textContent ?? "",
    viewer: document.querySelectorAll(".viewer").length,
    diff: document.querySelectorAll(".diff-sheet").length,
  }));
  check(
    "键盘 Enter 也走预览、不开 diff",
    afterKey.viewer === 1 && afterKey.name === "build_xlsx.py" && afterKey.diff === 0,
    JSON.stringify(afterKey),
  );
  // Esc 只在预览里有焦点时才收（focusScoped），先点一下正文把焦点放进去。
  await page.locator(".viewer-body").click({ position: { x: 20, y: 20 } });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".viewer") && !document.querySelector(".diff-sheet"), null, {
    timeout: 10000,
  });
  await pyRow.locator(".settings-label").click();
  // 等「预览」或「diff」任一个出现：旧代码这里弹的是 diff，得让它自己红出来、而不是死在等预览上。
  await page.waitForFunction(() => document.querySelector(".viewer") || document.querySelector(".diff-sheet"), null, {
    timeout: 15000,
  });
  const afterClick = await page.evaluate(() => ({
    name: document.querySelector(".viewer-name")?.textContent ?? "",
    viewer: document.querySelectorAll(".viewer").length,
    diff: document.querySelectorAll(".diff-sheet").length,
    art: document.querySelectorAll(".art-sheet").length,
  }));
  check(
    "点行（非按钮位置）→ 在查看器里预览这个文件",
    afterClick.viewer === 1 && afterClick.name === "build_xlsx.py",
    JSON.stringify(afterClick),
  );
  check("点行不再开 diff 弹窗", afterClick.diff === 0, String(afterClick.diff));
  check("预览压在产物面板上，产物列表还在（D308）", afterClick.art === 1, String(afterClick.art));
  // 不管刚开的是预览还是（旧行为的）diff，都先关掉再试下一件。
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".viewer") && !document.querySelector(".diff-sheet"), null, {
    timeout: 10000,
  });
  // 「看改动」那颗按钮仍然通到 diff —— 行点击改预览没把 diff 入口拆掉。
  await pyRow.locator(".art-go").click();
  await page.locator(".diff-sheet").waitFor({ timeout: 15000 });
  check("「看改动」仍然开 diff 弹窗", (await page.locator(".diff-sheet").count()) === 1);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".diff-sheet"), null, { timeout: 10000 });
  // 窄屏（390px）：弹窗和行都不许撑出视口（settings-console 的列轨 minmax(0,1fr) 防的就是这个）
  await page.setViewportSize({ width: 390, height: 844 });
  await sleep(400);
  const fit = await page.evaluate(() => {
    const s = document.querySelector(".art-sheet");
    if (!s) return { ok: false };
    const box = s.getBoundingClientRect();
    const rowsIn = [...s.querySelectorAll(".art-row")].every((r) => r.getBoundingClientRect().right <= box.right + 1);
    return { ok: box.right <= window.innerWidth + 1 && rowsIn, width: Math.round(box.width), vw: window.innerWidth };
  });
  check("390px 下弹窗与行都不撑出视口", fit.ok === true, JSON.stringify(fit));
  await page.screenshot({ path: path.join(OUT, "2-artifacts-390.png"), animations: "disabled" });
  // 字号 150%：底栏（st-foot）还得在弹窗里看得见（AGENTS：弹层改完要看一眼底栏）
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.evaluate(() => document.documentElement.style.setProperty("--ui-scale", "1.5"));
  await sleep(400);
  const foot = await page.evaluate(() => {
    const s = document.querySelector(".art-sheet");
    const f = s?.querySelector(".st-foot");
    if (!s || !f) return { ok: false };
    const sb = s.getBoundingClientRect();
    const fb = f.getBoundingClientRect();
    return {
      ok: fb.bottom <= sb.bottom + 1 && fb.height > 0 && fb.bottom <= window.innerHeight + 1,
      footBottom: Math.round(fb.bottom),
      sheetBottom: Math.round(sb.bottom),
      vh: window.innerHeight,
    };
  });
  check("字号 150% 下底栏仍在弹窗里", foot.ok === true, JSON.stringify(foot));
  await page.screenshot({ path: path.join(OUT, "3-artifacts-150.png"), animations: "disabled" });
} catch (err) {
  console.log("FAIL — 探针抛错：", err?.message ?? err);
  results.push({ name: "探针跑完", ok: false });
  console.log(log.join("").slice(-3000));
} finally {
  await browser?.close().catch(() => {});
  bridge.kill("SIGTERM");
  fs.rmSync(WORK, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\nartifacts-delivered: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
