/**
 * 守卫：内网通 PR / issue 卡片点开的那扇弹层（`.modal.ghdetail`）能拖、能最大化、能拉大小。
 *
 * 用户 2026-12-08 报的：「内网通里面发送的 pr 卡片的 dialog，不支持大小拖动，和整个 dialog 拖动」。
 * 这扇弹层是 `feat/peer-pr-card`（#962）新加的，当时只拼了遮罩 + 标题栏 + 正文，漏掉了 2026-12-06
 * 给预览弹层接的那套 `modal-move`（后来统一收进 `peer/dialog-shell.ts`）。
 *
 * 缝跟 `modal-move-browser.mjs` 一样：esbuild 把**真** `peer/gh-sheet.ts` 与**真** `peer/peer.css`
 * 打出来，在真 Chromium 里用真鼠标拖 / 真按钮点。GitHub 那两个接口换成立死不回的桩（本用例只看
 * 外壳行为，不看报告内容），所以不碰桥、不依赖 `web/dist`、不联网。
 *
 * Run: node --experimental-strip-types web/tests/peer-gh-sheet-browser.mjs
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { loadPlaywright } from "../../tools/playwright.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

/** `../api.ts` 换成桩：`pullDetail` / `issueDetail` 返回一个永不落地的 Promise，弹层停在「正在读」。 */
const stubApi = {
  name: "stub-api",
  setup(ctx) {
    ctx.onResolve({ filter: /(^|\/)api\.ts$/ }, () => ({ path: "stub-api", namespace: "stub" }));
    ctx.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: [
        "export const githubApi = {",
        "  pullDetail: () => new Promise(() => {}),",
        "  issueDetail: () => new Promise(() => {}),",
        "};",
      ].join("\n"),
      loader: "js",
    }));
  },
};

// 两个模块一起打：`openGhDetail` 是页面真正调的那份，`disposePeerDialogs` 是页面关层时
// （`main.ts` 的 `closeLayer()`）真正调的那份 —— 假宿主也得照这条路走，否则「关掉之后监听
// 有没有摘」这条根本验不到。esbuild 的 iife 只认一个入口，所以用一段虚拟模块一起 re-export。
const bundled = await build({
  stdin: {
    contents: [
      'export * as GhSheet from "../src/peer/gh-sheet.ts";',
      'export * as DialogShell from "../src/peer/dialog-shell.ts";',
    ].join("\n"),
    resolveDir: here("."),
    loader: "js",
  },
  bundle: true,
  format: "iife",
  globalName: "PeerDialogTest",
  platform: "browser",
  write: false,
  logLevel: "silent",
  loader: { ".css": "empty" },
  plugins: [stubApi],
});
const code = bundled.outputFiles[0]?.text ?? "";
assert.ok(code.includes("var PeerDialogTest"), "esbuild 没产出 gh-sheet + dialog-shell 的 bundle");

const cssOut = await build({
  entryPoints: [here("../src/peer/peer.css")],
  bundle: true,
  write: false,
  loader: { ".css": "css" },
  logLevel: "silent",
});
const css = cssOut.outputFiles.map((f) => f.text).join("\n");
assert.ok(css.includes(".modal.ghdetail"), "peer.css 里没有 ghdetail 那组规则");

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};

const VIEW = { width: 1280, height: 800 };

try {
  const context = await browser.newContext({ viewport: VIEW, locale: "zh-CN" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.route("http://gh-sheet.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="layer"></div></body></html>',
    }),
  );
  await page.goto("http://gh-sheet.test/");
  await page.addStyleTag({ content: css });
  await page.addStyleTag({ content: "html, body { margin: 0; }" });
  await page.addScriptTag({ content: code });

  /** 真调用 `openGhDetail`（不是照抄结构）：宿主按 `main.ts` 里那份写。 */
  const mount = async () => {
    await page.evaluate(() => {
      const layer = document.getElementById("layer");
      layer.replaceChildren();
      window.__closed = 0;
      // 照真页面那两条走：`closeLayer()` 先 `disposePeerDialogs()` 再清 `#layer`（D555）。
      const host = {
        layer: () => layer,
        close: () => {
          window.__closed += 1;
          window.PeerDialogTest.DialogShell.disposePeerDialogs();
          layer.replaceChildren();
        },
        toast: () => undefined,
        errorText: (raw) => raw,
      };
      window.PeerDialogTest.GhSheet.openGhDetail(host, "pull", "acme/widgets", 661);
      // `openGhDetail` 自己先 close() 一次（换层前清干净）：计数从这里重新起，才数得清
      // 「点遮罩是不是走了宿主那条 close」。
      window.__closed = 0;
      window.__modal = layer.querySelector(".modal.ghdetail");
      window.__oldHead = window.__modal.querySelector("header");
      window.__oldModal = window.__modal;
    });
    await page.waitForTimeout(80);
  };

  const rect = () =>
    page.evaluate(() => {
      const r = window.__modal.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
    });
  const label = (which) =>
    page.evaluate((w) => {
      const btn = window.__modal.querySelector(w);
      return btn ? (btn.title || btn.getAttribute("aria-label") || "").trim() : null;
    }, which);
  const headPoint = () =>
    page.evaluate(() => {
      const head = window.__modal.querySelector("header");
      const r = head.getBoundingClientRect();
      // 靠左那段，避开右侧按钮。
      return { x: r.x + 40, y: r.y + r.height / 2 };
    });
  /** 拖一件东西：按下 -> 分步挪 -> 松开。 */
  const dragFrom = async (p, dx, dy) => {
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x + dx, p.y + dy, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(30);
  };

  await mount();
  const exists = await page.locator(".modal.ghdetail").count();
  ok(exists === 1, "点卡开出一扇 `.modal.ghdetail`");

  // ---------------------------------------------------------------- ① 顶栏拖动
  const r0 = await rect();
  await dragFrom(await headPoint(), 140, 90);
  const r1 = await rect();
  ok(
    Math.abs(r1.x - (r0.x + 140)) <= 3 && Math.abs(r1.y - (r0.y + 90)) <= 3,
    `顶栏拖动整扇窗（Δ ${Math.round(r1.x - r0.x)},${Math.round(r1.y - r0.y)}）`,
  );

  // ---------------------------------------------------------------- ② 最大化 / 还原
  // `.modal-acts` 里同时装着「关掉」：按 aria-label 认最大化那颗，别只数个数 ——
  // 数个数的话最大化漏挂时这条照样绿，接着一点就点到关闭，整组静默变绿。
  const firstBtn = page.locator(".modal-acts button").first();
  const firstLabel = (await firstBtn.count()) === 1 ? ((await firstBtn.getAttribute("aria-label")) ?? "") : "";
  ok(firstLabel === "最大化", `标题栏有最大化按钮（第一颗=${firstLabel || "没有按钮"}）`);
  if (firstLabel === "最大化") {
    await firstBtn.click();
    await page.waitForTimeout(80);
    const rMax = await rect();
    ok(
      rMax.w >= VIEW.width - 24 && rMax.h >= VIEW.height - 24,
      `最大化铺满视口（${Math.round(rMax.w)}×${Math.round(rMax.h)}）`,
    );
    ok((await label(".modal-acts button")) === "还原", "最大化后按钮换成「还原」");
    await firstBtn.click();
    await page.waitForTimeout(120);
    const rBack = await rect();
    ok(
      Math.abs(rBack.x - r1.x) <= 3 && Math.abs(rBack.y - r1.y) <= 3 && Math.abs(rBack.w - r1.w) <= 3,
      `还原回到最大化前的位置（${Math.round(rBack.x)},${Math.round(rBack.y)} ${Math.round(rBack.w)}×${Math.round(rBack.h)}）`,
    );
  } else {
    // 没有最大化按钮就是这次要守的回归：后两条无从谈起，明确记红（不是「跳过 + 恒真断言」）。
    ok(false, "最大化铺满视口（没有最大化按钮）");
    ok(false, "还原回最大化前的位置（没有最大化按钮）");
  }

  // ---------------------------------------------------------------- ③ 右下角抓手改大小
  const grip = await page.evaluate(() => {
    const g = window.__modal.querySelector(".win-grip");
    if (!g) return null;
    const r = g.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width };
  });
  ok(grip !== null, "右下角有抓手（`.win-grip`）");
  if (grip) {
    const gripPoint = () =>
      page.evaluate(() => {
        const g = window.__modal.querySelector(".win-grip").getBoundingClientRect();
        return { x: g.x + g.width / 2, y: g.y + g.height / 2 };
      });
    // 先拉大：这扇弹层默认高度贴内容（撑不到地板），往小拉会先撞上 240px 的地板。
    await dragFrom(await gripPoint(), 120, 160);
    const rBig = await rect();
    ok(
      rBig.w >= r1.w + 100 && rBig.h >= r1.h + 140,
      `抓手拉大（${Math.round(r1.w)}×${Math.round(r1.h)} → ${Math.round(rBig.w)}×${Math.round(rBig.h)}）`,
    );
    await dragFrom(await gripPoint(), -90, -110);
    const rSmall = await rect();
    // 两个方向都该**精确**跟着鼠标走：地板取「调用方给的值」与「这扇窗开场尺寸」里小的那个，
    // 所以矮弹窗往小缩不会被顶高（这里 rBig 是 311 高，缩 110 还剩 201，没撞地板）。
    ok(
      Math.abs(rSmall.w - (rBig.w - 90)) <= 2 && Math.abs(rSmall.h - (rBig.h - 110)) <= 2,
      `抓手拉小跟手（${Math.round(rBig.w)}×${Math.round(rBig.h)} → ${Math.round(rSmall.w)}×${Math.round(rSmall.h)}）`,
    );
    await dragFrom(await gripPoint(), 900, 900);
    const rCap = await rect();
    // `.modal.ghdetail` 自带 `max-height: 84vh`（800 下就是 672），按「≤ 视口高」断言是恒真的；
    // 宽度也一样：可用区是视口扣掉两边 8px 留白，写成 `<= 1280` 的话漏扣留白照样绿。
    const capInfo = await page.evaluate(() => {
      const m = window.__modal;
      const raw = getComputedStyle(m).maxHeight;
      const max = Number.parseFloat(raw);
      return { inline: Number.parseFloat(m.style.height || "NaN"), max: Number.isFinite(max) ? max : null };
    });
    ok(rCap.w <= VIEW.width - 16 + 1, `宽度不超出可用区（${Math.round(rCap.w)} ≤ ${VIEW.width - 16}）`);
    ok(
      capInfo.max !== null && capInfo.inline <= capInfo.max + 2,
      `高度按样式表上限收（inline=${capInfo.inline} / max=${capInfo.max}）`,
    );
  }

  // ---------------------------------------------------------------- ④ 关闭 + 不留监听
  // 窗被拖到右下、又拉大之后，✕ 已经在视口外（真人也得先挪回来，或按 Esc）—— 点遮罩左上角关它。
  await page.mouse.click(4, 4);
  await page.waitForTimeout(30);
  ok((await page.locator(".modal.ghdetail").count()) === 0, "点遮罩关掉弹层");
  ok((await page.evaluate(() => window.__closed)) === 1, "点遮罩走的是宿主那套 close（计数 = 1）");
  // 摘没摘听不靠「新的一扇还能拖」（旧那扇脱离文档，拖坏了也看不出来）：直接查旧那扇身上
  // 接线留下的痕迹 —— `modal-drag` 类与那只抓手都该没了。
  const ghost = await page.evaluate(() => ({
    dragClass: window.__oldHead.classList.contains("modal-drag"),
    grip: window.__oldModal.querySelector(".win-grip") !== null,
  }));
  ok(!ghost.dragClass && !ghost.grip, `关掉后旧弹层的接线摘干净（modal-drag=${ghost.dragClass} grip=${ghost.grip}）`);
  await mount();
  const r2 = await rect();
  await dragFrom(await headPoint(), 100, 40);
  const r3 = await rect();
  ok(Math.abs(r3.x - (r2.x + 100)) <= 3, "重新打开还是能拖（上一扇的监听没漏）");

  ok(errors.length === 0, `没有页面报错${errors.length ? `：${errors[0]}` : ""}`);
} finally {
  await browser.close();
}

console.log(bad ? `\n${bad} 条失败` : "\n全过");
process.exit(bad ? 1 : 0);
