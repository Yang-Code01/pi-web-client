import { tr } from "../i18n/index.ts";
import { h } from "./dom.ts";
import { cardBackEl, cardEl } from "./game-cards.ts";
import { hueOf } from "./game-events.ts";
import type { SeatNo, SeatView, TableSnapshot } from "./game-types.ts";

/**
 * 一个座位卡（D502）：头像 + 倒计时环 + 地主帽 + 名字 + 徽章 + 张数 / 摊开的手牌。
 *
 * 从 `game-table.ts` 搬出来的（那边顶着 max-lines 800 的线，D498）：建一次、之后只改
 * 文本与 class —— 每 500ms 的轮询不能推倒重来，否则还在按着的这一下点击会丢。
 */

export interface SeatRefs {
  root: HTMLElement;
  av: HTMLElement;
  avText: HTMLElement;
  ring: HTMLElement;
  tn: HTMLElement;
  hat: HTMLElement;
  name: HTMLElement;
  badges: HTMLElement;
  info: HTMLElement;
  stack: HTMLElement;
}

export function mkSeat(seat: SeatNo): SeatRefs {
  const root = h("div", "ddz-seat");
  root.dataset.seat = String(seat);
  const av = h("div", "ddz-av");
  const ring = h("div", "ddz-ring");
  const avText = h("span", "ddz-av-t");
  const tn = h("b", "ddz-tn");
  av.append(ring, avText, tn);
  const hat = h("div", "ddz-hat", tr("地主"));
  const name = h("div", "ddz-nm");
  const badges = h("div", "ddz-badges");
  const info = h("div", "ddz-info");
  const stack = h("div", "ddz-stack");
  root.append(av, hat, name, badges, info, stack);
  return { root, av, avText, ring, tn, hat, name, badges, info, stack };
}

/** 座位上的徽章：房主 / 托管 / 明牌 / 加倍。 */
function badgesOf(s: SeatView): { text: string; hi?: boolean }[] {
  const badges: { text: string; hi?: boolean }[] = [];
  if (s.isHost) badges.push({ text: tr("房主") });
  if (s.auto) badges.push({ text: tr("托管") });
  if (s.revealed) badges.push({ text: tr("明牌"), hi: true });
  if (s.doubled) badges.push({ text: tr("加倍"), hi: true });
  return badges;
}

/** 座位下面那行小字：剩几张 · 多少分 · 准没准备。 */
function infoText(s: SeatView, snap: TableSnapshot): string {
  const bits: string[] = [];
  if (snap.phase !== "room") bits.push(tr("剩 {p1} 张", { p1: String(s.cardCount) }));
  bits.push(tr("{p1} 分", { p1: String(s.score) }));
  if (snap.phase === "room" || snap.phase === "ended") bits.push(s.ready ? tr("已准备") : tr("未准备"));
  return bits.join(" · ");
}

/** 对手的牌：背面一摞 + 张数；明牌的人直接把牌摊出来。 */
function paintStack(stack: HTMLElement, s: SeatView, snap: TableSnapshot): void {
  const hidden = !s.nodeId || s.seat === snap.seat || snap.phase === "room";
  if (hidden) {
    // 缓存键要跟着清：否则清空后算出同一个键会被当成「没变」直接跳过，牌堆一直是空的。
    delete stack.dataset.key;
    stack.replaceChildren();
    stack.hidden = true;
    return;
  }
  stack.hidden = false;
  if (s.hand?.length) {
    const key = `h:${s.hand.join(",")}`;
    if (stack.dataset.key !== key) {
      stack.dataset.key = key;
      stack.replaceChildren(...s.hand.map((c) => cardEl(c, "mini")));
    }
    return;
  }
  const key = `b:${s.cardCount}`;
  if (stack.dataset.key === key) return;
  stack.dataset.key = key;
  const backs = Array.from({ length: Math.min(6, Math.max(1, s.cardCount)) }, (_, i) => {
    const back = cardBackEl("mini");
    back.style.setProperty("--i", String(i));
    return back;
  });
  stack.replaceChildren(...backs, h("span", "ddz-count", String(s.cardCount)));
}

export function paintSeat(refs: SeatRefs, s: SeatView, snap: TableSnapshot): void {
  const empty = !s.nodeId;
  refs.root.classList.toggle("empty", empty);
  refs.root.classList.toggle("turn", snap.turn === s.seat);
  refs.root.classList.toggle("lord", snap.landlord === s.seat);
  refs.root.classList.toggle("off", !empty && !s.online);
  refs.hat.hidden = snap.landlord !== s.seat;
  refs.avText.textContent = empty ? "?" : s.nickname.slice(0, 1);
  refs.av.style.setProperty("--hue", String(hueOf(s.nodeId || String(s.seat))));
  refs.name.textContent = empty ? tr("空座位") : s.nickname || s.nodeId.slice(0, 6);

  const badges = badgesOf(s);
  refs.badges.replaceChildren(
    ...badges.map((b) => {
      const el = h("b", "ddz-badge", b.text);
      if (b.hi) el.classList.add("hi");
      return el;
    }),
  );
  refs.badges.hidden = badges.length === 0;
  refs.info.textContent = empty ? "" : infoText(s, snap);
  paintStack(refs.stack, s, snap);
}
