import { readJson, statePath, writeJson } from "./config.ts";

/**
 * 被移除的在线 nodeId。独立落盘，不进关系记录，也不进状态 / 找人接口：
 * 只用来挡住「下一次轮询又把在线的人合并回通讯录」（#383）。
 */
export class Ignored {
  private set = new Set<string>();

  constructor(private readonly log: (msg: string) => void) {
    const raw = readJson<{ nodeIds?: unknown }>(statePath("ignored.json"), {});
    this.set = new Set(
      Array.isArray(raw.nodeIds) ? raw.nodeIds.filter((id): id is string => typeof id === "string") : [],
    );
  }

  private save(): void {
    try {
      writeJson(statePath("ignored.json"), { nodeIds: [...this.set] });
    } catch (err) {
      this.log(`忽略名单落盘失败：${(err as Error).message}`);
    }
  }

  has(nodeId: string): boolean {
    return this.set.has(nodeId);
  }

  add(nodeId: string): void {
    if (!nodeId || this.set.has(nodeId)) return;
    this.set.add(nodeId);
    this.save();
  }

  clear(): void {
    if (!this.set.size) return;
    this.set.clear();
    this.save();
  }

  size(): number {
    return this.set.size;
  }

  list(): string[] {
    return [...this.set];
  }
}
