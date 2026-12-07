import { tr } from "../i18n/index.ts";
import { BilliardsCanvas, type BilliardsView } from "./billiards-canvas.ts";
import type { BilliardsAim, BilliardsSnapshot, BilliardsState } from "./billiards-types.ts";
import type { GameInvite } from "./game-panel.ts";

/**
 * 游戏中心里「中八」这一页（#940 练习台 + #942 好友对局）。
 *
 * 只跟本机桥的 `/api/peer/billiards/*` 说话；物理与胜负在 `peer/src/game/billiards/`，
 * 页面这边只保留瞄准、拖杆力度与画布视角（击球那一刻把整套参数发过去）。
 * 对局里双方 500ms 拉一次快照（球会跳帧，60Hz 留给 #943），自己和对方的杆都从快照回来。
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

/** 每次拉快照的间隔：两个人各 500ms 轮询，先保证「看到的是同一张桌」再看流畅度（#943）。 */
const POLL_MS = 500;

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
    state.seats = [{ seat: state.seat, nodeId: "", nickname: "", host: state.role === "host", left: false }];
  }
  if (typeof state.turn !== "number") state.turn = state.seat;
  if (state.result === undefined) state.result = null;
  return state;
}

function errorOf(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const error = (data as { error?: unknown }).error;
  return typeof error === "string" && error ? error : null;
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
  private readonly viewBtn = h("button", "btn bl-view", tr("俯视"));
  private readonly inviteBtn = h("button", "btn", tr("邀请好友"));
  private readonly resetBtn = h("button", "btn", tr("重摆"));
  private readonly leaveBtn = h("button", "btn", tr("离开球桌"));
  private readonly openBtn = h("button", "btn pri", tr("开一张桌"));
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
    if (this.active === on) return;
    this.active = on;
    if (!on) this.stopPolling();
    else if (this.state) this.startPolling();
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
    this.openBtn.type = "button";
    this.openBtn.addEventListener("click", () => void this.open());
    this.hall.append(title, text, this.openBtn);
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
    this.resetBtn.type = "button";
    this.resetBtn.addEventListener("click", () => void this.reset());
    this.leaveBtn.type = "button";
    this.leaveBtn.addEventListener("click", () => void this.leave());
    tools.append(this.seatsEl, this.clockEl, this.inviteBtn, this.viewBtn, this.resetBtn, this.leaveBtn);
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
      this.stopPolling();
      this.render();
      if (gone) this.owner.toast(gone);
      return;
    }
    const state = stateOf(reply.data);
    if (reply.status === 200 && state) this.applyState(state);
  }

  private startPolling(): void {
    if (this.pollTimer !== null || !this.active || !this.state) return;
    // 对局里对手随时可能加进来 / 出杆：不管球在不在滚都要拉快照，不然看不到他那一下。
    this.pollTimer = window.setInterval(() => void this.refresh(), POLL_MS);
    this.clockTimer ??= window.setInterval(() => this.paintClock(), 200);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.clockTimer !== null) window.clearInterval(this.clockTimer);
    this.clockTimer = null;
  }

  private pointerMove(event: PointerEvent): void {
    const snap = this.snap;
    if (snap?.phase !== "aim" || !this.myTurn()) return;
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
    if (this.snap?.phase !== "aim" || !this.myTurn()) return;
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
    if (!this.state || this.busy || this.snap?.phase !== "aim" || !this.myTurn()) return;
    this.busy = true;
    const reply = await this.api("POST", "/act", {
      act: { kind: "shoot", aim: { ...this.aim } },
      rev: this.state.rev,
    });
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

  /** 聊天流里的中八邀请卡：旧版客户端看到的仍是同一条 text。 */
  inviteCard(invite: GameInvite, fromName: string, mine: boolean): HTMLElement {
    const card = h("div", "ddz-invite");
    const head = h("div", "ddz-invite-h");
    head.append(h("span", "ddz-invite-ico", "🎱"), h("strong", "", tr("中八邀请")));
    card.append(head);
    card.append(
      h("div", "ddz-invite-t", mine ? tr("你邀请大家来打中八") : tr("{p1} 邀请你来打中八", { p1: fromName })),
    );
    card.append(h("div", "ddz-invite-m", tr("桌号 {p1}", { p1: invite.tableId })));
    const join = h("button", "btn pri", tr("加入球桌"));
    join.type = "button";
    join.addEventListener("click", () => void this.join(invite));
    card.append(join);
    return card;
  }

  private myTurn(): boolean {
    const state = this.state;
    return Boolean(state && !state.result && state.turn === state.seat);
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
      this.stopPolling();
      this.render();
      if (gone) this.owner.toast(gone);
      return;
    }
    const error = errorOf(reply.data);
    this.owner.toast(error ?? tr("这一杆没打出去"));
  }

  private applyState(state: BilliardsState): void {
    this.state = state;
    this.snap = state.snapshot;
    if (state.snapshot.phase === "aim") this.aim.angle = state.snapshot.aim.angle;
    if (state.snapshot.phase === "rolling") {
      if (!this.shotAt) this.shotAt = Date.now();
    } else {
      this.shotAt = 0;
    }
    this.startPolling();
    this.render();
  }

  private render(): void {
    const on = Boolean(this.state);
    this.hall.hidden = on;
    this.board.hidden = !on;
    if (!on) {
      this.closeInvite();
      this.canvas.setSnapshot(null, null);
      return;
    }
    const state = this.state!;
    const snap = state.snapshot;
    this.meta.textContent = tr("桌号 {p1} · 第 {p2} 杆", { p1: state.tableId, p2: snap.shot });
    const who = state.seats
      .map((seat) => (seat.left ? tr("{p1}（已离开）", { p1: seat.nickname }) : seat.nickname))
      .join(" · ");
    this.seatsEl.textContent = tr("座位 {p1}/{p2} · {p3}", {
      p1: state.seat + 1,
      p2: state.seats.length,
      p3: who,
    });
    this.resultEl.textContent = this.statusText(state);
    this.inviteBtn.hidden = state.role !== "host" || Boolean(state.result);
    this.resetBtn.hidden = state.role !== "host";
    this.elevation.value = String(this.aim.elevation);
    this.canvas.setSnapshot(snap, snap.phase === "aim" && this.myTurn() ? this.aim : null);
    this.paintClock();
    this.scheduleResize();
  }

  /** 台面下面那一行：出杆结果 → 这一局的结果 → 轮到谁（练习桌就一直是自己）。 */
  private statusText(state: BilliardsState): string {
    if (state.result) {
      const winner = state.seats.find((seat) => seat.seat === state.result?.winner)?.nickname ?? "";
      return tr("{p1} 赢了这一局（对手离开）", { p1: winner });
    }
    if (state.snapshot.phase === "rolling") return state.snapshot.result?.message ?? tr("球还在滚…");
    if (state.seats.length < 2) return tr("瞄准后按住台面往后拖，松手出杆");
    if (state.turn === state.seat) return tr("该你出杆：瞄准后按住台面往后拖，松手出杆");
    const next = state.seats.find((seat) => seat.seat === state.turn)?.nickname ?? "";
    return tr("等 {p1} 出杆", { p1: next });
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
