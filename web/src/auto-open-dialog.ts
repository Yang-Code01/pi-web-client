import { pushEscLayer } from "./modal.ts";
import { tr } from "./i18n/index.ts";
import type { ExplainSummary } from "./auto-open-model.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

/** 24 网格 1.5 stroke 手绘线性图标（不内嵌 innerHTML）。 */
function lineIcon(paths: string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

export interface DialogOptions {
  itemId: string;
  summary: ExplainSummary;
  onAction: (choice: string) => void;
  onClose: () => void;
  returnFocus?: HTMLElement | null;
}

export interface ExplainDialogHandle {
  el: HTMLElement;
  itemId: string;
  update(summary: ExplainSummary, itemId: string): void;
  close(): void;
  isOpen(): boolean;
}

function button(label: string, className: string, choice: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.dataset.aoChoice = choice;
  b.textContent = label;
  b.onclick = onClick;
  return b;
}

function group(
  labelText: string,
  leftLabel: string,
  leftChoice: string,
  rightLabel: string,
  rightChoice: string,
  choose: (c: string) => void,
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ao-grp";
  const label = document.createElement("span");
  label.className = "ao-grp-label";
  label.textContent = labelText;
  const btns = document.createElement("div");
  btns.className = "ao-grp-btns";
  btns.append(
    button(leftLabel, "ao-btn", leftChoice, () => choose(leftChoice)),
    button(rightLabel, "ao-btn", rightChoice, () => choose(rightChoice)),
  );
  row.append(label, btns);
  return row;
}

interface DialogDom {
  scrim: HTMLDivElement;
  box: HTMLDivElement;
  p: HTMLParagraphElement;
  nameEl: HTMLElement;
  tag: HTMLElement;
  sumName: HTMLElement;
  sumText: HTMLElement;
  primary: HTMLButtonElement;
}

function buildDialogDom(choose: (choice: string) => void): DialogDom {
  const scrim = document.createElement("div");
  scrim.className = "ao-scrim";
  scrim.dataset.aoScrim = "1";
  const box = document.createElement("div");
  box.className = "ao-box";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-labelledby", "aoDialogTitle");

  const iconBox = document.createElement("div");
  iconBox.className = "ao-icon";
  iconBox.append(lineIcon(["M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9", "M13.73 21a2 2 0 0 1-3.46 0"]));
  const closeBtn = button("", "ao-close", "close", () => choose("ack"));
  closeBtn.title = tr("关闭（同知道了）");
  closeBtn.setAttribute("aria-label", tr("关闭（同知道了）"));
  closeBtn.append(lineIcon(["M18 6 6 18", "M6 6l12 12"]));
  const top = document.createElement("div");
  top.className = "ao-top";
  top.append(iconBox, closeBtn);

  const title = document.createElement("h2");
  title.className = "ao-title";
  title.id = "aoDialogTitle";
  title.textContent = tr("为什么自动打开了这个页面？");
  const p = document.createElement("p");
  p.className = "ao-p";
  const nameEl = document.createElement("b");

  const tag = document.createElement("span");
  tag.className = "ao-tag";
  const sumName = document.createElement("span");
  sumName.className = "ao-sum-name";
  const sumHead = document.createElement("div");
  sumHead.className = "ao-sum-head";
  sumHead.append(tag, sumName);
  const sumText = document.createElement("p");
  sumText.className = "ao-sum-text";
  const sum = document.createElement("div");
  sum.className = "ao-sum";
  sum.append(sumHead, sumText);

  const groups = document.createElement("div");
  groups.className = "ao-groups";
  groups.append(
    group(
      tr("只少看这些解释，页面照样自动弹"),
      tr("今日不再提示"),
      "explain-today",
      tr("以后不再提示"),
      "explain-never",
      choose,
    ),
    group(tr("连自动打开页面本身也关掉"), tr("今日不再打开"), "mute-today", tr("永久关闭"), "disable-forever", choose),
  );
  const body = document.createElement("div");
  body.className = "ao-body";
  body.append(top, title, p, sum, groups);

  const note = document.createElement("span");
  note.className = "ao-foot-note";
  note.textContent = tr("随时可在 设置 → 外观 → 对话 改回");
  const primary = button(tr("知道了，去处理"), "ao-primary", "ack", () => choose("ack"));
  const foot = document.createElement("div");
  foot.className = "ao-foot";
  foot.append(note, primary);

  box.append(body, foot);
  scrim.append(box);
  return { scrim, box, p, nameEl, tag, sumName, sumText, primary };
}

export function openExplainDialog(opts: DialogOptions): ExplainDialogHandle {
  const host = document.getElementById("app") ?? document.body;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let open = true;
  const dom = buildDialogDom((choice) => {
    if (open) opts.onAction(choice);
  });
  const render = (summary: ExplainSummary) => {
    const parts = tr("因为你没在屏幕前，而会话「{p1}」有事情等你决定，所以自动把你带到了这里。", {
      p1: "\u0000",
    }).split("\u0000");
    dom.nameEl.textContent = summary.sessionName;
    dom.p.replaceChildren(document.createTextNode(parts[0] ?? ""), dom.nameEl, document.createTextNode(parts[1] ?? ""));
    dom.tag.textContent = summary.kind === "ask" ? tr("问卷 · {p1} 题", { p1: summary.questionCount }) : tr("审批");
    dom.sumName.textContent = summary.sessionName;
    dom.sumText.textContent = summary.preview;
  };

  const close = () => {
    if (!open) return;
    open = false;
    offEsc();
    dom.scrim.remove();
    opts.onClose();
    const target = opts.returnFocus ?? previousFocus;
    if (target?.isConnected) target.focus({ preventScroll: true });
  };
  const offEsc = pushEscLayer({ el: dom.box, onEsc: close });
  const handle: ExplainDialogHandle = {
    el: dom.box,
    itemId: opts.itemId,
    update(summary: ExplainSummary, nextItemId: string) {
      handle.itemId = nextItemId;
      render(summary);
    },
    close,
    isOpen: () => open,
  };
  render(opts.summary);
  host.append(dom.scrim);
  dom.primary.focus();
  return handle;
}
