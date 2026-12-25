/**
 * 截屏问 / 随手问的 property 测试试点（零依赖种子生成器）。
 *
 * 现代码已修、这些性质必须对任意生成输入持续成立：
 * - 热键规范化幂等、别名/空白不变、非法输入不抛；
 * - 热键录制器：任意松键顺序恰好提交一次规范组合，多主键不提交，随机事件流不抛；
 * - 坏配置 / 坏模板 JSON 兜底不抛且再次解析稳定；
 * - 待发区落盘-回读保序保真，坏文件回空。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { assertProperty, gen, makeRng, forAll, describeFailure } from "../../tools/property.mjs";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const load = (rel) => import(pathToFileURL(path.join(ROOT, "bridge", "src", rel)).href);
const shot = await load("scratch-shot-protocol.ts");
const templates = await load("scratch-prompts-protocol.ts");
const pending = await load("scratch-shot-pending.ts");
const coordinator = await load("scratch-shot.ts");
const store = await load("scratch-store.ts");
const paths = await load("paths.ts");

const {
  initialHotkeyRecord,
  normalizeHotkey,
  normalizePrompt,
  normalizeShotPrompts,
  MAX_PROMPT_LENGTH,
  MAX_SHOT_PROMPTS,
  parseScratchShotConfig,
  reduceHotkeyRecord,
  hotkeyRecordLive,
} = shot;
const {
  MAX_TEMPLATE_TEXT,
  MAX_TEMPLATE_TITLE,
  MAX_TEMPLATES,
  fallbackTemplateTitle,
  parsePromptTemplatesFile,
  validateTemplateInput,
} = templates;
const { readPendingFile, writePendingFile } = pending;
const { applyConfigPatch } = coordinator;
const { bootScratch, planBootScratch, snapshotScratch, writeScratchRecord } = store;
const { resetScratchDir, scratchCwd, scratchRoot, scratchSessionsDir } = paths;

const MOD_ALIASES = {
  Ctrl: ["Ctrl", "ctrl", "control", "CONTROL"],
  Alt: ["Alt", "alt", "option", "OPTION"],
  Shift: ["Shift", "shift"],
};
const MOD_KEYS = {
  Ctrl: { key: "Control", id: "ControlLeft" },
  Alt: { key: "Alt", id: "AltLeft" },
  Shift: { key: "Shift", id: "ShiftLeft" },
};
const MAIN_CASES = [
  { canonical: "U", key: "u", id: "KeyU" },
  { canonical: "I", key: "i", id: "KeyI" },
  { canonical: "7", key: "7", id: "Digit7" },
  { canonical: ",", key: ",", id: "Comma" },
  { canonical: ".", key: ".", id: "Period" },
  { canonical: "Space", key: " ", id: "Space" },
  { canonical: "Up", key: "ArrowUp", id: "ArrowUp" },
  { canonical: "F4", key: "F4", id: "F4" },
  { canonical: "Delete", key: "Delete", id: "Delete" },
];
const MOD_NAMES = ["Ctrl", "Alt", "Shift"];
const VALID_COMBOS = [];
for (let mask = 1; mask < 1 << MOD_NAMES.length; mask += 1) {
  const mods = MOD_NAMES.filter((_, i) => mask & (1 << i));
  for (const main of MAIN_CASES) {
    const canonical = [...mods, main.canonical].join("+");
    if (normalizeHotkey(canonical).ok) VALID_COMBOS.push({ canonical, mods, main });
  }
}
const HOTKEY_CODES = ["empty", "format", "modifier", "key", "single-key", "reserved"];

const pickCombo = (rng) => rng.pick(VALID_COMBOS);

function aliasHotkey(candidate, rng) {
  const tokens = [
    ...candidate.mods.map((m) => rng.pick(MOD_ALIASES[m])),
    rng.pick([candidate.main.canonical, candidate.main.canonical.toLowerCase()]),
  ];
  const sep = rng.pick(["+", " + ", " +"]);
  return `${rng.pick(["", " ", "   "])}${rng.shuffle(tokens).join(sep)}${rng.pick(["", " ", "\t"])}`;
}

test("property: normalizeHotkey 的合法组合经别名/大小写/空白变体仍得到同一规范键且幂等", () => {
  assertProperty(
    assert,
    "normalizeHotkey 变体不变",
    { runs: 250 },
    (rng) => aliasHotkey(pickCombo(rng), rng),
    (raw) => {
      const result = normalizeHotkey(raw);
      assert.equal(result.ok, true, `重放输入 ${JSON.stringify(raw)}`);
      assert.deepEqual(normalizeHotkey(result.hotkey), result, "规范形式应幂等");
      const tokens = result.hotkey.split("+");
      const modTokens = tokens.slice(0, -1);
      assert.ok(modTokens.length >= 1, "必须至少一个修饰键");
      assert.equal(new Set(modTokens).size, modTokens.length, "修饰键不重复");
      for (const mod of modTokens) assert.ok(MOD_NAMES.includes(mod), `未知修饰键 ${mod}`);
      const order = modTokens.map((m) => MOD_NAMES.indexOf(m));
      assert.deepEqual(
        order,
        [...order].sort((a, b) => a - b),
        "修饰键按 Ctrl/Alt/Shift 顺序",
      );
      assert.ok(tokens.at(-1) && !MOD_NAMES.includes(tokens.at(-1)), "末段是主键");
      return true;
    },
  );
});

test("property: normalizeHotkey 对任意字符串不抛，成功必可再规范化，失败码在白名单", () => {
  const alphabet = "cCoOnNtTrRlLaAhHiIsSfFwWiInNuU0123456789+ ,.;=/\\F12WinSpaceEscape\t";
  assertProperty(assert, "normalizeHotkey 任意输入", { runs: 300 }, gen.string(alphabet, 0, 28), (raw) => {
    const result = normalizeHotkey(raw);
    if (result.ok) {
      const again = normalizeHotkey(result.hotkey);
      assert.deepEqual(again, result);
    } else {
      assert.ok(HOTKEY_CODES.includes(result.code), `未知错误码 ${result.code}`);
    }
    return true;
  });
});

test("property: 热键录制器按任意松键顺序都恰好提交一次规范热键并复位", () => {
  assertProperty(
    assert,
    "reduceHotkeyRecord 松键顺序",
    { runs: 200 },
    (rng) => {
      const combo = pickCombo(rng);
      const events = [];
      const held = new Set();
      for (const mod of rng.shuffle(combo.mods)) {
        held.add(mod);
        events.push({
          kind: "down",
          key: MOD_KEYS[mod].key,
          id: MOD_KEYS[mod].id,
          ctrlKey: held.has("Ctrl"),
          altKey: held.has("Alt"),
          shiftKey: held.has("Shift"),
          metaKey: false,
        });
      }
      events.push({
        kind: "down",
        key: combo.main.key,
        id: combo.main.id,
        ctrlKey: held.has("Ctrl"),
        altKey: held.has("Alt"),
        shiftKey: held.has("Shift"),
        metaKey: false,
      });
      const releaseOrder = rng.shuffle([...combo.mods, "MAIN"]);
      for (const item of releaseOrder) {
        if (item === "MAIN") {
          events.push({
            kind: "up",
            key: combo.main.key,
            id: combo.main.id,
            ctrlKey: held.has("Ctrl"),
            altKey: held.has("Alt"),
            shiftKey: held.has("Shift"),
            metaKey: false,
          });
        } else {
          held.delete(item);
          events.push({
            kind: "up",
            key: MOD_KEYS[item].key,
            id: MOD_KEYS[item].id,
            ctrlKey: held.has("Ctrl"),
            altKey: held.has("Alt"),
            shiftKey: held.has("Shift"),
            metaKey: false,
          });
        }
      }
      return { canonical: combo.canonical, events };
    },
    ({ canonical, events }) => {
      let state = initialHotkeyRecord();
      const submits = [];
      for (const ev of events) {
        const step = reduceHotkeyRecord(state, ev);
        state = step.state;
        if (step.submit) submits.push(step.submit);
      }
      assert.deepEqual(submits, [canonical]);
      assert.deepEqual(state, initialHotkeyRecord(), "提交后状态应复位且后续松键不再提交");
      return true;
    },
  );
});

test("property: 多主键在松键前一律 single-key 且不提交；随机事件流不抛且提交必规范", () => {
  const eventGen = (rng) => {
    const keys = ["Control", "Alt", "Shift", "Meta", "u", "i", ",", ".", "F4", "Space", "Escape", "??"];
    const key = rng.pick(keys);
    return {
      kind: rng.pick(["down", "up"]),
      key,
      id: rng.bool(0.8) ? key : rng.pick(["id-a", "id-b"]),
      ctrlKey: rng.bool(),
      altKey: rng.bool(),
      shiftKey: rng.bool(),
      metaKey: rng.bool(0.15),
      repeat: rng.bool(0.15),
    };
  };
  assertProperty(assert, "reduceHotkeyRecord 随机事件", { runs: 200 }, gen.array(eventGen, 1, 14), (events) => {
    let state = initialHotkeyRecord();
    for (const ev of events) {
      const step = reduceHotkeyRecord(state, ev);
      assert.ok(step && typeof step.state === "object");
      const next = step.state;
      assert.equal(new Set(next.held).size, next.held.length, "held 不重复");
      assert.ok(Array.isArray(next.seen) && Array.isArray(next.mods));
      assert.equal(typeof hotkeyRecordLive(next), "string");
      if (step.submit) {
        const checked = normalizeHotkey(step.submit);
        assert.equal(checked.ok, true);
        assert.equal(step.submit, checked.hotkey, "提交值必须是规范形式");
        assert.deepEqual(next, initialHotkeyRecord(), "提交后状态复位");
      }
      state = next;
    }
    return true;
  });

  // 同一组合里追加第二个主键：error=single-key，直到全部松开重按之前不能提交。
  assertProperty(
    assert,
    "reduceHotkeyRecord 双主键不提交",
    { runs: 150 },
    (rng) => {
      const combo = pickCombo(rng);
      const second = rng.pick(MAIN_CASES.filter((m) => m.canonical !== combo.main.canonical));
      const mod = combo.mods[0];
      const modKey = MOD_KEYS[mod];
      const modFlags = { Ctrl: mod === "Ctrl", Alt: mod === "Alt", Shift: mod === "Shift" };
      return [
        {
          kind: "down",
          key: modKey.key,
          id: modKey.id,
          ...modFlags,
          ctrlKey: mod === "Ctrl",
          altKey: mod === "Alt",
          shiftKey: mod === "Shift",
          metaKey: false,
        },
        {
          kind: "down",
          key: combo.main.key,
          id: combo.main.id,
          ctrlKey: mod === "Ctrl",
          altKey: mod === "Alt",
          shiftKey: mod === "Shift",
          metaKey: false,
        },
        {
          kind: "down",
          key: second.key,
          id: second.id,
          ctrlKey: mod === "Ctrl",
          altKey: mod === "Alt",
          shiftKey: mod === "Shift",
          metaKey: false,
        },
      ];
    },
    (events) => {
      let state = initialHotkeyRecord();
      let submits = 0;
      for (const ev of events) {
        const step = reduceHotkeyRecord(state, ev);
        state = step.state;
        if (step.submit) submits += 1;
      }
      assert.equal(submits, 0);
      assert.equal(state.error, "single-key");
      return true;
    },
  );
});

test("property: parseScratchShotConfig 对任意 JSON 形状不抛、输出规范化且幂等", () => {
  const configGen = gen.oneOf(gen.json(2), (rng) => {
    const out = {};
    for (const key of ["enabled", "hotkey", "prompt", "pickPrompt", "prompts"]) {
      if (rng.bool(0.8)) out[key] = rng.pick([gen.json(2), gen.constant("x".repeat(4005))])(rng);
    }
    return out;
  });
  assertProperty(assert, "parseScratchShotConfig", { runs: 200 }, configGen, (raw) => {
    const parsed = parseScratchShotConfig(raw);
    assert.equal(typeof parsed.enabled, "boolean");
    assert.equal(typeof parsed.pickPrompt, "boolean");
    const hotkey = normalizeHotkey(parsed.hotkey);
    assert.equal(hotkey.ok, true);
    assert.equal(hotkey.hotkey, parsed.hotkey);
    const prompt = normalizePrompt(parsed.prompt);
    assert.equal(prompt.ok, true);
    assert.equal(prompt.prompt, parsed.prompt);
    const prompts = normalizeShotPrompts(parsed.prompts);
    assert.equal(prompts.ok, true);
    assert.deepEqual(prompts.prompts, parsed.prompts);
    assert.deepEqual(parseScratchShotConfig(parsed), parsed, "重复解析应稳定");
    return true;
  });
});

test("property: 提示词规范化与附加列表：空白/长度/大小写去重/幂等", () => {
  const longText = "长".repeat(MAX_PROMPT_LENGTH + 1);
  const promptGen = gen.oneOf(gen.json(2), gen.string("ab \n\t中", 0, 12), gen.constant(longText));
  assertProperty(assert, "normalizePrompt", { runs: 200 }, promptGen, (raw) => {
    const res = normalizePrompt(raw);
    if (res.ok) {
      assert.equal(typeof res.prompt, "string");
      assert.equal(res.prompt, res.prompt.trim());
      assert.ok(res.prompt.length > 0 && res.prompt.length <= MAX_PROMPT_LENGTH);
      assert.deepEqual(normalizePrompt(res.prompt), res, "规范化应幂等");
    } else {
      assert.ok(["empty", "too-long"].includes(res.code), `未知错误码 ${res.code}`);
    }
    return true;
  });

  const listItemGen = gen.oneOf(gen.string("aAbB \n", 0, 6), gen.constant(""), gen.constant(longText));
  assertProperty(
    assert,
    "normalizeShotPrompts",
    { runs: 200 },
    gen.oneOf(gen.json(2), gen.array(listItemGen, 0, 55), gen.array(listItemGen, 0, 6)),
    (raw) => {
      const res = normalizeShotPrompts(raw);
      if (res.ok) {
        assert.ok(Array.isArray(res.prompts) && res.prompts.length <= MAX_SHOT_PROMPTS);
        const lower = new Set(res.prompts.map((p) => p.toLowerCase()));
        assert.equal(lower.size, res.prompts.length, "不得有大小写重复项");
        for (const prompt of res.prompts) {
          assert.equal(typeof prompt, "string");
          assert.equal(prompt, prompt.trim());
          assert.ok(prompt.length > 0 && prompt.length <= MAX_PROMPT_LENGTH);
        }
        assert.deepEqual(normalizeShotPrompts(res.prompts), res, "规范化应幂等");
      } else {
        assert.ok(["empty", "too-long", "too-many"].includes(res.code), `未知错误码 ${res.code}`);
      }
      return true;
    },
  );

  const pool = ["Alpha", " alpha ", "ALPHA", "Beta", "beta ", " beta", "Gamma"];
  assertProperty(
    assert,
    "normalizeShotPrompts 去重保序",
    { runs: 150 },
    (rng) => Array.from({ length: rng.int(0, 8) }, () => rng.pick(pool)),
    (raw) => {
      const expected = [];
      for (const item of raw) {
        const checked = normalizePrompt(item);
        assert.equal(checked.ok, true);
        if (!expected.some((p) => p.toLowerCase() === checked.prompt.toLowerCase())) expected.push(checked.prompt);
      }
      const res = normalizeShotPrompts(raw);
      assert.equal(res.ok, true);
      assert.deepEqual(res.prompts, expected, "保留第一次出现的写法与顺序");
      return true;
    },
  );
});

test("property: applyConfigPatch 合法规范化/幂等、非法不改入参且错误码固定", () => {
  const longText = "长".repeat(MAX_PROMPT_LENGTH + 1);
  const arbitrary = gen.json(2);
  const patchGen = (rng) => {
    if (rng.bool(0.2)) return arbitrary(rng);
    const out = {};
    for (const key of ["enabled", "hotkey", "prompt", "pickPrompt", "prompts", "unknown"]) {
      if (!rng.bool(0.5)) continue;
      if (key === "enabled" || key === "pickPrompt") out[key] = rng.pick([true, false, "true", null]);
      else if (key === "hotkey")
        out[key] = rng.pick(["Ctrl+Shift+U", "ctrl + alt + ,", "Win+U", "U", "", "Alt+F4", "Ctrl+U+V"]);
      else if (key === "prompt") out[key] = rng.pick(["  翻译截图  ", "", longText]);
      else if (key === "prompts")
        out[key] = rng.pick([
          [],
          ["翻译", " 翻译 ", "Beta"],
          [longText],
          "bad",
          Array.from({ length: MAX_SHOT_PROMPTS + 1 }, (_, i) => `p${i}`),
        ]);
      else out[key] = rng.pick([1, "x", null]);
    }
    return out;
  };
  assertProperty(
    assert,
    "applyConfigPatch",
    { runs: 200 },
    (rng) => ({ current: parseScratchShotConfig(arbitrary(rng)), patch: patchGen(rng) }),
    ({ current, patch }) => {
      const before = JSON.stringify(current);
      const res = applyConfigPatch(current, patch);
      assert.equal(JSON.stringify(current), before, "不得修改入参配置");
      if (res.ok) {
        const c = res.config;
        assert.equal(typeof c.enabled, "boolean");
        assert.equal(typeof c.pickPrompt, "boolean");
        const h = normalizeHotkey(c.hotkey);
        assert.equal(h.ok, true);
        assert.equal(h.hotkey, c.hotkey);
        const p = normalizePrompt(c.prompt);
        assert.equal(p.ok, true);
        assert.equal(p.prompt, c.prompt);
        const ps = normalizeShotPrompts(c.prompts);
        assert.equal(ps.ok, true);
        assert.deepEqual(ps.prompts, c.prompts);
        assert.deepEqual(applyConfigPatch(c, patch), res, "同一 patch 再应用应幂等");
      } else {
        assert.ok(["hotkey", "prompt", "prompts"].includes(res.field));
        if (res.field === "hotkey") assert.ok(HOTKEY_CODES.includes(res.code));
        else assert.ok(["empty", "too-long", "too-many"].includes(res.code));
        assert.deepEqual(applyConfigPatch(current, patch), res, "非法 patch 结果确定");
      }
      return true;
    },
  );
});

test("property: 随手问启动清理真值表与 resetScratchDir 单项失败继续", () => {
  const ids = ["s-a", "s-b", "s-c", "s-d"];
  const liveGen = (rng) => (rng.bool(0.25) ? null : rng.shuffle(ids).slice(0, rng.int(0, ids.length)));
  const recordGen = (rng) => (rng.bool(0.25) ? null : { id: rng.pick(ids), paused: rng.bool() });
  assertProperty(
    assert,
    "planBootScratch",
    { runs: 300 },
    gen.tuple(gen.bool(), liveGen, recordGen),
    ([hosted, live, record]) => {
      let expected;
      if (!hosted) expected = "wipe";
      else if (live === null) expected = "defer";
      else if (!record) expected = "wipe";
      else if (record.paused) expected = "keep";
      else expected = live.includes(record.id) ? "keep" : "wipe";
      assert.equal(planBootScratch(hosted, live, record), expected);
      return true;
    },
  );
  assertProperty(assert, "bootScratch", { runs: 100 }, gen.bool(), (hosted) => {
    let resets = 0;
    bootScratch(
      hosted,
      () => {
        resets += 1;
      },
      () => {},
    );
    assert.equal(resets, hosted ? 0 : 1);
    return true;
  });

  const prevState = process.env.PI_WEB_STATE;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-scratch-plan-prop-"));
  process.env.PI_WEB_STATE = base;
  try {
    assertProperty(assert, "snapshotScratch", { runs: 40 }, gen.tuple(liveGen, recordGen), ([live, record]) => {
      fs.rmSync(base, { recursive: true, force: true });
      fs.mkdirSync(base, { recursive: true });
      if (record) writeScratchRecord(record);
      let resets = 0;
      snapshotScratch(
        live,
        () => {
          resets += 1;
        },
        () => {},
      );
      assert.equal(resets, planBootScratch(true, live, record) === "wipe" ? 1 : 0);
      return true;
    });

    const namesPool = ["a.txt", "b.txt", "c.txt", "d.txt"];
    assertProperty(
      assert,
      "resetScratchDir",
      { runs: 15 },
      (rng) => {
        const names = rng.shuffle(namesPool).slice(0, rng.int(1, namesPool.length));
        return { names, failing: names.filter(() => rng.bool(0.4)) };
      },
      ({ names, failing }) => {
        fs.rmSync(base, { recursive: true, force: true });
        const root = scratchRoot();
        fs.mkdirSync(root, { recursive: true });
        for (const name of names) fs.writeFileSync(path.join(root, name), "x");
        const failSet = new Set(failing);
        const logs = [];
        const called = [];
        const rm = (target) => {
          const baseName = path.basename(target);
          called.push(baseName);
          if (target === root) throw new Error("EPERM root locked");
          if (failSet.has(baseName)) throw new Error(`EBUSY ${baseName}`);
          fs.rmSync(target, { recursive: true, force: true });
        };
        resetScratchDir({ rm, log: (line) => logs.push(line) });
        for (const name of names) assert.ok(called.includes(name), `应尝试删除 ${name}`);
        for (const name of failing) {
          assert.ok(
            logs.some((l) => l.includes(name) && l.includes("EBUSY")),
            `失败项 ${name} 要写日志`,
          );
          assert.ok(fs.existsSync(path.join(root, name)), `删不掉的 ${name} 仍留着`);
        }
        for (const name of names.filter((n) => !failSet.has(n))) {
          assert.equal(fs.existsSync(path.join(root, name)), false, `其余项 ${name} 要删掉`);
        }
        assert.ok(
          logs.some((l) => l.includes("EPERM")),
          "根目录删不掉也要记日志",
        );
        assert.ok(fs.existsSync(scratchSessionsDir()) && fs.existsSync(scratchCwd()), "两个空目录照旧存在");
        return true;
      },
    );
  } finally {
    if (prevState === undefined) delete process.env.PI_WEB_STATE;
    else process.env.PI_WEB_STATE = prevState;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("property: 提示词模板解析对任意输入不抛、结果满足不变量且再解析稳定", () => {
  assertProperty(
    assert,
    "parsePromptTemplatesFile",
    { runs: 200 },
    gen.oneOf(gen.json(3), gen.array(gen.json(2), 0, 12)),
    (raw) => {
      const parsed = parsePromptTemplatesFile(raw);
      if (parsed === null) return true;
      assert.ok(Array.isArray(parsed));
      assert.ok(parsed.length <= MAX_TEMPLATES);
      const ids = new Set();
      for (const item of parsed) {
        assert.equal(typeof item.id, "string");
        assert.ok(item.id.trim().length > 0 && !ids.has(item.id));
        ids.add(item.id);
        assert.equal(typeof item.title, "string");
        assert.ok(item.title.length > 0 && item.title.length <= MAX_TEMPLATE_TITLE);
        assert.equal(typeof item.text, "string");
        assert.equal(item.text, item.text.trim());
        assert.ok(item.text.length > 0 && item.text.length <= MAX_TEMPLATE_TEXT);
        const checked = validateTemplateInput(item.title, item.text);
        assert.equal(checked.ok, true);
        assert.equal(checked.title, item.title);
        assert.equal(checked.text, item.text);
      }
      assert.deepEqual(parsePromptTemplatesFile(parsed), parsed, "解析结果再解析应稳定");
      return true;
    },
  );

  assertProperty(
    assert,
    "validateTemplateInput / fallbackTemplateTitle",
    { runs: 200 },
    gen.tuple(gen.json(2), gen.oneOf(gen.json(2), gen.constant("文".repeat(MAX_TEMPLATE_TEXT + 5)))),
    ([title, text]) => {
      const checked = validateTemplateInput(title, text);
      if (checked.ok) {
        assert.equal(typeof checked.title, "string");
        assert.ok(checked.title.length > 0 && checked.title.length <= MAX_TEMPLATE_TITLE);
        assert.equal(typeof checked.text, "string");
        assert.equal(checked.text, checked.text.trim());
        assert.ok(checked.text.length > 0 && checked.text.length <= MAX_TEMPLATE_TEXT);
      } else {
        assert.ok(["empty", "too-long", "too-many"].includes(checked.code));
      }
      if (typeof text === "string") {
        const fallback = fallbackTemplateTitle(text);
        assert.ok(fallback.length <= 12);
        assert.equal(fallback, fallback.trim());
        assert.equal(fallback, fallback.replace(/\s+/g, " "));
      }
      return true;
    },
  );
});

test("property: 待发截图落盘回读保真保序，坏文件永远回空数组", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-shot-pending-prop-"));
  try {
    const file = path.join(dir, "pending.json");
    const itemsGen = (rng) => {
      const n = rng.int(0, 5);
      const out = [];
      for (let i = 0; i < n; i += 1) {
        const imageCount = rng.int(1, 2);
        const images = [];
        for (let j = 0; j < imageCount; j += 1) {
          images.push({
            data: Buffer.from(rng.string("abcdefXYZ0123", 1, 24) + `-${i}-${j}`).toString("base64"),
            mimeType: rng.pick(["image/png", "image/jpeg"]),
          });
        }
        out.push({
          id: `pending-${i}-${rng.string("abcdef", 1, 8)}`,
          text: `问题 ${rng.string("abc def", 1, 16)}`.trim(),
          images,
        });
      }
      return out;
    };
    assertProperty(assert, "pending roundtrip", { runs: 20 }, itemsGen, (items) => {
      writePendingFile(file, items, () => {});
      assert.deepEqual(readPendingFile(file), items);
      return true;
    });
    assertProperty(
      assert,
      "pending corrupt",
      { runs: 20 },
      gen.string("[]{}0123456789abcdef\"':,\\ \n\t", 0, 80),
      (raw) => {
        fs.writeFileSync(file, raw, "utf8");
        const parsed = readPendingFile(file);
        assert.ok(Array.isArray(parsed) && parsed.length <= 50);
        for (const item of parsed) {
          assert.equal(typeof item.id, "string");
          assert.ok(item.id.length > 0);
          assert.equal(typeof item.text, "string");
          assert.ok(item.text.trim().length > 0);
          assert.ok(Array.isArray(item.images) && item.images.length > 0);
        }
        return true;
      },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 自检：固定 seed 的可复现性和失败输出（不依赖上面模块）。
test("property harness: 固定 seed 可复现，失败带 seed/run/value", () => {
  const genInt = gen.int(0, 100);
  const a = makeRng(123);
  const b = makeRng(123);
  assert.deepEqual([genInt(a), genInt(a), genInt(a)], [genInt(b), genInt(b), genInt(b)]);
  const failed = forAll({ seeds: [7], runs: 10 }, gen.constant(3), (v) => v === 2);
  assert.equal(failed.ok, false);
  assert.equal(failed.seed, 7);
  assert.equal(failed.run, 0);
  assert.equal(failed.value, 3);
  assert.match(describeFailure("check", failed), /seed=7 run=0 value=3/);
});
