/**
 * 「交给 agent」的正文前缀（bug 记录 / AI 出错记录共用）。
 *
 * 诊断类记录交出去时，常想让 agent 先按诊断流程走：勾上就在**开头**放
 * `/skill:diagnosing-bugs` —— `web/src/skill.ts` 与 pi 都只认开头那一段
 * （`/^\s*\/skill:(\S+)/`），后面空一行再接正文，标题和原话照旧是正文的开头几行。
 *
 * 只拼字符串、不读 DOM / localStorage：`web/tests/handoff-skill-unit.mjs` 直接盯边界。
 */
export const HANDOFF_SKILL = "diagnosing-bugs";

/** 勾没勾技能：跟着用户走，下次打开菜单还是上次那个选择。 */
const HANDOFF_SKILL_KEY = "pi.notes.handoffSkill";

export function handoffSkillOn(): boolean {
  try {
    return localStorage.getItem(HANDOFF_SKILL_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberHandoffSkill(on: boolean): void {
  try {
    localStorage.setItem(HANDOFF_SKILL_KEY, on ? "1" : "0");
  } catch {
    /* 存不了就下次默认关 */
  }
}

/** 勾了技能就把命令放开头；没勾原样返回（不 trim、不改正文一个字符）。 */
export function handoffWithSkill(text: string, useSkill: boolean): string {
  return useSkill ? `/skill:${HANDOFF_SKILL}\n\n${text}` : text;
}

/**
 * 「交给 agent → 新开一个会话」时预填进名字框的那个名字。
 *
 * 笔记直接用标题（用户报的就是这条：交出去时名字框该是标题，不该是空的）；「AI 出错记录」那份正文
 * 没有单独的标题，取第一行有内容的（去掉 `##` 记号，剩下「某工具失败 · 3 次」这种）。
 *
 * 不在这里截长度：笔记标题上限 200（`bridge/src/notes.ts:54`），新会话名字框按 120 个 UTF-16 码元
 * 截（`app.ts` 的 `nameField.maxLength`，桥 `sessions.ts:1409` 也是 `name.length > 120` 就拒）；
 * 切点正好落在代理对中间时那边少收一个，不会留半个 emoji。桥只在「没给名字、自己从首条消息
 * 取」时才 `slice(0, 40)`（`bridge/src/sessions.ts:1183`），显式传进来的 name 不截。
 */
export function handoffSessionName(title: string | null | undefined, text: string): string {
  return (
    ((title ?? "").trim() ||
      text
        .split("\n")
        .map((line) => line.replace(/^#+\s*/, "").trim())
        .find(Boolean)) ??
    ""
  );
}
