/**
 * 游戏中心里「中八」这一页（#949 / #950）：本机一桌。
 *
 * 只跟本机桥的 `/api/peer/pool/*` 说话。物理在 `peer/src/game/pool/physics.ts`：
 * 出杆那一刻权威已经算到底，页面拿 `ShotRecord` 用同一份代码重算并录帧（`pool-playback.ts`），
 * 按真实时间播一遍，播完对齐权威快照。瞄准线只画到第一接触点（`aimGuide`）。
 *
 * 规则判定全在权威端（`rules.ts` / `table.ts`），页面只读快照：`groupsOpen` / `groups` /
 * `freeBall` / `score` / `result` / `potted` / `last` 决定顶栏、提示条与结算层画什么。
 * 页面只判「能不能出杆 / 能不能摆白球」这类纯输入约束（`canAct` / `canPlace`）。
 */

import { CUE_ID, PHYS, aimGuide, isLegalCueSpot, isLegalFreeSpot } from "../../../../peer/src/game/pool/physics.ts";
import type { AimGuide, PoolBall, ShotFrame } from "../../../../peer/src/game/pool/physics.ts";
import { tr } from "../../i18n/index.ts";
import { Sfx } from "../game-sfx.ts";
import { ic } from "../icons.ts";
import { chargePower, snapTip } from "./pool-geom.ts";
import type { Point } from "./pool-geom.ts";
import { groupText, reasonText, shotNotice } from "./pool-hud.ts";
import {
  DRIFT_TOLERANCE_MM,
  FRAME_MS,
  alignToAuthority,
  durationMs,
  eventsBefore,
  playbackKey,
  progressOf,
  replayShot,
} from "./pool-playback.ts";
import type { Playback } from "./pool-playback.ts";
import { cueSound, foulSound, hitSound, pocketSound, railSound, roundSound } from "./pool-sfx.ts";
import { PHRASES, isPoolScoreBook, isPoolStateView } from "./pool-types.ts";
import type { PoolAction, PoolScoreBook, PoolSeat, PoolSnapshot, PoolStateView } from "./pool-types.ts";
import { PoolCanvas, ballChip } from "./pool-view.ts";

export interface PoolPanelHost {
  toast(msg: string): void;
  /** 邀请卡能发给谁：通讯录里的在线人（#951）。 */
  contacts(): { nodeId: string; nickname: string; online: boolean }[];
  /** 邀请卡也能发到群里。 */
  groups(): { id: string; name: string }[];
}

/** 轮询间隔：既是心跳（`OFFLINE_MS` 靠它续），也是拿别人动作的通道。 */
const POLL_MS = 500;
/** 倒计时每秒刷一次就够。 */
const CLOCK_MS = 1000;
/** 按下后移动不超过这么多像素算「点了一下」，不出杆（避免误触）。 */
const TAP_SLOP = 6;
/** 拖白球时，鼠标离母球多近算「抓着母球」（台面毫米）。 */
const GRAB_RADIUS = PHYS.BALL_R * 1.8;
/** 击球点圆盘的边长（px）。 */
const SPIN_SIZE = 72;
/** 勾选邀请对象的弹层里，最多列出多少行（再多就不是「选个人」了）。 */
const INVITE_MAX = 40;
/** 对方发来的快捷短语在提示条里停多久（#952）。 */
const SAID_MS = 3000;

interface ApiReply {
  status: number;
  data: unknown;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

function clockText(ms: number): string {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

export class PoolPanel {
  private readonly el: HTMLElement;
  private readonly hall: HTMLElement;
  private readonly board: HTMLElement;
  private stage!: HTMLElement;
  private readonly canvas = new PoolCanvas();
  private readonly spin = h("canvas", "pool-spin-canvas");
  private readonly meta = h("div", "pool-meta");
  private readonly playersEl = h("div", "pool-players");
  private readonly scoreEl = h("div", "pool-score");
  private readonly clockEl = h("span", "pool-clock", "02:00");
  private readonly pottedEl = h("div", "pool-potted");
  private readonly noticeEl = h("div", "pool-notice");
  private readonly resultEl = h("div", "pool-result");
  private readonly resultText = h("div", "pool-result-text");
  private readonly resultScore = h("div", "pool-result-score");
  private readonly resultHint = h("div", "pool-result-hint");
  private readonly rematchBtn = h("button", "btn pri", tr("再来一局"));
  private readonly forfeitBtn = h("button", "btn", tr("认输"));
  private readonly saidEl = h("div", "pool-said");
  private readonly phraseBar = h("div", "pool-phrases");
  private readonly bookLine = h("div", "pool-hall-book");
  private readonly hintEl = h("div", "pool-hint");
  private readonly powerBar = h("div", "pool-power-fill");
  private readonly powerText = h("span", "pool-power-text");
  private readonly touchEl = h("div", "pool-touch", tr("请用电脑：这一版只支持鼠标瞄准"));
  private readonly openBtn = h("button", "btn pri", tr("开一桌"));
  private readonly readyBtn = h("button", "btn pri", tr("准备"));
  private readonly inviteBtn = h("button", "btn", tr("邀请好友"));
  private readonly leaveBtn = h("button", "btn", tr("离开球桌"));
  private readonly inviteBox = h("div", "pool-invite-box");
  private readonly inviteList = h("div", "pool-invite-list");
  private readonly inviteSend = h("button", "btn pri", tr("发送邀请"));
  private readonly sfxBtn = h("button", "btn pool-sfx");
  private readonly sfx = new Sfx();
  private readonly owner: PoolPanelHost;

  private state: PoolStateView | null = null;
  private snap: PoolSnapshot | null = null;
  private active = false;
  private busy = false;
  private tip = { tipX: 0, tipY: 0 };
  private aimAt: Point | null = null;
  private charging: { at: number; x: number; y: number } | null = null;
  private placing: Point | null = null;
  private playback: Playback | null = null;
  private played: string | null = null;
  /** 已经看过第几杆（#951）：轮询时带上，房主就不再重复下发同一杆。 */
  private seenShot = 0;
  private raf: number | null = null;
  private playStart = 0;
  private firedUpTo = 0;
  private pollTimer: number | null = null;
  private clockTimer: number | null = null;
  private deadlineBase = 0;
  private resizeObserver: ResizeObserver | null = null;
  /** 本机自己的战绩（#952）：进大厅时取一次，结算后重取。 */
  private book: PoolScoreBook | null = null;
  /** 已经显示过的那句快捷短语（键含时刻），不重复闪。 */
  private saidShown: string | null = null;

  constructor(host: PoolPanelHost) {
    this.owner = host;
    this.el = h("section", "pool-panel");
    this.hall = h("div", "pool-hall");
    this.board = h("div", "pool-board");
    this.board.hidden = true;
    this.buildHall();
    this.buildBoard();
    this.el.append(this.hall, this.board);
    this.paintSfx();
    this.paintBook();
  }

  setActive(on: boolean): void {
    if (this.active === on) return;
    this.active = on;
    if (on) {
      this.startPolling();
      void this.refresh();
      void this.loadBook();
    } else {
      this.stopPolling();
      this.stopPlayback();
    }
  }

  mount(host: HTMLElement): void {
    if (this.el.parentElement === host) return;
    host.replaceChildren(this.el);
    this.observeStage();
    this.scheduleResize();
    this.paintTouch();
  }

  // ---------------------------------------------------------------- 搭 DOM

  private buildHall(): void {
    this.openBtn.type = "button";
    this.openBtn.addEventListener("click", () => void this.open());
    this.hall.append(
      h("div", "pool-hall-title", tr("中八")),
      h("p", "pool-hall-text", tr("开一桌本机中八：三角摆球、瞄准蓄力、九档杆法。")),
      this.bookLine,
      this.openBtn,
    );
  }

  /** 战绩一行：总胜 / 总负 / 胜率（#952）。 */
  private paintBook(): void {
    const book = this.book;
    const total = book ? book.wins + book.losses : 0;
    this.bookLine.textContent =
      total === 0
        ? tr("战绩：还没打过")
        : tr("战绩：胜 {p1} · 负 {p2} · 胜率 {p3}", {
            p1: book?.wins ?? 0,
            p2: book?.losses ?? 0,
            p3: `${Math.round(((book?.wins ?? 0) / total) * 100)}%`,
          });
  }

  private async loadBook(): Promise<void> {
    const reply = await this.api("GET", "/scores");
    if (reply.status === 200 && isPoolScoreBook(reply.data)) this.book = reply.data;
    this.paintBook();
  }

  private buildBoard(): void {
    const top = h("div", "pool-top");
    const title = h("div", "pool-title");
    title.append(h("span", "", tr("中八")), this.meta);
    const tools = h("div", "pool-tools");
    this.readyBtn.type = "button";
    this.readyBtn.addEventListener("click", () => void this.send({ kind: "ready" }));
    this.inviteBtn.type = "button";
    this.inviteBtn.addEventListener("click", () => this.toggleInvite());
    this.leaveBtn.type = "button";
    this.leaveBtn.addEventListener("click", () => void this.leave());
    this.forfeitBtn.type = "button";
    this.forfeitBtn.addEventListener("click", () => this.confirmForfeit());
    this.sfxBtn.type = "button";
    this.sfxBtn.addEventListener("click", () => this.toggleSfx());
    tools.append(
      this.scoreEl,
      this.clockEl,
      this.sfxBtn,
      this.inviteBtn,
      this.readyBtn,
      this.forfeitBtn,
      this.leaveBtn,
    );
    top.append(title, tools);

    const info = h("div", "pool-info");
    info.append(this.playersEl, this.pottedEl, this.noticeEl, this.saidEl);
    this.buildInviteBox();
    this.buildPhrases();

    this.stage = h("div", "pool-stage");
    this.stage.append(this.canvas.el, this.resultEl);
    this.stage.addEventListener("pointermove", (e) => this.pointerMove(e));
    this.stage.addEventListener("pointerdown", (e) => this.pointerDown(e));
    this.stage.addEventListener("pointerup", (e) => this.pointerUp(e));
    this.stage.addEventListener("pointercancel", () => this.cancelInput());

    this.resultEl.append(this.resultText, this.resultScore, this.resultHint, this.rematchBtn);
    this.rematchBtn.type = "button";
    this.rematchBtn.addEventListener("click", () => void this.send({ kind: "rematch" }));
    this.resultEl.hidden = true;

    const controls = h("div", "pool-controls");
    const spinBox = h("div", "pool-spin");
    spinBox.append(this.spin, h("span", "pool-label", tr("击球点")));
    this.spin.addEventListener("pointerdown", (e) => this.spinAt(e));
    const power = h("div", "pool-power");
    const track = h("div", "pool-power-track");
    track.append(this.powerBar);
    power.append(h("span", "pool-label", tr("力度")), track, this.powerText);
    controls.append(spinBox, power, this.hintEl);

    this.board.append(top, info, this.inviteBox, this.stage, this.touchEl, this.phraseBar, controls);
    this.paintSpin();
  }

  /** 快捷短语一排（#952）：点一下就发，不做输入框。 */
  private buildPhrases(): void {
    for (const text of PHRASES) {
      const btn = h("button", "btn pool-phrase", tr(text));
      btn.type = "button";
      btn.addEventListener("click", () => void this.send({ kind: "say", text }));
      this.phraseBar.append(btn);
    }
  }

  /** 认输是不可逆的：先问一句再发（#952）。 */
  private confirmForfeit(): void {
    if (this.forfeitBtn.dataset.armed === "1") {
      this.forfeitBtn.dataset.armed = "";
      void this.send({ kind: "forfeit" });
      return;
    }
    this.forfeitBtn.dataset.armed = "1";
    this.forfeitBtn.textContent = tr("再点一次确认认输");
    window.setTimeout(() => this.disarmForfeit(), 3000);
  }

  private disarmForfeit(): void {
    this.forfeitBtn.dataset.armed = "";
    this.forfeitBtn.textContent = tr("认输");
  }

  /** 邀请面板：勾人 → 发出去。默认收着，点了「邀请好友」才展开。 */
  private buildInviteBox(): void {
    this.inviteBox.hidden = true;
    this.inviteSend.type = "button";
    this.inviteSend.addEventListener("click", () => void this.invite());
    this.inviteBox.append(h("div", "pool-label", tr("邀请谁来打这一局")), this.inviteList, this.inviteSend);
  }

  private toggleInvite(): void {
    this.inviteBox.hidden = !this.inviteBox.hidden;
    if (!this.inviteBox.hidden) this.paintInviteList();
  }

  private paintInviteList(): void {
    const rows = [
      ...this.owner.contacts(),
      ...this.owner.groups().map((g) => ({ nodeId: g.id, nickname: g.name, online: true })),
    ];
    const box = h("div", "pool-invite-rows");
    for (const row of rows.slice(0, INVITE_MAX)) {
      const label = h("label", "pool-invite-row");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.value = row.nodeId;
      label.append(check, h("span", "", row.nickname || row.nodeId));
      box.append(label);
    }
    if (rows.length === 0) box.append(h("div", "pool-invite-empty", tr("通讯录里还没有人")));
    this.inviteList.replaceChildren(box);
  }

  private async invite(): Promise<void> {
    const targets = [...this.inviteList.querySelectorAll<HTMLInputElement>("input[type=checkbox]:checked")].map(
      (c) => c.value,
    );
    if (targets.length === 0) {
      this.owner.toast(tr("先勾上要邀请的人"));
      return;
    }
    if (this.busy) return;
    this.busy = true;
    const reply = await this.api("POST", "/invite", { to: targets });
    this.busy = false;
    if (reply.status === 200) {
      this.inviteBox.hidden = true;
      this.owner.toast(tr("邀请已发出"));
      return;
    }
    this.owner.toast(this.errorText(reply, tr("邀请没发出去")));
  }

  /** 聊天流里点邀请卡：出站去找房主要座位口令（#951）。 */
  async join(invite: unknown): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const reply = await this.api("POST", "/join", { invite });
    this.busy = false;
    if (reply.status === 200 && isPoolStateView(reply.data)) {
      this.applyState(reply.data);
      return;
    }
    this.owner.toast(this.errorText(reply, tr("没能坐上这桌")));
  }

  private observeStage(): void {
    if (!this.stage || this.resizeObserver) return;
    this.resizeObserver = new ResizeObserver(() => this.scheduleResize());
    this.resizeObserver.observe(this.stage);
  }

  private scheduleResize(): void {
    requestAnimationFrame(() => {
      const w = this.stage.clientWidth;
      const hgt = this.stage.clientHeight;
      if (w < 8 || hgt < 8) return;
      this.canvas.resize(w, hgt, window.devicePixelRatio || 1);
      this.paint();
    });
  }

  private paintTouch(): void {
    const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    this.touchEl.hidden = !coarse;
    this.stage.classList.toggle("is-touch", coarse);
  }

  // ---------------------------------------------------------------- 与桥说话

  private async api(method: "GET" | "POST", path: string, body?: unknown): Promise<ApiReply> {
    try {
      const res = await fetch(`/api/peer/pool${path}`, {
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

  private async open(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.openBtn.disabled = true;
    const reply = await this.api("POST", "/open");
    this.busy = false;
    this.openBtn.disabled = false;
    if (reply.status === 200 && isPoolStateView(reply.data)) {
      this.applyState(reply.data);
      return;
    }
    this.owner.toast(this.errorText(reply, tr("开台失败，稍后再试")));
  }

  private async refresh(): Promise<void> {
    if (this.busy) return;
    // `since` = 已经看过第几杆：房主那边就不会把同一杆再发一遍（#951）。
    const reply = await this.api("GET", `/state?since=${this.seenShot}`);
    if (reply.status === 404 || reply.status === 410) {
      // 410 = 房主走了 / 重启了：桌散，不结算（#951）。
      if (reply.status === 410) this.owner.toast(tr("房主已离开，这张桌散了"));
      this.dropTable();
      return;
    }
    if (reply.status === 200 && isPoolStateView(reply.data)) this.applyState(reply.data);
  }

  private async leave(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    await this.api("POST", "/leave");
    this.busy = false;
    this.dropTable();
  }

  private async send(action: PoolAction): Promise<void> {
    const state = this.state;
    if (!state || this.busy) return;
    this.busy = true;
    const reply = await this.api("POST", "/act", { act: action, rev: state.state.rev, key: state.current.key });
    this.busy = false;
    this.acceptAct(reply);
  }

  private acceptAct(reply: ApiReply): void {
    const body = reply.data && typeof reply.data === "object" ? (reply.data as { state?: unknown }) : {};
    const state = isPoolStateView(reply.data) ? reply.data : isPoolStateView(body.state) ? body.state : null;
    if (state) {
      this.applyState(state);
      if (reply.status === 409) this.owner.toast(tr("状态落后了，已经跟上最新一杆"));
      return;
    }
    this.owner.toast(this.errorText(reply, tr("这一杆没打出去")));
  }

  private errorText(reply: ApiReply, fallback: string): string {
    const body = reply.data && typeof reply.data === "object" ? (reply.data as { error?: unknown }) : {};
    return typeof body.error === "string" ? body.error : fallback;
  }

  // ---------------------------------------------------------------- 状态

  private applyState(state: PoolStateView): void {
    const wasOver = this.snap?.result !== null && this.snap !== null;
    this.state = state;
    this.snap = state.state;
    this.deadlineBase = state.state.deadline === null ? 0 : Date.now() + (state.state.deadline - state.state.now);
    // 快照里没带这一杆 = 本机已经看过（房主按 `since` 省掉了）；看过就别再放一遍。
    const shot = state.state.shot;
    if (shot) this.seenShot = Math.max(this.seenShot, shot.seq);
    const key = playbackKey(state.state);
    if (key && key !== this.played) this.startPlayback(state.state);
    if (state.state.result && !wasOver) void this.loadBook();
    this.render();
  }

  private dropTable(): void {
    this.state = null;
    this.snap = null;
    this.played = null;
    this.seenShot = 0;
    this.saidShown = null;
    this.inviteBox.hidden = true;
    this.disarmForfeit();
    this.stopPlayback();
    this.render();
    void this.loadBook();
  }

  private mySeat(): PoolSeat {
    return this.state?.current.role === "guest" ? 1 : 0;
  }

  private canAct(): boolean {
    const snap = this.snap;
    if (!snap || this.busy || this.playback) return false;
    if (snap.phase !== "aiming") return false;
    if (snap.seats.length < 2) return true; // 本机一桌：只有自己，不用等谁
    return snap.turn === this.mySeat();
  }

  /**
   * 摆白球只在两种时候允许：开球前（`shot === null`）与拿到自由球（`freeBall`）。
   * 自由球可以摆到台面任意合法处，开球只能摆在线后 —— 合法性与 `table.ts` 的 `place` 同一个函数。
   */
  private canPlace(): boolean {
    const snap = this.snap;
    return this.canAct() && snap !== null && (snap.freeBall || snap.shot === null);
  }

  private placeLegal(at: Point): boolean {
    const snap = this.snap;
    if (!snap) return false;
    return snap.freeBall ? isLegalFreeSpot(snap.balls, at.x, at.y) : isLegalCueSpot(snap.balls, at.x, at.y);
  }

  private cueBall(): PoolBall | null {
    return this.snap?.balls.find((b) => b.id === CUE_ID && !b.pocketed) ?? null;
  }

  // ---------------------------------------------------------------- 动画

  private startPlayback(snap: PoolSnapshot): void {
    const shot = snap.shot;
    if (!shot) return;
    this.stopPlayback();
    this.played = playbackKey(snap);
    const playback = replayShot(shot);
    this.playback = playback;
    this.playStart = performance.now();
    this.firedUpTo = 0;
    cueSound(this.sfx);
    this.raf = requestAnimationFrame(() => this.tickPlayback());
  }

  private stopPlayback(): void {
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    this.playback = null;
  }

  private tickPlayback(): void {
    const playback = this.playback;
    const snap = this.snap;
    if (!playback || !snap) return;
    const total = playback.frames.length;
    const index = Math.min(total - 1, Math.floor((performance.now() - this.playStart) / FRAME_MS));
    const frame = playback.frames[index];
    this.fireEvents(playback, frame);
    this.canvas.setBalls(frame.balls);
    this.canvas.setAim(null, null);
    this.canvas.draw();
    this.paintProgress(progressOf(index, total));
    if (index >= total - 1) {
      this.finishPlayback(playback, snap);
      return;
    }
    this.raf = requestAnimationFrame(() => this.tickPlayback());
  }

  /** 把这一帧之前发生、还没响过的事件补上音效。 */
  private fireEvents(playback: Playback, frame: ShotFrame): void {
    // 事件按 step 升序；只处理「这一步之后、这一帧之前」的，避免每帧重扫整张表。
    for (const ev of eventsBefore(playback.events, frame.step)) {
      if (ev.step <= this.firedUpTo) continue;
      this.firedUpTo = ev.step;
      if (ev.type === "hit") hitSound(this.sfx, 0.5);
      else if (ev.type === "rail") railSound(this.sfx);
      else if (ev.type === "pocket") pocketSound(this.sfx);
    }
  }

  private finishPlayback(playback: Playback, snap: PoolSnapshot): void {
    const { balls, driftMm } = alignToAuthority(playback.final, snap.balls);
    if (driftMm > DRIFT_TOLERANCE_MM) {
      console.warn(`[pool] 本地重算与权威球位偏差 ${driftMm.toFixed(2)}mm，已对齐权威快照`);
    }
    this.stopPlayback();
    this.canvas.setBalls(balls);
    this.paintProgress(0);
    // 动画播完才响这一杆的结局音：滚动期间提示条先不剧透。
    this.soundVerdict(snap);
    this.render();
  }

  /** 这一杆的结局音：分出胜负响胜负，犯规响犯规。 */
  private soundVerdict(snap: PoolSnapshot): void {
    if (snap.result) roundSound(this.sfx, snap.result.winner === this.mySeat());
    else if (snap.last?.foul) foulSound(this.sfx);
  }

  // ---------------------------------------------------------------- 输入

  private localPoint(e: PointerEvent): Point {
    const rect = this.canvas.el.getBoundingClientRect();
    return this.canvas.screenToTable(e.clientX - rect.left, e.clientY - rect.top);
  }

  private pointerDown(e: PointerEvent): void {
    if (this.stage.classList.contains("is-touch")) return;
    const at = this.localPoint(e);
    const cue = this.cueBall();
    if (this.canPlace() && cue && Math.hypot(at.x - cue.x, at.y - cue.y) <= GRAB_RADIUS) {
      e.preventDefault();
      this.placing = { x: cue.x, y: cue.y };
      this.canvas.el.setPointerCapture(e.pointerId);
      this.paint();
      return;
    }
    if (!this.canAct() || !cue) return;
    e.preventDefault();
    this.canvas.el.setPointerCapture(e.pointerId);
    this.aimAt = at;
    this.charging = { at: performance.now(), x: e.clientX, y: e.clientY };
    this.paint();
  }

  private pointerMove(e: PointerEvent): void {
    const at = this.localPoint(e);
    if (this.placing) {
      this.placing = at;
      this.paint();
      return;
    }
    if (!this.aimAt || !this.charging) {
      if (this.canAct()) {
        this.aimAt = at;
        this.paint();
      }
      return;
    }
    this.paintPower(chargePower(performance.now() - this.charging.at));
  }

  private pointerUp(e: PointerEvent): void {
    if (this.placing) {
      const at = this.placing;
      this.placing = null;
      this.canvas.el.releasePointerCapture(e.pointerId);
      if (this.placeLegal(at)) void this.send({ kind: "place", x: at.x, y: at.y });
      else this.owner.toast(tr("母球不能放在这里"));
      this.paint();
      return;
    }
    const charging = this.charging;
    if (!charging) return;
    this.charging = null;
    this.canvas.el.releasePointerCapture(e.pointerId);
    const moved = Math.hypot(e.clientX - charging.x, e.clientY - charging.y);
    const power = chargePower(performance.now() - charging.at);
    this.paintPower(0);
    if (moved > TAP_SLOP && this.aimAt) void this.shoot(power);
  }

  private cancelInput(): void {
    this.charging = null;
    this.placing = null;
    this.paintPower(0);
    this.paint();
  }

  private shoot(power: number): void {
    const cue = this.cueBall();
    const at = this.aimAt;
    if (!cue || !at || power <= 0) return;
    const dx = at.x - cue.x;
    const dy = at.y - cue.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return;
    void this.send({
      kind: "shoot",
      dirX: dx / len,
      dirY: dy / len,
      power,
      tipX: this.tip.tipX,
      tipY: this.tip.tipY,
    });
  }

  private spinAt(e: PointerEvent): void {
    e.preventDefault();
    const rect = this.spin.getBoundingClientRect();
    const radius = Math.max(1, rect.width / 2);
    this.tip = snapTip((e.clientX - rect.left - radius) / radius, (e.clientY - rect.top - radius) / radius);
    this.paintSpin();
    this.paint();
  }

  private toggleSfx(): void {
    this.sfx.toggle();
    this.paintSfx();
    if (this.sfx.enabled) this.sfx.click();
  }

  private paintSfx(): void {
    const on = this.sfx.enabled;
    this.sfxBtn.replaceChildren(ic(on ? "soundOn" : "soundOff", "pool-sfx-ic"));
    this.sfxBtn.title = on ? tr("声音：开") : tr("声音：关");
    this.sfxBtn.setAttribute("aria-pressed", String(on));
    this.sfxBtn.classList.toggle("off", !on);
  }

  // ---------------------------------------------------------------- 画

  private currentAim(): { aim: AimGuide; from: Point } | null {
    const snap = this.snap;
    if (!snap || !this.canAct()) return null;
    const cue = this.placing ?? this.cueBall();
    if (!cue || !this.aimAt) return null;
    const dx = this.aimAt.x - cue.x;
    const dy = this.aimAt.y - cue.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return null;
    // 拖着白球时球位还没提交，先把母球从球堆里拿掉再求交，免得瞄准线被「原地的母球」挡住。
    const balls = this.placing ? snap.balls.filter((b) => b.id !== CUE_ID) : snap.balls;
    const aim = aimGuide(balls, { dirX: dx / len, dirY: dy / len });
    return { aim, from: { x: cue.x, y: cue.y } };
  }

  private paint(): void {
    const snap = this.snap;
    if (!snap) return;
    if (!this.playback) this.canvas.setBalls(snap.balls);
    const guide = this.currentAim();
    this.canvas.setAim(guide?.aim ?? null, this.placing ?? guide?.from ?? null);
    this.canvas.setPlacing(this.placing !== null, this.placing === null || this.placeLegal(this.placing));
    this.canvas.draw();
  }

  private paintPower(power: number): void {
    this.powerBar.style.width = `${power}%`;
    this.powerText.textContent = power > 0 ? `${Math.round(power)}` : "";
  }

  private paintProgress(p: number): void {
    this.powerBar.style.width = `${Math.round(p * 100)}%`;
    this.powerText.textContent = this.playback ? tr("滚动中") : "";
  }

  /** 这一杆动画还剩多久（毫秒）；不在播时为 0。 */
  remainingMs(): number {
    if (!this.playback) return 0;
    return Math.max(0, durationMs(this.playback) - (performance.now() - this.playStart));
  }

  private paintClock(): void {
    const snap = this.snap;
    if (!snap?.deadline || this.playback) {
      this.clockEl.textContent = "--:--";
      return;
    }
    this.clockEl.textContent = clockText(this.deadlineBase - Date.now());
  }

  private paintSpin(): void {
    const ctx = this.spin.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    this.spin.width = SPIN_SIZE * dpr;
    this.spin.height = SPIN_SIZE * dpr;
    this.spin.style.width = `${SPIN_SIZE}px`;
    this.spin.style.height = `${SPIN_SIZE}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SPIN_SIZE, SPIN_SIZE);
    const c = SPIN_SIZE / 2;
    ctx.beginPath();
    ctx.arc(c, c, c - 4, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(246,243,234,.92)";
    ctx.fill();
    ctx.strokeStyle = "rgba(20,24,28,.35)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(c, 7);
    ctx.lineTo(c, SPIN_SIZE - 7);
    ctx.moveTo(7, c);
    ctx.lineTo(SPIN_SIZE - 7, c);
    ctx.strokeStyle = "rgba(20,24,28,.15)";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c + this.tip.tipX * (c - 10), c + this.tip.tipY * (c - 10), 5, 0, Math.PI * 2);
    ctx.fillStyle = "#c8453c";
    ctx.fill();
  }

  // ---------------------------------------------------------------- 渲染

  /** 顶栏：两位牌手（昵称 / 花色 / 剩余 / 轮到他）+ 比分。只在快照变了才重画。 */
  private paintPlayers(snap: PoolSnapshot): void {
    const rows = snap.seats.map((s) => {
      const row = h("div", "pool-player");
      if (s.seat === snap.turn && snap.phase === "aiming") row.classList.add("on");
      if (s.seat === this.mySeat()) row.classList.add("me");
      if (!s.online) row.classList.add("away");
      const group = s.group;
      row.append(
        h("span", "pool-player-name", s.nickname || tr("座位 {p1}", { p1: s.seat + 1 })),
        h("span", `pool-player-group ${group ?? "none"}`, groupText(group)),
        h("span", "pool-player-left", group === null ? "" : tr("剩 {p1}", { p1: s.remaining })),
      );
      return row;
    });
    this.playersEl.replaceChildren(...rows);
    this.scoreEl.textContent = tr("比分 {p1} : {p2}", { p1: snap.score[0], p2: snap.score[1] });
  }

  /** 进袋球列表：按进袋先后排成一行小圆片。 */
  private paintPotted(snap: PoolSnapshot): void {
    const chips = snap.potted.map((id) => ballChip(id));
    this.pottedEl.replaceChildren(h("span", "pool-label", tr("进袋")), ...chips);
    this.pottedEl.classList.toggle("empty", snap.potted.length === 0);
  }

  /** 这座牌手的显示名：昵称为空时用「座位 N」顶上。 */
  private seatName(snap: PoolSnapshot, seat: PoolSeat): string {
    const name = snap.seats.find((s) => s.seat === seat)?.nickname;
    return name ?? tr("座位 {p1}", { p1: seat + 1 });
  }

  /** 结果提示条：解释最近一杆（滚动期间先不剧透，等动画播完再显示）。 */
  private paintNotice(snap: PoolSnapshot): void {
    const last = snap.last;
    const playing = this.playback !== null;
    if (!last || playing) {
      this.noticeEl.hidden = true;
      return;
    }
    const who = this.seatName(snap, last.by);
    const notice = shotNotice(last, who);
    this.noticeEl.hidden = false;
    this.noticeEl.className = `pool-notice ${notice.tone}`;
    this.noticeEl.textContent = notice.text;
  }

  /** 结算层：这一局谁赢、怎么赢的、比分，以及「再来一局」要不要对方确认（#952）。 */
  private paintResult(snap: PoolSnapshot): void {
    const result = snap.result;
    // 滚动期间不显示结算：这一杆的动画还没播完。
    const show = result !== null && this.playback === null;
    this.resultEl.hidden = !show;
    if (!result || !show) return;
    const mine = result.winner === this.mySeat();
    const who = this.seatName(snap, result.winner);
    this.resultEl.classList.toggle("won", mine);
    this.resultText.textContent = tr("{p1} 赢了：{p2}", { p1: who, p2: reasonText(result.reason) });
    this.resultScore.textContent = tr("比分 {p1} : {p2}", { p1: snap.score[0], p2: snap.score[1] });
    const asked = snap.rematch;
    const askedMe = asked === this.mySeat();
    this.resultHint.textContent =
      asked === null
        ? tr("想再打一局就点「再来一局」，对方确认后重摆开打")
        : askedMe
          ? tr("已经等对方确认再来一局")
          : tr("对方想再来一局，点「再来一局」确认后开打");
    this.rematchBtn.disabled = askedMe;
    this.rematchBtn.textContent = askedMe ? tr("等对方确认") : asked === null ? tr("再来一局") : tr("同意再来一局");
  }

  /** 对方发来的快捷短语：显示 3 秒就收（#952）。 */
  private paintSaid(snap: PoolSnapshot): void {
    const said = snap.said;
    if (!said || said.seat === this.mySeat()) {
      this.saidEl.hidden = true;
      return;
    }
    const key = `${snap.tableId}:${snap.round}:${said.seat}:${said.at}`;
    if (key === this.saidShown) return;
    this.saidShown = key;
    this.saidEl.hidden = false;
    this.saidEl.textContent = tr("{p1}：{p2}", { p1: this.seatName(snap, said.seat), p2: tr(said.text) });
    this.sfx.chat();
    window.setTimeout(() => {
      if (this.saidShown === key) this.saidEl.hidden = true;
    }, SAID_MS);
  }

  private render(): void {
    const on = Boolean(this.state && this.snap);
    this.hall.hidden = on;
    this.board.hidden = !on;
    const snap = this.snap;
    if (!snap) {
      this.canvas.setBalls([]);
      this.canvas.setAim(null, null);
      this.canvas.setPlacing(false);
      this.canvas.draw();
      return;
    }
    this.meta.textContent = tr("桌号 {p1} · 第 {p2} 杆", { p1: snap.tableId, p2: snap.shot?.seq ?? 0 });
    this.paintPlayers(snap);
    this.paintPotted(snap);
    this.paintNotice(snap);
    this.paintSaid(snap);
    this.paintResult(snap);
    this.paintTools(snap);
    this.hintEl.textContent = this.hintFor(snap);
    this.paintClock();
    this.paint();
    this.scheduleResize();
  }

  /** 工具行里那几个按钮只在需要时才出现：邀请只有房主能发，准备只在开打前，认输只在打的时候。 */
  private paintTools(snap: PoolSnapshot): void {
    const host = this.state?.current.role === "host";
    this.inviteBtn.hidden = !host || snap.phase === "closed";
    const me = snap.seats.find((s) => s.seat === this.mySeat());
    this.readyBtn.hidden = snap.phase !== "ready" || me?.ready === true;
    if (snap.phase !== "ready" || me?.ready) this.inviteBox.hidden = true;
    const playing = snap.phase === "aiming" || snap.phase === "paused";
    this.forfeitBtn.hidden = !playing;
    this.phraseBar.hidden = snap.phase === "closed";
    if (!playing) this.disarmForfeit();
  }

  private hintFor(snap: PoolSnapshot): string {
    if (this.playback) return tr("球在滚动…");
    if (snap.phase === "over") return tr("这一局打完了");
    if (snap.phase === "paused") return tr("有人掉线了，牌局暂停中");
    if (snap.phase === "ready") {
      const me = snap.seats.find((s) => s.seat === this.mySeat());
      return me?.ready ? tr("你已经准备了，等对方也点准备") : tr("双方都点了准备才开打");
    }
    if (snap.seats.length >= 2 && snap.turn !== this.mySeat()) return tr("轮到对手，等他出杆");
    if (snap.freeBall) return tr("自由球：把白球拖到任意合法位置，再瞄准出杆");
    if (snap.shot === null) return tr("先拖动白球摆位，再瞄准按住蓄力，松手出杆");
    return tr("移动鼠标瞄准，按住蓄力，松手出杆");
  }

  // ---------------------------------------------------------------- 定时器

  private startPolling(): void {
    this.pollTimer ??= window.setInterval(() => void this.refresh(), POLL_MS);
    this.clockTimer ??= window.setInterval(() => this.paintClock(), CLOCK_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.clockTimer !== null) window.clearInterval(this.clockTimer);
    this.clockTimer = null;
  }
}
