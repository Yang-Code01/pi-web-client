/**
 * 局域网回归用例市场的安装 / 删除队列与完成提示（Issue #1021）。
 * 从 `ext-manager.ts` 拆出，守住 `size-budget.json` 行数预算。
 */
import { tr } from "./i18n/index.ts";
import { lanE2eGroupName, type LanMarketE2eGroup } from "./lan-market-query.ts";
import type { LanE2eNotice, LanE2eSelection } from "./lan-market-e2e.ts";
import type { LanMarketItem } from "./ext-manager.ts";

interface GroupQueue {
  op: "install" | "delete";
  group: string;
  groupKey: string;
  items: LanMarketItem[];
  ok: number;
  failed: string[];
}

export interface LanE2eOpsHost {
  isBusy: () => boolean;
  scope: () => "global" | "project";
  lanOp: (req: Record<string, unknown>, key?: string) => void;
  flash: (text: string, bad?: boolean) => void;
  refreshMarket: () => void;
  repaint: () => void;
}

export class LanE2eMarketOps {
  readonly sel: LanE2eSelection = { groupKey: null, suite: null, caseKey: null };
  notice: LanE2eNotice | null = null;
  private single: { group: string; name: string } | null = null;
  private queue: GroupQueue | null = null;
  private readonly host: LanE2eOpsHost;

  constructor(host: LanE2eOpsHost) {
    this.host = host;
  }

  dismissNotice(): void {
    this.notice = null;
    this.host.repaint();
  }

  rememberSingle(it: LanMarketItem): void {
    const e2eName = it.e2e?.name?.trim() ?? "";
    this.single = it.type === "e2e" ? { group: lanE2eGroupName(it), name: e2eName || it.name || it.id } : null;
  }

  startGroup(op: "install" | "delete", group: LanMarketE2eGroup, items: LanMarketItem[]): void {
    if (!items.length || this.host.isBusy()) return;
    this.notice = null;
    this.queue = { op, group: group.group, groupKey: group.key, items: [...items], ok: 0, failed: [] };
    this.stepQueue();
  }

  /**
   * 处理 `market.op` 回包。返回 `true` 表示已被整组队列或单条 e2e 安装消费（调用方仍需按需刷新）。
   */
  onMarketOp(ok: boolean, op: string, error?: string): { handledQueue: boolean; flashed: boolean } {
    if (this.queue) {
      if (ok) this.queue.ok += 1;
      else this.queue.failed.push(error ?? tr("操作失败"));
      this.stepQueue();
      return { handledQueue: true, flashed: true };
    }
    const single = this.single;
    this.single = null;
    if (ok && op === "market.install" && single) {
      const text = tr("已将「{p1}」加入「我的用例库」，可前往执行", { p1: single.name });
      this.notice = { text, group: single.group, name: single.name };
      this.host.flash(text, false);
      return { handledQueue: false, flashed: true };
    }
    return { handledQueue: false, flashed: false };
  }

  private stepQueue(): void {
    const q = this.queue;
    if (!q) return;
    const next = q.items.shift();
    if (!next) {
      this.queue = null;
      this.finishQueue(q);
      return;
    }
    const key = `${q.op === "install" ? "install-group" : "delete-group"}:${q.groupKey}`;
    if (q.op === "install") {
      this.host.lanOp(
        {
          type: "market.install",
          publisher: next.publisher,
          id: next.id,
          scope: this.host.scope(),
          vars: {},
        },
        key,
      );
    } else {
      this.host.lanOp({ type: "market.delete", publisher: next.publisher, id: next.id }, key);
    }
  }

  private finishQueue(q: GroupQueue): void {
    const bad = q.failed.length > 0;
    if (q.op === "install") {
      this.notice = {
        text: bad
          ? tr("整组「{p1}」安装完成：成功 {p2} 条，失败 {p3} 条（已加入「我的用例库」，可前往执行）", {
              p1: q.group,
              p2: q.ok,
              p3: q.failed.length,
            })
          : tr("已将整组「{p1}」（{p2} 条）加入「我的用例库」，可前往执行", { p1: q.group, p2: q.ok }),
        group: q.ok > 0 ? q.group : undefined,
        bad: q.ok === 0 && bad,
      };
    } else {
      this.notice = {
        text: bad
          ? tr("删除整组「{p1}」完成：成功 {p2} 条，失败 {p3} 条", { p1: q.group, p2: q.ok, p3: q.failed.length })
          : tr("已从市场删除整组「{p1}」（{p2} 条）", { p1: q.group, p2: q.ok }),
        bad,
      };
    }
    this.host.refreshMarket();
    this.host.repaint();
  }
}
