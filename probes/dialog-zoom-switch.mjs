/**
 * 探针：设置 → 外观 → 工作区「弹窗从触发按钮弹出」开关的状态联动。
 *
 * 覆盖：
 * 0. 默认开：空偏好下 readPrefs 得到 dialogZoom=true；老版本隐式落盘的 false（没有用户改过的标记）也按默认开。
 * 1. 用户显式关掉后再读仍是关（dialogZoomSet 标记随 prefs 落盘）。
 * 2. 真 `mountDisplayLayoutPane` 接带 getter/setter 的 host（照 App.hostDisplaySheet 的形状）：
 *    点开关后宿主 prefs 必须同步变化、重开面板时复选框仍勾选；默认开时复选框初始勾选。
 *
 * Run: node probes/dialog-zoom-switch.mjs
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { loadPlaywright } from "../tools/playwright.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

const bundle = async (entry, globalName) =>
  (
    await build({
      entryPoints: [here(entry)],
      bundle: true,
      format: "iife",
      globalName,
      platform: "browser",
      write: false,
      logLevel: "silent",
      loader: { ".css": "empty" },
    })
  ).outputFiles[0].text;

const layoutJs = await bundle("../web/src/display-layout-pane.ts", "LayoutPaneMod");
const prefsJs = await bundle("../web/src/prefs.ts", "PrefsMod");
const themeJs = await bundle("../web/src/theme.ts", "ThemeMod");

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const fails = [];
const check = (cond, msg, detail = "") => {
  console.log(`${cond ? "✓" : "✗"} ${msg}${detail ? ` — ${detail}` : ""}`);
  if (!cond) fails.push(`${msg} ${detail}`);
};

try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, locale: "zh-CN" });
  page.on("pageerror", (e) => fails.push(`页面异常：${e.message}`));
  await page.route("http://local.test/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: '<!doctype html><html lang="zh-CN"><body><div id="panel"></div></body></html>',
    }),
  );
  await page.goto("http://local.test/");
  await page.addScriptTag({ content: prefsJs });
  await page.addScriptTag({ content: layoutJs });
  await page.addScriptTag({ content: themeJs });

  const r0 = await page.evaluate(() => {
    const empty = globalThis.PrefsMod.readPrefs();
    localStorage.setItem("pi.prefs", JSON.stringify({ dialogZoom: false }));
    const legacy = globalThis.PrefsMod.readPrefs();
    localStorage.setItem("pi.prefs", JSON.stringify({ dialogZoom: false, dialogZoomSet: true }));
    const explicitOff = globalThis.PrefsMod.readPrefs();
    const bootLegacy = (() => {
      localStorage.setItem("pi.prefs", JSON.stringify({ dialogZoom: false }));
      globalThis.ThemeMod.bootTheme();
      return document.documentElement.dataset.dialogZoom;
    })();
    const bootOff = (() => {
      localStorage.setItem("pi.prefs", JSON.stringify({ dialogZoom: false, dialogZoomSet: true }));
      globalThis.ThemeMod.bootTheme();
      return document.documentElement.dataset.dialogZoom;
    })();
    return {
      empty: empty.dialogZoom,
      legacy: legacy.dialogZoom,
      explicitOff: explicitOff.dialogZoom,
      bootLegacy,
      bootOff,
    };
  });
  check(r0.empty === true, "空偏好 → 默认开", JSON.stringify(r0));
  check(r0.legacy === true, "老版本隐式存的 false（无 dialogZoomSet）→ 按默认开", JSON.stringify(r0));
  check(r0.explicitOff === false, "显式关掉（dialogZoomSet=true + false）→ 保持关", JSON.stringify(r0));
  check(r0.bootLegacy === "1", "首帧 bootTheme：老版本隐式 false 也挂 data-dialog-zoom=1", JSON.stringify(r0));
  check(r0.bootOff === "0", "首帧 bootTheme：显式关掉挂 data-dialog-zoom=0", JSON.stringify(r0));

  const r1 = await page.evaluate(() => {
    let prefs = { ...globalThis.PrefsMod.DEFAULT_PREFS };
    const host = {
      get prefs() {
        return prefs;
      },
      set prefs(v) {
        prefs = v;
      },
      applyPrefs() {},
    };
    let painted = 0;
    const hooks = {
      paintWsTabs() {},
      paintLookCards() {
        painted += 1;
      },
    };
    const panel = document.getElementById("panel");
    globalThis.LayoutPaneMod.mountDisplayLayoutPane(panel, host, hooks);
    const box = () => panel.querySelector('input[data-setting="dialogZoom"]');
    const initial = box()?.checked;
    box()?.click();
    const afterOff = { checked: box()?.checked, pref: prefs.dialogZoom, set: prefs.dialogZoomSet, painted };
    panel.textContent = "";
    globalThis.LayoutPaneMod.mountDisplayLayoutPane(panel, host, hooks);
    const reopened = box()?.checked;
    box()?.click();
    const afterOn = { checked: box()?.checked, pref: prefs.dialogZoom, set: prefs.dialogZoomSet, painted };
    return { initial, afterOff, reopened, afterOn };
  });
  check(r1.initial === true, "默认开：复选框初始勾选", JSON.stringify(r1));
  check(
    r1.afterOff.checked === false &&
      r1.afterOff.pref === false &&
      r1.afterOff.set === true &&
      r1.afterOff.painted === 1,
    "点开关关掉：宿主 prefs 同步为 false 并记下用户标记，卡片重画",
    JSON.stringify(r1.afterOff),
  );
  check(r1.reopened === false, "关掉后重开面板：复选框仍是关", JSON.stringify({ reopened: r1.reopened }));
  check(
    r1.afterOn.checked === true && r1.afterOn.pref === true && r1.afterOn.painted === 2,
    "再点开关打开：宿主 prefs 同步为 true，卡片重画",
    JSON.stringify(r1.afterOn),
  );
} finally {
  await browser.close();
}

if (fails.length > 0) {
  console.error(`\n✗ ${fails.length} 项未通过`);
  process.exit(1);
}
console.log("\n✓ 弹窗缩放开关状态联动全部通过");
