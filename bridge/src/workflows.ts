/**
 * 自定义工作流：存成 JSON 文件，网页在流程图弹窗里编辑。
 *
 * 两处：全局 `<agentDir>/workflows/<id>.json`（所有项目都看得到），项目 `<cwd>/.pi/workflows/<id>.json`
 * （跟着仓库走，可以提交给同事）。合并在网页做：项目 > 全局 > 内置，同 id 覆盖 —— 所以「在内置基础上改」
 * 就是存一份同 id 的文件，「还原内置」就是删掉它。
 *
 * 文件是人也会手改的，读的时候逐字段清洗：坏的步骤丢掉、坏文件整份跳过，不让一份坏 JSON 弄坏右栏。
 */

import fs from "node:fs";
import path from "node:path";
import { agentDir, ensureDir } from "./paths.ts";

export type WorkflowScope = "global" | "project";

export interface StoredStep {
  id: string;
  label: string;
  desc: string;
  skillDesc?: string;
  skill?: string;
  skills?: string[];
  optional?: boolean;
  next?: string[];
}

export interface StoredWorkflow {
  id: string;
  name: string;
  summary: string;
  start?: string;
  steps: StoredStep[];
}

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MAX_STEPS = 60;

function str(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function cleanId(value: unknown): string | null {
  const id = str(value, 64).trim();
  return ID_RE.test(id) ? id : null;
}

function cleanSkill(value: unknown): string | undefined {
  const name = str(value, 80)
    .trim()
    .replace(/^\/?(skill:)?/, "");
  return name && /^[\w.:-]+$/.test(name) ? name : undefined;
}

/** 把任意输入洗成一份合法流程；没有一个合法步骤就是 null。 */
export function sanitizeWorkflow(raw: unknown): StoredWorkflow | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Record<string, unknown>;
  const id = cleanId(input.id);
  if (!id) return null;
  const steps: StoredStep[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(input.steps) ? input.steps.slice(0, MAX_STEPS) : []) {
    if (!item || typeof item !== "object") continue;
    const s = item as Record<string, unknown>;
    const sid = cleanId(s.id);
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    const step: StoredStep = { id: sid, label: str(s.label, 80).trim() || sid, desc: str(s.desc, 2000) };
    const note = str(s.skillDesc, 2000).trim();
    if (note) step.skillDesc = note;
    const skill = cleanSkill(s.skill);
    if (skill) step.skill = skill;
    const extra = Array.isArray(s.skills) ? s.skills.map(cleanSkill).filter((x): x is string => !!x) : [];
    if (extra.length) step.skills = [...new Set(extra)].slice(0, 8);
    if (s.optional === true) step.optional = true;
    if (Array.isArray(s.next))
      step.next = s.next
        .map(cleanId)
        .filter((x): x is string => !!x)
        .slice(0, 8);
    steps.push(step);
  }
  if (!steps.length) return null;
  // 去向只留真实存在、不是自己的步骤。
  for (const step of steps) {
    if (step.next) step.next = [...new Set(step.next.filter((n) => n !== step.id && seen.has(n)))];
  }
  const start = cleanId(input.start);
  const out: StoredWorkflow = { id, name: str(input.name, 80).trim() || id, summary: str(input.summary, 500), steps };
  if (start && seen.has(start)) out.start = start;
  return out;
}

export function workflowDir(scope: WorkflowScope, cwd: string | null): string | null {
  if (scope === "global") return path.join(agentDir(), "workflows");
  return cwd ? path.join(cwd, ".pi", "workflows") : null;
}

export function listWorkflows(dir: string | null): StoredWorkflow[] {
  if (!dir) return [];
  let names: string[];
  try {
    names = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    return [];
  }
  const out: StoredWorkflow[] = [];
  for (const name of names) {
    try {
      const workflow = sanitizeWorkflow(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
      if (workflow && !out.some((w) => w.id === workflow.id)) out.push(workflow);
    } catch {
      // 坏文件跳过：人手改坏的 JSON 不该让整个右栏读不出来。
    }
  }
  return out;
}

export function saveWorkflow(scope: WorkflowScope, cwd: string | null, raw: unknown): StoredWorkflow {
  const dir = workflowDir(scope, cwd);
  if (!dir) throw new Error("没有项目目录，只能存到全局");
  const workflow = sanitizeWorkflow(raw);
  if (!workflow) throw new Error("流程不完整：至少要有一个步骤和合法的 id");
  ensureDir(dir);
  const file = path.join(dir, `${workflow.id}.json`);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(workflow, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return workflow;
}

export function deleteWorkflow(scope: WorkflowScope, cwd: string | null, id: unknown): boolean {
  const dir = workflowDir(scope, cwd);
  const clean = cleanId(id);
  if (!dir || !clean) return false;
  try {
    fs.unlinkSync(path.join(dir, `${clean}.json`));
    return true;
  } catch {
    return false;
  }
}
