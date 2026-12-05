/**
 * 学习台的写入线（#893）：模型只许把东西写进**这个学习台的 `files/`**，命令行一概不给。
 *
 * 为什么需要一层扩展：pi 明确没有内置沙箱（`docs/security.md`：「Pi can read, change, and execute
 * files with the permissions of the account that started it」），`--tools` 只能决定**哪些工具声明给
 * 模型**，管不了「同一个 `write` 写去哪儿」。所以这一层做两件事：
 *
 * - **工具面**：`agent.ts` 用 `--tools read,grep,find,ls,write` 只声明这五个；这里再把命令行类工具
 *   挡一遍（`bash` / `powershell` / `term_run` / `codemode` …）。真跑 #868 / #871 各撞过一次模型绕到
 *   `bash` 改 SVG：240 秒不产出文本，落盘还写到了测试状态目录外面。
 * - **写入范围**：`write` / `edit` 的目标路径解析成绝对路径后必须落在 `PI_LEARNING_FILES`
 *   （= `<学习台>/files`）里面；绝对路径、`..`、指向别处一律拒绝，并把「该写哪儿」告诉模型。
 *   没配这个环境变量时**任何写入都拒**（fail-closed：配错了宁可只读，也不要写穿）。
 *
 * 判定是纯函数（`verdictOf`），在 node 里单测（`bridge/tests/learning-guard-unit.mjs`），
 * 不必起 pi、不花模型调用。事件形状见 `bridge/ext/approval-gate.ts` 的同款注释。
 */
import path from "node:path";

/** 命令行类工具：学习台里一个都不给（查资料用 read / grep / find / ls）。 */
const SHELL_TOOLS = new Set([
  "bash",
  "powershell",
  "shell",
  "run_command",
  "execute",
  "exec",
  "terminal",
  "term_run",
  "term_send",
  "codemode",
]);

/** 会写盘的工具：只许写进 `files/`。 */
const WRITE_TOOLS = new Set(["write", "edit", "multiedit", "apply_patch", "create_file", "str_replace"]);

const SHELL_REASON = "学习台里没有命令行工具。查资料用 read / grep / find / ls；要存东西用 write 写进 files/ 目录。";
const NO_ROOT_REASON = "这个学习台没有配可写目录，这一轮只能读、不能写。";
const NO_PATH_REASON = "这条写入没说要写哪个文件（缺 path）。";
const outside = (root: string, target: string): string =>
  `只能写进这个学习台的 files/ 目录（${root}），你要写的是 ${target}。要存资料请写 files/<名字>.md。`;

export interface GuardScope {
  /** 允许写入的根目录（`<学习台>/files` 的绝对路径）；空串 = 任何写入都拒。 */
  root: string;
  /** 相对路径按它解析（pi 子进程的 cwd 就是学习台目录）。 */
  cwd: string;
}

export interface Verdict {
  block: true;
  reason: string;
}

/** 写入类工具说要写哪个文件。字段名各家不同，取第一个非空字符串。 */
function targetOf(input: Record<string, unknown>): string {
  for (const key of ["path", "file_path", "filePath", "filename", "target"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** `target` 是否在 `root` 里面（等于 `root` 不算写文件，也拒）。 */
function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  // 以两个点开头的合法文件名（`..notes.md`）不算越界：越界只有 `..` 本身或 `../` 开头。
  return Boolean(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** 一次工具调用该不该拦：拦就给一句能读的话，放行给 `null`。 */
export function verdictOf(toolName: string, input: Record<string, unknown>, scope: GuardScope): Verdict | null {
  const lower = String(toolName ?? "").toLowerCase();
  if (SHELL_TOOLS.has(lower)) return { block: true, reason: SHELL_REASON };
  if (!WRITE_TOOLS.has(lower)) return null;
  if (!scope.root.trim()) return { block: true, reason: NO_ROOT_REASON };
  const root = path.resolve(scope.root);
  const target = targetOf(input);
  if (!target) return { block: true, reason: NO_PATH_REASON };
  const abs = path.isAbsolute(target) ? path.resolve(target) : path.resolve(scope.cwd || root, target);
  // 符号链接绕路不在这里判：`write` 只创建 / 覆盖，跟着链接写出去的前提是链接已经在里面，
  // 而 `files/` 是新建的空目录，模型没有机会先造一个链接。
  if (!inside(root, abs)) return { block: true, reason: outside(root, abs) };
  return null;
}

/** 只认字符串：事件里的字段可能是 `undefined` / 对象，`String()` 会印成 `[object Object]`。 */
function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** pi 扩展入口：只挂一个 `tool_call`，拦下来的话永远说清「该写哪儿」。 */
export default function learningGuard(pi: {
  on: (event: string, fn: (event: unknown, ctx: unknown) => unknown) => void;
}): void {
  const root = String(process.env.PI_LEARNING_FILES ?? "");
  pi.on("tool_call", (raw, ctx) => {
    const event = (raw ?? {}) as { toolName?: unknown; input?: unknown };
    const input =
      event.input && typeof event.input === "object" && !Array.isArray(event.input)
        ? (event.input as Record<string, unknown>)
        : {};
    const cwd = asText((ctx as { cwd?: unknown } | undefined)?.cwd) || process.cwd();
    const tool = asText(event.toolName);
    const verdict = verdictOf(tool, input, { root, cwd });
    if (!verdict) return undefined;
    console.error(`[learning-guard] blocked ${tool || "(unnamed tool)"}: ${verdict.reason}`);
    return verdict;
  });
}
