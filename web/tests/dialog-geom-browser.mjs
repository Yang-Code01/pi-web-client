/**
 * 守卫：窗口几何（#755）—— 每扇 `window` 浮层右下角一只抓手，拖完记住、双击复原。
 *
 * 这是这次改动唯一全新的测试缝：esbuild 把 `dialoggeom.ts` 与**真** `styles.css` 打出来，在真 Chromium
 * 里挂假窗。不碰桥，所以拖拽手感（布局 px 换算、夹回视口、`pointer-events` 层次）都在这里量得到。
 * 同目录 `dialog-geom-unit.mjs` 只管「创建点有没有漏接」。
 *
 * **只有一段（第 12 段：底栏让位）要在真 `web/dist` 上量** —— 那条规则靠特定性赢过各功能表的
 * `padding` 简写，只有真打包产物的层叠顺序能证明。没构建就记一条 FAIL、跳过那一段，其余照跑完
 * （不先 `readdirSync` 一个可能不存在的目录把整个文件炸掉）。要它绿：先 `npm --prefix web run build`。
 *
 * 一条硬规矩：断言的期望值全部来自**外面**（拖了多少视觉 px、视口多宽、旧键里塞了什么），
 * 不照抄模块里的算法 —— 否则它只能证明代码跟自己一致。
 *
 * Run: node --experimental-strip-types web/tests/dialog-geom-browser.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { loadPlaywright } from "../../tools/playwright.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

/**
 * 主界面所有「挂了抓手的窗」的底栏类 —— **从 styles.css 的让位规则里解析**，不手抄一份。
 * 手抄的话 styles.css 新增一个底栏类、这边忘了改，第 12 段照样全绿（假绿）；解析出来则是「规则里有谁就量谁」。
 */
const FOOT_CLASSES = (() => {
  const rule = /\.win-grip-panel\s*>\s*:is\(([^)]*)\)\s*\{[^}]*--win-grip-foot-pad[^}]*\}/.exec(
    fs.readFileSync(here("../src/styles.css"), "utf8"),
  );
  assert.ok(rule, "styles.css 里找不到 `.win-grip-panel > :is(…) { … --win-grip-foot-pad }` 这条让位规则");
  const classes = rule[1]
    .split(",")
    .map((x) => x.trim().replace(/^\./, ""))
    .filter(Boolean);
  assert.ok(classes.length >= 10, `让位规则里解析出来的类太少（${classes.length}）：规则改了写法？`);
  return classes;
})();

const bundled = await build({
  entryPoints: [here("../src/dialoggeom.ts")],
  bundle: true,
  format: "iife",
  globalName: "DialogGeom",
  platform: "browser",
  write: false,
  logLevel: "silent",
  loader: { ".css": "empty" },
});
const code = bundled.outputFiles[0]?.text ?? "";
assert.ok(code.includes("var DialogGeom"), "esbuild 没产出 dialoggeom 的 bundle");

const cssOut = await build({
  entryPoints: [here("../src/styles.css")],
  bundle: true,
  write: false,
  loader: { ".css": "css" },
  logLevel: "silent",
});
const css = cssOut.outputFiles.map((f) => f.text).join("\n");
assert.ok(css.includes(".win-grip"), "styles.css 里没有 .win-grip");

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.route("http://dialog-geom.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="app"></div></body></html>',
    }),
  );
  await page.goto("http://dialog-geom.test/");
  await page.addStyleTag({ content: css });
  // 面板的「默认尺寸」用 CSS 变量给：真窗口的宽高也来自样式表，`width/height` 的 inline 位置要空着
  // 留给抓手模块（它没拖过时不许写、复原时要摘掉）。
  await page.addStyleTag({
    // 不带 `#app` 前缀：控制式宿主那一段把遮罩挂在 body 上，面板也就不在 `#app` 里。
    // `.sheet-back[hidden]`：真窗口各自带这条（`.scratch-back[hidden]` / `.picker[hidden]`），
    // 而 `.sheet-back` 自己是 `display: grid`、会盖掉 UA 的 `[hidden]` —— 假窗也照抄一份，否则「收起再打开」量不到。
    content:
      ".sheet { width: var(--test-w); height: var(--test-h); max-height: none; } .sheet-back[hidden] { display: none; }",
  });
  await page.addScriptTag({ content: code });

  /**
   * 挂一扇假窗：`back` 是 `position: fixed; inset: 0` 的遮罩，`panel` 是里面那块面板。
   * `width/height` 走 inline，等于「样式表给的默认尺寸」。
   */
  const mount = async (id, opts = {}) => {
    const out = await page.evaluate(
      ({ id, opts }) => {
        const {
          width = 420,
          height = 320,
          min,
          panelZoom = 1,
          onBody = false,
          footer = false,
          edge,
          head = false,
          lateHead = false,
        } = opts;
        const app = document.getElementById("app");
        app.replaceChildren();
        // 上一扇挂在 body 上的窗不会跟着 `replaceChildren` 走，手动清掉。
        for (const old of document.querySelectorAll("body > .sheet-back")) old.remove();
        const back = document.createElement("div");
        back.className = "sheet-back center";
        const panel = document.createElement("div");
        panel.className = "sheet";
        panel.style.setProperty("--test-w", width === "auto" ? "auto" : `${width}px`);
        panel.style.setProperty("--test-h", `${height}px`);
        // 「控制台式宿主」（D463）：遮罩挂 body、面板自己带 zoom —— 两套缩放不相等。
        if (panelZoom !== 1) panel.style.zoom = String(panelZoom);
        const makeHead = () => {
          const bar = document.createElement("div");
          bar.className = "sheet-head";
          bar.textContent = "window title";
          return bar;
        };
        if (head) panel.append(makeHead());
        if (footer) {
          const foot = document.createElement("div");
          foot.className = "sheet-foot";
          foot.textContent = "footer";
          panel.append(foot);
        }
        back.append(panel);
        (onBody ? document.body : app).append(back);
        const grip = window.DialogGeom.attachWindowGeom(id, { back, panel, min, ...(edge ? { edge } : {}) });
        window.__grip = grip;
        window.__makeHead = makeHead;
        // mail / jira：外壳先接几何、顶栏由 `render()` 之后才建出来。
        if (lateHead) setTimeout(() => panel.append(makeHead()), 0);
        return grip ? "grip" : "none";
      },
      { id, opts },
    );
    // 窗口开场有位移入场（`.sheet` 的 `sheet-up`），抓手在前两百毫秒里跟着面板走。
    // 真人不可能在动画没演完时抓住一只正在动的爪子，测试也不必去抢那一帧。
    await page.waitForTimeout(320);
    return out;
  };

  const size = () =>
    page.evaluate(() => {
      const panel = document.querySelector(".sheet");
      const r = panel.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });

  const stored = (id) =>
    page.evaluate((id) => {
      const all = JSON.parse(localStorage.getItem("pi.dialogGeom") ?? "null");
      return all?.[id] ?? null;
    }, id);

  const gripBox = async () => {
    const box = await page.locator(".win-grip").boundingBox();
    assert.ok(box, "页面上没有 .win-grip");
    return box;
  };

  const drag = async (dx, dy) => {
    const g = await gripBox();
    const x = g.x + g.width / 2;
    const y = g.y + g.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
  };

  const clear = () => page.evaluate(() => localStorage.clear());

  /** 面板左上角（视口 px，四舍五入）——拖动的位移就量这个。 */
  const pos = () =>
    page.evaluate(() => {
      const r = document.querySelector(".sheet").getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top) };
    });

  /** 拖顶栏：真顶栏里的按钮『按下去是它自己的事』，所以按住标题文字左边那块空白。 */
  const dragHead = async (dx, dy) => {
    const box = await page.locator(".win-head-drag").boundingBox();
    assert.ok(box, "页面上没有可拖的顶栏");
    const x = box.x + 6;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
  };

  // ---------------------------------------------------------------- 1. 拖动改大小 + 落盘
  await clear();
  await mount("settings", { width: 420, height: 320, min: [320, 240] });
  await drag(120, 80);
  let s = await size();
  ok(s.w === 540 && s.h === 400, `拖 (+120,+80) 后面板是 ${s.w}×${s.h}（期望 540×400）`);
  let g = await stored("settings");
  ok(g && g.w === 540 && g.h === 400, `落盘是 ${JSON.stringify(g)}（期望 {w:540,h:400}）`);
  ok(g && g.l === undefined && g.t === undefined, `窗口不记位置（存了 ${JSON.stringify(g)}）`);

  // ---------------------------------------------------------------- 2. 重开还原
  await mount("settings", { width: 420, height: 320, min: [320, 240] });
  s = await size();
  ok(s.w === 540 && s.h === 400, `重开同一扇窗还原成 ${s.w}×${s.h}（期望 540×400）`);

  // ---------------------------------------------------------------- 3. 各记各的
  await mount("notes", { width: 700, height: 500, min: [320, 240] });
  s = await size();
  ok(s.w === 700 && s.h === 500, `另一扇窗用自己的默认尺寸 ${s.w}×${s.h}（期望 700×500）`);
  ok((await stored("notes")) === null, "没拖过的窗一条都不写");
  await drag(60, 40);
  ok((await stored("notes"))?.w === 760, `拖过的窗自己记一条（${JSON.stringify(await stored("notes"))}）`);
  ok((await stored("settings"))?.w === 540, "「设置」那条记忆没被「记录」改掉");

  // ---------------------------------------------------------------- 4. 双击复原
  await mount("settings", { width: 420, height: 320, min: [320, 240] });
  let box = await gripBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  s = await size();
  ok(s.w === 420 && s.h === 320, `双击抓手复原成样式表尺寸 ${s.w}×${s.h}（期望 420×320）`);
  ok((await stored("settings")) === null, `复原后条目被删（剩 ${JSON.stringify(await stored("settings"))}）`);
  ok((await stored("notes"))?.w === 760, "复原一扇窗不影响另一扇");
  await mount("notes", { width: 700, height: 500, min: [320, 240] });
  s = await size();
  ok(s.w === 760 && s.h === 540, `另一扇窗的大小还在（${s.w}×${s.h}，期望 760×540）`);

  // ---------------------------------------------------------------- 4b. 抽屉（edge:"left"）：左缘横拉，只改宽
  // 随手问是贴右的满高抽屉：右下角那只角会连高度一起拉，抽屉就成了半截。所以它用左缘一条竖条，
  // 横向拖只改宽度，高度永远归样式表（clean 掉 inline 高度，旧版本存过的 `h` 也一并失效）。
  await clear();
  await mount("scratch", { width: 620, height: 800, min: [360, 360], edge: "left" });
  const drawer = await page.evaluate(() => {
    const panel = document.querySelector(".sheet");
    const grip = document.querySelector(".win-grip");
    const p = panel.getBoundingClientRect();
    const gr = grip.getBoundingClientRect();
    return {
      cls: grip.className,
      vertical: grip.getAttribute("aria-orientation"),
      dx: Math.round(gr.left - p.left),
      dy: Math.round(gr.top - p.top),
      gripH: Math.round(gr.height),
      panelH: Math.round(p.height),
      cursor: getComputedStyle(grip).cursor,
    };
  });
  ok(/win-grip-x/.test(drawer.cls), `抽屉的抓手上带 win-grip-x（${drawer.cls}）`);
  ok(drawer.vertical === "vertical", "抽屉抓手是竖的（aria-orientation=vertical）");
  ok(drawer.cursor === "ew-resize", `抽屉抓手的指针是左右箭头（${drawer.cursor}）`);
  ok(
    drawer.dx === 0 && drawer.dy === 0 && Math.abs(drawer.gripH - drawer.panelH) <= 1,
    `抓手贴左缘、与面板等高（left ${drawer.dx}, top ${drawer.dy}, ${drawer.gripH}/${drawer.panelH}）`,
  );
  // 拖动全程指针都得是左右箭头：`styles.css` 的 `body.win-resizing .win-grip` 是 nwse-resize，会盖掉它（D465）。
  const gx = await gripBox();
  const cx = gx.x + gx.width / 2;
  const cy = gx.y + gx.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 8, cy, { steps: 2 });
  const during = await page.evaluate(() => {
    const grip = document.querySelector(".win-grip-x");
    return {
      body: getComputedStyle(document.body).cursor,
      grip: grip ? getComputedStyle(grip).cursor : "(没有抓手)",
      cls: document.body.className,
    };
  });
  await page.mouse.move(cx, cy, { steps: 2 });
  await page.mouse.up();
  ok(
    during.grip === "ew-resize" && during.body === "ew-resize",
    `拖动中指针是左右箭头（body ${during.body} / 抓手 ${during.grip} / body.${during.cls}）`,
  );
  await drag(-160, 120);
  s = await size();
  ok(s.w === 780 && s.h === 800, `左缘斜着拖 (-160,+120) → 只变宽、高度不动：${s.w}×${s.h}（期望 780×800）`);
  // 纵向分量是这条的命门：只拖横向的话，`fitBox(w, h)` 写出来的 inline 高度恰好等于原高，量不出来。
  ok(
    (await page.evaluate(() => document.querySelector(".sheet").style.height)) === "",
    "抽屉不写 inline 高度（高度一直归样式表）",
  );
  g = await stored("scratch");
  ok(g && g.w === 780 && g.h === undefined, `抽屉只记宽度（${JSON.stringify(g)}）`);
  await mount("scratch", { width: 620, height: 800, min: [360, 360], edge: "left" });
  s = await size();
  ok(s.w === 780 && s.h === 800, `重开抽屉按记忆铺宽度：${s.w}×${s.h}（期望 780×800）`);
  // 上一版在这扇窗上存过 `h`：不许再被当成高度铺上去（抽屉应当是满高的）。
  await page.evaluate(() => localStorage.setItem("pi.dialogGeom", JSON.stringify({ scratch: { w: 700, h: 300 } })));
  await mount("scratch", { width: 620, height: 800, min: [360, 360], edge: "left" });
  s = await size();
  ok(s.w === 700 && s.h === 800, `旧记忆里的 h 被忽略，抽屉仍是满高：${s.w}×${s.h}（期望 700×800）`);
  box = await gripBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  s = await size();
  ok(s.w === 620 && s.h === 800, `双击左缘复原成样式表宽度：${s.w}×${s.h}（期望 620×800）`);
  ok((await stored("scratch")) === null, `抽屉复原后条目也被删（剩 ${JSON.stringify(await stored("scratch"))}）`);
  // ↑/↓（包括 Shift 加大步）对只拉宽的抓手没有意义：不许顺手把样式表宽度存成记忆（第三轮评审 1）。
  await page.evaluate(() => document.querySelector(".win-grip-x").focus());
  for (const key of ["ArrowUp", "ArrowDown", "Shift+ArrowUp", "Shift+ArrowDown", "ArrowUp"]) {
    await page.keyboard.press(key);
  }
  ok(
    (await stored("scratch")) === null &&
      (await page.evaluate(() => document.querySelector(".sheet").style.width)) === "",
    "按 ↑/↓ 既不存记忆、也不写 inline 宽度（抽屉继续跟样式表）",
  );
  await page.keyboard.press("ArrowLeft");
  s = await size();
  ok(s.w === 636 && s.h === 800, `按 ← 仍是宽 +16：${s.w}×${s.h}（期望 636×800）`);
  // 抓手上一按一松不落盘：`apply()` 会把记忆宽度按视口夹小，拿夹过的值存回去就丢了原记忆（第三轮评审 1）。
  await page.evaluate(() => localStorage.setItem("pi.dialogGeom", JSON.stringify({ scratch: { w: 2000 } })));
  await mount("scratch", { width: 620, height: 800, min: [360, 360], edge: "left" });
  const clampedW = (await size()).w;
  box = await gripBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  g = await stored("scratch");
  ok(g && g.w === 2000, `点一下抓手不覆盖记忆：夹到 ${clampedW} 后存的仍是 ${JSON.stringify(g)}（期望 {w:2000}）`);

  // ---------------------------------------------------------------- 5. 150% 字号：视觉 px → 布局 px
  // 视口得够宽：1280 / 1.5 = 853 < 900 就落进「窄屏不装」那一档了，本来就不该有抓手。
  await page.setViewportSize({ width: 1600, height: 900 });
  await clear();
  await page.evaluate(() => {
    document.getElementById("app").style.zoom = "1.5";
  });
  await mount("settings", { width: 420, height: 320, min: [320, 240] });
  await drag(150, 120);
  g = await stored("settings");
  ok(
    g && g.w === 520 && g.h === 400,
    `150% 字号下拖视觉 (+150,+120) 存的是布局 px：${JSON.stringify(g)}（期望 520×400）`,
  );
  await page.evaluate(() => {
    document.getElementById("app").style.zoom = "";
  });
  await page.setViewportSize({ width: 1280, height: 800 });

  // ---------------------------------------------------------------- 5b. 遮罩与面板缩放不相等（控制台式宿主，D463）
  // 遮罩挂 body（不缩放）、面板自己 `zoom: 1.5`：位置要按遮罩那套算、尺寸要按面板那套存。
  await clear();
  await mount("settings", { width: 400, height: 300, min: [320, 240], panelZoom: 1.5, onBody: true });
  const consoleGeom = await page.evaluate(() => {
    const panel = document.querySelector(".sheet");
    const grip = document.querySelector(".win-grip");
    const p = panel.getBoundingClientRect();
    const gr = grip.getBoundingClientRect();
    return { dx: Math.round(p.right - gr.right), dy: Math.round(p.bottom - gr.bottom) };
  });
  ok(
    consoleGeom.dx === 0 && consoleGeom.dy === 0,
    `面板缩放 1.5、遮罩 1 时抓手仍贴在面板右下角（差 ${consoleGeom.dx},${consoleGeom.dy}）`,
  );
  await drag(150, 90);
  g = await stored("settings");
  ok(
    g && g.w === 500 && g.h === 360,
    `两个缩放不相等时也按面板 px 存：${JSON.stringify(g)}（期望 400+150/1.5=500 × 300+90/1.5=360）`,
  );

  // ---------------------------------------------------------------- 5c. 入场动画期间（面板带 transform: scale）缩放不许被 transform 带偏
  // `mac-window-in` 是 `scale: 0.94 → 1` 的弹簧。缩放若按 `rect ÷ offsetWidth` 推，在动画中途量的那一刀就是错的：
  // `save()` 把面板量成「视觉 ÷ 缩放」存盘 —— 0.667 的缩放会把 500px 存成 750px，抓手位置也偏。
  // `apply()` 本身不吃缩放（记忆值直接铺），所以这一段要验的是「动画中途挂上、再动一下，**存盘**的仍是面板 px」。
  //
  // 两件事要钉住，否则这段什么都没证明（上一版就是这样，评审打出来的）：
  //   ① 动画进度不靠真实时间 —— 拿 Animation 对象、pause、把 currentTime 钉在 200ms（CI 机器负载高时 setTimeout 会拖）；
  //   ② **在这一刻才 attach** —— 几何模块挂载那一刻就量缩放、铺尺寸；先挂再钉进度，它量到的是动画还没开始时的 1。
  await clear();
  await page.evaluate(() => localStorage.setItem("pi.dialogGeom", JSON.stringify({ settings: { w: 500, h: 360 } })));
  await page.addStyleTag({
    content:
      "@keyframes test-zoom-in { from { transform: scale(0.5); } to { transform: scale(1); } } .sheet { animation: test-zoom-in 600ms linear backwards; }",
  });
  const midAnim = await page.evaluate(async () => {
    const app = document.getElementById("app");
    app.replaceChildren();
    // 5b 把窗挂在了 body 上，`replaceChildren(#app)` 清不掉它 —— 与 `mount()` 一样顺手清，否则下面 `.win-grip` 匹配到两个。
    for (const old of document.querySelectorAll("body > .sheet-back")) old.remove();
    const back = document.createElement("div");
    back.className = "sheet-back center";
    const panel = document.createElement("div");
    panel.className = "sheet";
    panel.style.setProperty("--test-w", "420px");
    panel.style.setProperty("--test-h", "320px");
    back.append(panel);
    app.append(back);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const anim = panel.getAnimations().find((a) => a.animationName === "test-zoom-in");
    if (!anim) throw new Error("没找到 test-zoom-in 动画：样式表没挂上？");
    anim.pause();
    anim.currentTime = 200; // 600ms 线性 scale 0.5→1 的 1/3 处：0.667
    await new Promise((r) => requestAnimationFrame(r));
    const rect = panel.getBoundingClientRect();
    const ratioNow = rect.width / panel.offsetWidth; // 这一刻按 `rect ÷ offsetWidth` 推出来的「缩放」
    window.__grip = window.DialogGeom.attachWindowGeom("settings", { back, panel, min: [320, 240] });
    return {
      w: panel.style.width,
      h: panel.style.height,
      ratioNow: Number(ratioNow.toFixed(3)),
      atMs: Math.round(Number(anim.currentTime)),
      playState: anim.playState,
    };
  });
  ok(
    midAnim.playState === "paused" && midAnim.atMs === 200,
    `量的那一刻钉在动画的 ${midAnim.atMs}ms / 600ms（按 currentTime 钉住，不看真实时间）`,
  );
  ok(
    midAnim.ratioNow < 0.85,
    `（对照组：此刻按 rect ÷ offsetWidth 推出来的缩放是 ${midAnim.ratioNow}，不是 1 —— 吃 transform 的实现会拿它算）`,
  );
  ok(
    midAnim.w === "500px" && midAnim.h === "360px",
    `动画中途挂上，inline 尺寸就是记忆值（${midAnim.w} × ${midAnim.h}）`,
  );
  // 挂上之后动一下（键盘 +16px）：`save()` 把面板量回「面板 px」存盘 —— 吃 transform 的实现会存成 500/0.667 ≈ 768。
  await page.locator(".win-grip").focus();
  await page.keyboard.press("ArrowRight");
  const savedMidAnim = await stored("settings");
  ok(
    savedMidAnim && savedMidAnim.w === 516 && savedMidAnim.h === 360,
    `动画中途按 → 之后存盘是面板 px：${JSON.stringify(savedMidAnim)}（期望 516×360；吃 transform 会是 ~774）`,
  );
  ok(
    (await page.evaluate(() => document.querySelector(".sheet").style.width)) === "516px",
    "动画中途 inline 宽也是面板 px（516px）",
  );
  // 抓手位置按面板 rect 算 —— 那一刻面板被 transform 缩小了，抓手也得跟着缩小的面板走（它量的是 rect，故意的）。
  const midGrip = await page.evaluate(() => {
    const p = document.querySelector(".sheet").getBoundingClientRect();
    const g = document.querySelector(".win-grip").getBoundingClientRect();
    return { dx: Math.round(p.right - g.right), dy: Math.round(p.bottom - g.bottom) };
  });
  ok(midGrip.dx === 0 && midGrip.dy === 0, `动画中途抓手也贴着（被缩小的）面板角（差 ${midGrip.dx},${midGrip.dy}）`);
  // 5c-bis. 同一刻**拖抓手**（不是按方向键）：按下就得先把入场动画演完，起点才是面板 px。
  // 这一刻面板被 test-zoom-in 缩到 344；不演完就拿 rect 当起点，往回拖 60px 会存成 min 320。
  // 现在 pointerdown 里 finish() 掉了动画（516），拖完是 456，动画也不会在后面再跳一下。
  await drag(-60, 0);
  const draggedMidAnim = await stored("settings");
  ok(
    draggedMidAnim && draggedMidAnim.w === 456 && draggedMidAnim.h === 360,
    `动画中途拖抓手，起点是面板 px：${JSON.stringify(draggedMidAnim)}（期望 456×360 = 516−60；吃 rect 的会掉到 min 320）`,
  );
  ok(
    (await page.evaluate(() => document.querySelector(".sheet").style.width)) === "456px",
    "动画中途拖完 inline 宽也是面板 px（456px）",
  );
  // 这条测试页只挂了最小的 sheet 骨架（没有 mac-base.css），跑的是上面注入的 test-zoom-in（动 `transform`）。
  // 所以要看的是 transform 回到 none，不是 `scale` 长属性（页面里压根没有 mac-window-in，那个永远是 none）。
  ok(
    (await page.evaluate(() => getComputedStyle(document.querySelector(".sheet")).transform)) === "none",
    "按下抓手立刻把正在跑的入场动画演完（transform 回到 none；不 finish 会停在 .667 的 matrix）",
  );
  // 动画演完 + 样式撤掉之后，视觉宽回到 456 —— 顺手确认 inline 没被后面哪一步改坏。
  await page.evaluate(() =>
    document
      .querySelector(".sheet")
      .getAnimations()
      .forEach((a) => a.play()),
  );
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    for (const tag of document.querySelectorAll("style")) if (tag.textContent.includes("test-zoom-in")) tag.remove();
  });
  const settled = await size();
  ok(settled.w === 456 && settled.h === 360, `动画演完后视觉回到 ${settled.w}×${settled.h}（期望 456×360）`);
  // 5c-ter. 面板上挂着无限循环动画：`finish()` 对没终点的动画会抛 InvalidStateError，整次拖拽会断在
  // pointerdown 里。现在只 finish 有终点的，拖着照常（这一条贴着 5c-bis 守同一个 finish() 调用）。
  await page.addStyleTag({
    content: "@keyframes test-pulse { 50% { opacity: .55; } } .sheet { animation: test-pulse 1s infinite; }",
  });
  await drag(20, 0);
  ok(
    (await page.evaluate(() => document.querySelector(".sheet").style.width)) === "476px",
    "挂着循环动画时抓手照常拖（476px = 456+20，不抛 InvalidStateError）",
  );
  // 这条样式标签得摘掉：它晚于 styles.css、选择器同是 `.sheet`，留着就把 `sheet-up` 顶掉了，
  // 后面 5d 靠入场动画中途量偏移那一条会变成空跑（面板根本不动，差 0 怎么都成立）。
  await page.evaluate(() => {
    for (const tag of document.querySelectorAll("style")) if (tag.textContent.includes("test-pulse")) tag.remove();
  });
  // 5c-quater. `playbackRate` 归零的动画 `finish()` 也抛 InvalidStateError（spec 明文），同样得能拖。
  await page.evaluate(() => {
    const anim = document.querySelector(".sheet").animate([{ opacity: 1 }, { opacity: 0.9 }], { duration: 400 });
    anim.playbackRate = 0;
  });
  await drag(20, 0);
  ok(
    (await page.evaluate(() => document.querySelector(".sheet").style.width)) === "496px",
    "挂着 playbackRate=0 的动画时抓手照常拖（496px）",
  );

  // ---------------------------------------------------------------- 5d. 面板「hidden 收起、不摘 DOM」再打开：尺寸与抓手都要回来
  await clear();
  await page.evaluate(() => localStorage.setItem("pi.dialogGeom", JSON.stringify({ settings: { w: 560, h: 400 } })));
  // 先在看得见的状态下挂好、拖一下存盘，再把它 hidden。
  await mount("settings", { width: 420, height: 320, min: [320, 240] });
  await drag(40, 30);
  const reopened = await page.evaluate(async () => {
    const back = document.querySelector(".sheet-back");
    const panel = document.querySelector(".sheet");
    const grip = document.querySelector(".win-grip");
    back.hidden = true;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    // 隐藏期间重开：尺寸得重新铺、抓手得重新贴角 —— 全靠 ResizeObserver 那一下，没有别的机会。
    back.hidden = false;
    // 显示出来那一刻入场动画（`sheet-up`，260ms）照样会演：**动画中途**也要贴着 ——
    // 首次挂载那轮 rAF 早就收工了，只靠 ResizeObserver 那一下（量在动画第一帧）会差一个位移。
    await new Promise((r) => setTimeout(r, 100));
    const animName = getComputedStyle(panel).animationName;
    const mid = panel.getBoundingClientRect();
    const midGrip = grip.getBoundingClientRect();
    const midDy = Math.round(mid.bottom - midGrip.bottom);
    await new Promise((r) => setTimeout(r, 220));
    const p = panel.getBoundingClientRect();
    const g = grip.getBoundingClientRect();
    return {
      animName,
      midDy,
      w: Math.round(p.width),
      h: Math.round(p.height),
      dx: Math.round(p.right - g.right),
      dy: Math.round(p.bottom - g.bottom),
    };
  });
  ok(
    reopened.w === 600 && reopened.h === 430,
    `hidden 再显示后尺寸是拖过的 ${reopened.w}×${reopened.h}（期望 560+40 × 400+30）`,
  );
  ok(reopened.dx === 0 && reopened.dy === 0, `hidden 再显示后抓手重新贴角（差 ${reopened.dx},${reopened.dy}）`);
  ok(
    reopened.animName === "sheet-up",
    `5d 的前提成立：重开时演的是入场动画 ${reopened.animName}（被别的规则顶掉就成了空跑）`,
  );
  ok(Math.abs(reopened.midDy) <= 2, `hidden 再显示后，入场动画**中途**抓手也贴着面板（差 ${reopened.midDy}）`);

  // ---------------------------------------------------------------- 5e. 挂上去的时候就是 hidden（内网通选文件浮层 / 随手问起步就是这种）
  await clear();
  await page.evaluate(() => localStorage.setItem("pi.dialogGeom", JSON.stringify({ settings: { w: 600, h: 440 } })));
  const hiddenStart = await page.evaluate(async () => {
    const app = document.getElementById("app");
    app.replaceChildren();
    const back = document.createElement("div");
    back.className = "sheet-back center";
    back.hidden = true;
    const panel = document.createElement("div");
    panel.className = "sheet";
    panel.style.setProperty("--test-w", "320px");
    panel.style.setProperty("--test-h", "240px");
    back.append(panel);
    app.append(back);
    window.DialogGeom.attachWindowGeom("settings", { back, panel, min: [320, 240] });
    // 等到 rAF 的那十几帧全用完（爪子那时还看不见，摆位置是被跳过的）。
    await new Promise((r) => setTimeout(r, 500));
    const before = { w: panel.style.width, left: document.querySelector(".win-grip").style.left };
    back.hidden = false;
    await new Promise((r) => setTimeout(r, 320));
    const p = panel.getBoundingClientRect();
    const g = document.querySelector(".win-grip").getBoundingClientRect();
    return {
      before,
      after: { w: Math.round(p.width), h: Math.round(p.height) },
      dx: Math.round(p.right - g.right),
      dy: Math.round(p.bottom - g.bottom),
    };
  });
  ok(hiddenStart.before.left === "", `隐藏期间没往遮罩上写抓手位置（写的是「${hiddenStart.before.left}」）`);
  ok(
    hiddenStart.after.w === 600 && hiddenStart.after.h === 440,
    `起步 hidden 的窗显示后铺上记忆尺寸（${hiddenStart.after.w}×${hiddenStart.after.h}）`,
  );
  ok(
    hiddenStart.dx === 0 && hiddenStart.dy === 0,
    `起步 hidden 的窗显示后抓手贴角（差 ${hiddenStart.dx},${hiddenStart.dy}）`,
  );

  // ---------------------------------------------------------------- 5f. 遮罩有留白、拖到视口上限：抓手仍贴在面板角上
  // `.sys-back` 那类遮罩有 20px padding：面板被 `viewBox()` 夹在「视口 − padding」里。抓手的位置是
  // 按面板**实际的 rect** 算的，所以上限那一对边也贴得住 —— 这一段就是证明两种算法不打架。
  await clear();
  await page.addStyleTag({ content: ".sheet-back.padded { padding: 20px; }" });
  await page.evaluate(() => {
    const app = document.getElementById("app");
    app.replaceChildren();
    const back = document.createElement("div");
    back.className = "sheet-back center padded";
    const panel = document.createElement("div");
    panel.className = "sheet";
    panel.style.setProperty("--test-w", "420px");
    panel.style.setProperty("--test-h", "320px");
    back.append(panel);
    app.append(back);
    window.__grip = window.DialogGeom.attachWindowGeom("settings", { back, panel, min: [320, 240] });
  });
  await page.waitForTimeout(320);
  await drag(4000, 4000);
  const atMax = await page.evaluate(() => {
    const p = document.querySelector(".sheet").getBoundingClientRect();
    const g = document.querySelector(".win-grip").getBoundingClientRect();
    return {
      dx: Math.round(p.right - g.right),
      dy: Math.round(p.bottom - g.bottom),
      w: Math.round(p.width),
      vw: window.innerWidth,
    };
  });
  ok(atMax.w === 1280 - 40, `拖到上限时面板宽 = 视口 − 遮罩留白（${atMax.w}，期望 1240）`);
  ok(atMax.dx === 0 && atMax.dy === 0, `拖到上限时抓手仍贴面板角（差 ${atMax.dx},${atMax.dy}）`);

  // ---------------------------------------------------------------- 5g. 窗开着的时候改字号：缩放缓存必须跟着失效
  // 字号滑杆改的是 `--ui-scale`，**不触发 window resize**。缩放缓存若只认 resize 帧，开着的窗在改完
  // 字号后会一直拿旧倍率铺尺寸、摆抓手（评审打出来的）。这一段不调 resize，只改 `--ui-scale` 再 `apply()`。
  // 视口要够宽：1280 ÷ 1.5 = 853 < 900 会落进「窄屏收起」那一档（那是设计，不是缓存）。
  await page.setViewportSize({ width: 1920, height: 1000 });
  await clear();
  await mount("settings", { width: 400, height: 300, min: [320, 240] });
  await drag(120, 90); // 100% 下：存 520×390
  await page.evaluate(() => {
    document.getElementById("app").style.zoom = "1.5"; // 不触发 window resize
  });
  await page.evaluate(() => window.__grip.apply());
  // 重开同一扇窗（1.5 倍下）：记忆是 520×390 面板 px —— 若缓存没失效，会按 1.0 的倍率把它铺小 / 抓手偏。
  await mount("settings", { width: 400, height: 300, min: [320, 240] });
  s = await size();
  ok(s.w === 780 && s.h === 585, `改字号后按新倍率铺：视觉 ${s.w}×${s.h}（期望 520×1.5 × 390×1.5）`);
  const gripAfterZoom = await page.evaluate(() => {
    const p = document.querySelector(".sheet").getBoundingClientRect();
    const g = document.querySelector(".win-grip").getBoundingClientRect();
    return { dx: Math.round(p.right - g.right), dy: Math.round(p.bottom - g.bottom) };
  });
  ok(
    gripAfterZoom.dx === 0 && gripAfterZoom.dy === 0,
    `改字号后抓手仍贴角（差 ${gripAfterZoom.dx},${gripAfterZoom.dy}）`,
  );
  await page.evaluate(() => {
    document.getElementById("app").style.zoom = "";
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(120);

  // ---------------------------------------------------------------- 5h. 视口比最小尺寸还矮：拖拽 / 键盘的下限要跟着视口缩，不许把窗顶出屏幕
  // `apply()` 一直是 `Math.min(min, view)`；拖拽与键盘原来是硬 `min` —— 横过来的手机高度不到 240px 时
  // 一拖就被撑到 minH、溢出屏幕（评审打出来的）。三处现在走同一个 `fitBox`。
  await clear();
  const TINY_VH = 180; // 高 180 < minH 240
  await page.setViewportSize({ width: 1280, height: TINY_VH });
  await mount("settings", { width: 400, height: 150, min: [320, 240] });
  // 遮罩上下各留 16px（`.sheet-back.center` 的 padding），所以面板最高 = 视口 − 32 —— 这个数从页面上量，不手算。
  const maxH = await page.evaluate(
    () =>
      window.innerHeight - 2 * Number.parseFloat(getComputedStyle(document.querySelector(".sheet-back")).paddingTop),
  );
  ok(maxH === TINY_VH - 32, `（对照）遮罩留白量出来面板上限是 ${maxH}`);
  await drag(0, 300); // 往下拖：硬下限会把它撑到 240，溢出 180 的视口
  let tiny = await size();
  ok(tiny.h <= maxH, `视口 ${TINY_VH} 高时往下拖，面板高 ${tiny.h} 没顶出视口（≤ ${maxH}）`);
  await page.locator(".win-grip").focus();
  await page.keyboard.press("Shift+ArrowDown"); // +64：同样要被视口夹住
  tiny = await size();
  ok(tiny.h <= maxH, `键盘 Shift+↓ 也被视口夹住（高 ${tiny.h}）`);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(120);
  // 视口回到正常：下限恢复成 min，往上拖不会低于 240。
  await mount("settings", { width: 400, height: 320, min: [320, 240] });
  await drag(0, -400);
  tiny = await size();
  ok(tiny.h === 240, `视口正常后下限回到 min（往上拖到 ${tiny.h}，期望 240）`);

  // ---------------------------------------------------------------- 6. 越界夹回视口
  await clear();
  await page.evaluate(() => localStorage.setItem("pi.dialogGeom", JSON.stringify({ settings: { w: 5000, h: 5000 } })));
  await mount("settings", { width: 420, height: 320, min: [320, 240] });
  s = await size();
  ok(s.w <= 1280 && s.h <= 800, `存了 5000×5000 也夹回视口：${s.w}×${s.h}`);

  // ---------------------------------------------------------------- 7. 窄屏收起、宽屏装回来
  await clear();
  await page.evaluate(() => localStorage.setItem("pi.dialogGeom", JSON.stringify({ settings: { w: 600, h: 480 } })));
  await page.setViewportSize({ width: 390, height: 700 });
  await mount("settings", { width: 320, height: 400, min: [320, 240] });
  ok(!(await page.locator(".win-grip").isVisible()), "窄屏（390）下抓手看不见");
  ok((await page.locator(".win-grip").getAttribute("tabindex")) === "-1", "窄屏下抓手不进 Tab 序列");
  s = await size();
  ok(s.w === 320 && s.h === 400, `窄屏不套记忆里的尺寸（${s.w}×${s.h}，期望样式表的 320×400）`);
  ok(
    (await page.evaluate(() => JSON.parse(localStorage.getItem("pi.dialogGeom") ?? "{}").settings?.w)) === 600,
    "窄屏一个字节都不写",
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(200);
  ok(await page.locator(".win-grip").isVisible(), "拉宽之后抓手回来了");
  s = await size();
  ok(s.w === 600 && s.h === 480, `拉宽之后用记过的大小（${s.w}×${s.h}，期望 600×480）`);

  // ---------------------------------------------------------------- 8. 旧键搬迁：读一次、不删旧键
  await clear();
  await page.evaluate(() => {
    localStorage.setItem("pi.termGeom", JSON.stringify({ l: 10, t: 20, w: 900, h: 500 }));
    localStorage.setItem("pi.viewerW", "560");
    localStorage.setItem("pi.sheetGeom", JSON.stringify({ l: 0, t: 0, w: 800, h: 600 }));
    localStorage.setItem("pi.slidesGeom", JSON.stringify({ l: 0, t: 0, w: 1000, h: 700 }));
  });
  await mount("settings", { width: 420, height: 320, min: [320, 240] });
  await page.evaluate(() => window.DialogGeom.migrateOldGeom());
  const moved = await page.evaluate(() => ({
    term: JSON.parse(localStorage.getItem("pi.dialogGeom") ?? "{}").term ?? null,
    preview: JSON.parse(localStorage.getItem("pi.dialogGeom") ?? "{}").preview ?? null,
    sheet: JSON.parse(localStorage.getItem("pi.dialogGeom") ?? "{}").sheet ?? null,
    slides: JSON.parse(localStorage.getItem("pi.dialogGeom") ?? "{}").slides ?? null,
    oldStillThere: localStorage.getItem("pi.termGeom") !== null && localStorage.getItem("pi.viewerW") === "560",
  }));
  ok(moved.term?.w === 900 && moved.term?.h === 500, `终端几何搬进来了（${JSON.stringify(moved.term)}）`);
  ok(moved.term?.l === 10 && moved.term?.t === 20, "终端的 l/t 一起搬（它是 dock，记位置）");
  ok(moved.preview?.w === 560, `预览宽度搬进来了（${JSON.stringify(moved.preview)}）`);
  ok(moved.sheet?.w === 800 && moved.slides?.w === 1000, "表格与幻灯片也搬进来了");
  ok(moved.oldStillThere, "旧键保留（回滚到旧构建还认得）");

  // ---------------------------------------------------------------- 9. 键盘：方向键调、Enter 复原
  await clear();
  await mount("settings", { width: 420, height: 320, min: [320, 240] });
  await page.locator(".win-grip").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  s = await size();
  ok(s.w === 452, `方向键两次 +16 后宽 ${s.w}（期望 452）`);
  await page.keyboard.press("Shift+ArrowDown");
  s = await size();
  ok(s.h === 384, `Shift+方向键 +64 后高 ${s.h}（期望 384）`);
  ok((await stored("settings"))?.w === 452, `键盘调整也落盘（${JSON.stringify(await stored("settings"))}）`);
  await page.keyboard.press("Enter");
  s = await size();
  ok(s.w === 420 && s.h === 320, `Enter 复原成 ${s.w}×${s.h}（期望 420×320）`);

  // ---------------------------------------------------------------- 10. 焦点在抓手上按 Esc 不被吃
  await page.locator(".win-grip").focus();
  const escReached = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const onEsc = (ev) => {
          document.removeEventListener("keydown", onEsc);
          resolve(ev.defaultPrevented === false);
        };
        document.addEventListener("keydown", onEsc);
        document.activeElement.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      }),
  );
  ok(escReached, "抓手上按 Esc 照旧冒泡（窗口的 Esc 栈要能关掉它）");

  // ---------------------------------------------------------------- 10b. 终端那只抓手也用同一套键盘（wireGripKeys 是共用的）
  // 终端的抓手是手写 `dragFloat` 接的，以前只补了 role / tabIndex、没有键盘操作 —— 焦点落在一个动不了的控件上。
  // 这里拿一只假 dock 验 `wireGripKeys` 这个共用入口：方向键改大小、Enter 复原。
  await clear();
  const termKeys = await page.evaluate(async () => {
    const app = document.getElementById("app");
    app.replaceChildren();
    for (const old of document.querySelectorAll("body > .sheet-back")) old.remove();
    const dock = document.createElement("section");
    dock.className = "term-dock";
    dock.style.cssText = "position:fixed;left:0;top:0;bottom:auto;transform:none;width:400px;height:300px";
    const grip = document.createElement("div");
    grip.className = "win-grip";
    grip.tabIndex = 0; // 真抓手带 tabIndex（终端那只也是），不然 focus() 落不上去
    dock.append(grip);
    app.append(dock);
    // 合成的 KeyboardEvent 不认 "Shift+ArrowUp" 这种写法：shiftKey 得单独给。
    const presses = (el, key, init = {}) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
    let stepped = null;
    let reset = 0;
    window.DialogGeom.wireGripKeys(grip, { step: (dx, dy) => (stepped = [dx, dy]), reset: () => (reset += 1) });
    // 方向键不许穿到外面：dock 上挂一个监听，抓手里 stopPropagation 了它不该收到方向键；
    // 不是方向键 / Enter 的（下面那个 "a"）不归抓手管，穿过去是对的 —— 分开数。
    let leakedArrows = 0;
    let leakedOther = 0;
    dock.addEventListener("keydown", (ev) => {
      if (ev.key.startsWith("Arrow")) leakedArrows += 1;
      else leakedOther += 1; // Enter 也算在这里：抓手只 preventDefault 它、不拦冒泡（一直如此）
    });
    grip.focus();
    const focusedBefore = document.activeElement === grip;
    presses(grip, "ArrowRight");
    const afterRight = stepped && stepped.slice();
    presses(grip, "ArrowUp", { shiftKey: true });
    const afterShiftUp = stepped && stepped.slice();
    presses(grip, "Enter");
    presses(grip, "ArrowDown");
    presses(grip, "a");
    return {
      afterRight,
      afterShiftUp,
      reset,
      leakedArrows,
      leakedOther,
      lastStep: stepped,
      focusedBefore,
      active: document.activeElement === grip,
    };
  });
  ok(JSON.stringify(termKeys.afterRight) === "[16,0]", `→ 挪 +16（收到 ${JSON.stringify(termKeys.afterRight)}）`);
  ok(
    JSON.stringify(termKeys.afterShiftUp) === "[0,-64]",
    `Shift+↑ 挪 −64（收到 ${JSON.stringify(termKeys.afterShiftUp)}）`,
  );
  ok(termKeys.reset === 1, "Enter 复原一次");
  ok(termKeys.leakedArrows === 0, "方向键在抓手上被吃掉、不穿到窗里");
  // 穿过去的两个是 Enter 与 a：a 不归抓手管（对）；Enter 被抓手 preventDefault 了但一直没拦冒泡（既有行为，
  // 窗里的 Esc / 别的监听照旧能收到 Enter）—— 这里只记事实，不在这轮顺手改它。
  ok(termKeys.leakedOther === 2, `不是方向键的（Enter、a）照常穿过去（${termKeys.leakedOther} 次：Enter + a）`);
  ok(
    JSON.stringify(termKeys.lastStep) === "[0,16]",
    `别的键（a）不触发 step（最后一次仍是 ↓ 的 ${JSON.stringify(termKeys.lastStep)}）`,
  );
  ok(termKeys.focusedBefore && termKeys.active, "抓手可聚焦、操作后焦点还在它身上");

  // ---------------------------------------------------------------- 11. 抓手的位置、尺寸与语义
  await mount("settings", { width: 420, height: 320, min: [320, 240] });
  const geom = await page.evaluate(() => {
    const panel = document.querySelector(".sheet").getBoundingClientRect();
    const grip = document.querySelector(".win-grip");
    const r = grip.getBoundingClientRect();
    return {
      w: Math.round(r.width),
      h: Math.round(r.height),
      dx: Math.round(panel.right - r.right),
      dy: Math.round(panel.bottom - r.bottom),
      role: grip.getAttribute("role"),
      tab: grip.getAttribute("tabindex"),
      label: grip.getAttribute("aria-label") ?? "",
      cursor: getComputedStyle(grip).cursor,
    };
  });
  ok(geom.w === 18 && geom.h === 18, `抓手是 18×18（量到 ${geom.w}×${geom.h}）`);
  ok(geom.dx === 0 && geom.dy === 0, `抓手贴住面板右下角（差 ${geom.dx},${geom.dy}）`);
  ok(geom.role === "separator" && geom.tab === "0", `抓手的语义是 ${geom.role}/${geom.tab}`);
  ok(geom.label.length > 4, `抓手有可读名字：「${geom.label}」`);
  ok(geom.cursor === "nwse-resize", `抓手光标是 ${geom.cursor}`);

  // ---------------------------------------------------------------- 12. 底栏 / 无底栏窗给抓手让位 —— 在**真 dist** 的 CSS 上量
  // 只打 styles.css 的话恰好绕开会出问题的层叠：各功能表的 footer `padding` 简写（`.sys-foot{padding:8px 20px}`）
  // 是经各自的 TS `import "./x.css"` 进来的、排在 styles.css 之后。让位那条靠特定性 (0,2,0) > (0,1,0) 赢，
  // 不靠位置 —— 这一段就是在真打包产物上证明这件事（每换一次构建都重新证明一遍）。
  // 期望值不写死 26px：从同一份 dist 的 `:root` 上读 `--win-grip-foot-pad`（边长改了测试跟着变）。
  {
    // 目录不在（没构建）就记一条 FAIL 跳过这一段 —— 别让 readdirSync 把后面几十条断言一起带走。
    const distDir = here("../dist/assets");
    const cssFile = fs.existsSync(distDir) ? fs.readdirSync(distDir).find((x) => /^main-.*\.css$/.test(x)) : undefined;
    ok(
      Boolean(cssFile),
      `web/dist 里有主样式表（真打包产物的层叠顺序才量得出让位；没有就先 npm --prefix web run build）`,
    );
    if (cssFile) {
      const page2 = await (await browser.newContext({ locale: "zh-CN" })).newPage();
      // 也听报错：往页面塞了整份 dist CSS，出错要计入末尾那条「页面无 JS 报错」，覆盖别比主 page 弱。
      page2.on("pageerror", (err) => errors.push(`[dist 页] ${String(err)}`));
      page2.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`[dist 页] ${msg.text()}`);
      });
      await page2.route("http://dialog-geom.test/dist", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><html><body><div id="app"></div></body></html>',
        }),
      );
      await page2.goto("http://dialog-geom.test/dist");
      await page2.addStyleTag({ content: fs.readFileSync(path.join(distDir, cssFile), "utf8") });
      const measured = await page2.evaluate((classes) => {
        const app = document.getElementById("app");
        // 自定义属性读回来是没解析的 `calc(18px + 8px)`，而 padding 是解析后的 `26px` —— 拿一个一次性
        // 元素把 `--win-grip-foot-pad` 当 padding 铺一次再读，两边才是同一套单位。
        const probe = document.createElement("div");
        probe.style.paddingRight = "var(--win-grip-foot-pad)";
        app.replaceChildren(probe);
        const want = getComputedStyle(probe).paddingRight;
        const pads = {};
        for (const cls of classes) {
          app.replaceChildren();
          const panel = document.createElement("div");
          panel.className = "win-grip-panel";
          const foot = document.createElement(cls === "st-foot" ? "footer" : "div");
          foot.className = cls;
          panel.append(foot);
          app.append(panel);
          pads[cls] = getComputedStyle(foot).paddingRight;
        }
        // 没有底栏的窗：选人浮层的列表自己让位（`notes.css`，同样只在真 dist 里）。
        app.replaceChildren();
        const panel = document.createElement("div");
        panel.className = "win-grip-panel";
        const list = document.createElement("div");
        list.className = "peer-pick-list";
        panel.append(list);
        app.append(panel);
        const peerPick = getComputedStyle(list).paddingRight;
        // 随手问的抓手在左缘（D465）：底栏不该再多让一截，得跟上方列表同一条右边界。
        app.replaceChildren();
        const sp = document.createElement("div");
        sp.className = "win-grip-panel";
        const sList = document.createElement("div");
        sList.className = "scratch-list";
        const sFoot = document.createElement("div");
        sFoot.className = "scratch-foot";
        sp.append(sList, sFoot);
        app.append(sp);
        return {
          want,
          pads,
          list: peerPick,
          scratchList: getComputedStyle(sList).paddingRight,
          scratchFoot: getComputedStyle(sFoot).paddingRight,
        };
      }, FOOT_CLASSES);
      // 变量没定义时 padding 读回来是 "0px"（不是空串）—— `Boolean("0px")` 是真，后面「全部让出 0px」会一起假绿。
      // 所以要断言解析出来**大于 0**。
      const wantPx = Number.parseFloat(measured.want);
      ok(
        Number.isFinite(wantPx) && wantPx > 0,
        `dist 里 --win-grip-foot-pad 解析出来是正数（读到「${measured.want}」）`,
      );
      if (!(Number.isFinite(wantPx) && wantPx > 0)) measured.want = "__未定义__"; // 后面几条必红，不会拿 0px 当期望
      const notPadded = Object.entries(measured.pads).filter(([, v]) => v !== measured.want);
      ok(
        notPadded.length === 0,
        `真 dist 里 ${FOOT_CLASSES.length} 个 footer 类全部让出 ${measured.want}${notPadded.length ? `（没让：${notPadded.map(([k, v]) => `${k}=${v}`).join(", ")}）` : ""}`,
      );
      ok(measured.list === measured.want, `没有底栏的窗（选人浮层的列表）也让出 ${measured.want}（${measured.list}）`);
      ok(
        Number.parseFloat(measured.scratchFoot) > 0 &&
          measured.scratchFoot === measured.scratchList &&
          measured.scratchFoot !== measured.want,
        `随手问底栏不让位（抓手已到左缘）：底栏 ${measured.scratchFoot} = 列表 ${measured.scratchList}，不是抓手让位的 ${measured.want}`,
      );
      await page2.context().close();
    }
  }

  // ---------------------------------------------------------------- 13. 面板自己滚的时候抓手仍钉在角上
  await mount("settings", { width: 420, height: 320, min: [320, 240] });
  const afterScroll = await page.evaluate(() => {
    const panel = document.querySelector(".sheet");
    panel.style.overflowY = "auto";
    const filler = document.createElement("div");
    filler.style.height = "1200px";
    panel.append(filler);
    panel.scrollTop = 400;
    const p = panel.getBoundingClientRect();
    const r = document.querySelector(".win-grip").getBoundingClientRect();
    return { dx: Math.round(p.right - r.right), dy: Math.round(p.bottom - r.bottom) };
  });
  ok(afterScroll.dx === 0 && afterScroll.dy === 0, `面板滚动后抓手仍在角上（差 ${afterScroll.dx},${afterScroll.dy}）`);

  // ---------------------------------------------------------------- 14. 样式表里的高度盖子拖过之后让开
  await clear();
  await page.evaluate(() => localStorage.setItem("pi.dialogGeom", JSON.stringify({ settings: { w: 420, h: 320 } })));
  await mount("settings", { width: 420, height: 320, min: [320, 240] });
  await page.evaluate(() => {
    // 真窗口有 `.sheet { max-height: 78vh }` 这类盖子；留着它往下拖会卡在半路、爪子还跟着手指走。
    document.querySelector(".sheet").style.maxHeight = "240px";
  });
  // 面板被盖子压矮了，抓手要靠 ResizeObserver 挪一次位置（真人操作中间隔着好几帧，这里补上）。
  await page.waitForTimeout(80);
  await drag(0, 120);
  s = await size();
  // 盖子把面板压到 240，往上拖 120 就该到 360 —— 卡在 240 就说明 `max-height` 没让开。
  ok(s.h === 360, `顶着样式表的 max-height 也能拖到 ${s.h}（期望 240+120=360）`);
  ok((await stored("settings"))?.h === 360, `让开盖子之后的尺寸也落盘（${JSON.stringify(await stored("settings"))}）`);

  // ---------------------------------------------------------------- 15. 「最大化」期间不许写 inline 尺寸
  // 内网通那扇最大化靠 `.sheet.peer-sheet.max { width/height: 100% }`：inline 值会盖住它。所以
  // `suspend(true)` 之后连浏览器窗口缩放都不能把它写回去（`apply()` 在那一刻要早退）。
  await clear();
  await page.evaluate(() => localStorage.setItem("pi.dialogGeom", JSON.stringify({ settings: { w: 600, h: 480 } })));
  await mount("settings", { width: 320, height: 400, min: [320, 240] });
  await page.evaluate(() => window.__grip.suspend(true));
  let inline = await page.evaluate(() => {
    const p = document.querySelector(".sheet");
    return { w: p.style.width, h: p.style.height, hidden: document.querySelector(".win-grip").hidden };
  });
  ok(inline.w === "" && inline.h === "", `suspend(true) 摘掉了 inline 尺寸（${JSON.stringify(inline)}）`);
  ok(inline.hidden, "suspend(true) 收起了抓手");
  await page.setViewportSize({ width: 1200, height: 760 });
  await page.waitForTimeout(120);
  inline = await page.evaluate(() => {
    const p = document.querySelector(".sheet");
    return { w: p.style.width, h: p.style.height };
  });
  ok(inline.w === "" && inline.h === "", `缩放窗口也没把 inline 尺寸写回去（${JSON.stringify(inline)}）`);
  await page.evaluate(() => window.__grip.suspend(false));
  s = await size();
  ok(s.w === 600 && s.h === 480, `退出「最大化」回到记过的大小（${s.w}×${s.h}）`);
  await page.setViewportSize({ width: 1280, height: 800 });

  // ---------------------------------------------------------------- 16. 旧键只搬一次（否则「还原」等于没做）
  await clear();
  await page.evaluate(() => localStorage.setItem("pi.termGeom", JSON.stringify({ l: 10, t: 20, w: 900, h: 500 })));
  await page.evaluate(() => window.DialogGeom.migrateOldGeom());
  ok((await stored("term"))?.w === 900, "启动时把旧键搬进来");
  await page.evaluate(() => window.DialogGeom.resetAllWindowGeom());
  ok((await page.evaluate(() => localStorage.getItem("pi.termGeom"))) === null, "「还原所有窗口尺寸」连旧键一起删");
  await page.evaluate(() => localStorage.setItem("pi.termGeom", JSON.stringify({ l: 10, t: 20, w: 900, h: 500 })));
  await page.evaluate(() => window.DialogGeom.migrateOldGeom());
  ok((await stored("term")) === null, "搬过一次之后不再搬（旧键又冒出来也不理）");
  await page.evaluate(() => localStorage.removeItem("pi.dialogGeom.migrated"));
  await page.evaluate(() => window.DialogGeom.migrateOldGeom());
  ok((await stored("term"))?.w === 900, "标记不在了才重新搬一次");

  // ---------------------------------------------------------------- 17. 全局还原
  await page.evaluate(() => window.DialogGeom.resetAllWindowGeom());
  ok(
    (await page.evaluate(() => localStorage.getItem("pi.dialogGeom"))) === "{}" ||
      (await page.evaluate(() => JSON.parse(localStorage.getItem("pi.dialogGeom") ?? "{}").settings)) === undefined,
    "「还原所有窗口尺寸」清掉了窗口条目",
  );

  // ---------------------------------------------------------------- 18. 拖动位置（D536）
  // 顶栏当拖动条：按住顶栏挪走整扇窗，落进同一个 `pi.dialogGeom` 的 `l` / `t`。
  let p0;
  let p1;
  await clear();
  await mount("settings", { width: 420, height: 320, min: [320, 240], head: true });
  p0 = await pos();
  await dragHead(120, -60);
  p1 = await pos();
  ok(
    Math.abs(p1.x - p0.x - 120) <= 1 && Math.abs(p1.y - p0.y + 60) <= 1,
    `拖顶栏 (+120,-60)：面板从 ${p0.x},${p0.y} 到 ${p1.x},${p1.y}`,
  );
  let pg = await stored("settings");
  ok(pg && pg.l === p1.x && pg.t === p1.y, `位置落盘 ${JSON.stringify(pg)}（面板在 ${p1.x},${p1.y}）`);
  ok(
    await page.evaluate(() => document.querySelector(".sheet").classList.contains("win-moved")),
    "拖过的窗标上了 .win-moved",
  );
  ok(
    !(await page.evaluate(() => document.querySelector(".sheet").classList.contains("win-enter"))),
    "第一下拖动不重播淡入（win-enter 只在打开时铺位置那一下加）",
  );

  // 18b. 重开在同一处（位置跨会话记着）
  await mount("settings", { width: 420, height: 320, min: [320, 240], head: true });
  const p2 = await pos();
  ok(p2.x === p1.x && p2.y === p1.y, `重开还在原地（${p2.x},${p2.y}）`);
  ok(
    await page.evaluate(() => document.querySelector(".sheet").classList.contains("win-enter")),
    "落过位置的窗打开时淡入一次",
  );

  // 18c. 拉大小不清位置：两支抓手各写各的，不能互相覆盖
  await drag(80, 60);
  s = await stored("settings");
  ok(s?.l === p1.x && s?.t === p1.y, `拉完大小位置还在（${JSON.stringify(s)}）`);

  // 18d. 双击顶栏只忘位置：大小留着，面板回到样式表的居中处
  await page.locator(".win-head-drag").dblclick();
  s = await stored("settings");
  ok(s && s.l === undefined && s.t === undefined, `双击顶栏只清位置（${JSON.stringify(s)}）`);
  ok(s && s.w === 500 && s.h === 380, `双击顶栏不动大小（${JSON.stringify(s)}，期望 w500 h380）`);
  ok(
    !(await page.evaluate(() => document.querySelector(".sheet").classList.contains("win-moved"))),
    "双击顶栏后位置交回样式表",
  );

  // 18e. 顶栏键盘：Alt+→ 挪 16，Enter 只忘位置
  await page.evaluate(() => localStorage.setItem("pi.dialogGeom", JSON.stringify({ settings: { l: 100, t: 80 } })));
  await mount("settings", { width: 420, height: 320, min: [320, 240], head: true });
  p0 = await pos();
  await page.locator(".win-head-drag").focus();
  await page.keyboard.press("Alt+ArrowRight");
  p1 = await pos();
  ok(p1.x === p0.x + 16, `Alt+→ 挪了 ${p1.x - p0.x}（期望 16）`);
  await page.keyboard.press("Shift+Alt+ArrowDown");
  const p3 = await pos();
  ok(p3.y === p1.y + 64, `Shift+Alt+↓ 挪了 ${p3.y - p1.y}（期望 64）`);
  await page.keyboard.press("ArrowRight");
  const p4 = await pos();
  ok(p4.x === p3.x, "普通方向键不挪窗（留给顶栏里的页签 / 列表）");
  await page.keyboard.press("Enter");
  s = await stored("settings");
  ok(!s || (s.l === undefined && s.t === undefined), `顶栏 Enter 忘位置（${JSON.stringify(s)}）`);

  // 18i. 宽不缩：绝对定位之后 `width:auto` 会变成「贴着内容的宽」，拖一下就窄一圈
  await clear();
  await mount("settings", { width: "auto", height: 320, min: [320, 240], head: true });
  const w0 = await page.evaluate(() => document.querySelector(".sheet").offsetWidth);
  await dragHead(90, 40);
  const w1 = await page.evaluate(() => document.querySelector(".sheet").offsetWidth);
  ok(w1 === w0, `拖完宽度不变（${w0} → ${w1}）`);

  // 18j. 焦点在顶栏的按钮上按 Enter：那是按钮的，别顺手抹了位置
  await clear();
  await mount("settings", { width: 420, height: 320, min: [320, 240], head: true });
  await dragHead(60, 30);
  const lBefore = (await stored("settings"))?.l;
  await page.evaluate(() => {
    const btn = document.createElement("button");
    btn.textContent = "close";
    btn.addEventListener("click", () => {
      window.__headClicked = true;
    });
    document.querySelector(".win-head-drag").append(btn);
    btn.focus();
  });
  await page.keyboard.press("Enter");
  ok(await page.evaluate(() => !!window.__headClicked), "顶栏按钮上的 Enter 照旧触发点击");
  ok((await stored("settings"))?.l === lBefore, "顶栏按钮上的 Enter 不清位置");

  // 18l. 顶栏按钮里的 SVG 图标：按在笔画上也是「这个按钮的」
  // 用户 2026-12-06：内网通选文件浮层的 × 点下去关不掉。按钮里那颗图标是手绘 SVG，按在笔画上
  // `ev.target` 是 `<path>`（SVGElement）—— 早先 `pressIsControl` / `onControl` 只认 HTMLElement，
  // 这一下于是走了拖动分支：`preventDefault()` 把随后的 click 一起吃掉，双击还会顺手复原位置。
  const addIconButton = () =>
    page.evaluate(() => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.innerHTML =
        '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.5" fill="none"/></svg>';
      window.__iconClicks = 0;
      btn.addEventListener("click", () => {
        window.__iconClicks = (window.__iconClicks ?? 0) + 1;
      });
      btn.addEventListener("pointerdown", (ev) => {
        // 整轮冒泡跑完（顶栏那一手也跑过）之后再看这一下被怎么处理了。`queueMicrotask` 不行：
        // 微任务在每个监听回调之间就排空了，那时顶栏的监听还没跑。
        setTimeout(() => {
          window.__iconDown = { prevented: ev.defaultPrevented };
        }, 0);
      });
      document.querySelector(".win-head-drag").append(btn);
    });
  const iconCenter = async () => {
    const box = await page.locator(".win-head-drag button svg").boundingBox();
    assert.ok(box, "顶栏里没挂上带 SVG 图标的按钮");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };

  await clear();
  await mount("settings", { width: 420, height: 320, min: [320, 240], head: true });
  await addIconButton();
  let iconPt = await iconCenter();
  await page.mouse.click(iconPt.x, iconPt.y);
  ok(await page.evaluate(() => window.__iconClicks === 1), "顶栏按钮里的 SVG 图标：点一下触发按钮自己的 click");
  await page.waitForTimeout(50);
  const iconDown = await page.evaluate(() => window.__iconDown);
  ok(iconDown?.prevented === false, `按在 SVG 图标上不吞掉这一下（${JSON.stringify(iconDown)}）`);

  // 18m. 图标上双击：复原位置是顶栏空白处的事，按钮里的图标不该触发
  await clear();
  await page.evaluate(() => localStorage.setItem("pi.dialogGeom", JSON.stringify({ settings: { l: 120, t: 90 } })));
  await mount("settings", { width: 420, height: 320, min: [320, 240], head: true });
  await addIconButton();
  iconPt = await iconCenter();
  await page.mouse.dblclick(iconPt.x, iconPt.y);
  const keptPos = await stored("settings");
  ok(keptPos?.l === 120 && keptPos?.t === 90, `图标上双击不重置窗口位置（${JSON.stringify(keptPos)}）`);

  // 18k. 拖动中阴影抬到 --mac-shadow-window（不然贴边的窗抓起来连影子都没有）
  // 真身里的 token 在 mac-base.css，这段测只验「拖动中有没有那条规则」，所以自己先给个可见的值。
  await page.addStyleTag({ content: ":root { --mac-shadow-window: 0 0 12px rgb(0 0 0 / 0.35); }" });
  await clear();
  await mount("settings", { width: 420, height: 320, min: [320, 240], head: true });
  const hb = await page.locator(".win-head-drag").boundingBox();
  await page.mouse.move(hb.x + 6, hb.y + hb.height / 2);
  await page.mouse.down();
  const shadow = await page.evaluate(() => {
    const el = document.querySelector(".sheet");
    return { box: getComputedStyle(el).boxShadow, dragging: document.body.classList.contains("win-dragging") };
  });
  await page.mouse.up();
  ok(shadow.box !== "none", `拖动中面板有阴影（${JSON.stringify(shadow)}）`);

  // 18k2. 拖顶栏不出「手」（D542）：悬停与拖动全程都是普通箭头，与终端一致
  await clear();
  await mount("settings", { width: 420, height: 320, min: [320, 240], head: true });
  const cbox = await page.locator(".win-head-drag").boundingBox();
  // 先真的把鼠标移到顶栏上：静息态的 cursor 说明不了「悬停也不给提示」。
  await page.mouse.move(cbox.x + 8, cbox.y + cbox.height / 2);
  const hoverCursor = await page.evaluate(() => getComputedStyle(document.querySelector(".win-head-drag")).cursor);
  ok(hoverCursor === "default", `顶栏悬停不出手（${hoverCursor}）`);
  await page.mouse.down();
  await page.mouse.move(cbox.x + 28, cbox.y + cbox.height / 2 + 10);
  const dragCursor = await page.evaluate(() => ({
    body: getComputedStyle(document.body).cursor,
    head: getComputedStyle(document.querySelector(".win-head-drag")).cursor,
  }));
  await page.mouse.up();
  ok(dragCursor.body === "default" && dragCursor.head === "default", `拖动全程不出手（${JSON.stringify(dragCursor)}）`);

  // 18f. 贴边满高的抽屉顶栏不拖（`edge: "left"` 就没有位置可言）
  await clear();
  await mount("scratch", { width: 360, height: 600, min: [320, 240], edge: "left", head: true });
  const hasHead = await page.evaluate(() => !!document.querySelector(".win-head-drag"));
  ok(!hasHead, "贴边抽屉的顶栏不装拖动条");
  ok((await stored("scratch")) === null, "贴边抽屉不写位置");

  // 18g. 窄屏不装（窗本来就快满屏了，拖动只会把自己卡住）
  await clear();
  await page.setViewportSize({ width: 820, height: 800 });
  await mount("settings", { width: 420, height: 320, min: [320, 240], head: true });
  p0 = await pos();
  await dragHead(80, 80);
  p1 = await pos();
  ok(p1.x === p0.x && p1.y === p0.y, "窄屏上拖顶栏不动（窗本来就快满屏了）");
  await page.setViewportSize({ width: 1280, height: 800 });

  // 18h. 视口变小只夹显示、不覆写存下来的位置（D465 的同一条）
  await clear();
  await page.evaluate(() =>
    localStorage.setItem("pi.dialogGeom", JSON.stringify({ settings: { l: 700, t: 400, w: 420, h: 320 } })),
  );
  await mount("settings", { width: 420, height: 320, min: [320, 240], head: true });
  p0 = await pos();
  ok(p0.x === 700 && p0.y === 400, `大屏上回到记下的位置（${p0.x},${p0.y}）`);
  await page.setViewportSize({ width: 900, height: 560 });
  await page.waitForTimeout(120);
  p1 = await pos();
  ok(p1.x < p0.x && p1.y < p0.y, `小屏上夹回可视区（${p1.x},${p1.y}）`);
  ok(p1.x + 420 <= 900 && p1.y + 320 <= 560, `夹完之后整扇窗都在屏内（右下角 ${p1.x + 420},${p1.y + 320}）`);
  s = await stored("settings");
  ok(s?.l === 700 && s?.t === 400, `夹显示不覆写存储（${JSON.stringify(s)}）`);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(120);
  const p5 = await pos();
  ok(p5.x === 700 && p5.y === 400, `换回大屏还在原处（${p5.x},${p5.y}）`);

  // ---------------------------------------------------------------- 18n. 顶栏比几何晚到 / 每次重画换新顶栏
  // 邮箱与 Jira 的外壳先建、顶栏由之后的 `render()` 才画出来（而且每次重画整个换掉）。
  // 几何挂接那一刻找不到顶栏，拖动就再也没装上 —— 用户看到的是「这扇窗拖不动」。
  await clear();
  await mount("settings", { width: 420, height: 320, min: [320, 240], lateHead: true });
  const lateWired = await page.evaluate(() => !!document.querySelector(".win-head-drag"));
  ok(lateWired, "顶栏晚到时也接上了拖动条");
  if (lateWired) {
    p0 = await pos();
    await dragHead(90, 50);
    p1 = await pos();
    ok(
      Math.abs(p1.x - p0.x - 90) <= 1 && Math.abs(p1.y - p0.y - 50) <= 1,
      `晚到的顶栏能拖 (+90,+50)：${p0.x},${p0.y} → ${p1.x},${p1.y}`,
    );
    ok((await stored("settings"))?.l === p1.x, `晚到的顶栏拖动也落盘（${JSON.stringify(await stored("settings"))}）`);
  }

  // 重画换掉顶栏：新顶栏是另一个元素，旧监听器跟着旧节点一起没了。
  await page.evaluate(() => {
    const panel = document.querySelector(".sheet");
    panel.querySelector(".sheet-head")?.remove();
    panel.prepend(window.__makeHead());
  });
  await page.waitForTimeout(50);
  const swappedWired = await page.evaluate(() => !!document.querySelector(".win-head-drag"));
  ok(swappedWired, "重画换掉顶栏之后新顶栏也接上拖动条");
  if (swappedWired) {
    p0 = await pos();
    await dragHead(-60, 20);
    p1 = await pos();
    ok(
      Math.abs(p1.x - p0.x + 60) <= 1 && Math.abs(p1.y - p0.y - 20) <= 1,
      `换过的顶栏还能拖 (-60,+20)：${p0.x},${p0.y} → ${p1.x},${p1.y}`,
    );
  }

  ok(errors.length === 0, `页面无 JS 报错${errors.length ? `：${errors.slice(0, 2).join(" | ")}` : ""}`);
} finally {
  await browser.close();
}

console.log(bad === 0 ? "\n全部通过" : `\n${bad} 条未通过`);
process.exit(bad === 0 ? 0 : 1);
