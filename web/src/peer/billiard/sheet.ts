// 内网通 · 台球弹层
//
// 分工：物理与规则在 peer 进程里（peer/src/billiard），这里只做三件事 ——
//   ① 把快照画出来；② 出杆时把力度/方向发过去；③ 播放服务端算好的这一杆轨迹。
// 刻意不做本地物理：两边各算一遍迟早会因为入袋判定或浮点差异跑偏，
// 而 20fps 的轨迹帧在局域网上只有几十 KB，播放起来比插值猜位置平滑得多。

import { tr } from "../../i18n/index.ts";
import { BilliardTable, type Ball } from "../../../../peer/src/billiard/engine.ts";
import type { Seat, ShotTrack, BilliardSnapshot } from "../../../../peer/src/billiard/room.ts";
import { BilliardView, DARK_COLORS, LIGHT_COLORS } from "./view.ts";

export interface BilliardPerson {
  nodeId: string;
  nickname: string;
  online: boolean;
}

export interface BilliardHost {
  /** 弹层挂到哪儿（main.ts 的 layerEl） */
  layer: HTMLElement;
  closeLayer: () => void;
  postJson: <T>(url: string, body?: unknown) => Promise<T>;
  getJson: <T>(url: string) => Promise<T>;
  toast: (msg: string) => void;
  /** 可以邀请的人（在线好友优先） */
  people: () => BilliardPerson[];
  me: () => { nodeId: string; nickname: string };
}

const POLL_MS = 250;

export function openBilliard(host: BilliardHost): void {
  new BilliardSheet(host).mount();
}

class BilliardSheet {
  private readonly host: BilliardHost;
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly view: BilliardView;
  private table: BilliardTable;
  private readonly hud: HTMLElement;
  private readonly bar: HTMLElement;
  private layer: HTMLElement | null = null;

  private snap: BilliardSnapshot | null = null;
  private track: ShotTrack | null = null;
  private trackAt = 0;
  private playing = false;
  private rev = 0;
  /** 本地已经对齐到哪个快照版本（避免每次轮询都重建球台） */
  private hydratedRev = -1;
  private onVis: (() => void) | null = null;
  private timer = 0;
  private raf = 0;
  private closed = false;

  // 蓄力
  private holding = false;
  private heldSince = 0;
  private pointer: { x: number; y: number } | null = null;
  private readonly power: HTMLDivElement;
  private readonly powerFill: HTMLElement;

  constructor(host: BilliardHost) {
    this.host = host;
    this.table = new BilliardTable(15, 600);
    this.canvas = document.createElement("canvas");
    this.canvas.className = "bl-canvas";
    this.canvas.tabIndex = 0;
    this.view = new BilliardView(this.canvas, this.table, prefersDark() ? DARK_COLORS : LIGHT_COLORS);
    this.hud = document.createElement("div");
    this.hud.className = "bl-hud";
    this.bar = document.createElement("div");
    this.bar.className = "bl-bar";
    // 力度条：球杆后撤也能看出力度，但按住时指针常挡在杆上，给一条明确的读数。
    this.power = document.createElement("div");
    this.power.className = "bl-power";
    this.power.hidden = true;
    this.powerFill = document.createElement("i");
    this.power.append(this.powerFill);
    this.root = document.createElement("div");
    this.root.className = "bl-sheet";
  }

  mount(): void {
    const scrim = document.createElement("div");
    scrim.className = "scrim";
    scrim.addEventListener("click", () => this.close());
    const head = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = tr("台球");
    const close = document.createElement("button");
    close.type = "button";
    close.className = "icon";
    close.title = tr("关闭");
    close.textContent = "✕";
    close.addEventListener("click", () => this.close());
    head.append(title, spacer(), close);

    const body = document.createElement("div");
    body.className = "body";
    body.append(this.hud, this.canvas, this.bar);
    this.root.append(head, body);
    this.layer = document.createElement("div");
    this.layer.className = "bl-layer";
    this.layer.append(scrim, this.root);
    this.host.layer.append(this.layer);

    this.bindPointer();
    this.observeSize();
    // 回到前台立刻拉一次：后台标签里 rAF 与定时器都被节流，回来时快照可能已经旧了。
    this.onVis = () => void this.load();
    document.addEventListener("visibilitychange", this.onVis);
    this.raf = requestAnimationFrame((t) => this.frame(t));
    void this.load();
    this.timer = window.setInterval(() => void this.load(), POLL_MS);
  }

  private close(): void {
    this.closed = true;
    if (this.onVis) document.removeEventListener("visibilitychange", this.onVis);
    this.onVis = null;
    if (this.timer) window.clearInterval(this.timer);
    if (this.raf) cancelAnimationFrame(this.raf);
    this.timer = 0;
    this.raf = 0;
    this.layer?.remove();
    this.layer = null;
    this.host.closeLayer();
  }

  // ── 数据 ─────────────────────────────────────────────────────────────

  private async load(): Promise<void> {
    if (this.closed) return;
    try {
      const out = await this.host.getJson<{ ok: boolean; state: BilliardSnapshot | null }>(
        `/api/peer/billiard/state?since=${this.rev}`,
      );
      this.apply(out.state);
    } catch {
      // 轮询失败不算错：下一拍再来（房主关桌时 state() 会清掉引用，随后变成 null）
    }
  }

  private apply(snap: BilliardSnapshot | null): void {
    if (this.closed) return;
    this.snap = snap;
    if (!snap) {
      this.track = null;
      this.playing = false;
      this.paintStart();
      return;
    }
    // 服务端算出新的一杆：开始播它的轨迹（自己出杆也一样，以服务端为准）
    if (snap.shot && snap.shot.seq > this.rev) {
      this.rev = snap.shot.seq;
      this.track = snap.shot;
      this.trackAt = performance.now();
      this.playing = true;
    } else if (snap.shot) {
      this.rev = Math.max(this.rev, snap.shot.seq);
    }
    // 轨迹播完后才落位置，否则会与动画抢同一个球；其余时候（刚进桌、对手重开）直接对齐。
    if (!this.playing) this.hydrate(snap);
    this.paintHud(snap);
    // 后台标签里 rAF 是暂停的，这里顺手画一帧，回来不是旧画面。
    this.step(performance.now());
  }

  /** 用快照重建本地球台（几何是常量高度 600，两边算出来一样，所以只需搬球心与角度） */
  private hydrate(snap: BilliardSnapshot): void {
    if (this.hydratedRev === snap.rev) return;
    this.hydratedRev = snap.rev;
    const table = new BilliardTable(snap.balls.length, 600);
    for (let i = 0; i < snap.balls.length && i < table.balls.length; i += 1) {
      const src = snap.balls[i];
      const dst = table.balls[i];
      dst.x = src.x;
      dst.y = src.y;
      dst.angle = src.angle;
      dst.sunk = src.sunk;
      dst.impact = src.impact;
      dst.vx = 0;
      dst.vy = 0;
    }
    table.white.x = snap.white.x;
    table.white.y = snap.white.y;
    table.white.sunk = snap.white.sunk;
    table.white.angle = snap.white.angle;
    table.white.vx = 0;
    table.white.vy = 0;
    table.exits = snap.exits.map((e) => ({ ...e }));
    table.phase = snap.tablePhase;
    table.aim = { x: snap.aim.x, y: snap.aim.y };
    this.table = table;
    this.view.setTable(table);
  }

  // ── 画 ───────────────────────────────────────────────────────────────

  private paintHud(snap: BilliardSnapshot | null): void {
    this.hud.replaceChildren();
    if (!snap) return;
    const me = this.host.me();
    const mine = snap.seat;
    const nameOf = (seat: Seat): string =>
      seat === "host" ? snap.hostName || tr("房主") : snap.guestName || tr("对手");
    const chips = (["host", "guest"] as Seat[]).map((seat) => {
      const chip = document.createElement("div");
      chip.className = "bl-chip";
      if (snap.seat === seat) chip.classList.add("mine");
      if (snap.turn === seat && snap.phase === "playing") chip.classList.add("turn");
      const who = document.createElement("span");
      who.className = "who";
      who.textContent =
        seat === mine ? tr("{p1}（我）", { p1: nameOf(seat) }) : seat === "host" ? nameOf("host") : nameOf("guest");
      const score = document.createElement("span");
      score.className = "score";
      score.textContent = String(snap.scores[seat] ?? 0);
      const left = document.createElement("span");
      left.className = "left";
      left.textContent = tr("剩 {p1} 杆", { p1: String(Math.max(0, snap.shotsPerPlayer - snap.used[seat])) });
      chip.append(who, score, left);
      return chip;
    });
    const status = document.createElement("div");
    status.className = "bl-status";
    status.textContent = this.statusText(snap);
    this.hud.append(...chips, status);
    void me;
    this.paintBar(snap);
  }

  private statusText(snap: BilliardSnapshot): string {
    if (snap.practice) return tr("单人练习");
    if (snap.phase === "waiting") return tr("等对手进来 · 桌号 {p1}", { p1: snap.tableId });
    if (snap.phase === "finished") {
      if (!snap.result) return tr("这局打完了");
      if (snap.result.win === "draw") return tr("平局");
      const winName = snap.result.win === "host" ? snap.hostName : snap.guestName;
      return snap.seat === snap.result.win ? tr("你赢了（{p1}）", { p1: winName ?? "" }) : tr("{p1} 赢了", { p1: winName ?? "" });
    }
    if (snap.turn === snap.seat) return this.playing ? tr("出杆中…") : tr("轮到你了：按住蓄力，松手出杆");
    return tr("等对手出杆…");
  }

  private paintStart(): void {
    this.hud.replaceChildren();
    this.bar.replaceChildren();
    const hint = document.createElement("div");
    hint.className = "bl-hint";
    hint.textContent = tr("把桌面图标当球打：进一球 +1 分，白球入袋 −1 分，每人 8 杆，杆数打完比分高者胜。");
    const practice = button(tr("练一局"), "pri", () => void this.openTable(true));
    const duel = button(tr("和朋友打一局"), "", () => void this.openTable(false));
    this.hud.append(hint);
    this.bar.append(this.power, practice, duel);
  }

  private paintBar(snap: BilliardSnapshot): void {
    this.bar.replaceChildren(this.power);
    if (snap.phase === "waiting") {
      this.bar.append(
        button(tr("邀请好友"), "pri", () => this.inviteModal()),
        button(tr("复制桌号"), "", () => void this.copyCode(snap)),
        button(tr("先不打了"), "", () => void this.closeTable()),
      );
      return;
    }
    if (snap.phase === "finished") {
      this.bar.append(
        button(tr("再来一局"), "pri", () => void this.restart()),
        button(tr("离桌"), "", () => void this.closeTable()),
      );
      return;
    }
    if (!snap.practice && snap.phase === "playing") {
      this.bar.append(button(tr("邀请好友"), "", () => this.inviteModal()));
    }
    if (snap.practice) this.bar.append(button(tr("重开"), "", () => void this.restart()));
    this.bar.append(button(tr("离桌"), "", () => void this.closeTable()));
  }

  // ── 动作 ─────────────────────────────────────────────────────────────

  private async openTable(practice: boolean): Promise<void> {
    try {
      const out = await this.host.postJson<{ ok: boolean; state: BilliardSnapshot }>("/api/peer/billiard/open", {
        practice,
      });
      this.rev = 0;
      this.apply(out.state);
    } catch (err) {
      this.host.toast((err as Error).message);
    }
  }

  private async restart(): Promise<void> {
    try {
      const out = await this.host.postJson<{ ok: boolean; state: BilliardSnapshot }>("/api/peer/billiard/restart", {});
      this.rev = 0;
      this.apply(out.state);
    } catch (err) {
      this.host.toast((err as Error).message);
    }
  }

  private async closeTable(): Promise<void> {
    const snap = this.snap;
    try {
      await this.host.postJson(snap && snap.host === this.host.me().nodeId ? "/api/peer/billiard/close" : "/api/peer/billiard/leave", {});
    } catch {
      /* 桌已经没了也无所谓 */
    }
    this.close();
  }

  private async copyCode(snap: BilliardSnapshot): Promise<void> {
    // 桌号/加入码只在房主这边能拿到（快照里不带 token），邀请走消息
    if (!snap.guest && snap.phase === "waiting") {
      this.inviteModal();
      return;
    }
    try {
      await navigator.clipboard.writeText(tr("桌号 {p1}", { p1: snap.tableId }));
      this.host.toast(tr("桌号已复制"));
    } catch {
      this.host.toast(tr("桌号 {p1}", { p1: snap.tableId }));
    }
  }

  private inviteModal(): void {
    const people = this.host.people();
    const scrim = document.createElement("div");
    scrim.className = "scrim";
    const modal = document.createElement("div");
    modal.className = "bl-invite";
    const head = document.createElement("header");
    const t = document.createElement("strong");
    t.textContent = tr("邀请谁来打台球");
    const x = button(tr("关闭"), "", () => {
      modal.remove();
      scrim.remove();
    });
    head.append(t, spacer(), x);
    const list = document.createElement("div");
    list.className = "bl-people";
    const chosen = new Set<string>();
    for (const p of people) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "bl-person";
      const dot = document.createElement("i");
      dot.className = p.online ? "on" : "off";
      const nm = document.createElement("span");
      nm.textContent = p.nickname;
      row.append(dot, nm);
      if (!p.online) row.classList.add("off");
      row.addEventListener("click", () => {
        if (chosen.has(p.nodeId)) chosen.delete(p.nodeId);
        else chosen.add(p.nodeId);
        row.classList.toggle("on", chosen.has(p.nodeId));
        go.disabled = !chosen.size;
        go.textContent = chosen.size ? tr("发给 {p1} 人", { p1: String(chosen.size) }) : tr("发送邀请");
      });
      list.append(row);
    }
    if (!people.length) {
      const empty = document.createElement("div");
      empty.className = "bl-empty";
      empty.textContent = tr("通讯录里还没人，先把好友加进来");
      list.append(empty);
    }
    const go = button(tr("发送邀请"), "pri", async () => {
      go.disabled = true;
      try {
        const out = await this.host.postJson<{ ok: boolean; sent: number; tableId: string }>(
          "/api/peer/billiard/invite",
          { to: [...chosen] },
        );
        this.host.toast(tr("已发给 {p1} 人 · 桌号 {p2}", { p1: String(out.sent), p2: out.tableId }));
        scrim.remove();
        modal.remove();
      } catch (err) {
        this.host.toast((err as Error).message);
        go.disabled = false;
      }
    });
    go.disabled = true;
    const foot = document.createElement("footer");
    foot.append(go);
    modal.append(head, list, foot);
    scrim.addEventListener("click", () => {
      scrim.remove();
      modal.remove();
    });
    this.root.append(scrim, modal);
  }

  // ── 输入与主循环 ─────────────────────────────────────────────────────

  private myTurn(): boolean {
    const snap = this.snap;
    if (!snap) return false;
    if (snap.practice) return snap.phase === "playing";
    return snap.phase === "playing" && snap.seat === snap.turn;
  }

  private bindPointer(): void {
    this.canvas.addEventListener("pointermove", (e) => {
      const p = this.view.toTable(e.clientX, e.clientY);
      this.pointer = p;
      if (this.ready()) this.table.aimAt(p.x, p.y);
    });
    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !this.ready()) return;
      const p = this.view.toTable(e.clientX, e.clientY);
      this.pointer = p;
      this.table.aimAt(p.x, p.y);
      this.holding = true;
      this.heldSince = performance.now();
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        /* 合成事件拿不到 capture，不影响蓄力 */
      }
      e.preventDefault();
    });
    this.canvas.addEventListener("pointerup", (e) => {
      if (!this.holding) return;
      this.holding = false;
      this.table.charge = 0;
      // 力度按按住时长算，不读 table.charge：后台标签里 rAF 不跑，靠它算会变成 0 力。
      const power = this.chargeNow();
      const p = this.view.toTable(e.clientX, e.clientY);
      const g = this.table.geo;
      if (p.x < g.left || p.x > g.right || p.y < g.top || p.y > g.bottom) return;
      void this.shoot(power);
    });
    this.canvas.addEventListener("pointerleave", () => {
      this.pointer = null;
    });
  }

  /** 蓄力值（1.5s 三角波，0→1→0），与画面上力度条同一个公式 */
  private chargeNow(): number {
    const phase = ((performance.now() - this.heldSince) / 1000 / 1.5) % 2;
    return 1 - Math.abs(phase - 1);
  }

  /** 可以瞄准/蓄力的唯一条件：轮到我了、没有在播的轨迹、不是「白球要手摆」 */
  private ready(): boolean {
    return this.myTurn() && !this.playing && this.table.phase === "ready";
  }

  private async shoot(power: number): Promise<void> {
    const snap = this.snap;
    if (!snap) return;
    const aim = this.table.aim;
    try {
      const out = await this.host.postJson<{ ok: boolean; state: BilliardSnapshot }>("/api/peer/billiard/shot", {
        power,
        aimX: aim.x,
        aimY: aim.y,
        rev: snap.rev,
      });
      this.apply(out.state);
    } catch (err) {
      this.host.toast((err as Error).message);
    }
  }

  private observeSize(): void {
    const fit = (): void => {
      const box = this.canvas.parentElement?.getBoundingClientRect();
      if (!box) return;
      // 台面恒定 2:1（与原版一致）：先按宽度铺满，再用视口高度封顶，避免画布高度把弹层撑破。
      // 高度必须正好是宽的一半 —— 差了就会有letterbox，玩家点到空白边上不出杆。
      let w = Math.max(320, Math.floor(box.width - 8));
      let h = Math.round(w / 2);
      const cap = Math.round(window.innerHeight * 0.58);
      if (h > cap) {
        h = cap;
        w = h * 2;
      }
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      this.view.resize(w, h);
    };
    const ro = new ResizeObserver(fit);
    if (this.canvas.parentElement) ro.observe(this.canvas.parentElement);
    // 先同步排一次：标签在后台时 rAF 会被暂停，只靠它的话重启回来是一张 300×150 的空白画布。
    fit();
    requestAnimationFrame(fit);
  }

  private frame(now: number): void {
    if (this.closed) return;
    this.step(now);
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  /** 一帧的全部动作：蓄力、播轨迹、画。后台标签里 rAF 不跑，apply() 会自己叫一次。 */
  private step(now: number): void {
    // 播放卡住的自愈：rAF 与轮询都可能在后台被暂停，超过轨迹总长就落到最后一帧，
    // 否则 playing 会永远是 true，回到前台也轮不到自己出杆。
    if (this.playing && this.track && now - this.trackAt > this.track.frames.length * this.track.frameMs + 400) {
      this.finishTrack(this.track);
    }
    if (this.holding && this.ready()) {
      this.table.charge = this.chargeNow();
      if (this.pointer) this.table.aimAt(this.pointer.x, this.pointer.y);
    }
    this.paintPower();
    if (this.playing && this.track) this.playTrack(now);
    this.view.draw(now);
  }

  /** 力度条只在按住时露面；松手后隐藏，避免看着一条停在半路的读数以为还没发出去。 */
  private paintPower(): void {
    const live = this.holding && this.ready();
    if (this.power.hidden === live) this.power.hidden = !live;
    if (!live) return;
    const pct = Math.round(Math.min(1, Math.max(0, this.table.charge)) * 100);
    this.powerFill.style.width = `${pct}%`;
    this.power.dataset.power = String(pct);
  }

  /** 把轨迹帧铺到本地球表上（帧间线性插值，20fps 看起来也不会一顿一顿） */
  private playTrack(now: number): void {
    const track = this.track;
    if (!track) return;
    this.table.phase = "rolling";
    const frames = track.frames;
    const elapsed = now - this.trackAt;
    const pos = elapsed / track.frameMs;
    const i = Math.floor(pos);
    if (i >= frames.length - 1) {
      this.finishTrack(track);
      return;
    }
    const a = frames[i];
    const b = frames[i + 1];
    const t = pos - i;
    const merged = a.map((v, k) => (k % 4 === 3 ? b[k] : v + (b[k] - v) * t));
    this.applyFrame(merged);
  }

  /** 轨迹放完：落到最后一帧、退出播放、台面回到 ready（少这一步就再也轮到不了自己出杆） */
  private finishTrack(track: ShotTrack): void {
    this.applyFrame(track.frames[track.frames.length - 1]);
    this.playing = false;
    this.track = null;
    this.table.phase = "ready";
  }

  private applyFrame(flat: number[]): void {
    const balls = this.table.balls;
    for (let i = 0; i < balls.length; i += 1) setBall(balls[i], flat, i * 4);
    setBall(this.table.white, flat, balls.length * 4);
  }
}

function setBall(ball: Ball, flat: number[], at: number): void {
  ball.x = flat[at];
  ball.y = flat[at + 1];
  ball.angle = flat[at + 2];
  ball.vx = 0;
  ball.vy = 0;
  ball.sunk = flat[at + 3] === 1;
}

function button(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `btn${cls ? ` ${cls}` : ""}`;
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
}

function spacer(): HTMLElement {
  const s = document.createElement("span");
  s.className = "grow";
  return s;
}

function prefersDark(): boolean {
  // 主题 token 在 theme-tokens.css 里，页面把 `data-theme` 挂在 <html> 上；判定只看底板亮度，
  // 不猜具体是哪一套（午夜蓝和深色都要深色台面）。
  const bg = getComputedStyle(document.body).backgroundColor;
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
  if (!m) return true;
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return (r * 299 + g * 587 + b * 114) / 1000 < 140;
}
