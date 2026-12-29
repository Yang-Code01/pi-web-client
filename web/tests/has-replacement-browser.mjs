/**
 * 替代 CSS `:has()` 的 JS 类维护（review #1184 补的断言）：
 *  - `view-shape.ts` 观察 topbar / chat pane / composer / body / queue，挂上、摘掉对应形状类；
 *  - `context-dom.ts` 的 `markCtxSections` / `markAccViz`；
 *  - `modal.ts` 的 `overlayHost` 只给带 `.st-console` 的 `.st-back` 挂 `st-host`；
 *  - `side-toggle.ts` 的折叠开关同步 `aria-pressed` / `title` 且不重复插图标。
 *
 *   node web/tests/has-replacement-browser.mjs
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { loadPlaywright } from "../../tools/playwright.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

const bundle = async (entry, globalName) => {
  const out = await build({
    entryPoints: [here(`../src/${entry}`)],
    bundle: true,
    format: "iife",
    globalName,
    platform: "browser",
    write: false,
    logLevel: "silent",
    loader: { ".css": "empty" },
  });
  const code = out.outputFiles[0]?.text ?? "";
  assert.ok(code.includes(`var ${globalName}`), `esbuild 没产出 ${entry} 的 bundle`);
  return code;
};

const scripts = [
  await bundle("view-shape.ts", "ViewShape"),
  await bundle("side-toggle.ts", "SideToggle"),
  await bundle("context-dom.ts", "ContextDom"),
  await bundle("modal.ts", "Modal"),
];

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ locale: "zh-CN" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.route("http://has-replacement.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="app"></div></body></html>',
    }),
  );
  await page.goto("http://has-replacement.test/");
  for (const code of scripts) await page.addScriptTag({ content: code });

  await page.evaluate(async () => {
    const check = (cond, msg) => {
      if (!cond) throw new Error(msg);
    };
    const has = (el, cls) => el.classList.contains(cls);
    document.body.innerHTML = `
      <div id="app"></div>
      <div class="topbar"><div class="now-chip"></div></div>
      <div class="chat-pane">
        <div class="session-reclaim"></div>
        <div class="handoff-banner"></div>
        <div class="composer"><div class="chat-empty"></div></div>
      </div>
      <div class="pane" data-region="queue"><div class="queue"><div class="wx-dock-btn"></div></div></div>
      <div class="update-bar"></div>
    `;
    const topbar = document.querySelector(".topbar");
    const pane = document.querySelector(".chat-pane");
    const composer = document.querySelector(".composer");
    const queue = document.querySelector(".queue");
    window.ViewShape.installViewShapeSync(topbar, pane, composer, queue);
    await new Promise((r) => setTimeout(r, 0));

    check(has(topbar, "has-now-chip"), "now-chip 可见时 topbar 应有 has-now-chip");
    check(has(pane, "has-empty") && has(composer, "has-chat-empty"), "空对话的类");
    check(has(pane, "has-reclaim") && has(pane, "has-handoff"), "提示条的类");
    check(has(document.body, "has-update-bar"), "update-bar 的类");
    check(has(queue, "has-wx-dock"), "queue 的 dock 类");

    document.querySelector(".now-chip").hidden = true;
    document.querySelector(".chat-empty").remove();
    document.querySelector(".session-reclaim").hidden = true;
    document.querySelector(".handoff-banner").remove();
    document.querySelector(".update-bar").remove();
    document.querySelector(".wx-dock-btn").remove();
    await new Promise((r) => setTimeout(r, 0));

    check(!has(topbar, "has-now-chip"), "now-chip 隐藏后应摘掉 has-now-chip");
    check(!has(pane, "has-empty") && !has(composer, "has-chat-empty"), "空对话消失后应摘类");
    check(!has(pane, "has-reclaim") && !has(pane, "has-handoff"), "提示条消失后应摘类");
    check(!has(document.body, "has-update-bar"), "update-bar 移除后应摘类");
    check(!has(queue, "has-wx-dock"), "dock 按钮移除后应摘类");

    const box = document.createElement("div");
    box.innerHTML = '<p><strong><a class="file-link">a.ts</a></strong></p><p><strong class="plain">x</strong></p>';
    window.ContextDom.markCtxSections(box);
    check(has(box.querySelector("p"), "ctx-sec"), "文件分界段应挂 ctx-sec");
    check(!has(box.querySelectorAll("p")[1], "ctx-sec"), "普通粗体段不该挂 ctx-sec");
    const acc = document.createElement("div");
    window.ContextDom.markAccViz(acc);
    check(!has(acc, "has-viz"), "无可视化时不该挂 has-viz");
    acc.innerHTML = '<div class="cx-viz"></div>';
    window.ContextDom.markAccViz(acc);
    check(has(acc, "has-viz"), "有 .cx-viz 时应挂 has-viz");

    const back = document.createElement("div");
    back.className = "st-back";
    back.innerHTML = '<div class="st-console"></div>';
    document.body.append(back);
    if (window.Modal.overlayHost(back) !== document.body) throw new Error("设置控制台挂 body");
    check(has(back, "st-host"), "带 st-console 的 st-back 应挂 st-host");
    const plainBack = document.createElement("div");
    plainBack.className = "st-back";
    document.body.append(plainBack);
    window.Modal.overlayHost(plainBack);
    check(!has(plainBack, "st-host"), "普通 st-back 不该挂 st-host");
    if (window.Modal.overlayHost(document.getElementById("app")) !== document.getElementById("app"))
      throw new Error("普通浮层挂 #app");

    const left = document.createElement("button");
    const right = document.createElement("button");
    window.SideToggle.syncSideToggles(left, right, { sessions: true, queue: false });
    if (left.getAttribute("aria-pressed") !== "true") throw new Error("left aria-pressed");
    if (right.getAttribute("aria-pressed") !== "false") throw new Error("right aria-pressed");
    check(left.title && right.title && left.title !== right.title, "两边开关的 title 应各说各的");
    const leftTitle = left.title;
    window.SideToggle.syncSideToggles(left, right, { sessions: false, queue: true });
    if (left.getAttribute("aria-pressed") !== "false") throw new Error("left aria-pressed 翻转");
    if (right.getAttribute("aria-pressed") !== "true") throw new Error("right aria-pressed 翻转");
    if (left.title === leftTitle) throw new Error("折叠状态翻转后 title 应更新");
    if (left.childElementCount !== 1) throw new Error("重复同步不应重复插图标");
  });

  assert.deepEqual(errors, [], `页面报错: ${errors.join(" | ")}`);
  console.log("has-replacement-browser: ok");
} finally {
  await browser.close();
}
