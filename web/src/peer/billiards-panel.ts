import { tr } from "../i18n/index.ts";
import { billiardsCueSpotAllowed } from "../../../peer/src/game/billiards/table.ts";
import { BilliardsCanvas, type BilliardsView } from "./billiards-canvas.ts";
import type {
  BilliardsAim,
  BilliardsBlock,
  BilliardsEndReason,
  BilliardsFoul,
  BilliardsGroup,
  BilliardsSnapshot,
  BilliardsState,
} from "./billiards-types.ts";

/**
 * 游戏中心里「中八」这一页（#940 / #941）：本机练习台，两个座位轮流打。
 *
 * 只跟本机桥的 `/api/peer/billiards/*` 说话；物理与规则在 `peer/src/game/billiards/`，
 * 页面这边只保留瞄准、拖杆力度、自由球摆位、8 号指袋，以及把服务端的判定码翻成中文。
 */

export interface BilliardsPanelHost {
  toast(msg: string): void;
}

interface ApiReply {
  status: number;
  data: unknown;
}

const SEATS = [0, 1] as const;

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
  return row as unknown as BilliardsState;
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

const REASON_TEXT: Record<BilliardsEndReason, () => string> = {
  "eight-break": () => tr("开球就打进 8 号"),
  "eight-break-cue": () => tr("开球打进 8 号，白球也落袋"),
  "eight-called": () => tr("8 号进了指下的袋口"),
  "eight-early": () => tr("8 号提前落袋"),
  "eight-no-call": () => tr("8 号没有指袋"),
  "eight-wrong-pocket": () => tr("8 号进了非指袋"),
  "eight-cue-same": () => tr("8 号与白球同落"),
  "eight-with-foul": () => tr("犯规同时打进 8 号"),
  "eight-off-table": () => tr("8 号出台"),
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
  private readonly spin = h("canvas", "bl-spin-canvas");
  private readonly meta = h("div", "bl-meta");
  private readonly resultEl = h("div", "bl-result");
  private readonly clockEl = h("span", "bl-clock", "01:00");
  private readonly seatsRow = h("div", "bl-seats-row");
  private readonly seatEls: HTMLElement[] = [];
  private readonly overlay = h("div", "bl-over");
  private readonly overTitle = h("div", "bl-over-title");
  private readonly overWinner = h("div", "bl-over-winner");
  private readonly overWhy = h("div", "bl-over-why");
  private readonly overScore = h("div", "bl-over-score");
  private readonly nextBtn = h("button", "btn pri", tr("再来一局"));
  private readonly viewBtn = h("button", "btn", tr("俯视"));
  private readonly resetBtn = h("button", "btn", tr("重摆"));
  private readonly leaveBtn = h("button", "btn", tr("离开球桌"));
  private readonly openBtn = h("button", "btn pri", tr("开始练习"));
  private readonly elevation = h("input", "bl-range");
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
    if (this.active === on) return;
    this.active = on;
    if (!on) this.stopTimers();
    else if (this.state) this.startTimers();
  }

  mount(host: HTMLElement): void {
    if (this.el.parentElement === host) return;
    host.replaceChildren(this.el);
    this.observeStage();
    this.scheduleResize();
  }

  private buildHall(): void {
    const title = h("div", "bl-hall-title", tr("中八练习台"));
    const text = h("p", "bl-hall-text", tr("开一张本机练习桌，两个座位轮流打，够抢 2 局。"));
    this.openBtn.type = "button";
    this.openBtn.addEventListener("click", () => void this.open());
    this.hall.append(title, text, this.openBtn);
  }

  private buildBoard(): void {
    const top = h("div", "bl-top");
    const title = h("div", "bl-title");
    title.append(h("span", "", tr("中八 · 练习台")), this.meta);
    const tools = h("div", "bl-tools");
    this.viewBtn.type = "button";
    this.viewBtn.addEventListener("click", () => this.toggleView());
    this.resetBtn.type = "button";
    this.resetBtn.addEventListener("click", () => void this.reset());
    this.leaveBtn.type = "button";
    this.leaveBtn.addEventListener("click", () => void this.leave());
    tools.append(this.clockEl, this.viewBtn, this.resetBtn, this.leaveBtn);
    top.append(title, tools);

    for (const seat of SEATS) {
      const chip = h("div", "bl-seat");
      chip.dataset.seat = String(seat);
      this.seatEls.push(chip);
    }
    this.seatsRow.append(...this.seatEls);

    this.stage = h("div", "bl-stage");
    this.stage.append(this.canvas.canvas);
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
    const power = h("div", "bl-power", tr("按住球桌往后拖再松手出杆"));
    controls.append(spinBox, elevBox, power);

    this.board.append(top, this.seatsRow, this.stage, controls, this.resultEl);
  }

  private observeStage(): void {
    if (!this.stage || this.resizeObserver) return;
    this.resizeObserver = new ResizeObserver(() => this.scheduleResize());
    this.resizeObserver.observe(this.stage);
  }

  private scheduleResize(): void {
    requestAnimationFrame(() => {
      if (this.stage.clientWidth < 8 || this.stage.clientHeight < 8) return;
      this.canvas.resize(this.stage.clientWidth, this.stage.clientHeight, window.devicePixelRatio || 1);
    });
  }

  private toggleView(): void {
    this.view = this.view === "side" ? "top" : "side";
    this.viewBtn.textContent = this.view === "side" ? tr("俯视") : tr("侧视");
    this.canvas.setView(this.view);
  }

  private async open(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.openBtn.disabled = true;
    this.openBtn.textContent = tr("开台中…");
    const reply = await this.api("POST", "/open");
    this.busy = false;
    this.openBtn.disabled = false;
    this.openBtn.textContent = tr("开始练习");
    const state = stateOf(reply.data);
    if (reply.status === 200 && state) {
      this.applyState(state);
      return;
    }
    this.owner.toast(tr("开台失败，稍后再试"));
  }

  private async refresh(): Promise<void> {
    if (!this.state || this.busy) return;
    const reply = await this.api("GET", "/state");
    if (reply.status === 404) {
      this.state = null;
      this.snap = null;
      this.stopTimers();
      this.render();
      return;
    }
    const state = stateOf(reply.data);
    if (reply.status === 200 && state) this.applyState(state);
  }

  private startTimers(): void {
    this.pollTimer ??= window.setInterval(() => {
      if (!this.active) return;
      void this.refresh();
    }, 300);
    this.clockTimer ??= window.setInterval(() => this.paintClock(), 200);
  }

  private stopTimers(): void {
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.clockTimer !== null) window.clearInterval(this.clockTimer);
    this.clockTimer = null;
  }

  private pointerMove(event: PointerEvent): void {
    const snap = this.snap;
    if (!snap) return;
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
  }

  private pointerDown(event: PointerEvent): void {
    const snap = this.snap;
    if (!snap) return;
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
    if (moved < 6) return;
    void this.shoot();
  }

  private cancelDrag(): void {
    this.dragging = false;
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
    if (this.snap?.phase !== "aim") return;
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
    if (this.snap.blocked) {
      this.owner.toast(BLOCK_TEXT[this.snap.blocked]());
      return;
    }
    this.busy = true;
    const reply = await this.api("POST", "/act", {
      act: { kind: "shoot", aim: { ...this.aim } },
      rev: this.state.rev,
    });
    this.busy = false;
    this.acceptAct(reply);
  }

  private async nextRack(): Promise<void> {
    if (!this.state || this.busy) return;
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
    if (!this.state || this.busy) return;
    this.busy = true;
    const reply = await this.api("POST", "/act", { act: { kind: "reset" }, rev: this.state.rev });
    this.busy = false;
    this.acceptAct(reply);
  }

  private async leave(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    await this.api("POST", "/leave");
    this.busy = false;
    this.stopTimers();
    this.state = null;
    this.snap = null;
    this.render();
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
    const error = reply.data && typeof reply.data === "object" ? (reply.data as { error?: unknown }).error : undefined;
    this.owner.toast(typeof error === "string" ? error : tr("这一杆没打出去"));
  }

  private applyState(state: BilliardsState): void {
    this.state = state;
    this.snap = state.snapshot;
    const snap = state.snapshot;
    if (snap.phase === "aim") this.aim.angle = snap.aim.angle;
    this.clockBase = snap.clock;
    this.clockAt = performance.now();
    if (this.active) this.startTimers();
    this.clearGhost();
    this.render();
  }

  private render(): void {
    const on = Boolean(this.state && this.snap);
    this.hall.hidden = on;
    this.board.hidden = !on;
    if (!on) {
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
    this.renderSeats(snap);
    this.resultEl.textContent = this.resultText(snap);
    this.elevation.value = String(this.aim.elevation);
    this.canvas.setSnapshot(snap, snap.phase === "aim" ? this.aim : null);
    this.canvas.setCallable(snap.phase === "aim" && Boolean(snap.seats[snap.turn]?.onEight), snap.calledPocket);
    this.renderOverlay(snap);
    this.paintClock();
    this.scheduleResize();
  }

  private renderSeats(snap: BilliardsSnapshot): void {
    for (const seat of SEATS) {
      const chip = this.seatEls[seat];
      if (!chip) continue;
      const view = snap.seats[seat];
      chip.replaceChildren(
        h("span", "bl-seat-name", seatName(seat)),
        h("span", "bl-seat-group", view.onEight ? tr("8 号") : groupName(view.group)),
        h("span", "bl-seat-left", view.group ? tr("剩 {p1}", { p1: view.remaining }) : tr("未定组")),
        h("span", "bl-seat-score", String(view.score)),
      );
      chip.classList.toggle("is-turn", snap.turn === seat && snap.phase !== "over");
      chip.dataset.onEight = view.onEight ? "1" : "0";
    }
  }

  private resultText(snap: BilliardsSnapshot): string {
    if (snap.phase === "over") return "";
    if (snap.blocked === "place-cue") return tr("犯规了：把白球摆到台面上再打");
    if (snap.blocked === "call-pocket") return tr("8 号要先指袋：点一个袋口再打");
    const result = snap.result;
    if (!result) return tr("瞄准后按住台面往后拖，松手出杆");
    const parts: string[] = [];
    if (result.potted.length) parts.push(tr("打进 {p1} 号球", { p1: result.potted.join(" / ") }));
    if (result.foul) {
      parts.push(tr("犯规：{p1}", { p1: FOUL_TEXT[result.foul]() }));
      parts.push(tr("{p1} 拿自由球", { p1: seatName(snap.turn) }));
    }
    if (!parts.length) parts.push(tr("本杆没进球"));
    return parts.join(" · ");
  }

  private renderOverlay(snap: BilliardsSnapshot): void {
    const winner = snap.phase === "over" ? snap.winner : null;
    this.overlay.hidden = winner === null;
    if (winner === null) return;
    this.overTitle.textContent = snap.matchOver ? tr("整场结束") : tr("本局结束");
    this.overWinner.textContent = tr("{p1} 胜", { p1: seatName(winner) });
    this.overWhy.textContent = snap.reason ? REASON_TEXT[snap.reason]() : "";
    this.overScore.textContent = tr("比分 {p1} : {p2} · 第 {p3} 局", {
      p1: snap.seats[0].score,
      p2: snap.seats[1].score,
      p3: snap.rack,
    });
    this.nextBtn.textContent = snap.matchOver ? tr("再来一场") : tr("再来一局");
  }

  private paintAim(): void {
    this.canvas.setSnapshot(this.snap, this.snap?.phase === "aim" ? this.aim : null);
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
    const ctx = this.spin.getContext("2d");
    if (!ctx) return;
    const size = 72;
    const dpr = window.devicePixelRatio || 1;
    this.spin.width = size * dpr;
    this.spin.height = size * dpr;
    this.spin.style.width = `${size}px`;
    this.spin.style.height = `${size}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 4, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(246,243,234,.92)";
    ctx.fill();
    ctx.strokeStyle = "rgba(20,24,28,.35)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(size / 2, 7);
    ctx.lineTo(size / 2, size - 7);
    ctx.moveTo(7, size / 2);
    ctx.lineTo(size - 7, size / 2);
    ctx.strokeStyle = "rgba(20,24,28,.15)";
    ctx.stroke();
    const x = size / 2 + this.aim.spinX * (size / 2 - 10);
    const y = size / 2 - this.aim.spinY * (size / 2 - 10);
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#c8453c";
    ctx.fill();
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
