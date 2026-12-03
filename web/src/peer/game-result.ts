import { tr } from "../i18n/index.ts";
import { h } from "./dom.ts";
import type { RoundResult, SeatView, TableSnapshot } from "./game-types.ts";

/**
 * 结算卡（D510）：谁赢、多少倍、自己这一局的分、三家各自的收支。
 *
 * 从 `game-table.ts` 的 `paintResult` 里搬出来的（那支方法圈复杂度 37，D498 的上限 15）：
 * 这里只**造 DOM**，什么时候挂上去、放什么音效由 `TableView` 决定。
 */

export interface ResultView {
  card: HTMLElement;
  /** null = 没座位（旁观），不算输赢。 */
  win: boolean | null;
}

function winOf(r: RoundResult, me: number | null): boolean | null {
  if (me === null) return null;
  return (r.landlordWin && me === r.landlord) || (!r.landlordWin && me !== r.landlord);
}

/** 「倍数 ×4 · 春天」：倍数按**自己这一份**（农民单人加倍只放大自己那一对）。 */
function multiplierText(r: RoundResult, me: number | null): string {
  const mine = me === null ? r.multiplier : (r.multipliers?.[me] ?? r.multiplier);
  const bits = [tr("倍数 ×{p1}", { p1: String(mine) })];
  if (r.spring) bits.push(tr("春天"));
  if (r.antiSpring) bits.push(tr("反春"));
  return bits.join(" · ");
}

/** 一行：名字 / 地主还是农民 / 自己的倍数 / 收支。 */
function seatRow(s: SeatView, r: RoundResult): HTMLElement {
  const row = h("div", `ddz-result-row${s.seat === r.landlord ? " lord" : ""}`);
  row.append(h("span", "n", s.nickname || s.nodeId.slice(0, 6)));
  row.append(h("span", "r", s.seat === r.landlord ? tr("地主") : tr("农民")));
  const mult = r.multipliers?.[s.seat];
  // 固定留一格：「自己加倍过」才写倍数，不写就是空字符串（少 append 一个会把分数挤到下一行）。
  row.append(h("span", "m", mult !== undefined && mult !== r.multiplier ? tr("×{p1}", { p1: String(mult) }) : ""));
  const delta = r.deltas[s.seat] ?? 0;
  row.append(h("span", `d ${delta >= 0 ? "up" : "down"}`, delta >= 0 ? `+${delta}` : String(delta)));
  return row;
}

export function resultView(snap: TableSnapshot, r: RoundResult): ResultView {
  const me = snap.seat;
  const win = winOf(r, me);
  const card = h("div", "ddz-result-card");
  card.append(h("div", "ddz-result-rays"));
  const title = win === null ? tr("这一局结束") : win ? tr("胜利") : tr("失败");
  card.append(h("div", "ddz-result-t", title));
  card.append(h("div", "ddz-result-m", multiplierText(r, me)));
  if (me !== null) {
    const delta = r.deltas[me] ?? 0;
    card.append(h("div", `ddz-result-d ${delta >= 0 ? "up" : "down"}`, delta >= 0 ? `+${delta}` : String(delta)));
  }
  const rows = h("div", "ddz-result-rows");
  for (const s of snap.seats) if (s.nodeId) rows.append(seatRow(s, r));
  card.append(rows);
  card.append(h("div", "ddz-result-foot", tr("想再来一局就点「准备」")));
  return { card, win };
}
