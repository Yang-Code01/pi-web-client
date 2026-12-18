/**
 * 插件 / MCP 两页共用的「主从详情」骨架：左清单 + 右详情。
 *
 * 只做 DOM 拼装与样式挂载，不碰任何状态；两侧的渲染器（pluginmarket.ts / mcpmarket.ts）
 * 各自把状态翻译成这里的小积木。
 */
import { createEl as el } from "./chat.ts";
import { icon, type IconName } from "./icons.ts";
import "./ext-md.css";

export type MdTone = "ok" | "warn" | "accent" | "danger";

export interface MdRoot {
  root: HTMLElement;
  listHead: HTMLElement;
  listBody: HTMLElement;
  listFoot: HTMLElement;
  detail: HTMLElement;
}

export function mdRoot(): MdRoot {
  const root = el("div", "md-root");
  const list = el("aside", "md-list");
  const listHead = el("div", "md-list-head");
  const listBody = el("div", "md-list-body");
  const listFoot = el("div", "md-list-foot");
  list.append(listHead, listBody, listFoot);
  const detail = el("section", "md-detail");
  root.append(list, detail);
  return { root, listHead, listBody, listFoot, detail };
}

export function mdSearch(placeholder: string, value: string, onInput: (v: string) => void): HTMLElement {
  const box = el("label", "md-search");
  box.append(icon("search", { size: 14 }));
  const input = el("input", "md-search-input");
  input.type = "search";
  input.placeholder = placeholder;
  input.value = value;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.oninput = () => onInput(input.value);
  box.append(input);
  return box;
}

export interface MdBtnOpts {
  kind?: "primary" | "danger";
  disabled?: boolean;
  busy?: boolean;
  title?: string;
  icon?: IconName;
  onclick?: () => void;
}

export function mdBtn(label: string, opts: MdBtnOpts = {}): HTMLButtonElement {
  const b = el("button", `md-btn${opts.kind ? ` ${opts.kind}` : ""}`);
  b.type = "button";
  if (opts.icon) b.append(icon(opts.icon, { size: 14 }));
  if (opts.busy) b.append(el("span", "act-spin"));
  if (label) b.append(el("span", "", label));
  if (opts.busy) b.setAttribute("aria-busy", "true");
  b.disabled = !!opts.disabled;
  if (opts.title) b.title = opts.title;
  if (opts.onclick) b.onclick = opts.onclick;
  return b;
}

export function mdIconBtn(
  name: IconName,
  title: string,
  onclick: () => void,
  disabled = false,
  active = false,
): HTMLButtonElement {
  const b = mdBtn("", { title, icon: name, disabled, onclick });
  b.classList.add("md-iconbtn");
  b.setAttribute("aria-label", title);
  if (active) b.classList.add("on");
  return b;
}

export function mdBadge(text: string, tone?: MdTone): HTMLElement {
  const b = el("span", `md-badge${tone ? ` ${tone}` : ""}`, text);
  return b;
}

export interface MdSegOpt {
  label: string;
  value: string;
  title?: string;
}

export function mdSeg(options: MdSegOpt[], value: string, onPick: (v: string) => void): HTMLElement {
  const wrap = el("div", "md-seg");
  wrap.setAttribute("role", "group");
  for (const o of options) {
    const b = el("button", `md-seg-btn${o.value === value ? " on" : ""}`, o.label);
    b.type = "button";
    b.setAttribute("aria-selected", String(o.value === value));
    if (o.title) b.title = o.title;
    b.onclick = () => onPick(o.value);
    wrap.append(b);
  }
  return wrap;
}

export function mdSwitch(checked: boolean, onchange: () => void, disabled = false): HTMLButtonElement {
  const b = el("button", `md-switch${checked ? " on" : ""}`);
  b.type = "button";
  b.setAttribute("role", "switch");
  b.setAttribute("aria-checked", String(checked));
  b.disabled = disabled;
  b.append(el("span", "md-switch-knob"));
  b.onclick = onchange;
  return b;
}

/** 控件旁边挂一段「转圈 + 正在做什么」：开关在途时仍然看得见它禁用着。 */
export function mdBusyControl(control: HTMLElement, busy: string | null): HTMLElement {
  if (!busy) return control;
  const wrap = el("span", "md-busy");
  wrap.append(el("span", "act-spin"), el("span", "", busy), control);
  return wrap;
}

export function mdSetRow(label: string, hint: string | null, control: Node | null): HTMLElement {
  const row = el("div", "md-set");
  const main = el("div", "md-set-main");
  main.append(el("div", "md-set-label", label));
  if (hint) main.append(el("div", "md-set-hint", hint));
  row.append(main);
  if (control) row.append(control);
  return row;
}

export function mdField(label: string, control: Node, hint?: string): HTMLElement {
  const f = el("label", "md-field");
  f.append(el("span", "md-field-label", label), control);
  if (hint) f.append(el("span", "md-field-hint", hint));
  return f;
}

export function mdInput(
  value: string,
  placeholder: string,
  mono = false,
  oninput?: (v: string) => void,
): HTMLInputElement {
  const input = el("input", `md-input${mono ? " mono" : ""}`);
  input.value = value;
  input.placeholder = placeholder;
  input.spellcheck = false;
  input.autocomplete = "off";
  if (oninput) input.oninput = () => oninput(input.value);
  return input;
}

export function mdKv(rows: [string, string | Node][]): HTMLElement {
  const dl = el("dl", "md-kv");
  for (const [k, v] of rows) {
    const dd = el("dd");
    if (typeof v === "string") dd.textContent = v;
    else dd.append(v);
    dl.append(el("dt", "", k), dd);
  }
  return dl;
}

export function mdTags(words: string[]): HTMLElement {
  const wrap = el("div", "md-tags");
  for (const w of words) if (w) wrap.append(el("span", "md-tag", w));
  return wrap;
}

export function mdCode(text: string): HTMLElement {
  return el("pre", "md-snip", text);
}

export function mdSec(...children: Node[]): HTMLElement {
  const s = el("section", "md-sec");
  s.append(...children);
  return s;
}

export interface MdHeadOpts {
  iconName: IconName;
  iconKind: "plugin" | "mcp" | "ext" | "adapter" | "manual";
  title: string;
  sub: string;
  badges?: (HTMLElement | null)[];
  actions?: (HTMLElement | null)[];
}

export function mdDetailHead(o: MdHeadOpts): HTMLElement {
  const head = el("div", "md-dhead");
  const ico = el("span", `md-icon lg ${o.iconKind}`);
  ico.append(icon(o.iconName, { size: 18 }));
  const main = el("div", "md-dhead-main");
  const top = el("div", "md-title-row");
  top.append(el("span", "md-title", o.title));
  for (const b of o.badges ?? []) if (b) top.append(b);
  main.append(top, el("div", "md-sub", o.sub));
  const acts = el("div", "md-dhead-acts");
  for (const a of o.actions ?? []) if (a) acts.append(a);
  head.append(ico, main, acts);
  return head;
}

export interface MdTabOpt {
  id: string;
  label: string;
  count?: number;
  active: boolean;
}

export function mdTabs(tabs: MdTabOpt[], onPick: (id: string) => void): HTMLElement {
  const bar = el("div", "md-dtabs");
  bar.setAttribute("role", "tablist");
  for (const t of tabs) {
    const b = el("button", `md-dtab${t.active ? " on" : ""}`);
    b.type = "button";
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(t.active));
    b.append(el("span", "", t.label));
    if (typeof t.count === "number") b.append(el("span", "md-count", String(t.count)));
    b.onclick = () => onPick(t.id);
    bar.append(b);
  }
  return bar;
}

export function mdDetailBody(...children: Node[]): HTMLElement {
  const b = el("div", "md-detail-body");
  b.append(...children);
  return b;
}

export interface MdRowOpts {
  active: boolean;
  iconName: IconName;
  iconKind?: "plugin" | "mcp" | "ext" | "adapter" | "manual";
  name: string;
  sub: string;
  end?: string;
  endTone?: MdTone;
  title?: string;
  onclick: () => void;
}

export function mdRow(o: MdRowOpts): HTMLButtonElement {
  const b = el("button", `md-row${o.active ? " on" : ""}`);
  b.type = "button";
  if (o.title) b.title = o.title;
  const ico = el("span", `md-icon${o.iconKind ? ` ${o.iconKind}` : ""}`);
  ico.append(icon(o.iconName, { size: 15 }));
  const main = el("span", "md-row-main");
  main.append(el("span", "md-row-name", o.name), el("span", "md-row-sub", o.sub));
  b.append(ico, main);
  if (o.end) b.append(el("span", `md-row-end${o.endTone ? ` ${o.endTone}` : ""}`, o.end));
  b.onclick = o.onclick;
  return b;
}

export function mdEmpty(text: string): HTMLElement {
  return el("div", "md-empty", text);
}

export function mdNote(text: string, tone?: MdTone | "muted"): HTMLElement {
  return el("div", `md-note${tone && tone !== "muted" ? ` ${tone}` : ""}`, text);
}

export function mdStatusItem(text: string, tone?: MdTone | "muted"): HTMLElement {
  const row = el("div", "md-status-item");
  row.append(el("span", `md-dot${tone && tone !== "muted" ? ` ${tone}` : ""}`), el("span", "md-status-text", text));
  return row;
}

/** One group inside a `.mk-filter-menu` (radio-like rows with an active marker). */
export function mdMenuGroup(
  title: string,
  items: { label: string; active?: boolean; onclick: () => void }[],
): HTMLElement {
  const g = el("div", "mk-filter-group");
  if (title) g.append(el("div", "mk-filter-title", title));
  for (const it of items) {
    const b = el("button", `mk-filter-item${it.active ? " on" : ""}`, it.label);
    b.type = "button";
    b.onclick = it.onclick;
    g.append(b);
  }
  return g;
}

/** A plain action row inside a `.mk-filter-menu`. */
export function mdMenuAction(label: string, onclick: () => void): HTMLButtonElement {
  const b = el("button", "mk-filter-item", label);
  b.type = "button";
  b.onclick = onclick;
  return b;
}

/**
 * Filter dropdown that lives in a list header. `build` fills the menu on open, so the menu does
 * not have to be rebuilt (and closed) on every repaint.
 */
export function mdFilter(
  placeholderTitle: string,
  hasActive: boolean,
  build: (menu: HTMLElement) => void,
): HTMLDetailsElement {
  const d = el("details", "mk-filter md-filter");
  const s = el("summary");
  s.title = placeholderTitle;
  s.append(icon("updown", { size: 14 }));
  if (hasActive) s.append(el("span", "md-filter-dot"));
  d.append(s);
  const menu = el("div", "mk-filter-menu md-filter-menu");
  d.append(menu);
  d.onclick = (ev) => ev.stopPropagation();
  d.ontoggle = () => {
    if (!d.open) return;
    menu.replaceChildren();
    build(menu);
  };
  return d;
}
