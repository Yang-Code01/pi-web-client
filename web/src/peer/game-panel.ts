import { tr } from "../i18n/index.ts";
import { canPlay, comboText, parseCombo } from "../../../peer/src/game/rules.ts";

/**
 * 游戏中心里「斗地主」这一页（D488）。
 *
 * 页面自己不碰远端：所有请求都打到本机桥的 `/api/peer/game/*`，桥再转给本机 peer，
 * 由本机 peer 出站去房主那台。权威状态永远在房主的 peer 进程里，这里拿到的只是快照。
 *
 * 轮询 500ms；`rev` 不变就不重画。自己出牌先在本地抹掉手牌（乐观回显），
 * 服务端回来的快照覆盖它。
 */

interface SeatView {
  seat: 0 | 1 | 2;
  nodeId: string;
  nickname: string;
  ready: boolean;
  auto: boolean;
  online: boolean;
  cardCount: number;
  score: number;
  isHost: boolean;
}

interface TableEvent {
  type: "emote" | "quick" | "join" | "leave" | "deal" | "landlord" | "bomb";
  from?: 0 | 1 | 2;
  to?: 0 | 1 | 2;
  seat?: 0 | 1 | 2;
  nickname?: string;
  id?: string;
  at: number;
}

export interface TableSnapshot {
  tableId: string;
  rev: number;
  roundId: string;
  phase: "room" | "bidding" | "playing" | "ended";
  host: string;
  seat: 0 | 1 | 2 | null;
  hand: number[];
  seats: SeatView[];
  turn: 0 | 1 | 2 | null;
  deadlineAt: number;
  landlord: 0 | 1 | 2 | null;
  bottom: number[] | null;
  grabs: number;
  multiplier: number;
  bidStage: "call" | "rob" | null;
  lastPlay: {
    seat: 0 | 1 | 2;
    cards: number[];
    combo: { kind: string; rank: number; size: number; chain: number };
  } | null;
  passCount: number;
  result: {
    landlord: 0 | 1 | 2;
    landlordWin: boolean;
    multiplier: number;
    unit: number;
    deltas: number[];
    spring: boolean;
    antiSpring: boolean;
  } | null;
  events: TableEvent[];
  now: number;
}

export interface GameInvite {
  tableId: string;
  token: string;
  host: string;
  hostName?: string;
}

export interface GamePanelHost {
  /** 点了邀请卡「加入牌桌」：把页面切到游戏页（面板自己不会 go 页面）。 */
  openGame(): void;
  contacts(): { nodeId: string; nickname: string; online: boolean }[];
  /** 群会话：邀请卡也能发到群里（D490「群聊同一条路」）。 */
  groups(): { id: string; name: string }[];
  nameOf(nodeId: string): string;
  toast(msg: string): void;
}

const POLL_MS = 500;
const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

const EMOTES = [
  { id: "smile", face: "😄", label: "笑一个" },
  { id: "cry", face: "😭", label: "哭给你看" },
  { id: "angry", face: "😠", label: "生气了" },
  { id: "thanks", face: "🤝", label: "谢啦" },
];

const QUICKS = [
  { id: "q0", text: "快点啊，等到花儿都谢了" },
  { id: "q1", text: "你的牌打得也太好了吧" },
  { id: "q2", text: "不要走，决战到天亮" },
  { id: "q3", text: "大家好，很高兴见到各位" },
  { id: "q4", text: "和你合作真是太愉快了" },
  { id: "q5", text: "再见了，我会想你们的" },
];

const SUITS = ["♠", "♥", "♣", "♦"];

/** 0..53 → 画牌用的字面。花色只影响颜色，不参与规则。 */
function faceOf(card: number): { label: string; suit: string; red: boolean; joker: boolean } {
  if (card === 52) return { label: tr("小王"), suit: "★", red: false, joker: true };
  if (card === 53) return { label: tr("大王"), suit: "★", red: true, joker: true };
  const rank = 3 + Math.floor(card / 4);
  const labels = ["3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "2"];
  const suit = card % 4;
  return { label: labels[rank - 3] ?? String(rank), suit: SUITS[suit]!, red: suit === 1 || suit === 3, joker: false };
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

export class GamePanel {
  private readonly host: GamePanelHost;
  private root: HTMLElement | null = null;
  private view: "hall" | "table" = "hall";
  private snap: TableSnapshot | null = null;
  /** 面板自己的根：paintMain 反复 replaceChildren 也不会把它抖掉。 */
  private readonly el: HTMLElement = h("div", "ddz-root");
  private scores: {
    total: number;
    recent: { delta: number; at: number; multiplier?: number; landlord?: boolean }[];
  } | null = null;
  private picked = new Set<number>();
  private invited = new Set<string>();
  private note = "";
  private busy = false;
  /** 按住不放的时候不重画（重画换节点会把这一下点击弄丢）。 */
  private pointerDown = false;
  private renderPending = false;
  private active = false;
  private pollTimer: number | null = null;
  private tickTimer: number | null = null;
  private renderedRev = -1;
  private offset = 0;
  private eventsSeen = new Set<string>();

  constructor(host: GamePanelHost) {
    this.host = host;
  }

  /** 只在「游戏」页可见时轮询（D488：心跳就是轮询本身）。 */
  setActive(on: boolean): void {
    if (this.active === on) return;
    this.active = on;
    if (on) {
      void this.refresh();
      if (this.pollTimer === null) this.pollTimer = window.setInterval(() => void this.refresh(), POLL_MS);
      if (this.tickTimer === null) this.tickTimer = window.setInterval(() => this.paintClock(), 250);
    } else {
      if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
      if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
      this.pollTimer = null;
      this.tickTimer = null;
    }
  }

  /** 从 `/game/state` 同步一次；404/410 = 现在没坐桌，回大厅。 */
  async refresh(): Promise<void> {
    const res = await this.api("/api/peer/game/state");
    if (res.status === 200 && res.data?.state) {
      const next = res.data.state as TableSnapshot;
      this.offset = next.now - Date.now();
      const changed = next.rev !== this.snap?.rev || this.view !== "table";
      this.snap = next;
      this.view = "table";
      if (changed) this.render();
      return;
    }
    if (res.status === 404 || res.status === 410) {
      if (this.view !== "hall" || this.snap) {
        this.snap = null;
        this.view = "hall";
        this.picked.clear();
        this.render();
      } else if (!this.scores) {
        void this.loadScores();
      }
      return;
    }
    if (res.status !== 0) this.note = res.data?.error ?? tr("牌桌请求失败（{p1}）", { p1: String(res.status) });
  }

  private async loadScores(): Promise<void> {
    const res = await this.api("/api/peer/game/scores");
    if (res.status === 200) this.scores = res.data;
    this.render();
  }

  async openTable(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const res = await this.api("/api/peer/game/open", {});
    this.busy = false;
    if (res.status !== 200) {
      this.host.toast(res.data?.error ?? tr("开桌失败"));
      return;
    }
    await this.refresh();
  }

  async closeTable(): Promise<void> {
    const sure = window.confirm(tr("关掉牌桌？局中关桌这一局就作废了"));
    if (!sure) return;
    const res = await this.api("/api/peer/game/close", {});
    if (res.status !== 200) this.host.toast(res.data?.error ?? tr("关桌失败"));
    this.snap = null;
    this.view = "hall";
    await this.refresh();
    void this.loadScores();
  }

  async leaveTable(): Promise<void> {
    const res = await this.api("/api/peer/game/leave", {});
    if (res.status !== 200) this.host.toast(res.data?.error ?? tr("离开失败"));
    this.snap = null;
    this.view = "hall";
    await this.refresh();
    void this.loadScores();
  }

  /** 点别人的邀请卡：直接进这张桌（D490 的「加入」）。 */
  async join(invite: GameInvite): Promise<void> {
    if (
      this.snap &&
      this.snap.tableId !== invite.tableId &&
      !window.confirm(tr("你已经在一张桌上了，离开当前这张去新的？"))
    ) {
      return;
    }
    const res = await this.api("/api/peer/game/join", invite);
    if (res.status !== 200) {
      this.host.toast(res.data?.error ?? tr("这张桌进不去"));
      return;
    }
    this.snap = res.data.state;
    this.view = "table";
    // 从聊天里的邀请卡点进来时页面还在「消息」上：切过去再画。
    this.host.openGame();
    if (this.el.isConnected) this.render();
  }

  async act(act: Record<string, unknown>, optimistic?: (snap: TableSnapshot) => void): Promise<void> {
    if (!this.snap) return;
    if (this.busy) {
      // 上一次请求还没回来：别把这一下吞掉 —— 等它回来再发一次，服务端的 rev 兜住重复。
      window.setTimeout(() => void this.act(act, optimistic), 120);
      return;
    }
    const before = this.snap;
    if (optimistic) {
      const copy = structuredClone(before);
      optimistic(copy);
      copy.rev = before.rev + 1;
      this.snap = copy;
      this.renderedRev = -1;
      this.render();
    }
    this.busy = true;
    // 409「状态落后」：服务端把最新快照一起回来了，拿它重放 —— 三个人几乎同时点准备时，
    // 后点的那个必被前一个人的操作挤掉；一次不够，别人还可能再动一次。
    let res: { status: number; data: any } = { status: 0, data: {} };
    const round = before.roundId;
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await this.api("/api/peer/game/act", {
        act,
        rev: attempt === 0 ? before.rev : (res.data.state?.rev ?? before.rev),
        roundId: round,
      });
      if (res.status !== 409 || !res.data?.state) break;
      this.snap = res.data.state;
      if (res.data.state.roundId !== round) break; // 换局了就不重放
      if (attempt < 3) await sleep(40 * (attempt + 1));
    }
    this.busy = false;
    if (res.status === 200 && res.data?.state) {
      this.offset = res.data.state.now - Date.now();
      this.snap = res.data.state;
      this.picked.clear();
      this.render();
      return;
    }
    // 409 可能是「状态落后」（带最新快照）或「这一局结束了」；都按服务端那份回滚乐观改动。
    this.snap = res.data?.state ?? before;
    this.renderedRev = -1;
    this.host.toast(res.data?.error ?? tr("这一手没生效"));
    this.render();
  }

  private async invitePeople(): Promise<void> {
    if (!this.invited.size) return;
    const res = await this.api("/api/peer/game/invite", { to: [...this.invited] });
    if (res.status !== 200) {
      this.host.toast(res.data?.error ?? tr("邀请没发出去"));
      return;
    }
    this.invited.clear();
    this.host.toast(tr("邀请卡已经发出去了"));
  }

  private async api(path: string, body?: unknown): Promise<{ status: number; data: any }> {
    try {
      const res = await fetch(path, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      return { status: res.status, data };
    } catch {
      return { status: 0, data: { error: tr("连不上本机的内网通") } };
    }
  }

  /** 聊天里的邀请卡（D490）：旧版本看到的是 `text`，这边认出 `game` 就画成卡片。 */
  inviteCard(invite: GameInvite, fromName: string, mine: boolean): HTMLElement {
    const card = h("div", "ddz-invite");
    const head = h("div", "ddz-invite-h");
    head.append(h("span", "ddz-invite-ico", "🃏"), h("strong", "", tr("斗地主邀请")));
    card.append(head);
    card.append(
      h("div", "ddz-invite-t", mine ? tr("你邀请大家来打斗地主") : tr("{p1} 邀请你来打斗地主", { p1: fromName })),
    );
    const meta = h("div", "ddz-invite-m", tr("桌号 {p1}", { p1: invite.tableId }));
    card.append(meta);
    const join = h("button", "btn pri", tr("加入牌桌")) as HTMLButtonElement;
    join.type = "button";
    join.addEventListener("click", () => void this.join(invite));
    card.append(join);
    return card;
  }

  mount(host: HTMLElement): void {
    // paintMain 每次状态轮询都会调一次；已经挂上就别重画（选牌会被抖掉）。
    if (this.el.isConnected) {
      this.paintClock();
      return;
    }
    host.replaceChildren(this.el);
    this.root = this.el;
    this.el.addEventListener("pointerdown", () => {
      this.pointerDown = true;
    });
    const up = () => {
      this.pointerDown = false;
    };
    this.el.addEventListener("pointerup", up);
    this.el.addEventListener("pointercancel", up);
    this.render();
  }

  private render(): void {
    if (!this.root) return;
    // 重画会换掉按钮节点：手指/鼠标还没松开的这一下会跟着没（点不中）。
    // 按住期间先记下来，松手后再画。
    if (this.pointerDown) {
      if (!this.renderPending) {
        this.renderPending = true;
        window.setTimeout(() => {
          this.renderPending = false;
          this.render();
        }, 160);
      }
      return;
    }
    this.renderedRev = this.snap?.rev ?? -1;
    this.root.replaceChildren();
    if (this.view === "table" && this.snap) {
      this.root.append(this.renderTable(this.snap));
      return;
    }
    this.root.append(this.renderHall());
  }

  // ---------------------------------------------------------------- 大厅

  private renderHall(): HTMLElement {
    const wrap = h("div", "ddz-hall");
    const head = h("div", "ddz-head");
    head.append(h("h2", "", tr("游戏中心")), h("span", "ddz-sub", tr("同一局域网里就能一起玩")));
    wrap.append(head);

    const grid = h("div", "ddz-games");
    const card = h("div", "ddz-game");
    const art = h("div", "ddz-art");
    for (const [i, text] of ["♠A", "♥K", "♣Q"].entries()) {
      const c = h("span", "ddz-mini", text);
      c.style.setProperty("--i", String(i));
      art.append(c);
    }
    card.append(art);
    card.append(h("div", "ddz-game-name", tr("斗地主")));
    card.append(h("div", "ddz-game-desc", tr("三人一桌，叫地主、抢地主，春天翻倍")));
    const go = h("button", "btn pri", tr("开一张桌")) as HTMLButtonElement;
    go.type = "button";
    go.disabled = this.busy;
    go.addEventListener("click", () => void this.openTable());
    card.append(go);
    grid.append(card);
    wrap.append(grid);

    wrap.append(this.renderScores());
    return wrap;
  }

  private renderScores(): HTMLElement {
    const box = h("div", "ddz-scores");
    box.append(h("div", "ddz-scores-h", tr("我的成绩（这台机器）")));
    if (!this.scores) {
      box.append(h("div", "ddz-muted", tr("还没有成绩")));
      return box;
    }
    const total = h("div", "ddz-total");
    total.append(h("strong", "", String(this.scores.total)), h("span", "", tr("总分")));
    box.append(total);
    if (!this.scores.recent.length) {
      box.append(h("div", "ddz-muted", tr("打一局之后这里会出现最近的对局")));
      return box;
    }
    const list = h("ul", "ddz-recent");
    for (const row of this.scores.recent.slice(0, 8)) {
      const li = h("li", row.delta >= 0 ? "win" : "lose");
      li.append(h("span", "d", row.delta >= 0 ? `+${row.delta}` : String(row.delta)));
      const role = row.landlord === undefined ? "" : row.landlord ? tr("地主") : tr("农民");
      li.append(
        h(
          "span",
          "m",
          [role, row.multiplier ? tr("×{p1}", { p1: String(row.multiplier) }) : ""].filter(Boolean).join(" "),
        ),
      );
      li.append(h("span", "t", new Date(row.at).toLocaleString()));
      list.append(li);
    }
    box.append(list);
    return box;
  }

  // ---------------------------------------------------------------- 牌桌

  private renderTable(snap: TableSnapshot): HTMLElement {
    const wrap = h("div", "ddz-table");
    const me = snap.seat;

    const bar = h("div", "ddz-bar");
    const left = h("div", "ddz-bar-l");
    left.append(h("strong", "", tr("斗地主")), h("span", "ddz-tid", tr("桌号 {p1}", { p1: snap.tableId })));
    left.append(h("span", "ddz-mult", tr("倍数 ×{p1}", { p1: String(snap.multiplier) })));
    bar.append(left);
    const actions = h("div", "ddz-bar-r");
    if (snap.seat !== null && snap.seats[snap.seat]?.isHost && snap.phase !== "playing") {
      actions.append(this.btn(tr("关桌"), "btn", () => void this.closeTable()));
    }
    actions.append(this.btn(tr("离开"), "btn", () => void this.leaveTable()));
    bar.append(actions);
    wrap.append(bar);

    wrapper: {
      const seats = h("div", "ddz-seats");
      for (const s of snap.seats) seats.append(this.renderSeat(s, snap));
      wrap.append(seats);
    }

    const mid = h("div", "ddz-mid");
    if (snap.bottom) {
      const bottom = h("div", "ddz-bottom");
      bottom.append(h("span", "ddz-label", tr("底牌")));
      for (const card of snap.bottom) bottom.append(this.cardEl(card, false));
      mid.append(bottom);
    }
    if (snap.lastPlay) {
      const last = h("div", "ddz-last");
      const who = snap.seats[snap.lastPlay.seat];
      last.append(h("span", "ddz-label", tr("{p1}：", { p1: who?.nickname ?? "" })));
      for (const card of snap.lastPlay.cards) last.append(this.cardEl(card, false));
      mid.append(last);
    } else if (snap.phase === "playing") {
      mid.append(h("div", "ddz-muted", tr("这一轮还没人出牌")));
    }
    const clock = h("div", "ddz-turn");
    mid.append(clock);
    wrap.append(mid);

    if (snap.phase === "ended" && snap.result) {
      wrap.append(this.renderResult(snap));
    }

    wrap.append(this.renderControls(snap, me));

    const hand = h("div", "ddz-hand");
    for (const card of snap.hand) {
      const el = this.cardEl(card, true);
      if (this.picked.has(card)) el.classList.add("on");
      el.addEventListener("click", () => {
        if (this.picked.has(card)) this.picked.delete(card);
        else this.picked.add(card);
        this.render();
      });
      hand.append(el);
    }
    wrap.append(hand);

    wrap.append(this.renderChatter(snap));
    window.setTimeout(() => this.paintClock(), 0);
    return wrap;
  }

  private renderSeat(s: SeatView, snap: TableSnapshot): HTMLElement {
    const el = h("div", `ddz-seat${snap.turn === s.seat ? " turn" : ""}${snap.seat === s.seat ? " me" : ""}`);
    if (!s.nodeId) {
      el.classList.add("empty");
      el.append(h("div", "ddz-av", "?"), h("div", "ddz-nm", tr("空座位")));
      return el;
    }
    el.append(h("div", "ddz-av", s.nickname.slice(0, 1)));
    const nm = h("div", "ddz-nm");
    nm.append(h("span", "", s.nickname || s.nodeId.slice(0, 6)));
    if (s.isHost) nm.append(h("span", "ddz-badge", tr("房主")));
    if (snap.landlord === s.seat) nm.append(h("span", "ddz-badge lord", tr("地主")));
    if (s.auto) nm.append(h("span", "ddz-badge auto", tr("托管")));
    if (!s.online) nm.append(h("span", "ddz-badge off", tr("离线")));
    el.append(nm);
    const info = h("div", "ddz-seat-info");
    info.append(h("span", "", tr("剩 {p1} 张", { p1: String(s.cardCount) })));
    info.append(h("span", "", tr("{p1} 分", { p1: String(s.score) })));
    if (s.ready) info.append(h("span", "ok", tr("已准备")));
    el.append(info);
    return el;
  }

  private renderResult(snap: TableSnapshot): HTMLElement {
    if (!snap.result || snap.seat === null) return h("div", "");
    const r = snap.result;
    const me = snap.seat;
    const delta = r.deltas[me] ?? 0;
    const win = (r.landlordWin && me === r.landlord) || (!r.landlordWin && me !== r.landlord);
    const box = h("div", `ddz-result ${win ? "win" : "lose"}`);
    box.append(h("div", "ddz-result-h", win ? tr("这局赢了") : tr("这局输了")));
    const bits: string[] = [tr("倍数 ×{p1}", { p1: String(r.multiplier) })];
    if (r.spring) bits.push(tr("春天"));
    if (r.antiSpring) bits.push(tr("反春"));
    box.append(h("div", "ddz-muted", bits.join(" · ")));
    box.append(h("div", "ddz-delta", delta >= 0 ? `+${delta}` : String(delta)));
    return box;
  }

  private renderControls(snap: TableSnapshot, me: 0 | 1 | 2 | null): HTMLElement {
    const bar = h("div", "ddz-controls");
    if (me === null) {
      bar.append(h("div", "ddz-muted", tr("你不在座位上")));
      return bar;
    }
    const mine = snap.seats[me];
    if (snap.phase === "room" || snap.phase === "ended") {
      const ready = this.btn(
        mine?.ready ? tr("取消准备") : tr("准备"),
        mine?.ready ? "btn" : "btn pri",
        () => void this.act({ kind: "ready", on: !mine?.ready }),
      );
      bar.append(ready);
      if (mine?.isHost) {
        bar.append(this.btn(tr("邀请好友"), "btn", () => this.inviteModal()));
        if (this.invited.size)
          bar.append(h("span", "ddz-muted", tr("已勾 {p1} 人待邀请", { p1: String(this.invited.size) })));
      }
      return bar;
    }
    if (snap.phase === "bidding") {
      if (snap.turn !== me) {
        bar.append(h("div", "ddz-muted", tr("等别人叫牌…")));
        return bar;
      }
      const calling = snap.bidStage !== "rob";
      bar.append(
        this.btn(
          calling ? tr("叫地主") : tr("抢地主"),
          "btn pri",
          () => void this.act(calling ? { kind: "call", yes: true } : { kind: "rob", yes: true }),
        ),
      );
      bar.append(
        this.btn(
          tr("不叫"),
          "btn",
          () => void this.act(calling ? { kind: "call", yes: false } : { kind: "rob", yes: false }),
        ),
      );
      return bar;
    }
    // 出牌阶段
    if (snap.turn !== me) {
      bar.append(h("div", "ddz-muted", tr("等别人出牌…")));
      return bar;
    }
    const picked = [...this.picked];
    const prev = snap.lastPlay && snap.lastPlay.seat !== me ? (snap.lastPlay.combo as any) : null;
    const combo = picked.length ? canPlay(picked, prev) : null;
    if (picked.length) {
      bar.append(h("span", "ddz-picked", combo ? comboText(combo) : tr("这不是一手合法的牌")));
    }
    const play = this.btn(tr("出牌"), "btn pri", () => {
      const cards = [...this.picked];
      void this.act({ kind: "play", cards }, (copy) => {
        copy.hand = copy.hand.filter((c) => !cards.includes(c));
        copy.lastPlay = copy.lastPlay;
      });
      this.picked.clear();
    });
    play.disabled = !combo;
    bar.append(play);
    if (prev) bar.append(this.btn(tr("不出"), "btn", () => void this.act({ kind: "pass" })));
    bar.append(this.emoteMenu());
    return bar;
  }

  private emoteMenu(): HTMLElement {
    const wrap = h("div", "ddz-emotes");
    for (const em of EMOTES) {
      const b = this.btn(em.face, "btn mini", () => void this.act({ kind: "emote", to: this.nextSeat(), id: em.id }));
      b.title = tr(em.label);
      wrap.append(b);
    }
    const quick = h("select", "ddz-quick") as HTMLSelectElement;
    quick.append(new Option(tr("快捷语…"), ""));
    for (const q of QUICKS) quick.append(new Option(tr(q.text), q.id));
    quick.addEventListener("change", () => {
      if (quick.value) void this.act({ kind: "quick", id: quick.value });
      quick.value = "";
    });
    wrap.append(quick);
    return wrap;
  }

  private nextSeat(): 0 | 1 | 2 {
    const me = this.snap?.seat ?? 0;
    return ((me + 1) % 3) as 0 | 1 | 2;
  }

  private inviteModal(): void {
    const people = this.host.contacts().filter((c) => !this.snap?.seats.some((s) => s.nodeId === c.nodeId));
    const chats = this.host.groups();
    if (!people.length && !chats.length) {
      this.host.toast(tr("通讯录里没有能邀请的人"));
      return;
    }
    // 不用主界面的模态框：这里只是一串勾选框，用 details 展开更轻。
    const existing = document.querySelector(".ddz-invite-pop");
    existing?.remove();
    const pop = h("div", "ddz-invite-pop");
    for (const p of people) {
      const row = h("label", "ddz-invite-row");
      const box = h("input") as HTMLInputElement;
      box.type = "checkbox";
      box.checked = this.invited.has(p.nodeId);
      box.addEventListener("change", () => {
        if (box.checked) this.invited.add(p.nodeId);
        else this.invited.delete(p.nodeId);
      });
      row.append(
        box,
        h("span", "", p.nickname || p.nodeId.slice(0, 6)),
        h("span", "ddz-muted", p.online ? tr("在线") : tr("离线")),
      );
      pop.append(row);
    }
    if (chats.length) {
      pop.append(h("div", "ddz-invite-h", tr("群聊")));
      for (const g of chats) {
        const row = h("label", "ddz-invite-row");
        const box = h("input") as HTMLInputElement;
        box.type = "checkbox";
        box.checked = this.invited.has(g.id);
        box.addEventListener("change", () => {
          if (box.checked) this.invited.add(g.id);
          else this.invited.delete(g.id);
        });
        row.append(box, h("span", "", g.name || g.id.slice(0, 6)));
        pop.append(row);
      }
    }
    const foot = h("div", "ddz-invite-foot");
    foot.append(this.btn(tr("取消"), "btn", () => pop.remove()));
    foot.append(
      this.btn(tr("发邀请"), "btn pri", () => {
        pop.remove();
        void this.invitePeople().then(() => this.render());
      }),
    );
    pop.append(foot);
    this.root?.append(pop);
  }

  private renderChatter(snap: TableSnapshot): HTMLElement {
    const box = h("div", "ddz-chatter");
    const seen: TableEvent[] = [];
    for (const ev of snap.events) {
      const key = `${ev.type}:${ev.at}:${ev.from ?? ""}:${ev.id ?? ""}`;
      const fresh = !this.eventsSeen.has(key);
      this.eventsSeen.add(key);
      if (ev.type === "emote" || ev.type === "quick") {
        const line = h("div", "ddz-chat");
        if (ev.type === "emote") {
          const em = EMOTES.find((x) => x.id === ev.id);
          const seat = snap.seats[ev.from ?? 0];
          line.textContent = `${seat?.nickname ?? ""} ${em?.face ?? "🙂"}`;
        } else {
          const q = QUICKS.find((x) => x.id === ev.id);
          const seat = snap.seats[ev.from ?? 0];
          line.textContent = tr("{p1}：{p2}", { p1: seat?.nickname ?? "", p2: q ? tr(q.text) : "" });
        }
        if (fresh) line.classList.add("fresh");
        seen.push(ev);
        box.append(line);
      }
    }
    if (!seen.length) box.append(h("div", "ddz-muted", tr("牌桌上的表情和快捷语只出现在这里，不进聊天记录")));
    return box;
  }

  private cardEl(card: number, clickable: boolean): HTMLElement {
    const f = faceOf(card);
    const el = h("div", `ddz-card${f.red ? " red" : ""}${f.joker ? " joker" : ""}${clickable ? " pickable" : ""}`);
    el.append(h("span", "r", f.label));
    el.append(h("span", "s", f.suit));
    return el;
  }

  private btn(text: string, cls: string, run: () => void): HTMLButtonElement {
    const b = h("button", cls, text) as HTMLButtonElement;
    b.type = "button";
    b.addEventListener("click", run);
    return b;
  }

  /** 倒计时只改一行字，不整块重画（500ms 一次重画会把选中的牌抖掉）。 */
  private paintClock(): void {
    const el = this.root?.querySelector(".ddz-turn");
    if (!el || !this.snap) return;
    const snap = this.snap;
    const box = el as HTMLElement;
    if (snap.phase !== "bidding" && snap.phase !== "playing") {
      box.textContent = snap.phase === "room" ? tr("等三个人都准备好") : "";
      return;
    }
    const left = Math.max(0, Math.ceil((snap.deadlineAt - (Date.now() + this.offset)) / 1000));
    const who = snap.turn === null ? null : snap.seats[snap.turn];
    const mine = snap.seat !== null && snap.turn === snap.seat;
    box.textContent = who ? `${mine ? tr("轮到你") : `${who.nickname} ${tr("出牌中")}`} · ${left}s` : `${left}s`;
  }
}
