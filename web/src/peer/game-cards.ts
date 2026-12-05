import { tr } from "../i18n/index.ts";
import { rankOf } from "../../../peer/src/game/cards.ts";

/**
 * 牌面：54 张牌 → DOM。牌桌、底牌、出牌区、结算摊牌都用这一套。
 *
 * 只用 CSS 画（纯 DOM + 字体），没有图片：斗地主这一页在窄栏里也要清楚，
 * 位图花牌缩到 40px 就糊了。
 *
 * 牌面照欢乐斗地主的「大点数 + 花色」：一张牌只有一个竖排的大点数，花色贴在它下面，
 * 没有实体扑克的四个角标（D524）。手牌是重叠铺开的，所以内容要落在露出来的那半张里 ——
 * 那是 CSS 的 `--pc-shift` 干的，这里只管结构。
 */

const RANKS = ["3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "2"];
const SUITS = ["♠", "♥", "♣", "♦"];
/** 记牌器按这个顺序列：3 → 2，最后是两张王。
 * 不能在模块顶层算：peer 的 `applyLang()` 在 main 的模块体里跑，这里求值时会永远停在导入时的中文。
 */
export function counterRanks(): string[] {
  return [...RANKS, tr("小王"), tr("大王")];
}

export interface Face {
  /** 点数（3…2 / 小王 / 大王）。 */
  label: string;
  /** 花色字。大小王用「王」自己当花。 */
  suit: string;
  red: boolean;
  joker: boolean;
  /** 记牌器用的档位：0..12 是 3..2，13 是王。 */
  rank: number;
}

/** 0..53 → 画牌用的字面。花色只影响颜色，不参与规则。 */
export function faceOf(card: number): Face {
  if (card === 53) return { label: tr("大王"), suit: "", red: true, joker: true, rank: 13 };
  if (card === 52) return { label: tr("小王"), suit: "", red: false, joker: true, rank: 13 };
  // 点数的编码只有 `peer/src/game/cards.ts` 一份（eslint 的 SHARED_PEER）：抄一个算式在这里，
  // 以后改牌堆就会静默错开。
  const rank = rankOf(card);
  const suit = card % 4;
  return {
    label: RANKS[rank - 3] ?? String(rank),
    suit: SUITS[suit] ?? "",
    red: suit === 1 || suit === 3,
    joker: false,
    rank: rank - 3,
  };
}

export type CardSize = "hand" | "table" | "mini";

/** 大小王牌面下方那个小丑：手绘线性（24 网格 / 1.5 描边 / currentColor，见 UI-STYLE §图标）。 */
const JESTER =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M7.5 8.5 9 3.5l3 2.6 3-2.6 1.5 5"></path>' +
  '<path d="M7.5 8.5c-2.6 2.6-2.6 7.4 0 10a6.3 6.3 0 0 0 9 0c2.6-2.6 2.6-7.4 0-10"></path>' +
  '<path d="M9.5 12h.01M14.5 12h.01"></path>' +
  '<path d="M9.5 15.5c1.7 1.3 3.3 1.3 5 0"></path>' +
  '<path d="M10 21.5l-1.5 1.5M14 21.5l1.5 1.5"></path>' +
  "</svg>";

/** 牌面上的内容：竖排的「大点数 + 花色」；大小王是竖排 JOKER + 小丑。 */
function faceBody(f: Face): HTMLElement {
  const face = document.createElement("span");
  face.className = "pc-f";
  if (f.joker) {
    const word = document.createElement("i");
    word.className = "pc-joker-word";
    word.textContent = "JOKER";
    const jester = document.createElement("span");
    jester.className = "pc-jester";
    jester.innerHTML = JESTER;
    const mark = document.createElement("b");
    mark.className = "pc-joker-mark";
    mark.textContent = f.label;
    face.append(word, jester, mark);
    return face;
  }
  const rank = document.createElement("b");
  rank.className = "pc-rank";
  rank.textContent = f.label;
  const suit = document.createElement("i");
  suit.className = "pc-suit";
  suit.textContent = f.suit;
  face.append(rank, suit);
  return face;
}

/**
 * 一张明牌。`size` 只决定尺寸变量，形状都一样（同一套 CSS，好对齐）。
 * 大小王不点花色，画成竖排的 JOKER + 小丑。
 */
export function cardEl(card: number, size: CardSize = "table"): HTMLElement {
  const f = faceOf(card);
  const el = document.createElement("div");
  el.className = `pc pc-${size}${f.red ? " red" : ""}${f.joker ? " joker" : ""}`;
  el.dataset.card = String(card);
  el.append(faceBody(f));
  return el;
}

/** 背面：对手手里那一摞（蓝底 + 内框 + 四个角花 + 中间那个笑脸小丑）。 */
export function cardBackEl(size: CardSize = "mini"): HTMLElement {
  const el = document.createElement("div");
  el.className = `pc pc-${size} back`;
  const emblem = document.createElement("span");
  emblem.className = "pc-emblem";
  emblem.innerHTML = JESTER;
  el.append(emblem);
  return el;
}
