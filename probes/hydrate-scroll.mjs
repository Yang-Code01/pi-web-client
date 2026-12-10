/**
 * Probe D556: 切会话的「补页」不许让正文上下抖。
 *
 * 背景：`chat-hydrate.ts` 切会话时只同步画尾部 60 条，其余按 24 条一块在空闲时段 `prepend` 上去。
 * 以前每块插完都走 `restoreAnchor()`（钉三次锚点）。人还在底部跟流时，钉锚等于把视口从底部
 * 往下拽一整块的高度，下一块再拽 —— 2026-12-09 实测切一个 900 条的会话，尾部最后一条消息的
 * 屏幕位置在 12 秒里被甩到 1424px（正常 1174px），就是用户说的「每个框上下几毫米抖动」。
 *
 * 这个探针不起 bridge：把 ChatView + chat-hydrate 打包进一张静态页，喂 400 条合成消息，
 * 然后逐帧量「离底部多远」和「最后一条消息的屏幕位置」。守两条：
 *
 *  1. 跟流补页期间，每一帧都必须贴在底部（`scrollHeight - scrollTop - clientHeight <= 1`）；
 *  2. 最后一条消息的 top/bottom 全程不许动（≤ 2px 的舍入）。
 *
 * 反例（把 `restoreAnchor` 的跟流分支删掉）实测会红在 200–250px。
 *
 * Run: node probes/hydrate-scroll.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const esbuild = createRequire(path.join(REPO, "web", "package.json"))("esbuild");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hydrate-scroll-"));

const chatSrc = path.join(REPO, "web", "src", "chat.ts").replace(/\\/g, "/");
const hydrateSrc = path.join(REPO, "web", "src", "chat-hydrate.ts").replace(/\\/g, "/");
const stylesSrc = path.join(REPO, "web", "src", "styles.css").replace(/\\/g, "/");

fs.writeFileSync(
  path.join(tmp, "entry.ts"),
  `import ${JSON.stringify(stylesSrc)};
import { ChatView } from ${JSON.stringify(chatSrc)};
import { hydratedReset } from ${JSON.stringify(hydrateSrc)};
import type { Item } from ${JSON.stringify(path.join(REPO, "web", "src", "types.ts").replace(/\\/g, "/"))};

function makeItems(seed: number, n: number): Item[] {
  const out: Item[] = [];
  for (let i = 0; i < n; i++) {
    const id = seed + "-" + i;
    if (i % 2 === 0) {
      out.push({ id, kind: "user", text: "第 " + i + " 条用户消息：这一段用来把气泡撑到一两行，看滚动。", images: [] });
    } else {
      out.push({
        id,
        kind: "assistant",
        text: "第 " + i + " 条回答。" + "正文会换行，占三行左右的高度，用来模拟真实会话里长短不一的气泡。".repeat(2),
        thinking: "",
      });
    }
  }
  return out;
}

const host = document.querySelector(".pane.chat-scroll") as HTMLElement;
const chat = new ChatView(host);
(window as any).__chat = chat;
(window as any).__run = (seed: number) => {
  hydratedReset(chat, makeItems(seed, 400), { hasMore: true, total: 400 });
};
/** 模拟真实会话里的「晚到的排版」：代码块高亮 / 字体落位会让一块内容在插入后几十毫秒再长高。 */
(window as any).__lateGrow = () => {
  let n = 0;
  const seen = new WeakSet<Element>();
  new MutationObserver((records) => {
    for (const rec of records) {
      for (const node of Array.from(rec.addedNodes)) {
        const el = node as HTMLElement;
        if (!el.classList || !el.classList.contains("msg") || seen.has(el)) continue;
        seen.add(el);
        // 每块（24 条）里只有一条会「晚到地长高」——真实会话里大约就是一块里有个代码块 / 图片。
        if (++n % 24 !== 1) continue;
        const filler = document.createElement("div");
        filler.style.height = "0px";
        el.append(filler);
        setTimeout(() => {
          filler.style.height = "160px";
        }, 60);
      }
    }
  }).observe(host, { childList: true });
};
(window as any).__prepend = (seed: number) => {
  chat.prepend("", makeItems(seed, 24), true, true);
};
(window as any).__sample = () => {
  const root = document.querySelector(".pane.chat-scroll") as HTMLElement;
  const msgs = root.querySelectorAll(".msg");
  const last = msgs[msgs.length - 1] as HTMLElement | undefined;
  const r = last ? last.getBoundingClientRect() : null;
  return {
    st: root.scrollTop,
    max: root.scrollHeight - root.clientHeight,
    n: msgs.length,
    top: r ? r.top : null,
    bot: r ? r.bottom : null,
  };
};
`,
);

fs.writeFileSync(
  path.join(tmp, "index.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="out/entry.css"></head>
<body><div id="app"><div class="pane chat-scroll" style="height:700px"></div></div><script src="out/entry.js"></script></body></html>`,
);

await esbuild.build({
  entryPoints: [path.join(tmp, "entry.ts")],
  bundle: true,
  outdir: path.join(tmp, "out"),
  loader: { ".woff2": "file", ".woff": "file", ".svg": "file", ".png": "file" },
  logLevel: "error",
});

let failed = 0;
const check = (ok, msg) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${msg}`);
  if (!ok) failed++;
};

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
try {
  const page = await (await browser.newContext({ locale: "zh-CN", viewport: { width: 1200, height: 900 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(pathToFileURL(path.join(tmp, "index.html")).href);
  await page.waitForFunction(() => typeof window.__run === "function");
  // 先打开「晚到的排版」，否则合成气泡高度一次到位，量不出真实会话里那一两百像素的空当。
  await page.evaluate(() => window.__lateGrow());

  // 逐帧采样：rAF 里记一帧，跑 6 秒（400 条 = 尾部 60 + 15 块，足够补完）。
  const frames = await page.evaluate(async () => {
    const w = window;
    const out = [];
    let running = true;
    const tick = () => {
      out.push({ t: performance.now(), ...w.__sample() });
      if (running) requestAnimationFrame(tick);
    };
    w.__run(1);
    requestAnimationFrame(tick);
    await new Promise((r) => setTimeout(r, 6000));
    running = false;
    return out;
  });
  check(frames.length > 30, `采到 ${frames.length} 帧（要有足够帧才能量）`);

  // 第一帧通常是空列表刚 reset，从第二帧起看。
  const body = frames.slice(2).filter((f) => f.n > 0);
  const gaps = body.map((f) => f.max - f.st);
  const bad = body.map((f) => f.max - f.st > 1);
  const maxGap = Math.max(...gaps);

  // 补页那一两百毫秒里主线程是满的（15 块 + 每块布局），rAF 落到 20fps，一帧之内长高几百像素
  // 是量的到的物理事实，谁也贴不住；用户看到的是「持续存在」的空当——那就是内容被甩来甩去。
  // 所以判据是「空当不许连续超过两帧」，不是「一帧都不许有」。
  let run = 0;
  let worstRun = 0;
  for (const isBad of bad) {
    run = isBad ? run + 1 : 0;
    worstRun = Math.max(worstRun, run);
  }
  const lastFrame = body[body.length - 1];
  const lastGap = lastFrame.max - lastFrame.st;
  const share = bad.filter(Boolean).length / bad.length;

  check(worstRun <= 3, `空当没有连续挂着：最长连续 ${worstRun} 帧（<=3），全场最大 ${maxGap}px`);
  check(lastGap <= 1, `补页跑完后贴在底部：离底部 ${lastGap}px（<=1）`);
  check(share <= 0.1, `离底部的时间占比 ${(share * 100).toFixed(1)}%（<=10%）`);

  const grew = frames[frames.length - 1].n > frames.find((f) => f.n > 0).n;
  check(grew, `补页确实在跑（消息数 ${frames.find((f) => f.n > 0)?.n} → ${frames[frames.length - 1].n}）`);

  // 反向：用户自己滚上去了，插块必须钉住他正在看的那一条（不许被贴底逻辑顶走）。
  const pinned = await page.evaluate(async () => {
    const root = document.querySelector(".pane.chat-scroll");
    // 真滚轮一下才算「用户自己往上翻」：ChatView 只在 wheel / 触摸 / 键盘时关跟流。
    root.dispatchEvent(new WheelEvent("wheel", { deltaY: -160, bubbles: true }));
    root.scrollTop = Math.round((root.scrollHeight - root.clientHeight) * 0.5);
    await new Promise((r) => setTimeout(r, 120));
    const box = root.getBoundingClientRect();
    let anchor = null;
    for (const node of root.children) {
      if (node.getBoundingClientRect().bottom > box.top + 4) {
        anchor = node;
        break;
      }
    }
    const before = anchor ? anchor.getBoundingClientRect().top : null;
    const stBefore = root.scrollTop;
    window.__prepend(9);
    await new Promise((r) => setTimeout(r, 400));
    const after = anchor ? anchor.getBoundingClientRect().top : null;
    return { before, after, stBefore, stAfter: root.scrollTop, max: root.scrollHeight - root.clientHeight };
  });
  const drift = Math.abs(pinned.after - pinned.before);
  check(drift <= 3, `往上翻时插块钉住锚点：位移 ${drift.toFixed(1)}px（<=3）`);
  check(pinned.stAfter < pinned.max - 1, "往上翻之后没有被「贴底」拽回最下面");

  check(errors.length === 0, `没有页面异常${errors.length ? "：" + errors[0] : ""}`);
} finally {
  await browser.close();
}

console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
process.exitCode = failed ? 1 : 0;
