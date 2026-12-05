/**
 * 一层套一层（#875）：由外到里。
 *
 * 用真的嵌套盒子（外层的边框包着内层），不用同心圆：盒子在窄窗里只是变窄，同心圆会变成一摞椭圆。
 * 几层就套几层，每层头上写名字 + 一句大白话；外层的框比内层淡一点，往里走越来越实。
 */
import { tr } from "../../i18n/index.ts";
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Layer, Layers } from "../validate.ts";
import { readLayers } from "../validate.ts";
import { drawFigure } from "./shared.ts";

/** 一层：名字 + 大白话，外面套着它的上一层。 */
function layerEl(layer: Layer, depth: number, total: number): HTMLElement {
  const box = el("div", "lp-layer");
  box.dataset.depth = String(depth);
  box.dataset.outer = String(total - depth);
  const head = el("p", "lp-layer-head");
  head.append(el("span", "lp-layer-name", layer.name));
  if (layer.note) head.append(el("span", "lp-layer-note", layer.note));
  box.append(head);
  return box;
}

function paintLayers(value: Layers, fig: HTMLElement): void {
  fig.append(el("p", "lp-layer-hint", tr("由外到里")));
  const total = value.layers.length;
  // 从里往外套：最里面那层先建，再一层层包上去。
  let inner: HTMLElement | null = null;
  for (let i = total - 1; i >= 0; i -= 1) {
    const box = layerEl(value.layers[i], i + 1, total);
    if (inner) box.append(inner);
    inner = box;
  }
  if (inner) fig.append(inner);
}

/** `{"t":"view","kind":"layers","layers":[{name,note}]}` → 一个 `<figure>`。 */
export function drawLayers(block: Block, live = false): HTMLElement | null {
  return drawFigure(block, readLayers(block), live, "lp-layers", paintLayers);
}
