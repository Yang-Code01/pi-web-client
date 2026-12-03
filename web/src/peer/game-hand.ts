import { rankOf } from "../../../peer/src/game/cards.ts";

/**
 * 手牌的展示顺序（2026-12-03 的手感单）：**点数降序** —— 大王 / 小王 → 2 → 3，
 * 同点数按牌 id（♠ ♥ ♣ ♦），和 QQ 欢乐斗地主一致，大牌在左、小牌在右。
 *
 * 服务端下发的是升序（`sortCards` 给托管 AI 与规则用，见 `peer/src/game/cards.ts`），
 * 这里只管「画出来什么顺序」，不动服务端那一份 —— 两边各取所需，规则不会被展示顺序影响。
 */
export function handOrder(cards: readonly number[]): number[] {
  return [...cards].sort((a, b) => rankOf(b) - rankOf(a) || a - b);
}
