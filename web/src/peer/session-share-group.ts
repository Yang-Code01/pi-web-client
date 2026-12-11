/**
 * #998 会话分享只读预览的「连续工具调用聚合」—— 纯函数，不碰 DOM。
 *
 * 桥端 preview 端点返回的是扁平 items（用户 / 助手 / 工具 / 命令 / 技能 / 摘要 / 通知混排），
 * 一轮里连着几十个 bash / read 每条一行会把对话淹没。把连续的 `tool` / `bash` 收成一段，
 * 其余 kind 各自成段并断组；组里只有一个调用也收（无条件分组，与主界面「一轮恒一个操作框」同构）。
 *
 * 从 `session-share-card.ts` 拆出来的原因：这是本功能唯一的可单测缝（`web/tests/session-share-preview-unit.mjs`），
 * 卡片那边挂着 i18n / markdown / 弹层，单测不想把它们全拖进来。
 */

/** 桥端 preview 端点返回的一条（照抄 `bridge/src/items.ts` 里页面用得到的字段）。 */
export interface SharePreviewItem {
  kind: string;
  text?: string;
  name?: string;
  args?: unknown;
  result?: string;
  isError?: boolean;
  durationMs?: number;
  title?: string;
  variant?: string;
  description?: string;
  status?: string;
  command?: string;
  output?: string;
  exitCode?: number | null;
  errorMessage?: string;
}

/** 正文为空的助手轮（「只想了没说话」）：预览里没有可读内容，既不该画成空气泡，也不该把命令组切开。
 *  例外是带错误信息的那一轮：它虽然没打字，但读者需要看见这一轮报过错，所以既保留成段、也断开前后两组。 */
export function isBlankAssistant(item: SharePreviewItem): boolean {
  return item.kind === "assistant" && !(item.text ?? "").trim() && !item.errorMessage;
}

/** 预览里一条条目画成什么：完全吞掉 / 正文气泡 / 报错通知 / 工具卡 / 命令卡 / 摘要 / 技能 / 提示行。
 *  渲染层只负责把这个分类映射成 DOM，不再自己判「正文是不是空的」。 */
export type ShareRowKind = "skip" | "bubble" | "error" | "tool" | "bash" | "summary" | "skill" | "notice";

export function shareRowOf(item: SharePreviewItem): ShareRowKind {
  switch (item.kind) {
    case "assistant":
      if (isBlankAssistant(item)) return "skip";
      return (item.text ?? "").trim() ? "bubble" : "error";
    case "tool":
      return "tool";
    case "bash":
      return "bash";
    case "summary":
      return "summary";
    case "skill":
      return "skill";
    case "user":
      return "bubble";
    default:
      return "notice";
  }
}

/** 进组的两种 kind：普通工具调用与用户 `!cmd` 命令。 */
export function isToolItem(item: SharePreviewItem): boolean {
  return item.kind === "tool" || item.kind === "bash";
}

/** 组头分布用的名字：命令统一叫 bash（与主界面 / 上下文洞察的口径一致），工具用自己的名字；
 *  没名字时返回空串 —— 兜底文案「工具」由渲染层用 tr() 补，本模块不出人看的中文。 */
export function toolNameOf(item: SharePreviewItem): string {
  return item.kind === "bash" ? "bash" : (item.name ?? "");
}

/** 失败判定：工具看 isError；命令看 exitCode（没记 exitCode 的不算失败）。 */
export function isToolFailed(item: SharePreviewItem): boolean {
  if (item.kind === "bash") return item.exitCode != null && item.exitCode !== 0;
  return item.isError === true;
}

export interface ShareGroupStats {
  /** 组里有几次调用。 */
  count: number;
  /** 按名字计数的分布，按首次出现顺序（组头「bash ×5 · read ×3」用）。 */
  dist: [string, number][];
  /** 失败次数。 */
  fails: number;
}

export function shareGroupStats(items: SharePreviewItem[]): ShareGroupStats {
  const dist: [string, number][] = [];
  let fails = 0;
  for (const item of items) {
    const name = toolNameOf(item);
    const hit = dist.find(([n]) => n === name);
    if (hit) hit[1] += 1;
    else dist.push([name, 1]);
    if (isToolFailed(item)) fails += 1;
  }
  return { count: items.length, dist, fails };
}

/** 预览流里的一段：一组连续调用，或不进组的一条。 */
export type SharePreviewSegment =
  { kind: "group"; items: SharePreviewItem[] } | { kind: "single"; item: SharePreviewItem };

/** 扁平 items → 分组流。连续的 tool/bash 成组，其余 kind 各自成段（并断开前后两组）。 */
export function groupShareItems(items: SharePreviewItem[]): SharePreviewSegment[] {
  const segments: SharePreviewSegment[] = [];
  let run: SharePreviewItem[] = [];
  function flush(): void {
    if (run.length) {
      segments.push({ kind: "group", items: run });
      run = [];
    }
  }
  for (const item of items) {
    if (isBlankAssistant(item)) continue;
    if (isToolItem(item)) run.push(item);
    else {
      flush();
      segments.push({ kind: "single", item });
    }
  }
  flush();
  return segments;
}
