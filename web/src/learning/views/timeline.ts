/**
 * 时间线（#875）：按先后一串事件。
 *
 * 一条竖线 + 每件事一颗点：顺序由上下位置读，`at` 是模型给的先后（日期、第几版、第几天）。
 * 用竖线不用横排：横排在窄窗里必然要横滚，而「谁先谁后」正是这一种图唯一的语义。
 */
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Timeline } from "../validate.ts";
import { readTimeline } from "../validate.ts";
import { drawFigure } from "./shared.ts";

function paintTimeline(value: Timeline, fig: HTMLElement): void {
  const list = el("ol", "lp-time");
  for (const event of value.events) {
    const item = el("li", "lp-time-item");
    if (event.at) item.append(el("span", "lp-time-at", event.at));
    if (event.title) item.append(el("p", "lp-time-title", event.title));
    if (event.body) item.append(el("p", "lp-time-body", event.body));
    list.append(item);
  }
  fig.append(list);
}

/** `{"t":"view","kind":"timeline","events":[{at,title,body}]}` → 一个 `<figure>`。 */
export function drawTimeline(block: Block, live = false): HTMLElement | null {
  return drawFigure(block, readTimeline(block), live, "lp-timeline", paintTimeline);
}
