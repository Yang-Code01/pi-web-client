/**
 * 守卫：内网通预览弹窗能拖、能最大化（用户 2026-12-06：「预览文件的 dialog 无法最大化，也无法拖动」）。
 *
 * 同一套「真浏览器 + 真样式表」的缝（学 `dialog-geom-browser.mjs`）：
 * esbuild 把 `peer/modal-move.ts` 与**真** `peer/peer.css` 打出来，在真 Chromium 里挂一个
 * `.modal.preview`，用真鼠标拖、真按钮点。不碰桥、不依赖 `web/dist`。
 *
 * 期望值全部来自外面（鼠标挪了多少、视口多宽），不照抄模块里的夹边常量以外的算法：
 * 夹边只断言「整扇窗在视口内」，不按 8px 写死。
 *
 * Run: node --experimental-strip-types web/tests/modal-move-browser.mjs
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { loadPlaywright } from "../../tools/playwright.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

const bundled = await build({
  entryPoints: [here("../src/peer/modal-move.ts")],
  bundle: true,
  format: "iife",
  globalName: "ModalMove",
  platform: "browser",
  write: false,
  logLevel: "silent",
  loader: { ".css": "empty" },
});
const code = bundled.outputFiles[0]?.text ?? "";
assert.ok(code.includes("var ModalMove"), "esbuild 没产出 modal-move 的 bundle");

const cssOut = await build({
  entryPoints: [here("../src/peer/peer.css")],
  bundle: true,
  write: false,
  loader: { ".css": "css" },
  logLevel: "silent",
});
const css = cssOut.outputFiles.map((f) => f.text).join("\n");
assert.ok(css.includes(".modal.preview.max"), "peer.css 里没有最大化那组规则");

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();

let bad = 0;
const ok = (cond, what) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) bad += 1;
};

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.route("http://modal-move.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="host"></div></body></html>',
    }),
  );
  await page.goto("http://modal-move.test/");
  await page.addStyleTag({ content: css });
  await page.addStyleTag({ content: "html, body { margin: 0; }" });
  await page.addScriptTag({ content: code });

  /** 挂一扇预览弹窗：结构照 `showPreview()`（标题 + 右上两个按钮 + meta + body）。 */
  const mount = async (opts = {}) => {
    await page.evaluate((o) => {
      document.getElementById("host").replaceChildren();
      const modal = document.createElement("div");
      modal.className = `modal ${o.cls ?? "preview"}`;
      const head = document.createElement("header");
      const name = document.createElement("strong");
      name.className = "nm";
      name.textContent = "会议纪要.txt";
      const acts = document.createElement("div");
      acts.className = "modal-acts";
      const maxBtn = document.createElement("button");
      maxBtn.type = "button";
      maxBtn.className = "icon-btn max-btn";
      maxBtn.textContent = "max";
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "icon-btn close-btn";
      closeBtn.textContent = "x";
      acts.append(maxBtn, closeBtn);
      head.append(name, acts);
      const meta = document.createElement("div");
      meta.className = "meta";
      meta.textContent = "1.2 KB · 文本";
      const body = document.createElement("div");
      body.className = "body";
      body.append(document.createElement("pre"));
      modal.append(head, meta, body);
      document.getElementById("host").append(modal);
      window.__move = window.ModalMove.makeModalMovable(modal, head, {
        maxButton: maxBtn,
        resizable: o.resizable === true,
      });
      // 真页面里是 `iconBtn("maximize", …, () => move.toggleMax())` 接上的；假窗照抄。
      maxBtn.addEventListener("click", () => window.__move?.toggleMax());
      window.__modal = modal;
      window.__head = head;
      window.__maxBtn = maxBtn;
      return true;
    }, opts);
    await page.waitForTimeout(30);
  };

  const rect = () =>
    page.evaluate(() => {
      const r = window.__modal.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
    });
  const isMax = () => page.evaluate(() => window.__modal.classList.contains("max"));
  const headPoint = async () => {
    const box = await page.evaluate(() => {
      const r = window.__head.getBoundingClientRect();
      // 靠左那段，避开右侧按钮。
      return { x: r.x + 40, y: r.y + r.height / 2 };
    });
    return box;
  };
  const drag = async (dx, dy) => {
    const p = await headPoint();
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x + dx, p.y + dy, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(30);
  };

  // ---------------------------------------------------------------- ① 初始居中
  await mount();
  let r0 = await rect();
  ok(Math.abs(r0.x + r0.w / 2 - 640) <= 1, `初始水平居中（中心 ${r0.x + r0.w / 2}）`);
  ok(Math.abs(r0.y + r0.h / 2 - 400) <= 1, `初始垂直居中（中心 ${r0.y + r0.h / 2}）`);

  // ---------------------------------------------------------------- ② 拖顶栏挪位置
  await drag(120, 80);
  let r1 = await rect();
  ok(Math.abs(r1.x - r0.x - 120) <= 1 && Math.abs(r1.y - r0.y - 80) <= 1, `拖 +120/+80 跟着走（${r1.x},${r1.y}）`);
  ok(r1.w === r0.w && r1.h === r0.h, `拖动不改尺寸（${r1.w}×${r1.h}）`);

  // ---------------------------------------------------------------- ③ 按在按钮上不是拖窗
  const beforeBtn = await rect();
  const btn = await page.evaluate(() => {
    const b = window.__maxBtn.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  });
  await page.mouse.move(btn.x, btn.y);
  await page.mouse.down();
  await page.mouse.move(btn.x + 90, btn.y + 60, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(40);
  const afterBtn = await rect();
  ok(
    afterBtn.x === beforeBtn.x && afterBtn.y === beforeBtn.y,
    `按在最大化按钮上拖动不挪窗（${afterBtn.x},${afterBtn.y}）`,
  );

  // ---------------------------------------------------------------- ④ 拖出屏幕会被夹回来
  await drag(-4000, -4000);
  const clamped = await rect();
  ok(clamped.x >= 0 && clamped.y >= 0, `拖出左上会被夹回可视区（${clamped.x},${clamped.y}）`);
  await drag(4000, 4000);
  const clamped2 = await rect();
  ok(
    clamped2.right <= 1280 && clamped2.bottom <= 800,
    `拖出右下会被夹回可视区（右下 ${clamped2.right},${clamped2.bottom}）`,
  );

  // ---------------------------------------------------------------- ⑤ 最大化铺满、按钮换成「还原」
  const preMax = await rect();
  await page.evaluate(() => window.__maxBtn.click());
  await page.waitForTimeout(60);
  ok(await isMax(), "点最大化后带上 .max");
  const maxed = await rect();
  ok(maxed.w > 1200, `最大化后铺满宽度（${maxed.w}，原 ${preMax.w}）`);
  ok(maxed.x <= 12 && maxed.y <= 12, `最大化后贴住左上（${maxed.x},${maxed.y}）`);
  ok(maxed.right >= 1268 && maxed.bottom >= 788, `最大化后贴住右下（${maxed.right},${maxed.bottom}）`);
  const btnState = await page.evaluate(() => ({
    title: window.__maxBtn.title,
    paths: window.__maxBtn.querySelectorAll("path").length,
  }));
  ok(btnState.title === "还原", `最大化后按钮叫「还原」（${btnState.title}）`);
  ok(btnState.paths > 0, `最大化后按钮换了图标（${btnState.paths} 条 path）`);

  // 最大化期间拖顶栏不生效（窗已经铺满，拖了只会跟边缘打架）。
  await drag(-150, -120);
  const stillMax = await rect();
  ok(stillMax.x === maxed.x && stillMax.y === maxed.y, `最大化期间拖顶栏不动（${stillMax.x},${stillMax.y}）`);

  // ---------------------------------------------------------------- ⑥ 还原回最大化前的位置
  await page.evaluate(() => window.__maxBtn.click());
  await page.waitForTimeout(60);
  ok(!(await isMax()), "再点一次撤掉 .max");
  const restored = await rect();
  ok(
    Math.abs(restored.x - preMax.x) <= 1 && Math.abs(restored.y - preMax.y) <= 1,
    `还原回最大化前的位置（${restored.x},${restored.y}，原 ${preMax.x},${preMax.y}）`,
  );
  ok(restored.w === preMax.w && restored.h === preMax.h, `还原回原来的尺寸（${restored.w}×${restored.h}）`);

  // ---------------------------------------------------------------- ⑦ 双击顶栏也能切换
  const p = await headPoint();
  await page.mouse.dblclick(p.x, p.y);
  await page.waitForTimeout(60);
  ok(await isMax(), "双击顶栏最大化");
  // 最大化后顶栏跑到左上，原来的点已经不在顶栏上了。
  const p2 = await headPoint();
  await page.mouse.dblclick(p2.x, p2.y);
  await page.waitForTimeout(60);
  ok(!(await isMax()), "再双击还原");

  // ---------------------------------------------------------------- ⑧ 视口变小，拖过的窗跟着夹回来
  await drag(400, 300);
  await page.setViewportSize({ width: 900, height: 620 });
  await page.waitForTimeout(120);
  const small = await rect();
  ok(
    small.right <= 900 && small.bottom <= 620 && small.x >= 0 && small.y >= 0,
    `视口变小后整扇窗仍在屏内（右下 ${small.right},${small.bottom}）`,
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(80);

  // ---------------------------------------------------------------- ⑨ dispose 之后拖动不再生效
  await page.evaluate(() => window.__move.dispose());
  const beforeDispose = await rect();
  await drag(100, 60);
  const afterDispose = await rect();
  ok(
    afterDispose.x === beforeDispose.x && afterDispose.y === beforeDispose.y,
    `dispose 之后拖顶栏不动（${afterDispose.x},${afterDispose.y}）`,
  );

  // ---------------------------------------------------------------- ⑩ 抓手改宽高（resizable）
  await mount({ resizable: true });
  // 不绑 `.preview`：下面还会用 `.fwd` 再挂一扇。
  const gripSel = "#host > .modal > .win-grip";
  ok((await page.locator(gripSel).count()) === 1, "开了 resizable 就挂出一只右下角抓手");
  const gripPoint = () =>
    page.evaluate((sel) => {
      const g = document.querySelector(sel).getBoundingClientRect();
      return { x: g.x + g.width / 2, y: g.y + g.height / 2 };
    }, gripSel);
  const before = await rect();
  let gp = await gripPoint();
  await page.mouse.move(gp.x, gp.y);
  await page.mouse.down();
  await page.mouse.move(gp.x + 100, gp.y + 80, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(40);
  const grown = await rect();
  ok(
    Math.abs(grown.w - (before.w + 100)) <= 2 && grown.h >= before.h + 60,
    `抓手 +100/+80 改宽高（${before.w}×${before.h} → ${grown.w}×${grown.h}）`,
  );
  // 没拖过顶栏的窗仍然居中：宽了之后左边自己往左让出一半。
  ok(
    Math.abs(grown.x + grown.w / 2 - (before.x + before.w / 2)) <= 1,
    `拉大小保持居中（中心 ${grown.x + grown.w / 2}，原 ${before.x + before.w / 2}）`,
  );
  gp = await gripPoint();
  await page.mouse.move(gp.x, gp.y);
  await page.mouse.down();
  await page.mouse.move(gp.x + 4000, gp.y + 4000, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(40);
  const capped = await rect();
  // `.modal.preview` 自带 `max-height: min(82vh, 820px)`：高度那半按「视口」断言是恒真的。
  // 这里改成量的**样式表上限**，顺带守住第 4 轮修的那条（inline 高度也要按上限收，
  // 不然往下拖到上限之后有一段抓手从指针底下溜走的死区）。
  const capInfo = await page.evaluate(() => {
    const m = window.__modal;
    const raw = getComputedStyle(m).maxHeight;
    const max = Number.parseFloat(raw);
    return { inline: Number.parseFloat(m.style.height || "NaN"), max: Number.isFinite(max) ? max : null };
  });
  ok(capped.w <= 1280, `抓手拉不出视口宽（${capped.w}）`);
  ok(
    capInfo.max !== null && capInfo.inline <= capInfo.max + 2,
    `抓手拉高按样式表上限收（inline=${capInfo.inline} / max=${capInfo.max}）`,
  );
  // 双击抓手 = 忘掉尺寸，回到样式表那套。
  gp = await gripPoint();
  await page.mouse.dblclick(gp.x, gp.y);
  await page.waitForTimeout(40);
  const reset = await rect();
  ok(Math.abs(reset.w - before.w) <= 2, `双击抓手复原宽度（${reset.w}，原 ${before.w}）`);
  // 最大化期间抓手收起（铺满的窗没有角可拉）。
  await page.evaluate(() => window.__maxBtn.click());
  await page.waitForTimeout(60);
  ok(await page.locator(gripSel).isHidden(), "最大化期间抓手收起来");
  await page.evaluate(() => window.__maxBtn.click());
  await page.waitForTimeout(60);
  ok(await page.locator(gripSel).isVisible(), "还原后抓手露回来");

  // 换一扇**没有** max-height 的弹窗再拉一次：这才是「高度不被拉出视口」的真判据
  // （预览那扇被自己的 82vh 挡着，按视口断言永远成立）。
  await mount({ resizable: true, cls: "fwd" });
  const gg = await gripPoint();
  await page.mouse.move(gg.x, gg.y);
  await page.mouse.down();
  await page.mouse.move(gg.x + 4000, gg.y + 4000, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(40);
  const cappedFwd = await rect();
  ok(
    cappedFwd.w <= 1280 && cappedFwd.h <= 800,
    `没有 max-height 的弹窗也拉不出视口（${Math.round(cappedFwd.w)}×${Math.round(cappedFwd.h)}）`,
  );

  // ---------------------------------------------------------------- ⑪ 只拉过大小、没拖过顶栏：视口变小也跟着夹
  // 拉大小不写 left/top（靠 transform 居中），所以这条单独验：位置仍归样式表，但 inline 宽高
  // 必须跟着视口重夹，否则右缘连同角上的抓手跑出屏幕就点不回来了。
  await page.setViewportSize({ width: 1280, height: 800 });
  await mount({ resizable: true });
  const beforeShrink = await rect();
  const gp3 = await gripPoint();
  await page.mouse.move(gp3.x, gp3.y);
  await page.mouse.down();
  await page.mouse.move(gp3.x + 200, gp3.y + 200, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(40);
  const pulled = await rect();
  ok(pulled.w > beforeShrink.w + 150, `先把窗拉大（${beforeShrink.w}×${beforeShrink.h} → ${pulled.w}×${pulled.h}）`);
  await page.setViewportSize({ width: 760, height: 620 });
  await page.waitForTimeout(160);
  const shrunk = await rect();
  ok(
    shrunk.w <= 760 && shrunk.h <= 620 && shrunk.x >= -1 && shrunk.y >= -1,
    `视口变小后只拉过大小的窗也被夹回（${Math.round(shrunk.w)}×${Math.round(shrunk.h)} @ ${Math.round(shrunk.x)},${Math.round(shrunk.y)}）`,
  );
  await page.setViewportSize({ width: 1280, height: 800 });

  // ---------------------------------------------------------------- ⑫ 拖过顶栏又拉过大小：视口变小，宽高与位置都夹
  await page.setViewportSize({ width: 1280, height: 800 });
  await mount({ resizable: true });
  await drag(60, 40); // 顶栏拖走 -> `.moved`，位置写死 left/top
  const movedBox = await rect();
  const gp4 = await gripPoint();
  await page.mouse.move(gp4.x, gp4.y);
  await page.mouse.down();
  await page.mouse.move(gp4.x + 180, gp4.y + 140, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(40);
  const bigBox = await rect();
  // 拖到 x=250 之后右边只剩 1022px（1280-250-8），+180 会被夹到那儿 —— 只要求确实变大。
  ok(bigBox.w > movedBox.w + 80, `拖过顶栏的窗也能拉大（${movedBox.w}×${movedBox.h} → ${bigBox.w}×${bigBox.h}）`);
  await page.setViewportSize({ width: 820, height: 620 });
  await page.waitForTimeout(160);
  const fitted = await rect();
  ok(
    fitted.right <= 820 + 1 && fitted.bottom <= 620 + 1 && fitted.x >= -1 && fitted.y >= -1,
    `视口变小后连位置一起夹回（${Math.round(fitted.w)}×${Math.round(fitted.h)} @ ${Math.round(fitted.x)},${Math.round(fitted.y)}，右下 ${Math.round(fitted.right)},${Math.round(fitted.bottom)}）`,
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(80);

  // ---------------------------------------------------------------- ⑬ 最大化：内层名单不限高，滚的是正文、底栏还在
  // `.fwd` / `.group-modal` 的正文原本不是滚动容器，`.modal` 又是 overflow:hidden —— 内层高度上限
  // 一撤，长名单会把底栏的「取消 / 确定 / 建群」顶出可视区且无处可滚（第 3 轮评审打出来的）。
  const maxShell = await page.evaluate(() => {
    document.getElementById("host").replaceChildren();
    const modal = document.createElement("div");
    modal.className = "modal fwd max";
    const head = document.createElement("header");
    head.textContent = "转发 3 条";
    const body = document.createElement("div");
    body.className = "body";
    const list = document.createElement("div");
    list.className = "fwd-list";
    for (let i = 0; i < 40; i += 1) {
      const row = document.createElement("button");
      row.className = "fwd-row";
      row.textContent = `联系人 ${i}`;
      list.append(row);
    }
    body.append(list);
    const foot = document.createElement("footer");
    const send = document.createElement("button");
    send.className = "btn pri";
    send.textContent = "发送";
    foot.append(send);
    modal.append(head, body, foot);
    document.getElementById("host").append(modal);
    const fr = foot.getBoundingClientRect();
    return {
      footVisible: fr.height > 0 && fr.bottom <= window.innerHeight + 1,
      footBottom: fr.bottom,
      // 名单可能在 .body 里被 flex 压短、自己滚；也可能整段长高、由 .body 滚。两者都算「够得着」。
      reachable: body.scrollHeight > body.clientHeight + 1 || list.scrollHeight > list.clientHeight + 1,
    };
  });
  ok(maxShell.footVisible, `最大化后底栏仍在视口里（底 ${Math.round(maxShell.footBottom)} / 视口 800）`);
  ok(maxShell.reachable, "长名单够得着（正文或名单自己滚），没有被 overflow:hidden 裁掉");
  await page.evaluate(() => document.getElementById("host").replaceChildren());

  // ---------------------------------------------------------------- ⑭ 抓手把「正文不是滚动容器」的窗拉矮：底栏还在、正文能滚
  // `.fwd` / `.group-modal` 的正文原本不滚，`.modal` 又是 overflow:hidden —— 拉矮之后正文与
  // 底栏（取消 / 发送 / 建群）会被裁掉；拉高则名单还卡在 300px，多出来的是空白。
  // `.win-resized` 这套就是给这条路径的（第 5 轮评审打出来的，第 3 轮只修了最大化）。
  await page.setViewportSize({ width: 1280, height: 800 });
  const beforeResize = await page.evaluate(() => {
    document.getElementById("host").replaceChildren();
    const modal = document.createElement("div");
    modal.className = "modal fwd";
    const head = document.createElement("header");
    head.textContent = "转发 3 条";
    const body = document.createElement("div");
    body.className = "body";
    const list = document.createElement("div");
    list.className = "fwd-list";
    for (let i = 0; i < 40; i += 1) {
      const row = document.createElement("button");
      row.className = "fwd-row";
      row.textContent = `联系人 ${i}`;
      list.append(row);
    }
    body.append(list);
    const foot = document.createElement("footer");
    const send = document.createElement("button");
    send.className = "btn pri";
    send.textContent = "发送";
    foot.append(send);
    modal.append(head, body, foot);
    document.getElementById("host").append(modal);
    window.__fwdModal = modal;
    window.__fwdMove = window.ModalMove.makeModalMovable(modal, head, { resizable: true });
    const g = modal.querySelector(".win-grip").getBoundingClientRect();
    return { x: g.x + g.width / 2, y: g.y + g.height / 2, h: modal.getBoundingClientRect().height };
  });
  await page.mouse.move(beforeResize.x, beforeResize.y);
  await page.mouse.down();
  await page.mouse.move(beforeResize.x - 60, beforeResize.y - 120, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(60);
  const shrunkShell = await page.evaluate(() => {
    const m = window.__fwdModal;
    const foot = m.querySelector("footer").getBoundingClientRect();
    const mr = m.getBoundingClientRect();
    const body = m.querySelector(".body");
    return {
      h: Math.round(mr.height),
      footBottom: Math.round(foot.bottom),
      modalBottom: Math.round(mr.bottom),
      footInside: foot.height > 0 && foot.bottom <= mr.bottom + 1,
      // 名单可能在 body 里被 flex 压短、自己滚；也可能整段长高、由 body 滚。两者都算够得着。
      scrolls:
        body.scrollHeight > body.clientHeight + 1 ||
        m.querySelector(".fwd-list").scrollHeight > m.querySelector(".fwd-list").clientHeight + 1,
    };
  });
  ok(shrunkShell.h < beforeResize.h - 60, `抓手把窗拉矮（${Math.round(beforeResize.h)} → ${shrunkShell.h}）`);
  ok(
    shrunkShell.footInside && shrunkShell.footBottom <= 800,
    `拉矮后底栏还在窗里（底 ${shrunkShell.footBottom} / 窗底 ${shrunkShell.modalBottom}）`,
  );
  ok(shrunkShell.scrolls, "拉矮后正文自己滚（名单够得着）");

  // ---------------------------------------------------------------- ⑮ 最大化期间视口变小：还原要按新视口夹，不带旧宽高回来
  // 最大化时 `onResize` 是直接 return 的（几何归 `.max`），所以记下来的 inline 宽高会过期；
  // 还原时若不重夹，右缘 / 下缘连同抓手整块伸出视口，抓手自己点不回来。
  await page.evaluate(() => document.getElementById("host").replaceChildren());
  await page.setViewportSize({ width: 1280, height: 800 });
  await mount({ resizable: true });
  const g0 = await gripPoint();
  await page.mouse.move(g0.x, g0.y);
  await page.mouse.down();
  await page.mouse.move(g0.x + 200, g0.y + 120, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(40);
  const maxPulled = await rect();
  ok(maxPulled.w > 1050, `先拉大（${Math.round(maxPulled.w)}×${Math.round(maxPulled.h)}）`);
  await page.evaluate(() => window.__maxBtn.click());
  await page.waitForTimeout(80);
  await page.setViewportSize({ width: 820, height: 620 });
  await page.waitForTimeout(120);
  await page.evaluate(() => window.__maxBtn.click());
  await page.waitForTimeout(120);
  const backFromMax = await rect();
  ok(
    backFromMax.right <= 820 + 1 && backFromMax.bottom <= 620 + 1,
    `还原时按新视口夹（${Math.round(backFromMax.w)}×${Math.round(backFromMax.h)}，右下 ${Math.round(backFromMax.right)},${Math.round(backFromMax.bottom)}）`,
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(80);

  ok(errors.length === 0, `页面无 JS 报错${errors.length ? `：${errors.slice(0, 2).join(" | ")}` : ""}`);
} finally {
  await browser.close();
}

console.log(bad ? `\n${bad} 条未通过` : "\n全过");
process.exit(bad ? 1 : 0);
