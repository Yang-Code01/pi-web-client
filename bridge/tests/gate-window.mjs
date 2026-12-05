/**
 * #814 / spec #812 §4：审批闸挡下「开桌面窗口」的写法（任何模式，含 auto），
 * reason 引导改用 term_run；term_run 本身按 shell 工具判定（危险规则照常、只读被拒）。
 * 驱动方式同 gate-modes.mjs：假 pi 收集钩子，假 ctx.ui.confirm 记录要不要问。
 *
 *   node bridge/tests/gate-window.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import approvalGate from "../ext/approval-gate.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-window-"));
const allow = path.join(dir, "allow.json");
process.env.PI_WEB_ALLOW_FILE = allow;
const setMode = (mode, patterns = []) => fs.writeFileSync(allow, JSON.stringify({ mode, patterns }));

const handlers = {};
approvalGate({ on: (ev, fn) => (handlers[ev] = fn), getAllTools: () => [], registerTool: () => {} });
const asked = [];
const ctx = {
  cwd: dir,
  hasUI: true,
  ui: { confirm: async (title, message) => (asked.push(`${title} | ${message}`), false) },
};
const call = async (toolName, input = {}) => {
  asked.length = 0;
  const r = await handlers.tool_call({ toolName, input }, ctx);
  return { blocked: Boolean(r?.block), asked: asked.length > 0, reason: String(r?.reason ?? "") };
};
let n = 0;
let failed = false;
const expect = (got, want, label) => {
  const ok = got.blocked === want.blocked && got.asked === want.asked;
  if (!ok) failed = true;
  console.log(`${ok ? "  ok" : "  FAIL"} ${++n}  ${label}  (blocked=${got.blocked} asked=${got.asked})`);
  return ok;
};

console.log("开桌面窗口的写法：任何模式都挡下，reason 提 term_run（#814）");
setMode("auto");
{
  const startProcess = await call("bash", { command: "Start-Process notepad" });
  expect(startProcess, { blocked: true, asked: false }, "auto: Start-Process 挡下");
  if (!/term_run/.test(startProcess.reason)) {
    failed = true;
    console.log(`  FAIL ${n}  reason 提 term_run（实际：${startProcess.reason}）`);
  } else console.log(`  ok ${n}  reason 提 term_run: ${startProcess.reason.slice(0, 60)}…`);

  expect(
    await call("bash", { command: 'start "" "C:\\tools\\x.exe"' }),
    { blocked: true, asked: false },
    'auto: start "" 挡下',
  );
  expect(await call("bash", { command: "start notepad" }), { blocked: true, asked: false }, "auto: 裸 start 挡下");
  expect(
    await call("bash", { command: "cmd /c start notepad" }),
    { blocked: true, asked: false },
    "auto: cmd /c start 挡下",
  );
  expect(
    await call("bash", { command: "cmd.exe /c start calc" }),
    { blocked: true, asked: false },
    "auto: cmd.exe /c start 挡下",
  );
  expect(await call("bash", { command: "saps notepad" }), { blocked: true, asked: false }, "auto: saps 别名挡下");
  expect(
    await call("bash", { command: "Start-Process powershell -Verb RunAs" }),
    { blocked: true, asked: false },
    "auto: -Verb RunAs 挡下",
  );
  expect(
    await call("powershell", { command: "Start-Process foo" }),
    { blocked: true, asked: false },
    "auto: powershell 工具里也挡",
  );
  expect(
    await call("bash", { command: "foo && start bar" }),
    { blocked: true, asked: false },
    "auto: 链式里的 start 挡下",
  );

  // 别误伤：start 只是别人命令的参数时不开窗口。
  expect(await call("bash", { command: "npm start" }), { blocked: false, asked: false }, "auto: npm start 不挡");
  expect(
    await call("bash", { command: "npm run start" }),
    { blocked: false, asked: false },
    "auto: npm run start 不挡",
  );
  expect(
    await call("bash", { command: "git start-replay HEAD" }),
    { blocked: false, asked: false },
    "auto: git start-replay 不挡",
  );
  expect(
    await call("bash", { command: "systemctl start nginx" }),
    { blocked: false, asked: false },
    "auto: systemctl start 不挡",
  );
  expect(
    await call("bash", { command: "docker start web" }),
    { blocked: false, asked: false },
    "auto: docker start 不挡",
  );
}

setMode("ask");
expect(
  await call("bash", { command: "Start-Process notepad" }),
  { blocked: true, asked: false },
  "ask: Start-Process 挡下（不给审批卡）",
);
setMode("strict");
expect(await call("bash", { command: "start notepad" }), { blocked: true, asked: false }, "strict: start 挡下");
setMode("readonly");
expect(
  await call("bash", { command: "cmd /c start notepad" }),
  { blocked: true, asked: false },
  "readonly: cmd /c start 挡下",
);

console.log("脚本内容也扫：`Start-Process` 写进 .ps1 / .cmd 再执行，同样挡下");
const write = (name, body) => fs.writeFileSync(path.join(dir, name), body);
setMode("ask");
write("wrap.ps1", "Write-Host hi\nStart-Process notepad\n");
const wrapAbs = path.join(dir, "wrap.ps1");
expect(
  await call("bash", { command: `powershell -NoProfile -File ${wrapAbs}` }),
  { blocked: true, asked: false },
  "ask: -File 引用的 .ps1 里有 Start-Process 挡下（不给审批卡）",
);
expect(
  await call("powershell", { command: '& "./wrap.ps1"' }),
  { blocked: true, asked: false },
  "ask: powershell 工具里 & ./wrap.ps1 挡下",
);
write("run.cmd", "echo hi\nstart notepad\n");
expect(await call("bash", { command: "cmd /c run.cmd" }), { blocked: true, asked: false }, "ask: .cmd 里的 start 挡下");
// 缩进写法：`if … (` 换行后的 `  start` 是 .cmd 里最常见的样子，按列 0 锚定会漏。
write("indent.cmd", 'if "%1"=="" (\n  start notepad\n)\n');
expect(
  await call("bash", { command: "cmd /c indent.cmd" }),
  { blocked: true, asked: false },
  "ask: .cmd 里缩进的 start 也挡",
);
// 子目录里的脚本引用同目录的脚本：按引用者所在目录解析，不能只看 cwd。
fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
write("scripts/outer.ps1", ".\\inner.ps1\n");
write("scripts/inner.ps1", "Start-Process calc\n");
expect(
  await call("bash", { command: "powershell -File scripts/outer.ps1" }),
  { blocked: true, asked: false },
  "ask: 子目录脚本里的 .\\inner.ps1 按同目录解析",
);
write("outer.ps1", ".\\inner.ps1\n");
write("inner.ps1", "Start-Process calc\n");
expect(
  await call("bash", { command: "powershell -File outer.ps1" }),
  { blocked: true, asked: false },
  "ask: 脚本再引用脚本（嵌套一层）也挡",
);
fs.writeFileSync(
  path.join(dir, "u16.ps1"),
  Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Start-Process notepad\r\n", "utf16le")]),
);
expect(
  await call("bash", { command: "powershell -File u16.ps1" }),
  { blocked: true, asked: false },
  "ask: UTF-16LE（带 BOM）的 .ps1 也认得",
);

// 别误伤：干净的脚本、读不到的脚本、以及只是提到名字（不执行）的命令都放行。
write("clean.ps1", "Get-ChildItem | Sort-Object Name\n");
expect(
  await call("bash", { command: "powershell -File clean.ps1" }),
  { blocked: false, asked: false },
  "ask: 干净的 .ps1 放行",
);
expect(
  await call("bash", { command: "powershell -File not-there.ps1" }),
  { blocked: false, asked: false },
  "ask: 读不到的脚本跳过（不误拦）",
);
expect(
  await call("bash", { command: "git log --grep wrap.ps1" }),
  { blocked: false, asked: false },
  "ask: 只在参数里提到 .ps1、并不执行时放行",
);
// `./` 开头的引用不一定是要执行它：交给 git 比较同一样是参数。
expect(
  await call("bash", { command: "git diff -- ./wrap.ps1" }),
  { blocked: false, asked: false },
  "ask: git diff -- ./wrap.ps1（只是比较文件）放行",
);
setMode("readonly");
expect(
  await call("bash", { command: `powershell -File ${wrapAbs}` }),
  { blocked: true, asked: false },
  "readonly: 脚本里的开窗写法同样挡下",
);

console.log("term_run 按 shell 工具判定（#814）");
setMode("readonly");
expect(await call("term_run", { command: "ls" }), { blocked: true, asked: false }, "readonly: term_run 被拒");
setMode("ask");
expect(
  await call("term_run", { command: "rm -rf x" }),
  { blocked: true, asked: true },
  "ask: term_run 带 rm -rf 要确认",
);
expect(await call("term_run", { command: "ls" }), { blocked: false, asked: false }, "ask: term_run 普通命令不问");
// term_run 自己就是网页终端，reason 不能再把人引向 term_run。
const inTerm = await call("term_run", { command: "Start-Process notepad" });
expect(inTerm, { blocked: true, asked: false }, "ask: term_run 里开桌面窗口也挡");
const selfRef = inTerm.reason.includes("改用 term_run");
if (selfRef) failed = true;
console.log(`  ${selfRef ? "FAIL" : "ok"} ${++n}  term_run 的 reason 不自指改用它`);
setMode("auto");
expect(
  await call("term_run", { command: "rm -rf x" }),
  { blocked: false, asked: false },
  "auto: term_run 危险命令放行（与 bash 同口径）",
);

fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? "FAILED" : "PASS");
process.exit(failed ? 1 : 0);
