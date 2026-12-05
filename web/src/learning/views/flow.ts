/**
 * 时序图（#874）：谁把什么交给谁、按先后。
 *
 * 不画「泳道 + 竖线」的经典时序图：五个角色在 720px 里每人分 140px，名字一长就压住；
 * 窄弹窗（#869 定的 640px 折叠档）里更没地方。这里一步一行：`甲 → 乙` + 这一步做了什么，
 * 顺序由上下位置表示，角色表单独列一行 —— 横着永远放得下。
 */
import { tr } from "../../i18n/index.ts";
import { el } from "../dom.ts";
import type { Block } from "../stream.ts";
import type { Flow, FlowStep } from "../validate.ts";
import { readFlow } from "../validate.ts";
import { arrowSvg, drawFigure } from "./shared.ts";

/** 角色表：这一来一往有哪几方（就这几行，用户先认得名字再看步骤）。 */
function castEl(flow: Flow): HTMLElement {
  const cast = el("p", "lp-flow-cast");
  for (const actor of flow.actors) cast.append(el("span", "lp-flow-actor", actor.name));
  return cast;
}

/**
 * 「谁交给谁」那一行。同一方自己一步（`from === to`）时只写一个名字：
 * 两个一样的名字中间夹个箭头，看起来像「它在跟自己交接」。
 */
function handEl(step: FlowStep, nameOf: (id: string) => string): HTMLElement {
  const hand = el("p", "lp-flow-hand");
  const from = nameOf(step.from);
  const to = nameOf(step.to);
  if (from) hand.append(el("span", "lp-flow-actor", from));
  if (from && to && step.from !== step.to) hand.append(arrowSvg());
  if (to && step.from !== step.to) hand.append(el("span", "lp-flow-actor", to));
  return hand;
}

/** 一步：交给谁、干了什么、为什么（`at` 是模型标的先后，例如「第 1 步」「启动时」）。 */
function stepEl(step: FlowStep, nameOf: (id: string) => string): HTMLElement {
  const li = el("li", "lp-flow-step");
  if (step.at) li.append(el("span", "lp-flow-at", step.at));
  li.append(handEl(step, nameOf));
  if (step.title) li.append(el("p", "lp-flow-title", step.title));
  if (step.body) li.append(el("p", "lp-flow-body", step.body));
  return li;
}

function paintFlow(flow: Flow, fig: HTMLElement): void {
  const byId = new Map(flow.actors.map((actor) => [actor.id, actor.name]));
  const nameOf = (id: string): string => byId.get(id) ?? "";
  fig.append(castEl(flow));
  const steps = el("ol", "lp-flow-steps");
  steps.setAttribute("aria-label", tr("按先后排的几步"));
  for (const step of flow.steps) steps.append(stepEl(step, nameOf));
  fig.append(steps);
}

/** `{"t":"view","kind":"flow","actors":[{id,name}],"steps":[{from,to,at,title,body}]}` → 一个 `<figure>`。 */
export function drawFlow(block: Block, live = false): HTMLElement | null {
  return drawFigure(block, readFlow(block), live, "lp-flow", paintFlow);
}
