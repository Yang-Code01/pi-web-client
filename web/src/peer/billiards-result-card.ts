import { tr } from "../i18n/index.ts";
import { billiardsResultReason } from "./billiards-reasons.ts";
import type { BilliardsResultPayload } from "./billiards-types.ts";
import { h } from "./dom.ts";

/**
 * 聊天流里的中八成绩卡（#946，D549）：旧版客户端看到的仍是同一条 text，
 * 这里只负责把「你赢了谁、几分、为什么结束」画成卡片。
 */
export function buildBilliardsResultCard(result: BilliardsResultPayload): HTMLElement {
  const win = result.winner === result.seat;
  const other = result.seatNames[result.seat === 0 ? 1 : 0] || tr("对方");
  const [my, their] = result.seat === 0 ? result.score : [result.score[1], result.score[0]];
  const card = h("div", `bl-rcard ${win ? "win" : "lose"}`);
  const head = h("div", "bl-rcard-h");
  head.append(
    h("span", "bl-rcard-kind", tr("中八成绩")),
    h("strong", "bl-rcard-who", win ? tr("你赢了 {p1}", { p1: other }) : tr("你输给 {p1}", { p1: other })),
  );
  const meta = h("div", "bl-rcard-m");
  // 中途离开 / 关桌的场没有打完的比分，只写原因（与成绩条正文同一套说法）。
  if (result.reason !== "left" && result.reason !== "abandon") {
    meta.append(h("span", "bl-rcard-score", tr("比分 {p1} : {p2}", { p1: String(my), p2: String(their) })));
  }
  meta.append(h("span", "bl-rcard-why", billiardsResultReason(result.reason, result.seat)));
  card.append(head, meta);
  return card;
}
