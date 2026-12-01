/**
 * 工作流合约：网页每次推进/切步时写一份面向前台模型的 hint，pi 扩展在下一轮读它。
 *
 * 为什么落文件而不是塞进 prompt：`ask_user_question` 的答案、子代理、重试都不是一次新的
 * `prompt`，只有文件能被每一轮 `before_agent_start` / `agent_before_settle` 重新读到。
 * 文件按会话 id 分，进程退出不清理 —— 下次打开同一会话仍在同一步。
 */

import fs from "node:fs";
import path from "node:path";
import { ensureDir, statePath } from "./paths.ts";

export interface WorkflowNext {
  id: string;
  label: string;
}

export interface WorkflowHint {
  workflow: string;
  workflowName: string;
  stepId: string;
  stepLabel: string;
  done: number;
  total: number;
  next: WorkflowNext[];
  /** 网页还有更早的对话没加载：自动判定可能偏低。 */
  partial?: boolean;
  /** 每次写文件时由桥重打，扩展据此判断「换了新 hint」。 */
  updatedAt: string;
}

export function workflowHintFile(sessionId: string): string {
  return statePath("workflow", `${sessionId}.json`);
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** 只收页面需要的字段；不合法就返回 null（宁可不注入，也不把半份状态喂给模型）。 */
export function sanitizeWorkflowHint(raw: unknown): WorkflowHint | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const workflow = text(value.workflow, 80);
  const workflowName = text(value.workflowName, 120);
  const stepId = text(value.stepId, 80);
  const stepLabel = text(value.stepLabel, 120);
  if (!workflow || !stepId || !stepLabel) return null;
  const done = Number(value.done);
  const total = Number(value.total);
  if (!Number.isFinite(done) || !Number.isFinite(total) || done < 0 || total < 0) return null;
  const next: WorkflowNext[] = [];
  if (Array.isArray(value.next)) {
    for (const row of value.next.slice(0, 8)) {
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      const item = row as Record<string, unknown>;
      const id = text(item.id, 80);
      const label = text(item.label, 120);
      if (id && label) next.push({ id, label });
    }
  }
  return {
    workflow,
    workflowName: workflowName || workflow,
    stepId,
    stepLabel,
    done: Math.round(done),
    total: Math.round(total),
    next,
    ...(value.partial === true ? { partial: true } : {}),
    updatedAt: new Date().toISOString(),
  };
}

/** 写 hint；返回实际落盘的那份（updatedAt 由这里重打）。 */
export function writeWorkflowHint(sessionId: string, raw: unknown): WorkflowHint | null {
  const hint = sanitizeWorkflowHint(raw);
  if (!hint) {
    clearWorkflowHint(sessionId);
    return null;
  }
  const file = workflowHintFile(sessionId);
  ensureDir(path.dirname(file));
  // 先写临时文件再改名：扩展可能正好在读，不让它读到半份。
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(hint));
  fs.renameSync(tmp, file);
  return hint;
}

export function clearWorkflowHint(sessionId: string): void {
  fs.rmSync(workflowHintFile(sessionId), { force: true });
}
