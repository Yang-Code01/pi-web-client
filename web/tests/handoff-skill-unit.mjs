/**
 * 「交给 agent → 用 /skill:diagnosing-bugs」的前缀拼接。
 *
 * 这张票的入口是 bug 记录底下的「交给 agent ▾」：两个出口（预填当前会话 / 新开会话）共用同一个勾选，
 * 勾上就得让输入框里那段话**以** `/skill:diagnosing-bugs` 开头 —— pi 只认开头这一段
 * （`web/src/skill.ts` 的 `/^\s*\/skill:(\S+)/`），前缀不在开头等于没勾。
 *
 * Run: node --experimental-transform-types web/tests/handoff-skill-unit.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { HANDOFF_SKILL, handoffWithSkill } from "../src/notes/handoff.ts";

const TEXT = "## 记录面板截图 bug\n待处理 · 2026-12-05 20:36\n\n打开记录面板，当鼠标…";

test("没勾：原样返回，一个字符都不动", () => {
  assert.equal(handoffWithSkill(TEXT, false), TEXT);
});

test("勾了：命令在开头，正文跟在空行之后（不把标题行粘在命令后面）", () => {
  const out = handoffWithSkill(TEXT, true);
  assert.ok(out.startsWith(`/skill:${HANDOFF_SKILL}\n\n`), out.slice(0, 80));
  assert.ok(out.endsWith(TEXT), "正文被改过了");
  // pi / web 用的是同一条判定：开头那段必须能匹配出技能名。
  assert.equal(/^\s*\/skill:(\S+)/.exec(out)?.[1], HANDOFF_SKILL);
});

test("导出的名字就是 diagnosing-bugs（写成 diagnosing-bus 之类的缩写就不算这个技能）", () => {
  assert.equal(HANDOFF_SKILL, "diagnosing-bugs");
});
