/**
 * 因果链（#876）：一环接一环。
 *
 * 竖着排、每两环之间一支向下的真箭头：链的方向是这一种图唯一的语义，横排到第三环就得算换行位置，
 * 竖排只要往下长。环与环之间不是「并列」（那是 `timeline`），所以中间必须有箭头。
 */
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Cause } from "../validate.ts";
import { readCause } from "../validate.ts";
import { arrowDownSvg, drawFigure } from "./shared.ts";

function paintCause(value: Cause, fig: HTMLElement): void {
  const list = el("ol", "lp-cause-links");
  for (const [i, link] of value.links.entries()) {
    const item = el("li", "lp-cause-link");
    item.append(el("span", "lp-cause-title", link.title));
    if (link.note) item.append(el("span", "lp-cause-note", link.note));
    list.append(item);
    // 最后一环后面不画箭头：链到头了，箭头指出去会让人以为还有下一环。
    if (i < value.links.length - 1) {
      const between = el("li", "lp-cause-arrow");
      // `aria-hidden` 挡不住读屏把 `<li>` 算进列表项数：同时换成不是列表项的语义。
      between.setAttribute("aria-hidden", "true");
      between.setAttribute("role", "presentation");
      between.append(arrowDownSvg());
      list.append(between);
    }
  }
  fig.append(list);
}

/** `{"t":"view","kind":"cause","chain":[{name,note}]}` → 一个 `<figure>`。 */
export function drawCause(block: Block, live = false): HTMLElement | null {
  return drawFigure(block, readCause(block), live, "lp-cause", paintCause);
}
