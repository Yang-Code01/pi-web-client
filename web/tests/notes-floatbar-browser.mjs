/**
 * 笔记富文本编辑器选区浮动格式条（`web/src/notes/editor-float.ts`）与 `/` 菜单的层级 / 归属测试。
 *
 * 回归目标：浮动条 z-index 为 220（高于 `.sheet-back` 的 60），一旦只看「选区还在正文里」而不看
 * 正文焦点和是否被上层浮层盖住，打开随手问、终端 dock 或点进标题栏时，浮动条就会漂到别的窗口上面。
 *
 *   node web/tests/notes-floatbar-browser.mjs
 */
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { loadPlaywright } from "../../tools/playwright.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const bundled = await build({
  stdin: {
    contents: `
      import { NotesSheet } from "./web/src/notesheet.ts";
      import { ScratchChat } from "./web/src/scratch.ts";
      import "./web/src/theme-tokens.css";
      import "./web/src/styles.css";
      import "./web/src/notes.css";
      import "./web/src/mac-base.css";
      import "./web/src/mac.css";
      window.__Mods = { NotesSheet, ScratchChat };
    `,
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  format: "iife",
  platform: "browser",
  outfile: "bundle.js",
  write: false,
  logLevel: "silent",
});
const js = bundled.outputFiles.find((f) => f.path.endsWith(".js")).text;
const css = bundled.outputFiles
  .filter((f) => f.path.endsWith(".css"))
  .map((f) => f.text)
  .join("\n");

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
// 按钮文案来自 tr()：locale 钉成 zh-CN。
const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1440, height: 860 } });
const page = await context.newPage();
await page.route("http://notes-float.test/**", (route) =>
  route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html data-ui="mac" data-theme="dark"><head><style>${css}</style></head>
      <body><div id="app" style="position:relative;height:100vh"></div></body></html>`,
  }),
);
await page.goto("http://notes-float.test/");
await page.addScriptTag({ content: js });

const SAMPLE = "<p>上海的限制网约车是什么情况，运力规模与驾驶员门槛，车证从 2023 年 7 月起暂停新增。</p>";

async function openFreshNotes(html = SAMPLE) {
  await page.evaluate((bodyHtml) => {
    document.querySelectorAll(".notes-back, .scratch-back, .term-dock-fake").forEach((n) => n.remove());
    const { NotesSheet, ScratchChat } = window.__Mods;
    window.scratch = new ScratchChat({ send: () => {}, models: () => [] });
    window.notes = new NotesSheet({
      send: () => {},
      notes: () => [],
      folders: () => [],
      prefill: () => {},
      newSessionWith: () => {},
    });
    window.notes.mount(document.getElementById("app"));
    window.notes.focusComposer();
    window.notes.editor.setHtml(bodyHtml);
  }, html);
  await page.waitForTimeout(500); // 等 mac 入场动画（带 transform）播完，取稳定 rect
}

/** 选中第 index 段的全部文字；模拟真实鼠标拖选时同步派发 mouseup。 */
async function selectParagraph(index = 0) {
  await page.evaluate((idx) => {
    const body = document.querySelector(".notes-sheet .rich");
    body.focus();
    const p = body.querySelectorAll("p")[idx];
    const range = document.createRange();
    range.selectNodeContents(p);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  }, index);
  await page.waitForTimeout(60);
}

const barVisible = () => page.evaluate(() => Boolean(document.querySelector(".nc-float-bar")?.isConnected));
const slashVisible = () => page.evaluate(() => Boolean(document.querySelector(".nc-slash-pop")?.isConnected));

try {
  // 1. 正向：正文选中文字弹出浮动条，点「高亮」把选中文字包进 <mark>，点完浮条收起
  await openFreshNotes();
  await selectParagraph();
  assert.equal(await barVisible(), true, "正文选中文字后应出现浮动格式条");
  const barBox = await page.evaluate(() => {
    const r = document.querySelector(".nc-float-bar").getBoundingClientRect();
    return { w: r.width, h: r.height };
  });
  assert.ok(barBox.w > 100 && barBox.h > 20, `浮动条尺寸异常：${JSON.stringify(barBox)}`);
  await page.click('.nc-float-bar button[title="高亮"]');
  await page.waitForTimeout(60);
  assert.match(
    await page.evaluate(() => document.querySelector(".notes-sheet .rich").innerHTML),
    /<mark>上海的限制网约车/,
    "点浮动条「高亮」应给选中文字加 <mark>",
  );
  assert.equal(await barVisible(), false, "执行完浮动条命令后应收起");

  // 2. 正向：点「B」加粗选区（验证 mousedown 外部监听不会把按钮 click 吞掉）
  await openFreshNotes();
  await selectParagraph();
  await page.click('.nc-float-bar button[title="粗体"]');
  await page.waitForTimeout(60);
  assert.match(
    await page.evaluate(() => document.querySelector(".notes-sheet .rich").innerHTML),
    /<(b|strong)>/,
    "点浮动条「B」应加粗选中文字",
  );

  // 3. 核心 bug：笔记里还留着选区时打开随手问（顶栏 / 快捷键走 scratch.open()，不触发正文 mouseup），
  //    浮动条必须立即收起，且后续在别处 mouseup 也不能把它重新招出来。
  await openFreshNotes();
  await selectParagraph();
  await page.evaluate(() => window.scratch.open());
  await page.waitForTimeout(60);
  assert.equal(await barVisible(), false, "打开随手问后笔记浮动格式条不应漂在随手问上面");
  await page.evaluate(() => {
    // 浏览器 focus() 不会自动折叠 contenteditable 里的选区；即便选区残留，全局 mouseup 也不该复活浮条。
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  });
  await page.waitForTimeout(60);
  assert.equal(await barVisible(), false, "随手问开着时全局 mouseup 不应重新弹出笔记浮动条");
  await page.evaluate(() => window.scratch.close());
  await page.waitForTimeout(60);
  assert.equal(await barVisible(), false, "关掉随手问后也不应自动冒出残留选区的浮动条");

  // 4. 选中正文后把焦点移到标题输入框：正文失焦即收起，不需要等用户点一下折叠选区
  await openFreshNotes();
  await selectParagraph();
  await page.evaluate(() => document.querySelector(".notes-sheet .nc-title").focus());
  await page.waitForTimeout(60);
  assert.equal(await barVisible(), false, "焦点离开正文到标题输入框后浮动条应收起");

  // 5. 非模态浮层（如终端 dock z-index:80）盖在正文选区上方时：不弹浮动条
  await openFreshNotes();
  await page.evaluate(() => {
    const body = document.querySelector(".notes-sheet .rich");
    const r = body.getBoundingClientRect();
    const dock = document.createElement("div");
    dock.className = "term-dock-fake";
    dock.dataset.macSurface = "dock";
    Object.assign(dock.style, {
      position: "fixed",
      left: `${r.left - 20}px`,
      top: `${r.top - 60}px`,
      width: `${r.width + 40}px`,
      height: "160px",
      zIndex: "80",
      background: "#111",
      color: "#eee",
    });
    dock.textContent = "terminal output overlaying note";
    document.getElementById("app").append(dock);
  });
  await selectParagraph();
  assert.equal(await barVisible(), false, "选区被更高层非模态浮窗盖住时不应弹出笔记浮动条");

  // 6. 正向：键盘 Shift+方向键在正文里扩选时浮动条正常出现；Esc 先收浮动条而不是关掉笔记面板
  await openFreshNotes();
  await page.click(".notes-sheet .rich p");
  await page.keyboard.press("Home");
  await page.keyboard.down("Shift");
  for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  await page.waitForTimeout(80);
  assert.equal(await barVisible(), true, "Shift+方向键在正文里选词应弹出浮动条");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(60);
  assert.equal(await barVisible(), false, "按 Esc 应收起浮动条");
  assert.equal(await page.locator(".notes-sheet").count(), 1, "Esc 只收浮动条，不应把笔记面板一起关掉");
  assert.ok(
    await page.evaluate(() => (window.getSelection()?.toString() ?? "").length > 0),
    "Esc 收起浮动条后选区文字应保留",
  );

  // 7. `/` 斜杠菜单：同样挂在 z-index 220，打开随手问 / 点菜单外时必须收起，点菜单项本身仍正常插入
  await openFreshNotes("<p><br></p><p>第二段</p>");
  await page.click(".notes-sheet .rich p");
  await page.keyboard.type("/");
  await page.waitForTimeout(80);
  assert.equal(await slashVisible(), true, "输入 / 应弹出斜杠命令菜单");
  await page.evaluate(() => window.scratch.open());
  await page.mouse.click(200, 700);
  await page.waitForTimeout(80);
  assert.equal(await slashVisible(), false, "打开上层随手问并点击后斜杠菜单不应残留");

  await openFreshNotes("<p><br></p><p>第二段</p>");
  await page.click(".notes-sheet .rich p");
  await page.keyboard.type("/");
  await page.waitForTimeout(80);
  assert.equal(await slashVisible(), true, "再次输入 / 应弹出菜单");
  await page.evaluate(() => document.querySelector(".notes-sheet .nc-title").focus());
  await page.waitForTimeout(60);
  assert.equal(await slashVisible(), false, "焦点移出正文后斜杠菜单应收起");

  await openFreshNotes("<p><br></p><p>第二段</p>");
  await page.click(".notes-sheet .rich p");
  await page.keyboard.type("/");
  await page.waitForTimeout(80);
  await page.locator(".nc-slash-item").filter({ hasText: "引用" }).first().click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator(".notes-sheet .rich blockquote").count(), 1, "点斜杠菜单项仍能正常插入");
  assert.equal(await slashVisible(), false, "选中命令后菜单关闭");

  // 8. 点完「高亮」收起后：同一段选区不闪着重弹；重新选中后恢复弹出
  await openFreshNotes();
  await selectParagraph();
  await page.click('.nc-float-bar button[title="高亮"]');
  await page.waitForTimeout(40);
  await page.evaluate(() => {
    document.dispatchEvent(new Event("selectionchange"));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  });
  await page.waitForTimeout(60);
  assert.equal(await barVisible(), false, "点完高亮后同一段选区不应因 selectionchange / mouseup 又把浮条弹出来");
  await selectParagraph();
  assert.equal(await barVisible(), true, "用户重新选词后浮动条应恢复");

  // 9. 输入法组字期间按 Esc 是取消候选词：浮条不抢这一下（不 defaultPrevented、不收起浮条）
  await openFreshNotes();
  await selectParagraph();
  const imeEsc = await page.evaluate(() => {
    const body = document.querySelector(".notes-sheet .rich");
    const ev = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: true });
    body.dispatchEvent(ev);
    return { prevented: ev.defaultPrevented };
  });
  assert.equal(imeEsc.prevented, false, "输入法组字时按 Esc 不应被浮条 preventDefault");
  assert.equal(await barVisible(), true, "输入法组字时按 Esc 不应收起浮动条");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(40);
  assert.equal(await barVisible(), false, "正常 Esc 仍收起浮条");

  // 10. 开着浮条时打开「新建文件夹」弹窗：浮条收起，在弹窗输入框按 Esc 关掉弹窗而不关笔记面板
  await openFreshNotes();
  await selectParagraph();
  await page.click('.notes-sheet .nc-sec-add[title="新建文件夹"]');
  await page.waitForTimeout(120);
  assert.equal(await barVisible(), false, "打开新建文件夹弹窗后浮条应收起");
  assert.equal(await page.locator(".nc-modal-back:not(.mac-leaving)").count(), 1, "新建文件夹弹窗应已打开");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(80);
  assert.equal(
    await page.locator(".nc-modal-back:not(.mac-leaving)").count(),
    0,
    "在新建文件夹输入框按 Esc 应关掉该弹窗（进入退场移除流程）",
  );
  assert.equal(await page.locator(".notes-sheet").count(), 1, "关掉新建文件夹弹窗时不应把笔记面板一起关掉");

  // 11. 非模态浮窗只盖住「浮条落点」（选区上方）而没盖住选区本身：浮条也不能画在浮窗上面
  await openFreshNotes(
    "<p style='margin-top:160px'>上海的限制网约车是什么情况，运力规模与驾驶员门槛，车证从 2023 年 7 月起暂停新增。</p>",
  );
  await page.evaluate(() => {
    const body = document.querySelector(".notes-sheet .rich");
    body.focus();
    const p = body.querySelector("p");
    const pr = p.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(p);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const lr = Array.from(range.getClientRects()).at(-1);
    const dock = document.createElement("div");
    dock.className = "term-dock-fake";
    dock.dataset.macSurface = "dock";
    Object.assign(dock.style, {
      position: "fixed",
      left: `${lr.left - 40}px`,
      top: `${pr.top - 70}px`,
      width: `${lr.width + 80}px`,
      height: "54px", // 盖在 [pr.top-70, pr.top-16]，覆盖浮条落点但让选区（pr.top 起）露在外面
      zIndex: "80",
      background: "#111",
    });
    document.getElementById("app").append(dock);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  });
  await page.waitForTimeout(80);
  assert.equal(await barVisible(), false, "浮条落点被更高层浮窗盖住时不应把浮条画在浮窗上");

  // 12. 非模态浮窗开着且焦点在其内部 input（不在正文）时：后台 selectionchange 不弹浮条；回到正文重新选词后再弹
  await openFreshNotes();
  await selectParagraph();
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.className = "term-dock-fake";
    box.dataset.macSurface = "dock";
    Object.assign(box.style, {
      position: "fixed",
      right: "10px",
      bottom: "10px",
      width: "220px",
      height: "80px",
      zIndex: "80",
      background: "#111",
    });
    const input = document.createElement("input");
    box.append(input);
    document.getElementById("app").append(box);
    input.focus();
    document.dispatchEvent(new Event("selectionchange"));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  });
  await page.waitForTimeout(40);
  assert.equal(
    await page.evaluate(() => document.querySelector(".notes-sheet .rich").contains(document.activeElement)),
    false,
    "焦点应留在浮窗输入框里",
  );
  assert.equal(await barVisible(), false, "焦点在非正文浮窗里时，后台 selectionchange / mouseup 不应弹笔记浮条");
  await selectParagraph();
  assert.equal(await barVisible(), true, "回到正文重新选词后浮动条恢复");

  console.log("notes-floatbar browser: ok");
} finally {
  await browser.close();
}
