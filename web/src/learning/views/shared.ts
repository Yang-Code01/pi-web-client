/**
 * 结构化图共用的那一层（#874）：外壳、降级那一行、以及「读坏了怎么办」。
 *
 * 十一种图长得很不一样，但外面那圈一样：一个 `<figure>` + 可选的小标题，画不出来时给
 * **同一句**原因。各自写一遍的话，用户看到的会是十一种「为什么没有图」的说法。
 *
 * 读数据（`validate.ts`）与画（`<kind>.ts`）分开：读的那一半不碰 DOM，能在 node 里单测。
 */
import { tr } from "../../i18n/index.ts";
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Problem, Read } from "../validate.ts";
import { str } from "../validate.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

/** 图的外壳：一个 `<figure>`，有标题就配一行小标题。`extra` 是这一种图自己的类名。 */
export function figureShell(block: Block, extra: string): HTMLElement {
  const fig = el("figure", `lp-fig ${extra}`);
  fig.dataset.view = extra.replace(/^lp-/, "");
  const title = str(block.title);
  if (title) fig.append(el("figcaption", "lp-fig-cap", title));
  return fig;
}

/** 画不出来时那一行：一句人话 + 为什么（`live` 时由调用方静默，别在写一半时闪一句）。 */
export function degrade(block: Block, problem: Problem): HTMLElement {
  const fig = figureShell(block, "lp-view-bad");
  fig.dataset.why = problem.code;
  fig.append(el("p", "lp-note", tr("这张图没画出来：{why}", { why: reasonOf(problem) })));
  return fig;
}

/** 越界的原因翻译成一句人话。码在 `validate.ts`，话在这里 —— 那边不 import i18n。 */
export function reasonOf(problem: Problem): string {
  switch (problem.code) {
    case "no-root":
      return tr("没有根节点，画不出一棵树");
    case "no-center":
      return tr("没有中心那样东西，画不出它和谁有关");
    case "no-actors":
      return tr("没有角色，画不出一来一往的顺序");
    case "no-breaks":
      return tr("比喻没写「哪里不像」——只讲像的比喻会把人带偏");
    case "no-parts":
      return tr("没有解释公式里的符号");
    case "no-read":
      return tr("没写这句公式用大白话怎么读");
    case "empty":
      return tr("这一块里什么也没写");
    default:
      // 带数字的都在这里：拆成两个 switch，是因为一条函数里塞 15 个分支就到复杂度上限了。
      return numbered(problem);
  }
}

/** 原因里要填一个数（上限 / 下限 / 哪一行）的那些码。 */
function numbered(problem: Problem): string {
  switch (problem.code) {
    case "too-deep":
      return tr("层级太深了（最多 {max} 层）", { max: problem.max });
    case "too-wide":
      return tr("一层里东西太多（最多 {max} 项）", { max: problem.max });
    case "unknown-actor":
      return tr("引用了不存在的角色：{id}", { id: problem.id });
    case "too-many":
      return tr("东西太多了（最多 {max} 项）", { max: problem.max });
    case "too-long":
      // 同一个「超了」，但这里是 TeX 源码的字符数，不是条数：说成「项」会把人带偏。
      return tr("太长了（最多 {max} 个字符）", { max: problem.max });
    case "too-few":
      return tr("太少了（至少要 {min} 项）", { min: problem.min });
    case "misaligned":
      return tr("对比表的行与列对不齐（「{id}」这一行）", { id: problem.id });
    case "bad-value":
      return tr("数值读不出来（「{id}」这一项）", { id: problem.id });
    default:
      return tr("这一块的数据形状不对，读不出来");
  }
}

/**
 * 「读 → 画」的唯一入口：读坏了就降级（`live` 时不画也不说，等它写完），读好就交给 `paint`。
 *
 * 十一种图都这么写一行，于是「越界只降级那一张」是结构上保证的，而不是每张图自己记得。
 */
export function drawFigure<T>(
  block: Block,
  read: Read<T>,
  live: boolean,
  extra: string,
  paint: (value: T, fig: HTMLElement) => void,
): HTMLElement | null {
  if (!read.ok) return live ? null : degrade(block, read.problem);
  const fig = figureShell(block, extra);
  paint(read.value, fig);
  return fig;
}

/**
 * 一个手画的箭头（`currentColor` 描边，跟着主题走）。
 *
 * 图里的方向靠真箭头，不靠 `→` 这个字符：字符在不同字体下会掉成一横排标点，
 * 用户看到的是「甲→乙」三个字，而不是「甲交给乙」这件事。
 */
export function arrowSvg(cls = "lp-arrow"): SVGSVGElement {
  return arrowIn(cls, "0 0 16 8", "M0 4 H11", "M9 1 L13 4 L9 7");
}

/** 向下的箭头（因果链用）：同样的画法，转 90°。 */
export function arrowDownSvg(cls = "lp-arrow lp-arrow-down"): SVGSVGElement {
  return arrowIn(cls, "0 0 8 16", "M4 0 V11", "M1 8 L4 12 L7 8");
}

/** 一支手画的箭头：`viewBox` + 一条线 + 一个尖，全部 `currentColor`（跟着主题走）。 */
function arrowIn(cls: string, viewBox: string, line: string, head: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("class", cls);
  svg.setAttribute("aria-hidden", "true");
  const body = document.createElementNS(SVG_NS, "path");
  body.setAttribute("d", line);
  const tip = document.createElementNS(SVG_NS, "path");
  tip.setAttribute("d", head);
  for (const path of [body, tip]) {
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.5");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
  }
  svg.append(body, tip);
  return svg;
}
