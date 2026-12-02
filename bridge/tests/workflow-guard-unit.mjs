/**
 * Unit: `bridge/ext/workflow-guard.ts` —— 工作流合约的注入与「认可 ≠ 跳过」软纠偏。
 *
 * 断言：系统提示词 section 只在有 hint 时注入；spec/tickets 步写源码才提醒且只提醒一次；
 * implement 步写源码不提醒；源码路径白名单不把 docs/.scratch/prototype 算进来；
 * hint 换步后允许再提醒一次；提醒是 display:false 的 custom_message + continue:true。
 *
 *   node --experimental-transform-types bridge/tests/workflow-guard-unit.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import workflowGuard, {
  NUDGE_TYPE,
  isSourcePath,
  needsNudge,
  nudgeText,
  readWorkflowHint,
  toolPath,
  workflowSection,
} from "../ext/workflow-guard.ts";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? ` — ${detail}` : ""}`);
};

const hint = (stepId = "spec") => ({
  workflow: "matt-main",
  workflowName: "Matt Pocock · 主流程",
  stepId,
  stepLabel: stepId === "spec" ? "写规格" : "实现",
  done: 2,
  total: 6,
  next: [{ id: "tickets", label: "拆成票" }],
  updatedAt: "2026-12-01T00:00:00.000Z",
});

// ---- 路径判定
check("web/src 算源码", isSourcePath("web/src/app.ts"));
check("Windows 绝对路径也算", isSourcePath(String.raw`C:\repo\bridge\src\index.ts`));
check("docs 不算", !isSourcePath("docs/spec.md"));
check(".scratch 不算", !isSourcePath(".scratch/x.ts"));
check("prototype 不算", !isSourcePath("web/prototype/x.ts"));
check("dist 不算", !isSourcePath("web/dist/assets/x.js"));
check("别的工程的 src/ 也算", isSourcePath("src/main.py"));
check("根目录的 Go 文件也算", isSourcePath("/home/u/proj/cmd/server.go"));
check("markdown 不算", !isSourcePath("README.md"));
check("node_modules 不算", !isSourcePath("node_modules/x/index.js"));
check("prototypes 不算", !isSourcePath("prototypes/demo.tsx"));
check("toolPath 认 path", toolPath({ path: "a.ts" }) === "a.ts");
check("toolPath 认 file_path", toolPath({ file_path: "b.ts" }) === "b.ts");
check("toolPath 不认空", toolPath({ path: "  " }) === "");

// ---- 触发条件
check("spec 写源码 → 提醒", needsNudge(hint("spec"), 1, false));
check("tickets 写源码 → 提醒", needsNudge(hint("tickets"), 1, false));
check("spec 没写 → 不提醒", !needsNudge(hint("spec"), 0, false));
check("已经提醒过 → 不提醒", !needsNudge(hint("spec"), 1, true));
check("implement 写源码 → 不提醒", !needsNudge(hint("implement"), 1, false));
check("没有 hint → 不提醒", !needsNudge(null, 1, false));

// ---- 文案
const section = workflowSection(hint("spec"));
check("section 带当前步", section.includes("写规格") && section.includes("spec"));
check("partial 时提示进度可能偏低", workflowSection({ ...hint("spec"), partial: true }).includes("可能偏低"));
check("非 partial 不提", !workflowSection(hint("spec")).includes("可能偏低"));
check("section 说明认可不等于跳过", section.includes("认可") && section.includes("不等于跳过"));
check("nudge 说明不假装完成", nudgeText(hint("spec")).includes("不要假装当前步已经完成"));

// ---- 读文件
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wf-guard-"));
const file = path.join(dir, "hint.json");
fs.writeFileSync(file, JSON.stringify(hint("spec")), "utf8");
check("readWorkflowHint 读得到", readWorkflowHint(file)?.stepId === "spec");
fs.writeFileSync(file, "{bad", "utf8");
check("坏 JSON → null", readWorkflowHint(file) === null);
check("没有文件 → null", readWorkflowHint(path.join(dir, "none.json")) === null);

// ---- 真的跑一遍钩子
fs.writeFileSync(file, JSON.stringify(hint("spec")), "utf8");
process.env.PI_WEB_WORKFLOW_FILE = file;
const handlers = {};
const pi = {
  on: (name, fn) => {
    handlers[name] = fn;
  },
};
workflowGuard(pi);
const options = { sections: {} };
await handlers.before_agent_start({ systemPromptOptions: options });
check("before_agent_start 注入 section", String(options.sections["pi-web-workflow"]).includes("写规格"));
await handlers.tool_call({ toolName: "write", input: { path: "web/src/a.ts" } });
const first = await handlers.agent_before_settle(
  { outcome: "completed", context: { canContinue: true }, entries: [{ type: "message" }] },
  { sessionManager: { getBranch() {} } },
);
const nudge = first?.entries?.find((e) => e.customType === NUDGE_TYPE);
check("settle 返回继续", first?.continue === true);
check("settle 追加隐藏消息", nudge?.display === false && String(nudge?.content).includes("工作流"));
const second = await handlers.agent_before_settle(
  { outcome: "completed", context: { canContinue: true }, entries: [] },
  { sessionManager: { getBranch() {} } },
);
check("同一步只提醒一次", second === undefined);

// 写源码计数按一次 agent 运行算：新一轮没写就不算
fs.writeFileSync(file, JSON.stringify({ ...hint("spec"), updatedAt: "2026-12-01T00:00:30.000Z" }), "utf8");
await handlers.before_agent_start({ systemPromptOptions: { sections: {} } });
await handlers.tool_call({ toolName: "write", input: { path: "src/a.ts" } });
await handlers.before_agent_start({ systemPromptOptions: { sections: {} } });
const fresh = await handlers.agent_before_settle(
  { outcome: "completed", context: { canContinue: true }, entries: [] },
  {},
);
check("上一轮写的源码不算到新一轮", fresh === undefined);

// 换步（updatedAt 变）后可以再提醒
fs.writeFileSync(file, JSON.stringify({ ...hint("tickets"), updatedAt: "2026-12-01T00:01:00.000Z" }), "utf8");
const options2 = { sections: {} };
await handlers.before_agent_start({ systemPromptOptions: options2 });
check("hint 换步后重新注入", String(options2.sections["pi-web-workflow"]).includes("tickets"));
await handlers.tool_call({ toolName: "edit", input: { path: "bridge/src/a.ts" } });
const third = await handlers.agent_before_settle(
  { outcome: "completed", context: { canContinue: true }, entries: [] },
  { sessionManager: { getBranch() {} } },
);
check("新步骤再提醒一次", third?.entries?.some((e) => e.customType === NUDGE_TYPE) === true);

fs.rmSync(dir, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} pass / ${failed.length} fail`);
process.exit(failed.length ? 1 : 0);
