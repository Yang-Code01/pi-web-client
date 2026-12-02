/**
 * 工作流合约 —— 网页的右栏说「现在在哪一步」，这里保证前台模型也知道。
 *
 * 两件事：
 * 1. `before_agent_start` 把当前步写进系统提示词的 `pi-web-workflow` 段（按 tag 注入，缓存友好）；
 * 2. `agent_before_settle` 在「当前是写规格/拆票，却已经改了实现代码」时补一条只给模型看的
 *    消息，请它回去补规格或先问用户 —— 软纠偏，不拦工具。
 *
 * 为什么软：工作流是用户的路线，不是安全边界。硬拦会让「用户明确说先写代码」也走不动；
 * 这里只保证模型不会**默默**跳过，用户仍可以一句话让它继续。
 *
 * 开关 / 文件：桥通过 `PI_WEB_WORKFLOW_FILE` 指向 per-session 的 hint JSON；没有文件时什么都不做。
 * stdout 属于 RPC 协议：日志只能走 console.error。
 */
import fs from "node:fs";

export const NUDGE_TYPE = "pi-web-workflow-nudge";
const NUDGE_STEPS = new Set(["spec", "tickets"]);
const WRITE_TOOLS = new Set([
  "write",
  "edit",
  "multiedit",
  "multi_edit",
  "create",
  "str_replace_editor",
  "apply_patch",
]);

export interface WorkflowHint {
  workflow: string;
  workflowName: string;
  stepId: string;
  stepLabel: string;
  done: number;
  total: number;
  next: { id: string; label: string }[];
  /** 网页还有更早的对话没加载：自动判定可能偏低。 */
  partial?: boolean;
  updatedAt: string;
}

export function readWorkflowHint(file = process.env.PI_WEB_WORKFLOW_FILE): WorkflowHint | null {
  if (!file) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object") return null;
    if (typeof raw.workflow !== "string" || typeof raw.stepId !== "string" || typeof raw.stepLabel !== "string")
      return null;
    // 手改 / 损坏的文件：缺字段就补空值，别让 workflowSection 在 before_agent_start 里抛。
    const next = Array.isArray(raw.next)
      ? raw.next.filter((row: any) => row && typeof row.id === "string" && typeof row.label === "string")
      : [];
    return {
      ...raw,
      workflowName: typeof raw.workflowName === "string" ? raw.workflowName : raw.workflow,
      done: Number.isFinite(raw.done) ? raw.done : 0,
      total: Number.isFinite(raw.total) ? raw.total : 0,
      next,
    } as WorkflowHint;
  } catch {
    // 文件还没写 / 写了一半 / 被删：这一轮不注入，下一轮再读。
    return null;
  }
}

/** 系统提示词里的那一段。只写路线与纪律，不复述整份技能文档。 */
export function workflowSection(hint: WorkflowHint): string {
  const next = hint.next.length ? hint.next.map((row) => `「${row.label}」`).join(" / ") : "（这是最后一步）";
  return [
    "[网页客户端 · 当前工作流，用户右栏看得到同一份进度]",
    `工作流：${hint.workflowName}（${hint.workflow}）`,
    `进度：${hint.done}/${hint.total} 步`,
    `当前步：${hint.stepLabel}（${hint.stepId}）`,
    ...(hint.partial
      ? ["注意：网页还没加载更早的对话，进度是按已加载部分估的，可能偏低；与实际不符时以用户说的为准。"]
      : []),
    `这一步之后可以走：${next}`,
    "纪律：当前步没完成前，不要开始写实现代码；用户明确要求跳过时，先说明会跳过哪一步。",
    "用户说「认可」「按这个做」不等于跳过工作流：认可只表示需求方向对，下一步仍应是当前步。",
    "完成一步后，先更新右栏进度（或明确告诉用户该点哪一步），再进入下一步。",
  ].join("\n");
}

/**
 * 一笔记账：哪次工具调用算「改了实现代码」。按扩展名认代码文件，不写死某个仓库的目录布局
 * （别的工程可能只有 `src/`、`lib/`、`app/`）；文档、草稿、原型、构建产物与依赖目录排除在外。
 */
const CODE_EXT =
  /\.(c|cc|cpp|cs|cxx|dart|ex|exs|go|h|hpp|java|js|jsx|kt|kts|lua|m|mjs|cjs|mm|php|py|rb|rs|scala|swift|ts|tsx|mts|cts|vue|svelte|sql|sh|ps1)$/i;
const NOT_SOURCE_DIR =
  /(^|\/)(docs?|\.scratch|\.pi|prototypes?|web\/prototype|dist|build|out|node_modules|vendor|\.git|target|coverage)\//i;

export function isSourcePath(raw: unknown): boolean {
  if (typeof raw !== "string" || !raw.trim()) return false;
  const p = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^[A-Za-z]:\//, "");
  if (NOT_SOURCE_DIR.test(p)) return false;
  return CODE_EXT.test(p);
}

export function toolPath(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const row = input as Record<string, unknown>;
  for (const key of ["path", "file_path", "filePath", "file", "filename"]) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export function needsNudge(hint: WorkflowHint | null, writes: number, nudged: boolean): boolean {
  return Boolean(hint && NUDGE_STEPS.has(hint.stepId) && writes > 0 && !nudged);
}

export function nudgeText(hint: WorkflowHint): string {
  return [
    `[网页客户端 · 工作流收尾核对，用户看不到这条]`,
    `右栏还停在「${hint.stepLabel}」（${hint.workflowName}，${hint.done}/${hint.total} 步），但这一轮已经改了实现代码。`,
    "现在只有两种干净做法：",
    "1. 回去完成当前步（写规格 / 拆票），把产物落下来；",
    "2. 如果用户明确要求跳过，先说明你跳过了哪一步、为什么，再继续。",
    "不要假装当前步已经完成，也不要为了对齐进度而手动打勾。",
  ].join("\n");
}

export default function workflowGuard(pi: any): void {
  let writes = 0;
  let nudged = false;
  let lastHintKey = "";

  const sync = (): WorkflowHint | null => {
    const hint = readWorkflowHint();
    const key = hint ? `${hint.workflow}|${hint.stepId}|${hint.updatedAt}` : "";
    if (key !== lastHintKey) {
      lastHintKey = key;
      writes = 0;
      nudged = false;
    }
    return hint;
  };

  pi.on("before_agent_start", async (event: any) => {
    const hint = sync();
    // 「本轮写了源码」按一次 agent 运行计；同一步只提醒一次的 `nudged` 不在这里清。
    writes = 0;
    if (!hint) return;
    const options = event.systemPromptOptions;
    if (!options) return;
    options.sections = options.sections ?? {};
    options.sections["pi-web-workflow"] = workflowSection(hint);
  });

  pi.on("tool_call", async (event: any) => {
    const hint = sync();
    if (!hint || !NUDGE_STEPS.has(hint.stepId)) return;
    const tool = String(event?.toolName ?? "").toLowerCase();
    if (!WRITE_TOOLS.has(tool)) return;
    if (!isSourcePath(toolPath(event?.input))) return;
    writes += 1;
  });

  pi.on("agent_before_settle", async (event: any) => {
    if (event?.outcome !== "completed" || event?.context?.canContinue === false) return;
    const hint = sync();
    if (!needsNudge(hint, writes, nudged)) return;
    nudged = true;
    console.error(`[workflow-guard] 当前 ${hint!.stepId}，已写源码 ${writes} 次 → 软纠偏一次`);
    return {
      entries: [
        ...(event.entries ?? []),
        { type: "custom_message", customType: NUDGE_TYPE, content: nudgeText(hint!), display: false },
      ],
      continue: true,
    };
  });
}
