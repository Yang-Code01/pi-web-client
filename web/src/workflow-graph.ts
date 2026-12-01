/**
 * 工作流的「流程图」排版：纯函数，不碰 DOM。
 *
 * 竖向分层：每一步的层 = 从起点到它的最长路径长度，所以「跳过某步」的边永远向下、
 * 汇合点（实现 / 并行实现 → 评审）落在两条来路的下一层。同层的节点横排、居中。
 * 跨层的边（拷问 → 写规格 / 实现）标 `skip`，画的人把它绕到左侧通道，不压在中间节点上。
 */

import { stepNextIds, type Workflow } from "./workflow.ts";

export interface GraphNode {
  id: string;
  /** 第几层（0 = 起点）。 */
  depth: number;
  /** 同层里的第几个（0 起）。 */
  col: number;
  /** 这一层共几个。 */
  width: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  /** 是这一步的默认去向（next[0]）。 */
  primary: boolean;
  /** 跨了不止一层：要绕开中间节点。 */
  skip: boolean;
  /** 跨层边的通道编号（1 起），同一张图里各不相同，越大越靠外。普通边是 0。 */
  lane: number;
}

export interface WorkflowGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  depth: number;
  /** 最宽那一层有几个节点。 */
  breadth: number;
}

export function workflowGraph(workflow: Workflow): WorkflowGraph {
  const steps = workflow.steps;
  const startId = workflow.start && steps.some((s) => s.id === workflow.start) ? workflow.start : steps[0]?.id;
  const next = new Map(steps.map((step) => [step.id, stepNextIds(workflow, step)]));

  // 最长路径分层。环路（坏数据）靠迭代上限截断：最多 steps.length 轮就该稳定。
  const depth = new Map<string, number>();
  if (startId) depth.set(startId, 0);
  for (let round = 0; round < steps.length; round += 1) {
    let changed = false;
    for (const step of steps) {
      const d = depth.get(step.id);
      if (d === undefined) continue;
      for (const to of next.get(step.id) ?? []) {
        if ((depth.get(to) ?? -1) < d + 1 && d + 1 < steps.length) {
          depth.set(to, d + 1);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  // 起点走不到的步骤（数据里有、路线里没有）放到最下面一层之后，免得凭空消失。
  let maxDepth = Math.max(0, ...depth.values());
  for (const step of steps) {
    if (!depth.has(step.id)) depth.set(step.id, ++maxDepth);
  }

  const rows = new Map<number, string[]>();
  for (const step of steps) {
    const d = depth.get(step.id)!;
    rows.set(d, [...(rows.get(d) ?? []), step.id]);
  }
  const nodes: GraphNode[] = steps.map((step) => {
    const d = depth.get(step.id)!;
    const row = rows.get(d)!;
    return { id: step.id, depth: d, col: row.indexOf(step.id), width: row.length };
  });

  const edges: GraphEdge[] = [];
  let lane = 0;
  for (const step of steps) {
    (next.get(step.id) ?? []).forEach((to, index) => {
      const skip = depth.get(to)! - depth.get(step.id)! > 1;
      edges.push({ from: step.id, to, primary: index === 0, skip, lane: skip ? ++lane : 0 });
    });
  }
  return {
    nodes,
    edges,
    depth: nodes.length ? Math.max(...nodes.map((node) => node.depth)) + 1 : 0,
    breadth: rows.size ? Math.max(...[...rows.values()].map((row) => row.length)) : 0,
  };
}

/** 哪些步骤指向它（「来自」）。 */
export function stepSources(workflow: Workflow, id: string): string[] {
  return workflow.steps.filter((step) => stepNextIds(workflow, step).includes(id)).map((step) => step.id);
}
