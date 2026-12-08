import { tr } from "../i18n/index.ts";
import { billiardsCueSpotAllowed } from "../../../peer/src/game/billiards/table.ts";
import { BilliardsCanvas, type BilliardsView } from "./billiards-canvas.ts";
import { paintBilliardsSpin } from "./billiards-spin.ts";
import { buildBilliardsInviteCard } from "./billiards-invite-card.ts";
import { BilliardsLive } from "./billiards-live.ts";
import { BilliardsSound } from "./billiards-sound.ts";
import { ic } from "./icons.ts";
import { BILLIARDS_REASON_TEXT } from "./billiards-reasons.ts";
import { BilliardsScores } from "./billiards-scores.ts";
import {
  BILLIARDS_AI_SEAT,
  type BilliardsAim,
  type BilliardsBlock,
  type BilliardsFoul,
  type BilliardsGroup,
  type BilliardsSnapshot,
  type BilliardsState,
} from "./billiards-types.ts";
import type { GameInvite } from "./game-panel.ts";

/**
 * 游戏中心里「中八」这一页（#940 练习台 + #941 完整规则 + #942 好友对局）。
 *
 * 只跟本机桥的 `/api/peer/billiards/*` 说话；物理与规则在 `peer/src/game/billiards/`，
 * 页面这边只保留瞄准、拖杆力度、自由球摆位、8 号指袋，以及把服务端的判定码翻成中文。
 * 对局里双方 300ms 拉一次快照（球会跳帧，60Hz 留给 #943）；球钟按快照给的秒数倒数，
 * 自己和对方的杆都从快照回来。
 */

export interface BilliardsPanelHost {
  toast(msg: string): void;
  /** 通讯录：邀请弹层列出能邀请的人。 */
  contacts(): { nodeId: string; nickname: string; online: boolean }[];
  /** 点了邀请卡「加入球桌」：把页面从中八标签切到游戏页（面板自己不会 go 页面）。 */
  openGame(): void;
}

interface ApiReply {
  status: number;
  data: unknown;
}

const SEATS = [0, 1] as const;
/** 每次拉快照的间隔：两个人各 300ms 轮询，先保证「看到的是同一张桌」再看流畅度（#943）。 */
const POLL_MS = 300;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

function stateOf(data: unknown): BilliardsState | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  if (typeof row.tableId !== "string" || typeof row.rev !== "number") return null;
  if (!row.snapshot || typeof row.snapshot !== "object") return null;
  const state = row as unknown as BilliardsState;
  // 缺座位表时按「只有自己」补一份，页面不至于因为少一个字段就画不出桌。
  if (!Array.isArray(state.seats)) {
    state.seats = [
      { seat: state.seat, nodeId: "", nickname: "", host: state.role === "host", left: false, online: true },
    ];
  }
  if (typeof state.turn !== "number") state.turn = state.seat;
  if (state.result === undefined) state.result = null;
  if (typeof state.ai !== "boolean") state.ai = false;
  if (state.hostTakeover === undefined) state.hostTakeover = null;
  return state;
}

function errorOf(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const error = (data as { error?: unknown }).error;
  return typeof error === "string" && error ? error : null;
}

const seatName = (seat: number): string => (seat === 0 ? tr("甲") : tr("乙"));

const groupName = (group: BilliardsGroup | null): string => {
  if (group === "solid") return tr("全色");
  if (group === "stripe") return tr("花色");
  return tr("待定");
};

const FOUL_TEXT: Record<BilliardsFoul, () => string> = {
  "cue-potted": () => tr("白球落袋"),
  "cue-off-table": () => tr("白球出台"),
  "no-contact": () => tr("空杆，白球什么都没碰到"),
  "wrong-ball": () => tr("先碰错了球"),
  "no-cushion": () => tr("碰球后没有球碰库"),
  "object-off-table": () => tr("目标球出台"),
  "break-first": () => tr("开球没先碰 1 号"),
  "break-cushion": () => tr("开球碰库不足四颗"),
};

const BLOCK_TEXT: Record<BilliardsBlock, () => string> = {
  "place-cue": () => tr("把白球摆到台面上再打"),
  rolling: () => tr("球还在滚"),
  over: () => tr("本局已经结束"),
  "call-pocket": () => tr("先点一个袋口指袋，再打 8 号"),
};

export class BilliardsPanel {
  private readonly el: HTMLElement;
  private readonly hall: HTMLElement;
  private readonly board: HTMLElement;
  private stage!: HTMLElement;
  private readonly canvas = new BilliardsCanvas();
  /** 滚球帧（#943）：轮询照旧跑，它只把两帧之间的球位插值到画上。 */
  private readonly live = new BilliardsLive({ setBalls: (balls) => this.canvas.setBalls(balls) });
  private readonly spin = h("canvas", "bl-spin-canvas");
  private readonly meta = h("div", "bl-meta");
  private readonly resultEl = h("div", "bl-result");
  private readonly clockEl = h("span", "bl-clock", "01:00");
  private readonly seatsEl = h("span", "bl-seats");
  private readonly seatsRow = h("div", "bl-seats-row");
  private readonly seatEls: HTMLElement[] = [];
  private readonly overlay = h("div", "bl-over");
  private readonly overTitle = h("div", "bl-over-title");
  private readonly overWinner = h("div", "bl-over-winner");
  private readonly overWhy = h("div", "bl-over-why");
  private readonly overScore = h("div", "bl-over-score");
  private readonly nextBtn = h("button", "btn pri", tr("再来一局"));
  private readonly viewBtn = h("button", "btn bl-view", tr("俯视"));
  private readonly assistBtn = h("button", "btn bl-assist", tr("辅助"));
  private readonly inviteBtn = h("button", "btn", tr("邀请好友"));
  private readonly soundBtn = h("button", "btn bl-sound");
  private readonly resetBtn = h("button", "btn", tr("重摆"));
  private readonly leaveBtn = h("button", "btn", tr("离开球桌"));
  private readonly openBtn = h("button", "btn pri", tr("开一张桌"));
  private readonly aiBtn = h("button", "btn", tr("和电脑打一局"));
  /** 大厅里的本机战绩（#946）：单独一个模块画，面板停在 800 行棘轮线以内（D498）。 */
  private readonly scores = new BilliardsScores();
  private readonly sound = new BilliardsSound();
  private readonly elevation = h("input", "bl-range");
  private powerFill: HTMLElement | null = null;
  private assistOn = true;
  private aimTimer: number | null = null;
  private owner: BilliardsPanelHost;
  private state: BilliardsState | null = null;
  private snap: BilliardsSnapshot | null = null;
  private view: BilliardsView = "side";
  private aim: BilliardsAim = { angle: 0, power: 0.5, spinX: 0, spinY: 0, elevation: 0 };
  private dragging = false;
  private dragAt = { x: 0, y: 0 };
  private dragPower = 0.5;
  private active = false;
  private busy = false;
  private pollTimer: number | null = null;
  private clockTimer: number | null = null;
  private clockBase = 60;
  private clockAt = 0;
  private resizeObserver: ResizeObserver | null = null;
  private invitePop: HTMLElement | null = null;
  private readonly picked = new Set<string>();

  constructor(host: BilliardsPanelHost) {
    this.owner = host;
    this.el = h("section", "bl-panel");
    this.hall = h("div", "bl-hall");
    this.board = h("div", "bl-board");
    this.board.hidden = true;
    this.buildHall();
    this.buildBoard();
    this.el.append(this.hall, this.board);
  }

  setActive(on: boolean): void {
    if (on) {
      this.sound.reload();
      this.paintSound();
    }
    if (this.active === on) {
      // 页面重画也会再调一次；人在大厅时就顺手问一次战绩（客人那一场是别人投过来的，
      // 离开那一刻刷到的还是旧账）。两秒内不重复拉，交给 BilliardsScores 自己节流。
      if (on && !this.state) this.scores.refresh();
      return;
    }
    this.active = on;
    if (!on) this.stopPolling();
    else if (this.state) this.startPolling();
    else this.scores.refresh();
  }

  mount(host: HTMLElement): void {
    if (this.el.parentElement === host) return;
    host.replaceChildren(this.el);
    this.observeStage();
    this.scheduleResize();
  }

  private buildHall(): void {
    const title = h("div", "bl-hall-title", tr("中八"));
    const text = h("p", "bl-hall-text", tr("开一张桌，把邀请发给朋友；两个人各打一杆。"));
    const practice = h("p", "bl-hall-text", tr("开一张本机练习桌，两个座位轮流打，够抢 2 局。"));
    const ai = h("p", "bl-hall-text", tr("人机练习桌：你打甲座，电脑打乙座，不联网。"));
    this.openBtn.type = "button";
    this.openBtn.addEventListener("click", () => void this.open());
    this.aiBtn.type = "button";
    this.aiBtn.addEventListener("click", () => void this.open(true));
    this.hall.append(title, text, practice, ai, this.scores.el, this.openBtn, this.aiBtn);
  }

  private buildBoard(): void {
    const top = h("div", "bl-top");
    const title = h("div", "bl-title");
    title.append(h("span", "", tr("中八")), this.meta);
    const tools = h("div", "bl-tools");
    this.viewBtn.type = "button";
    this.viewBtn.addEventListener("click", () => this.toggleView());
    this.inviteBtn.type = "button";
    this.inviteBtn.addEventListener("click", () => this.toggleInvite());
    this.soundBtn.type = "button";
    this.soundBtn.addEventListener("click", () => this.toggleSound());
    this.paintSound();
    this.assistBtn.type = "button";
    this.assistBtn.addEventListener("click", () => this.toggleAssist());
    this.paintAssist();
    this.resetBtn.type = "button";
    this.resetBtn.addEventListener("click", () => void this.reset());
    this.leaveBtn.type = "button";
    this.leaveBtn.addEventListener("click", () => void this.leave());
    tools.append(
      this.seatsEl,
      this.clockEl,
      this.soundBtn,
      this.assistBtn,
      this.inviteBtn,
      this.viewBtn,
      this.resetBtn,
      this.leaveBtn,
    );
    top.append(title, tools);

    for (const seat of SEATS) {
      const chip = h("div", "bl-seat");
      chip.dataset.seat = String(seat);
      this.seatEls.push(chip);
    }
    this.seatsRow.append(...this.seatEls);

    this.stage = h("div", "bl-stage");
    this.stage.tabIndex = 0;
    this.stage.append(this.canvas.canvas);
    this.stage.addEventListener("keydown", (e) => this.keyDown(e));
    this.stage.addEventListener("pointermove", (e) => this.pointerMove(e));
    this.stage.addEventListener("pointerdown", (e) => this.pointerDown(e));
    this.stage.addEventListener("pointerup", (e) => this.pointerUp(e));
    this.stage.addEventListener("pointercancel", () => this.cancelDrag());
    this.stage.addEventListener("pointerleave", () => this.clearGhost());

    this.nextBtn.type = "button";
    this.nextBtn.addEventListener("click", () => void this.nextRack());
    const card = h("div", "bl-over-card");
    card.append(this.overTitle, this.overWinner, this.overWhy, this.overScore, this.nextBtn);
    this.overlay.append(card);
    this.overlay.hidden = true;
    this.stage.append(this.overlay);

    const controls = h("div", "bl-controls");
    const spinBox = h("div", "bl-spin");
    spinBox.append(this.spin, h("span", "bl-label", tr("旋转")));
    this.paintSpin();
    this.spin.addEventListener("pointerdown", (e) => this.spinAt(e));
    const elevBox = h("label", "bl-elev");
    this.elevation.type = "range";
    this.elevation.min = "0";
    this.elevation.max = "60";
    this.elevation.value = String(this.aim.elevation);
    this.elevation.addEventListener("input", () => {
      this.aim.elevation = Number(this.elevation.value);
      this.paintAim();
    });
    elevBox.append(h("span", "bl-label", tr("抬杆")), this.elevation);
    this.powerFill = h("span", "bl-power-fill");
    const power = h("div", "bl-power");
    const track = h("div", "bl-power-track");
    track.append(this.powerFill);
    power.append(h("span", "bl-power-label", tr("按住球桌往后拖再松手出杆 · ←→ 微调 · 空格出杆")), track);
    controls.append(spinBox, elevBox, power);

    this.board.append(top, this.seatsRow, this.stage, controls, this.resultEl);
    this.paintPower();
  }

  private observeStage(): void {
    if (!this.stage || this.resizeObserver) return;
    this.resizeObserver = new ResizeObserver(() => this.scheduleResize());
    this.resizeObserver.observe(this.stage);
  }

  private scheduleResize(): void {
    requestAnimationFrame(() => {
      this.paintSpin();
      if (this.stage.clientWidth < 8 || this.stage.clientHeight < 8) return;
      this.canvas.resize(this.stage.clientWidth, this.stage.clientHeight, window.devicePixelRatio || 1);
    });
  }

  private toggleSound(): void {
    this.sound.reload();
    this.sound.toggle();
    this.paintSound();
  }

  private paintSound(): void {
    this.soundBtn.replaceChildren(ic(this.sound.enabled ? "volume" : "volumeOff"));
    this.soundBtn.setAttribute("aria-label", tr("音效"));
    this.soundBtn.setAttribute("aria-pressed", String(this.sound.enabled));
    this.soundBtn.classList.toggle("off", !this.sound.enabled);
    this.soundBtn.title = tr("音效");
  }

  private toggleAssist(): void {
    this.assistOn = !this.assistOn;
    this.paintAssist();
  }

  private paintAssist(): void {
    this.assistBtn.classList.toggle("off", !this.assistOn);
    this.assistBtn.setAttribute("aria-pressed", String(this.assistOn));
    this.assistBtn.title = tr("辅助瞄准线与幽灵球");
    this.canvas.setAssist(this.assistOn);
  }

  private keyDown(event: KeyboardEvent): void {
    const snap = this.snap;
    if (snap?.phase !== "aim" || !this.myTurn()) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      this.aim.angle += event.key === "ArrowLeft" ? -Math.PI / 360 : Math.PI / 360;
      this.paintAim();
      this.queueAim();
      return;
    }
    if (event.key === " " || event.code === "Space") {
      event.preventDefault();
      void this.shoot();
    }
  }

  private queueAim(): void {
    if (this.aimTimer !== null) return;
    this.aimTimer = window.setTimeout(() => {
      this.aimTimer = null;
      const state = this.state;
      if (!state || !this.myTurn() || this.snap?.phase !== "aim") return;
      void this.sendAim(state.rev);
    }, 120);
  }

  private async sendAim(rev: number): Promise<void> {
    await this.api("POST", "/act", { act: { kind: "aim", aim: { angle: this.aim.angle } }, rev });
  }

  private toggleView(): void {
    this.view = this.view === "side" ? "top" : "side";
    this.viewBtn.textContent = this.view === "side" ? tr("俯视") : tr("侧视");
    this.canvas.setView(this.view);
  }

  private async open(ai = false): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.openBtn.disabled = true;
    this.aiBtn.disabled = true;
    this.openBtn.textContent = tr("开台中…");
    const reply = await this.api("POST", "/open", ai ? { ai: true } : undefined);
    this.busy = false;
    this.openBtn.disabled = false;
    this.aiBtn.disabled = false;
    this.openBtn.textContent = tr("开一张桌");
    const state = stateOf(reply.data);
    if (reply.status === 200 && state) {
      this.applyState(state);
      return;
    }
    this.owner.toast(errorOf(reply.data) ?? tr("开台失败，稍后再试"));
  }

  private async refresh(): Promise<void> {
    if (!this.state || this.busy) return;
    const reply = await this.api("GET", "/state");
    // 404 = 本来就没有桌；410 = 房主关桌 / 走人（客人这台的座位已经被清掉）。
    if (reply.status === 404 || reply.status === 410) {
      const gone = reply.status === 410 ? (errorOf(reply.data) ?? tr("桌主已离开")) : null;
      this.state = null;
      this.snap = null;
      this.sound.forget();
      this.stopPolling();
      this.render();
      if (gone) this.owner.toast(gone);
      return;
    }
    const state = stateOf(reply.data);
    if (reply.status === 200 && state) this.applyState(state);
  }

  /** 轮询与球钟同一个开关：进中八页（且开着桌）才走，离开页面就全停。 */
  private startPolling(): void {
    if (!this.active || !this.state) return;
    // 对局里对手随时可能加进来 / 出杆：不管球在不在滚都要拉快照，不然看不到他那一下。
    this.pollTimer ??= window.setInterval(() => void this.refresh(), POLL_MS);
    this.clockTimer ??= window.setInterval(() => this.paintClock(), 200);
  }

  private stopPolling(): void {
    // 帧流跟着轮询走：不看了就没有理由继续占着房主的帧泵。
    this.live.stop();
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.clockTimer !== null) window.clearInterval(this.clockTimer);
    this.clockTimer = null;
  }

  private pointerMove(event: PointerEvent): void {
    const snap = this.snap;
    if (!snap || !this.myTurn()) return;
    const rect = this.canvas.canvas.getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    if (snap.phase === "placing") {
      const world = this.canvas.screenToTable(sx, sy);
      this.canvas.setGhost({ x: world.x, y: world.y, valid: billiardsCueSpotAllowed(snap.balls, world.x, world.y) });
      return;
    }
    if (snap.phase !== "aim") return;
    if (this.dragging) {
      const dist = Math.hypot(sx - this.dragAt.x, sy - this.dragAt.y);
      this.aim.power = clamp(this.dragPower + dist / 150, 0.02, 1);
      this.paintAim();
      return;
    }
    const cue = snap.balls.find((b) => b.number === 0);
    if (!cue || cue.potted) return;
    const world = this.canvas.screenToTable(sx, sy);
    this.aim.angle = Math.atan2(world.y - cue.y, world.x - cue.x);
    this.paintAim();
    this.queueAim();
  }

  private pointerDown(event: PointerEvent): void {
    const snap = this.snap;
    if (!snap || !this.myTurn()) return;
    this.stage.focus({ preventScroll: true });
    const rect = this.canvas.canvas.getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    if (snap.phase === "placing") {
      event.preventDefault();
      const world = this.canvas.screenToTable(sx, sy);
      if (billiardsCueSpotAllowed(snap.balls, world.x, world.y))
        void this.act({ kind: "place", x: world.x, y: world.y });
      return;
    }
    if (snap.phase !== "aim") return;
    const pocket = this.callablePocket(sx, sy);
    if (pocket !== null) {
      event.preventDefault();
      void this.act({ kind: "call", pocket: snap.calledPocket === pocket ? null : pocket });
      return;
    }
    event.preventDefault();
    this.canvas.canvas.setPointerCapture(event.pointerId);
    this.dragging = true;
    this.dragAt = { x: sx, y: sy };
    this.dragPower = 0;
  }

  private pointerUp(event: PointerEvent): void {
    if (!this.dragging) return;
    const rect = this.canvas.canvas.getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    const moved = Math.hypot(sx - this.dragAt.x, sy - this.dragAt.y);
    this.dragging = false;
    this.canvas.canvas.releasePointerCapture(event.pointerId);
    if (moved < 6) {
      this.canvas.setPull(0);
      return;
    }
    void this.shoot();
  }

  private cancelDrag(): void {
    this.dragging = false;
    this.canvas.setPull(0);
  }

  private clearGhost(): void {
    this.canvas.setGhost(null);
  }

  /** 该打 8 号时，鼠标是否点在某个袋口上；不是这个阶段一律 null。 */
  private callablePocket(sx: number, sy: number): number | null {
    const snap = this.snap;
    if (snap?.phase !== "aim" || !snap.seats[snap.turn]?.onEight) return null;
    return this.canvas.pocketAt(sx, sy);
  }

  private spinAt(event: PointerEvent): void {
    if (this.snap?.phase !== "aim" || !this.myTurn()) return;
    event.preventDefault();
    const rect = this.spin.getBoundingClientRect();
    const radius = Math.max(1, rect.width / 2);
    const nx = (event.clientX - rect.left - rect.width / 2) / radius;
    const ny = (event.clientY - rect.top - rect.height / 2) / radius;
    const len = Math.hypot(nx, ny);
    const scale = len > 1 ? 1 / len : 1;
    this.aim.spinX = nx * scale;
    this.aim.spinY = -ny * scale;
    this.paintSpin();
    this.paintAim();
  }

  private async shoot(): Promise<void> {
    if (!this.state || this.busy || this.snap?.phase !== "aim") return;
    if (!this.myTurn()) return;
    if (this.snap.blocked) {
      this.owner.toast(BLOCK_TEXT[this.snap.blocked]());
      return;
    }
    // 拖杆过程中排队的 aim 会被这一杆顶掉：shoot 自己带 aim，别再发一条旧 rev 的 aim 吃 409。
    if (this.aimTimer !== null) {
      window.clearTimeout(this.aimTimer);
      this.aimTimer = null;
    }
    this.busy = true;
    const reply = await this.api("POST", "/act", {
      act: { kind: "shoot", aim: { ...this.aim } },
      rev: this.state.rev,
    });
    this.busy = false;
    this.acceptAct(reply);
    if (reply.status === 200 && String(this.snap?.phase) === "rolling") this.canvas.strikeCue();
  }

  private async nextRack(): Promise<void> {
    if (!this.state || this.busy) return;
    if (this.state.role !== "host") {
      this.owner.toast(tr("只有房主能开下一局"));
      return;
    }
    this.busy = true;
    const reply = await this.api("POST", "/act", { act: { kind: "next" }, rev: this.state.rev });
    this.busy = false;
    this.acceptAct(reply);
  }

  private async act(act: Record<string, unknown>): Promise<void> {
    if (!this.state || this.busy) return;
    this.busy = true;
    const reply = await this.api("POST", "/act", { act, rev: this.state.rev });
    this.busy = false;
    this.acceptAct(reply);
  }

  private async reset(): Promise<void> {
    if (!this.state || this.busy || this.state.role !== "host") return;
    this.busy = true;
    const reply = await this.api("POST", "/act", { act: { kind: "reset" }, rev: this.state.rev });
    this.busy = false;
    this.acceptAct(reply);
  }

  private async leave(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const reply = await this.api("POST", "/leave");
    this.busy = false;
    this.closeInvite();
    this.picked.clear();
    this.stopPolling();
    this.state = null;
    this.snap = null;
    this.sound.forget();
    this.render();
    const error = errorOf(reply.data);
    if (reply.status !== 200 && error) this.owner.toast(error);
  }

  /** 点了邀请卡「加入球桌」：三跳回房主拿一个客人座位，然后切到游戏页。 */
  async join(invite: GameInvite): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const reply = await this.api("POST", "/join", invite);
    this.busy = false;
    const state = stateOf(reply.data) ?? stateOf((reply.data as { state?: unknown } | null)?.state);
    if (reply.status === 200 && state) {
      this.applyState(state);
      this.owner.openGame();
      return;
    }
    this.owner.toast(errorOf(reply.data) ?? tr("这张桌进不去"));
  }

  /** 聊天流里的中八邀请卡：卡片本身在 `billiards-invite-card.ts`，这里只接上「加入球桌」。 */
  inviteCard(invite: GameInvite, fromName: string, mine: boolean): HTMLElement {
    return buildBilliardsInviteCard(invite, fromName, mine, () => void this.join(invite));
  }

  /**
   * 这一杆该不该由这台机器打：练习桌只有自己一个人，两个人格都由这一台的鼠标来打；
   * 对局里认快照给的座位，对手离开后（result 已有）谁都不许再动。
   */
  private myTurn(): boolean {
    const state = this.state;
    if (!state || state.result) return false;
    if (state.seats.length < 2) return state.snapshot.phase !== "over";
    return state.turn === state.seat;
  }

  private toggleInvite(): void {
    if (this.invitePop) {
      this.closeInvite();
      return;
    }
    const pop = h("div", "bl-invite-pop");
    const people = this.owner.contacts();
    if (!people.length) pop.append(h("div", "bl-invite-empty", tr("通讯录里没有能邀请的人")));
    for (const person of people) {
      const row = h("label", "bl-invite-row");
      const box = h("input");
      box.type = "checkbox";
      box.checked = this.picked.has(person.nodeId);
      box.addEventListener("change", () => {
        if (box.checked) this.picked.add(person.nodeId);
        else this.picked.delete(person.nodeId);
      });
      row.append(
        box,
        h("span", "bl-invite-name", person.nickname),
        h("span", "bl-invite-state", person.online ? tr("在线") : tr("离线")),
      );
      pop.append(row);
    }
    const foot = h("div", "bl-invite-foot");
    const cancel = h("button", "btn", tr("取消"));
    cancel.type = "button";
    cancel.addEventListener("click", () => this.closeInvite());
    const send = h("button", "btn pri", tr("发邀请"));
    send.type = "button";
    send.addEventListener("click", () => void this.sendInvite());
    foot.append(cancel, send);
    pop.append(foot);
    this.invitePop = pop;
    this.board.append(pop);
  }

  private closeInvite(): void {
    this.invitePop?.remove();
    this.invitePop = null;
  }

  private async sendInvite(): Promise<void> {
    const to = [...this.picked];
    if (!to.length) {
      this.owner.toast(tr("先选一个要邀请的人"));
      return;
    }
    this.closeInvite();
    const reply = await this.api("POST", "/invite", { to });
    const failed = (reply.data as { failed?: string[] } | null)?.failed?.length ?? 0;
    if (reply.status !== 200) {
      this.owner.toast(errorOf(reply.data) ?? tr("邀请没发出去"));
      return;
    }
    this.picked.clear();
    this.owner.toast(failed ? tr("邀请卡发出去了，有 {p1} 个没送到", { p1: failed }) : tr("邀请卡已经发出去了"));
  }

  private acceptAct(reply: ApiReply): void {
    const errorState = reply.data && typeof reply.data === "object" ? (reply.data as { state?: unknown }).state : null;
    const state = stateOf(reply.data) ?? stateOf(errorState);
    if (reply.status === 200 && state) {
      this.applyState(state);
      return;
    }
    if (reply.status === 409 && state) {
      this.applyState(state);
      this.owner.toast(tr("状态落后了，已经跟上最新一杆"));
      return;
    }
    if (reply.status === 404 || reply.status === 410) {
      const gone = errorOf(reply.data);
      this.state = null;
      this.snap = null;
      this.sound.forget();
      this.stopPolling();
      this.render();
      if (gone) this.owner.toast(gone);
      return;
    }
    const error = errorOf(reply.data);
    this.owner.toast(error ?? tr("这一杆没打出去"));
  }

  private applyState(state: BilliardsState): void {
    // 动作的 200 回包与在路上的轮询会一前一后到：迟到的旧快照不能覆盖新快照，
    // 否则下一杆带着旧 rev 出去，被服务端 409 拒掉。
    const current = this.state;
    if (current?.tableId === state.tableId && state.rev < current.rev) return;
    const first = current === null;
    this.state = state;
    this.snap = state.snapshot;
    const snap = state.snapshot;
    // 瞄准角是本地输入：300ms 轮询里的旧 aim 不能把鼠标刚指好的角度顶回去，
    // 否则松手那一杆会按服务端的默认角（π）打出去。只在第一次拿快照时接一下。
    if (first && snap.phase === "aim") this.aim.angle = snap.aim.angle;
    this.clockBase = snap.clock;
    this.clockAt = performance.now();
    // 轮询依旧是权威；帧流只在「这一桌正在滚」时接上。
    this.live.watch(state.tableId, this.active && snap.phase === "rolling");
    if (this.active) this.startPolling();
    this.clearGhost();
    this.sound.observe(state);
    this.render();
  }

  private render(): void {
    const on = Boolean(this.state && this.snap);
    this.hall.hidden = on;
    this.board.hidden = !on;
    if (!on) {
      this.closeInvite();
      this.scores.refresh();
      this.canvas.setSnapshot(null, null);
      this.canvas.setCallable(false, null);
      return;
    }
    const state = this.state!;
    const snap = this.snap!;
    this.meta.textContent = tr("桌号 {p1} · 第 {p2} 局 · 第 {p3} 杆", {
      p1: state.tableId,
      p2: snap.rack,
      p3: snap.shot,
    });
    this.renderSeats(state, snap);
    this.renderOnline(state);
    this.resultEl.textContent = this.resultText(state, snap);
    this.inviteBtn.hidden = state.ai || state.role !== "host" || Boolean(state.result);
    this.resetBtn.hidden = state.role !== "host";
    this.nextBtn.hidden = state.role !== "host";
    this.elevation.value = String(this.aim.elevation);
    this.canvas.setSnapshot(snap, snap.phase === "aim" && this.myTurn() ? this.aim : null);
    this.canvas.setCallable(snap.phase === "aim" && Boolean(snap.seats[snap.turn]?.onEight), snap.calledPocket);
    this.renderOverlay(state, snap);
    this.paintClock();
    this.scheduleResize();
  }

  private renderSeats(state: BilliardsState, snap: BilliardsSnapshot): void {
    for (const seat of SEATS) {
      const chip = this.seatEls[seat];
      if (!chip) continue;
      const view = snap.seats[seat];
      chip.replaceChildren(
        h("span", "bl-seat-name", state.ai && seat === BILLIARDS_AI_SEAT ? tr("电脑") : seatName(seat)),
        h("span", "bl-seat-group", view.onEight ? tr("8 号") : groupName(view.group)),
        h("span", "bl-seat-left", view.group ? tr("剩 {p1}", { p1: view.remaining }) : tr("未定组")),
        h("span", "bl-seat-score", String(view.score)),
      );
      chip.classList.toggle("is-turn", snap.turn === seat && snap.phase !== "over");
      chip.dataset.onEight = view.onEight ? "1" : "0";
    }
  }

  /** 联机那行：`座位 1/2 · 甲 · 乙`，走人的标「已离开」、45 秒没动静的标「离线」。练习桌也照写 1/1，别让这行忽隐忽现。 */
  private renderOnline(state: BilliardsState): void {
    const who = state.seats
      .map((seat) => {
        if (seat.left) return tr("{p1}（已离开）", { p1: seat.nickname });
        if (seat.online === false) return tr("{p1}（离线）", { p1: seat.nickname });
        return seat.nickname;
      })
      .join(" · ");
    this.seatsEl.textContent = tr("座位 {p1}/{p2} · {p3}", {
      p1: state.seat + 1,
      p2: state.seats.length,
      p3: who,
    });
  }

  /** 上一杆打了什么（规则那套文案）；还没有结果时给空串。 */
  private shotText(snap: BilliardsSnapshot): string {
    const result = snap.result;
    if (!result) return "";
    const parts: string[] = [];
    if (result.potted.length) parts.push(tr("打进 {p1} 号球", { p1: result.potted.join(" / ") }));
    if (result.foul) {
      parts.push(tr("犯规：{p1}", { p1: FOUL_TEXT[result.foul]() }));
      parts.push(tr("{p1} 拿自由球", { p1: seatName(snap.turn) }));
    }
    if (!parts.length) parts.push(tr("本杆没进球"));
    return parts.join(" · ");
  }

  /** 台面下面那一行：这一局判了 / 该摆球、该指袋 / 球在滚 / 上一杆的结果 + 轮到谁。 */
  private resultText(state: BilliardsState, snap: BilliardsSnapshot): string {
    // 对手走人：端口已经把这一局判给留下的人，但快照 phase 还停在 aim（浮层不弹），只在这一行说。
    const final = state.result;
    if (final) {
      const winner = state.seats.find((seat) => seat.seat === final.winner)?.nickname ?? seatName(final.winner);
      return tr("{p1} 赢了这一局（对手离开）", { p1: winner });
    }
    if (snap.phase === "over") return "";
    if (snap.phase === "rolling") return tr("球还在滚…");
    // 45 秒没人动、又轮到这一座：房主替它打（球钟先到时按球钟，不进这条）。
    const take = this.takeoverText(state);
    if (take) return take;
    // 人机桌上轮到电脑：摆球 / 指袋都由它自己做，别叫人去点（页面在它出手前只报这一句）。
    const aiTurn = state.ai && state.seats.length > 1 && state.turn !== state.seat;
    const hint = aiTurn ? null : this.hintText(snap);
    if (hint) return hint;
    const shot = this.shotText(snap);
    // 练习桌只有自己：只报这一杆打了什么。
    if (state.seats.length < 2) return shot || tr("瞄准后按住台面往后拖，松手出杆");
    const turn = this.turnText(state, aiTurn);
    return shot ? `${shot} · ${turn}` : turn;
  }

  /** 托管那一行：45 秒没人动的座位由房主替它打；没托管返回 null。 */
  private takeoverText(state: BilliardsState): string | null {
    const take = state.hostTakeover;
    if (take === null || take === undefined) return null;
    const who = state.seats.find((seat) => seat.seat === take)?.nickname ?? seatName(take);
    return tr("{p1} 离线，房主托管这一杆", { p1: who });
  }

  private hintText(snap: BilliardsSnapshot): string | null {
    if (snap.blocked === "place-cue") return tr("犯规了：把白球摆到台面上再打");
    if (snap.blocked === "call-pocket") return tr("8 号要先指袋：点一个袋口再打");
    return null;
  }

  private turnText(state: BilliardsState, aiTurn: boolean): string {
    if (aiTurn) return tr("电脑在想这一杆…");
    if (state.turn === state.seat) return tr("该你出杆：瞄准后按住台面往后拖，松手出杆");
    return tr("等 {p1} 出杆", {
      p1: state.seats.find((seat) => seat.seat === state.turn)?.nickname ?? seatName(state.turn),
    });
  }

  private renderOverlay(state: BilliardsState, snap: BilliardsSnapshot): void {
    const winner = snap.phase === "over" ? snap.winner : null;
    this.overlay.hidden = winner === null;
    if (winner === null) return;
    this.overTitle.textContent = snap.matchOver ? tr("整场结束") : tr("本局结束");
    this.overWinner.textContent = tr("{p1} 胜", {
      p1: state.ai && winner === BILLIARDS_AI_SEAT ? tr("电脑") : seatName(winner),
    });
    this.overWhy.textContent = snap.reason ? BILLIARDS_REASON_TEXT[snap.reason]() : "";
    this.overScore.textContent = tr("比分 {p1} : {p2} · 第 {p3} 局", {
      p1: snap.seats[0].score,
      p2: snap.seats[1].score,
      p3: snap.rack,
    });
    this.nextBtn.textContent = snap.matchOver ? tr("再来一场") : tr("再来一局");
  }

  private paintAim(): void {
    this.canvas.setSnapshot(this.snap, this.snap?.phase === "aim" ? this.aim : null);
    this.canvas.setPull(this.dragging ? this.aim.power : 0);
    this.paintPower();
  }

  private paintPower(): void {
    if (this.powerFill) this.powerFill.style.width = `${Math.round(this.aim.power * 100)}%`;
  }

  private paintClock(): void {
    const snap = this.snap;
    if (!snap || snap.phase === "over") {
      this.clockEl.textContent = "";
      return;
    }
    const paused = snap.phase === "rolling";
    const left = paused ? this.clockBase : Math.max(0, this.clockBase - (performance.now() - this.clockAt) / 1000);
    const whole = Math.ceil(left);
    this.clockEl.textContent = `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
  }

  private paintSpin(): void {
    paintBilliardsSpin(this.spin, this.aim);
  }

  private async api(method: "GET" | "POST", path: string, body?: unknown): Promise<ApiReply> {
    try {
      const res = await fetch(`/api/peer/billiards${path}`, {
        method,
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data: unknown = await res.json().catch(() => null);
      return { status: res.status, data };
    } catch {
      return { status: 0, data: null };
    }
  }
}
