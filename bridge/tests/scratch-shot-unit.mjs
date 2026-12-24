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
  initialHotkeyRecord,
  reduceHotkeyRecord,
  hotkeyRecordLive,
} = await import(modUrl);

test("默认值：关闭、Ctrl+Shift+U、screenshot-ask 那句话", () => {
  assert.equal(DEFAULT_HOTKEY, "Ctrl+Shift+U");
  assert.equal(DEFAULT_PROMPT, "识别截图内容，然后向用户提问下一步指定。");
  assert.deepEqual(HOTKEY_FALLBACKS, ["Ctrl+Alt+U", "Ctrl+Shift+Y"]);
  assert.deepEqual(DEFAULT_CONFIG, {
    enabled: false,
    hotkey: DEFAULT_HOTKEY,
    prompt: DEFAULT_PROMPT,
    pickPrompt: false,
    prompts: DEFAULT_CONFIG.prompts,
  });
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
  assert.equal(keyFromKeyboardEvent(","), ",");
  assert.equal(keyFromKeyboardEvent("."), ".");
  assert.equal(keyFromKeyboardEvent("["), "[");
  assert.equal(keyFromKeyboardEvent("/"), "/");
  assert.deepEqual(normalizeHotkey("Ctrl+,"), { ok: true, hotkey: "Ctrl+," });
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
    pickPrompt: false,
    prompts: DEFAULT_CONFIG.prompts,
  });
  assert.deepEqual(
    parseScratchShotConfig({ enabled: true, hotkey: "Win+U", prompt: "", prompts: [" 翻译 ", "翻译"] }),
    {
      enabled: true,
      hotkey: DEFAULT_HOTKEY,
      prompt: DEFAULT_PROMPT,
      pickPrompt: false,
      prompts: ["翻译"],
    },
  );
});

function feedSeq(steps) {
  let state = initialHotkeyRecord();
  let last = { state };
  const submits = [];
  for (const [kind, key, id, mods = {}] of steps) {
    last = reduceHotkeyRecord(state, {
      kind,
      key,
      id: id ?? key,
      ctrlKey: Boolean(mods.ctrl),
      altKey: Boolean(mods.alt),
      shiftKey: Boolean(mods.shift),
      metaKey: Boolean(mods.meta),
    });
    state = last.state;
    if (last.submit) submits.push(last.submit);
  }
  return { ...last, submits };
}

test("reduceHotkeyRecord：单键松开后提交规范热键；先松修饰键再松主键也能提交", () => {
  const ctrlDown = { ctrl: true };
  const bothDown = { ctrl: true, shift: true };
  const r1 = feedSeq([
    ["down", "Control", "ControlLeft", ctrlDown],
    ["down", "Shift", "ShiftLeft", bothDown],
    ["down", "s", "KeyS", bothDown],
  ]);
  assert.equal(r1.state.error, null);
  assert.equal(hotkeyRecordLive(r1.state), "Ctrl+Shift+S");
  const r2 = feedSeq([
    ["down", "Control", "ControlLeft", ctrlDown],
    ["down", "Shift", "ShiftLeft", bothDown],
    ["down", "s", "KeyS", bothDown],
    ["up", "Control", "ControlLeft", { shift: true }],
    ["up", "Shift", "ShiftLeft", {}],
    ["up", "s", "KeyS", {}],
  ]);
  assert.deepEqual(r2.submits, ["Ctrl+Shift+S"], "整个松键序列恰好提交一次，不重复提交");
  assert.deepEqual(r2.state, initialHotkeyRecord());
});

test("reduceHotkeyRecord：多按第二个主键报 single-key 且不提交；全松后重按恢复", () => {
  const ctrl = { ctrl: true };
  const multi = feedSeq([
    ["down", "Control", "ControlLeft", ctrl],
    ["down", "u", "KeyU", ctrl],
    ["down", "i", "KeyI", ctrl],
  ]);
  assert.equal(multi.state.error, "single-key");
  assert.equal(hotkeyRecordLive(multi.state), "Ctrl+U+I");
  const multiUp = feedSeq([
    ["down", "Control", "ControlLeft", ctrl],
    ["down", "u", "KeyU", ctrl],
    ["down", "i", "KeyI", ctrl],
    ["up", "i", "KeyI", ctrl],
    ["up", "u", "KeyU", ctrl],
    ["up", "Control", "ControlLeft", {}],
  ]);
  assert.equal(multiUp.submit, undefined, "多键组合不能提交");
  assert.equal(multiUp.state.error, "single-key");
  const fresh = feedSeq([
    ["down", "Alt", "AltLeft", { alt: true }],
    ["down", ",", "Comma", { alt: true }],
    ["up", ",", "Comma", { alt: true }],
  ]);
  assert.equal(fresh.submit, "Alt+,");
});

test("reduceHotkeyRecord：标点热键与保留键、缺修饰键错误透传", () => {
  assert.equal(
    feedSeq([
      ["down", "Control", "ControlLeft", { ctrl: true }],
      ["down", ".", "Period", { ctrl: true }],
      ["up", ".", "Period", { ctrl: true }],
    ]).submit,
    "Ctrl+.",
  );
  assert.equal(feedSeq([["down", "a", "KeyA", {}]]).state.error, "modifier");
  assert.equal(
    feedSeq([
      ["down", "Alt", "AltLeft", { alt: true }],
      ["down", "F4", "F4", { alt: true }],
    ]).state.error,
    "reserved",
  );
  // 纯修饰键不产生主键也不报错
  assert.equal(feedSeq([["down", "Control", "ControlLeft", { ctrl: true }]]).state.error, null);
});

test("协议多主键 / 标点主键 / 助手常量口径（MAX_EDGE=2048、JPEG 质量 86、失败事件协议）", async () => {
  assert.deepEqual(normalizeHotkey("Ctrl+, "), { ok: true, hotkey: "Ctrl+," });
  assert.deepEqual(normalizeHotkey("Alt+;"), { ok: true, hotkey: "Alt+;" });
  assert.equal(normalizeHotkey("Ctrl+U+V").ok, false);
  assert.equal(normalizeHotkey("Ctrl+U+V").code, "single-key");
  assert.equal(normalizeHotkey("Ctrl+Shift").code, "key");

  const fs = await import("node:fs");
  const { SCRATCH_SHOT_HELPER_SCRIPT } = await import(
    pathToFileURL(path.join(ROOT, "bridge", "src", "scratch-shot-helper.ts")).href
  );
  assert.match(SCRATCH_SHOT_HELPER_SCRIPT, /MAX_EDGE\s*=\s*2048\b/, "长边上限固定 2048");
  assert.match(SCRATCH_SHOT_HELPER_SCRIPT, /JPEG_QUALITY\s*=\s*86L?\b/, "JPEG 质量固定 0.86（86）");
  assert.match(SCRATCH_SHOT_HELPER_SCRIPT, /PWC_SHOT_EVENT /, "助手截屏/上传失败经 PWC_SHOT_EVENT 上报桥");
  assert.ok(fs.existsSync(ROOT), "仓库根存在");
});
