/**
 * 记录面板三个回归（2026-11-20 用户报的 bug）：
 *   1. 中文输入法上屏的最后一句：Chrome 最后一次 input 带 isComposing，之后只有 compositionend，
 *      以前不算「改过」，停手自动保存 / 关面板都不存 → 最后一句丢。
 *   2. 记忆：关掉再开，上次选中的那条要原样选中（以前 focusComposer 先开了新草稿，把记忆里的 sel 冲成 null）。
 *   3. 进了「⚡ AI 出错记录」以后，左侧分区栏还在，点 bug 能回去。
 *
 * 跑：node probes/notes-panel-regress.mjs（先 npm run build:bridge && npm run build:web）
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
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), "pi-notes-regress-"));
const AGENT = fs.mkdtempSync(path.join(os.tmpdir(), "pi-notes-regress-agent-"));

let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, what) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await sleep(120);
  }
  throw new Error(`超时：${what}`);
};

// 从 pi 会话里跑探针时环境里带着 `PI_HOST_LINK` 之类：不清掉的话隔离桥会去连壳（并辎在真会话上）。
const SANITIZED = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("PI_")));

const child = spawn(process.execPath, [BRIDGE], {
  cwd: REPO,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...SANITIZED,
    PI_WEB_PORT: String(PORT),
    PI_WEB_STATE: STATE,
    PI_AGENT_DIR: AGENT,
    PI_WEB_ROOT: DIST,
    PI_WEB_NO_EXT: "1",
  },
});
child.stderr.on("data", () => {});
process.on("exit", () => {
  try {
    child.kill();
  } catch {
    /* gone */
  }
});

const notesOnDisk = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(STATE, "notes", "bug-notes.json"), "utf8")).notes ?? [];
  } catch {
    return [];
  }
};

let browser;
try {
  await until(() => fs.existsSync(path.join(STATE, "passphrase.txt")), 20000, "passphrase");
  await until(async () => (await fetch(`${BASE}/healthz`).catch(() => null))?.ok, 20000, "healthz");
  const passphrase = fs.readFileSync(path.join(STATE, "passphrase.txt"), "utf8").trim();

  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 880 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  page.on("dialog", (d) => void d.accept());
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  if (await page.locator('input[type="password"]').count()) {
    await page.fill('input[type="password"]', passphrase);
    await page.click('button:has-text("进入")');
  }
  await page.waitForSelector('[data-act="notes"]', { timeout: 20000 });
  const openPanel = async () => {
    await page.locator('[data-act="notes"]').click();
    await page.waitForSelector(".notes-sheet", { timeout: 5000 });
  };
  const closePanel = async () => {
    await page.keyboard.press("Escape");
    await until(async () => (await page.locator(".notes-sheet").count()) === 0, 4000, "面板关掉");
  };

  // ---- 1. 输入法上屏的最后一句要存上
  await openPanel();
  await page.fill(".nc-title", "第一条");
  const cdp = await ctx.newCDPSession(page);
  await page.click(".nc-body");
  await page.keyboard.type("abc ");
  await sleep(1300); // 先落一次盘
  await until(async () => notesOnDisk().length === 1, 5000, "第一条落盘");
  // 输入法：组字 → 上屏（Chrome 里只剩 compositionend，没有 isComposing=false 的 input）
  await cdp.send("Input.imeSetComposition", { text: "zui", selectionStart: 3, selectionEnd: 3 });
  await cdp.send("Input.insertText", { text: "最后一句" });
  await sleep(1400);
  const body1 = notesOnDisk()[0]?.body ?? "";
  check("输入法上屏的最后一句自动保存了", body1.includes("最后一句"), body1);

  // 再上屏一句后立刻关面板：flush 也得带上它
  await cdp.send("Input.imeSetComposition", { text: "ye", selectionStart: 2, selectionEnd: 2 });
  await cdp.send("Input.insertText", { text: "也要在" });
  await closePanel();
  await sleep(800);
  const body2 = notesOnDisk()[0]?.body ?? "";
  check("上屏后马上关面板也存上了", body2.includes("也要在"), body2);

  // ---- 2. 记忆：再记一条、选回第一条，关掉再开，还是第一条
  await openPanel();
  await page.locator(".notes-head-new").click();
  await page.fill(".nc-title", "第二条");
  await page.click(".nc-body");
  await page.keyboard.type("second");
  await until(async () => notesOnDisk().length === 2, 5000, "第二条落盘");
  const firstId = notesOnDisk().find((n) => n.title === "第一条")?.id;
  await page.locator(`.nc-row[data-id="${firstId}"]`).click();
  await closePanel();
  await openPanel();
  await until(async () => (await page.locator(".nc-row").count()) === 2, 4000, "列表回来");
  await sleep(300);
  const onId = await page
    .locator(".nc-row.on")
    .getAttribute("data-id")
    .catch(() => null);
  check("重开面板后选中的还是上次那条", onId === firstId, `on=${onId} want=${firstId}`);
  check(
    "正文区填的就是那条",
    (await page.locator(".nc-title").inputValue()) === "第一条",
    await page.locator(".nc-title").inputValue(),
  );
  check("没有多出一条空草稿", notesOnDisk().length === 2, String(notesOnDisk().length));

  // ---- 3. 进 AI 出错记录，再回 bug
  await page.locator('.nc-nav-item[data-key="failures"]').click();
  await sleep(300);
  check("出错记录：账本亮出来", await page.locator(".fail-wrap").isVisible());
  check("出错记录：分区栏还在", await page.locator(".nc-nav").isVisible());
  check(
    "出错记录：列表 / 正文让位",
    !(await page.locator(".nc-list").isVisible()) && !(await page.locator(".nc-doc").isVisible()),
  );
  await page.locator('.nc-nav-item[data-key="bug"]').click();
  await sleep(300);
  check(
    "点 bug 回到记录列表",
    (await page.locator(".nc-list").isVisible()) && !(await page.locator(".fail-wrap").isVisible()),
  );

  // 记在出错记录里关掉，再开也能回去
  await page.locator('.nc-nav-item[data-key="failures"]').click();
  await closePanel();
  await openPanel();
  await sleep(300);
  check(
    "重开停在出错记录，分区栏照样在",
    (await page.locator(".fail-wrap").isVisible()) && (await page.locator(".nc-nav").isVisible()),
  );
  await page.locator('.nc-nav-item[data-key="bug"]').click();
  await sleep(300);
  check("重开后也能点回 bug", await page.locator(".nc-list").isVisible());

  // ---- 4. 截图：点缩略图在页面内开灯箱（dialog 方式），不新开标签页
  await page.locator(`.nc-row[data-id="${firstId}"]`).click();
  await page.evaluate(async () => {
    const dt = new DataTransfer();
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 200;
    const g = canvas.getContext("2d");
    g.fillStyle = "#c0392b";
    g.fillRect(0, 0, 320, 200);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
    dt.items.add(new File([blob], "shot.png", { type: "image/png" }));
    document
      .querySelector(".nc-body")
      .dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await until(async () => (await page.locator(".nc-shots .nc-shot img").count()) === 1, 8000, "缩略图出现");
  await until(() => (notesOnDisk().find((n) => n.id === firstId)?.shots?.length ?? 0) === 1, 8000, "截图落盘");
  check("贴图后缩略图与落盘都在", true);
  const tabsBefore = ctx.pages().length;
  await page.locator(".nc-shots .nc-shot img").first().click();
  await page.waitForSelector(".image-view", { timeout: 4000 }).catch(() => {});
  check("点截图在页面内开灯箱", (await page.locator(".image-view").count()) === 1);
  check("不新开标签页", ctx.pages().length === tabsBefore, `${ctx.pages().length - tabsBefore} 个新页`);
  check(
    "灯箱盖在记录面板上面（不是被面板遮住）",
    await page.evaluate(() => {
      const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      return !!hit?.closest(".image-view");
    }),
  );
  await page.keyboard.press("Escape");
  await until(async () => (await page.locator(".image-view").count()) === 0, 3000, "Esc 关灯箱");
  check("Esc 先关灯箱、面板还在", (await page.locator(".notes-sheet").count()) === 1);

  // ---- 5. 「交给 agent」菜单：整个留在窗口里 + 技能勾选
  // 窗口矮到放不下这条菜单（分屏 / 小笔记本 + 大字号就是这种比例）：旧写法
  // （menu 顶 = 锚点底 +6）会让整块戳出窗口下沿，点不到下面那项。
  await page.setViewportSize({ width: 1280, height: 560 });
  await page.waitForTimeout(200);
  await page.locator('.nc-actions button:has-text("交给 agent")').click();
  await page.waitForSelector(".note-handoff", { timeout: 4000 });
  const menuBox = await page.locator(".note-handoff").boundingBox();
  const btnBox = await page.locator('.nc-actions button:has-text("交给 agent")').boundingBox();
  const view = page.viewportSize();
  check(
    "菜单整个在窗口里（不再从底栏下面戳出去）",
    !!menuBox && menuBox.y >= 0 && menuBox.y + menuBox.height <= view.height,
    `${JSON.stringify(menuBox)} / 窗口 ${JSON.stringify(view)}`,
  );
  check(
    "菜单没盖住它自己的锚点（贴上或贴下）",
    !!menuBox && !!btnBox && (menuBox.y + menuBox.height <= btnBox.y + 1 || menuBox.y >= btnBox.y + btnBox.height - 1),
    `${JSON.stringify(menuBox)} vs ${JSON.stringify(btnBox)}`,
  );
  const skillBox = page.locator(".note-handoff .handoff-skill input");
  check(
    "菜单两项 + 一行技能勾选、默认不勾",
    (await page.locator(".note-handoff button").count()) === 2 &&
      (await skillBox.count()) === 1 &&
      !(await skillBox.isChecked()),
  );
  await page.locator(".note-handoff .handoff-skill").click();
  check("点一行就勾上、菜单不关", (await skillBox.isChecked()) && (await page.locator(".note-handoff").count()) === 1);
  check("勾选落 localStorage", (await page.evaluate(() => localStorage.getItem("pi.notes.handoffSkill"))) === "1");
  await page.locator(".note-handoff .handoff-skill").click();
  check(
    "再点一下取消、也落盘",
    !(await skillBox.isChecked()) && (await page.evaluate(() => localStorage.getItem("pi.notes.handoffSkill"))) === "0",
  );
  // P1 回归（评审抓到的）：勾选那一行是「点了不关菜单」的控件，旧实现在 document 上挂
  // `{ once: true }` —— 那一下就被消耗掉了，之后点菜单外面再也关不掉（只剩 Esc 或菜单项）。
  const listBox = await page.locator(".nc-list").boundingBox();
  await page.mouse.click(listBox.x + 24, listBox.y + 12);
  await until(async () => (await page.locator(".note-handoff").count()) === 0, 2000, "点菜单外面关菜单");
  check("勾过技能后，点菜单外面照样关得掉", (await page.locator(".notes-sheet").count()) === 1);
  await page.locator('.nc-actions button:has-text("交给 agent")').click();
  await page.waitForSelector(".note-handoff", { timeout: 4000 });
  await page.keyboard.press("Escape");
  await until(async () => (await page.locator(".note-handoff").count()) === 0, 3000, "Esc 关菜单");
  check("Esc 先关菜单、面板还在", (await page.locator(".notes-sheet").count()) === 1);

  // 勾上技能再选出口：没开会话时落到新建会话面板，名字框预填标题（正文带着前缀进输入框）。
  await page.locator('.nc-actions button:has-text("交给 agent")').click();
  await page.waitForSelector(".note-handoff", { timeout: 4000 });
  await page.locator(".note-handoff .handoff-skill").click();
  await page.locator(".note-handoff button").first().click();
  await page.waitForSelector(".new-sheet", { timeout: 5000 }).catch(() => {});
  check(
    "选出口后落到新建会话，名字预填了标题",
    (await page.locator(".new-sheet").count()) === 1 && (await page.locator("#ns-new-name").inputValue()) === "第一条",
    await page
      .locator("#ns-new-name")
      .inputValue()
      .catch(() => "没有名字框"),
  );
  await page.keyboard.press("Escape");
  check("页面没抛错", errors.length === 0, errors.join(" | "));
} catch (e) {
  failures++;
  console.log("FAIL", e?.message ?? e);
} finally {
  await browser?.close();
}
console.log(failures ? `\n${failures} 项失败` : "\n全部通过");
child.kill();
process.exit(failures ? 1 : 0);
