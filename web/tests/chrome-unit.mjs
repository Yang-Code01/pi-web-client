/**
 * 按钮可见性（#281 / #288）：哪一颗该画，全页只有这一个纯函数说了算。
 *
 * 三态用「键在不在」表达：缺失 = 默认行为，`false` = 关掉，`true` = 显式打开（窄屏也照开）。
 * 默认行为带两条例外：产物 / 文件管理器要开会话；文件管理器在 `DEFAULT_HIDDEN` 里 —— 键缺失时
 * 不画，要用户在设置里点亮。Everything（`filesearch`）反过来默认画（D332，2026-11-19 用户要求
 * 把两颗的默认对调）。宽度不再参与默认：560px 那条 D138 只在显式 `true` 时还要顶开样式表。
 * 浏览器里「真的少了一颗 / 刷新还在」由 `probes/chrome-topbar.mjs` / `chrome-bottom.mjs` / `chrome-sheet.mjs` / `chrome-narrow.mjs` 把关。
 *
 * Run: node --experimental-strip-types web/tests/chrome-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  CHROME_IDS,
  chromeFrom,
  isChromeVisible,
  isDefaultHidden,
  labelsOn,
  narrowForcedVisible,
  uiPrefsFrom,
} from "../src/chrome.ts";

const TOP = [
  "artifacts",
  "terminal",
  "files",
  "notes",
  "peer",
  "learning",
  "scratch",
  "jira",
  "mail",
  "filesearch",
  "ssh",
];
const BOTTOM = ["skills", "context", "ext", "attach", "model"];
// D332 之后宽度不再参与可见性：场景只剩「有会话 / 没会话」一个维度（原先按桌面 / 390 分四组）。
const SESSION = { hasSession: true };
const NO_SESSION = { hasSession: false };

test("16 个稳定 id，顶栏 11 颗、下沿 5 颗", () => {
  assert.deepEqual([...CHROME_IDS], [...TOP, ...BOTTOM]);
});

test("键缺失 = 默认：开了会话，除默认隐藏的三颗外全画", () => {
  for (const id of CHROME_IDS.filter((x) => x !== "files" && x !== "learning" && x !== "ssh")) {
    assert.equal(isChromeVisible(id, {}, SESSION), true, id);
  }
  // D332：用户 2026-11-19 把两颗的默认对调 —— 文件管理器默认不占顶栏，Everything 默认画。
  assert.equal(isChromeVisible("files", {}, SESSION), false, "文件管理器默认不占顶栏");
  assert.equal(isChromeVisible("filesearch", {}, SESSION), true, "Everything 默认画");
  assert.equal(isChromeVisible("files", { files: true }, SESSION), true, "设置里点亮就出来");
  assert.equal(isChromeVisible("filesearch", { filesearch: false }, SESSION), false, "Everything 也能关");
  assert.equal(isChromeVisible("ssh", {}, SESSION), false, "SSH 默认不占顶栏");
  assert.equal(isChromeVisible("ssh", { ssh: true }, SESSION), true, "设置里点亮 SSH 就出来");
});

test("false = 关掉：有会话 / 没会话都不画", () => {
  for (const id of CHROME_IDS) {
    const chrome = { [id]: false };
    for (const ctx of [SESSION, NO_SESSION]) {
      assert.equal(isChromeVisible(id, chrome, ctx), false, `${id} ${JSON.stringify(ctx)}`);
    }
  }
});

test("true = 显式打开：有会话就画，D138 的样式表由页面顶开", () => {
  assert.equal(isChromeVisible("files", {}, SESSION), false, "键缺失时文件管理器不画");
  assert.equal(isChromeVisible("files", { files: true }, SESSION), true, "显式 true 就画");
  assert.equal(isChromeVisible("files", { files: true }, NO_SESSION), false, "显式 true 也换不来一个会话");
  for (const id of TOP.filter((x) => x !== "files")) {
    assert.equal(isChromeVisible(id, { [id]: true }, SESSION), true, id);
  }
  for (const id of BOTTOM) {
    assert.equal(isChromeVisible(id, { [id]: true }, SESSION), true, id);
  }
});

test("没开会话：产物与文件管理器不画，其余照旧", () => {
  assert.equal(isChromeVisible("artifacts", {}, NO_SESSION), false);
  assert.equal(isChromeVisible("files", { files: true }, NO_SESSION), false);
  assert.equal(isChromeVisible("terminal", {}, NO_SESSION), true);
  assert.equal(isChromeVisible("notes", {}, NO_SESSION), true);
});

test("未知 id 忽略：不认识的照样画（新按钮不需要同步改偏好）", () => {
  assert.equal(isChromeVisible("look", { look: false }, SESSION), true);
  assert.equal(isChromeVisible("nonsense", { nonsense: false }, NO_SESSION), true);
});

test("非布尔值当作没写：退回默认，不被 truthy 骗成 true", () => {
  assert.equal(isChromeVisible("terminal", { terminal: "yes" }, SESSION), true, "字符串不算显式");
  assert.equal(isChromeVisible("files", { files: "no" }, SESSION), false, "字符串也不算显式打开");
  assert.equal(isChromeVisible("files", { files: 1 }, SESSION), false);
});

test("默认不占顶栏的那张表：页面开关墙照它说「默认不显示」", () => {
  assert.deepEqual(
    CHROME_IDS.filter((id) => isDefaultHidden(id)),
    ["files", "learning", "ssh"],
    "默认隐藏的是文件管理器、Learning 与 SSH",
  );
  assert.equal(isDefaultHidden("filesearch"), false, "Everything 是默认画的那一颗");
  assert.equal(isDefaultHidden("ssh"), true, "SSH 默认不显示");
  assert.equal(isDefaultHidden("look"), false, "不认识的 id 不算默认隐藏");
});

test("Learning 默认不占顶栏，设置里点亮才画", () => {
  assert.equal(isChromeVisible("learning", {}, SESSION), false, "键缺失时 Learning 不画");
  assert.equal(isChromeVisible("learning", {}, NO_SESSION), false, "没开会话也一样不画");
  assert.equal(isChromeVisible("learning", { learning: true }, SESSION), true, "设置里点亮就出来");
  assert.equal(isChromeVisible("learning", { learning: true }, NO_SESSION), true, "它不依赖会话");
  assert.equal(isChromeVisible("learning", { learning: false }, SESSION), false, "也能显式关");
  assert.equal(isDefaultHidden("learning"), true, "开关墙上要标「默认不显示」");
});

test("窄屏强制显示：只有显式 true 的文件管理器要顶开 D138", () => {
  assert.deepEqual(narrowForcedVisible({}), [], "没键 = 不顶开，D138 原样");
  assert.deepEqual(narrowForcedVisible(null), []);
  assert.deepEqual(narrowForcedVisible(undefined), []);
  assert.deepEqual(narrowForcedVisible({ files: true }), ["files"], "显式 true 才顶开");
  assert.deepEqual(narrowForcedVisible({ files: false }), [], "显式 false 是藏，不是顶开");
  assert.deepEqual(narrowForcedVisible({ files: "yes" }), [], "非布尔不算显式");
  assert.deepEqual(narrowForcedVisible({ files: 1 }), []);
  // 只有被 D138 的 CSS 藏掉的才需要标记；其余 10 颗窄屏本来就画。
  const allTrue = Object.fromEntries(CHROME_IDS.map((id) => [id, true]));
  assert.deepEqual(narrowForcedVisible(allTrue), ["files"]);
});

test("chromeFrom：只收白名单里的布尔值", () => {
  assert.deepEqual(chromeFrom({ terminal: false, files: true, look: false, peer: "yes", nonsense: 1 }), {
    terminal: false,
    files: true,
  });
  assert.deepEqual(chromeFrom(undefined), {});
  assert.deepEqual(chromeFrom(null), {});
  assert.deepEqual(chromeFrom([]), {});
  assert.deepEqual(chromeFrom("terminal"), {});
  // 不认识的桥字段原样丢掉，不会在页面状态里留下第二个真相。
  assert.deepEqual(chromeFrom({ terminal: false, showExtButton: false }), { terminal: false });
});

test("labelsOn：只有显式 false 算关，其余一律当开（D469）", () => {
  assert.equal(labelsOn(false), false, "关掉");
  // 页面只认一个布尔：桥端文件里没这个键、或桥太旧根本不发，都必须是「显示名称」（上面的 undefined 就是这一条）。
  for (const v of [undefined, null, true, "false", 0, 1, {}, [], "off"])
    assert.equal(labelsOn(v), true, `意外当成关：${JSON.stringify(v)}`);
});

test("uiPrefsFrom：hello / ui 两份帧共用这一个入口（D469）", () => {
  // 工厂存在的理由：以后再加字段只改这里一处，别让两份帧各拼一遍、漏接一份。
  assert.deepEqual(uiPrefsFrom({ chrome: { terminal: false, nonsense: true }, labels: false }), {
    chrome: { terminal: false },
    labels: false,
    panelTabs: {},
  });
  assert.deepEqual(uiPrefsFrom({ chrome: { peer: true }, labels: true }), {
    chrome: { peer: true },
    labels: true,
    panelTabs: {},
  });
  assert.deepEqual(
    uiPrefsFrom({
      chrome: { peer: true },
      labels: true,
      panelTabs: { browser: false, review: true, workflow: "off", nonsense: true },
    }),
    { chrome: { peer: true }, labels: true, panelTabs: { browser: false, review: true } },
    "右栏页签只认白名单布尔",
  );
  assert.deepEqual(
    uiPrefsFrom({}),
    { chrome: {}, labels: true, panelTabs: {} },
    "缺 chrome / labels / panelTabs = 默认（哪颗都画、显示名称、浏览器隐藏）",
  );
  assert.deepEqual(uiPrefsFrom(undefined), { chrome: {}, labels: true, panelTabs: {} });
  assert.deepEqual(uiPrefsFrom(null), { chrome: {}, labels: true, panelTabs: {} });
  assert.deepEqual(
    uiPrefsFrom({ chrome: "x", labels: "false", panelTabs: [] }),
    { chrome: {}, labels: true, panelTabs: {} },
    "脏数据一律当默认",
  );
});
