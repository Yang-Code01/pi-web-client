/**
 * 用例库结果按钮（D584）：标题行那颗与「最近结果」里的是同一颗按钮，长备注压不扁它。
 *
 * 不起 bridge、不碰 7864：`_chat-page` 把 `web/src` 用 esbuild 打进一张静态页，这里直接挂
 * `viewerRuns()` 与 `lastResultButton()`。断言：
 *   - 240px 窄栏 + 300 字备注下，每颗按钮仍是横排（宽 > 高 × 1.6、高 ≤ 30、白空间 nowrap、flex none）
 *   - 6px 方角、1px 描边、控件阴影
 *   - 点履历里那颗、点标题行那颗，回调拿到的分别是那一条
 *   - title 带完整时间；`at` 为 0 时 title 不以「 · 」开头
 *
 *   node probes/e2e-result-buttons.mjs
 */
import { buildPage, srcOf } from "./_chat-page.mjs";
import { loadPlaywright } from "../tools/playwright.mjs";

const fails = [];
const check = (name, ok, extra = "") => {
  if (!ok) fails.push(name);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
};

const entryTs = `
import ${srcOf("theme-tokens.css")};
import ${srcOf("mac-base.css")};
import ${srcOf("e2e/e2e.css")};
import { viewerRuns, lastResultButton } from ${srcOf("e2e/runs.ts")};

document.documentElement.dataset.theme = "mac-light";
const NOTE = "人工逐步跑 14/14：面板出现→docs 目录联动→命名→新建后面板关闭/输入框可用→".repeat(6);
const runs = [
  { at: 1797175416506, result: "pass", note: NOTE },
  { at: 1797174713127, result: "pass", note: "2026-12-13 录制：8/8 断言通过" },
  { at: 1797174000000, result: "fail", note: "第 6 步 [新建后目录联动] 等不到 docs 节点" },
  { at: 1797173000000, result: "blocked", note: "这台机器上缺少 ffmpeg" },
  { at: 0, result: "pass", note: "没有时间戳的老记录" },
];
const host = document.querySelector(".pane");
host.style.cssText = "width: 240px; padding: 8px";
window.__hits = [];
const head = lastResultButton(runs[0], (r) => window.__hits.push("head:" + r.note));
const headRow = document.createElement("div");
headRow.className = "e2e-pane-h";
headRow.append(head);
host.replaceChildren(headRow, viewerRuns({ runs, inspect: (r) => window.__hits.push(r.note) }));
`;

const page0 = await buildPage({ name: "e2e-result-buttons", entryTs });
const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 }, locale: "zh-CN" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(page0.url);
  await page.waitForFunction(() => Array.isArray(window.__hits), null, { timeout: 20000 });

  const badges = page.locator(".e2e-run .e2e-badge");
  const n = await badges.count();
  check("履历画了 5 行", n === 5, `${n} 行`);

  for (let i = 0; i < n; i += 1) {
    const b = badges.nth(i);
    const m = await b.evaluate((node) => {
      const r = node.getBoundingClientRect();
      const s = getComputedStyle(node);
      return {
        w: r.width,
        h: r.height,
        tag: node.tagName,
        ws: s.whiteSpace,
        flex: s.flexGrow + " " + s.flexShrink + " " + s.flexBasis,
        radius: s.borderTopLeftRadius,
        border: s.borderTopWidth,
        shadow: s.boxShadow,
      };
    });
    const withTime = i !== 4;
    check(
      withTime ? `第 ${i + 1} 颗是横排按钮` : "没有时间戳时按钮只写结果",
      m.tag === "BUTTON" && m.w > m.h * 1.5 && (withTime ? m.w > 80 : m.w < 60) && m.h <= 30,
      `${Math.round(m.w)}×${Math.round(m.h)}`,
    );
    check(`第 ${i + 1} 颗不参与压缩（nowrap + flex none）`, m.ws === "nowrap" && m.flex === "0 0 auto", m.flex);
    if (i === 0) {
      check("6px 方角 + 1px 描边 + 控件阴影", m.radius === "6px" && m.border === "1px", `${m.radius} / ${m.border}`);
      check("有控件阴影", m.shadow !== "none", m.shadow);
    }
  }

  const head = page.locator(".e2e-pane-h .e2e-badge").first();
  check(
    "标题行那颗也是按钮",
    (await page
      .locator(".e2e-badge")
      .first()
      .evaluate((node) => node.tagName)) === "BUTTON",
  );
  const headTitle = await head.getAttribute("title");
  check("标题行 title 带完整时间", /\d{4}\/\d{1,2}\/\d{1,2} \d{2}:\d{2}/.test(headTitle ?? ""), headTitle ?? "");

  const titles = await badges.evaluateAll((nodes) => nodes.map((node) => node.title));
  check("履历 title 带完整时间", /\d{4}\/\d{1,2}\/\d{1,2} \d{2}:\d{2} · /.test(titles[0] ?? ""), titles[0] ?? "");
  check("没有时间戳时 title 不以「 · 」开头", !(titles[4] ?? "").startsWith(" · "), titles[4] ?? "");

  await badges.nth(2).click();
  await head.click();
  const hits = await page.evaluate(() => window.__hits);
  check("点履历那颗，回调是那一条", (hits[0] ?? "").includes("第 6 步"), hits[0] ?? "(空)");
  check(
    "点标题行那颗，回调是最近一次",
    (hits[1] ?? "").startsWith("head:人工逐步跑 14/14"),
    String(hits[1] ?? "").slice(0, 24),
  );
  check("没有 JS 报错", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
  page0.cleanup();
}
if (fails.length) {
  console.log(`\n${fails.length} 项不通过`);
  process.exit(1);
}
console.log("\n全部通过");
