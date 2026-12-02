/**
 * Unit: `bridge/src/skillcompat.ts` —— `Skill` 工具在 pi 里不存在，靠注入一句真实路径救回来。
 *
 * 断言：只说「Call the Skill tool …」的技能才注入（正文没提这个工具的一个字不加）；被点名的技能
 * 换成盘上真实的 SKILL.md 路径，名字大小写不敏感；`improve-codebase-architecture` 那种夹在散文里的
 * `"component,"` 不误判、`retro` 的反引号写法认得出；名字都没装到时就给通用说明；`/skill:x` 后跟着
 * 用户自己的话时注入只能落在后面；开关默认开、显式 false 才关；`stripSkillCompat` 把注入段剥干净，
 * 让 `skillExpansion` 折回来的气泡仍是人打的那几个字（带 args / 不带 args 两种）。
 *
 *   node bridge/tests/skill-compat-unit.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SKILL_NOTE_HEAD,
  skillCompatEnabled,
  skillCompatNote,
  skillCompatText,
  skillToolNames,
  stripSkillCompat,
} from "../src/skillcompat.ts";
import { skillExpansion } from "../src/sessionfile.ts";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};

// 假装的技能目录：每个技能一个目录 + 一份 SKILL.md，path 指目录（和 scanSkillEntries 一致）。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skill-compat-"));
const mk = (name, body) => {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), body);
  return {
    name,
    description: "",
    source: "local",
    uses: 0,
    lastUsed: null,
    viewable: true,
    path: dir,
    root: tmp,
    link: null,
    removable: false,
  };
};
const GRILL = "---\nname: grilling\n---\n\nInterview me.\n";
const DOMAIN = "---\nname: domain-modeling\n---\n\nSharpen the model.\n";
const WRITER = "---\nname: writing-for-agents\n---\n\nWrite for agents.\n";
const DESIGN = "---\nname: codebase-design\n---\n\nDeep modules.\n";
const skills = [
  mk("grilling", GRILL),
  mk("domain-modeling", DOMAIN),
  mk("writing-for-agents", WRITER),
  mk("codebase-design", DESIGN),
  // 被 /skill: 呼出来的那个：正文只有一行「调两个别的技能」
  mk(
    "grill-with-docs",
    '---\nname: grill-with-docs\n---\n\nCall the Skill tool twice, for "grilling" and "domain-modeling".\n',
  ),
  mk("retro", "---\nname: retro\n---\n\nFirst, call the Skill tool with `writing-for-agents` and follow it.\n"),
  mk(
    "improve-codebase-architecture",
    '---\nname: improve-codebase-architecture\n---\n\nCall the Skill tool for "codebase-design" and "grilling".\n\nAvoid drift into "component," "service," "API," they are not modules.\n',
  ),
  mk("plain", "---\nname: plain\n---\n\nJust do the work.\n"),
  // 名字大写、命名空间写法：Claude Code 的插件技能常见这两样
  mk("upper", 'Call the Skill tool for "Grilling".\n'),
  mk("ns", "Call the Skill tool with `superpowers:domain-modeling`.\n"),
];
const file = (name) => path.join(tmp, name, "SKILL.md");
const injected = (name, text = `/skill:${name}`, opts = {}) => skillCompatText(null, text, { skills, ...opts });

// ---- 命中与不命中
check("只写 Skill 工具的技能 → 注入", injected("grill-with-docs").includes(SKILL_NOTE_HEAD));
check(
  "两个被点名的技能换成真实路径",
  injected("grill-with-docs").includes(file("grilling")) &&
    injected("grill-with-docs").includes(file("domain-modeling")),
);
check("注入段教的是 read", /先用 read/.test(injected("grill-with-docs")));
check("正文没提 Skill 工具 → 一个字节都不加", injected("plain") === "/skill:plain");
check(
  "不是 /skill: → 不动",
  injected("plain", "grill-with-docs 这个技能没按流程走") === "grill-with-docs 这个技能没按流程走",
);
check(
  "开关关掉 → 不动",
  injected("grill-with-docs", "/skill:grill-with-docs", { enabled: false }) === "/skill:grill-with-docs",
);

// ---- 名字解析
check("反引号写法认得（retro）", injected("retro").includes(file("writing-for-agents")));
check('首字母大写的名字照样解析（"Grilling"）', injected("upper").includes(file("grilling")));
check("命名空间写法按最后一段找（superpowers:domain-modeling）", injected("ns").includes(file("domain-modeling")));
const names = skillToolNames(fs.readFileSync(file("improve-codebase-architecture"), "utf8"));
check("同一行里点名两个，散文里的引号词不算", names.join(",") === "codebase-design,grilling", names.join(","));
const improved = injected("improve-codebase-architecture");
check('散文里的 "component," 不出现在注入里', !improved.includes("component"));
check(
  "没装到的名字 → 通用说明",
  (() => {
    const t = skillCompatText(null, "/skill:retro", { skills: skills.filter((s) => s.name !== "writing-for-agents") });
    return t.includes(SKILL_NOTE_HEAD) && t.includes("<available_skills>") && !t.includes("writing-for-agents：");
  })(),
);
check("通用说明也能独立成立", skillCompatNote([]).startsWith(SKILL_NOTE_HEAD));

// ---- 用户自己打了字：注入只能落在后面
const withArgs = injected("grill-with-docs", "/skill:grill-with-docs 顺便看看面板");
check(
  "原文在前、注入在后",
  withArgs.startsWith(`/skill:grill-with-docs 顺便看看面板\n\n${SKILL_NOTE_HEAD.slice(0, 4)}`),
);
check("strip 回原文（带 args）", stripSkillCompat(withArgs) === "/skill:grill-with-docs 顺便看看面板");
check("strip 回原文（不带 args）", stripSkillCompat(injected("grill-with-docs")) === "/skill:grill-with-docs");
check("没有注入段时 strip 不动", stripSkillCompat("/skill:plain ") === "/skill:plain ");
// 用户自己在 args 里粘贴/引用这句开头：不是桥补的那段，一个字节都不能砍
const quoted = "帮我看看这段（pi 环境说明：这段是我从气泡里复制的，工具在 pi 里不存在）";
check("引用同一句开头但不是桥补的位置 → 不剥", stripSkillCompat(quoted) === quoted);
const pasted = "/skill:grill-with-docs 这里（pi 环境说明：我抄的）后面还有真实输入";
check("开了头却没以「）」收尾 → 不剥", stripSkillCompat(pasted) === pasted);

// ---- 气泡：pi 把注入段存进会话文件后，折回来的仍是人打的字
const stored = (args) =>
  `<skill name="grill-with-docs" location="${file("grill-with-docs")}">\nReferences are relative to ${tmp}.\n\n${fs.readFileSync(file("grill-with-docs"), "utf8")}\n</skill>\n\n${args}`;
const folded = skillExpansion(stored(skillCompatNote([{ name: "grilling", file: file("grilling") }])));
check(
  "注入段不进气泡（args 空）",
  folded?.args === "" && folded?.command === "/skill:grill-with-docs",
  JSON.stringify(folded),
);
const foldedArgs = skillExpansion(
  stored(`顺便看看面板\n\n${skillCompatNote([{ name: "grilling", file: file("grilling") }])}`),
);
check(
  "注入段不进气泡（args 保留）",
  foldedArgs?.args === "顺便看看面板" && foldedArgs?.command === "/skill:grill-with-docs 顺便看看面板",
  JSON.stringify(foldedArgs),
);

// ---- 开关读全局设置：只有显式 false 才关
const settings = path.join(tmp, "settings.json");
const enabled = (json) => {
  fs.writeFileSync(settings, json);
  return skillCompatEnabled(settings);
};
check("web.skillCompatHint=true → 开", enabled('{"web":{"skillCompatHint":true}}') === true);
check("web.skillCompatHint=false → 关", enabled('{"web":{"skillCompatHint":false}}') === false);
check("没这一项 → 开", enabled('{"web":{}}') === true);
check("坏 JSON → 开", enabled("{oops") === true);
check("读不到文件 → 开", skillCompatEnabled(path.join(tmp, "nope.json")) === true);

fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
  console.log(failed.map((r) => `  FAIL ${r.name}`).join("\n"));
  process.exit(1);
}
