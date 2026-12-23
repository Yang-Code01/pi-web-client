/**
 * 截屏问（随手问的截屏链路，#1111）的纯规则单测。
 *
 * 只从公开的纯函数接口断言：默认值、热键语法/规范化/回退链、默认提示词校验、坏配置的兜底。
 * 不碰磁盘、不碰桥进程，也不测内部实现。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const modUrl = pathToFileURL(path.join(ROOT, "bridge", "src", "scratch-shot-protocol.ts")).href;
const {
  DEFAULT_CONFIG,
  DEFAULT_HOTKEY,
  DEFAULT_PROMPT,
  HOTKEY_FALLBACKS,
  MAX_PROMPT_LENGTH,
  keyFromKeyboardEvent,
  normalizeHotkey,
  normalizePrompt,
  hotkeyCandidates,
  parseScratchShotConfig,
} = await import(modUrl);

test("默认值：关闭、Ctrl+Shift+U、screenshot-ask 那句话", () => {
  assert.equal(DEFAULT_HOTKEY, "Ctrl+Shift+U");
  assert.equal(DEFAULT_PROMPT, "识别截图内容，然后向用户提问下一步指定。");
  assert.deepEqual(HOTKEY_FALLBACKS, ["Ctrl+Alt+U", "Ctrl+Shift+Y"]);
  assert.deepEqual(DEFAULT_CONFIG, { enabled: false, hotkey: DEFAULT_HOTKEY, prompt: DEFAULT_PROMPT });
});

test("normalizeHotkey：别名、大小写与规范化顺序", () => {
  assert.deepEqual(normalizeHotkey("ctrl+shift+u"), { ok: true, hotkey: "Ctrl+Shift+U" });
  assert.deepEqual(normalizeHotkey(" Control + Alt + u "), { ok: true, hotkey: "Ctrl+Alt+U" });
  assert.deepEqual(normalizeHotkey("Shift+Ctrl+U"), { ok: true, hotkey: "Ctrl+Shift+U" });
  assert.deepEqual(normalizeHotkey("Shift+Alt+Ctrl+U"), { ok: true, hotkey: "Ctrl+Alt+Shift+U" });
  assert.deepEqual(normalizeHotkey("Ctrl+Space"), { ok: true, hotkey: "Ctrl+Space" });
  assert.deepEqual(normalizeHotkey("Ctrl+F12"), { ok: true, hotkey: "Ctrl+F12" });
  assert.deepEqual(normalizeHotkey("Alt+ArrowUp"), { ok: true, hotkey: "Alt+Up" });
});

test("keyFromKeyboardEvent：把 KeyboardEvent.key 映成规范主键名，修饰键 / 未知键返回 null", () => {
  assert.equal(keyFromKeyboardEvent("u"), "U");
  assert.equal(keyFromKeyboardEvent("7"), "7");
  assert.equal(keyFromKeyboardEvent("f12"), "F12");
  assert.equal(keyFromKeyboardEvent(" "), "Space");
  assert.equal(keyFromKeyboardEvent("Space"), "Space");
  assert.equal(keyFromKeyboardEvent("ArrowUp"), "Up");
  assert.equal(keyFromKeyboardEvent("PageDown"), "PageDown");
  assert.equal(keyFromKeyboardEvent("Delete"), "Delete");
  assert.equal(keyFromKeyboardEvent("Control"), null);
  assert.equal(keyFromKeyboardEvent("Shift"), null);
  assert.equal(keyFromKeyboardEvent("Meta"), null);
  assert.equal(keyFromKeyboardEvent("Escape"), null);
  assert.equal(keyFromKeyboardEvent("F25"), null);
});

test("normalizeHotkey：非法形式逐条拒绝并给出原因码", () => {
  const bad = (raw, code) => assert.deepEqual(normalizeHotkey(raw), { ok: false, code }, `输入 ${String(raw)}`);
  bad("", "empty");
  bad("   ", "empty");
  bad(null, "empty");
  bad(42, "empty");
  bad("U", "modifier");
  bad("Shift", "key");
  bad("Ctrl+Shift", "key");
  bad("Ctrl+U+V", "single-key");
  bad("Ctrl+Ctrl+U", "format");
  bad("Ctrl+", "format");
  bad("Ctrl+Foo", "key");
  bad("Ctrl+Escape", "key");
  bad("Ctrl+Tab", "key");
  bad("Ctrl+Alt+Delete", "reserved");
  bad("Alt+F4", "reserved");
  bad("PrintScreen", "modifier");
  bad("Ctrl+PrintScreen", "key");
  bad("Win+Shift+U", "reserved");
  bad("Meta+S", "reserved");
});

test("hotkeyCandidates：首选在前，回退去重且顺序稳定", () => {
  assert.deepEqual(hotkeyCandidates("Ctrl+Shift+U"), ["Ctrl+Shift+U", "Ctrl+Alt+U", "Ctrl+Shift+Y"]);
  assert.deepEqual(hotkeyCandidates("Ctrl+Alt+U"), ["Ctrl+Alt+U", "Ctrl+Shift+Y"]);
  assert.deepEqual(hotkeyCandidates("Ctrl+Shift+Y"), ["Ctrl+Shift+Y", "Ctrl+Alt+U"]);
  assert.deepEqual(hotkeyCandidates("Ctrl+Shift+S"), ["Ctrl+Shift+S", "Ctrl+Alt+U", "Ctrl+Shift+Y"]);
});

test("normalizePrompt：去首尾空白、保留中间换行；空与超长拒绝", () => {
  assert.deepEqual(normalizePrompt("  识别这个报错\n第二行  "), {
    ok: true,
    prompt: "识别这个报错\n第二行",
  });
  assert.deepEqual(normalizePrompt(""), { ok: false, code: "empty" });
  assert.deepEqual(normalizePrompt("  \n "), { ok: false, code: "empty" });
  assert.deepEqual(normalizePrompt(undefined), { ok: false, code: "empty" });
  const long = "字".repeat(MAX_PROMPT_LENGTH + 1);
  assert.deepEqual(normalizePrompt(long), { ok: false, code: "too-long" });
  assert.equal(normalizePrompt("字".repeat(MAX_PROMPT_LENGTH)).ok, true);
});

test("parseScratchShotConfig：坏 JSON 形状与坏字段都退回默认值", () => {
  assert.deepEqual(parseScratchShotConfig(null), DEFAULT_CONFIG);
  assert.deepEqual(parseScratchShotConfig("x"), DEFAULT_CONFIG);
  assert.deepEqual(parseScratchShotConfig({}), DEFAULT_CONFIG);
  assert.deepEqual(parseScratchShotConfig({ enabled: "true" }), DEFAULT_CONFIG);
  assert.deepEqual(parseScratchShotConfig({ enabled: true, hotkey: "Shift+Ctrl+s", prompt: "  看看这个  " }), {
    enabled: true,
    hotkey: "Ctrl+Shift+S",
    prompt: "看看这个",
  });
  assert.deepEqual(parseScratchShotConfig({ enabled: true, hotkey: "Win+U", prompt: "" }), {
    enabled: true,
    hotkey: DEFAULT_HOTKEY,
    prompt: DEFAULT_PROMPT,
  });
});
