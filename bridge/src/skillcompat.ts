/**
 * 技能正文里的 `Skill` 工具在 pi 里不存在。
 *
 * pi 没有 `Skill` 工具，「模型加载技能」唯一的动作是用 read 读 SKILL.md（同一件事在 `skills.ts` 的
 * `skillOfRead` 上面写过）。Claude Code 形态的技能把整个流程押在一句 `Call the Skill tool with "x"`
 * 上：`/skill:` 把正文原样塞进 user 消息后，对 pi 的模型这句话是空操作 —— 2026-11-30 的
 * 「skill 使用」会话里，`grill-with-docs`（正文只有这一行）就是这样被整个跳过的，模型直接开工改代码。
 *
 * 桥在把 prompt 交给 pi 的那一刻补一句 pi 能执行的话：把被点名的技能换成它们 SKILL.md 的真实路径。
 * 只救「正文提到 Skill 工具」的技能，别的技能一个字不加；`web.skillCompatHint === false` 可关。
 */
import fs from "node:fs";
import path from "node:path";
import { agentDir } from "./paths.ts";
import { scanSkillEntries, type SkillEntry } from "./skills.ts";

/** 注入段的开头。气泡折叠时靠它认出这一段并剥掉（`sessionfile.skillExpansion`）。 */
export const SKILL_NOTE_HEAD = "（pi 环境说明：";

/** `Call the Skill tool …` / `calls the Skill tool for …` —— Claude Code 的写法。 */
const SKILL_TOOL = /\bSkill\s+tool\b/i;

/** 注入段的指纹：开头那句里的「工具在 pi 里不存在」。`stripSkillCompat` 拿它确认尾部确实是桥补的那段。 */
const SKILL_NOTE_MARK = "工具在 pi 里不存在";

/**
 * 反引号或双引号里点名的技能名。只在提到 Skill 工具的那一行里找：`improve-codebase-architecture` 正文
 * 同一段还写着 `don't drift into "component," "service," "API,"`，靠「这个名字确实是个技能」再筛一道，
 * 那类词自然落空（带逗号的引号也匹配不上）。
 *
 * 大小写都收：Claude Code 的插件技能有写成 `"Grilling"` 的，只收小写会让 refs 恒为空、只剥一句通用说明。
 * `superpowers:brainstorming` 这种带命名空间的写法整段收下，解析时再按最后一段找（pi 的技能名没有命名空间）。
 */
const QUOTED_NAME = /[`"]([A-Za-z0-9][\w.:-]*)[`"]/g;

/** 一个技能正文里被 `Skill` 工具点名的技能名，按出现顺序去重。 */
export function skillToolNames(body: string): string[] {
  const out: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (!SKILL_TOOL.test(line)) continue;
    for (const m of line.matchAll(QUOTED_NAME)) if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/**
 * 注入的那一段。`refs` 是被点名、且盘上真有的技能；一个都没解析到时仍然给一句通用说明 ——
 * 正文既然提到了 Skill 工具，模型就有可能在它上面空转。
 */
export function skillCompatNote(refs: { name: string; file: string }[]): string {
  const head = `${SKILL_NOTE_HEAD}上面这份技能正文里的 \`Skill\` 工具在 pi 里不存在 —— pi 的「加载技能」就是用 read 工具读技能的 SKILL.md。`;
  if (!refs.length) {
    return `${head}正文要求调用别的技能时，按名字在系统提示词 <available_skills> 的 <location> 里找到那个文件，先用 read 读完再按它执行，读之前不要动手。）`;
  }
  const list = refs.map((r) => `- ${r.name}：${r.file}`).join("\n");
  return `${head}所以正文里的 \`Call the Skill tool …\` 等价于：现在先用 read 依次读完下面这些文件，再按它们执行，读之前不要动手。\n${list}）`;
}

/** 开关：全局 settings.json 的 `web.skillCompatHint`，默认开，只有显式 false 才关。 */
export function skillCompatEnabled(
  file = process.env.PI_WEB_SETTINGS_FILE ?? path.join(agentDir(), "settings.json"),
): boolean {
  try {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    return json?.web?.skillCompatHint !== false;
  } catch {
    // 读不到 / 坏 JSON：兜底照常开。打不开设置不该让这条提示静默失效。
    return true;
  }
}

/**
 * 交给 pi 的文本：`/skill:<name> …` 且该技能正文提到 Skill 工具时，在末尾补一段注入说明。
 *
 * 补在末尾而不是开头：pi 的 `_expandSkillCommand` 要求文本以 `/skill:` 开头，注入只能落在 args 里；
 * 落在最后也正好贴着模型要执行的下一句动作。技能扫描只在这条路径上发生（一次 `/skill:` 一次），
 * 几十个 SKILL.md 的小文件读，不值得再加一层缓存。
 */
export function skillCompatText(
  cwd: string | null,
  text: string,
  opts: { enabled?: boolean; skills?: SkillEntry[] } = {},
): string {
  // 前缀判断在前：这个方法挂在每一次 prompt 上，而开关要同步读一遍全局 settings.json。
  const m = /^\/skill:([^\s]+)/.exec(text);
  if (!m) return text;
  if (!(opts.enabled ?? skillCompatEnabled())) return text;
  const name = m[1];
  const skills = opts.skills ?? scanSkillEntries(cwd);
  const self = skills.find((s) => s.name === name);
  if (!self) return text;
  let body: string;
  try {
    body = fs.readFileSync(path.join(self.path, "SKILL.md"), "utf8");
  } catch {
    return text; // 读不到正文就没什么可判断的：原样交给 pi
  }
  if (!SKILL_TOOL.test(body)) return text;
  const refs: { name: string; file: string }[] = [];
  for (const ref of skillToolNames(body)) {
    const hit = findSkill(skills, ref);
    if (!hit || hit.name === name) continue;
    if (refs.some((r) => r.name === hit.name)) continue;
    refs.push({ name: hit.name, file: path.join(hit.path, "SKILL.md") });
  }
  return `${text.replace(/\s+$/, "")}\n\n${skillCompatNote(refs)}`;
}

/** 名字大小写不敏感；`ns:name` 先按整名找，找不到再按最后一段找。 */
function findSkill(skills: SkillEntry[], ref: string): SkillEntry | undefined {
  const want = ref.toLowerCase();
  const bare = want.includes(":") ? want.slice(want.lastIndexOf(":") + 1) : want;
  const same = (name: string) => name.toLowerCase();
  return skills.find((s) => same(s.name) === want) ?? skills.find((s) => same(s.name) === bare);
}

/**
 * 把注入段从一段文本尾部剥掉。`skillExpansion` 折 `/skill:` 时用它：气泡、标题、撤回匹配都该看到
 * 人打的那几个字，而不是桥补的那段。
 */
export function stripSkillCompat(text: string): string {
  const at = text.lastIndexOf(SKILL_NOTE_HEAD);
  if (at < 0) return text;
  const tail = text.slice(at);
  const before = text.slice(0, at);
  // 只在「整段确实是桥补的」时剥：三个条件都命中才算 —— 指纹在、以 `）` 收尾、前面正好是桥拼的那个
  // 空行边界。用户在 args 里粘贴或引用这句开头时（聊天里讨论这条提示就会发生），后面的真实输入
  // 不该被静默砍掉。
  if (!tail.includes(SKILL_NOTE_MARK) || !tail.trimEnd().endsWith("）") || !before.endsWith("\n\n")) return text;
  return before.replace(/\s+$/, "");
}
