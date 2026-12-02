import { tr } from "../i18n/index.ts";

/**
 * 牌面：54 张牌 → DOM。牌桌、底牌、出牌区、结算摊牌都用这一套。
 *
 * 只用 CSS 画（纯 DOM + 字体），没有图片：斗地主这一页在窄栏里也要清楚，
 * 位图花牌缩到 40px 就糊了。牌面结构是「左上角小标 + 中间大字 + 右下角倒标」，
 * 和实体扑克一样，缩到 36px 还能认出点数。
 */

const RANKS = ["3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "2"];
const SUITS = ["♠", "♥", "♣", "♦"];
/** 记牌器按这个顺序列：3 → 2，最后是两张王。 */
export const COUNTER_RANKS: string[] = [...RANKS, tr("小王"), tr("大王")];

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
  const rank = 3 + Math.floor(card / 4);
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

function corner(f: Face): HTMLElement {
  const box = document.createElement("span");
  box.className = "pc-c";
  const b = document.createElement("b");
  b.textContent = f.label;
  const i = document.createElement("i");
  i.textContent = f.suit;
  box.append(b, i);
  return box;
}

/**
 * 一张明牌。`size` 只决定尺寸变量，形状都一样（同一套 CSS，好对齐）。
 * 大小王不点花色，画成竖排的字。
 */
export function cardEl(card: number, size: CardSize = "table"): HTMLElement {
  const f = faceOf(card);
  const el = document.createElement("div");
  el.className = `pc pc-${size}${f.red ? " red" : ""}${f.joker ? " joker" : ""}`;
  el.dataset.card = String(card);
  el.append(corner(f));
  const face = document.createElement("span");
  face.className = "pc-f";
  if (f.joker) {
    const big = document.createElement("b");
    big.textContent = f.label.slice(1);
    const small = document.createElement("i");
    small.textContent = f.label.slice(0, 1);
    face.append(big, small);
  } else {
    const big = document.createElement("b");
    big.textContent = f.label;
    const small = document.createElement("i");
    small.textContent = f.suit;
    face.append(big, small);
  }
  el.append(face);
  const br = corner(f);
  br.classList.add("pc-br");
  el.append(br);
  return el;
}

/** 背面：对手手里那一摞。 */
export function cardBackEl(size: CardSize = "mini"): HTMLElement {
  const el = document.createElement("div");
  el.className = `pc pc-${size} back`;
  el.append(document.createElement("span"));
  return el;
}

/** 一摞背面 + 张数标签（对手的牌）。 */
export function cardStackEl(count: number): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "pc-stack";
  const shown = Math.max(1, Math.min(count, 5));
  for (let i = 0; i < shown; i++) {
    const back = cardBackEl("mini");
    back.style.setProperty("--i", String(i));
    wrap.append(back);
  }
  const n = document.createElement("span");
  n.className = "pc-n";
  n.textContent = String(count);
  wrap.append(n);
  return wrap;
}
