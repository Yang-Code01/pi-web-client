/** 命令进度条的一行（#1183）：节点只建一次，之后原地改字，展开区与滚动位置不随重绘丢失。 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { icon, type IconName } from "./icons.ts";
import type { RunningCommandRow } from "./running-commands.ts";

export interface CommandRowActions {
  toggle(): void;
  stop(): void;
  dismiss(): void;
  viewTerm(): void;
}

export interface CommandRowState {
  expanded: boolean;
  /** 停止按钮已点过一次，等第二次确认。 */
  armed: boolean;
}

const STATUS_ICON: Record<RunningCommandRow["status"], IconName> = {
  running: "spinner",
  done: "checkCircle",
  failed: "crossCircle",
};

/** `mm:ss`，超过一小时 `h:mm:ss`。 */
export function commandClockText(ms: number): string {
  const total = Math.floor(ms / 1000);
  const two = (n: number): string => String(n).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const clock = `${two(Math.floor(total / 60) % 60)}:${two(total % 60)}`;
  return hours ? `${hours}:${clock}` : clock;
}

function numberText(row: RunningCommandRow): string {
  const clock = commandClockText(row.elapsedMs);
  if (row.status === "done") return tr("完成 · {p1}", { p1: clock });
  if (row.status === "failed") return tr("失败 · {p1}", { p1: clock });
  return row.percent == null ? clock : `${row.percent}% · ${clock}`;
}

function stopText(row: RunningCommandRow, armed: boolean): string {
  if (row.stop === "terminal") return armed ? tr("确认停止？") : tr("停止");
  return armed ? tr("确认中断？") : tr("中断回复");
}

/** 只在变了时写：重绘不打断正在进行的文字选择。 */
function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function button(cls: string, onClick: () => void): HTMLButtonElement {
  const node = el("button", cls);
  node.type = "button";
  node.onclick = onClick;
  return node;
}

export class CommandRow {
  readonly root = el("div", "cmdbar-row");
  private readonly toggle: HTMLButtonElement;
  private readonly statusIcon = el("span", "cmdbar-ico");
  private readonly command = el("span", "cmdbar-cmd");
  private readonly tag = el("span", "cmdbar-tag", tr("后台"));
  private readonly latest = el("span", "cmdbar-last");
  private readonly numbers = el("span", "cmdbar-num");
  private readonly view: HTMLButtonElement;
  private readonly stop: HTMLButtonElement;
  private readonly close: HTMLButtonElement;
  private readonly bar = el("div", "cmdbar-bar");
  private readonly fill = el("i");
  private readonly output = el("pre", "cmdbar-out");
  /** 展开区停在末尾就跟着走；用户往上翻过就停在他的位置。 */
  private follow = true;
  private savedTop = 0;

  constructor(actions: CommandRowActions) {
    this.toggle = button("cmdbar-toggle", () => actions.toggle());
    this.toggle.append(this.statusIcon, this.command, this.tag, this.latest, this.numbers);
    this.view = button("cmdbar-link", () => actions.viewTerm());
    this.view.textContent = tr("在终端里看");
    this.stop = button("cmdbar-btn", () => actions.stop());
    this.close = button("cmdbar-x", () => actions.dismiss());
    this.close.append(icon("close", { size: 12 }));
    const buttons = el("div", "cmdbar-actions");
    buttons.append(this.view, this.stop, this.close);
    const head = el("div", "cmdbar-head");
    head.append(this.toggle, buttons);
    this.bar.append(this.fill);
    this.output.onscroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = this.output;
      this.follow = scrollHeight - scrollTop - clientHeight < 4;
      this.savedTop = scrollTop;
    };
    this.root.append(head, this.bar, this.output);
  }

  /** 调用前节点应已在页面上，展开区的滚动位置才能写得进去。 */
  paint(row: RunningCommandRow, state: CommandRowState): void {
    this.paintHead(row, state);
    this.paintActions(row, state.armed);
    this.bar.hidden = row.status !== "running" || row.percent == null;
    this.fill.style.width = `${row.percent ?? 0}%`;
    this.output.hidden = !state.expanded;
    if (!state.expanded) return;
    setText(this.output, row.tail.length ? row.tail.join("\n") : tr("还没有输出"));
    this.output.scrollTop = this.follow ? this.output.scrollHeight : this.savedTop;
  }

  private paintHead(row: RunningCommandRow, state: CommandRowState): void {
    if (this.root.dataset.status !== row.status) {
      this.root.dataset.status = row.status;
      this.statusIcon.replaceChildren(icon(STATUS_ICON[row.status], { size: 14 }));
    }
    this.toggle.setAttribute("aria-expanded", String(state.expanded));
    this.toggle.title = row.command;
    setText(this.command, row.command);
    this.tag.hidden = !row.background;
    setText(this.latest, row.latestLine);
    setText(this.numbers, numberText(row));
  }

  private paintActions(row: RunningCommandRow, armed: boolean): void {
    this.view.hidden = row.termId == null;
    this.stop.hidden = row.stop == null;
    this.stop.classList.toggle("armed", armed);
    if (row.stop) setText(this.stop, stopText(row, armed));
    this.close.hidden = !row.dismissable;
    this.close.title = row.status === "failed" ? tr("关掉这一行") : tr("收起（不停止命令）");
    this.close.setAttribute("aria-label", this.close.title);
  }

  /** 节点被移动 / 重挂后浏览器会把展开区滚回开头。 */
  restoreScroll(): void {
    if (!this.output.hidden) this.output.scrollTop = this.follow ? this.output.scrollHeight : this.savedTop;
  }
}
