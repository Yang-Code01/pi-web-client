/**
 * Approval gate for pi-web-client.
 *
 * pi has no built-in tool approval (docs/security.md), so the bridge starts pi
 * with `-e <this file>` and answers the confirm dialogs over RPC
 * (extension_ui_request → extension_ui_response). Only risky calls stop for
 * approval; everything else runs untouched (DECISIONS D1).
 *
 * Event shape (dist/core/extensions/types.d.ts): { toolCallId, toolName, input }.
 * A throwing handler blocks the tool — this gate is fail-closed by design.
 *
 * stdout belongs to the RPC protocol: log with console.error only.
 */
import fs from "node:fs";
import path from "node:path";
import { currentBranch, grantAllows, type AutoGrant } from "./grant-match.ts";
import { PEER_READ_ONLY_TOOLS, peerAllowedRoots, peerGateDecision } from "../src/peer-mcp-policy.ts";

const SHELL_TOOLS = new Set([
  "bash",
  "powershell",
  "shell",
  "run_command",
  "execute",
  "exec",
  "terminal",
  "term_run",
  "mcp__ssh__ssh_exec",
  "mcp__ssh__ssh_action",
]);
const WRITE_TOOLS = new Set(["write", "edit", "multiedit", "apply_patch", "create_file", "str_replace"]);
/** SSH MCP 里会写远程文件的工具：默认模式下也要审批（目标不在本地 cwd 里，不走本地路径那条规则）。 */
const SSH_WRITE_TOOLS = new Set(["mcp__ssh__ssh_write_file", "mcp__ssh__ssh_upload"]);
/**
 * SSH MCP 里改远程文件 / 改 SSH 配置的工具：默认模式下也要审批。
 * detail 只带安全的摘要（绝不带 password / sudoPassword）。
 */
const SSH_MUTATE_TOOLS: Record<string, string> = {
  mcp__ssh__ssh_mkdir: "在远程服务器上新建目录",
  mcp__ssh__ssh_rename: "重命名远程文件",
  mcp__ssh__ssh_delete_file: "删除远程文件",
  mcp__ssh__ssh_chmod: "改远程文件权限",
  mcp__ssh__ssh_save_command: "保存 SSH 自定义命令",
  mcp__ssh__ssh_delete_command: "删除 SSH 自定义命令",
  mcp__ssh__ssh_save_server: "修改 SSH 服务器清单",
  mcp__ssh__ssh_delete_server: "删除 SSH 服务器",
  mcp__ssh__ssh_detect_os: "探测并改写服务器系统类型",
};
const COMPOUND = /[;&|`<>\r\n]|\$\(/;

// #814 / spec #812 §4：这些写法会在桌面上弹命令行窗口（抢焦点、打断输入），审批卡解决不了
// —— 就算人点了「允许」，窗口照样弹出来。所以任何模式（含 auto）都直接挡下，reason 引导
// 改用 term_run（网页终端标签，不开窗口；需要管理员权限用 term_run 的 admin:true）。
// `start` 只在它自己是一条命令（行首、; & | ( 之后、或 cmd /c 之后）时算开窗口：
// `npm start`、`systemctl start nginx`、`docker start web` 里它是别人的参数，不碰。
const WINDOW_PATTERNS: RegExp[] = [
  /\bStart-Process\b/i,
  /(^[ \t]*|[;&|(]\s*)saps\s/im,
  // 行首允许缩进：`.cmd` 里 `if … (` 换行后的 `  start notepad`、`.ps1` 里缩进写的 `start` 都是常见写法。
  // 只放 `[ \t]` 不放 `\s`：`npm start` 那种行首是别的词，本来就不会命中。
  /(^[ \t]*|[;&|(]\s*|\/c\s+"?\s*)start(\s|")/im,
  /-Verb\s+RunAs\b/i,
];
// 这两句注定一起变，只写一份：拦下命令与拦下脚本的 reason 都要把人引到 term_run。
const TERM_RUN_ADVICE = "改用 term_run 在网页终端里跑；需要管理员权限用 term_run 的 admin:true。";
const WINDOW_BLOCK_REASON = `这条命令会在桌面上弹出命令行窗口（抢焦点、打断输入）。${TERM_RUN_ADVICE}`;
// term_run 自己就是网页终端：再劝一次「改用 term_run」是自指，话说成「别在这儿再开一个」。
const WINDOW_BLOCK_REASON_IN_TERM_RUN = "term_run 里也别再开桌面窗口（抢焦点、打断输入）。要在桌面开窗口，让人自己点。";
// 闸门原来只看命令文本，`Start-Process` 写进脚本再 `powershell -File x.ps1` 就绕过去了 ——
// 2026-12-05 实测：agent 为自测控制台记录器就这么干了三次，每次都弹出真的窗口。
// 所以命令里引用了脚本文件时，把文件内容按同一组模式再扫一遍；脚本里再引用的脚本也跟着扫
// （深度 / 文件数有上限，避免一条命令读掉整个仓库）。读不到的文件跳过：它本来也跑不起来，
// 拿 IO 错误当「危险」只会误伤。
const SCRIPT_REF =
  /"([^"]+\.(?:ps1|psm1|cmd|bat|sh))"|'([^']+\.(?:ps1|psm1|cmd|bat|sh))'|([^\s'"`;|&<>()]+\.(?:ps1|psm1|cmd|bat|sh))(?![-\w])/gi;
const SCRIPT_SCAN = { files: 8, bytes: 256 * 1024, depth: 3 };

interface ScriptRef {
  ref: string;
  index: number;
}
/** 脚本里的一处命中：命令里的原写法、行号、那一行原文。 */
interface ScriptHit {
  file: string;
  line: number;
  text: string;
}
interface ScriptLine {
  line: number;
  text: string;
}

const SHELL_PATTERNS: { re: RegExp; why: string }[] = [
  { re: /(^|[\s;&|(])(rm|rmdir|del|erase|unlink)\s+/i, why: "删除文件" },
  { re: /(^|[\s;&|(])(mv|move|ren|rename)\s+/i, why: "移动/重命名文件" },
  // `git -C <检出> push`：自动评审在 worktree 里做事，带 -C 的推必须照样弹卡（只认裸 `git push`
  // 等于给「换个写法推」留后门）。`-C` 可以重复写（git 自己就接受 `git -C . -C . push`），所以是 `*` 不是 `?`。
  { re: /\bgit(?:\s+-C\s+(?:'[^']*'|"[^"]*"|\S+))*\s+push\b/i, why: "推送到远端" },
  // GitHub 通道（#661）：建 PR 是 AI 的本职活，不拦；把代码合进 main 是人的决定。
  // 只拦一条等于留个后门，所以三条路都拦：① `gh pr merge`，含 `gh -R a/b pr merge 1`
  // 这类全局参数插在中间的写法（`gh` 与 `pr`、`pr` 与 `merge` 之间都是 `[^\n]*`）；
  // ② REST 的 `…/pulls/N/merge` 与并分支的 `…/merges`；③ GraphQL 的 mergePullRequest /
  // enqueuePullRequest（合并队列）/ enablePullRequestAutoMerge（自动合并 = 稍后合）。
  // 按行匹配是对的：一条 shell 命令里的换行只可能是引号内或反斜杠续行，续行在 riskOf 里先接回去。
  { re: /\bgh\b[^\n]*\bpr\b[^\n]*\bmerge\b/i, why: "合并 PR" },
  {
    re: /\bgh\s+api\b[^\n]*(\/merges?\b|mergePullRequest|enqueuePullRequest|enablePullRequestAutoMerge)/i,
    why: "合并 PR（走 API）",
  },
  { re: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s)/i, why: "丢弃工作区改动" },
  { re: /(curl|wget)[^|;]*\|\s*(sudo\s+)?(ba|z|fi)?sh\b/i, why: "把网络内容直接喂给 shell" },
  { re: /\b(npm|pnpm|yarn|bun)\s+(i|install|add|remove|uninstall)\b/i, why: "安装/卸载依赖" },
  { re: /\b(pip|pip3|uv)\s+(install|uninstall)\b/i, why: "安装/卸载 Python 包" },
  {
    re: /\b(winget|choco|scoop|apt|apt-get|brew)\s+(install|remove|uninstall|upgrade)\b/i,
    why: "用系统包管理器装东西",
  },
  { re: /\bsudo\b/i, why: "提权" },
  { re: /\b(Remove-Item|Format-Volume|Stop-Computer|shutdown|reg\s+delete)\b/i, why: "破坏性系统命令" },
  { re: /\bgit\s+(remote\s+(set-url|add)|config\s+--global)\b/i, why: "改 git 远端/全局配置" },
];

type Mode = "readonly" | "strict" | "ask" | "auto";

/**
 * Tools that only look (#29). Read-only mode is a whitelist: these, the web's question tools, and
 * any tool whose own annotations say `readOnlyHint: true` (MCP servers declare it). Everything else —
 * MCP tools without the hint, extension tools, unknown names — is blocked, not waved through.
 * `codemode` itself is allowed: the tools its script calls come through this hook one by one
 * (pi passes them as nested tool calls with `parentToolCallId`, agent-session.js), so a write
 * inside a script is still stopped.
 */
const READ_ONLY_TOOLS = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "tool_search",
  "codemode",
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
  ...PEER_READ_ONLY_TOOLS,
  // #86：随手问要能查天气/查文档。这几个只往网上看，不碰本地磁盘；代价是它们会把参数
  // （可能是从本机文件里读到的内容）发给外部服务 —— 这是「联网」本身的含义，不是漏洞。
  "web_search",
  "fetch_content",
  "source_check",
  "get_search_content",
  // 邮箱的「看」：列账号、列信、读一封、看内嵌图。它们不往本地写东西，只把远端内容拉进来，
  // 和 web_search 同类。取附件会落盘、发信会对外说话，都不在这张白名单里。
  "mail_accounts",
  "mail_list",
  "mail_read",
  "mail_image",
  // SSH 的「看」：列服务器、读文件、下载、列目录、仪表盘、监视快照、操作记录；
  // 执行命令 / 写远程文件 / 上传 / 改配置不在这张白名单里。
  "mcp__ssh__ssh_servers",
  "mcp__ssh__ssh_read_file",
  "mcp__ssh__ssh_download",
  "mcp__ssh__ssh_list_files",
  "mcp__ssh__ssh_list_drives",
  "mcp__ssh__ssh_dashboard",
  "mcp__ssh__ssh_monitor",
  "mcp__ssh__ssh_activity",
]);
const ASK_TOOLS = new Set(["question", "questionnaire", "ask_user_question", "ask_user"]);

function readOnlyHint(pi: any, toolName: string): boolean {
  try {
    const tool = (pi.getAllTools?.() ?? []).find((t: any) => t?.name === toolName);
    return tool?.annotations?.readOnlyHint === true;
  } catch {
    return false;
  }
}

/** `{patterns, mode, handoffPath}` per session; re-read on every call so the web button applies immediately. */
function readAllow(): { patterns: string[]; mode: Mode; handoffPath: string | null; auto: AutoGrant | null } {
  const file = process.env.PI_WEB_ALLOW_FILE;
  if (!file) return { patterns: [], mode: "ask", handoffPath: null, auto: null };
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const mode: Mode = ["readonly", "strict", "ask", "auto"].includes(data.mode) ? data.mode : "ask";
    // D462：自动评审运行期间的限时授权。形状与判定都在 ./grant-match.ts（零依赖、可单测）。
    const raw = data?.auto;
    const auto: AutoGrant | null =
      raw && typeof raw === "object"
        ? {
            branch: String(raw.branch ?? ""),
            pr: Number(raw.pr) || 0,
            repo: String(raw.repo ?? ""),
            slug: String(raw.slug ?? ""),
            expiresAt: Number(raw.expiresAt) || 0,
          }
        : null;
    return {
      patterns: Array.isArray(data.patterns) ? data.patterns.map(String) : [],
      mode,
      handoffPath: typeof data.handoffPath === "string" && data.handoffPath ? data.handoffPath : null,
      auto,
    };
  } catch {
    return { patterns: [], mode: "ask", handoffPath: null, auto: null };
  }
}

/**
 * 日志里的命令摘要：抹掉 URL 里的凭据段与 GitHub 令牌。
 *
 * 闸门会把「放过了什么」写进 stderr（`pi` 子进程的日志），而命令里可能带着
 * `https://x-access-token:ghp_xxx@github.com/…` —— 原样写出去等于把令牌抄进日志。
 * 只用于日志，判定永远用完整命令（截断/改写会让判据失真）。
 */
function redactForLog(cmd: string): string {
  return String(cmd ?? "")
    .replace(/\/\/[^\s/@]*@/g, "//***@")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, "***")
    .slice(0, 80);
}

function shellCommand(input: Record<string, unknown>): string {
  for (const key of ["command", "cmd", "script", "code"]) {
    const v = input[key];
    if (typeof v === "string") return v;
  }
  return "";
}

/** 文本里出现的脚本路径（带引号 / 裸写法都认，Windows 反斜杠与 POSIX 斜杠一视同仁）。 */
function scriptRefsIn(text: string): ScriptRef[] {
  const out: ScriptRef[] = [];
  SCRIPT_REF.lastIndex = 0;
  for (let m = SCRIPT_REF.exec(text); m; m = SCRIPT_REF.exec(text)) {
    out.push({ ref: String(m[1] ?? m[2] ?? m[3] ?? ""), index: m.index });
  }
  SCRIPT_REF.lastIndex = 0;
  return out.filter((hit) => hit.ref);
}

// 只扫「被执行」的脚本：`git log --grep wrap.ps1`、`ls *.ps1` 这种只是提到名字，
// 扫它等于把旁边随便一个带开窗写法的脚本当成命令内容。能执行的位置就下面几种。
// 不按「以 ./ 开头」泛判：`git diff -- ./tools/x.ps1` 也是 ./ 开头，那只是把文件交给 git 比。
const EXEC_PREFIX = /(?:^|[\s;&|(])(?:-File|-f|\/c|-c|call|source|powershell|pwsh|cmd|bash|sh)(?:\s+"?)?$/i;
function looksExecuted(command: string, hit: ScriptRef): boolean {
  const before = command.slice(0, hit.index);
  const prefix = before.replace(/[\s"']+$/, "");
  // 命令 / 行首，或 `&`/`;`/`|`/`(` 之后：`& "./wrap.ps1"`、行首的 `.\inner.ps1` 都落在这两条里。
  if (!prefix || /[;&|(\r\n]$/.test(prefix)) return true;
  return EXEC_PREFIX.test(before);
}

/** 读脚本前 256 KB；Windows PowerShell 默认把 .ps1 存成带 BOM 的 UTF-16LE，得分开解。 */
function scriptText(abs: string): string | null {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > SCRIPT_SCAN.bytes) return null;
    const buf = fs.readFileSync(abs);
    const text = buf[0] === 0xff && buf[1] === 0xfe ? buf.subarray(2).toString("utf16le") : buf.toString("utf8");
    return text.replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

/** 逐行找开窗写法（行级匹配：`start` 那条规则本来就按行锚定）。 */
function windowLineIn(text: string): ScriptLine | null {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (WINDOW_PATTERNS.some((re) => re.test(lines[i]))) return { line: i + 1, text: lines[i].trim().slice(0, 120) };
  }
  return null;
}

/** 命令引用的脚本（含它们再引用的脚本）里第一处开窗写法。 */
function scriptWindowHit(command: string, cwd: string): ScriptHit | null {
  interface Job {
    ref: string;
    depth: number;
    from: string;
  }
  const queue: Job[] = scriptRefsIn(command)
    .filter((hit) => looksExecuted(command, hit))
    .map((hit) => ({ ref: hit.ref, depth: 1, from: cwd }));
  const texts = new Map<string, string | null>();
  const textOf = (abs: string): string | null => {
    if (!texts.has(abs)) texts.set(abs, scriptText(abs));
    return texts.get(abs) ?? null;
  };
  // 脚本里的相对引用先按它自己所在目录找（`.\inner.ps1` 说的是「同一个目录下的」），找不到再退回 cwd：
  // 只按 cwd 解析的话，`scripts/outer.ps1` 里写的 `.\inner.ps1` 会指向仓库根的 inner.ps1 —— 读不到，静默漏掉。
  const absOf = (job: Job): string | null => {
    for (const base of job.depth === 1 ? [job.from] : [path.dirname(job.from), cwd]) {
      const abs = path.resolve(base, job.ref);
      if (textOf(abs) !== null) return abs;
    }
    return null;
  };
  const seen = new Set<string>();
  while (queue.length && seen.size < SCRIPT_SCAN.files) {
    const job = queue.shift()!;
    const abs = absOf(job);
    if (!abs || seen.has(abs)) continue;
    seen.add(abs);
    const text = textOf(abs)!;
    const hit = windowLineIn(text);
    if (hit) return { file: job.ref, ...hit };
    if (job.depth < SCRIPT_SCAN.depth) {
      for (const nested of scriptRefsIn(text).filter((one) => looksExecuted(text, one))) {
        queue.push({ ref: nested.ref, depth: job.depth + 1, from: abs });
      }
    }
  }
  return null;
}

function scriptBlockReason(hit: ScriptHit, advice: string): string {
  return `这条命令引用的脚本 ${hit.file}:${hit.line} 里有开桌面窗口的写法（${hit.text}）—— 窗口会照样弹出来。${advice}`;
}

/**
 * #814：开桌面窗口的统一入口 —— 命令里直接写、以及命令引用的脚本里写，都算。
 * 返回的是直接挡下（不走审批卡）：人点了「允许」窗口照样弹出来。
 */
function windowOpenerBlock(
  toolName: string,
  input: Record<string, unknown>,
  cwd: string,
): { block: true; reason: string } | null {
  if (!SHELL_TOOLS.has(toolName.toLowerCase())) return null;
  // term_run 自己就是网页终端，reason 不能再劝「改用 term_run」。
  const inTermRun = toolName.toLowerCase() === "term_run";
  const advice = inTermRun ? WINDOW_BLOCK_REASON_IN_TERM_RUN : TERM_RUN_ADVICE;
  const command = shellCommand(input).trim();
  if (!command) return null;
  // 反斜杠续行在 shell 里是同一条命令，先接回去再匹配，否则 `Start-Process \` + 换行 + `x` 从换行处漏过去。
  const flat = command.replace(/\\\r?\n/g, " ");
  if (WINDOW_PATTERNS.some((re) => re.test(flat))) {
    console.error(`[approval-gate] window-opener blocked: ${redactForLog(command)}`);
    return { block: true, reason: inTermRun ? WINDOW_BLOCK_REASON_IN_TERM_RUN : WINDOW_BLOCK_REASON };
  }
  const hit = scriptWindowHit(flat, cwd);
  if (hit) {
    console.error(`[approval-gate] window-opener in script blocked: ${hit.file}:${hit.line}`);
    return { block: true, reason: scriptBlockReason(hit, advice) };
  }
  return null;
}

function targetPath(input: Record<string, unknown>): string {
  for (const key of ["file_path", "path", "filePath", "filename", "target"]) {
    const v = input[key];
    if (typeof v === "string") return v;
  }
  return "";
}

function isOutside(cwd: string, target: string): boolean {
  const abs = path.isAbsolute(target) ? path.resolve(target) : path.resolve(cwd, target);
  const rel = path.relative(cwd, abs);
  return rel.startsWith("..") || path.isAbsolute(rel);
}

function shellPatternRisk(command: string): { why: string; detail: string } | null {
  // 反斜杠续行在 shell 里是同一条命令，先接回去再匹配，否则 `gh -R a/b \` + 换行 +
  // `pr merge 12` 从换行处漏过去（规则里的 `[^\n]*` 就断在这儿）。报给用户的仍是原串。
  const flat = command.replace(/\\\r?\n/g, " ");
  for (const rule of SHELL_PATTERNS) if (rule.re.test(flat)) return { why: rule.why, detail: command };
  return null;
}

interface SshSavedCommand {
  label: string;
  cmd: string;
  confirm: boolean;
}

/**
 * 自定义命令表在 `<state>/ssh/commands.json`。桥把 `PI_WEB_ALLOW_FILE` 指到 `<state>/allow/<id>.json`，
 * 从它反推 state 目录（sessions.ts 的 allowFile），不给子进程多塞一个环境变量。
 */
function sshCommandsFile(): string {
  const allow = process.env.PI_WEB_ALLOW_FILE;
  if (!allow) return "";
  return path.join(path.dirname(path.dirname(allow)), "ssh", "commands.json");
}

/** 从桥给的自定义命令表里把 commandId 解开（解不开返回 null，由调用方按有风险处理）。 */
function savedSshCommand(serverId: string, commandId: string): SshSavedCommand | null {
  const file = sshCommandsFile();
  if (!file || !serverId || !commandId) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { commands?: Record<string, unknown> };
    const list = raw?.commands?.[serverId];
    if (!Array.isArray(list)) return null;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      if (o.id !== commandId) continue;
      const cmd = typeof o.cmd === "string" ? o.cmd.trim() : "";
      if (!cmd) return null;
      return { label: typeof o.label === "string" ? o.label : "", cmd, confirm: o.confirm !== false };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * ssh_action 的风险判定：临时命令（command 入参）看 shell 危险规则；commandId 要打开 commands.json
 * 解开成正文与 confirm 标记 —— 勾了「执行前确认」的一律要审批，解不开也按有风险（fail-closed）；
 * 纯内置动作（7 个只读）直接放行。
 */
function sshActionRisk(input: Record<string, unknown>): { why: string; detail: string } | null {
  const command = shellCommand(input).trim();
  const commandId = typeof input.commandId === "string" ? input.commandId.trim() : "";
  // 带 commandId 时以保存的命令为准：先解开它，不能让额外的 `command` 字段把它短路。
  if (commandId) {
    const serverId = typeof input.serverId === "string" ? input.serverId : "";
    const saved = savedSshCommand(serverId, commandId);
    if (!saved) return { why: "执行无法核对内容的已存自定义命令", detail: `commandId=${commandId}` };
    if (saved.confirm) return { why: "执行勾了「执行前确认」的自定义命令", detail: saved.cmd };
    return shellPatternRisk(saved.cmd) ?? (command ? shellPatternRisk(command) : null);
  }
  return command ? shellPatternRisk(command) : null;
}

/** 新配置类工具的审批卡摘要：只拼 id / 路径 / 名字，不碰密码字段。 */
function sshMutateDetail(name: string, input: Record<string, unknown>): string {
  const s = (k: string): string => (typeof input[k] === "string" ? input[k] : "");
  const server = s("serverId");
  const join = (...parts: string[]): string => parts.filter(Boolean).join(" ");
  if (name === "mcp__ssh__ssh_save_server") return join(server || "(新增)", s("name"), `${s("user")}@${s("host")}`);
  if (name === "mcp__ssh__ssh_rename") return join(server, `${s("from")} → ${s("to")}`);
  if (name === "mcp__ssh__ssh_chmod") return join(server, s("path"), s("mode"));
  if (name === "mcp__ssh__ssh_save_command") return join(server, s("label"), s("commandId"));
  if (name === "mcp__ssh__ssh_delete_command") return join(server, s("commandId"));
  if (name === "mcp__ssh__ssh_detect_os" || name === "mcp__ssh__ssh_delete_server") return server;
  return join(server, s("path"));
}

function riskOf(toolName: string, input: Record<string, unknown>, cwd: string): { why: string; detail: string } | null {
  const name = toolName.toLowerCase();
  if (SSH_WRITE_TOOLS.has(name)) {
    const target = targetPath(input).trim();
    return { why: "写远程文件", detail: target || JSON.stringify(input).slice(0, 200) };
  }
  const mutateWhy = SSH_MUTATE_TOOLS[name];
  if (mutateWhy) return { why: mutateWhy, detail: sshMutateDetail(name, input) };
  if (name === "mcp__ssh__ssh_action") return sshActionRisk(input);
  if (SHELL_TOOLS.has(name)) {
    const command = shellCommand(input).trim();
    return command ? shellPatternRisk(command) : null;
  }
  if (WRITE_TOOLS.has(name)) {
    const target = targetPath(input).trim();
    if (!target) return null;
    const normalized = target.replace(/\\/g, "/");
    if (/(^|\/)\.git\//.test(normalized)) return { why: "改 .git 里的东西", detail: target };
    if (isOutside(cwd, target)) return { why: "写当前项目之外的文件", detail: target };
    return null;
  }
  return null;
}

/**
 * SSH MCP 工具（`mcp__ssh__*`）在四种审批模式下的判定（纯函数，单测直接调）：
 * readonly 只放行只读工具；strict 对非只读一律 ask；ask（默认）安全命令 allow、危险命令 / 写远程文件 ask；
 * auto 全放行。与 tool_call 钩子里的分支同一口径。
 */
export function sshGateDecision(
  mode: Mode,
  toolName: string,
  input: Record<string, unknown>,
  cwd: string = process.cwd(),
): "allow" | "ask" | "block" | "other" {
  const lower = toolName.toLowerCase();
  if (!lower.startsWith("mcp__ssh__")) return "other";
  if (mode === "auto") return "allow";
  const looksOnly = READ_ONLY_TOOLS.has(lower);
  if (mode === "readonly") return looksOnly ? "allow" : "block";
  if (mode === "strict") return looksOnly ? "allow" : "ask";
  return riskOf(toolName, input, cwd) ? "ask" : "allow";
}

// ---------------------------------------------------------------- 内网通 MCP 门禁（D639）
// 原有常驻的 peer_find / peer_history / peer_send 已迁入桥端 /mcp/peer，这里仅保留三档门禁与凭据硬拒发。
export { peerGateDecision, peerAllowedRoots };

async function handlePeerGate(
  toolName: string,
  input: Record<string, unknown>,
  mode: Mode,
  cwd: string,
  ctx: any,
): Promise<{ handled: boolean; result?: { block: boolean; reason: string } }> {
  const verdict = peerGateDecision(toolName, input, mode, peerAllowedRoots({ cwd }));
  if (verdict.kind === "other") return { handled: false };
  if (verdict.kind === "allow") return { handled: true };
  if (verdict.kind === "block") return { handled: true, result: { block: true, reason: verdict.reason } };
  if (ctx.hasUI === false) {
    return {
      handled: true,
      result: { block: true, reason: "这个会话没有可用的审批界面（ctx.hasUI=false），内网通操作已被拦下。" },
    };
  }
  const ok = await ctx.ui.confirm(`需要确认：${verdict.why}`, verdict.detail, { timeout: 5 * 60 * 1000 });
  return ok
    ? { handled: true }
    : {
        handled: true,
        result: { block: true, reason: "用户在 pi-web-client 上拒绝了这条内网通操作。先问清楚，或改用更安全的做法。" },
      };
}

export default function approvalGate(pi: any): void {
  pi.on("session_start", async () => {
    console.error("[approval-gate] active");
  });

  pi.on("tool_call", async (event: any, ctx: any) => {
    const toolName = String(event.toolName ?? "tool");
    const input = (event.input ?? {}) as Record<string, unknown>;
    const cwd = String(ctx.cwd ?? process.cwd());
    const { patterns, mode, handoffPath, auto } = readAllow();
    const lower = toolName.toLowerCase();
    const looksOnly = READ_ONLY_TOOLS.has(lower) || ASK_TOOLS.has(lower) || readOnlyHint(pi, toolName);

    // #484：交接文档是桥自己起的一个文件，写到哪儿由桥决定。只放行这一个目标（按绝对路径比），
    // 其他写入在只读 / 需确认下照旧拦 —— 交接因此不必把整个会话降成「可写」。
    if (handoffPath && WRITE_TOOLS.has(lower)) {
      const target = targetPath(input).trim();
      if (target) {
        const abs = path.isAbsolute(target) ? path.resolve(target) : path.resolve(cwd, target);
        if (abs === path.resolve(handoffPath)) {
          console.error("[approval-gate] handoff document allowed");
          return undefined;
        }
      }
    }

    // #814：开桌面窗口在**任何**模式下都挡（含 auto / readonly），不走审批卡 ——
    // 人点了「允许」窗口照样弹出来，所以这一检查要放在 auto 短路和 readonly 拦截之前。
    const opener = windowOpenerBlock(toolName, input, cwd);
    if (opener) return opener;

    // D639：内网通 MCP 三档门禁 + 凭据硬拒发（置于 auto 短路之前，确保 auto 模式也拦凭据文件）。
    const peerGate = await handlePeerGate(toolName, input, mode, cwd, ctx);
    if (peerGate.handled) return peerGate.result;

    if (mode === "auto") return undefined;
    if (mode === "readonly" && !looksOnly) {
      return {
        block: true,
        reason:
          "当前是只读模式（用户在 pi-web-client 设置）：不能写文件、不能执行命令。只读取和分析，把要做的改动写成方案告诉用户。",
      };
    }

    let risk = riskOf(toolName, input, cwd);
    // Strict: every write and every command stops, not only the risky ones.
    // Strict: every call that is not known to only look stops — writes, commands, and tools the
    // gate knows nothing about (MCP, extensions) alike.
    if (!risk && mode === "strict" && !looksOnly) {
      const detail = SHELL_TOOLS.has(lower)
        ? shellCommand(input).trim()
        : WRITE_TOOLS.has(lower)
          ? targetPath(input).trim()
          : "";
      const why = SHELL_TOOLS.has(lower) ? "执行命令" : WRITE_TOOLS.has(lower) ? "写文件" : `调用工具 ${toolName}`;
      risk = { why, detail: detail || JSON.stringify(input).slice(0, 300) };
    }
    if (!risk) return undefined;

    const detail = risk.detail.slice(0, 900);

    // D462：自动评审跑着的时候，「推这条分支」「合这个 PR」由它自己在做 —— 人已经在设置
    // 对话框里点过那一次了。授权收得极窄（一条分支 / 一个 PR），运行一结束脑就把它删掉。
    // 判授权必须用**完整**命令：`detail` 是给审批卡看的 900 字截断，截断点之后可以藏一条
    // `; rm -rf`（评审 #1）—— 那一下就成了「前半段合法、后半段随行」。
    // `auto &&` 不能省：没有授权时先短路，别为了一次注定失败的判定在每次 shell 调用里
    // 多读两次文件（`currentBranch` = stat + read `.git/HEAD`）。
    // 反斜杠续行先接回去：`PUSH` / `PR_MERGE` 都是 `^` 锚定，`gh -R a/b \` + 换行 + `pr merge 12`
    // 这种合法写法不接回去就命不中，白白的回到审批卡（方向安全，但自动合并会卡住）。
    // 判定仍然用**完整**命令，这里只是把一行里的物理换行抹平，不截断、不改写。
    const flat = risk.detail.replace(/\\\r?\n/g, " ");
    if (auto && grantAllows(auto, flat, { head: SHELL_TOOLS.has(lower) ? currentBranch(cwd) : "", cwd })) {
      // 别原样回显命令：`git push https://x-access-token:ghp_…@github.com/…` 这种会把凭据
      // 抄进 pi 子进程的 stderr（日志跟着会话落盘）。
      console.error(`[approval-gate] auto-review grant allowed: ${redactForLog(risk.detail)}`);
      return undefined;
    }
    // Patterns are per session (PI_WEB_ALLOW_FILE) and match the whole leading word(s), never a
    // substring; chained/redirected commands always ask, since a prefix says nothing about the rest.
    const remembered =
      patterns.includes(`tool:${lower}`) ||
      (!COMPOUND.test(detail) &&
        patterns.some((p) => p && !p.startsWith("tool:") && (detail === p || detail.startsWith(`${p} `))));
    if (remembered) {
      console.error(`[approval-gate] remembered pattern allowed: ${detail.slice(0, 80)}`);
      return undefined;
    }

    if (ctx.hasUI === false) {
      return { block: true, reason: "这个会话没有可用的审批界面（ctx.hasUI=false），危险操作已被拦下。" };
    }

    const ok = await ctx.ui.confirm(
      `${risk.why === "执行命令" || risk.why === "写文件" || risk.why.startsWith("调用工具") ? "需要确认" : "危险操作"}：${risk.why}`,
      `${toolName} → ${detail}`,
      { timeout: 5 * 60 * 1000 },
    );
    if (!ok) {
      return {
        block: true,
        reason: "用户在 pi-web-client 上拒绝了这条命令。先问清楚，或改用更安全的做法。",
      };
    }
    return undefined;
  });
}
