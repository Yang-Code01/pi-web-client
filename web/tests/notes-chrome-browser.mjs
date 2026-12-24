/**
 * 笔记弹窗顶栏 / 滚动 / 最大化的浏览器测试：
 * 1. 标签区整块在编辑区顶栏 ⓘ 右边、不在滚动区里；15 个标签时 chips 横向溢出、输入框仍可见、滚轮可横滑。
 * 2. 标题 + 格式工具栏固定在滚动区外（滚 400px 不动），正文 + 附件一起滚；滚动条出现后正文与固定头同中心线。
 * 3. 最大化按钮在 × 左边；点击后铺满视口、圆角 0、正文列宽上限 1100px（还原 740px）；localStorage 记忆，新建实例保持。
 * 4. 真实鼠标双击顶栏空白处切换最大化，且不把 `pi.dialogGeom` 里 notes 的 l / t 清掉；双击搜索框不触发。
 *
 *   node web/tests/notes-chrome-browser.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { loadPlaywright } from "../../tools/playwright.mjs";

const bundled = await build({
  entryPoints: [fileURLToPath(new URL("../src/notesheet.ts", import.meta.url))],
  bundle: true,
  format: "iife",
  globalName: "Notes",
  platform: "browser",
  write: false,
  logLevel: "silent",
  loader: { ".css": "empty" },
});
const code = bundled.outputFiles[0].text;
const css = ["theme-tokens.css", "styles.css", "notes.css"]
  .map((f) => readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), "utf8"))
  .join("\n");

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1400, height: 800 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (err) => errors.push(String(err)));
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(msg.text());
});
await page.route("http://notes.test/**", (route) =>
  route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body><div id=app></div></body></html>" }),
);
await page.goto("http://notes.test/");
await page.addStyleTag({ content: css });
await page.addScriptTag({ content: code });

await page.evaluate(() => {
  const now = Date.now();
  const note = (over) => ({
    id: "n1",
    kind: "bug",
    status: "pending",
    title: "旧标题",
    body: "<p>第一段</p>",
    shots: [],
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    ...over,
  });
  window.__notes = [note({}), note({ id: "n2", status: "done", title: "第二条" })];
  window.__sent = [];
  window.__host = {
    send: (m) => window.__sent.push(m),
    notes: () => window.__notes,
    prefill() {},
    newSessionWith() {},
    openImage() {},
  };
  window.__mount = () => {
    const sheet = new globalThis.Notes.NotesSheet(window.__host);
    window.__sheet = sheet;
    sheet.mount(document.getElementById("app"));
    return sheet;
  };
});

const p1 = await page.evaluate(async () => {
  const q = (s) => document.querySelector(s);
  const qa = (s) => [...document.querySelectorAll(s)];
  const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  localStorage.clear();
  // 预置 notes 窗口的位置 / 尺寸记忆：验证双击顶栏切最大化不会顺手清掉 l / t（dialoggeom 的 resetPos 会清）。
  localStorage.setItem("pi.dialogGeom", JSON.stringify({ notes: { w: 900, h: 600, l: 40, t: 30 } }));
  window.__mount();
  await wait(700);
  await raf();
  q('.nc-row[data-id="n1"]').click();
  await raf();

  const out = {};
  // 固定头 / 滚动区结构
  const fixed = q(".nc-doc-fixed");
  const scroll = q(".nc-doc-scroll");
  out.fixedHasTitle = Boolean(fixed?.querySelector(".nc-title"));
  out.fixedHasToolbar = Boolean(fixed?.querySelector(".nc-toolbar"));
  out.scrollHasBody = Boolean(scroll?.querySelector(".nc-body"));
  out.scrollHasAttach = Boolean(scroll?.querySelector(".nc-attach"));
  out.scrollHasTitle = Boolean(scroll?.querySelector(".nc-title"));
  out.scrollHasToolbar = Boolean(scroll?.querySelector(".nc-toolbar"));

  // 标签区在顶栏 ⓘ 右边、不在滚动区
  const top = q(".nc-doc-top");
  const infoBtn = q('.nc-doc-top button[title="信息抽屉"]');
  const tagsRow = q(".nc-doc-top .nc-tags-row");
  out.infoBeforeTags = Boolean(
    infoBtn && tagsRow && infoBtn.compareDocumentPosition(tagsRow) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  out.tagsOutsideScroll = Boolean(tagsRow && !scroll.contains(tagsRow));
  out.inputPresent = Boolean(q(".nc-tags-row .nc-doc-tag-input"));

  // 15 个标签：chips 横向溢出、输入框仍完整留在顶栏内、滚轮能横滑
  const names = ["aa", "bb", "cc", "dd", "ee", "ff", "gg", "hh", "ii", "jj", "kk", "ll", "mm", "nn", "oo"];
  for (const t of names) {
    const inp = q(".nc-tags-row .nc-doc-tag-input");
    inp.value = t;
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  }
  out.tagCount = qa(".nc-tag-chips .nc-doc-tag").length;
  const chips = q(".nc-tag-chips");
  const tagInput = q(".nc-tags-row .nc-doc-tag-input");
  out.chipsOverflow = chips.scrollWidth > chips.clientWidth;
  out.chipsOverflowX = getComputedStyle(chips).overflowX;
  const topRect = top.getBoundingClientRect();
  const inputRect = tagInput.getBoundingClientRect();
  out.inputVisible = inputRect.width > 0 && inputRect.right <= topRect.right + 1;
  chips.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true }));
  out.wheelScrolled = chips.scrollLeft > 0;

  // 滚动：标题 / 工具栏不动，正文 + 附件一起滚；滚动条出现后仍与固定头同中心线
  const body = q(".nc-body");
  body.innerHTML = Array.from({ length: 150 }, (_, i) => `<p>第 ${i} 段</p>`).join("");
  const attach = q(".nc-attach");
  attach.hidden = false;
  attach.innerHTML = '<div style="height:120px">attachment</div>';
  await raf();
  out.scrollable = scroll.scrollHeight > scroll.clientHeight;
  const title0 = q(".nc-title").getBoundingClientRect();
  const toolbar0 = q(".nc-toolbar").getBoundingClientRect();
  const bodyTop0 = body.getBoundingClientRect().top;
  const attachTop0 = attach.getBoundingClientRect().top;
  scroll.scrollTop = 400;
  await raf();
  out.scrolled = scroll.scrollTop;
  const title1 = q(".nc-title").getBoundingClientRect();
  out.titleStays = Math.abs(title1.top - title0.top) < 0.5;
  out.toolbarStays = Math.abs(q(".nc-toolbar").getBoundingClientRect().top - toolbar0.top) < 0.5;
  out.bodyMoves = bodyTop0 - body.getBoundingClientRect().top > 300;
  out.attachMoves = attachTop0 - attach.getBoundingClientRect().top > 300;
  out.scrollbarGutter = getComputedStyle(scroll).scrollbarGutter;
  const bodyRect = body.getBoundingClientRect();
  out.colCenterDelta = Math.abs(title1.left + title1.width / 2 - (bodyRect.left + bodyRect.width / 2));
  scroll.scrollTop = 0;

  // 最大化按钮：× 左边；点击铺满 / 还原、列宽 740 ↔ 1100、localStorage 记忆
  const closeBtn = [...qa(".notes-head button")].find((b) => b.title === "关闭");
  const maxBtn = closeBtn?.previousElementSibling;
  out.maxBeforeClose = Boolean(maxBtn && maxBtn.classList.contains("icon-btn"));
  const sheetEl = q(".notes-sheet");
  out.innerMax0 = getComputedStyle(q(".nc-doc-inner")).maxWidth;
  maxBtn.click();
  await raf();
  out.maxOn = sheetEl.classList.contains("max") && q(".notes-back").classList.contains("sheet-max-on");
  out.maxLs = localStorage.getItem("pi-web.notes.max");
  out.maxAria = maxBtn.getAttribute("aria-pressed");
  const sr = sheetEl.getBoundingClientRect();
  out.maxSize = [Math.round(sr.width), Math.round(sr.height)];
  out.viewport = [innerWidth, innerHeight];
  out.maxRadius = getComputedStyle(sheetEl).borderRadius;
  out.innerMax1 = getComputedStyle(q(".nc-doc-inner")).maxWidth;
  out.gripHidden = q(".notes-back > .win-grip")?.hidden;
  maxBtn.click();
  await raf();
  out.restored = !sheetEl.classList.contains("max") && localStorage.getItem("pi-web.notes.max") === "0";
  out.innerMaxBack = getComputedStyle(q(".nc-doc-inner")).maxWidth;

  out.geomBeforeDbl = JSON.parse(localStorage.getItem("pi.dialogGeom")).notes;
  return out;
});

/** 当前选择器中心的屏幕坐标（窗口最大化 / 还原后坐标会变，每次现量）。 */
const pointOf = (sel) =>
  page.evaluate((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }, sel);

assert.equal(p1.fixedHasTitle, true, "固定头应包含标题");
assert.equal(p1.fixedHasToolbar, true, "固定头应包含格式工具栏");
assert.equal(p1.scrollHasBody, true, "滚动区应包含正文");
assert.equal(p1.scrollHasAttach, true, "滚动区应包含附件区");
assert.equal(p1.scrollHasTitle, false, "标题不应在滚动区里");
assert.equal(p1.scrollHasToolbar, false, "格式工具栏不应在滚动区里");
assert.equal(p1.infoBeforeTags, true, "标签区应在 ⓘ 信息抽屉按钮右边");
assert.equal(p1.tagsOutsideScroll, true, "标签区不应在滚动区里");
assert.equal(p1.inputPresent, true, "顶栏标签区应有「+ 添加标签」输入框");
assert.equal(p1.tagCount, 15, "应能通过输入框加满 15 个标签");
assert.equal(p1.chipsOverflow, true, "15 个标签时 chips 应横向溢出");
assert.equal(p1.chipsOverflowX, "auto", "chips 容器应可横向滚动");
assert.equal(p1.inputVisible, true, "chips 溢出时输入框仍应完整可见");
assert.equal(p1.wheelScrolled, true, "滚轮应能横向滚动 chips");
assert.equal(p1.scrollable, true, "正文应撑出滚动");
assert.equal(p1.scrolled, 400);
assert.equal(p1.titleStays, true, "滚动时标题应固定不动");
assert.equal(p1.toolbarStays, true, "滚动时格式工具栏应固定不动");
assert.equal(p1.bodyMoves, true, "滚动时正文应跟随滚动");
assert.equal(p1.attachMoves, true, "滚动时附件区应跟随正文一起滚");
assert.equal(p1.scrollbarGutter, "stable both-edges", "滚动区应留常驻 gutter，滚动条出现不挤正文列");
assert.ok(p1.colCenterDelta < 0.6, `滚动条出现后正文列应与固定头同中心线（差 ${p1.colCenterDelta}px）`);
assert.equal(p1.maxBeforeClose, true, "最大化按钮应是 × 左边的 icon-btn");
assert.equal(p1.innerMax0, "740px", "默认正文列宽上限应是 740px");
assert.equal(p1.maxOn, true, "点最大化应挂上 max / sheet-max-on");
assert.equal(p1.maxLs, "1", "最大化状态应写 localStorage");
assert.equal(p1.maxAria, "true", "最大化按钮 aria-pressed 应为 true");
assert.deepEqual(p1.maxSize, p1.viewport, "最大化应铺满整个窗口");
assert.equal(p1.maxRadius, "0px", "最大化应去圆角");
assert.equal(p1.innerMax1, "1100px", "最大化时正文列宽上限应是 1100px");
assert.equal(p1.gripHidden, true, "最大化时应收起窗口缩放抓手");
assert.equal(p1.restored, true, "再点一次应还原并写回 0");
assert.equal(p1.innerMaxBack, "740px", "还原后正文列宽上限回到 740px");
assert.equal(p1.geomBeforeDbl.l, 40, "预置窗口位置 l 应原样保留");
assert.equal(p1.geomBeforeDbl.t, 30, "预置窗口位置 t 应原样保留");

// 真实鼠标双击顶栏空白处：切最大化，且不清掉 pi.dialogGeom 里 notes 的 l / t
const headPoint = await pointOf(".notes-head-title");
await page.mouse.dblclick(headPoint[0], headPoint[1]);
const p2 = await page.evaluate(async () => {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return {
    maxed: document.querySelector(".notes-sheet").classList.contains("max"),
    ls: localStorage.getItem("pi-web.notes.max"),
    geom: JSON.parse(localStorage.getItem("pi.dialogGeom")).notes,
  };
});
assert.equal(p2.maxed, true, "真实双击顶栏空白处应切到最大化");
assert.equal(p2.ls, "1", "双击最大化的状态应写 localStorage");
assert.equal(p2.geom.l, 40, "双击顶栏触发最大化时不应顺手清掉 notes 的窗口位置 l");
assert.equal(p2.geom.t, 30, "双击顶栏触发最大化时不应顺手清掉 notes 的窗口位置 t");

// 双击搜索输入框不触发最大化
const searchPoint = await pointOf(".notes-head-search");
await page.mouse.dblclick(searchPoint[0], searchPoint[1]);
const p3 = await page.evaluate(async () => {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { maxed: document.querySelector(".notes-sheet").classList.contains("max") };
});
assert.equal(p3.maxed, true, "双击搜索输入框不应切换最大化");

// 再双击顶栏空白处还原：列宽回 740px，窗口几何（900×600、l40/t30）铺回来
const headPoint2 = await pointOf(".notes-head-title");
await page.mouse.dblclick(headPoint2[0], headPoint2[1]);
const p4 = await page.evaluate(async () => {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const sheet = document.querySelector(".notes-sheet");
  const r = sheet.getBoundingClientRect();
  return {
    maxed: sheet.classList.contains("max"),
    ls: localStorage.getItem("pi-web.notes.max"),
    w: Math.round(r.width),
    h: Math.round(r.height),
    geom: JSON.parse(localStorage.getItem("pi.dialogGeom")).notes,
  };
});
assert.equal(p4.maxed, false, "再双击顶栏空白处应还原");
assert.equal(p4.ls, "0", "还原状态应写 localStorage");
assert.equal(p4.w, 900, "还原后窗口宽应回到记忆值");
assert.equal(p4.h, 600, "还原后窗口高应回到记忆值");
assert.equal(p4.geom.l, 40, "还原后 notes 的窗口位置 l 应保持不变");
assert.equal(p4.geom.t, 30, "还原后 notes 的窗口位置 t 应保持不变");

// 新建实例仍保持最大化（localStorage 记忆）
const p5 = await page.evaluate(async () => {
  const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const closeBtn = [...document.querySelectorAll(".notes-head button")].find((b) => b.title === "关闭");
  closeBtn.previousElementSibling.click();
  await raf();
  const onBefore = document.querySelector(".notes-sheet").classList.contains("max");
  window.__sheet.close();
  await new Promise((r) => setTimeout(r, 120));
  window.__mount();
  await new Promise((r) => setTimeout(r, 60));
  await raf();
  return {
    onBefore,
    maxAfter: Boolean(document.querySelector(".notes-sheet.max")),
    backMax: document.querySelector(".notes-back").classList.contains("sheet-max-on"),
    ls: localStorage.getItem("pi-web.notes.max"),
  };
});
assert.equal(p5.onBefore, true, "点按钮应能切到最大化");
assert.equal(p5.maxAfter, true, "重新打开面板应保持最大化");
assert.equal(p5.backMax, true, "重新打开后遮罩应带 sheet-max-on");
assert.equal(p5.ls, "1", "最大化状态应在 localStorage 中");
assert.deepEqual(errors, [], `页面控制台不应有错误：${errors.join(" | ")}`);

await browser.close();
console.log("notes-chrome browser: ok");
