/**
 * Probe: 切到「正在执行」的会话，第一帧尾部不满一屏时，正文不许先贴在顶上、再整体跳到底部。
 *
 * 用户 2026-12-10「如果是正在执行的会话，还是会抖」。跑着的会话最后几十条多半是工具调用（全折进
 * 「N 个操作」一行，或者只有思考、没有正文的 assistant —— `display: none`），`hydratedReset` 同步画的
 * 那 60 条尾部高度不到一屏：第一帧内容贴在顶上，补页第一块一到，最后几条整体往下跳（真会话
 * fcfd38d6 实测 99–443px，窗口越高越大）。
 *
 * 不起 bridge：真 `ChatView` + `hydratedReset` 打进静态页，造一份「尾部几乎全是隐藏条目」的会话，
 * 在排在 ChatView 之后的 ResizeObserver 里逐个绘制帧采样（量的是画面，不是 rAF 里的中间态）。守：
 *
 *  1. 第一帧有内容时就贴着底（离底 ≤ 1px）；
 *  2. 从第一帧起，最后一条可见消息的 bottom 不动（≤ 2px）。
 *
 * Run: node probes/switch-short-tail.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPlaywright } from "../tools/playwright.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const esbuild = createRequire(path.join(REPO, "web", "package.json"))("esbuild");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "switch-short-tail-"));
const posix = (p) => p.replace(/\\/g, "/");
const src = (f) => JSON.stringify(posix(path.join(REPO, "web", "src", f)));

fs.writeFileSync(
  path.join(tmp, "entry.ts"),
  `import ${src("styles.css")};
import { ChatView } from ${src("chat.ts")};
import { hydratedReset } from ${src("chat-hydrate.ts")};
import type { Item } from ${src("types.ts")};

/** 前 240 条是正常对话；最后 60 条是一轮正在跑的工具链：一个用户输入 + 一串只有思考的 assistant + 一句话。 */
function makeItems(): Item[] {
  const out: Item[] = [];
  for (let i = 0; i < 300; i++) {
    const id = "it-" + i;
    if (i === 240 || (i < 240 && i % 4 === 0)) {
      out.push({ id, kind: "user", text: "第 " + i + " 条：继续。", images: [] } as Item);
    } else if (i < 240 || i === 299) {
      out.push({ id, kind: "assistant", text: "第 " + i + " 条回答。" + "正文会换行，占几行高度。".repeat(4), thinking: "" });
    } else {
      out.push({ id, kind: "assistant", text: "", thinking: "想了一下。" });
    }
  }
  return out;
}

const host = document.querySelector(".pane.chat-scroll") as HTMLElement;
const chat = new ChatView(host);
(window as any).__run = () => hydratedReset(chat, makeItems(), { hasMore: false, total: 300 });
(window as any).__sample = () => {
  const root = document.querySelector(".pane.chat-scroll") as HTMLElement;
  const shown = [...root.querySelectorAll(".msg")].filter((m) => m.getBoundingClientRect().height > 0);
  const last = shown[shown.length - 1] as HTMLElement | undefined;
  return {
    gap: root.scrollHeight - root.clientHeight - root.scrollTop,
    n: shown.length,
    bot: last ? last.getBoundingClientRect().bottom : null,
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
  await page.goto(pathToFileURL(path.join(tmp, "index.html")).href);
  await page.waitForFunction(() => typeof window.__run === "function");

  const frames = await page.evaluate(async () => {
    // 绘制帧采样：每帧拨一下哨兵的宽度，在它的 ResizeObserver 里量（排在 ChatView 的观察者之后）。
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
    await new Promise((r) => setTimeout(r, 2500));
    running = false;
    return out;
  });
  const body = frames.filter((f) => f.n > 0);
  const first = body[0];
  const bots = body.map((f) => f.bot);
  const drift = bots.length ? Math.max(...bots) - Math.min(...bots) : Infinity;
  const end = body.at(-1);

  check(end && end.n > 20, `补页确实补上来了（可见消息 ${first?.n} → ${end?.n}）`);
  check(first && first.gap <= 1, `第一帧就贴着底：离底 ${Math.round(first?.gap ?? -1)}px（<=1）`);
  check(drift <= 2, `最后一条消息从第一帧起不上下跳：bottom 变动 ${Math.round(drift)}px（<=2）`);
  check(errors.length === 0, `没有页面异常${errors.length ? "：" + errors[0] : ""}`);
} finally {
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
process.exitCode = failed ? 1 : 0;
