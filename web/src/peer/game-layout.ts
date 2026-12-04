import { tr } from "../i18n/index.ts";
import { h } from "./dom.ts";
import { EMOTES, QUICKS } from "./game-events.ts";
import { mkSeat, type SeatRefs } from "./game-seat.ts";
import type { SeatNo } from "./game-types.ts";

/**
 * 牌桌的 DOM 骨架（D510）：顶栏、桌面、三个座位卡、出牌区、印章、手牌行、操作行。
 *
 * 从 `game-table.ts` 的构造函数里搬出来的（那里顶到 max-lines-per-function 的 80 行线，
 * D498）。**只建一次**：之后 `TableView` 只改这些节点的文本与 class —— 每 500ms 的重画
 * 若换掉按钮节点，按到一半的点击就没了。
 *
 * 按钮的行为由外面传进来（`LayoutActions`），所以这里不认识 `TableView` 的任何状态。
 */

export type ButtonName = "ready" | "invite" | "call" | "nobid" | "double" | "nodouble" | "hint" | "pass" | "play";

export interface LayoutActions {
  reveal: () => void;
  counter: () => void;
  sfx: () => void;
  exit: () => void;
  invite: () => void;
  ready: () => void;
  /** 叫 / 抢共用一颗按钮：按当时的阶段决定。 */
  call: (yes: boolean) => void;
  double: (yes: boolean) => void;
  hint: () => void;
  pass: () => void;
  play: () => void;
  emote: (id: string) => void;
  quick: (id: string) => void;
}

export interface Layout {
  root: HTMLElement;
  bar: HTMLElement;
  multEl: HTMLElement;
  timeEl: HTMLElement;
  btnReveal: HTMLButtonElement;
  btnSfx: HTMLButtonElement;
  btnExit: HTMLButtonElement;
  feltEl: HTMLElement;
  holesC: HTMLElement;
  seats: SeatRefs[];
  zones: HTMLElement[];
  stamps: HTMLElement[];
  handEl: HTMLElement;
  actions: HTMLElement;
  bubbleLayer: HTMLElement;
  resultLayer: HTMLElement;
  counterEl: HTMLElement;
  flash: HTMLElement;
  burstEl: HTMLElement;
  buttons: Record<ButtonName, HTMLButtonElement>;
  pickedTip: HTMLElement;
  /** 「点谁就扔给谁」那一行提示（只在选表情目标时显）。 */
  aimTip: HTMLElement;
  emoteRow: HTMLElement;
  /** 道具盘（四样带名字的格子），由「🎁」按钮展开。 */
  propTray: HTMLElement;
}

function btn(text: string, cls: string, run: () => void): HTMLButtonElement {
  const b = h("button", cls, text);
  b.type = "button";
  b.addEventListener("click", run);
  return b;
}

/** 顶栏：品牌、桌号、倍数、倒计时、右侧四颗图标按钮。 */
function buildBar(act: LayoutActions) {
  const bar = h("div", "ddz-bar");
  const brand = h("div", "ddz-brand");
  brand.append(h("i", "", "♠"), h("span", "", tr("斗地主")));
  const tid = h("span", "ddz-tid", "");
  tid.dataset.role = "tid";
  const multEl = h("span", "ddz-mult");
  multEl.append(h("span", "ddz-base", tr("底分 {p1}", { p1: "1" })), h("b", "", "×1"));
  const timeEl = h("span", "ddz-time", "");
  const right = h("div", "ddz-bar-r");
  const btnReveal = btn(tr("明牌"), "ddz-ico", act.reveal);
  btnReveal.title = tr("把牌亮给所有人看，倍数翻倍（每局一次）");
  const btnSfx = btn("", "ddz-ico ico-only", act.sfx);
  btnSfx.title = tr("音效");
  const btnExit = btn(tr("离开"), "ddz-ico", act.exit);
  right.append(btnReveal, btn(tr("记牌器"), "ddz-ico", act.counter), btnSfx, btnExit);
  bar.append(brand, tid, multEl, timeEl, right);
  return { bar, multEl, timeEl, btnReveal, btnSfx, btnExit };
}

/** 三个座位卡与出牌区、印章：按「视觉槽位」建，槽位 0 是自己。 */
function buildSlots() {
  const seats: SeatRefs[] = [];
  const zones: HTMLElement[] = [];
  const stamps: HTMLElement[] = [];
  for (const slot of [1, 2, 0] as SeatNo[]) seats[slot] = mkSeat(slot);
  for (const slot of [0, 1, 2] as SeatNo[]) {
    const zone = h("div", "ddz-zone");
    zone.dataset.seat = String(slot);
    zones[slot] = zone;
    const stamp = h("div", "ddz-stamp");
    stamp.dataset.seat = String(slot);
    stamps[slot] = stamp;
  }
  return { seats, zones, stamps };
}

/** 操作行：九颗按钮 + 选牌提示 + 表情行（建一次，之后只切 hidden 与文案）。 */
function buildActions(act: LayoutActions) {
  const buttons: Record<ButtonName, HTMLButtonElement> = {
    ready: btn(tr("准备"), "ddz-btn pri", act.ready),
    invite: btn(tr("邀请好友"), "ddz-btn ghost", act.invite),
    // 「叫地主 / 抢地主」是同一颗按钮，两段都是「要」（kind 由 TableView 按阶段决定）。
    call: btn(tr("叫地主"), "ddz-btn pri", () => act.call(true)),
    nobid: btn(tr("不叫"), "ddz-btn ghost", () => act.call(false)),
    double: btn(tr("加倍"), "ddz-btn pri", () => act.double(true)),
    nodouble: btn(tr("不加倍"), "ddz-btn ghost", () => act.double(false)),
    hint: btn(tr("提示"), "ddz-btn ghost", act.hint),
    pass: btn(tr("不出"), "ddz-btn ghost", act.pass),
    play: btn(tr("出牌"), "ddz-btn pri", act.play),
  };
  const pickedTip = h("span", "ddz-picked-tip");
  const aimTip = h("span", "ddz-aim");
  aimTip.hidden = true;
  const emoteRow = h("div", "ddz-emotes");
  // 贴脸的表情留在这一行；四样道具收进「🎁」里（点开是一盘带名字的格子，见下面）
  for (const em of EMOTES.filter((x) => !x.prop)) {
    const b = btn(em.face, "ddz-emote", () => act.emote(em.id));
    b.title = tr(em.label);
    emoteRow.append(b);
  }
  const propTray = h("div", "ddz-prop-tray");
  propTray.hidden = true;
  for (const em of EMOTES.filter((x) => x.prop)) {
    const item = btn("", "ddz-prop-item", () => {
      propTray.hidden = true;
      act.emote(em.id);
    });
    item.title = tr(em.label);
    item.append(h("span", "ddz-prop-face", em.face), h("span", "", tr(em.label)));
    propTray.append(item);
  }
  const gift = btn("🎁", "ddz-emote ddz-prop-open", () => {
    propTray.hidden = !propTray.hidden;
  });
  gift.title = tr("道具");
  gift.setAttribute("aria-label", tr("道具"));
  emoteRow.append(gift, propTray);
  const quick = h("select", "ddz-quick");
  quick.append(new Option(tr("快捷语…"), ""));
  for (const q of QUICKS) quick.append(new Option(tr(q.text), q.id));
  quick.addEventListener("change", () => {
    if (quick.value) act.quick(quick.value);
    quick.value = "";
  });
  emoteRow.append(quick);
  return { buttons, pickedTip, aimTip, emoteRow, propTray };
}

export function createLayout(act: LayoutActions): Layout {
  const root = h("div", "ddz-table");
  const top = buildBar(act);
  const slots = buildSlots();
  const acts = buildActions(act);

  const feltEl = h("div", "ddz-felt");
  const holes = h("div", "ddz-holes");
  holes.append(h("span", "ddz-holes-t", tr("底牌")));
  const holesC = h("div", "ddz-holes-c");
  holes.append(holesC);

  const handEl = h("div", "ddz-hand");
  const actions = h("div", "ddz-actions");
  const bubbleLayer = h("div", "ddz-bubbles");
  const resultLayer = h("div", "ddz-result");
  const counterEl = h("div", "ddz-counter");
  counterEl.hidden = true;
  const flash = h("div", "ddz-flash");
  const burstEl = h("div", "ddz-burst");

  feltEl.append(
    holes,
    slots.seats[1].root,
    slots.seats[2].root,
    slots.seats[0].root,
    slots.zones[0],
    slots.zones[1],
    slots.zones[2],
    ...slots.stamps,
    handEl,
    actions,
    bubbleLayer,
    resultLayer,
    counterEl,
    flash,
    burstEl,
  );
  root.append(top.bar, feltEl);

  actions.append(
    ...(Object.keys(acts.buttons) as ButtonName[]).map((name) => acts.buttons[name]),
    acts.pickedTip,
    acts.aimTip,
    acts.emoteRow,
  );
  for (const b of Object.values(acts.buttons)) b.hidden = true;
  acts.emoteRow.hidden = true;
  acts.pickedTip.hidden = true;
  return {
    root,
    ...top,
    feltEl,
    holesC,
    ...slots,
    handEl,
    actions,
    bubbleLayer,
    resultLayer,
    counterEl,
    flash,
    burstEl,
    buttons: acts.buttons,
    pickedTip: acts.pickedTip,
    aimTip: acts.aimTip,
    emoteRow: acts.emoteRow,
    propTray: acts.propTray,
  };
}
