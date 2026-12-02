import { tr } from "../i18n/index.ts";
import { canPlay, comboText } from "../../../peer/src/game/rules.ts";
import { findMoves } from "../../../peer/src/game/ai.ts";
import { cardBackEl, cardEl, counterRanks, faceOf } from "./game-cards.ts";
import { Sfx } from "./game-sfx.ts";
import { TURN_MS } from "../../../peer/src/game/timing.ts";
import type { LastPlay, SeatNo, SeatView, TableEvent, TableSnapshot } from "./game-types.ts";

/** 全局只建一个（Sfx 内部懒建 AudioContext，开关也认 localStorage）。 */
const sharedSfx = new Sfx();

/**
 * 牌桌视图：只管画和动，请求都交给外面（GamePanel）。
 *
 * 做法上有一条硬要求：**每 500ms 的轮询不能推倒重来**。手牌的节点按牌面缓存，
 * 出牌区按「这一墩的签名」比对，座位/按钮只改文本与 class。否则手牌会一抖一抖，
 * 还没松开的那一下点击也会丢。
 *
 * 动画全部是 CSS（发牌、飞牌、印章、炸弹闪白、地主帽、结算），
 * 这里只负责在状态变化的那一刻加/去 class。
 */

/** 倒计时环按服务端那一份时限算（peer/src/game/timing.ts）：自己另写一个数会静默错开。 */
const TURN_SEC = TURN_MS / 1000;
const STAMP_MS = 1200;
const BUBBLE_MS = 3200;

/**
 * 表情分两种：贴脸的气泡（说自己），和扔过去砸人的道具（对别人）。
 * 道具那几条会从自己的座位飞向对家，落点溅一下 —— 欢乐斗地主的「扔番茄 / 送咖啡」
 * 那一套的落点是同样的意思，实现见 flyProp()。
 */
const EMOTES = [
  { id: "smile", face: "😄", label: "笑一个", prop: "" },
  { id: "cry", face: "😭", label: "哭给你看", prop: "" },
  { id: "angry", face: "😠", label: "生气了", prop: "" },
  { id: "thanks", face: "🤝", label: "谢啦", prop: "" },
  { id: "tomato", face: "🍅", label: "扔番茄", prop: "tomato" },
  { id: "coffee", face: "☕", label: "请喝咖啡", prop: "coffee" },
  { id: "egg", face: "🥚", label: "砸鸡蛋", prop: "egg" },
  { id: "rose", face: "🌹", label: "送花", prop: "rose" },
];

const QUICKS = [
  { id: "q0", text: "快点啊，等到花儿都谢了" },
  { id: "q1", text: "你的牌打得也太好了吧" },
  { id: "q2", text: "不要走，决战到天亮" },
  { id: "q3", text: "大家好，很高兴见到各位" },
  { id: "q4", text: "和你合作真是太愉快了" },
  { id: "q5", text: "再见了，我会想你们的" },
];

export interface TableHost {
  act(act: Record<string, unknown>, optimistic?: (snap: TableSnapshot) => void): void;
  leave(): void;
  close(): void;
  invite(): void;
  toast(msg: string): void;
  picked: Set<number>;
  setPicked(cards: number[]): void;
  /** 服务端时间（本地时钟 + 偏移），倒计时按它算。 */
  serverNow(): number;
}

interface SeatRefs {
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

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

function btn(text: string, cls: string, run: () => void): HTMLButtonElement {
  const b = h("button", cls, text);
  b.type = "button";
  b.addEventListener("click", run);
  return b;
}

function signature(cards: readonly number[]): string {
  return [...cards].sort((a, b) => a - b).join(",");
}

/**
 * 领出时的「提示」候选：把所有能出的牌型都列出来（从小到大），连点提示就轮着换。
 * 顺子/连对/飞机只用到 A（rank 11），2 与大小王不进这些牌型。
 */
function leadMoves(hand: readonly number[]): number[][] {
  const byRank = new Map<number, number[]>();
  for (const card of hand) {
    const rank = faceOf(card).rank;
    const list = byRank.get(rank);
    if (list) list.push(card);
    else byRank.set(rank, [card]);
  }
  const ranks = [...byRank.keys()].sort((a, b) => a - b);
  const out: number[][] = [];
  const push = (cards: number[]): void => {
    if (cards.length && canPlay(cards, null)) out.push(cards);
  };
  const size = (rank: number): number => byRank.get(rank)?.length ?? 0;
  const take = (rank: number, n: number): number[] => (byRank.get(rank) ?? []).slice(0, n);
  const chainable = ranks.filter((r) => r <= 11);

  // 单张 / 对子 / 三张：每个点数各一份。
  for (const r of ranks) {
    push(take(r, 1));
    if (size(r) >= 2) push(take(r, 2));
    if (size(r) >= 3) push(take(r, 3));
  }
  // 三带一 / 三带二：每个三张 × 每一种带牌。
  for (const r of ranks) {
    if (size(r) < 3) continue;
    const three = take(r, 3);
    for (const k of ranks) {
      if (k === r) continue;
      push([...three, ...take(k, 1)]);
      if (size(k) >= 2) push([...three, ...take(k, 2)]);
    }
  }
  // 顺子：5 张起，每个起点、每个长度都给。
  for (let i = 0; i < chainable.length; i++) {
    for (let len = 5; i + len <= chainable.length; len++) {
      const seq = chainable.slice(i, i + len);
      if (seq[len - 1]! - seq[0]! !== len - 1) break;
      push(seq.map((r) => byRank.get(r)![0]!));
    }
  }
  // 连对：3 对起。
  for (let i = 0; i < chainable.length; i++) {
    for (let len = 3; i + len <= chainable.length; len++) {
      const seq = chainable.slice(i, i + len);
      if (seq[len - 1]! - seq[0]! !== len - 1) break;
      if (seq.some((r) => size(r) < 2)) break;
      push(seq.flatMap((r) => take(r, 2)));
    }
  }
  // 飞机：2 组三张起。
  for (let i = 0; i < chainable.length; i++) {
    for (let len = 2; i + len <= chainable.length; len++) {
      const seq = chainable.slice(i, i + len);
      if (seq[len - 1]! - seq[0]! !== len - 1) break;
      if (seq.some((r) => size(r) < 3)) break;
      push(seq.flatMap((r) => take(r, 3)));
    }
  }
  // 炸弹与王炸放最后：真要拆的时候才轮到它们。
  for (const r of ranks) if (size(r) === 4) push(take(r, 4));
  const jokers = byRank.get(13) ?? [];
  if (jokers.length === 2) push(jokers);

  // 同一手牌可能被两条路都列出来：按签名去重。
  const seen = new Set<string>();
  return out.filter((cards) => {
    const key = signature(cards);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export class TableView {
  readonly el: HTMLElement;
  private readonly host: TableHost;
  // 整个页面共用一份：每次进桌都 new 一个会漏 AudioContext，浏览器上限约 6 个，之后音效静默失效。
  private readonly sfx = sharedSfx;
  private snap: TableSnapshot | null = null;

  private readonly bar: HTMLElement;
  private readonly multEl: HTMLElement;
  private readonly timeEl: HTMLElement;
  private readonly feltEl: HTMLElement;
  private readonly btnReveal: HTMLButtonElement;
  private readonly btnSfx: HTMLButtonElement;
  private readonly btnExit: HTMLButtonElement;
  private readonly holesC: HTMLElement;
  private readonly handEl: HTMLElement;
  private readonly actions: HTMLElement;
  private readonly bubbleLayer: HTMLElement;
  private readonly resultLayer: HTMLElement;
  private readonly counterEl: HTMLElement;
  private readonly flash: HTMLElement;
  private readonly zones: HTMLElement[] = [];
  private readonly stamps: HTMLElement[] = [];
  /** 我的绝对座位（0/1/2）；三个座位卡与出牌区按「视觉槽位」摆放，见 slotOf()。 */
  private mySeat: SeatNo | null = null;
  private readonly seats: SeatRefs[] = [];
  private readonly handEls = new Map<number, HTMLElement>();
  private readonly buttons: Record<string, HTMLButtonElement>;
  private readonly pickedTip: HTMLElement;
  private readonly emoteRow: HTMLElement;

  private roundKey = "";
  private zoneKeys: [string, string, string] = ["", "", ""];
  private holesKey = "";
  private controlsKey = "";
  private turnKey = "";
  private resultKey = "";
  private multKey = "";
  private counterOpen = false;
  private seen = new Set<string>();
  private stampTimers = new Map<SeatNo, number>();
  private dealTimer = 0;
  private burstEl!: HTMLElement;
  private burstTimer = 0;
  private lastTickSec = 0;
  private shakeTimer = 0;
  private shakeHandTimer = 0;
  /** 拖动选牌：`on` 是这一笔要把牌选上还是取消；`start` 是按下那张，没拖动就当成一次点击。 */
  private drag: { on: boolean; moved: boolean; last: number; start: number } | null = null;

  constructor(host: TableHost) {
    this.host = host;
    this.el = h("div", "ddz-table");

    // ---- 顶栏
    const bar = h("div", "ddz-bar");
    const brand = h("div", "ddz-brand");
    brand.append(h("i", "", "♠"), h("span", "", tr("斗地主")));
    const tid = h("span", "ddz-tid", "");
    tid.dataset.role = "tid";
    const mult = h("span", "ddz-mult");
    mult.append(h("span", "ddz-base", tr("底分 {p1}", { p1: "1" })), h("b", "", "×1"));
    this.multEl = mult;
    const time = h("span", "ddz-time", "");
    this.timeEl = time;
    const right = h("div", "ddz-bar-r");
    this.btnReveal = btn(tr("明牌"), "ddz-ico", () => this.reveal());
    this.btnReveal.title = tr("把牌亮给所有人看，倍数翻倍（每局一次）");
    const btnCounter = btn(tr("记牌器"), "ddz-ico", () => this.toggleCounter());
    this.btnSfx = btn("", "ddz-ico ico-only", () => this.toggleSfx());
    this.btnSfx.title = tr("音效");
    this.btnExit = btn(tr("离开"), "ddz-ico", () => this.exit());
    right.append(this.btnReveal, btnCounter, this.btnSfx, this.btnExit);
    bar.append(brand, tid, mult, time, right);
    this.bar = bar;

    // ---- 桌面
    const felt = h("div", "ddz-felt");
    this.feltEl = felt;
    const holes = h("div", "ddz-holes");
    holes.append(h("span", "ddz-holes-t", tr("底牌")));
    this.holesC = h("div", "ddz-holes-c");
    holes.append(this.holesC);

    for (const slot of [1, 2, 0] as SeatNo[]) this.seats[slot] = this.mkSeat(slot);
    for (const slot of [0, 1, 2] as SeatNo[]) {
      const zone = h("div", "ddz-zone");
      zone.dataset.seat = String(slot);
      this.zones[slot] = zone;
    }
    for (const slot of [0, 1, 2] as SeatNo[]) {
      const stamp = h("div", "ddz-stamp");
      stamp.dataset.seat = String(slot);
      this.stamps[slot] = stamp;
    }

    this.handEl = h("div", "ddz-hand");
    this.actions = h("div", "ddz-actions");
    this.bubbleLayer = h("div", "ddz-bubbles");
    this.resultLayer = h("div", "ddz-result");
    this.counterEl = h("div", "ddz-counter");
    this.counterEl.hidden = true;
    this.flash = h("div", "ddz-flash");
    this.burstEl = h("div", "ddz-burst");

    felt.append(
      holes,
      this.seats[1]!.root,
      this.seats[2]!.root,
      this.seats[0]!.root,
      this.zones[0]!,
      this.zones[1]!,
      this.zones[2]!,
      ...this.stamps,
      this.handEl,
      this.actions,
      this.bubbleLayer,
      this.resultLayer,
      this.counterEl,
      this.flash,
      this.burstEl,
    );
    this.el.append(bar, felt);

    // ---- 操作按钮：建一次，之后只切显示与文案（重画会把点击弄丢）
    this.buttons = {
      ready: btn(tr("准备"), "ddz-btn pri", () => this.ready()),
      invite: btn(tr("邀请好友"), "ddz-btn ghost", () => this.host.invite()),
      call: btn(tr("叫地主"), "ddz-btn pri", () => this.call(this.snap?.bidStage !== "rob")),
      nobid: btn(tr("不叫"), "ddz-btn ghost", () => this.call(false)),
      double: btn(tr("加倍"), "ddz-btn pri", () => this.double(true)),
      nodouble: btn(tr("不加倍"), "ddz-btn ghost", () => this.double(false)),
      hint: btn(tr("提示"), "ddz-btn ghost", () => this.hint()),
      pass: btn(tr("不出"), "ddz-btn ghost", () => this.host.act({ kind: "pass" })),
      play: btn(tr("出牌"), "ddz-btn pri", () => this.play()),
    };
    this.pickedTip = h("span", "ddz-picked-tip");
    this.emoteRow = h("div", "ddz-emotes");
    for (const em of EMOTES) {
      const b = btn(em.face, "ddz-emote", () => this.host.act({ kind: "emote", to: this.nextSeat(), id: em.id }));
      b.title = tr(em.label);
      this.emoteRow.append(b);
    }
    const quick = h<"select">("select", "ddz-quick");
    quick.append(new Option(tr("快捷语…"), ""));
    for (const q of QUICKS) quick.append(new Option(tr(q.text), q.id));
    quick.addEventListener("change", () => {
      if (quick.value) this.host.act({ kind: "quick", id: quick.value });
      quick.value = "";
    });
    this.emoteRow.append(quick);
    this.actions.append(
      this.buttons.ready!,
      this.buttons.invite!,
      this.buttons.call!,
      this.buttons.nobid!,
      this.buttons.double!,
      this.buttons.nodouble!,
      this.buttons.hint!,
      this.buttons.pass!,
      this.buttons.play!,
      this.pickedTip,
      this.emoteRow,
    );
    for (const b of Object.values(this.buttons)) b.hidden = true;
    this.emoteRow.hidden = true;
    this.pickedTip.hidden = true;
    this.paintSfx();
    this.bindDrag();

    // 牌桌区域按住时不重画：交给外面的 pointerDown 逻辑，这里只记倒计时。
  }

  // ---------------------------------------------------------------- 更新

  update(snap: TableSnapshot): void {
    this.snap = snap;
    this.mySeat = snap.seat;
    const roundKey = `${snap.tableId}:${snap.roundId}`;
    const newRound = roundKey !== this.roundKey && snap.phase !== "room";
    if (roundKey !== this.roundKey) this.resultKey = "";
    this.roundKey = roundKey;

    this.paintBar(snap);
    for (const s of snap.seats) this.paintSeat(s, snap);
    this.paintHoles(snap);
    this.paintZones(snap);
    this.paintHand(snap, newRound);
    this.paintControls(snap);
    this.paintEvents(snap);
    this.paintResult(snap);
    this.paintCounter(snap);
    this.paintClock();
  }

  private paintBar(snap: TableSnapshot): void {
    const tid = this.bar.querySelector<HTMLElement>('[data-role="tid"]');
    if (tid) tid.textContent = tr("桌号 {p1}", { p1: snap.tableId });
    const key = `${snap.multiplier}:${snap.grabs}:${snap.doubles}:${snap.reveals}`;
    if (key !== this.multKey) {
      this.multKey = key;
      this.multEl.querySelector("b")!.textContent = tr("×{p1}", { p1: String(snap.multiplier) });
      this.multEl.classList.remove("bump");
      void this.multEl.offsetWidth;
      this.multEl.classList.add("bump");
    }
    const me = snap.seat;
    const mine = me === null ? undefined : snap.seats[me];
    const canReveal =
      me !== null &&
      mine !== undefined &&
      !mine.revealed &&
      (snap.phase === "playing" || (snap.phase === "bidding" && snap.bidStage === "double"));
    this.btnReveal.hidden = me === null || snap.phase === "room" || snap.phase === "ended";
    this.btnReveal.disabled = !canReveal;
    this.btnReveal.textContent = mine?.revealed ? tr("已明牌") : tr("明牌");
    this.btnExit.textContent = mine?.isHost ? tr("关桌") : tr("离开");
  }

  private paintSeat(s: SeatView, snap: TableSnapshot): void {
    const refs = this.seats[this.slotOf(s.seat)]!;
    const empty = !s.nodeId;
    refs.root.classList.toggle("empty", empty);
    refs.root.classList.toggle("turn", snap.turn === s.seat);
    refs.root.classList.toggle("lord", snap.landlord === s.seat);
    refs.root.classList.toggle("off", !empty && !s.online);
    refs.hat.hidden = snap.landlord !== s.seat;
    refs.avText.textContent = empty ? "?" : s.nickname.slice(0, 1);
    refs.av.style.setProperty("--hue", String(hueOf(s.nodeId || String(s.seat))));
    refs.name.textContent = empty ? tr("空座位") : s.nickname || s.nodeId.slice(0, 6);

    const badges: { text: string; hi?: boolean }[] = [];
    if (s.isHost) badges.push({ text: tr("房主") });
    if (s.auto) badges.push({ text: tr("托管") });
    if (s.revealed) badges.push({ text: tr("明牌"), hi: true });
    if (s.doubled) badges.push({ text: tr("加倍"), hi: true });
    refs.badges.replaceChildren(
      ...badges.map((b) => {
        const el = h("b", "ddz-badge", b.text);
        if (b.hi) el.classList.add("hi");
        return el;
      }),
    );
    refs.badges.hidden = badges.length === 0;

    const bits: string[] = [];
    if (snap.phase !== "room") bits.push(tr("剩 {p1} 张", { p1: String(s.cardCount) }));
    bits.push(tr("{p1} 分", { p1: String(s.score) }));
    if (snap.phase === "room" || snap.phase === "ended") bits.push(s.ready ? tr("已准备") : tr("未准备"));
    refs.info.textContent = empty ? "" : bits.join(" · ");

    // 对手的牌：背面一摞 + 张数；明牌的人直接把牌摊出来。
    if (empty || s.seat === snap.seat || snap.phase === "room") {
      // 缓存键要跟着清：否则清空后算出同一个键会被当成「没变」直接跳过，牌堆一直是空的。
      delete refs.stack.dataset.key;
      refs.stack.replaceChildren();
      refs.stack.hidden = true;
    } else if (s.hand && s.hand.length) {
      refs.stack.hidden = false;
      const key = `h:${s.hand.join(",")}`;
      if (refs.stack.dataset.key !== key) {
        refs.stack.dataset.key = key;
        refs.stack.replaceChildren(...s.hand.map((c) => cardEl(c, "mini")));
      }
    } else {
      refs.stack.hidden = false;
      const key = `b:${s.cardCount}`;
      if (refs.stack.dataset.key !== key) {
        refs.stack.dataset.key = key;
        const backs = Array.from({ length: Math.min(6, Math.max(1, s.cardCount)) }, (_, i) => {
          const back = cardBackEl("mini");
          back.style.setProperty("--i", String(i));
          return back;
        });
        refs.stack.replaceChildren(...backs, h("span", "ddz-count", String(s.cardCount)));
      }
    }
  }

  private paintHoles(snap: TableSnapshot): void {
    const key = snap.bottom ? snap.bottom.join(",") : "back";
    if (key === this.holesKey) return;
    const flip = this.holesKey === "back" && snap.bottom !== null;
    this.holesKey = key;
    if (!snap.bottom) {
      this.holesC.replaceChildren(...[0, 1, 2].map(() => cardBackEl("table")));
      return;
    }
    this.holesC.replaceChildren(
      ...snap.bottom.map((card, i) => {
        const el = cardEl(card, "table");
        el.style.setProperty("--i", String(i));
        if (flip) el.classList.add("flip");
        return el;
      }),
    );
  }

  /** 三家各自的出牌区：这一墩里谁出过什么。 */
  private paintZones(snap: TableSnapshot): void {
    const bySeat = new Map<SeatNo, LastPlay>();
    for (const play of snap.trick) bySeat.set(play.seat, play);
    for (const seat of [0, 1, 2] as SeatNo[]) {
      const play = bySeat.get(seat);
      const slot = this.slotOf(seat);
      const key = play ? signature(play.cards) : "";
      if (key === this.zoneKeys[slot]) continue;
      this.zoneKeys[slot] = key;
      const zone = this.zones[slot]!;
      if (!play) {
        zone.replaceChildren();
        zone.hidden = true;
        continue;
      }
      zone.hidden = false;
      zone.replaceChildren(
        ...play.cards.map((card, i) => {
          const el = cardEl(card, "table");
          el.style.setProperty("--i", String(i));
          el.classList.add("fly");
          return el;
        }),
      );
    }
  }

  /** 自己的手牌：按牌缓存节点，只增删不重建（选中的位置才不会跳）。 */
  private paintHand(snap: TableSnapshot, newRound: boolean): void {
    const cards = snap.hand;
    const keep = new Set(cards);
    // 手牌一变（新一局发牌 / 超时托管替我出过牌），选中的牌就成了「手上没有的幽灵牌」：
    // 画出来还能算牌型、点出去必被服务端驳，而手牌里又没有它的节点可以点掉。
    for (const card of this.host.picked) if (!keep.has(card)) this.host.picked.delete(card);
    for (const [card, el] of this.handEls) {
      if (!keep.has(card)) {
        el.remove();
        this.handEls.delete(card);
      }
    }
    const n = cards.length;
    this.handEl.style.setProperty("--n", String(Math.max(1, n)));
    // 手牌铺多宽按「留出自己座位那一块」算：窄窗口下两边没有座位卡，可以铺满。
    const cw = (cards.length ? this.handEls.get(cards[0]!)?.offsetWidth : 0) || 66;
    if (n <= 1) {
      this.handEl.style.setProperty("--ov", "0");
    } else {
      const narrow = this.handEl.clientWidth < 920;
      const gutter = narrow ? 16 : 224;
      const avail = Math.max(160, this.handEl.clientWidth - gutter * 2);
      const fit = (avail - cw) / ((n - 1) * cw) - 1;
      this.handEl.style.setProperty("--ov", Math.max(-0.76, Math.min(-0.4, fit)).toFixed(3));
    }
    cards.forEach((card, i) => {
      let el = this.handEls.get(card);
      if (!el) {
        el = cardEl(card, "hand");
        el.classList.add("pickable");
        this.handEls.set(card, el);
        this.handEl.append(el);
      }
      el.style.setProperty("--i", String(i));
      // 平铺：欢乐斗地主的手牌是整排直牌，只靠重叠表现顺序，不倾斜也不错位。
      el.style.setProperty("--tilt", "0deg");
      el.style.setProperty("--drop", "0px");
      el.classList.toggle("sel", this.host.picked.has(card));
    });
    if (newRound) this.dealAnimation();
  }

  private dealAnimation(): void {
    window.clearTimeout(this.dealTimer);
    this.handEl.classList.remove("dealing");
    void this.handEl.offsetWidth;
    this.handEl.classList.add("dealing");
    this.dealTimer = window.setTimeout(() => this.handEl.classList.remove("dealing"), 1100);
  }

  private paintControls(snap: TableSnapshot): void {
    const me = snap.seat;
    const mine = me === null ? undefined : snap.seats[me];
    const pick = [...this.host.picked];
    const prev = snap.lastPlay && snap.lastPlay.seat !== me ? snap.lastPlay.combo : null;
    const combo = pick.length ? canPlay(pick, prev) : null;
    const key = [
      snap.phase,
      snap.bidStage ?? "-",
      snap.turn === null ? "-" : String(snap.turn),
      String(me),
      mine?.ready ? 1 : 0,
      mine?.isHost ? 1 : 0,
      pick.length ? signature(pick) : "",
      combo ? combo.kind : "",
      snap.reveals,
    ].join("|");
    if (key === this.controlsKey) return;
    this.controlsKey = key;

    const b = this.buttons;
    const show = (...keys: (keyof typeof b)[]): void => {
      for (const name of Object.keys(b) as (keyof typeof b)[]) b[name].hidden = !keys.includes(name);
    };
    const room = snap.phase === "room" || snap.phase === "ended";
    const bidStage = snap.bidStage;
    const myTurn = snap.turn !== null && snap.turn === me;

    if (me === null) {
      show();
      this.pickedTip.hidden = true;
      this.emoteRow.hidden = true;
      return;
    }
    if (room) {
      show("ready", "invite");
      b.invite.hidden = !mine?.isHost;
      b.ready.textContent = mine?.ready ? tr("取消准备") : tr("准备");
      b.ready.classList.toggle("go", !mine?.ready);
      b.ready.disabled = false;
    } else if (snap.phase === "bidding" && (bidStage === "call" || bidStage === "rob")) {
      if (myTurn) {
        show("call", "nobid");
        b.call.textContent = bidStage === "rob" ? tr("抢地主") : tr("叫地主");
        b.nobid.textContent = bidStage === "rob" ? tr("不抢") : tr("不叫");
      } else {
        show();
      }
    } else if (snap.phase === "bidding" && bidStage === "double") {
      if (myTurn) show("double", "nodouble");
      else show();
    } else {
      if (myTurn) {
        show("hint", "play", "pass");
        // QQ 的出牌按钮永远能点：牌不对时晃一下并说明，而不是直接灰掉。
        b.play.disabled = false;
        b.pass.disabled = !prev;
        b.hint.disabled = false;
      } else {
        show();
      }
    }

    const showEmotes = snap.phase === "playing" || (snap.phase === "bidding" && bidStage === "double");
    this.emoteRow.hidden = !showEmotes;

    const tip = !pick.length ? "" : combo ? comboText(combo) : tr("这不是一手合法的牌");
    this.pickedTip.textContent = tip;
    this.pickedTip.hidden = !tip || !myTurn;
    this.pickedTip.classList.toggle("bad", !!pick.length && !combo);
  }

  /** 事件流：印章、音效、表情气泡、炸弹闪白。只处理没见过的。 */
  private paintEvents(snap: TableSnapshot): void {
    for (const ev of snap.events) {
      const key = eventKey(ev);
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      this.onEvent(ev, snap);
    }
    if (this.seen.size > 120) this.seen = new Set([...this.seen].slice(-60));

    const me = snap.seat;
    if (snap.turn !== null && snap.turn === me && snap.phase !== "room" && snap.phase !== "ended") {
      // 去重键换成「这一局的第几手」：`turn` 就是我的座位、一局内不变，只拿它当键的话
      // 一局只在第一次轮到我时响，之后再也不提醒。
      const key = `${snap.roundId}:${snap.played.length}:${snap.passCount}`;
      if (key !== this.turnKey) {
        this.turnKey = key;
        this.sfx.turn();
      }
    }
  }

  private onEvent(ev: TableEvent, snap: TableSnapshot): void {
    switch (ev.type) {
      case "deal":
        this.sfx.deal(snap.hand.length || 17);
        return;
      case "call":
        this.sfx.call(ev.yes);
        this.sfx.speak(ev.yes ? (ev.stage === "rob" ? tr("抢地主") : tr("叫地主")) : tr("不叫"));
        this.stamp(
          ev.seat,
          ev.yes ? (ev.stage === "rob" ? tr("抢地主") : tr("叫地主")) : tr("不叫"),
          ev.yes ? "pri" : "",
        );
        return;
      case "double":
        this.sfx.double(ev.yes);
        this.stamp(ev.seat, ev.yes ? tr("加倍") : tr("不加倍"), ev.yes ? "pri" : "");
        return;
      case "reveal":
        this.sfx.reveal();
        this.stamp(ev.seat, tr("明牌"), "hi");
        return;
      case "play":
        this.sfx.play(ev.cards.length, this.pan(ev.seat));
        return;
      case "pass":
        this.sfx.pass(this.pan(ev.seat));
        this.sfx.speak(tr("不要"));
        this.stamp(ev.seat, tr("不要"), "soft");
        return;
      case "bomb":
        this.sfx.bomb(ev.rocket);
        this.sfx.speak(ev.rocket ? tr("王炸") : tr("炸弹"));
        this.shake(ev.rocket);
        this.burst(ev.rocket);
        return;
      case "landlord":
        this.sfx.landlord();
        this.stamp(ev.seat, tr("地主"), "lord");
        return;
      case "emote": {
        const em = EMOTES.find((x) => x.id === ev.id);
        if (em?.prop) {
          this.flyProp(ev.from, ev.to, em.face, em.prop);
        } else {
          this.bubble(ev.from, em?.face ?? "🙂");
          this.sfx.chat(this.pan(ev.from));
        }
        return;
      }
      case "quick": {
        const q = QUICKS.find((x) => x.id === ev.id);
        this.bubble(ev.from, tr(q?.text ?? ""));
        this.sfx.chat(this.pan(ev.from));
        return;
      }
      case "join":
        this.bubble(ev.seat, tr("{p1} 来了", { p1: ev.nickname }));
        return;
      case "leave":
        return;
    }
  }

  private stamp(seat: SeatNo, text: string, kind: string): void {
    const slot = this.slotOf(seat);
    const el = this.stamps[slot]!;
    el.classList.remove("on", "pri", "hi", "soft", "lord");
    el.textContent = text;
    if (kind) el.classList.add(kind);
    void el.offsetWidth;
    el.classList.add("on");
    const old = this.stampTimers.get(slot);
    if (old) window.clearTimeout(old);
    this.stampTimers.set(
      slot,
      window.setTimeout(() => {
        el.classList.remove("on");
      }, STAMP_MS),
    );
  }

  /**
   * 把道具从发的人座位扔到收的人座位：一条抛物线 + 自转，落点溅开。
   * 用 WAAPI 而不是 CSS 类，是因为起止点要按当前布局量（窗口大小、slot 都变）。
   */
  private flyProp(from: SeatNo, to: SeatNo, face: string, kind: string): void {
    const felt = this.feltEl;
    const a = this.seats[this.slotOf(from)]?.root.getBoundingClientRect();
    const b = this.seats[this.slotOf(to)]?.root.getBoundingClientRect();
    if (!felt || !a || !b) return;
    const fr = felt.getBoundingClientRect();
    const x0 = a.left + a.width / 2 - fr.left;
    const y0 = a.top + a.height * 0.32 - fr.top;
    const x1 = b.left + b.width / 2 - fr.left;
    const y1 = b.top + b.height * 0.4 - fr.top;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const el = h("div", "ddz-prop", face);
    el.dataset.kind = kind;
    el.style.left = `${x0}px`;
    el.style.top = `${y0}px`;
    felt.append(el);
    const spin = kind === "rose" ? 180 : 480;
    const anim = el.animate(
      [
        { transform: "translate(-50%, -50%) scale(0.85) rotate(0deg)", opacity: 0.9 },
        {
          transform: `translate(calc(-50% + ${dx * 0.5}px), calc(-50% + ${dy * 0.5 - 64}px)) scale(1.2) rotate(${spin * 0.45}deg)`,
          opacity: 1,
          offset: 0.55,
        },
        {
          transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1) rotate(${spin}deg)`,
          opacity: 1,
        },
      ],
      { duration: 620, easing: "cubic-bezier(0.34, 0.5, 0.6, 1)" },
    );
    this.sfx.whoosh(this.pan(from));
    anim.onfinish = () => {
      el.remove();
      this.splat(x1, y1, kind, to);
    };
  }

  /** 落点：一圈溅开的痕迹 + 一声。送花不砸，只散几点光。 */
  private splat(x: number, y: number, kind: string, seat: SeatNo): void {
    const felt = this.feltEl;
    if (!felt) return;
    const hit = h("div", "ddz-prop-hit");
    hit.dataset.kind = kind;
    hit.style.left = `${x}px`;
    hit.style.top = `${y}px`;
    felt.append(hit);
    hit.animate(
      [
        { transform: "translate(-50%, -50%) scale(0.3)", opacity: 0.95 },
        { transform: "translate(-50%, -50%) scale(1.15)", opacity: 0.8, offset: 0.45 },
        { transform: "translate(-50%, -50%) scale(1.45)", opacity: 0 },
      ],
      { duration: kind === "rose" ? 900 : 680, easing: "ease-out" },
    ).onfinish = () => hit.remove();
    this.sfx.splat(kind, this.pan(seat));
  }

  private bubble(seat: SeatNo, text: string): void {
    if (!text) return;
    const el = h("div", "ddz-bubble", text);
    el.dataset.seat = String(this.slotOf(seat));
    this.bubbleLayer.append(el);
    while (this.bubbleLayer.childElementCount > 3) this.bubbleLayer.firstElementChild?.remove();
    window.setTimeout(() => el.classList.add("out"), BUBBLE_MS - 260);
    window.setTimeout(() => el.remove(), BUBBLE_MS);
  }

  /** 座位在声场里的左右：槽位 0 是自己（居中）、1 是左边那家、2 是右边那家（见 CSS 的 data-seat）。 */
  private pan(seat: SeatNo): number {
    const PAN_OF_SLOT: readonly number[] = [0, -0.6, 0.6];
    return PAN_OF_SLOT[this.slotOf(seat)] ?? 0;
  }

  private shake(strong = false): void {
    this.flash.classList.remove("on", "strong");
    this.el.classList.remove("shake", "boom");
    void this.el.offsetWidth;
    if (strong) this.flash.classList.add("strong");
    this.flash.classList.add("on");
    this.el.classList.add(strong ? "boom" : "shake");
    window.clearTimeout(this.shakeTimer);
    this.shakeTimer = window.setTimeout(
      () => {
        this.el.classList.remove("shake", "boom");
        this.flash.classList.remove("on", "strong");
      },
      strong ? 820 : 620,
    );
  }

  /** 炸弹的冲击环：从桌心散开一圈。王炸散两圈、更金。 */
  private burst(rocket = false): void {
    this.burstEl.className = "ddz-burst";
    this.burstEl.classList.toggle("rocket", rocket);
    void this.burstEl.offsetWidth;
    this.burstEl.classList.add("on");
    window.clearTimeout(this.burstTimer);
    this.burstTimer = window.setTimeout(() => this.burstEl.classList.remove("on"), rocket ? 900 : 700);
  }

  private paintResult(snap: TableSnapshot): void {
    const r = snap.result;
    if (snap.phase !== "ended" || !r) {
      this.resultLayer.replaceChildren();
      this.resultLayer.hidden = true;
      this.resultKey = "";
      return;
    }
    const key = `${r.roundId}:${r.at}`;
    if (key === this.resultKey) return;
    this.resultKey = key;
    const me = snap.seat;
    const win = me !== null && ((r.landlordWin && me === r.landlord) || (!r.landlordWin && me !== r.landlord));
    this.resultLayer.hidden = false;
    this.resultLayer.className = `ddz-result ${me === null ? "" : win ? "win" : "lose"}`;

    const card = h("div", "ddz-result-card");
    card.append(h("div", "ddz-result-rays"));
    const delta = me === null ? 0 : (r.deltas[me] ?? 0);
    card.append(h("div", "ddz-result-t", me === null ? tr("这一局结束") : win ? tr("胜利") : tr("失败")));
    const bits: string[] = [
      tr("倍数 ×{p1}", { p1: String(me === null ? r.multiplier : (r.multipliers?.[me] ?? r.multiplier)) }),
    ];
    if (r.spring) bits.push(tr("春天"));
    if (r.antiSpring) bits.push(tr("反春"));
    card.append(h("div", "ddz-result-m", bits.join(" · ")));
    if (me !== null) {
      const d = h("div", `ddz-result-d ${delta >= 0 ? "up" : "down"}`, delta >= 0 ? `+${delta}` : String(delta));
      card.append(d);
    }
    const rows = h("div", "ddz-result-rows");
    for (const s of snap.seats) {
      if (!s.nodeId) continue;
      const row = h("div", `ddz-result-row${s.seat === r.landlord ? " lord" : ""}`);
      row.append(h("span", "n", s.nickname || s.nodeId.slice(0, 6)));
      row.append(h("span", "r", s.seat === r.landlord ? tr("地主") : tr("农民")));
      const mult = r.multipliers?.[s.seat];
      // 固定留一格：「自己加倍过」才写倍数，不写就是空字符串（少 append 一个会把分数挤到下一行）。
      row.append(h("span", "m", mult !== undefined && mult !== r.multiplier ? tr("×{p1}", { p1: String(mult) }) : ""));
      const d = r.deltas[s.seat] ?? 0;
      row.append(h("span", `d ${d >= 0 ? "up" : "down"}`, d >= 0 ? `+${d}` : String(d)));
      rows.append(row);
    }
    card.append(rows);
    card.append(h("div", "ddz-result-foot", tr("想再来一局就点「准备」")));
    this.resultLayer.replaceChildren(card);
    if (me !== null) {
      if (win) this.sfx.win();
      else this.sfx.lose();
      if (r.spring || r.antiSpring) this.sfx.spring();
      this.sfx.coin();
    }
  }

  private paintCounter(snap: TableSnapshot): void {
    this.counterEl.hidden = !this.counterOpen;
    if (!this.counterOpen) return;
    const mine = new Map<string, number>();
    for (const card of snap.hand) {
      const label = faceOf(card).label;
      mine.set(label, (mine.get(label) ?? 0) + 1);
    }
    const played = new Map<string, number>();
    for (const card of snap.played) {
      const label = faceOf(card).label;
      played.set(label, (played.get(label) ?? 0) + 1);
    }
    const cells: { label: string; total: number }[] = counterRanks().map((label, i) => ({
      label,
      total: i < 13 ? 4 : 1,
    }));
    const rows = h("div", "ddz-counter-grid");
    for (const cell of cells) {
      const left = Math.max(0, cell.total - (played.get(cell.label) ?? 0) - (mine.get(cell.label) ?? 0));
      const box = h("div", `ddz-count-cell${left === 0 ? " none" : ""}`);
      // 两张王各占一格：取首字（小王 → 小，Small Joker → S），`slice(1)` 会两张都变成「王」。
      box.append(h("b", "", cell.total === 1 ? cell.label.slice(0, 1) : cell.label), h("span", "", String(left)));
      rows.append(box);
    }
    const head = h("div", "ddz-counter-h");
    head.append(h("span", "", tr("记牌器")), h("span", "ddz-muted", tr("剩几张没见")));
    this.counterEl.replaceChildren(head, rows);
  }

  private toggleCounter(): void {
    this.counterOpen = !this.counterOpen;
    if (this.snap) this.paintCounter(this.snap);
    this.sfx.click();
  }

  private paintSfx(): void {
    this.btnSfx.textContent = this.sfx.enabled ? "🔊" : "🔇";
    this.btnSfx.classList.toggle("off", !this.sfx.enabled);
  }

  private toggleSfx(): void {
    this.sfx.toggle();
    this.paintSfx();
  }

  // ---------------------------------------------------------------- 时钟

  /** 只改倒计时那一行字与座位上的圆环（250ms 一次，别碰别的节点）。 */
  paintClock(): void {
    const snap = this.snap;
    if (!snap) return;
    const live = (snap.phase === "bidding" || snap.phase === "playing") && snap.turn !== null;
    if (!live) {
      this.timeEl.textContent = "";
      for (const slot of [0, 1, 2] as SeatNo[]) this.seats[slot]!.root.classList.remove("ticking");
      return;
    }
    const left = Math.max(0, snap.deadlineAt - this.host.serverNow());
    const sec = Math.ceil(left / 1000);
    const mine = snap.seat !== null && snap.turn === snap.seat;
    this.timeEl.textContent = mine
      ? tr("轮到你 · {p1} 秒", { p1: String(sec) })
      : tr("{p1} 出牌中 · {p2} 秒", {
          p1: snap.turn === null ? "" : (snap.seats[snap.turn]?.nickname ?? ""),
          p2: String(sec),
        });
    this.timeEl.classList.toggle("mine", mine);
    this.timeEl.classList.toggle("hot", left <= 5000);
    if (left <= 5000 && sec > 0 && sec !== this.lastTickSec) {
      this.lastTickSec = sec;
      this.sfx.tick(sec);
    } else if (left > 5000) {
      this.lastTickSec = 0;
    }
    const p = Math.max(0, Math.min(1, left / (TURN_SEC * 1000)));
    for (const slot of [0, 1, 2] as SeatNo[]) {
      const refs = this.seats[slot]!;
      const on = snap.turn !== null && this.slotOf(snap.turn) === slot;
      refs.root.classList.toggle("ticking", on);
      refs.tn.textContent = on ? String(sec) : "";
      if (on) refs.ring.style.setProperty("--p", p.toFixed(3));
    }
  }

  // ---------------------------------------------------------------- 动作

  private ready(): void {
    const snap = this.snap;
    const mine = snap && snap.seat !== null ? snap.seats[snap.seat] : undefined;
    this.host.act({ kind: "ready", on: !mine?.ready });
  }

  private call(yes: boolean): void {
    const rob = this.snap?.bidStage === "rob";
    this.sfx.click();
    this.host.act({ kind: rob ? "rob" : "call", yes });
  }

  private double(yes: boolean): void {
    this.sfx.click();
    this.host.act({ kind: "double", yes });
  }

  private reveal(): void {
    this.host.act({ kind: "reveal" });
  }

  private play(): void {
    const snap = this.snap;
    const cards = [...this.host.picked];
    if (!cards.length) return;
    const prev = snap && snap.lastPlay && snap.lastPlay.seat !== snap.seat ? snap.lastPlay.combo : null;
    if (!canPlay(cards, prev)) {
      this.refuse();
      return;
    }
    this.sfx.click();
    this.host.setPicked([]);
    this.host.act({ kind: "play", cards }, (copy: TableSnapshot) => {
      copy.hand = copy.hand.filter((c) => !cards.includes(c));
    });
  }

  /**
   * 手牌上的拖动连选：按住之后划过的牌一起选上（从选中的牌开始划就是一起取消），
   * 没拖动就是一次点击 = 同点数全选 / 全取消。
   * 选中逻辑全走指针事件：pointerdown 上 preventDefault 会让浏览器不再补 click。
   */
  private bindDrag(): void {
    const hand = this.handEl;
    hand.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const card = this.cardAt(e.target);
      if (card === null) return;
      this.drag = { on: !this.host.picked.has(card), moved: false, last: card, start: card };
      hand.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    hand.addEventListener("pointermove", (e) => {
      const drag = this.drag;
      if (!drag) return;
      const card = this.cardAt(document.elementFromPoint(e.clientX, e.clientY));
      if (card === null || card === drag.last) return;
      drag.last = card;
      if (!drag.moved) {
        drag.moved = true;
        this.pick(drag.start, drag.on);
        this.sfx.click();
      }
      this.pick(card, drag.on);
    });
    const end = (): void => {
      const drag = this.drag;
      this.drag = null;
      if (!drag || drag.moved) return;
      this.pickRank(drag.start);
    };
    hand.addEventListener("pointerup", end);
    hand.addEventListener("pointercancel", end);
  }

  private cardAt(node: EventTarget | null): number | null {
    const el = node instanceof Element ? node.closest(".pc-hand") : null;
    if (!el || !this.handEl.contains(el)) return null;
    const raw = (el as HTMLElement).dataset.card;
    const card = raw === undefined ? Number.NaN : Number(raw);
    return Number.isFinite(card) ? card : null;
  }

  private pick(card: number, on: boolean): void {
    const next = new Set(this.host.picked);
    if (on) next.add(card);
    else next.delete(card);
    this.host.setPicked([...next]);
  }

  /** 点一张牌 = 同点数的全选 / 全取消（QQ 的手感）。大小王都算 rank 13，只能按单张自己选。 */
  private pickRank(card: number): void {
    const face = faceOf(card);
    const same = !this.snap
      ? [card]
      : this.snap.hand.filter((c) => (face.joker ? c === card : faceOf(c).rank === face.rank));
    const on = !this.host.picked.has(card);
    const next = new Set(this.host.picked);
    for (const c of same) {
      if (on) next.add(c);
      else next.delete(c);
    }
    this.host.setPicked([...next]);
    this.sfx.click();
  }

  /** 出的牌不合法：抖一下手牌 + 一句话，不静默失败。 */
  private refuse(): void {
    this.sfx.click();
    const hand = this.handEl;
    hand.classList.remove("shake");
    void hand.offsetWidth;
    hand.classList.add("shake");
    window.clearTimeout(this.shakeHandTimer);
    this.shakeHandTimer = window.setTimeout(() => hand.classList.remove("shake"), 460);
    this.host.toast(tr("不能这么出"));
  }

  /** 提示：跟牌时列能压住的，领出时列所有牌型，连点就一份一份轮着换。 */
  private hint(): void {
    const snap = this.snap;
    if (!snap || snap.seat === null || snap.turn !== snap.seat) return;
    const prev = snap.lastPlay && snap.lastPlay.seat !== snap.seat ? snap.lastPlay.combo : null;
    const moves = prev ? findMoves(snap.hand, prev) : leadMoves(snap.hand);
    if (!moves.length) {
      this.host.toast(tr("没有能出的牌"));
      return;
    }
    const cur = signature([...this.host.picked]);
    const at = moves.findIndex((m) => signature(m) === cur);
    const next = moves[(at + 1) % moves.length]!;
    this.host.setPicked(next);
    this.sfx.click();
  }

  private nextSeat(): SeatNo {
    const me = this.snap?.seat ?? 0;
    return ((me + 1) % 3) as SeatNo;
  }

  private exit(): void {
    const snap = this.snap;
    const mine = snap && snap.seat !== null ? snap.seats[snap.seat] : undefined;
    if (mine?.isHost) this.host.close();
    else this.host.leave();
  }

  /**
   * 绝对座位 → 视觉槽位。出牌顺序是逆时针：自己永远在下面，下家在右边，上家在左边。
   * 没有座位（旁观 / 大厅）时按绝对座位摆。
   */
  private slotOf(seat: SeatNo): SeatNo {
    const me = this.mySeat;
    if (me === null) return seat;
    const rel = (seat - me + 3) % 3;
    // 逆时针：下家（rel 1）在右槽，上家（rel 2）在左槽。
    const SLOT_OF_REL: readonly SeatNo[] = [0, 2, 1];
    return SLOT_OF_REL[rel] ?? seat;
  }

  private mkSeat(seat: SeatNo): SeatRefs {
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
}

function eventKey(ev: TableEvent): string {
  switch (ev.type) {
    case "emote":
      return `emote:${ev.at}:${ev.from}:${ev.id}`;
    case "quick":
      return `quick:${ev.at}:${ev.from}:${ev.id}`;
    case "join":
      return `join:${ev.at}:${ev.seat}`;
    case "leave":
      return `leave:${ev.at}:${ev.seat}`;
    case "deal":
      return `deal:${ev.roundId}`;
    case "landlord":
      return `lord:${ev.at}:${ev.seat}`;
    case "bomb":
      return `bomb:${ev.at}:${ev.seat}`;
    case "call":
      return `call:${ev.at}:${ev.seat}:${ev.stage}`;
    case "double":
      return `double:${ev.at}:${ev.seat}`;
    case "reveal":
      return `reveal:${ev.at}:${ev.seat}`;
    case "play":
      return `play:${ev.at}:${ev.seat}`;
    case "pass":
      return `pass:${ev.at}:${ev.seat}`;
    default:
      return `event:${JSON.stringify(ev)}`;
  }
}

/** 头像底色：按 nodeId 散列到 0..360，同一个人每次进来都一样。 */
function hueOf(key: string): number {
  let sum = 0;
  for (let i = 0; i < key.length; i++) sum = (sum * 31 + key.charCodeAt(i)) % 360;
  return sum;
}
