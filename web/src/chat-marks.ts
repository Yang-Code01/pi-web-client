import type { ToolItem } from "./types.ts";

/** #341: 折叠卡里一行更新的状态 —— 与执行面板计划区同一套记号。 */
export function todoStatus(item: ToolItem): string {
  const args = item.args && typeof item.args === "object" ? (item.args as Record<string, unknown>) : {};
  const action = typeof args.action === "string" ? args.action : "";
  if (action === "clear") return "cleared";
  const status = typeof args.status === "string" ? args.status : "";
  if (status === "completed" || status === "in_progress") return status;
  const tasks = item.plan?.tasks.filter((task) => task.status !== "deleted") ?? [];
  return tasks.length && tasks.every((task) => task.status === "completed") ? "completed" : "pending";
}

export function todoMark(item: ToolItem): string {
  if (item.isError || item.status === "error") return "!";
  const status = todoStatus(item);
  if (status === "completed") return "✓";
  if (status === "in_progress") return "◌";
  if (status === "cleared") return "—";
  return "○";
}

export function durationText(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return "";
  return `${Math.round(ms / 100) / 10}s`;
}
