/**
 * 切会话那几个探针共用的脚手架（`switch-short-tail` / `switch-late-image` / `hydrate-scroll`）。
 *
 * 它们量的都是「真 `ChatView` + `hydratedReset` 在浏览器里逐帧长什么样」，所以前面那截活儿一模一样：
 * 生成一张临时静态页（`entry.ts` + `index.html`）、esbuild 打包 `web/src`、起 Chromium、
 * 每帧拨一下哨兵宽度在它的 `ResizeObserver` 里采样（这个观察者建得比 ChatView 的晚，同一轮通知里
 * 排在它后面，读到的才是绘制前的最终布局 —— 在 rAF 里量会把还没贴底的中间态当成画面）。
 *
 * 修采样时机只该改一处：这三份各抄一遍时，改了一份另两份就悄悄变成不同口径。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const posix = (p) => p.replace(/\\/g, "/");

/** 页面里 import 用的绝对路径（Windows 反斜杠在 import 里要写成 `/`）。 */
export const srcOf = (file) => JSON.stringify(posix(path.join(REPO, "web", "src", file)));

/** 把 `entryTs`（自己 import ChatView / hydratedReset 的 TS 源码）打包进一张静态页，返回 `file://` 地址。 */
export async function buildPage({ name, entryTs, paneStyle = "height: 700px" }) {
  const esbuild = createRequire(path.join(REPO, "web", "package.json"))("esbuild");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  fs.writeFileSync(path.join(tmp, "entry.ts"), entryTs);
  fs.writeFileSync(
    path.join(tmp, "index.html"),
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="out/entry.css"></head>
<body><div id="app"><div class="pane chat-scroll" style="${paneStyle}"></div></div><script src="out/entry.js"></script></body></html>`,
  );
  await esbuild.build({
    entryPoints: [path.join(tmp, "entry.ts")],
    bundle: true,
    outdir: path.join(tmp, "out"),
    loader: { ".woff2": "file", ".woff": "file", ".svg": "file", ".png": "file" },
    logLevel: "error",
  });
  return {
    url: pathToFileURL(path.join(tmp, "index.html")).href,
    cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

/**
 * 逐帧采样：每帧拨一下哨兵的宽度，在它的 `ResizeObserver` 里量一次 `window.__sample()`。
 * 页面要提供 `window.__run()`（把要测的那次切会话跑起来）和 `window.__sample()`（返回这一帧的读数）。
 */
export async function sampleFrames(page, ms, runArgs = []) {
  return page.evaluate(
    async ({ duration, args }) => {
      const out = [];
      let running = true;
      const sentinel = document.createElement("div");
      sentinel.style.cssText = "position:fixed;left:0;top:0;height:1px;width:1px";
      document.body.append(sentinel);
      new ResizeObserver(() => out.push({ t: performance.now(), ...window.__sample() })).observe(sentinel);
      let w = 1;
      const tick = () => {
        w = w === 1 ? 2 : 1;
        sentinel.style.width = w + "px";
        if (running) requestAnimationFrame(tick);
      };
      window.__run(...args);
      requestAnimationFrame(tick);
      await new Promise((r) => setTimeout(r, duration));
      running = false;
      return out;
    },
    { duration: ms, args: runArgs },
  );
}

/**
 * 一整轮探针的外壳：打包 → 起浏览器 → 打开页面 → 跑 `body` → 收尾。
 * `body` 拿到 `page` / `errors` / `check`；页面异常与临时目录都在这里统一核对、清理。
 */
export async function withChatPage({ name, entryTs, paneStyle, viewport, prepare }, body) {
  const built = await buildPage({ name, entryTs, paneStyle });
  let failed = 0;
  const check = (ok, msg) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${msg}`);
    if (!ok) failed++;
  };
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ locale: "zh-CN", viewport: viewport ?? { width: 1200, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    if (prepare) await prepare(page, browser);
    await page.goto(built.url);
    await page.waitForFunction(() => typeof window.__run === "function");
    await body({ page, browser, errors, check });
    check(errors.length === 0, `没有页面异常${errors.length ? "：" + errors[0] : ""}`);
  } finally {
    await browser.close();
    built.cleanup();
  }
  console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
  process.exitCode = failed ? 1 : 0;
}
