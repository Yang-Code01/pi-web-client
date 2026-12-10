/**
 * D572：设置 → 运行时那张列表的操作列 —— 每颗在跑的 pi 一颗「终止」、每颗会话一颗「归档」。
 *
 * 两件事**分开**做，不是一个「归档并释放」：终止只停 pi 进程（就是输入框下沿那颗「释放会话」
 * 发的 `close`，历史留盘、下一条消息重新拉起），归档只改左栏的归属（就是会话卡片上那颗归档，
 * 文件和进程都不动）。两件事合起来的效果 D430 的「归档后释放」到点会自己完成；手动走这条路的人
 * 要的是**现在**，所以两颗挨着放，各点各的。
 *
 * 随手问的 pi 也在这张列表里（它一样吃内存、一样算进合计），但它的生死归自己的「暂停 / 恢复」
 * 管（#365）：那几行只有数字，没有按钮。
 */
import { createEl as el } from "./chat.ts";
import { fmtSize } from "./fmtsize.ts";
import { fmtNum, tr } from "./i18n/index.ts";
import type { RuntimeSessionRow, RuntimeStats } from "./types.ts";

/** 行内两步的窗口：和左栏卡片那颗删除按钮同一档（`cardDelArm` 的 4 秒）。 */
const ARM_MS = 4000;

/** 一行「闲了多久」（D120 / #77）：秒 / 分 / 时三个粒度就够，单位走词典。 */
export function idleLabel(ms: number): string {
  if (ms < 60_000) return tr("{p1} 秒", { p1: fmtNum(Math.max(0, Math.round(ms / 1000))) });
  if (ms < 3_600_000) return tr("{p1} 分钟", { p1: fmtNum(Math.round(ms / 60_000)) });
  return tr("{p1} 小时", { p1: fmtNum(Math.round(ms / 3_600_000)) });
}

export interface RuntimeRowsHost {
  /** 发一条桥指令（`close` 与重问 `runtime.stats` 都走它）。 */
  send: (msg: unknown) => void;
  /** 归档 / 取消归档，走 App 的收口（当前会话被归档时落点由那里算，D176）。 */
  archive: (id: string, on: boolean) => void;
  archived: (id: string) => boolean;
  /** 这一颗在不在左栏的会话列表里 —— 随手问不在任何列表里（#86），那几行不给按钮。 */
  known: (id: string) => boolean;
  /** 只重画面板，不重新问桥。 */
  repaint: () => void;
}

export class RuntimeRows {
  /** 已经点过一下、正等第二下的那一行。放字段里，桥推来新数字重画时也不会把它抹掉。 */
  private arm: string | null = null;
  private timer: number | null = null;
  private readonly host: RuntimeRowsHost;

  constructor(host: RuntimeRowsHost) {
    this.host = host;
  }

  /** 列表本体；一个 pi 都没有时给那句空态（面板不再自己判一次）。 */
  paint(stats: RuntimeStats): HTMLElement {
    if (!stats.sessions.length) return el("div", "empty", tr("现在没有在运行的 pi：发一条消息才会拉起一个。"));
    const list = el("div", "runtime-list");
    for (const row of stats.sessions) list.append(this.row(row));
    return list;
  }

  private row(s: RuntimeSessionRow): HTMLElement {
    const row = el("div", "runtime-row");
    row.append(el("span", "runtime-name", s.name || s.id));
    row.append(el("span", "runtime-idle", tr("闲了 {p1}", { p1: idleLabel(s.idleMs) })));
    if (s.running) row.append(el("span", "runtime-tag", tr("在跑")));
    const bytes = typeof s.bytes === "number" ? fmtSize(s.bytes) : tr("不可用");
    row.append(el("span", `runtime-bytes${typeof s.bytes === "number" ? "" : " bad"}`, bytes));
    // 左栏认得的会话才给按钮：随手问不在任何列表里（#86），它的生死归自己的「暂停 / 恢复」管（#365），
    // 所以那几行只有数字。同理，页面还没听说的那颗会话也不动手 —— 归档本来就是左栏的动作。
    if (!this.host.known(s.id)) return row;
    const archived = this.host.archived(s.id);
    const acts = el("div", "runtime-acts");
    acts.append(this.terminateButton(s), this.archiveButton(s, archived));
    row.append(acts);
    // 标签排在按钮后面：操作列因此每行落在同一个位置，归档与否不会把按钮推来推去。
    if (archived) row.append(el("span", "runtime-tag archived", tr("已归档")));
    return row;
  }

  private terminateButton(s: RuntimeSessionRow): HTMLButtonElement {
    const armed = this.arm === s.id;
    const btn = el(
      "button",
      `btn ghost runtime-act term${armed ? " armed" : ""}`,
      armed ? tr("确认终止？") : tr("终止"),
    );
    if (armed) btn.title = tr("再点一次就停：正在跑的一轮会断，已经写下的部分留在磁盘。");
    else if (s.running)
      btn.title = tr("停掉这个会话的 pi 进程。它正在跑一轮，所以要先确认：这一轮会断，写下的部分留在磁盘。");
    else btn.title = tr("停掉这个会话的 pi 进程，把内存还回来：历史留在磁盘，下一条消息会重新拉起。");
    btn.onclick = () => this.terminate(s);
    return btn;
  }

  /**
   * 空闲的直接停；在跑一轮的要二次确认 —— 行内两步，4 秒内再点才算数。
   * 这和「全部休眠」正相反：那一颗永远不碰在跑的一轮，这一颗在人明确要求时才会打断它。
   */
  private terminate(s: RuntimeSessionRow): void {
    if (s.running && this.arm !== s.id) {
      this.armUp(s.id);
      return;
    }
    this.disarm();
    this.host.send({ type: "close", sessionId: s.id });
    // 桥对 `close` 没有回执（先 abort、最多等 5 秒落盘、再杀进程），所以隔一会儿自己再问一遍数字 ——
    // 不然那一行和合计要等下一轮 60 秒的 tick 才掉。
    for (const ms of [700, 2500, 7000]) window.setTimeout(() => this.host.send({ type: "runtime.stats" }), ms);
  }

  private archiveButton(s: RuntimeSessionRow, archived: boolean): HTMLButtonElement {
    const btn = el("button", "btn ghost runtime-act", archived ? tr("取消归档") : tr("归档"));
    btn.title = archived
      ? tr("放回它所属的工作区：文件与进程都不动。")
      : tr("收进左栏末尾的「已归档」段：文件与进程都不动，「归档后释放」到点才停它。");
    btn.onclick = () => this.host.archive(s.id, !archived);
    return btn;
  }

  private armUp(id: string): void {
    this.arm = id;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.disarm(), ARM_MS);
    this.host.repaint();
  }

  private disarm(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    if (this.arm === null) return;
    this.arm = null;
    this.host.repaint();
  }
}
