/**
 * 「交给 agent → 预填到当前会话 / 新开一个会话」到底把什么塞进了哪个输入框、新会话叫什么。
 *
 * 隔离桥（临时状态目录）+ 真 Chromium：建 A、B 两个会话 → 在 A 里记一条笔记 →
 * 从记录面板走「预填到当前会话」（落到当前会话 B 的输入框，别漏进 A）；再走「新开一个会话」：
 * 名字框预填成笔记标题、建出来的会话就叫这个名字（#761 以前是空的，建出来叫「新会话」）。
 * 顺带守一下入场动画：记录面板也是窗口，得吃 mac-window-in（358b7a3c 用 enter:"none" 关掉过）。
 *
 * 跑：node probes/notes-handoff.mjs（先 npm run build:bridge && npm run build:web）
 * 在 pi 会话里跑要先摘掉 PI_HOST_LINK / PI_HOST_PID，否则隔离桥会去连正在跑的那个壳。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { REPO } from "../tools/paths.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const { chromium } = await loadPlaywright();

const BRIDGE = path.join(REPO, "bridge", "dist", "index.js");
const DIST = path.join(REPO, "web", "dist");
const PORT = Number(process.env.PI_WEB_PORT ?? 7893);
const BASE = `http://127.0.0.1:${PORT}`;
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pi-handoff-"));
const AGENT = fs.mkdtempSync(path.join(os.tmpdir(), "pi-handoff-agent-"));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "pi-handoff-work-"));

const NOTE_TITLE = "横屏时顶栏被挤出屏幕";
const NOTE_BODY = "A 里记的一条笔记";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await sleep(120);
  }
  throw new Error(`超时：${what}`);
};

/** 断言：不抛错，把失败留到最后一起算，跑一趟就能看到全貌。 */
const failures = [];
const check = (label, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(label);
};

const env = { ...process.env };
// 在 pi 会话里跑：壳会把 PI_HOST_LINK 塞进环境，隔离桥会误以为自己是那个壳的脑。
delete env.PI_HOST_LINK;
delete env.PI_HOST_PID;
const child = spawn(process.execPath, [BRIDGE], {
  cwd: REPO,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...env,
    PI_WEB_PORT: String(PORT),
    PI_WEB_STATE: STATE,
    PI_AGENT_DIR: AGENT,
    PI_WEB_ROOT: DIST,
    PI_WEB_NO_EXT: "1",
  },
});
child.stderr.on("data", (b) => {
  const line = String(b).trim();
  if (line) log("bridge:", line.slice(0, 200));
});
const stop = () => {
  try {
    child.kill();
  } catch {
    /* already gone */
  }
};
process.on("exit", stop);

const composer = (page) => page.evaluate(() => document.querySelector(".composer textarea")?.value ?? "<无输入框>");
const currentTitle = (page) => page.evaluate(() => document.querySelector(".topbar .title")?.textContent ?? "");
const railNames = (page) => page.locator(".session-card .row .name").allTextContents();

let browser;
try {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 20000, "passphrase");
  await until(
    async () => {
      try {
        return (await fetch(`${BASE}/healthz`)).ok;
      } catch {
        return false;
      }
    },
    20000,
    "healthz",
  );
  const passphrase = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();

  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  page.on("dialog", (d) => void d.accept());
  page.on("pageerror", (e) => log("page error:", e.message));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  if (await page.locator('input[type="password"]').count()) {
    await page.fill('input[type="password"]', passphrase);
    await page.click('button:has-text("进入")');
  }
  await page.waitForSelector('[data-act="notes"]', { timeout: 20000 });

  /** 新开会话面板：名字框是 .ns-name；工作目录现在靠 dirpicker 挑（没有可填的路径框），
   *  默认已经落在当前目录；真正切过去靠路径框 + 名字框右边那句「将在 … 新建」。 */
  const nameValue = (page) => page.locator(".sheet.new-sheet input.ns-name").inputValue();
  /** 工作目录靠 dirpicker 挑：路径框（.dir-jump-input）粘绝对路径回车就跳过去。
   *  按钮「新会话」只看 `!current`，默认目录一加载就可点 —— 拿它当等待条件等于没等，
   *  所以这里等的是名字框右边那句目标路径真的换成 WORK。 */
  const whereTarget = () => page.locator(".sheet.new-sheet .ns-where").innerText();
  const pickDir = async () => {
    const jump = page.locator(".sheet.new-sheet .dir-jump-input");
    await jump.fill(WORK);
    await jump.press("Enter");
    const base = path.basename(WORK);
    await until(async () => (await whereTarget()).includes(base), 20000, `跳到工作目录 ${WORK}`);
  };
  const createSession = async (name) => {
    await page.locator(".new-session .btn.primary").click();
    await until(async () => page.locator(".sheet.new-sheet").isVisible(), 8000, "new-sheet");
    await page.locator(".sheet.new-sheet input.ns-name").fill(name);
    await pickDir();
    await page.locator(".sheet.new-sheet .sheet-foot .btn.primary").click();
    await until(async () => (await page.locator(".sheet.new-sheet").count()) === 0, 60000, `会话「${name}」建好`);
    await until(
      async () => (await page.locator(".composer textarea").count()) === 1,
      15000,
      "composer for new session",
    );
    await page.waitForTimeout(400);
  };
  const openNotes = async () => {
    // 「服务已更新」那条 toast 会浮在顶栏上盖住按钮：先关掉它（隔离实例里常常刚好赶上）。
    const x = page.locator(".update-bar .update-bar-x");
    if (await x.count())
      await x
        .first()
        .click({ force: true })
        .catch(() => {});
    await page.click('[data-act="notes"]');
    await page.waitForSelector(".notes-sheet", { timeout: 8000 });
  };
  const closeNotes = async () => {
    await page.keyboard.press("Escape");
    await until(async () => (await page.locator(".notes-sheet").count()) === 0, 5000, "面板关掉");
  };
  /** 从记录面板点「交给 agent ▾ → <item>」。 */
  const handoff = async (item) => {
    await page.locator('.nc-actions button:has-text("交给 agent")').click();
    await page.waitForSelector(".note-handoff", { timeout: 5000 });
    await page.locator(".note-handoff button", { hasText: item }).click();
    await page.waitForTimeout(400);
  };
  /** 左栏默认选中的是最新那条；要交哪条得自己点。 */
  const selectNote = async (title) => {
    await page.locator(".nc-row", { hasText: title }).first().click();
    await page.waitForTimeout(250);
  };

  await createSession("会话A");
  log("A current:", await currentTitle(page));

  // ---- 0. 记一条，顺带量入场动画
  await openNotes();
  await page.fill(".nc-title", NOTE_TITLE);
  await page.fill(".nc-body", NOTE_BODY);
  await page.press(".nc-body", "Enter");
  await until(async () => (await page.locator(".nc-row").count()) === 1, 10000, "笔记入列");
  await page.waitForTimeout(1200); // 等自动保存落盘（dirty 时「交给 agent」会被拦）

  // 面板得跟 Everything / 系统管理一样吃 460ms 的 mac-window-in。
  const panelAnim = await page.evaluate(() => {
    const panel = document.querySelector(".notes-back .notes-sheet");
    return panel ? getComputedStyle(panel).animationName : "no-panel";
  });
  check("记录面板有入场动画 mac-window-in", panelAnim === "mac-window-in", panelAnim);

  const saved = JSON.parse(fs.readFileSync(path.join(STATE, "notes", "bug-notes.json"), "utf8")).notes[0];
  log("note:", JSON.stringify({ title: saved.title, sessionName: saved.sessionName }));
  check("笔记标题存下来了", saved.title === NOTE_TITLE, saved.title);
  await closeNotes();

  await createSession("会话B");
  log("B current:", await currentTitle(page));

  // ---- 1. 预填到当前会话（B）
  await openNotes();
  await handoff("预填到当前会话");
  log("== 预填到当前会话 → B 输入框 ==");
  const bBox = await composer(page);
  log(JSON.stringify(bBox.slice(0, 120)));
  check(
    "B 的输入框就是选中那条笔记",
    bBox.startsWith(`## ${NOTE_TITLE}`) && bBox.includes(NOTE_BODY),
    bBox.slice(0, 80),
  );
  check("正文里不带记录时的会话名", !bBox.includes("会话A") && !bBox.includes("会话B"), bBox.split("\n")[1]);
  log("B 当前:", await currentTitle(page));

  // A 的输入框呢？
  await page.locator(".session-card", { hasText: "会话A" }).first().click();
  await page.waitForTimeout(900);
  const aBox = await composer(page);
  check("交到 B 的文字没漏进 A", !aBox.includes(NOTE_BODY) || aBox === NOTE_BODY, aBox.slice(0, 60));
  log("A 当前:", await currentTitle(page));
  await page.locator(".session-card", { hasText: "会话B" }).first().click();
  await page.waitForTimeout(900);

  // ---- 1.5 两条笔记：交给 agent 的必须是左栏选中的那条，不是最新那条
  await openNotes();
  await page.click(".notes-head-new");
  await page.fill(".nc-title", "第二条");
  await page.fill(".nc-body", "第二条：只该交出这一条");
  await page.press(".nc-body", "Enter");
  await until(async () => (await page.locator(".nc-row").count()) === 2, 10000, "第二条笔记入列");
  await selectNote(NOTE_TITLE);
  await handoff("预填到当前会话");
  const pickedBox = await composer(page);
  log("== 选中的是第一条 → B 的输入框 ==");
  log(JSON.stringify(pickedBox.slice(0, 120)));
  check(
    "两条笔记时交的是左栏选中那条，不是最新那条",
    pickedBox.startsWith(`## ${NOTE_TITLE}`) && !pickedBox.includes("第二条"),
    pickedBox.slice(0, 80),
  );

  // ---- 2. 新开一个会话：名字框预填成笔记标题（#761）
  await openNotes();
  await selectNote(NOTE_TITLE);
  await handoff("新开一个会话");
  await until(async () => page.locator(".sheet.new-sheet").isVisible(), 8000, "新开会话面板");
  const prefillName = await nameValue(page);
  check("名字框预填成笔记标题", prefillName === NOTE_TITLE, JSON.stringify(prefillName));

  // 岔路：填到一半改主意（取消），再点左栏会话，输入框不该被塞东西
  await page.locator(".sheet.new-sheet .sheet-head .btn.ghost", { hasText: "关闭" }).click();
  await until(async () => (await page.locator(".sheet.new-sheet").count()) === 0, 5000, "面板关掉");
  await page.locator(".session-card", { hasText: "会话A" }).first().click();
  await page.waitForTimeout(1200);
  const aBoxAfterCancel = await composer(page);
  check("取消新开会话后再切会话，输入框是空的", aBoxAfterCancel.trim() === "", aBoxAfterCancel.slice(0, 60));
  await createSession("会话C");
  const cBox = await composer(page);
  check("新开的会话不继承那段没交出去的文字", cBox.trim() === "", cBox.slice(0, 60));

  // ---- 3. 正路：名字不动它，直接建；交出的文字进去、会话就叫笔记标题
  await openNotes();
  await selectNote(NOTE_TITLE);
  await handoff("新开一个会话");
  await until(async () => page.locator(".sheet.new-sheet").isVisible(), 8000, "新开会话面板");
  const dName = await nameValue(page);
  check("新开会话面板带着笔记标题", dName === NOTE_TITLE, JSON.stringify(dName));
  await pickDir();
  await page.locator(".sheet.new-sheet .sheet-foot .btn.primary").click();
  await until(async () => (await page.locator(".sheet.new-sheet").count()) === 0, 60000, "会话「笔记标题」建好");
  await page.waitForTimeout(1000);
  const dBox = await composer(page);
  log("== 新开会话（真建出来）→ 新会话的输入框 ==");
  log(JSON.stringify(dBox.slice(0, 120)));
  check("新会话的输入框拿到那段文字", dBox.startsWith(`## ${NOTE_TITLE}`), dBox.slice(0, 60));
  await page.screenshot({ path: path.join(REPO, ".scratch", "notes-handoff", "3-new-session.png") });
  const names = await railNames(page);
  check(
    "建出来的会话叫笔记标题，不是「新会话」",
    names.includes(NOTE_TITLE) && !names.includes("新会话"),
    JSON.stringify(names).slice(0, 200),
  );

  console.log(failures.length ? `\n${failures.length} 项失败：${failures.join(" / ")}` : "\n全部通过");
  if (failures.length) process.exitCode = 1;
  await ctx.close();
} finally {
  await browser?.close();
  stop();
}
