/**
 * 内网通「中八 3D」面板：大厅、联机/单机流程与 Three 场景接线。
 * 视图层在 billiards-view.ts；规则与物理在 peer/src/billiards。
 */
import { tr } from "../i18n/index.ts";
import { billiardsApi, errText, h, num, rec, stateOf, str } from "./billiards-api.ts";
import { chooseAiShot } from "../../../peer/src/billiards/ai.ts";
import { BilliardsTable, type BilliardsSeat, type BilliardsSnapshot } from "../../../peer/src/billiards/table.ts";
import type { BallState, ShotParams } from "../../../peer/src/billiards/physics.ts";
import { BilliardsScene, type BilliardsCameraMode, type SceneMode } from "./billiards-scene.ts";
import {
  isBilliardsInvite,
  type BilliardsAct,
  type BilliardsInvite,
  type BilliardsReplay,
  type BilliardsScoresView,
  type BilliardsWireState,
} from "./billiards-shared.ts";
import { BilliardsHall, type InviteSendResult } from "./billiards-hall.ts";
import { BilliardsHud, tableTemplate, type OverlayActions } from "./billiards-view.ts";
import { renderPanelHud } from "./billiards-hud-state.ts";
import { loadBilliardsPrefs, saveBilliardsPrefs } from "./billiards-prefs.ts";

export interface BilliardsPanelHost {
  openGame(): void;
  contacts(): { nodeId: string; nickname: string; online: boolean }[];
  groups(): { id: string; name: string }[];
  nameOf(nodeId: string): string;
  toast(msg: string): void;
}

const POLL_MS = 500;
const AI_DELAY_MS = 800;

export class BilliardsPanel {
  private readonly host: BilliardsPanelHost;
  private readonly el = h("div", "bl-root");
  private readonly hall: BilliardsHall;
  private tableEl: HTMLElement | null = null;
  private scene: BilliardsScene | null = null;
  private hud: BilliardsHud | null = null;
  private active = false;
  private view: "hall" | "table" = "hall";
  private scores: BilliardsScoresView | null = null;
  private myNodeId = "";
  private scoresSeq = 0;
  private stateChecked = false;
  private pollBusy = false;
  private pollTimer: number | null = null;
  private tickTimer: number | null = null;
  // 联机
  private online = false;
  private wire: BilliardsWireState | null = null;
  private lastReplayKey = "";
  private replayBusy = false;
  private lastEmoteAt = 0;
  private leaving = false;
  private opening = false;
  // 单机
  private localMode: "ai" | "practice" | null = null;
  private table: BilliardsTable | null = null;
  private snap: BilliardsSnapshot | null = null;
  private aiTimer = 0;
  private aiToken = 0;
  private aiThinking = false;
  private practicePlace = false;
  private roundDifficulty = 1;
  private readonly recorded = new Set<string>();
  // 操作项
  private spinX = 0;
  private spinY = 0;
  private elevation = 0;
  private readonly prefs = loadBilliardsPrefs();
  private guide = this.prefs.guide;
  private sound = this.prefs.sound;
  private power = 0;
  private cameraMode: BilliardsCameraMode = this.prefs.camera;
  private resignArmed = false;
  private resignTimer = 0;

  constructor(host: BilliardsPanelHost) {
    this.host = host;
    this.el.hidden = true;
    this.hall = new BilliardsHall({
      startLocal: (mode) => void this.startLocal(mode),
      openTable: (thenInvite) => void this.openTable(thenInvite),
      sendInvite: (ids) => this.sendInvite(ids),
      contacts: () => this.host.contacts(),
      groups: () => this.host.groups(),
      nameOf: (id) => this.host.nameOf(id),
      toast: (msg) => this.host.toast(msg),
    });
    this.el.append(this.hall.hallEl, this.hall.modalEl);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || !this.active) return;
      this.scene?.relayout();
      void this.refresh();
    });
  }

  // ---------------------------------------------------------------- 挂载与轮询

  mount(host: HTMLElement): void {
    if (this.el.parentElement === host) {
      this.scene?.relayout();
      return;
    }
    host.replaceChildren(this.el);
    this.el.hidden = false;
    this.scene?.relayout();
  }

  setActive(on: boolean): void {
    if (this.active === on) return;
    this.active = on;
    this.scene?.setActive(on);
    if (on) {
      void this.wake();
      this.pollTimer ??= window.setInterval(() => void this.refresh(), POLL_MS);
      this.tickTimer ??= window.setInterval(() => this.renderHud(), 250);
      this.scene?.relayout();
    } else {
      if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
      if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
      this.pollTimer = null;
      this.tickTimer = null;
    }
  }

  private async wake(): Promise<void> {
    await this.ensureScores();
    await this.checkState();
  }

  private async refresh(): Promise<void> {
    if (this.online && this.view === "table") {
      await this.pollState();
      return;
    }
    if (!this.stateChecked) await this.checkState();
  }

  private async checkState(): Promise<void> {
    if (this.online || this.leaving) return;
    this.stateChecked = true;
    const res = await billiardsApi("/api/peer/billiards/state");
    const state = stateOf(res.data);
    if (res.status === 200 && state) this.enterOnline(state, true);
  }

  private async pollState(): Promise<void> {
    if (this.pollBusy || this.leaving) return;
    this.pollBusy = true;
    try {
      const res = await billiardsApi("/api/peer/billiards/state");
      if (!this.online) return;
      const state = stateOf(res.data);
      if (res.status === 200 && state) {
        this.applyOnline(state, {});
        return;
      }
      if (res.status === 404 || res.status === 410) {
        this.host.toast(errText(res.data) || tr("桌主已离开"));
        void this.exitToHall(false);
      }
    } finally {
      this.pollBusy = false;
    }
  }

  // ---------------------------------------------------------------- 战绩与邀请

  private async ensureScores(): Promise<void> {
    if (this.scores) return;
    await this.refreshScores();
  }

  private async refreshScores(): Promise<void> {
    const seq = ++this.scoresSeq;
    const res = await billiardsApi("/api/peer/billiards/scores");
    if (seq !== this.scoresSeq) return;
    if (res.status !== 200) return;
    const raw = rec(res.data);
    const nodeId = str(raw.nodeId) || str(raw.me);
    if (!nodeId) return;
    this.myNodeId = nodeId;
    this.scores = {
      nodeId,
      wins: num(raw.wins),
      losses: num(raw.losses),
      recent: Array.isArray(raw.recent) ? (raw.recent as BilliardsScoresView["recent"]) : [],
      aiRecent: Array.isArray(raw.aiRecent) ? (raw.aiRecent as BilliardsScoresView["aiRecent"]) : [],
      aiDifficulty: num(raw.aiDifficulty, 1),
      updatedAt: num(raw.updatedAt),
    };
    if (this.view === "hall") this.hall.render(this.scores);
    else this.renderHud();
  }
  // 邀请
  private openInvite(): void {
    this.hall.openInvite(this.myNodeId);
  }

  private async sendInvite(ids: string[]): Promise<InviteSendResult> {
    const res = await billiardsApi("/api/peer/billiards/invite", { to: ids });
    if (res.status !== 200) return { ok: false, failed: 0, error: errText(res.data) || tr("邀请没发出去") };
    const failed = Array.isArray(rec(res.data).failed) ? (rec(res.data).failed as unknown[]).length : 0;
    return { ok: true, failed, error: "" };
  }

  async joinInvite(raw: unknown): Promise<void> {
    if (!isBilliardsInvite(raw)) return;
    this.host.openGame();
    await this.ensureScores();
    const res = await billiardsApi("/api/peer/billiards/join", raw);
    const state = stateOf(res.data);
    if (res.status === 200 && state) {
      this.enterOnline(state, true);
      return;
    }
    this.host.toast(errText(res.data) || tr("加入牌桌失败"));
  }

  private async openTable(thenInvite: boolean): Promise<void> {
    if (this.opening) return;
    this.opening = true;
    const res = await billiardsApi("/api/peer/billiards/open", {});
    if (res.status !== 200) {
      this.opening = false;
      this.host.toast(errText(res.data) || tr("开桌失败"));
      return;
    }
    const raw = rec(res.data);
    const invite: BilliardsInvite = {
      kind: "billiards",
      tableId: str(raw.tableId),
      token: str(raw.token),
      host: str(raw.host),
    };
    await this.ensureScores();
    const joined = await billiardsApi("/api/peer/billiards/join", invite);
    this.opening = false;
    const state = stateOf(joined.data);
    if (joined.status === 200 && state) {
      this.enterOnline(state, true);
      if (thenInvite) this.openInvite();
      return;
    }
    this.host.toast(errText(joined.data) || tr("开桌失败"));
  }

  inviteCard(invite: BilliardsInvite, fromName: string, mine: boolean): HTMLElement {
    return this.hall.inviteCard(invite, fromName, mine, () => void this.joinInvite(invite));
  }

  // ---------------------------------------------------------------- 牌桌 DOM

  private openTableDom(): void {
    if (this.tableEl) this.disposeTable();
    const table = h("div", "bl-table");
    table.innerHTML = tableTemplate();
    this.tableEl = table;
    this.el.replaceChildren(table, this.hall.modalEl);
    this.el.hidden = false;
    const stage = table.querySelector<HTMLElement>(".bl-stage");
    if (!stage) throw new Error("billiards: missing stage");
    this.scene = new BilliardsScene(stage, {
      onShoot: (params) => this.onShoot(params),
      onPlaceCue: (x, z) => this.onPlaceCue(x, z),
      onMoveBall: (n, x, z) => this.onMoveBall(n, x, z),
      onPower: (p) => this.setPower(p),
      onCameraMode: (m) => {
        this.cameraMode = m;
        this.savePrefs();
        this.renderHud();
      },
    });
    this.scene.setActive(this.active);
    this.scene.setCameraMode(this.cameraMode);
    this.scene.setGuide(this.guide);
    this.scene.setSound(this.sound);
    this.scene.setSpin(this.spinX, this.spinY);
    this.scene.setElevation(this.elevation);
    this.hud = new BilliardsHud(table);
    this.bindTable(table);
  }

  private bindTable(root: HTMLElement): void {
    root.addEventListener("click", (e) => {
      const el = e.target as Element | null;
      const spin = el?.closest<HTMLElement>("[data-spin-x]");
      if (spin) {
        this.setSpin(Number(spin.getAttribute("data-spin-x")), Number(spin.getAttribute("data-spin-y")));
        return;
      }
      const emote = el?.closest<HTMLElement>("[data-emote]");
      if (emote) {
        const text = emote.getAttribute("data-emote") ?? "";
        if (text && this.online) void this.onlineAct({ kind: "emote", text }, { quiet: true });
        return;
      }
      const btn = el?.closest<HTMLElement>("[data-b]");
      if (btn) this.onToolbar(btn.getAttribute("data-b") ?? "");
    });
    const range = root.querySelector<HTMLInputElement>(".bl-shotbox input[type=range]");
    range?.addEventListener("input", () => this.setElevation(Number(range.value)));
  }

  private onToolbar(name: string): void {
    if (this.onViewToolbar(name)) return;
    this.onGameToolbar(name);
  }

  private onViewToolbar(name: string): boolean {
    switch (name) {
      case "back":
        void this.exitToHall();
        return true;
      case "cam":
        this.scene?.toggleCamera();
        return true;
      case "top":
        this.scene?.topView();
        return true;
      case "reset":
        this.scene?.resetView();
        return true;
      case "guide":
        this.guide = !this.guide;
        this.scene?.setGuide(this.guide);
        this.savePrefs();
        this.renderHud();
        return true;
      case "sound":
        this.sound = !this.sound;
        this.scene?.setSound(this.sound);
        this.savePrefs();
        this.renderHud();
        return true;
      case "invite":
        this.openInvite();
        return true;
      default:
        return false;
    }
  }

  private savePrefs(): void {
    saveBilliardsPrefs({ guide: this.guide, sound: this.sound, camera: this.cameraMode });
  }

  private onGameToolbar(name: string): void {
    switch (name) {
      case "ready":
        this.toggleReady();
        break;
      case "resign":
        this.clickResign();
        break;
      case "place":
        if (this.localMode === "practice") this.practicePlace = !this.practicePlace;
        this.renderHud();
        this.syncSceneMode();
        break;
      case "rack":
        this.practiceReset("rack");
        break;
      case "clear":
        this.practiceReset("clear");
        break;
      default:
        break;
    }
  }

  private disposeTable(): void {
    if (this.aiTimer) window.clearTimeout(this.aiTimer);
    this.aiTimer = 0;
    this.aiToken++;
    if (this.resignTimer) window.clearTimeout(this.resignTimer);
    this.resignTimer = 0;
    this.resignArmed = false;
    this.scene?.dispose();
    this.scene = null;
    this.hud?.dispose();
    this.hud = null;
    this.tableEl?.remove();
    this.tableEl = null;
    this.replayBusy = false;
    this.practicePlace = false;
    this.aiThinking = false;
    this.wire = null;
    this.snap = null;
    this.table = null;
    this.localMode = null;
    this.online = false;
    this.lastReplayKey = "";
    this.lastEmoteAt = 0;
    this.power = 0;
  }

  private showHall(): void {
    this.disposeTable();
    this.view = "hall";
    this.hall.closeInvite();
    this.el.replaceChildren(this.hall.hallEl, this.hall.modalEl);
    this.el.hidden = false;
    this.hall.render(this.scores);
  }

  private async exitToHall(reloadScores = true): Promise<void> {
    const wasOnline = this.online;
    this.leaving = true;
    this.showHall();
    this.stateChecked = true;
    if (wasOnline) {
      await billiardsApi("/api/peer/billiards/leave", {});
      if (reloadScores) await this.refreshScores();
    }
    this.leaving = false;
  }

  // ---------------------------------------------------------------- 单机

  private async startLocal(mode: "ai" | "practice"): Promise<void> {
    await this.ensureScores();
    if (this.online) return;
    this.showHall();
    this.view = "table";
    this.localMode = mode;
    this.practicePlace = false;
    this.aiThinking = false;
    this.resignArmed = false;
    this.roundDifficulty = Math.max(0, Math.min(2, Math.round(this.scores?.aiDifficulty ?? 1)));
    this.recorded.clear();
    const name = this.host.nameOf(this.myNodeId) || tr("你");
    const table = new BilliardsTable({
      mode: mode === "practice" ? "practice" : "match",
      players: [
        { nodeId: this.myNodeId || "me", nickname: name },
        { nodeId: "ai", nickname: tr("电脑") },
      ],
      first: 0,
    });
    const roundId = `${mode}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    this.table = table;
    this.snap = table.startRound(roundId, { first: 0, roundId });
    this.openTableDom();
    this.scene?.setBalls(this.snap.balls, true);
    this.renderHud();
    this.syncSceneMode();
  }

  private onShoot(params: ShotParams): void {
    if (this.online) void this.onlineAct({ kind: "shot", params });
    else this.shootLocal(params);
  }

  private shootLocal(params: ShotParams): void {
    const t = this.table;
    if (!t || !this.snap) return;
    try {
      const res = t.strike(0, params);
      let snap = res.snapshot;
      if (this.localMode === "practice" && snap.phase !== "ended") {
        t.forceTurn(0);
        snap = t.snapshot();
      }
      this.snap = snap;
      this.replayBusy = true;
      this.power = 0;
      this.scene?.setMode("locked");
      this.renderHud();
      this.scene?.playReplay(res.trajectory, res.events, snap.balls, () => {
        this.replayBusy = false;
        this.localAfterShot();
      });
    } catch (err) {
      this.host.toast(err instanceof Error ? err.message : tr("这一杆没打出去"));
      this.scene?.cancelShot();
      this.syncSceneMode();
    }
  }

  private localAfterShot(): void {
    const snap = this.snap;
    if (!snap) return;
    if (this.localMode === "ai" && snap.phase === "ended") void this.recordAiResult(snap);
    this.renderHud();
    if (snap.phase === "ended") {
      this.syncSceneMode();
      return;
    }
    if (this.localMode === "ai" && snap.turn === 1) this.scheduleAi();
    else this.syncSceneMode();
  }

  private scheduleAi(): void {
    if (this.aiTimer) window.clearTimeout(this.aiTimer);
    this.aiThinking = true;
    this.aiToken++;
    const token = this.aiToken;
    this.renderHud();
    this.syncSceneMode();
    this.aiTimer = window.setTimeout(() => {
      this.aiTimer = 0;
      if (token !== this.aiToken || this.localMode !== "ai" || !this.table) return;
      this.aiThinking = false;
      this.aiShot();
    }, AI_DELAY_MS);
  }

  private aiShot(): void {
    const t = this.table;
    if (!t) return;
    const before = t.snapshot();
    if (before.phase !== "aiming" || before.turn !== 1) {
      this.renderHud();
      this.syncSceneMode();
      return;
    }
    try {
      const choice = chooseAiShot(before, this.roundDifficulty, `${before.roundId}:${before.rev}`);
      if (before.ballInHand && choice.place) t.placeCue(1, choice.place.x, choice.place.z);
      const res = t.strike(1, choice.params);
      const snap = res.snapshot;
      this.snap = snap;
      this.replayBusy = true;
      this.power = 0;
      this.scene?.setMode("locked");
      this.renderHud();
      this.scene?.playReplay(res.trajectory, res.events, snap.balls, () => {
        this.replayBusy = false;
        this.localAfterShot();
      });
    } catch (err) {
      this.host.toast(err instanceof Error ? err.message : tr("对手这一杆没打出去"));
      this.aiThinking = false;
      try {
        t.forceTurn(0);
        this.snap = t.snapshot();
      } catch {
        this.snap = t.snapshot();
      }
      this.renderHud();
      this.syncSceneMode();
    }
  }

  private async recordAiResult(snap: BilliardsSnapshot): Promise<void> {
    if (this.localMode !== "ai" || !snap.roundId || this.recorded.has(snap.roundId)) return;
    this.recorded.add(snap.roundId);
    const won = snap.winner === 0;
    const res = await billiardsApi("/api/peer/billiards/local-result", {
      mode: "ai",
      won,
      roundId: snap.roundId,
      difficulty: this.roundDifficulty,
      reason: snap.winReason ?? "black8",
      at: Date.now(),
    });
    if (res.status !== 200) {
      this.recorded.delete(snap.roundId);
      return;
    }
    const raw = rec(res.data);
    if (Number.isFinite(Number(raw.wins))) {
      this.scores = {
        nodeId: str(raw.nodeId) || this.myNodeId,
        wins: num(raw.wins),
        losses: num(raw.losses),
        recent: Array.isArray(raw.recent) ? (raw.recent as BilliardsScoresView["recent"]) : [],
        aiRecent: Array.isArray(raw.aiRecent) ? (raw.aiRecent as BilliardsScoresView["aiRecent"]) : [],
        aiDifficulty: num(raw.aiDifficulty, 1),
        updatedAt: num(raw.updatedAt),
      };
    } else {
      await this.refreshScores();
    }
    this.renderHud();
  }

  private onPlaceCue(x: number, z: number): void {
    if (this.online) {
      void this.onlineAct({ kind: "placeCue", x, z });
      return;
    }
    const t = this.table;
    if (!t) return;
    try {
      this.snap = t.placeCue(0, x, z);
      this.scene?.setBalls(this.snap.balls, true);
    } catch (err) {
      this.host.toast(err instanceof Error ? err.message : tr("白球摆不下去"));
      this.snap = t.snapshot();
      this.scene?.setBalls(this.snap.balls, true);
    }
    this.renderHud();
    this.syncSceneMode();
  }

  private onMoveBall(num: number, x: number, z: number): void {
    if (this.online || this.localMode !== "practice" || !this.table || !this.snap) return;
    const prev = this.snap;
    const balls = prev.balls.map((b) =>
      b.num === num ? { ...b, x, z, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0 } : { ...b },
    );
    try {
      this.snap = this.table.setPracticeBalls(balls);
      this.scene?.setBalls(this.snap.balls, true);
    } catch (err) {
      this.host.toast(err instanceof Error ? err.message : tr("摆位不合法"));
      this.scene?.setBalls(prev.balls, true);
    }
    this.renderHud();
    this.syncSceneMode();
  }

  private practiceReset(kind: "rack" | "clear"): void {
    const t = this.table;
    if (!t || this.localMode !== "practice") return;
    try {
      let snap = kind === "rack" ? t.rack() : t.clearTable();
      if (snap.phase !== "ended") {
        t.forceTurn(0);
        snap = t.snapshot();
      }
      this.snap = snap;
      this.practicePlace = false;
      this.aiToken++;
      this.scene?.setBalls(snap.balls, true);
      this.power = 0;
      this.renderHud();
      this.syncSceneMode();
    } catch (err) {
      this.host.toast(err instanceof Error ? err.message : tr("操作失败"));
    }
  }

  // ---------------------------------------------------------------- 联机

  private enterOnline(state: BilliardsWireState, initial: boolean): void {
    if (!this.tableEl) {
      this.disposeTable();
      this.view = "table";
      this.online = true;
      this.openTableDom();
    } else if (!this.online) {
      this.online = true;
    }
    this.applyOnline(state, { initial });
  }

  private applyOnline(state: BilliardsWireState, opts: { initial?: boolean }): void {
    const prev = this.wire;
    if (this.isOlderState(prev, state)) return;
    this.wire = state;
    this.applyOnlineReplay(state, opts.initial === true);
    if (!opts.initial) this.checkEmote(state);
    if (!this.replayBusy && this.scene) this.scene.setBalls(state.balls, opts.initial === true);
    if (state.phase === "ended" && prev && prev.phase !== "ended") this.power = 0;
    this.renderHud();
    this.syncSceneMode();
  }

  private isOlderState(prev: BilliardsWireState | null, next: BilliardsWireState): boolean {
    if (!prev) return false;
    return prev.roundId === next.roundId && next.rev < prev.rev;
  }

  private applyOnlineReplay(state: BilliardsWireState, initial: boolean): void {
    const replay = state.lastReplay;
    const key = replay ? `${replay.roundId}:${replay.rev}:${replay.shooter}` : "";
    if (initial) {
      this.lastReplayKey = key;
      const last = state.emotes[state.emotes.length - 1];
      this.lastEmoteAt = last ? last.at : 0;
      return;
    }
    if (replay && key && key !== this.lastReplayKey) {
      this.lastReplayKey = key;
      this.startOnlineReplay(replay, state.balls);
    }
  }

  private startOnlineReplay(replay: BilliardsReplay, finalBalls: BallState[]): void {
    const scene = this.scene;
    if (!scene) return;
    this.replayBusy = true;
    this.power = 0;
    scene.setMode("locked");
    scene.playReplay(replay.trajectory, replay.events, finalBalls, () => {
      this.replayBusy = false;
      if (this.wire) scene.setBalls(this.wire.balls, true);
      this.renderHud();
      this.syncSceneMode();
    });
  }

  private checkEmote(state: BilliardsWireState): void {
    const last = state.emotes[state.emotes.length - 1];
    if (!last || last.at <= this.lastEmoteAt) return;
    this.lastEmoteAt = last.at;
    const seat = state.seats[last.seat];
    const name = seat?.nickname || tr("对手");
    this.hud?.showEmote(tr("{p1}：{p2}", { p1: name, p2: last.text }));
  }

  private mySeat(): BilliardsSeat {
    const w = this.wire;
    if (!w) return 0;
    const mine = w.seats.find((s) => s.nodeId && s.nodeId === this.myNodeId);
    if (mine) return mine.seat;
    if (this.myNodeId && w.host === this.myNodeId) return 0;
    return w.seats[1]?.nodeId && w.seats[1].nodeId === this.myNodeId ? 1 : 0;
  }

  private async onlineAct(act: BilliardsAct, opts: { quiet?: boolean } = {}): Promise<boolean> {
    const w = this.wire;
    if (!w || !this.online) return false;
    const res = await billiardsApi("/api/peer/billiards/act", { act, rev: w.rev, roundId: w.roundId });
    const st = stateOf(res.data);
    if (res.status === 200 && st) {
      this.applyOnline(st, {});
      return true;
    }
    if (st) this.applyOnline(st, {});
    if (!opts.quiet) this.host.toast(errText(res.data) || tr("这一手没生效"));
    if (act.kind === "shot") {
      this.scene?.cancelShot();
      this.syncSceneMode();
    }
    return false;
  }

  private toggleReady(): void {
    const w = this.wire;
    if (!w) return;
    const mine = w.seats[this.mySeat()];
    void this.onlineAct({ kind: "ready", on: !mine?.ready });
  }

  private clickResign(): void {
    if (!this.online) return;
    if (!this.resignArmed) {
      this.resignArmed = true;
      this.renderHud();
      if (this.resignTimer) window.clearTimeout(this.resignTimer);
      this.resignTimer = window.setTimeout(() => {
        this.resignArmed = false;
        this.resignTimer = 0;
        this.renderHud();
      }, 3000);
      return;
    }
    if (this.resignTimer) window.clearTimeout(this.resignTimer);
    this.resignTimer = 0;
    this.resignArmed = false;
    this.renderHud();
    void this.onlineAct({ kind: "resign" });
  }

  // ---------------------------------------------------------------- 场景模式与参数

  private syncSceneMode(): void {
    const scene = this.scene;
    if (!scene) return;
    let mode: SceneMode = "locked";
    if (!this.replayBusy) {
      if (this.online) mode = this.onlinePlayMode();
      else mode = this.localPlayMode();
    }
    scene.setMode(mode);
  }

  private onlinePlayMode(): SceneMode {
    const w = this.wire;
    if (w?.phase !== "aiming" || w.paused || w.turn !== this.mySeat()) return "locked";
    return w.ballInHand ? "ballInHand" : "aim";
  }

  private localPlayMode(): SceneMode {
    const s = this.snap;
    if (s?.phase !== "aiming") return "locked";
    if (this.localMode === "practice") {
      if (this.practicePlace) return "place";
      if (s.ballInHand) return "ballInHand";
      return "aim";
    }
    if (s.ballInHand) return "ballInHand";
    if (s.turn === 0 && !this.aiThinking && !this.aiTimer) return "aim";
    return "locked";
  }

  private setSpin(x: number, y: number): void {
    this.spinX = Math.max(-1, Math.min(1, Math.round(x)));
    this.spinY = Math.max(-1, Math.min(1, Math.round(y)));
    this.scene?.setSpin(this.spinX, this.spinY);
    this.renderHud();
  }

  private setElevation(deg: number): void {
    const v = Math.max(0, Math.min(60, Math.round(Number.isFinite(deg) ? deg : 0)));
    this.elevation = v;
    this.scene?.setElevation(v);
    this.renderHud();
  }

  private setPower(p: number): void {
    this.power = Math.max(0, Math.min(1, Number.isFinite(p) ? p : 0));
    this.hud?.paintPower(this.power);
  }

  // ---------------------------------------------------------------- HUD

  private overlayActions(): OverlayActions {
    return {
      invite: () => this.openInvite(),
      leave: () => void this.exitToHall(),
      toggleReady: () => this.toggleReady(),
      restartAi: () => void this.startLocal("ai"),
      exit: () => void this.exitToHall(),
      rack: () => this.practiceReset("rack"),
    };
  }

  private renderHud(): void {
    if (!this.hud) return;
    renderPanelHud(this.hud, {
      online: this.online,
      wire: this.wire,
      snap: this.snap,
      localMode: this.localMode,
      replayBusy: this.replayBusy,
      me: this.mySeat(),
      hostName: this.wire ? this.host.nameOf(this.wire.host) : "",
      aiThinking: this.aiThinking,
      aiTimer: this.aiTimer,
      difficulty: this.roundDifficulty,
      practicePlace: this.practicePlace,
      resignArmed: this.resignArmed,
      cameraMode: this.cameraMode,
      guide: this.guide,
      sound: this.sound,
      spinX: this.spinX,
      spinY: this.spinY,
      elevation: this.elevation,
      power: this.power,
      actions: this.overlayActions(),
    });
  }
}

export type { BilliardsCameraMode };
