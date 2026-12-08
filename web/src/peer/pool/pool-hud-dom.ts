/**
 * 顶栏信息条：双方昵称 / 花色 / 剩余球、比分、进袋球列表、这一杆的提示条（#950 / #952）。
 *
 * 从 `pool-panel.ts` 里拆出来的 —— 那边已经是 800 行的上限（D498：文件只许变小）。
 * 这里只读快照画 DOM，不发请求、不改状态。
 */

import { tr } from "../../i18n/index.ts";
import type { PoolGroup, PoolSeat, PoolSnapshot } from "./pool-types.ts";
import { groupText, shotNotice } from "./pool-hud.ts";
import { ballChip } from "./pool-view.ts";

/** 这几个节点由面板建好、交给这里填内容；`hidden` 也归这里管。 */
export interface HudNodes {
  players: HTMLElement;
  score: HTMLElement;
  potted: HTMLElement;
  notice: HTMLElement;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** 这一座在提示条上的名字：没昵称就退回「座位 N」。 */
export function seatName(snap: PoolSnapshot, seat: PoolSeat): string {
  return snap.seats.find((s) => s.seat === seat)?.nickname ?? tr("座位 {p1}", { p1: seat + 1 });
}

/** 顶栏两行：谁 / 什么花色 / 还剩几颗，以及总分。 */
export function paintPlayers(nodes: HudNodes, snap: PoolSnapshot, mySeat: PoolSeat): void {
  const rows = snap.seats.map((s) => {
    const row = h("div", "pool-player");
    if (s.seat === snap.turn && snap.phase === "aiming") row.classList.add("on");
    if (s.seat === mySeat) {
      row.classList.add("me");
      // 「（我）」这个后缀不能写在 CSS 的 content 里（那是永不变英文的中文，docs/I18N.md）。
      row.dataset.me = tr("（我）");
    }
    if (!s.online) row.classList.add("away");
    const group: PoolGroup | null = s.group;
    row.append(
      h("span", "pool-player-name", s.nickname || tr("座位 {p1}", { p1: s.seat + 1 })),
      h("span", `pool-player-group ${group ?? "none"}`, groupText(group)),
      h("span", "pool-player-left", group === null ? "" : tr("剩 {p1}", { p1: s.remaining })),
    );
    return row;
  });
  nodes.players.replaceChildren(...rows);
  nodes.score.textContent = tr("比分 {p1} : {p2}", { p1: snap.score[0], p2: snap.score[1] });
}

/** 进袋球列表：按进袋顺序画小圆片，一颗没有就整行藏起来。 */
export function paintPotted(nodes: HudNodes, snap: PoolSnapshot): void {
  const chips = snap.potted.map((id) => ballChip(id));
  nodes.potted.replaceChildren(h("span", "pool-label", tr("进袋")), ...chips);
  nodes.potted.classList.toggle("empty", snap.potted.length === 0);
}

/**
 * 提示条：解释上一杆发生了什么。
 * `playing` = 这一杆的动画还没播完 —— 播完之前不剧透。
 */
export function paintNotice(nodes: HudNodes, snap: PoolSnapshot, playing: boolean): void {
  const last = snap.last;
  if (!last || playing) {
    nodes.notice.hidden = true;
    return;
  }
  const notice = shotNotice(last, seatName(snap, last.by));
  nodes.notice.hidden = false;
  nodes.notice.className = `pool-notice ${notice.tone}`;
  nodes.notice.textContent = notice.text;
}
