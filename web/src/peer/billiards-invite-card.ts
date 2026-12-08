import { tr } from "../i18n/index.ts";
import { h } from "./dom.ts";
import type { GameInvite } from "./game-panel.ts";

/**
 * 聊天流里的中八邀请卡（#942）：旧版客户端看到的仍是同一条 text，这里只负责画卡片。
 * 单独成文件是为了让 `billiards-panel.ts` 停在 800 行的棘轮线以内（D498）。
 */
export function buildBilliardsInviteCard(
  invite: GameInvite,
  fromName: string,
  mine: boolean,
  onJoin: () => void,
): HTMLElement {
  const card = h("div", "ddz-invite");
  const head = h("div", "ddz-invite-h");
  head.append(h("span", "ddz-invite-ico", "🎱"), h("strong", "", tr("中八邀请")));
  card.append(head);
  card.append(h("div", "ddz-invite-t", mine ? tr("你邀请大家来打中八") : tr("{p1} 邀请你来打中八", { p1: fromName })));
  card.append(h("div", "ddz-invite-m", tr("桌号 {p1}", { p1: invite.tableId })));
  const join = h("button", "btn pri", tr("加入球桌"));
  join.type = "button";
  join.addEventListener("click", onJoin);
  card.append(join);
  return card;
}
