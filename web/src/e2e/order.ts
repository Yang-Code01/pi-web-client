/**
 * 用例库的子组切分与依赖拓扑排序（纯逻辑，零 DOM 依赖）。
 */

export interface OrderableCase {
  name: string;
  suite?: string;
  dependsOn?: string[];
}

export interface SuiteInfo {
  /** 空串表示该组内未指定子组的用例。 */
  suite: string;
  count: number;
}

/** 组内按子组汇总；若整组没有任何用例设置 `suite`，返回空数组（左栏不展开子组）。 */
export function groupSuites(cases: { group: string; suite?: string }[], group: string): SuiteInfo[] {
  const mine = cases.filter((c) => c.group === group);
  if (!mine.some((c) => Boolean(c.suite?.trim()))) return [];
  const counts = new Map<string, number>();
  for (const c of mine) {
    const s = c.suite?.trim() ?? "";
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([suite, count]) => ({ suite, count }))
    .sort((a, b) => {
      if (!a.suite) return 1;
      if (!b.suite) return -1;
      return a.suite.localeCompare(b.suite);
    });
}

/** 按前置依赖做稳定拓扑排序（无依赖的土台排最前，同层按名称自然排序，环路不死循环）。 */
export function topoSortCases<T extends OrderableCase>(items: T[]): T[] {
  const byName = new Map(items.map((c) => [c.name, c]));
  const indeg = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const c of items) {
    indeg.set(c.name, 0);
    children.set(c.name, []);
  }
  for (const c of items) {
    const deps = (c.dependsOn ?? []).filter((d) => d !== c.name && byName.has(d));
    indeg.set(c.name, deps.length);
    for (const d of deps) children.get(d)?.push(c.name);
  }
  const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  const ready = items
    .filter((c) => (indeg.get(c.name) ?? 0) === 0)
    .map((c) => c.name)
    .sort(cmp);
  const out: T[] = [];
  const seen = new Set<string>();
  while (ready.length) {
    const cur = ready.shift()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    const node = byName.get(cur);
    if (node) out.push(node);
    for (const next of children.get(cur) ?? []) {
      const left = (indeg.get(next) ?? 1) - 1;
      indeg.set(next, left);
      if (left === 0) {
        ready.push(next);
        ready.sort(cmp);
      }
    }
  }
  // 环路兜底：剩下的按名称追加，绝不丢用例。
  const rest = items.filter((c) => !seen.has(c.name)).sort((a, b) => cmp(a.name, b.name));
  return [...out, ...rest];
}

/** 统计每条用例在当前列表里被多少条下游用例依赖。 */
export function dependentsMap(items: OrderableCase[]): Map<string, number> {
  const valid = new Set(items.map((c) => c.name));
  const counts = new Map<string, number>();
  for (const c of items) {
    for (const d of c.dependsOn ?? []) {
      if (d !== c.name && valid.has(d)) counts.set(d, (counts.get(d) ?? 0) + 1);
    }
  }
  return counts;
}

export interface BatchButtonSnapshot {
  group: string;
  suite: string;
  status: "running" | "done";
  items: { status: string }[];
}

export type BatchButtonState =
  { kind: "idle" } | { kind: "active"; done: number; total: number } | { kind: "blocked"; group: string };

/** 批量执行按钮三态：无任务可执行 / 当前组运行中可查进度 / 其他组运行中互斥禁用。 */
export function batchButtonState(
  active: BatchButtonSnapshot | null | undefined,
  group: string | null,
  suite: string | null,
): BatchButtonState {
  if (active?.status !== "running") return { kind: "idle" };
  const activeSuite = active.suite.trim() || null;
  const targetSuite = (suite ?? "").trim() || null;
  if (active.group === group && activeSuite === targetSuite) {
    const done = active.items.filter(
      (i) => i.status === "pass" || i.status === "fail" || i.status === "blocked",
    ).length;
    return { kind: "active", done, total: active.items.length };
  }
  return { kind: "blocked", group: active.group };
}
