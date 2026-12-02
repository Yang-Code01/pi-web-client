/**
 * 每一步的产物 / 命令 / 对话：只回答「这一段时间里发生了什么」。
 *
 * 归属靠时间窗，不靠桥再加一层记账：工作流步骤的证据时间来自会话条目本身
 * （`/skill:<name>` 或 SkillItem），从这一步最早一次证据到下一步最早一次证据之间，
 * 就是这个步骤真正跑过的那一段。没有证据的步骤没有窗口，弹窗会明说「还没有运行记录」。
 *
 * 这是纯函数模块：不碰 DOM、不碰网络，单测直接喂 items。
 */

import { DELIVER_TOOLS, WRITE_TOOLS, toolPath } from "./artifact-sources.ts";
import type { StepProgress } from "./workflow.ts";

export interface WorkflowToolLike {
  kind?: string;
  ts?: number | string;
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
  result?: string;
  isError?: boolean;
  status?: string;
  command?: string;
  output?: string;
  exitCode?: number | null;
  text?: string;
}

export interface StepWindow {
  from: number;
  to: number;
}

export interface StepArtifact {
  path: string;
  ts: number;
  tool: string;
}

export interface StepLink {
  url: string;
  label: string;
}

export interface StepCommand {
  id: string;
  name: string;
  label: string;
  result: string;
  error: boolean;
  ts: number;
}

export interface StepTranscript {
  ts: number;
  text: string;
}

export interface StepBundle {
  window: StepWindow | null;
  artifacts: StepArtifact[];
  links: StepLink[];
  commands: StepCommand[];
  transcript: StepTranscript[];
}

/** 时间戳兼容桥的两种形状：毫秒 number / ISO string。 */
export function toMs(ts: unknown): number {
  if (typeof ts === "number" && Number.isFinite(ts)) return ts;
  if (typeof ts === "string") return Date.parse(ts) || 0;
  return 0;
}

/**
 * 这一步的时间窗：from = 最早证据；to = 后面第一个有证据步骤的最早证据，没有就到现在。
 * 没有证据返回 null —— 不猜「大概是什么时候」。
 */
export function stepTimeWindow(steps: readonly StepProgress[], index: number, now: number): StepWindow | null {
  const row = steps[index];
  const from = row?.evidenceFrom ?? row?.evidenceTs;
  if (!from || from <= 0) return null;
  let to = now;
  for (let i = index + 1; i < steps.length; i += 1) {
    const next = steps[i]?.evidenceFrom;
    if (next && next > from) {
      to = next;
      break;
    }
  }
  if (!Number.isFinite(to) || to < from) to = now;
  return { from, to };
}

function inWindow(ts: unknown, window: StepWindow | null): ts is number | string {
  if (!window) return false;
  const at = toMs(ts);
  return at >= window.from && at <= window.to;
}

function isWriteOrDelivery(name: unknown): boolean {
  const tool = String(name ?? "").toLowerCase();
  return WRITE_TOOLS.has(tool) || DELIVER_TOOLS.has(tool);
}

/**
 * 本步碰过的文件。同一路径在一个窗口里出现多次只留最后一次，
 * 但工具名优先留写入那条（只有写入才有写入前原文可看）。
 */
export function stepArtifacts(items: readonly WorkflowToolLike[], window: StepWindow | null): StepArtifact[] {
  if (!window) return [];
  const byPath = new Map<string, StepArtifact>();
  for (const item of items) {
    if (item.kind !== "tool") continue;
    if (!isWriteOrDelivery(item.name)) continue;
    if (!inWindow(item.ts, window)) continue;
    const path = toolPath(item.args);
    if (!path) continue;
    const ts = toMs(item.ts);
    const tool = String(item.name ?? "").toLowerCase();
    const prev = byPath.get(path);
    if (prev && WRITE_TOOLS.has(prev.tool) && !WRITE_TOOLS.has(tool)) continue;
    byPath.delete(path);
    byPath.set(path, { path, ts, tool });
  }
  return [...byPath.values()].sort((a, b) => b.ts - a.ts);
}

const LINK_RE = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:issues|pull)\/\d+/g;

/** 本步出现过的 GitHub issue / PR 链接（`gh issue create` 的结果常只在这里）。 */
export function stepLinks(items: readonly WorkflowToolLike[], window: StepWindow | null): StepLink[] {
  if (!window) return [];
  const seen = new Set<string>();
  const out: StepLink[] = [];
  for (const item of items) {
    if (!inWindow(item.ts, window)) continue;
    const text = [item.result, item.output, item.text].filter((v): v is string => typeof v === "string").join("\n");
    for (const match of text.match(LINK_RE) ?? []) {
      const url = match.replace(/[.,;:!?)]+$/, "");
      if (seen.has(url)) continue;
      seen.add(url);
      const kind = url.includes("/pull/") ? "PR" : "Issue";
      const number = url.match(/\/(\d+)$/)?.[1] ?? "";
      out.push({ url, label: `${kind} #${number}` });
    }
  }
  return out;
}

function oneLine(text: string, max = 160): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** 本步跑过的命令 / 工具。只留可读的一条，完整输出交给弹窗折叠展示。 */
export function stepCommands(items: readonly WorkflowToolLike[], window: StepWindow | null): StepCommand[] {
  if (!window) return [];
  const out: StepCommand[] = [];
  for (const item of items) {
    if (!inWindow(item.ts, window)) continue;
    const ts = toMs(item.ts);
    if (item.kind === "bash") {
      const command = String(item.command ?? "");
      if (!command) continue;
      out.push({
        id: item.id ?? `bash-${ts}`,
        name: "bash",
        label: oneLine(command),
        result: String(item.output ?? ""),
        error: typeof item.exitCode === "number" && item.exitCode !== 0,
        ts,
      });
      continue;
    }
    if (item.kind !== "tool") continue;
    const name = String(item.name ?? "");
    if (!name || name === "open_preview") continue;
    const path = toolPath(item.args);
    out.push({
      id: item.id ?? `${name}-${ts}`,
      name,
      label: path ? `${name} ${oneLine(path, 100)}` : name,
      result: String(item.result ?? ""),
      error: Boolean(item.isError) || item.status === "error",
      ts,
    });
  }
  return out.sort((a, b) => a.ts - b.ts);
}

/** 本步里助手的原话（最近几条）——给弹窗一个「为什么这么做」的摘要。 */
export function stepTranscript(
  items: readonly WorkflowToolLike[],
  window: StepWindow | null,
  limit = 4,
): StepTranscript[] {
  if (!window) return [];
  const rows: StepTranscript[] = [];
  for (const item of items) {
    if (item.kind !== "assistant") continue;
    if (!inWindow(item.ts, window)) continue;
    const text = String(item.text ?? "").trim();
    if (!text) continue;
    rows.push({ ts: toMs(item.ts), text });
  }
  return rows.slice(-limit);
}

/**
 * 旧桥实时推来的工具条目不带 ts（会话没重新载入时一直如此），按时间窗归属时会整批漏掉。
 * 条目本来就按时间顺序排：缺 ts 的沿用前一条有 ts 的（通常就是发起它的那条助手消息）。
 */
export function inheritTs<T extends WorkflowToolLike>(items: readonly T[]): T[] {
  let last: number | string | undefined;
  return items.map((item) => {
    if (toMs(item.ts) > 0) {
      last = item.ts;
      return item;
    }
    return last === undefined ? item : { ...item, ts: last };
  });
}

export function stepBundle(
  raw: readonly WorkflowToolLike[],
  steps: readonly StepProgress[],
  index: number,
  now: number,
): StepBundle {
  const items = inheritTs(raw);
  const window = stepTimeWindow(steps, index, now);
  return {
    window,
    artifacts: stepArtifacts(items, window),
    links: stepLinks(items, window),
    commands: stepCommands(items, window),
    transcript: stepTranscript(items, window),
  };
}
