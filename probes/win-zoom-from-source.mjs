/**
 * 探针：Dialog 的「从触发按钮缩放展开 / 关闭缩回按钮」（Zoom from source）。
 *
 * 用 esbuild 把**真** `modal.ts`（含 `win-motion.ts`）与**真** `mac-base.css` + `mac.css` 打进真 Chromium：
 * 不依赖 bridge、不占端口、不花模型调用。所有结论都从外部量像素与 Animation 对象得出：
 *
 * 1. 点击按钮 → `mountOverlay` 打开 `window`：`mac-window-in` 第 0 帧面板中心落在按钮中心（误差 ≤ 2px），
 *    面板自带 `transform: translate(-50%,-50%)` 也一样准；终态精确回到原位。
 * 2. 绕过 `mountOverlay` 直接 `append` 的 `window`：由 MutationObserver 在首帧前接管。
 * 3. `startLeaving` 挂 `.mac-leaving`：`mac-window-out` 的 `to` 帧把面板收回原按钮中心，`LEAVE_MS` 后移除；
 *    源按钮已消失时退回就地缩小（不往旧坐标乱飞）。
 * 4. 豁免与降级：`side` / `drawer` / `none` 与暗场灯箱保留专属入场；无触发源时原地轻微缩放（tx=ty=0）。
 * 5. `#app { zoom: 1.5 }`（外观字号 150%）下中心对准误差仍 ≤ 2px。
 * 6. `prefers-reduced-motion: reduce`：`startLeaving` 返回 false、不挂退场动画。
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
  globalName: "globalThis.ModalMod",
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
const js = jsOut.outputFiles[0].text;
const css = `${await cssOf("../web/src/mac-base.css")}\n${await cssOf("../web/src/mac.css")}`;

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
  await page.setContent(`<!doctype html><html data-ui="mac" data-theme="mac-light"><head><style>${css}</style></head>
    <body style="margin:0"><div id="app" style="position:fixed;inset:0"></div></body></html>`);
  await page.addScriptTag({ content: js });

  // ---- 0. 开关默认关：不设 data-dialog-zoom 时，弹窗走原版下落动画，JS 不写源点变量
  const r0 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const btn = document.createElement("button");
    btn.style.cssText = "position:fixed;left:50px;top:50px;width:90px;height:32px";
    document.getElementById("app").append(btn);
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
    // 打开开关
    document.documentElement.dataset.dialogZoom = "1";
    return res;
  });
  check(
    r0.normalAnim === "mac-window-fall-in" && r0.alertAnim === "mac-menu-in" && r0.winTx === "",
    "开关默认关闭：窗口与 alert 走原版下落 / menu-in 动画，JS 不写源点变量",
    JSON.stringify(r0),
  );

  // ---- 1. 点击按钮 → mountOverlay → 第 0 帧中心对准按钮中心
  const r1 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const app = document.getElementById("app");
    const btn = document.createElement("button");
    btn.id = "btn1";
    btn.style.cssText = "position:fixed;right:60px;bottom:180px;width:96px;height:32px";
    btn.textContent = "打开";
    btn.addEventListener("click", () => {
      const root = markSurface(document.createElement("div"), "window");
      root.style.cssText = "position:fixed;inset:0";
      const panel = document.createElement("section");
      panel.className = "p";
      panel.style.cssText =
        "position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:480px;height:300px;background:#fff";
      root.append(panel);
      mountOverlay(root);
      window.__root = root;
      window.__panel = panel;
    });
    app.append(btn);
    btn.click();
    await new Promise((r) => setTimeout(r, 0)); // 让 MutationObserver 跑完（实际首帧前）
    const panel = window.__panel;
    const a = panel.getAnimations().find((x) => x.animationName === "mac-window-in");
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
    return {
      animName: getComputedStyle(panel).animationName,
      dur: getComputedStyle(panel).animationDuration,
      winZoom: window.__root.dataset.winZoom,
      fromErr,
      endErr,
    };
  });
  check(
    r1.animName === "mac-window-in" && r1.winZoom === "source",
    "window 面板入场动画为 mac-window-in 且进入源点模式",
    JSON.stringify(r1),
  );
  check(
    r1.fromErr <= 2,
    `自带 transform:translate(-50%,-50%) 的面板第 0 帧中心对准按钮（误差 ${r1.fromErr.toFixed(2)}px）`,
  );
  check(r1.endErr <= 2, `入场终态回到屏幕正中（误差 ${r1.endErr.toFixed(2)}px）`);
  // 关掉第 1 扇
  await page.evaluate(() => window.__root.remove());

  // ---- 2. 直接 append 的 window 由 MutationObserver 接管
  const r2 = await page.evaluate(async () => {
    document.getElementById("btn1").click();
    await new Promise((r) => setTimeout(r, 30));
    const app = document.getElementById("app");
    const root = document.createElement("div");
    root.dataset.macSurface = "window";
    const panel = document.createElement("section");
    panel.style.cssText = "width:400px;height:200px";
    root.append(panel);
    app.append(root); // 不走 mountOverlay
    await new Promise((r) => setTimeout(r, 0));
    const mode = root.dataset.winZoom;
    const vars = root.style.getPropertyValue("--win-tx");
    root.remove();
    return { mode, vars };
  });
  check(
    r2.mode === "source" && r2.vars !== "" && r2.vars !== "0.00px",
    "绕过 mountOverlay 直接 append 的窗也被接管并写好位移",
    JSON.stringify(r2),
  );

  // ---- 3. startLeaving：收回原按钮中心，LEAVE_MS 后移除；源按钮删掉后退回就地缩放
  const r3 = await page.evaluate(async () => {
    const { startLeaving, retireOverlay, LEAVE_MS } = globalThis.ModalMod;
    document.getElementById("btn1").click();
    await new Promise((r) => setTimeout(r, 30));
    const root = window.__root;
    const panel = window.__panel;
    retireOverlay(root); // retireOverlay 内部走 startLeaving，并在 LEAVE_MS 后移除
    const anim = getComputedStyle(panel).animationName;
    const a = panel.getAnimations().find((x) => x.animationName === "mac-window-out");
    let toErr = 999;
    if (a) {
      a.pause();
      a.currentTime = Number(a.effect.getComputedTiming().duration);
      const rOut = panel.getBoundingClientRect();
      const br = document.getElementById("btn1").getBoundingClientRect();
      toErr = Math.hypot(
        rOut.left + rOut.width / 2 - (br.left + br.width / 2),
        rOut.top + rOut.height / 2 - (br.top + br.height / 2),
      );
    }
    const leftStart = root.classList.contains("mac-leaving");
    const inert = root.inert;
    await new Promise((r) => setTimeout(r, LEAVE_MS + 30));
    const removedAfterLeave = !root.isConnected;

    // 源按钮被删除后再关一扇
    document.getElementById("btn1").click();
    await new Promise((r) => setTimeout(r, 30));
    const root2 = window.__root;
    document.getElementById("btn1").remove();
    const left2 = startLeaving(root2);
    const out2 = { mode: root2.dataset.winZoom, tx: root2.style.getPropertyValue("--win-tx"), left2 };
    root2.remove();
    return { leftStart, anim, toErr, inert, removedAfterLeave, out2 };
  });
  check(
    r3.leftStart && r3.anim === "mac-window-out" && r3.inert,
    "startLeaving 挂 .mac-leaving + inert，播 mac-window-out",
  );
  check(r3.toErr <= 2, `退场 to 帧把面板收回原按钮中心（误差 ${r3.toErr.toFixed(2)}px）`);
  check(r3.removedAfterLeave, "LEAVE_MS 之后节点被移除（走 retireOverlay）");
  check(r3.out2.left2 && r3.out2.tx === "0.00px", "源按钮已不存在时退场退回就地缩小（tx=0）");

  // ---- 4. 豁免：side / drawer / none / dim=dark 不走源点
  const r4 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const btn = document.createElement("button");
    btn.style.cssText = "position:fixed;left:100px;top:100px;width:90px;height:32px";
    document.getElementById("app").append(btn);
    btn.click();
    const mk = (opts) => {
      const b = markSurface(document.createElement("div"), "window", opts);
      const p = document.createElement("div");
      p.style.cssText = "width:300px;height:200px";
      b.append(p);
      mountOverlay(b);
      return b;
    };
    const side = mk({ enter: "side" });
    const drawer = mk({ enter: "drawer" });
    const none = mk({ enter: "none" });
    const dark = mk({ dim: "dark" });
    const normal = mk({ enter: "alert" });
    await new Promise((r) => setTimeout(r, 0));
    const res = {
      side: [getComputedStyle(side.firstElementChild).animationName, side.dataset.winZoom],
      drawer: getComputedStyle(drawer.firstElementChild).animationName,
      none: getComputedStyle(none.firstElementChild).animationName,
      dark: dark.dataset.winZoom,
      alert: [getComputedStyle(normal.firstElementChild).animationName, normal.dataset.winZoom],
    };
    for (const n of [side, drawer, none, dark, normal]) n.remove();
    btn.remove();
    return res;
  });
  check(
    r4.side[0] === "mac-side-in" && r4.drawer === "mac-drawer-in" && r4.none === "none",
    "side / drawer / none 保留专属入场动画",
    JSON.stringify(r4),
  );
  check(
    r4.alert[0] === "mac-window-in" && r4.alert[1] === "source",
    "小确认框 alert 也统一吃源点缩放",
    JSON.stringify(r4.alert),
  );

  // ---- 5. zoom 1.5 下仍精确
  const r5 = await page.evaluate(async () => {
    const { markSurface, mountOverlay } = globalThis.ModalMod;
    const app = document.getElementById("app");
    app.style.zoom = "1.5";
    const btn = document.createElement("button");
    btn.style.cssText = "position:fixed;right:50px;bottom:120px;width:110px;height:34px";
    app.append(btn);
    btn.click();
    const root = markSurface(document.createElement("div"), "window");
    root.style.cssText = "position:fixed;inset:0";
    const panel = document.createElement("section");
    panel.style.cssText = "position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:480px;height:300px";
    root.append(panel);
    mountOverlay(root);
    await new Promise((r) => setTimeout(r, 0));
    const a = panel.getAnimations().find((x) => x.animationName === "mac-window-in");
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
    btn.remove();
    app.style.zoom = "";
    return { err };
  });
  check(r5.err <= 2, `外观字号 150%（zoom=1.5）下第 0 帧中心对准误差 ${r5.err.toFixed(2)}px ≤ 2px`);

  // ---- 6. reduced-motion：startLeaving 返回 false
  await page.emulateMedia({ reducedMotion: "reduce" });
  const r6 = await page.evaluate(() => {
    const { startLeaving } = globalThis.ModalMod;
    const root = document.createElement("div");
    root.dataset.macSurface = "window";
    const panel = document.createElement("section");
    root.append(panel);
    document.getElementById("app").append(root);
    const okLeave = startLeaving(root);
    root.remove();
    return { okLeave };
  });
  check(r6.okLeave === false, "prefers-reduced-motion 下 startLeaving 返回 false（不播退场直接移除）");

  assert.equal(fails.length, 0, `${fails.length} 项失败：${fails.join(" / ")}`);
  console.log("\nwin-zoom-from-source: 全部通过 ✓");
} finally {
  await browser.close();
}
