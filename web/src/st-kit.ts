/**
 * 设置控制台（`.st-console`）那套小积木：小节头、设置行、统计卡、拨杆开关。纯 DOM 构造，不碰任何状态。
 * 从 app.ts 原样搬出（docs/PLAN-app-split.md），显示设置与各个设置页都用。
 */
import { createEl as el } from "./chat.ts";

/** 小节头：左边大写小标题，右边一行等宽小字（同本机管理的 .sys-section）。 */
export function stSection(label: string, meta?: string | HTMLElement): HTMLElement {
  const sec = el("div", "settings-group");
  sec.append(el("span", "settings-group__label", label));
  if (meta !== undefined) {
    if (typeof meta === "string") sec.append(el("span", "settings-group__meta", meta));
    else sec.append(meta);
  }
  return sec;
}

/** 一行设置：左名字 + 说明，右控件。控件可以是一组按钮。 */
export function stRow(
  name: string,
  desc: string,
  controls: HTMLElement | HTMLElement[],
  tag: "div" | "label" = "div",
): HTMLElement {
  const line = el(tag, desc ? "settings-row" : "settings-row no-hint");
  const label = el("span", "settings-label");
  label.append(el("span", "settings-name", name));
  const ctl = el("span", "settings-ctl");
  ctl.append(...(Array.isArray(controls) ? controls : [controls]));
  line.append(label, ctl);
  if (desc) line.append(el("span", "settings-hint", desc));
  return line;
}

/** 设置行（`settings-row`）：左名字 + 右控件；默认不带 hint 占位，`hint` 为真时留给 `.settings-hint` 一行。 */
export function stFieldRow(label: string, input: HTMLElement, hint = false): HTMLElement {
  const row = el("label", hint ? "settings-row" : "settings-row no-hint");
  row.append(el("span", "settings-label", label), input);
  return row;
}

/** 带 `.settings-hint` 说明占位的设置行。 */
export function stHintRow(label: string, input: HTMLElement): HTMLElement {
  return stFieldRow(label, input, true);
}

/** 统计卡一排。 */
export function stCards(items: { label: string; value: string; sub: string; cls?: string }[]): HTMLElement {
  const cards = el("div", "st-cards");
  for (const it of items) {
    const c = el("div", `st-card${it.cls ? ` ${it.cls}` : ""}`);
    c.append(
      el("div", "st-card__label", it.label),
      el("div", "st-card__value", it.value),
      el("div", "st-card__sub", it.sub),
    );
    cards.append(c);
  }
  return cards;
}

/** 开关：checkbox 本体还在（键盘、表单语义照旧），长相是拨杆。 */
export function stSwitch(input: HTMLInputElement): HTMLElement {
  const wrap = el("span", "st-switch");
  input.type = "checkbox";
  wrap.append(input, el("span", "st-switch__track"));
  return wrap;
}
