/**
 * 比喻（#876）：像的地方 + **哪里不像**。
 *
 * 两半必须都在（`validate.ts` 的 `readAnalogy` 会拒掉只讲像的那种）：比喻的价值全在「映射到哪一步
 * 就断了」，只讲像等于把人带到错的地方。所以「哪里不像」不是附注，是这张图的另一半，画在虚线框里
 * （与 `spec.md` 里「漏掉的东西画虚线空框」同一个记号）。
 */
import { tr } from "../../i18n/index.ts";
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Analogy } from "../validate.ts";
import { readAnalogy } from "../validate.ts";
import { arrowSvg, drawFigure } from "./shared.ts";

function paintAnalogy(value: Analogy, fig: HTMLElement): void {
  const table = el("div", "lp-analogy-pairs");
  for (const pair of value.pairs) {
    const row = el("p", "lp-analogy-pair");
    row.append(el("span", "lp-analogy-left", pair.left));
    row.append(arrowSvg("lp-arrow lp-analogy-tie"));
    row.append(el("span", "lp-analogy-right", pair.right || tr("（没写像的东西）")));
    table.append(row);
  }
  fig.append(table);

  const gap = el("div", "lp-analogy-breaks");
  gap.append(el("p", "lp-analogy-breaks-cap", tr("哪里不像")));
  for (const line of value.breaks) gap.append(el("p", "lp-analogy-break", line));
  fig.append(gap);
}

/** `{"t":"view","kind":"analogy","pairs":[{left,right}],"breaks":[…]}` → 一个 `<figure>`。 */
export function drawAnalogy(block: Block, live = false): HTMLElement | null {
  return drawFigure(block, readAnalogy(block), live, "lp-analogy", paintAnalogy);
}
