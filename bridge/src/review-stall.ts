/**
 * 评审子进程「卡住」这件事的三块判断：多久算卡、怎么把它说清、卡了以后换哪一家重试（D519）。
 *
 * 从 `review.ts` 拆出来的：那个文件已经在体积棘轮上（`size-budget.json`），新能力写成独立模块。
 * 这里只碰「子进程的生产与解读」，不认识评审状态、进度帧、git 与 ocr —— 于是单测可以直接喂事件。
 */
import type { ChildResult } from "./review.ts";

export const REVIEW_TIMEOUT_MS = 30 * 60_000;

/**
 * 一行输出都没有多久算这孩子卡住了。
 *
 * 正常跑着的 pi 最迟几秒就会吐 session/turn_start 或流式 message_update，所以 90 秒够判断
 * 「它一句话都不说了」；但**工具在跑的时候不适用**（见 `REVIEW_TOOL_QUIET_MS`）。
 * 测试用 `PI_WEB_REVIEW_SILENCE_MS` 把它压进秒级。
 */
export const REVIEW_SILENCE_MS = Number(process.env.PI_WEB_REVIEW_SILENCE_MS ?? 90_000) || 90_000;

/**
 * 有工具正在跑时的静默上限（默认是基础窗口的 8 倍，12 分钟）。
 *
 * 一条 `grep -rn "x" --include=* .` 在整仓上（含 node_modules、.git）实测安静跑 6 分 5 秒，
 * 期间一行 stdout 都没有 —— 按 90 秒那条规则会把正常干活的孩子杀掉，面板只剩
 * 「第 1 组的评审进程退出码 null」（D484）。工具的开始 / 结束 / 每段输出都会刷新计时，
 * 所以这一条只用来兜「工具自己卡死」。
 */
export const REVIEW_TOOL_QUIET_MS = REVIEW_SILENCE_MS * 8;

/** 沉默了该不该杀：有工具在跑就放宽到 `REVIEW_TOOL_QUIET_MS`。 */
export function silenceLimit(toolsInFlight: number): number {
  return toolsInFlight > 0 ? REVIEW_TOOL_QUIET_MS : REVIEW_SILENCE_MS;
}

/** 检查间隔：默认 5 秒（基础窗口的 1/18）；测试把窗口压短时跟着压。 */
export const SILENCE_TICK_MS = Math.max(25, Math.min(5_000, Math.floor(REVIEW_SILENCE_MS / 18)));

/** 窗口长度写成人话：`90 秒` / `12 分钟`。两种档都得说清，别把 12 分钟的事故说成 90 秒（D519）。 */
export function windowText(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000));
  // 90 秒还是「90 秒」，别四舍五入成「2 分钟」；满两分钟才换单位。
  return sec >= 120 ? `${Math.round(sec / 60)} 分钟` : `${sec} 秒`;
}

/**
 * 原话可能是一整段上游响应（含内网地址、请求 id、甚至回显的头部）：用户要的是线索，不是搬运。
 * 截断放在「拼进给人看的文案」这一步，子进程交上来的原话本身不丢。
 */
export function clip(text: string, max = 300): string {
  const s = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** 一段文本的第一行（stderr 常常一整段栈；给人看的只要第一行）。 */
export function firstLine(text: string): string {
  return (
    (text ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? ""
  );
}

/**
 * 工具在途时的一句话标签（`bash: git --no-pager diff …`）。
 *
 * 只给事故复盘用：不拼进提示词、不回给模型。以前被杀时只知道「有工具在跑」，
 * 没记是哪一条，于是「哪个命令卡了 12 分钟」只能重跑复现（D519）。
 */
export function toolLabel(ev: unknown): string {
  const rec = (ev ?? {}) as Record<string, unknown>;
  const name = typeof rec.toolName === "string" && rec.toolName ? rec.toolName : "tool";
  const args = (rec.args ?? {}) as Record<string, unknown>;
  const raw = ["command", "pattern", "path", "query"].map((k) => args[k]).find((v) => typeof v === "string" && v);
  const detail = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  return detail ? `${name}: ${clip(detail, 160)}` : name;
}

/**
 * 「子进程一句话没答」的原因：它自己报的错最有用（`stopReason: "error"` 的 errorMessage，
 * 比如 `connect EHOSTDOWN 192.168.31.36:7863`），其次沉默超时，最后才是「退出码 0、输出 N 行」。
 * 最后那条对定位几乎没用：正常的子进程也是三四十行、也是退出码 0（D454）。
 */
export function childWhy(res: Partial<ChildResult>): string {
  const own = String(res.error ?? "").trim();
  if (own) return own;
  if (res.silent) {
    // 沉默有**两档窗口**：没工具 90 秒，有工具 8 倍（12 分钟）。以前两档都印「90 秒」，于是真机上
    // 安静了 12 分钟才被杀的那次，面板写着 90 秒 —— 事故时长和「卡在哪个工具上」一起丢了（D519）。
    const win = Number(res.silentWindow) > 0 ? Number(res.silentWindow) : REVIEW_SILENCE_MS;
    const tool = String(res.stalledTool ?? "").trim();
    if (tool) return `工具 ${clip(tool, 140)} 卡了 ${windowText(win)}没结束（超过工具窗口，进程被中止）`;
    return `${windowText(win)}没有任何输出（超过静默窗口，进程被中止）`;
  }
  if (res.hardTimeout) return `整组跑了 ${windowText(REVIEW_TIMEOUT_MS)} 还没结束（硬超时中止）`;
  return firstLine(String(res.stderr ?? "")) || `退出码 ${res.code ?? "-"}、输出 ${res.lines ?? 0} 行`;
}

/** 一次分组尝试能换的那一家模型：自动评审的两家互相当兜底（D519）。 */
export interface ReviewFallback {
  provider: string;
  model: string;
  label?: string;
}

/**
 * job 文件里的兜底模型：只认「model 是非空串」，provider/label 跟着带上，别的形状一律当没有。
 *
 * 盘上的 job 是换脑之后新脑认回「还在跑的评审」的唯一契约，所以这里校验、不目录拷贝
 * （`readJobOpts` 对其它字段也是这个口径）。
 */
export function readFallback(raw: unknown): ReviewFallback | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rec = raw as Record<string, unknown>;
  const model = typeof rec.model === "string" ? rec.model.trim() : "";
  if (!model) return undefined;
  const provider = typeof rec.provider === "string" ? rec.provider.trim() : "";
  const label = typeof rec.label === "string" ? rec.label.trim() : "";
  return { model, provider, ...(label ? { label } : {}) };
}

/** 该不该换一家：被沉默守卫杀掉的那一种（不是硬超时、不是用户按停、也不是它自己报了错）。 */
export function stallRetryable(res: Partial<ChildResult>): boolean {
  return !!res.silent && !res.hardTimeout && !res.aborted;
}

/**
 * 起一组子进程；**卡住**就换另一家模型再试一次（D519）。
 *
 * 为什么只对「卡住」换家：静默被杀不是这一家给的答案不对，而是它的进程再没说过话 —— 同一份 diff
 * 换一家往往几十秒就交卷（真机：deepseek 卡满 12 分钟，孪生 gemini 35 秒评完 5/5 个文件）。
 * 网关连不上 / 超上下文那类换家只会再撞一次同一堵墙，归 `unreachable()` 与既有重试管（D454）。
 */
export async function runGroupChild(
  runChild: (prompt: string, override?: ReviewFallback) => Promise<ChildResult>,
  prompt: string,
  fallback: ReviewFallback | undefined,
  onRetry?: (first: ChildResult) => void,
): Promise<{ res: ChildResult; retried: boolean }> {
  const first = await runChild(prompt);
  if (!stallRetryable(first) || !String(fallback?.model ?? "").trim()) return { res: first, retried: false };
  onRetry?.(first);
  const second = await runChild(prompt, fallback);
  return { res: second, retried: true };
}
