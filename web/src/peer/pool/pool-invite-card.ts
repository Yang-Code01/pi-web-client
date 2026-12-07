/**
 * 聊天流里的中八邀请卡（#951）。
 *
 * 跟斗地主那张卡（`game-panel.ts` 的 `inviteCard`）是并列的两套：邀请字段（`pool`）与
 * 斗地主的（`game`）各走各的，旧客户端两个字段都不认、只看到同一条 text。
 *
 * 卡片本身只管「把邀请画出来 + 点了之后交给谁」：坐下这件事要走 `PoolPanel`，
 * 所以这里只留一个 `onJoin` 回调，由 `game-page.ts` 转给面板并切到「中八」那一页。
 */

import { tr } from "../../i18n/index.ts";
import { ic } from "../icons.ts";

/** 邀请卡上要画的那几样东西（与 `peer/src/game/pool/card.ts` 的 `PoolInvite` 同形）。 */
export interface PoolInviteCard {
  tableId: string;
  token: string;
  host: string;
  hostName?: string;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

/**
 * `mine` = 这条邀请是本机自己发出去的（自己发的卡上不该有「加入」按钮）。
 * `onJoin` 只在别人发来的卡上挂；点了之后本机 peer 出站去找房主要座位口令。
 */
export function poolInviteCard(
  invite: PoolInviteCard,
  fromName: string,
  mine: boolean,
  onJoin: () => void,
): HTMLElement {
  const card = h("div", "pool-invite");
  const head = h("div", "pool-invite-h");
  head.append(ic("game", "pool-invite-ic"), h("strong", "", tr("中八邀请")));
  const text = mine ? tr("你邀请大家来打中八") : tr("{p1} 邀请你来打中八", { p1: fromName });
  card.append(
    head,
    h("div", "pool-invite-t", text),
    h("div", "pool-invite-m", tr("桌号 {p1}", { p1: invite.tableId })),
  );
  if (!mine) {
    const join = h("button", "btn pri", tr("加入球桌"));
    join.type = "button";
    join.addEventListener("click", onJoin);
    card.append(join);
  }
  return card;
}
