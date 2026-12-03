import { tr } from "../i18n/index.ts";
import { canPlay, type Combo } from "../../../peer/src/game/rules.ts";
import { findMoves } from "../../../peer/src/game/ai.ts";
import { h } from "./dom.ts";
import { cardBackEl, cardEl, counterRanks, faceOf } from "./game-cards.ts";
import { handOrder } from "./game-hand.ts";
import { applyControls, controlPlan, type ControlName } from "./game-controls.ts";
import { applyEvent, type EventStage } from "./game-event-effects.ts";
import { eventKey } from "./game-events.ts";
import { resultView } from "./game-result.ts";
import { createLayout } from "./game-layout.ts";
import { leadMoves, signature } from "./game-moves.ts";
import { paintSeat as paintSeatCard, type SeatRefs } from "./game-seat.ts";
import { Sfx } from "./game-sfx.ts";
import { TURN_MS } from "../../../peer/src/game/timing.ts";
import type { LastPlay, SeatNo, TableSnapshot } from "./game-types.ts";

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
  private readonly bubbleLayer: HTMLElement;
  private readonly resultLayer: HTMLElement;
  private readonly counterEl: HTMLElement;
  private readonly flash: HTMLElement;
  private readonly burstEl: HTMLElement;
  private readonly zones: HTMLElement[] = [];
  private readonly stamps: HTMLElement[] = [];
  /** 我的绝对座位（0/1/2）；三个座位卡与出牌区按「视觉槽位」摆放，见 slotOf()。 */
  private mySeat: SeatNo | null = null;
  private readonly seats: SeatRefs[] = [];
  private readonly handEls = new Map<number, HTMLElement>();
  private readonly buttons: Record<ControlName, HTMLButtonElement>;
  private readonly pickedTip: HTMLElement;
  private readonly aimTip: HTMLElement;
  private readonly emoteRow: HTMLElement;

  private roundKey = "";
  private handOrderKey = "";
  /** 点了哪颗表情、正在等「扔给谁」。null = 不在选目标。 */
  private emotePick: string | null = null;
  private readonly resizeObserver: ResizeObserver | null;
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
  private burstTimer = 0;
  private lastTickSec = 0;
  private shakeTimer = 0;
  private shakeHandTimer = 0;
  /** 拖动选牌：`on` 是这一笔要把牌选上还是取消；`start` 是按下那张，没拖动就当成一次点击。 */
  private drag: { on: boolean; moved: boolean; last: number; start: number } | null = null;

  constructor(host: TableHost) {
    this.host = host;
    // 骨架建一次（见 game-layout.ts）：之后只改文本与 class，轮询不换节点。
    const lay = createLayout({
      reveal: () => this.reveal(),
      counter: () => this.toggleCounter(),
      sfx: () => this.toggleSfx(),
      exit: () => this.exit(),
      invite: () => this.host.invite(),
      ready: () => this.ready(),
      call: (yes) => this.call(yes),
      double: (yes) => this.double(yes),
      hint: () => this.hint(),
      pass: () => this.host.act({ kind: "pass" }),
      play: () => this.play(),
      emote: (id) => this.beginEmote(id),
      quick: (id) => this.host.act({ kind: "quick", id }),
    });
    this.el = lay.root;
    this.bar = lay.bar;
    this.multEl = lay.multEl;
    this.timeEl = lay.timeEl;
    this.btnReveal = lay.btnReveal;
    this.btnSfx = lay.btnSfx;
    this.btnExit = lay.btnExit;
    this.feltEl = lay.feltEl;
    this.holesC = lay.holesC;
    this.handEl = lay.handEl;
    this.bubbleLayer = lay.bubbleLayer;
    this.resultLayer = lay.resultLayer;
    this.counterEl = lay.counterEl;
    this.flash = lay.flash;
    this.burstEl = lay.burstEl;
    this.buttons = lay.buttons;
    this.pickedTip = lay.pickedTip;
    this.aimTip = lay.aimTip;
    this.emoteRow = lay.emoteRow;
    this.seats.push(...lay.seats);
    this.zones.push(...lay.zones);
    this.stamps.push(...lay.stamps);
    this.paintSfx();
    this.bindDrag();
    // 座位卡平时不接点击；点了表情之后它们是「扔给谁」的目标（见 aimAt）。
    for (const slot of [0, 1, 2] as SeatNo[]) this.seats[slot].root.addEventListener("click", () => this.aimAt(slot));
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.emotePick) this.endAim();
    });
    // 手牌的重叠比例按容器宽度算；窗口拖动 / 换壳 / 从隐藏回来都要重算，
    // 不能只等下一次状态变化（那时可能已经是一排顶出桌布的牌了）。
    this.resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.layoutHand());
    this.resizeObserver?.observe(this.handEl);
  }

  /** 窗口 / 外壳尺寸变了之后重铺手牌（`--ov` 依赖容器宽度）。 */
  relayout(): void {
    this.layoutHand();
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
    for (const s of snap.seats) paintSeatCard(this.seats[this.slotOf(s.seat)], s, snap);
    if (this.emotePick && !emotesAllowed(snap)) this.endAim();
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
      const zone = this.zones[slot];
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
    // 展示顺序是降序（见 game-hand.ts）；节点按牌缓存，只有顺序真的变了才重排 DOM。
    const cards = handOrder(snap.hand);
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
    for (const card of cards) {
      if (this.handEls.has(card)) continue;
      const el = cardEl(card, "hand");
      el.classList.add("pickable");
      this.handEls.set(card, el);
      this.handEl.append(el);
    }
    const orderKey = cards.join(",");
    if (orderKey !== this.handOrderKey) {
      this.handOrderKey = orderKey;
      // append 已有节点 = 挪位置，不重建：选中的 CSS 与拖动都不断。
      for (const card of cards) {
        const el = this.handEls.get(card);
        if (el) this.handEl.append(el);
      }
    }
    cards.forEach((card, i) => {
      const el = this.handEls.get(card)!;
      el.style.setProperty("--i", String(i));
      // 平铺：欢乐斗地主的手牌是整排直牌，只靠重叠表现顺序，不倾斜也不错位。
      el.style.setProperty("--tilt", "0deg");
      el.style.setProperty("--drop", "0px");
      el.classList.toggle("sel", this.host.picked.has(card));
    });
    this.layoutHand();
    if (newRound) this.dealAnimation();
  }

  /**
   * 手牌铺多宽：重叠比例 `--ov` 按容器宽度算。
   *
   * 容器还没布局（标签页隐藏、窗口最小化时 `clientWidth` 是 0）就**不动**：把量到的 0 当宽度
   * 会把整排挤成一摞，而且等窗口回来也没有人再算一次（那就是「切窗口后显示异常」）。
   */
  private layoutHand(): void {
    const n = this.handEl.childElementCount;
    this.handEl.style.setProperty("--n", String(Math.max(1, n)));
    if (n <= 1) {
      this.handEl.style.setProperty("--ov", "0");
      return;
    }
    const width = this.handEl.clientWidth;
    if (!width) return;
    const first = this.handEl.firstElementChild as HTMLElement | null;
    const cw = first?.offsetWidth ?? 0;
    if (!cw) return;
    // 宽屏时两边留出自己座位的宽度，窄屏铺满（那时自己座位挪到了手上方）。
    const gutter = width < 920 ? 16 : 224;
    const avail = Math.max(cw, width - gutter * 2 - 20);
    const fit = (avail - cw) / ((n - 1) * cw) - 1;
    this.handEl.style.setProperty("--ov", Math.max(-0.76, Math.min(-0.4, fit)).toFixed(3));
  }

  /** 只是选中的牌变了：只切 `.sel` 与按钮，不整桌重画（拖动连选每划过一张都会走这里）。 */
  refreshPicked(): void {
    for (const [card, el] of this.handEls) el.classList.toggle("sel", this.host.picked.has(card));
    if (this.snap) this.paintControls(this.snap);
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
    const picked = [...this.host.picked];
    const prev = this.lastCombo(snap);
    const combo = picked.length ? canPlay(picked, prev) : null;
    const key = [
      snap.phase,
      snap.bidStage ?? "-",
      snap.turn === null ? "-" : String(snap.turn),
      String(me),
      mine?.ready ? 1 : 0,
      mine?.isHost ? 1 : 0,
      picked.length ? signature(picked) : "",
      combo ? combo.kind : "",
      snap.reveals,
    ].join("|");
    if (key === this.controlsKey) return;
    this.controlsKey = key;
    applyControls(this.buttons, this.pickedTip, this.emoteRow, controlPlan(snap, picked, combo, prev !== null));
  }

  /** 事件流：印章、音效、表情气泡、炸弹闪白。只处理没见过的。 */
  private paintEvents(snap: TableSnapshot): void {
    for (const ev of snap.events) {
      const key = eventKey(ev);
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      applyEvent(ev, this.stage);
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

  /** 事件演出要的那几样能力（见 game-event-effects.ts）：都转调回本视图。 */
  private readonly stage: EventStage = {
    sfx: this.sfx,
    myHandCount: () => this.snap?.hand.length ?? 0,
    pan: (seat) => this.pan(seat),
    stamp: (seat, text, kind) => this.stamp(seat, text, kind ?? ""),
    bubble: (seat, text) => this.bubble(seat, text),
    flyProp: (from, to, face, kind) => this.flyProp(from, to, face, kind),
    shake: (strong) => this.shake(strong),
    burst: (rocket) => this.burst(rocket),
  };

  private stamp(seat: SeatNo, text: string, kind: string): void {
    const slot = this.slotOf(seat);
    const el = this.stamps[slot];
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
    const { card, win } = resultView(snap, r);
    this.resultLayer.hidden = false;
    this.resultLayer.className = `ddz-result ${kindOfResult(win)}`;
    this.resultLayer.replaceChildren(card);
    if (win === null) return;
    if (win) this.sfx.win();
    else this.sfx.lose();
    if (r.spring || r.antiSpring) this.sfx.spring();
    this.sfx.coin();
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
    if (!clockLive(snap)) {
      this.clearClock();
      return;
    }
    const left = Math.max(0, snap.deadlineAt - this.host.serverNow());
    const sec = Math.ceil(left / 1000);
    this.paintClockText(snap, left, sec);
    this.tickSound(left, sec);
    this.paintRings(snap, sec, Math.max(0, Math.min(1, left / (TURN_SEC * 1000))));
  }

  /** 不在叫牌 / 出牌（或没有轮到谁）时把倒计时清空。 */
  private clearClock(): void {
    this.timeEl.textContent = "";
    for (const slot of [0, 1, 2] as SeatNo[]) this.seats[slot].root.classList.remove("ticking");
  }

  private paintClockText(snap: TableSnapshot, left: number, sec: number): void {
    const mine = snap.seat !== null && snap.turn === snap.seat;
    const nick = snap.turn === null ? "" : (snap.seats[snap.turn]?.nickname ?? "");
    this.timeEl.textContent = mine
      ? tr("轮到你 · {p1} 秒", { p1: String(sec) })
      : tr("{p1} 出牌中 · {p2} 秒", { p1: nick, p2: String(sec) });
    this.timeEl.classList.toggle("mine", mine);
    this.timeEl.classList.toggle("hot", left <= 5000);
  }

  /** 最后 5 秒每秒一响；回到 5 秒以上要重置，否则下一轮倒计时不响。 */
  private tickSound(left: number, sec: number): void {
    if (left > 5000) {
      this.lastTickSec = 0;
      return;
    }
    if (sec > 0 && sec !== this.lastTickSec) {
      this.lastTickSec = sec;
      this.sfx.tick(sec);
    }
  }

  /** 座位上的倒计时环与那个秒数。 */
  private paintRings(snap: TableSnapshot, sec: number, p: number): void {
    for (const slot of [0, 1, 2] as SeatNo[]) {
      const refs = this.seats[slot];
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
    const prev = this.lastCombo(snap);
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
   * 没拖动就是一次点击 = **只选这一张**（2026-12-03 的手感单：原来点一张 6 会把两个 6
   * 一起选上，34567 这种顺子根本选不出来）。
   * 选中逻辑全走指针事件：pointerdown 上 preventDefault 会让浏览器不再补 click。
   */
  private bindDrag(): void {
    const hand = this.handEl;
    hand.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const card = this.cardAt(e.target);
      if (card === null) return;
      this.drag = { on: !this.host.picked.has(card), moved: false, last: card, start: card };
      // 划过牌的时候不要那 140ms 的过渡：拖着走的那一格要跟手，不能黏在后面。
      hand.classList.add("dragging");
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
      hand.classList.remove("dragging");
      if (!drag || drag.moved) return;
      this.pickOne(drag.start);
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

  /** 点一张牌：只切这一张（大小王不会因为“同点数”被连带选中）。 */
  private pickOne(card: number): void {
    this.pick(card, !this.host.picked.has(card));
    this.sfx.click();
  }

  // ---------------------------------------------------------------- 互动表情的目标

  /**
   * 点表情先选「扔给谁」，再点一张座位卡扔出去（2026-12-03：原来写死只扔下家）。
   * 再点同一颗表情 = 取消。
   */
  private beginEmote(id: string): void {
    this.emotePick = this.emotePick === id ? null : id;
    this.sfx.click();
    this.paintAim();
  }

  /** 从选目标里退出来（再点一次 / Esc / 轮次变了）。 */
  private endAim(): void {
    this.emotePick = null;
    this.paintAim();
  }

  private paintAim(): void {
    const on = this.emotePick !== null;
    this.el.classList.toggle("aiming", on);
    for (const slot of [0, 1, 2] as SeatNo[]) {
      // 自己那一格不是目标：道具只能扔给另外两家。
      this.seats[slot].root.classList.toggle("aim", on && slot !== 0);
    }
    this.aimTip.hidden = !on;
    this.aimTip.textContent = on ? tr("点谁就扔给谁，Esc 取消") : "";
  }

  private aimAt(slot: SeatNo): void {
    const id = this.emotePick;
    if (!id) return;
    const seat = this.seatOfSlot(slot);
    this.endAim();
    if (seat === this.mySeat) return;
    this.host.act({ kind: "emote", to: seat, id });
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

  /** 上家压着的那手牌（自己出的不算「上家」，领出时是 null）。 */
  private lastCombo(snap: TableSnapshot | null): Combo | null {
    const last = snap?.lastPlay ?? null;
    return last && last.seat !== snap?.seat ? last.combo : null;
  }

  /** 提示：跟牌时列能压住的，领出时列所有牌型，连点就一份一份轮着换。 */
  private hint(): void {
    const snap = this.snap;
    if (!snap) return;
    if (snap.seat === null || snap.turn !== snap.seat) return;
    const prev = this.lastCombo(snap);
    const moves = prev ? findMoves(snap.hand, prev) : leadMoves(snap.hand);
    if (!moves.length) {
      this.host.toast(tr("没有能出的牌"));
      return;
    }
    const cur = signature([...this.host.picked]);
    const at = moves.findIndex((m) => signature(m) === cur);
    const next = moves[(at + 1) % moves.length];
    this.host.setPicked(next);
    this.sfx.click();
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

  /** 视觉槽位 → 绝对座位（`slotOf` 的反函数，1 / 2 互换）。 */
  private seatOfSlot(slot: SeatNo): SeatNo {
    const me = this.mySeat;
    if (me === null) return slot;
    const REL_OF_SLOT: readonly SeatNo[] = [0, 2, 1];
    return REL_OF_SLOT[slot] === undefined ? slot : (((me + REL_OF_SLOT[slot]) % 3) as SeatNo);
  }
}

/** 结算层只多一个 win / lose 的 class（旁观时一个都不加）。 */
function kindOfResult(win: boolean | null): string {
  if (win === null) return "";
  return win ? "win" : "lose";
}

/** 正在叫牌 / 出牌，而且有「轮到谁」：这两个阶段才有倒计时。 */
function clockLive(snap: TableSnapshot): boolean {
  const cardPhase = snap.phase === "bidding" || snap.phase === "playing";
  return cardPhase && snap.turn !== null;
}

/** 表情行只在出牌 / 加倍阶段出现；别的阶段留着「选目标」只会让人困惑。 */
function emotesAllowed(snap: TableSnapshot): boolean {
  return snap.phase === "playing" || (snap.phase === "bidding" && snap.bidStage === "double");
}
