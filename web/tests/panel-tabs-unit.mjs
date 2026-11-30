/**
 * 右栏页签的可见性（#???）：哪些页签常驻、哪些能被用户关掉、关掉后回到哪一颗。
 *
 * 三态和顶栏按钮一致：键缺失 = 默认，false = 关，true = 显式开。需要你 / 执行常驻，
 * 浏览器默认关，代码评审与工作流默认开。这里只测纯函数；真的少一颗 / 刷新还在由
 * probes 里的右栏用例把关。
 *
 * Run: node --experimental-strip-types web/tests/panel-tabs-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_HIDDEN,
  PANEL_TAB_IDS,
  PANEL_TAB_REQUIRED,
  isPanelTabDefaultHidden,
  isPanelTabRequired,
  isPanelTabVisible,
  panelTabsFrom,
  visiblePanelTab,
} from "../src/panel-tabs.ts";

test("页签顺序与常驻名单固定", () => {
  assert.deepEqual(PANEL_TAB_IDS, ["needs", "exec", "browser", "review", "workflow"]);
  assert.deepEqual(PANEL_TAB_REQUIRED, ["needs", "exec"]);
  assert.deepEqual(DEFAULT_HIDDEN, ["browser"]);
  assert.equal(isPanelTabRequired("needs"), true);
  assert.equal(isPanelTabRequired("exec"), true);
  assert.equal(isPanelTabRequired("browser"), false);
  assert.equal(isPanelTabDefaultHidden("browser"), true);
  assert.equal(isPanelTabDefaultHidden("review"), false);
});

test("缺省：浏览器隐藏，其余四颗显示", () => {
  assert.deepEqual(
    PANEL_TAB_IDS.map((id) => [id, isPanelTabVisible(id, {})]),
    [
      ["needs", true],
      ["exec", true],
      ["browser", false],
      ["review", true],
      ["workflow", true],
    ],
  );
});

test("显式 true 打开浏览器，显式 false 关掉可选页签", () => {
  assert.equal(isPanelTabVisible("browser", { browser: true }), true);
  assert.equal(isPanelTabVisible("review", { review: false }), false);
  assert.equal(isPanelTabVisible("workflow", { workflow: false }), false);
  assert.equal(isPanelTabVisible("workflow", { workflow: true }), true);
});

test("需要你 / 执行写 false 也关不掉", () => {
  assert.equal(isPanelTabVisible("needs", { needs: false }), true);
  assert.equal(isPanelTabVisible("exec", { exec: false }), true);
});

test("不认识的 id 一律不可见", () => {
  assert.equal(isPanelTabVisible("nonsense", { nonsense: true }), false);
  assert.equal(isPanelTabVisible("", {}), false);
});

test("当前页签被关掉时回落到需要你", () => {
  assert.equal(visiblePanelTab("review", {}), "review");
  assert.equal(visiblePanelTab("review", { review: false }), "needs");
  assert.equal(visiblePanelTab("workflow", { workflow: false }), "needs");
  assert.equal(visiblePanelTab("browser", {}), "needs");
  assert.equal(visiblePanelTab("browser", { browser: true }), "browser");
  assert.equal(visiblePanelTab("needs", { needs: false }), "needs");
});

test("panelTabsFrom：只收白名单布尔，脏数据丢掉", () => {
  assert.deepEqual(panelTabsFrom({ browser: false, review: true, workflow: false }), {
    browser: false,
    review: true,
    workflow: false,
  });
  assert.deepEqual(panelTabsFrom({ needs: false, exec: false, nonsense: true }), {}, "常驻页签不写进偏好");
  assert.deepEqual(panelTabsFrom({ browser: "false", review: 1, workflow: null }), {});
  assert.deepEqual(panelTabsFrom(undefined), {});
  assert.deepEqual(panelTabsFrom(null), {});
  assert.deepEqual(panelTabsFrom([]), {});
  assert.deepEqual(panelTabsFrom("browser"), {});
});
