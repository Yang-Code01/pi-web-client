import { tr } from "../i18n/index.ts";
import { BilliardsCanvas, type BilliardsView } from "./billiards-canvas.ts";
import type { BilliardsAim, BilliardsSnapshot, BilliardsState } from "./billiards-types.ts";

/**
 * 游戏中心里「中八」这一页（#940）：本机练习台。
 *
 * 只跟本机桥的 `/api/peer/billiards/*` 说话；物理在 `peer/src/game/billiards/table.ts`，
 * 页面这边只保留瞄准、拖杆力度与画布视角（击球那一刻把整套参数发过去）。
 */

export interface BilliardsPanelHost {
  toast(msg: string): void;
}

interface ApiReply {
  status: number;
  data: unknown;
}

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

export class BilliardsPanel {
  private readonly el: HTMLElement;
  private readonly hall: HTMLElement;
  private readonly board: HTMLElement;
  private stage!: HTMLElement;
  private readonly canvas = new BilliardsCanvas();
  private readonly spin = h("canvas", "bl-spin-canvas");
  private readonly meta = h("div", "bl-meta");
  private readonly resultEl = h("div", "bl-result");
  private readonly clockEl = h("span", "bl-clock", "00:00");
  private readonly seatsEl = h("span", "bl-seats");
  private readonly viewBtn = h("button", "btn", tr("俯视"));
  private readonly resetBtn = h("button", "btn", tr("重摆"));
  private readonly leaveBtn = h("button", "btn", tr("离开"));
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
  private shotAt = 0;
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
    else if (this.state?.snapshot.phase === "rolling") this.startPolling();
  }

  mount(host: HTMLElement): void {
    if (this.el.parentElement === host) return;
    host.replaceChildren(this.el);
    this.observeStage();
    this.scheduleResize();
  }

  private buildHall(): void {
    const title = h("div", "bl-hall-title", tr("中八练习台"));
    const text = h("p", "bl-hall-text", tr("开一张本机练习桌，自己打两杆。"));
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
    tools.append(this.seatsEl, this.clockEl, this.viewBtn, this.resetBtn, this.leaveBtn);
    top.append(title, tools);

    this.stage = h("div", "bl-stage");
    this.stage.append(this.canvas.canvas);
    this.stage.addEventListener("pointermove", (e) => this.pointerMove(e));
    this.stage.addEventListener("pointerdown", (e) => this.pointerDown(e));
    this.stage.addEventListener("pointerup", (e) => this.pointerUp(e));
    this.stage.addEventListener("pointercancel", () => this.cancelDrag());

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

    this.board.append(top, this.stage, controls, this.resultEl);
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
      this.render();
      return;
    }
    const state = stateOf(reply.data);
    if (reply.status === 200 && state) this.applyState(state);
  }

  private startPolling(): void {
    if (this.pollTimer !== null || !this.active) return;
    this.pollTimer = window.setInterval(() => {
      const snap = this.state?.snapshot;
      if (snap?.phase !== "rolling") {
        this.stopPolling();
        return;
      }
      void this.refresh();
    }, 50);
    this.clockTimer ??= window.setInterval(() => this.paintClock(), 200);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.clockTimer !== null) window.clearInterval(this.clockTimer);
    this.clockTimer = null;
  }

  private stopTimers(): void {
    this.stopPolling();
  }

  private pointerMove(event: PointerEvent): void {
    const snap = this.snap;
    if (snap?.phase !== "aim") return;
    const rect = this.canvas.canvas.getBoundingClientRect();
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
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
    if (this.snap?.phase !== "aim") return;
    event.preventDefault();
    this.canvas.canvas.setPointerCapture(event.pointerId);
    const rect = this.canvas.canvas.getBoundingClientRect();
    this.dragging = true;
    this.dragAt = { x: event.clientX - rect.left, y: event.clientY - rect.top };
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
    this.busy = true;
    const reply = await this.api("POST", "/act", {
      act: { kind: "shoot", aim: { ...this.aim } },
      rev: this.state.rev,
    });
    this.busy = false;
    this.acceptAct(reply);
  }

  private async reset(): Promise<void> {
    if (!this.state || this.busy) return;
    this.busy = true;
    const reply = await this.api("POST", "/act", { act: { kind: "reset" }, rev: this.state.rev });
    this.busy = false;
    this.stopPolling();
    this.acceptAct(reply);
  }

  private async leave(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    await this.api("POST", "/leave");
    this.busy = false;
    this.stopPolling();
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
    if (state.snapshot.phase === "aim") this.aim.angle = state.snapshot.aim.angle;
    if (state.snapshot.phase === "rolling") {
      if (!this.shotAt) this.shotAt = Date.now();
      this.startPolling();
    } else {
      this.shotAt = 0;
      this.stopPolling();
    }
    this.render();
  }

  private render(): void {
    const on = Boolean(this.state);
    this.hall.hidden = on;
    this.board.hidden = !on;
    if (!on) {
      this.canvas.setSnapshot(null, null);
      return;
    }
    const state = this.state!;
    const snap = state.snapshot;
    this.meta.textContent = tr("桌号 {p1} · 第 {p2} 杆", { p1: state.tableId, p2: snap.shot });
    this.seatsEl.textContent = tr("座位 {p1}/1 · 房主", { p1: state.seat + 1 });
    this.resultEl.textContent = snap.result?.message ?? tr("瞄准后按住台面往后拖，松手出杆");
    this.elevation.value = String(this.aim.elevation);
    this.canvas.setSnapshot(snap, snap.phase === "aim" ? this.aim : null);
    this.paintClock();
    this.scheduleResize();
  }

  private paintAim(): void {
    this.canvas.setSnapshot(this.snap, this.snap?.phase === "aim" ? this.aim : null);
  }

  private paintClock(): void {
    if (!this.shotAt || this.snap?.phase !== "rolling") {
      this.clockEl.textContent = "00:00";
      return;
    }
    const seconds = Math.max(0, Math.floor((Date.now() - this.shotAt) / 1000));
    this.clockEl.textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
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
