/**
 * 快捷键纯策略模块单测（无 DOM）：动作表与分组、平台出厂默认、组合键合法性、绑定迁移与保存语义。
 *
 *   node --experimental-strip-types --test web/tests/shortcut-model-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { runShortcutAction } from "../src/shortcut-actions.ts";
import {
  SHORTCUT_ACTIONS,
  SHORTCUT_GROUPS,
  defaultBindings,
  isMacPlatform,
  shortcutAllowed,
  keyLabel,
  comboFromEvent,
  comboHasCommandModifier,
  comboRejection,
  isShortcutActionId,
  bindCombo,
  clearBinding,
  serializeBindings,
  parseBindings,
  actionForCombo,
} from "../src/shortcut-model.ts";

test("动作表：20 个动作按三组顺序排列，笔记改叫笔记，新增顶栏按钮都在", () => {
  assert.deepEqual(
    SHORTCUT_GROUPS.map((g) => g.label),
    ["会话与面板", "顶栏工具", "输入与设置"],
  );
  const ids = SHORTCUT_ACTIONS.map((a) => a.id);
  for (const want of ["scratch", "notes", "peer", "jira", "mail", "ssh", "hotdeploy", "trash"]) {
    assert.ok(ids.includes(want), `缺动作 ${want}`);
  }
  assert.equal(SHORTCUT_ACTIONS.find((a) => a.id === "notes")?.label, "笔记");
  const groups = SHORTCUT_ACTIONS.map((a) => a.group);
  assert.deepEqual([...new Set(groups)], ["panel", "topbar", "input"]);
  assert.equal(ids.length, 20);
  assert.equal(new Set(ids).size, 20);
  // Esc「逐层关闭弹层」是固定行为，不在可绑动作表里
  assert.equal(isShortcutActionId("esc"), false);
  assert.ok(!SHORTCUT_ACTIONS.some((a) => a.label.includes("逐层关闭弹层")));
});

test("平台默认：Mac 与其它平台各一份，新动作不绑键，笔记固定 Ctrl+Shift+B", () => {
  const mac = defaultBindings("mac");
  assert.equal(mac.look, "meta+,");
  assert.equal(mac.filesearch, "meta+k");
  assert.equal(mac.sessions, "ctrl+meta+s");
  assert.equal(mac.interrupt, "meta+.");
  assert.equal(mac.notes, "ctrl+shift+b");
  for (const id of ["scratch", "peer", "jira", "mail", "ssh", "hotdeploy", "trash"]) assert.equal(mac[id], "");
  const other = defaultBindings("other");
  assert.equal(other.look, "ctrl+,");
  assert.equal(other.filesearch, "ctrl+k");
  assert.equal(other.sessions, "ctrl+alt+s");
  assert.equal(other.interrupt, "ctrl+.");
  assert.equal(other.notes, "ctrl+shift+b");
  assert.equal(isMacPlatform("MacIntel"), true);
  assert.equal(isMacPlatform("Win32"), false);
});

test("组合键合法性：要带 Ctrl/Alt/Meta 或裸 F2–F10；浏览器保留键拒绝", () => {
  assert.equal(shortcutAllowed("ctrl+shift+k"), true);
  assert.equal(shortcutAllowed("meta+,"), true);
  assert.equal(shortcutAllowed("f4"), true);
  assert.equal(shortcutAllowed("a"), false);
  assert.equal(shortcutAllowed("ctrl+w"), false);
  assert.equal(shortcutAllowed("f5"), false);
  assert.equal(shortcutAllowed("alt+f4"), false);
  assert.equal(keyLabel("ctrl+shift+b"), "Ctrl+Shift+B");
  assert.equal(keyLabel("ctrl+,"), "Ctrl+,");
  assert.deepEqual(
    comboFromEvent({ key: "K", ctrlKey: true, altKey: false, shiftKey: true, metaKey: false }),
    "ctrl+shift+k",
  );
  assert.equal(comboFromEvent({ key: "Control", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }), null);
});

test("组合键被拒原因：保留键与少键分开，合法返回 null", () => {
  assert.equal(comboRejection("ctrl+w"), "reserved");
  assert.equal(comboRejection("f5"), "reserved");
  assert.equal(comboRejection("a"), "key");
  assert.equal(comboRejection("enter"), "key");
  assert.equal(comboRejection("ctrl+shift+k"), null);
  assert.equal(comboRejection("f4"), null);
});

test("动作分发表：20 个 id 各调自己的处理函数，未知 id 静默忽略", () => {
  const calls = [];
  const handlers = Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a.id, () => calls.push(a.id)]));
  for (const a of SHORTCUT_ACTIONS) runShortcutAction(a.id, handlers);
  assert.deepEqual(
    calls,
    SHORTCUT_ACTIONS.map((a) => a.id),
  );
  runShortcutAction("esc", handlers);
  runShortcutAction("not-an-action", handlers);
  assert.equal(calls.length, SHORTCUT_ACTIONS.length);
});

test("输入框聚焦时的触发规则：带 Ctrl/Alt/元键 的组合算命令，裸 F 键或只有 Shift 不算", () => {
  assert.equal(comboHasCommandModifier("ctrl+shift+k"), true);
  assert.equal(comboHasCommandModifier("meta+k"), true);
  assert.equal(comboHasCommandModifier("shift+meta+k"), true);
  assert.equal(comboHasCommandModifier("alt+f2"), true);
  assert.equal(comboHasCommandModifier("shift+f2"), false);
  assert.equal(comboHasCommandModifier("f4"), false);
});

test("冲突转移：新动作抢走已被占用的组合，旧动作变空；清掉就是空", () => {
  const base = defaultBindings("other");
  const next = bindCombo(base, "scratch", "ctrl+k");
  assert.equal(next.scratch, "ctrl+k");
  assert.equal(next.filesearch, "");
  assert.equal(clearBinding(next, "scratch").scratch, "");
  assert.notEqual(clearBinding(next, "scratch"), next);
  assert.equal(actionForCombo(next, "ctrl+k"), "scratch");
  assert.equal(actionForCombo(next, "ctrl+shift+z"), null);
});

test("保存/读取：完整映射保存；旧版部分映射与默认合并；全部清空刷新后仍全空", () => {
  const other = defaultBindings("other");
  // 旧版：只存用户改过的键（部分映射）→ 和出厂默认合并
  const migrated = parseBindings(JSON.stringify({ notes: "ctrl+shift+b", filesearch: "ctrl+shift+f" }), "other");
  assert.equal(migrated.filesearch, "ctrl+shift+f");
  assert.equal(migrated.look, "ctrl+,");
  assert.equal(migrated.scratch, "");
  // 没存过 → 全套默认
  assert.deepEqual(parseBindings(null, "mac"), defaultBindings("mac"));
  assert.deepEqual(parseBindings("{broken", "other"), other);
  // 旧版「全部清空」留下的 {} 按全空迁移，默认键不复活
  assert.deepEqual(parseBindings("{}", "other"), Object.fromEntries(Object.keys(other).map((k) => [k, ""])));

  // 新格式：完整映射（每个动作都有键，空串表示未绑）
  const cleared = Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a.id, ""]));
  const saved = serializeBindings(cleared);
  assert.deepEqual(parseBindings(saved, "other"), cleared);
  assert.deepEqual(parseBindings(saved, "mac"), cleared);

  // 改一个键后存下来，其它空值保持空（不会把默认键补回来）
  const edited = bindCombo(cleared, "peer", "ctrl+shift+p");
  const round = parseBindings(serializeBindings(edited), "other");
  assert.equal(round.peer, "ctrl+shift+p");
  assert.equal(round.look, "");
  // 非法组合读回时丢弃
  const bad = parseBindings(JSON.stringify({ ...cleared, peer: "ctrl+w" }), "other");
  assert.equal(bad.peer, "");
});
