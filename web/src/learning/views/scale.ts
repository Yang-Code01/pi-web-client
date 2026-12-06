/**
 * 按比例画大小（#875）：几样东西差多少量级。
 *
 * 条的宽度 = `value / max`：这是整张图的全部内容，所以「数值读不出来 / 负数 / 全是 0」一律降级，
 * 不画一排等宽的空条假装有内容。数值照原样写在右边（模型自己带单位，页面不替它换算）。
 */
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Scale } from "../validate.ts";
import { readScale } from "../validate.ts";
import { drawFigure } from "./shared.ts";

/** 一个数值怎么念：整数原样，小数留两位（模型偶尔写 0.4）。 */
function valueText(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function paintScale(value: Scale, fig: HTMLElement): void {
  const rows = el("div", "lp-scale-rows");
  for (const item of value.items) {
    const row = el("div", "lp-scale-row");
    row.append(el("span", "lp-scale-name", item.name));
    const track = el("span", "lp-scale-track");
    const fill = el("span", "lp-scale-fill");
    // 宽度就是比例：`max` 保证它是 0~100，不夹不改（改了就骗人）。
    fill.style.width = `${(item.value / value.max) * 100}%`;
    track.append(fill);
    row.append(track, el("span", "lp-scale-value", valueText(item.value)));
    rows.append(row);
  }
  fig.append(rows);
}

/** `{"t":"view","kind":"scale","items":[{name,value}]}` → 一个 `<figure>`。 */
export function drawScale(block: Block, live = false): HTMLElement | null {
  return drawFigure(block, readScale(block), live, "lp-scale", paintScale);
}
