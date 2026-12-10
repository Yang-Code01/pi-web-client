/**
 * Probe: 切到一个带图片的会话时，图片晚到不许把正文甩下去再弹回来。
 *
 * 用户 2026-12-10：「切换会话的时候，会话记录里面的内容会上下抖动」。D556 已经管住了补页那一路，
 * 在真会话上逐帧量出来的是另一路：用户气泡里的缩略图是 `loading="lazy"`、没有预留尺寸，切过去
 * 跟流贴底之后图片才到（几百毫秒），`img` 从 0 长到 125–164px，最后一条消息的屏幕位置往下跳一截，
 * 跟着气泡的折叠判定又长 29px；过一两帧（或者干脆不）才被贴回底部 —— 「下 → 下 → 上」。
 *
 * 这里不起 bridge：把真 `ChatView` + `hydratedReset` 打进静态页，图片走 Playwright 的路由、
 * 故意晚 600ms 才给，逐帧量「离底部多远」和最后一条消息的 bottom。守两条：
 *
 *  1. 首次贴底之后，每一帧都贴在底部（离底 ≤ 1px）；
 *  2. 最后一条消息的 bottom 全程不动（≤ 2px）。
 *
 * Run: node probes/switch-late-image.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const esbuild = createRequire(path.join(REPO, "web", "package.json"))("esbuild");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "switch-late-image-"));
const posix = (p) => p.replace(/\\/g, "/");
const src = (f) => JSON.stringify(posix(path.join(REPO, "web", "src", f)));

fs.writeFileSync(
  path.join(tmp, "entry.ts"),
  `import ${src("styles.css")};
import { ChatView } from ${src("chat.ts")};
import { hydratedReset } from ${src("chat-hydrate.ts")};
import type { Item } from ${src("types.ts")};

function makeItems(n: number): Item[] {
  const out: Item[] = [];
  for (let i = 0; i < n; i++) {
    const id = "it-" + i;
    if (i % 2 === 0) {
      // 倒数第二条是带图的用户消息（真会话里就是「如图，…」那一条）
      const images = i === n - 2 ? [{ mimeType: "image/png" }] : [];
      out.push({ id, kind: "user", text: "第 " + i + " 条用户消息：如图，这里出错了。", images } as Item);
    } else {
      out.push({ id, kind: "assistant", text: "第 " + i + " 条回答。" + "正文会换行，占几行高度。".repeat(4), thinking: "" });
    }
  }
  return out;
}

const host = document.querySelector(".pane.chat-scroll") as HTMLElement;
const chat = new ChatView(host);
chat.setImageSource((itemId, index) => "http://img.test/" + itemId + "/" + index + ".png");
(window as any).__run = () => hydratedReset(chat, makeItems(30), { hasMore: false, total: 30 });
(window as any).__sample = () => {
  const root = document.querySelector(".pane.chat-scroll") as HTMLElement;
  const msgs = root.querySelectorAll(".msg");
  const last = msgs[msgs.length - 1] as HTMLElement | undefined;
  const img = root.querySelector(".msg-image img") as HTMLImageElement | null;
  return {
    gap: root.scrollHeight - root.clientHeight - root.scrollTop,
    n: msgs.length,
    bot: last ? last.getBoundingClientRect().bottom : null,
    img: img ? img.getBoundingClientRect().height : -1,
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

// 一张 300×240 的 PNG（真截图的比例），晚 600ms 才给。
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
let failed = 0;
const check = (ok, msg) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${msg}`);
  if (!ok) failed++;
};
try {
  const page = await (await browser.newContext({ locale: "zh-CN", viewport: { width: 1200, height: 900 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const png = await (async () => {
    const p = await browser.newPage();
    await p.setContent(`<canvas id=c width=300 height=240></canvas>`);
    const b64 = await p.evaluate(() => {
      const c = document.getElementById("c");
      const g = c.getContext("2d");
      g.fillStyle = "#3a7";
      g.fillRect(0, 0, 300, 240);
      return c.toDataURL("image/png").split(",")[1];
    });
    await p.close();
    return Buffer.from(b64, "base64");
  })();
  let served = 0;
  await page.route("http://img.test/**", async (route) => {
    await new Promise((r) => setTimeout(r, 600));
    served++;
    await route.fulfill({ status: 200, contentType: "image/png", body: png });
  });
  await page.goto(pathToFileURL(path.join(tmp, "index.html")).href);
  await page.waitForFunction(() => typeof window.__run === "function");

  const frames = await page.evaluate(async () => {
    // 量的是「这一帧画出来的样子」：rAF 跑在布局与 ResizeObserver 之前，在那里读布局会把还没被贴底的
    // 中间态当成画面。所以每帧拨一下一个哨兵的宽度，在它的 ResizeObserver 回调里采样 —— 这个观察者建得
    // 比 ChatView 的晚，同一轮通知里排在它后面，读到的就是绘制前的最终布局。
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
    window.__run();
    requestAnimationFrame(tick);
    await new Promise((r) => setTimeout(r, 2000));
    running = false;
    return out;
  });
  const body = frames.filter((f) => f.n > 0);
  const first = body.findIndex((f) => f.gap <= 1);
  const settled = first < 0 ? [] : body.slice(first);
  const worstGap = Math.max(0, ...settled.map((f) => f.gap));
  const bots = settled.map((f) => f.bot);
  const drift = bots.length ? Math.max(...bots) - Math.min(...bots) : Infinity;
  const loaded = body.at(-1)?.img ?? -1;

  check(served >= 1 && loaded > 50, `图片确实晚到并撑开了（served=${served}，高 ${Math.round(loaded)}px）`);
  check(first >= 0, "切过去之后贴到了底部");
  check(worstGap <= 1, `贴底之后每一帧都在底部：最大离底 ${Math.round(worstGap)}px（<=1）`);
  check(drift <= 2, `最后一条消息不上下跳：bottom 变动 ${Math.round(drift)}px（<=2）`);
  check(errors.length === 0, `没有页面异常${errors.length ? "：" + errors[0] : ""}`);
} finally {
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
process.exitCode = failed ? 1 : 0;
