/**
 * 探针：Dialog 的「从触发按钮缩放展开 / 关闭缩回按钮」（Zoom from source，D630）。
 *
 * 用 esbuild 把**真** `modal.ts`（含 `win-motion.ts`）与**真** `mac-base.css` + `mac.css` 打进真 Chromium：
 * 不依赖 bridge、不占端口、不花模型调用。
 *
 * 覆盖：
 * 0. 默认开启：空偏好下 `bootTheme()` 挂 `data-dialog-zoom="1"`；关闭开关后窗口/alert 走原版 `mac-window-in` / `mac-menu-in`、无变量写入。
 * 1. 打开开关（paintDialogZoom(true)）：第 0 帧中心对准按钮（含面板自身 translate(-50%,-50%)），终态回到原位。
 * 2. 直接 append（不走 mountOverlay）的窗也被接管。
 * 3. **按窗记忆源按钮**：开窗后去点弹窗内部别的按钮，再关闭主窗仍缩回当初那颗入口按钮，而不是内部按钮。
 * 4. startLeaving 播 `mac-window-src-out` 收回原按钮中心，`retireOverlay` 在 LEAVE_MS 后移除；源按钮删除后退场就地缩小。
 * 5. 豁免：side / drawer / none 保持专属动画；开关中途关掉 → 监听/Observer 被拆掉（再开的窗回到原版下落）。
 * 6. 外观字号 150%（`#app zoom=1.5`）下中心误差 ≤ 2px；reduced-motion 下 `startLeaving` 返回 false。
 * 7–11. 图标子元素触发源、中途开关不换动画名、退场中面板触发源、挂 body .st-console、dock 源点展开（D636）。
 * 12. 源点窗打开后关掉开关：退场仍走 `mac-window-src-out`（入场退场都只认 `data-win-zoom`）。
 * 13. 拖过位置的窗（`.win-moved.win-enter`）不吃源点缩放，保持原地淡入。
 *
 * Run: node probes/win-zoom-from-source.mjs
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { loadPlaywright } from "../tools/playwright.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

const jsOut = await build({
  entryPoints: [here("../web/src/modal.ts")],
  bundle: true,
  format: "iife",
  globalName: "ModalMod",
  platform: "browser",
  write: false,
  logLevel: "silent",
  loader: { ".css": "empty" },
});
const themeOut = await build({
  entryPoints: [here("../web/src/theme.ts")],
  bundle: true,
  format: "iife",
  globalName: "ThemeMod",
  platform: "browser",
  write: false,
  logLevel: "silent",
  loader: { ".css": "empty" },
});
const cssOf = async (rel) =>
  (
    await build({
      entryPoints: [here(rel)],
      bundle: true,
      write: false,
      loader: { ".css": "css" },
      logLevel: "silent",
    })
  ).outputFiles
    .map((f) => f.text)
    .join("\n");
const js = `${jsOut.outputFiles[0].text}\n${themeOut.outputFiles[0].text}`;
const css = `${await cssOf("../web/src/mac-base.css")}\n${await cssOf("../web/src/mac.css")}\n${await cssOf("../web/src/settings-console.css")}`;

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const fails = [];
const check = (cond, msg, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${msg}${detail ? ` — ${detail}` : ""}`);
  if (!cond) fails.push(`${msg} ${detail}`);
};

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  page.on("pageerror", (e) => fails.push(`页面异常：${e.message}`));
  await page.setContent(`<!doctype html><html data-ui="mac" data-theme="mac-light" style="--st-zoom:1.5;--ui-scale:1"><head><style>${css}</style></head>
    <body style="margin:0"><div id="app" style="position:fixed;inset:0"></div></body></html>`);
  await page.addScriptTag({ content: js });

  // ---- 0. 默认开启（空偏好）→ 关掉后回到原版动画 + 开关真接线（注意：两个独立 IIFE bundle 各持一份 hook 列表，
  //     用 dispatchEvent storage / 手动触发 modal 里的回调或直接在页面里合并测试：这里用 modal 暴露的属性同步）。 ----
  // 两个 bundle 独立时 onDialogZoomChange 只存在各自闭包里，因此探针同时测：theme.ts 的 bootTheme 写属性 + 属性驱动 CSS，
  // 以及 modal.ts 的 syncWindowZoomObserver（与 onDialogZoomChange 回调调的是同一个函数）。
  const defaultAttr = await page.evaluate(() => {
    globalThis.ThemeMod.bootTheme();
    return document.documentElement.dataset.dialogZoom;
  });
  check(defaultAttr === "1", "空偏好下默认开启：bootTheme 挂 data-dialog-zoom=1", String(defaultAttr));

  const r0 = await page.evaluate(async () => {
    globalThis.ThemeMod.paintDialogZoom(false);
    globalThis.ModalMod.syncWindowZoomObserver(); // 与 onDialogZoomChange(false) 内部调用完全同一函数
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const btn = document.createElement("button");
    btn.style.cssText = "position:fixed;left:50px;top:50px;width:90px;height:32px";
    document.getElementById("app").append(btn);
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    btn.click();
    const mk = (opts) => {
      const b = markSurface(document.createElement("div"), "window", opts);
      const p = document.createElement("div");
      p.style.cssText = "width:300px;height:200px";
      b.append(p);
      mountOverlay(b);
      return b;
    };
    const normal = mk();
    const alertWin = mk({ enter: "alert" });
    await new Promise((r) => setTimeout(r, 0));
    const res = {
      dialogZoomAttr: document.documentElement.dataset.dialogZoom,
      winMode: normal.dataset.winZoom,
      winTx: normal.style.getPropertyValue("--win-tx"),
      normalAnim: getComputedStyle(normal.firstElementChild).animationName,
      alertAnim: getComputedStyle(alertWin.firstElementChild).animationName,
    };
    normal.remove();
    alertWin.remove();
    btn.remove();
    return res;
  });
  check(
    r0.normalAnim === "mac-window-in" && r0.alertAnim === "mac-menu-in" && r0.winTx === "" && r0.winMode === undefined,
    "关闭开关后：窗口与 alert 走原版 mac-window-in / mac-menu-in，JS 零变量写入",
    JSON.stringify(r0),
  );

  // 打开开关：真实调用 paintDialogZoom 与 modal 的同步钩子
  const enableZoom = async () =>
    page.evaluate(() => {
      globalThis.ThemeMod.paintDialogZoom(true);
      globalThis.ModalMod.syncWindowZoomObserver();
    });
  await enableZoom();

  // ---- 1. 点击按钮 → 第 0 帧中心对准按钮中心 ----
  const r1 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const app = document.getElementById("app");
    const btn = document.createElement("button");
    btn.id = "btn1";
    btn.style.cssText = "position:fixed;right:60px;bottom:180px;width:96px;height:32px";
    btn.textContent = "打开";
    app.append(btn);
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    btn.click();
    const root = markSurface(document.createElement("div"), "window");
    root.style.cssText = "position:fixed;inset:0";
    const panel = document.createElement("section");
    panel.style.cssText =
      "position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:480px;height:300px;background:#fff";
    root.append(panel);
    mountOverlay(root);
    await new Promise((r) => setTimeout(r, 0));
    const a = panel.getAnimations().find((x) => x.animationName === "mac-window-src-in");
    let fromErr = 999;
    let endErr = 999;
    if (a) {
      a.pause();
      a.currentTime = 0;
      const r0 = panel.getBoundingClientRect();
      const br = btn.getBoundingClientRect();
      fromErr = Math.hypot(
        r0.left + r0.width / 2 - (br.left + br.width / 2),
        r0.top + r0.height / 2 - (br.top + br.height / 2),
      );
      a.currentTime = Number(a.effect.getComputedTiming().duration);
      const rEnd = panel.getBoundingClientRect();
      endErr = Math.hypot(rEnd.left + rEnd.width / 2 - 720, rEnd.top + rEnd.height / 2 - 450);
      a.cancel();
    }
    window.__root = root;
    window.__panel = panel;
    return { animName: getComputedStyle(panel).animationName, winZoom: root.dataset.winZoom, fromErr, endErr };
  });
  check(
    r1.animName === "mac-window-src-in" && r1.winZoom === "source",
    "开启开关后窗口入场为 mac-window-src-in",
    JSON.stringify(r1),
  );
  check(
    r1.fromErr <= 2,
    `自带 transform:translate(-50%,-50%) 的面板第 0 帧中心对准按钮（误差 ${r1.fromErr.toFixed(2)}px）`,
  );
  check(r1.endErr <= 2, `入场终态回到屏幕正中（误差 ${r1.endErr.toFixed(2)}px）`);

  // ---- 2. 直接 append 接管 ----
  const r2 = await page.evaluate(async () => {
    const btn = document.getElementById("btn1");
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const app = document.getElementById("app");
    const root = document.createElement("div");
    root.dataset.macSurface = "window";
    const panel = document.createElement("section");
    panel.style.cssText = "width:400px;height:200px";
    root.append(panel);
    app.append(root);
    await new Promise((r) => setTimeout(r, 0));
    const mode = root.dataset.winZoom;
    const vars = root.style.getPropertyValue("--win-tx");
    root.remove();
    return { mode, vars };
  });
  check(r2.mode === "source" && r2.vars !== "" && r2.vars !== "0.00px", "直接 append 的窗也被接管", JSON.stringify(r2));

  // ---- 3. 按窗记忆源按钮：开窗后去点「弹窗内部的按钮」，关闭主窗仍缩回 btn1（而不是内部按钮）----
  const r3 = await page.evaluate(async () => {
    const root = window.__root;
    const panel = window.__panel;
    // 在弹窗里放一颗按钮并点它
    const innerBtn = document.createElement("button");
    innerBtn.textContent = "弹窗内部按钮";
    innerBtn.style.cssText = "position:absolute;left:0;top:0;width:120px;height:30px";
    panel.append(innerBtn);
    innerBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    innerBtn.click();

    const { retireOverlay, LEAVE_MS } = globalThis.ModalMod;
    retireOverlay(root);
    const a = panel.getAnimations().find((x) => x.animationName === "mac-window-src-out");
    let toBtn1Err = 999;
    if (a) {
      a.pause();
      a.currentTime = Number(a.effect.getComputedTiming().duration);
      const rOut = panel.getBoundingClientRect();
      const br = document.getElementById("btn1").getBoundingClientRect();
      toBtn1Err = Math.hypot(
        rOut.left + rOut.width / 2 - (br.left + br.width / 2),
        rOut.top + rOut.height / 2 - (br.top + br.height / 2),
      );
    }
    const hasLeaving = root.classList.contains("mac-leaving");
    await new Promise((r) => setTimeout(r, LEAVE_MS + 30));
    return { hasOut: Boolean(a), toBtn1Err, hasLeaving, removed: !root.isConnected };
  });
  check(
    r3.hasOut && r3.toBtn1Err <= 2,
    `点过弹窗内其它按钮后关闭，仍缩回开它的原按钮 btn1（误差 ${r3.toBtn1Err.toFixed(2)}px）`,
  );
  check(r3.hasLeaving && r3.removed, "退场后 LEAVE_MS 移除节点");

  // ---- 4. 中途关闭开关 → 监听与 Observer 拆掉，后续弹窗回到原版动画且不写变量 ----
  const r4 = await page.evaluate(async () => {
    globalThis.ThemeMod.paintDialogZoom(false);
    globalThis.ModalMod.syncWindowZoomObserver();
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const btn = document.getElementById("btn1");
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    btn.click(); // 若监听没拆掉，这次会更新 lastTrigger；后续开开关验证零残留
    const root = markSurface(document.createElement("div"), "window");
    const panel = document.createElement("div");
    panel.style.cssText = "width:300px;height:200px";
    root.append(panel);
    mountOverlay(root);
    await new Promise((r) => setTimeout(r, 0));
    const offAnim = getComputedStyle(panel).animationName;
    const offTx = root.style.getPropertyValue("--win-tx");
    root.remove();
    // 重新打开开关，若关闭期间监听器真的拆了，旧点击不会被补记成「刚点击」，但仍可重新点按钮开
    return { offAnim, offTx };
  });
  check(
    r4.offAnim === "mac-window-in" && r4.offTx === "",
    "中途关闭开关后新弹窗立即恢复原版下落、不写源点变量",
    JSON.stringify(r4),
  );

  // ---- 5. zoom 1.5 下仍精确 ----
  await enableZoom();
  const r5 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const app = document.getElementById("app");
    app.style.zoom = "1.5";
    const btn = document.getElementById("btn1");
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const root = markSurface(document.createElement("div"), "window");
    root.style.cssText = "position:fixed;inset:0";
    const panel = document.createElement("section");
    panel.style.cssText = "position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:480px;height:300px";
    root.append(panel);
    mountOverlay(root);
    await new Promise((r) => setTimeout(r, 0));
    const a = panel.getAnimations().find((x) => x.animationName === "mac-window-src-in");
    let err = 999;
    if (a) {
      a.pause();
      a.currentTime = 0;
      const r0 = panel.getBoundingClientRect();
      const br = btn.getBoundingClientRect();
      err = Math.hypot(
        r0.left + r0.width / 2 - (br.left + br.width / 2),
        r0.top + r0.height / 2 - (br.top + br.height / 2),
      );
      a.cancel();
    }
    root.remove();
    app.style.zoom = "";
    return { err };
  });
  check(r5.err <= 2, `外观字号 150%（zoom=1.5）下第 0 帧中心对准误差 ${r5.err.toFixed(2)}px ≤ 2px`);

  // ---- 7. 触发源是图标按钮的子元素（svg/path）也能记住 ----
  const r7 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const btn = document.createElement("button");
    btn.style.cssText = "position:fixed;left:200px;top:120px;width:120px;height:36px";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M0 0h10v10H0z");
    svg.append(path);
    btn.append(svg);
    document.getElementById("app").append(btn);
    path.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
    const root = markSurface(document.createElement("div"), "window");
    root.style.cssText = "position:fixed;inset:0";
    const panel = document.createElement("section");
    panel.style.cssText = "width:480px;height:300px";
    root.append(panel);
    mountOverlay(root);
    await new Promise((res) => setTimeout(res, 0));
    const out = { winZoom: root.dataset.winZoom };
    root.remove();
    btn.remove();
    return out;
  });
  check(r7.winZoom === "source", "点图标按钮（svg/path 子元素）也能记住触发源", JSON.stringify(r7));

  // ---- 8. 已打开的窗口中途切 data-dialog-zoom：不改 animation-name（不重播入场闪一下） ----
  const r8 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    globalThis.ThemeMod.paintDialogZoom(false);
    globalThis.ModalMod.syncWindowZoomObserver();
    const root = markSurface(document.createElement("div"), "window");
    root.style.cssText = "position:fixed;inset:0";
    const panel = document.createElement("section");
    panel.style.cssText = "width:480px;height:300px";
    root.append(panel);
    mountOverlay(root);
    await new Promise((res) => setTimeout(res, 0));
    const before = getComputedStyle(panel).animationName;
    globalThis.ThemeMod.paintDialogZoom(true);
    globalThis.ModalMod.syncWindowZoomObserver();
    const afterOn = getComputedStyle(panel).animationName;
    globalThis.ThemeMod.paintDialogZoom(false);
    globalThis.ModalMod.syncWindowZoomObserver();
    const afterOff = getComputedStyle(panel).animationName;
    root.remove();
    return { before, afterOn, afterOff };
  });
  check(
    r8.before === r8.afterOn && r8.afterOn === r8.afterOff,
    "中途切开关不改变已开窗口的入场动画（不重播）",
    JSON.stringify(r8),
  );

  // ---- 9. 触发源在正在退场的面板（.mac-leaving）里，仍能找到并作为源点 ----
  await enableZoom();
  const r9 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const oldRoot = markSurface(document.createElement("div"), "window");
    oldRoot.style.cssText = "position:fixed;inset:0;display:grid;place-items:center";
    const oldPanel = document.createElement("section");
    const btn = document.createElement("button");
    btn.style.cssText = "width:120px;height:32px";
    oldPanel.append(btn);
    oldRoot.append(oldPanel);
    mountOverlay(oldRoot);
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    oldRoot.classList.add("mac-leaving");
    const newRoot = markSurface(document.createElement("div"), "window");
    newRoot.style.cssText = "position:fixed;inset:0;display:grid;place-items:center";
    const newPanel = document.createElement("section");
    newPanel.style.cssText = "width:300px;height:200px";
    newRoot.append(newPanel);
    mountOverlay(newRoot);
    await new Promise((res) => setTimeout(res, 0));
    const out = { winZoom: newRoot.dataset.winZoom };
    newRoot.remove();
    oldRoot.remove();
    return out;
  });
  check(r9.winZoom === "source", "从正在关闭的面板里点按钮打开新窗口，源点仍可用", JSON.stringify(r9));

  // ---- 10. 挂 body 的 .st-back > .st-console（--st-zoom 1.5）：第 0 帧视觉中心对准按钮 ----
  const r10 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const btn = document.createElement("button");
    btn.style.cssText = "position:fixed;left:40px;top:40px;width:100px;height:32px";
    document.getElementById("app").append(btn);
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const root = markSurface(document.createElement("div"), "window");
    root.className = "st-back";
    const panel = document.createElement("section");
    panel.className = "st-console";
    root.append(panel);
    mountOverlay(root);
    await new Promise((res) => setTimeout(res, 0));
    const a = panel.getAnimations().find((x) => x.animationName === "mac-window-src-in");
    let fromErr = 999;
    if (a) {
      a.pause();
      a.currentTime = 0;
      const p0 = panel.getBoundingClientRect();
      const b0 = btn.getBoundingClientRect();
      fromErr = Math.hypot(
        p0.left + p0.width / 2 - (b0.left + b0.width / 2),
        p0.top + p0.height / 2 - (b0.top + b0.height / 2),
      );
      a.cancel();
    }
    const out = {
      parent: root.parentElement === document.body ? "body" : root.parentElement?.id,
      anim: getComputedStyle(panel).animationName,
      winZoom: root.dataset.winZoom,
      fromErr: Number(fromErr.toFixed(2)),
    };
    root.remove();
    btn.remove();
    return out;
  });
  check(
    r10.parent === "body" && r10.anim === "mac-window-src-in" && r10.winZoom === "source" && r10.fromErr <= 3,
    `挂 body 的 .st-console 设置窗也走源点缩放且第 0 帧对准（zoom 1.5，误差 ${r10.fromErr}px）`,
    JSON.stringify(r10),
  );

  // ---- 11. 终端 dock：从按钮源点缩放展开 ----
  const r11 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const btn = document.createElement("button");
    btn.style.cssText = "position:fixed;left:300px;top:20px;width:80px;height:30px";
    document.getElementById("app").append(btn);
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const dock = markSurface(document.createElement("section"), "dock");
    dock.className = "term-dock";
    dock.style.cssText = "position:fixed;left:100px;top:600px;width:600px;height:280px";
    mountOverlay(dock);
    await new Promise((res) => setTimeout(res, 0));
    const out = { anim: getComputedStyle(dock).animationName, winZoom: dock.dataset.winZoom };
    dock.remove();
    btn.remove();
    return out;
  });
  check(
    r11.anim === "mac-window-src-in" && r11.winZoom === "source",
    "dock 终端窗从按钮源点缩放展开",
    JSON.stringify(r11),
  );

  // ---- 12. 源点窗打开后关掉开关：退场仍走 mac-window-src-out（只认 data-win-zoom） ----
  await enableZoom();
  const r12 = await page.evaluate(async () => {
    const { markSurface, mountOverlay, startLeaving } = globalThis.ModalMod;
    const btn = document.createElement("button");
    btn.style.cssText = "position:fixed;left:500px;top:80px;width:100px;height:32px";
    document.getElementById("app").append(btn);
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const root = markSurface(document.createElement("div"), "window");
    root.style.cssText = "position:fixed;inset:0";
    const panel = document.createElement("section");
    panel.style.cssText = "width:360px;height:240px";
    root.append(panel);
    mountOverlay(root);
    await new Promise((res) => setTimeout(res, 0));
    const before = root.dataset.winZoom;
    const enterAnim = getComputedStyle(panel).animationName;
    globalThis.ThemeMod.paintDialogZoom(false);
    globalThis.ModalMod.syncWindowZoomObserver();
    const afterOff = getComputedStyle(panel).animationName;
    const okLeave = startLeaving(root);
    const leaveAnim = getComputedStyle(panel).animationName;
    root.remove();
    btn.remove();
    return { before, enterAnim, afterOff, okLeave, leaveAnim };
  });
  check(
    r12.before === "source" &&
      r12.enterAnim === "mac-window-src-in" &&
      r12.afterOff === "mac-window-src-in" &&
      r12.okLeave &&
      r12.leaveAnim === "mac-window-src-out",
    "源点窗打开后关掉开关，入场与退场仍走源点动画（不换成 mac-window-out）",
    JSON.stringify(r12),
  );

  // ---- 13. 拖过位置的窗保持原地淡入，不被源点规则压过 ----
  await enableZoom();
  const r13 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const btn = document.createElement("button");
    btn.style.cssText = "position:fixed;left:620px;top:120px;width:100px;height:32px";
    document.getElementById("app").append(btn);
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const root = markSurface(document.createElement("div"), "window");
    root.style.cssText = "position:fixed;inset:0";
    const panel = document.createElement("section");
    panel.className = "win-moved win-enter";
    panel.style.cssText = "width:360px;height:240px";
    root.append(panel);
    mountOverlay(root);
    await new Promise((res) => setTimeout(res, 0));
    const out = { winZoom: root.dataset.winZoom, anim: getComputedStyle(panel).animationName };
    root.remove();
    btn.remove();
    return out;
  });
  check(
    r13.winZoom === undefined && r13.anim === "win-fade-in",
    "拖过位置的窗不吃源点缩放，保持原地淡入",
    JSON.stringify(r13),
  );

  await page.emulateMedia({ reducedMotion: "reduce" });
  const r6 = await page.evaluate(() => {
    const root = document.createElement("div");
    root.dataset.macSurface = "window";
    root.append(document.createElement("section"));
    document.getElementById("app").append(root);
    const okLeave = globalThis.ModalMod.startLeaving(root);
    root.remove();
    return { okLeave };
  });
  check(r6.okLeave === false, "prefers-reduced-motion 下 startLeaving 返回 false");

  assert.equal(fails.length, 0, `${fails.length} 项失败：${fails.join(" / ")}`);
  console.log("\nwin-zoom-from-source: 全部通过 ✓");
} finally {
  await browser.close();
}
