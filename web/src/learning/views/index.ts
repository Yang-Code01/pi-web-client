/**
 * 结构化图的注册表（#874–#876）：`kind` → 谁来画。
 *
 * 一个 `kind` 一个文件，统一签名 `(block, live) => HTMLElement | null`。加第十一种图只需要
 * 在这里多一行 —— `blocks.ts` 不认识任何一种图的名字，它只问「这个 `kind` 有人认领吗」。
 *
 * `live` 是「这一块还没写完」（流式最后一个块）：读不全就返回 `null` 静默，等它写完再画。
 */
import type { Block } from "../stream.ts";
import { str } from "../validate.ts";
import { drawAnalogy } from "./analogy.ts";
import { drawCause } from "./cause.ts";
import { drawCompare } from "./compare.ts";
import { drawFormula } from "./formula.ts";
import { drawFlow } from "./flow.ts";
import { drawInstance } from "./instance.ts";
import { drawLayers } from "./layers.ts";
import { drawScale } from "./scale.ts";
import { drawTimeline } from "./timeline.ts";
import { drawTree } from "./tree.ts";
import { drawWeb } from "./web.ts";

type Drawer = (block: Block, live?: boolean) => HTMLElement | null;

const DRAWERS: Record<string, Drawer> = {
  tree: drawTree,
  web: drawWeb,
  flow: drawFlow,
  compare: drawCompare,
  layers: drawLayers,
  instance: drawInstance,
  timeline: drawTimeline,
  scale: drawScale,
  cause: drawCause,
  analogy: drawAnalogy,
  formula: drawFormula,
};

/** 这个 `kind` 有没有人画（没有的话 `blocks.ts` 给一行占位，别留个窟窿）。 */
export function isViewKind(kind: string): boolean {
  return Object.hasOwn(DRAWERS, kind);
}

/** 一个 `view` 块 → 一个节点；不认识的 `kind` 返回 `null`。 */
export function renderView(block: Block, live = false): HTMLElement | null {
  // 原型链上的键（`constructor` / `toString` / `__proto__`）也是真值：先问「自己有没有」。
  const drawer = Object.hasOwn(DRAWERS, str(block.kind)) ? DRAWERS[str(block.kind)] : null;
  return drawer ? drawer(block, live) : null;
}
