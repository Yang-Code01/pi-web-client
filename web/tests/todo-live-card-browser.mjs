/**
 * 守卫：一轮里的 todo 折叠卡（`.todo-group`）里**不许**冒出原始工具输出（`.out`）。
 *
 * 用户报的样子（2026-12-04 截图）：卡的主行写着「计划 0/6 · 开始「…」 · 2 次更新」，紧底下却贴着
 * 卡的左边框爬出一行绿色等宽字 `Updated #1 (pending → in_progress)` —— 那是 `todo` 工具的结果原文。
 * 它不是卡自己画的：桥在 `tool_execution_end` 里先发 `item.replace`（折进卡里那一行），再发一帧
 * `tool: "end"`，而 `toolEvent` 的 end 分支是「通用工具卡」的逻辑 —— 找不到 `.out` 就造一个挂到卡上。
 * `.todo-group` 的 padding 是 0（主行缩进由 `.todo-tool` 自己给、折出来的列表是 30px），
 * 于是那行原文 0 缩进、紧贴边框，跟卡里其他内容对不齐。
 *
 * 这条缝：esbuild 把 `chat.ts` 与**真** `styles.css` 打出来，在真 Chromium 里挂一个 `ChatView`，
 * 按桥的真实帧序一条条喂（item.add → tool start → item.replace → tool end，两轮）。
 * 不碰桥，所以帧序、卡片结构、左边距都能量到。断言的期望值来自**外面**（用户看见的是
 * 「卡里多出一段没有内边距的文字」）：卡里每一段内容的文字左沿都不该比主行更靠左。
 *
 * Run: node --experimental-strip-types web/tests/todo-live-card-browser.mjs
 * （找不到 playwright 时按 `tools/playwright.mjs` 的说明装一份，或 PW_PATH 指过去。）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { loadPlaywright } from "../../tools/playwright.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

/**
 * 计划卡主行该缩进多少：**从 `styles.css` 的 `.tool` 规则里解析**（边框 + 左内边距），
 * 也就是「同栏普通工具卡的正文缩进」。手抄一个 13 只会证明代码跟自己一致 —— 规则改了它就假绿。
 * `#341` 的卡自己 `padding: 0`，缩进由 `.todo-tool` 给，所以它必须等于这两个值之和。
 */
const TOOL_INSET = (() => {
  const css = fs.readFileSync(here("../src/styles.css"), "utf8");
  const rule = /\n\.tool \{([^}]*)\}/.exec(css);
  assert.ok(rule, "styles.css 里找不到 `.tool { … }` 这条规则");
  const px = (name) => {
    const decl = new RegExp(`\\b${name}:\\s*([^;]+);`).exec(rule[1]);
    assert.ok(decl, `.tool 规则里没有 ${name}`);
    return decl[1];
  };
  const border = parseFloat(px("border"));
  const pad = px("padding").trim().split(/\s+/);
  const padLeft = parseFloat(
    pad.length === 1 ? pad[0] : pad.length === 2 ? pad[1] : pad.length === 3 ? pad[1] : pad[3],
  );
  assert.ok(Number.isFinite(border) && Number.isFinite(padLeft), ".tool 的 border / padding 解析不出来");
  return border + padLeft;
})();

const SUBJECT = "在 mac-base.css 定义 scroll token 与统一配方（8px 槽 / 4px 视觉 / 三态）";

const js = await build({
  entryPoints: [here("../src/chat.ts")],
  bundle: true,
  write: false,
  // 这个入口里 `github-cards.ts` 直接 import 了一份 css（vite 那边接管）；esbuild 要一个 outdir 才肯
  // 把那份 css 收进产出，`write: false` 保证什么都不落盘。
  outdir: here("../.esbuild-scratch"),
  format: "iife",
  globalName: "PiChat",
  platform: "browser",
  target: "es2022",
  logLevel: "silent",
});
const css = await build({
  entryPoints: [here("../src/styles.css")],
  bundle: true,
  write: false,
  loader: { ".css": "css" },
  logLevel: "silent",
});

const page_html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<style>${css.outputFiles[0].text}</style>
</head><body>
<div class="chat-pane"><div class="chat" id="root"></div></div>
<script>${js.outputFiles[0].text}</script>
<script>
  // 桥的一轮 todo 调用：先 item.add（工具条目），再 tool start，结束时 item.replace 之后才是 tool end。
  const todoItem = (callId, status, result) => ({
    id: "live-tool:" + callId,
    ts: new Date().toISOString(),
    kind: "tool",
    toolCallId: callId,
    name: "todo",
    args: { action: "update", id: 1, status: status === "ok" ? "completed" : "in_progress", subject: ${JSON.stringify("__SUBJECT__")} },
    status,
    ...(result ? { result } : {}),
  });
  window.mount = () => {
    const root = document.getElementById("root");
    const view = new PiChat.ChatView(root);
    // app 起手就是一次 reset（它把 moreRow / jump 两件挂到 scroller 上）；不调的话 push 找不到锚点。
    view.reset([]);
    const call = (callId, args, result, isError) => {
      view.add(todoItem(callId, "running"));
      view.toolEvent("start", { toolCallId: callId, name: "todo", args, summary: "todo" });
      // 桥对每个工具都发 tool_execution_update；todo 没有流式片段，但这条分支照样走到。
      view.toolEvent("update", { toolCallId: callId, name: "todo", partial: result });
      view.replace("live-tool:" + callId, todoItem(callId, "ok", result));
      view.toolEvent("end", {
        toolCallId: callId,
        name: "todo",
        result,
        durationMs: 4,
        isError: Boolean(isError),
      });
    };
    call("c1", { action: "update", id: 1, status: "in_progress", subject: ${JSON.stringify("__SUBJECT__")} },
      "Updated #1 (pending → in_progress)");
    call("c2", { action: "update", id: 1, status: "completed", subject: ${JSON.stringify("__SUBJECT__")} },
      "Updated #1 (in_progress → completed)");
    window.failOnce = () =>
      call("c3", { action: "update", id: 9, status: "completed", subject: "没有这一条" }, "No task #9", true);
    // 反向对照：普通工具卡照旧要有 .out（这次改动动的就是那条共用路径，别把它一起关了）。
    view.toolEvent("start", { toolCallId: "b1", name: "bash", args: { command: "echo a" } });
    view.toolEvent("update", { toolCallId: "b1", name: "bash", partial: "a\\n" });
    view.toolEvent("end", { toolCallId: "b1", name: "bash", result: "a\\nb\\n", durationMs: 2 });
    return root.textContent;
  };
  window.plainOut = () =>
    Array.from(document.querySelectorAll(".tool .out"))
      .filter((n) => !n.closest(".todo-group"))
      .map((n) => n.textContent);
  window.measure = () => {
    const cards = Array.from(document.querySelectorAll(".todo-group"));
    // 卡自己 padding 是 0：卡里每一段可见文字的左沿由各自的容器给。「太靠左」= 有人 0 缩进。
    const inkLeft = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return Math.round(range.getBoundingClientRect().left);
    };
    return cards.map((card) => {
      const box = card.getBoundingClientRect();
      const rel = (n) => ({ cls: String(n.className), ink: inkLeft(n) - Math.round(box.left) });
      const shown = [card.querySelector(".todo-tool"), card.querySelector(".todo-updates")]
        .filter((n) => n && !n.hidden)
        .map(rel);
      const outs = Array.from(card.querySelectorAll(".out")).map((n) => ({
        ...rel(n),
        text: (n.textContent || "").slice(0, 40),
      }));
      return { shown, outs, text: (card.textContent || "").slice(0, 60) };
    });
  };
  window.expandAll = () => {
    document.querySelectorAll(".todo-toggle").forEach((t) => {
      if (!t.hidden) t.click();
    });
  };
</script>
</body></html>`.replaceAll("__SUBJECT__", SUBJECT);

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 900, height: 700 } });
  const page = await ctx.newPage();
  await page.setContent(page_html, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => window.mount());
  await page.waitForTimeout(120);
  const cards = await page.evaluate(() => window.measure());
  const plain = await page.evaluate(() => window.plainOut());
  console.log("measure:", JSON.stringify(cards), "plain:", JSON.stringify(plain));

  // 普通工具卡的原文块照旧（`liveOut` 被两条路共用，别把别的卡一起静音了）。
  assert.deepEqual(plain, ["a\nb\n"], "普通工具卡的 `.out` 没写出来（改动波及了非 todo 卡）");

  assert.equal(cards.length, 1, `一轮里的两次 todo 调用应该折成一张卡，实际画了 ${cards.length} 张`);
  const [{ shown, outs }] = cards;

  // 症状 1：卡里多出原始输出块（用户截图里那行绿色 `Updated #1 (…)`）。
  assert.equal(outs.length, 0, `todo 卡里多出了原始工具输出：${JSON.stringify(outs.map((o) => o.text))}`);

  // 症状 2：卡里有内容比主行更贴左边 —— 就是用户说的「字体内容太靠左侧」。
  const base = shown.find((p) => p.cls.includes("todo-tool"))?.ink;
  assert.equal(typeof base, "number", "找不到 todo 卡的主行（`.todo-tool`）");
  const tooLeft = [...shown, ...outs].filter((p) => p.ink < base - 2);
  assert.deepEqual(tooLeft, [], `卡片里有内容比主行更贴左边（主行 ${base}px）：${JSON.stringify(tooLeft)}`);

  // 症状 2 的另一半：主行自己要和同一栏的普通工具卡对齐（`#341` 的卡 padding 是 0，缩进全靠 `.todo-tool`）。
  assert.equal(base, TOOL_INSET, `计划卡主行的缩进 ${base}px，普通工具卡是 ${TOOL_INSET}px（边框 + 左内边距）`);

  // 失败的那一轮：原文要留下（那是它为什么错的证据），而且同样不许贴左边框。
  await page.evaluate(() => window.failOnce());
  await page.waitForTimeout(80);
  const [failed] = await page.evaluate(() => window.measure());
  console.log("failed:", JSON.stringify(failed));
  assert.equal(failed.outs.length, 1, `失败的 todo 应该留一条原文，实际 ${failed.outs.length} 条`);
  assert.match(failed.outs[0].text, /No task #9/, "失败的原文内容不对");
  const failedTooLeft = [...failed.shown, ...failed.outs].filter((p) => p.ink < base - 2);
  assert.deepEqual(failedTooLeft, [], `失败的原文贴到了左边框（主行 ${base}px）：${JSON.stringify(failedTooLeft)}`);

  // 展开那一轮的更新列表，同样不该有东西比主行更贴左。
  await page.evaluate(() => window.expandAll());
  await page.waitForTimeout(60);
  const [opened] = await page.evaluate(() => window.measure());
  const rowLeft = [...opened.shown, ...opened.outs].filter((p) => p.ink < base - 2);
  assert.deepEqual(rowLeft, [], `展开后的更新列表比主行更贴左边：${JSON.stringify(rowLeft)}`);
} finally {
  await browser.close();
}
console.log("ok");
