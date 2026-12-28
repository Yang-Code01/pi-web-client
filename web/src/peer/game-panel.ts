import { tr } from "../i18n/index.ts";
import { GAME_ENTRY_OPEN } from "./game-entry.ts";
import { TableView } from "./game-table.ts";
import type { TableSnapshot } from "./game-types.ts";

/**
 * 游戏中心里「斗地主」这一页（D510）。
 *
 * 页面自己不碰远端：所有请求都打到本机桥的 `/api/peer/game/*`，桥再转给本机 peer，
 * 由本机 peer 出站去房主那台。权威状态永远在房主的 peer 进程里，这里拿到的只是快照。
 *
 * 大厅与邀请卡在这里画；牌桌交给 `TableView`（它就地更新，轮询不重建 DOM）。
 * 轮询 500ms；`rev` 不变就不重画。自己出牌先在本地抹掉手牌（乐观回显），
 * 服务端回来的快照覆盖它。
 */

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
  /** 群会话：邀请卡也能发到群里（D510「群聊同一条路」）。 */
  groups(): { id: string; name: string }[];
  nameOf(nodeId: string): string;
  toast(msg: string): void;
}

const POLL_MS = 500;
const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** 桥回的 JSON 在边界收成 unknown：形状由各端点决定，用的地方各查各的。 */
interface ApiReply {
  status: number;
  data: unknown;
}

interface ScoresView {
  total: number;
  recent: { delta: number; at: number; multiplier?: number; landlord?: boolean }[];
}

/** 桥回的 JSON 值：结构不定（各端点自己约定），取值时按 JSON 的几种形状收窄。 */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function pick(data: unknown, key: string): JsonValue | undefined {
  return data && typeof data === "object" ? (data as Record<string, JsonValue>)[key] : undefined;
}

/** 服务端快照（含 409 一起带回来的那份）：形状由 `TableSnapshot` 描述，端点保证。 */
function snapOf(data: unknown): TableSnapshot | null {
  const state = pick(data, "state");
  if (!state || typeof state !== "object" || Array.isArray(state)) return null;
  // SAFETY: 快照是本仓库 peer 的 /game/* 端点自己序列化的，形状就是 TableSnapshot；
  // 这里只确认「是个对象」，逐字段校验等于把服务端的规则抄一遍。
  return state as unknown as TableSnapshot;
}

function textOf(data: unknown, key: string): string {
  const value = pick(data, key);
  return typeof value === "string" ? value : "";
}

/** 成绩视图（总分 + 最近几局）：缺字段就当空，页面别因为一个字段挂了。 */
function scoresOf(data: unknown): ScoresView {
  const total = Number(pick(data, "total"));
  const recent = pick(data, "recent");
  return {
    total: Number.isFinite(total) ? total : 0,
    recent: Array.isArray(recent) ? (recent as ScoresView["recent"]) : [],
  };
}

export class GamePanel {
  private readonly host: GamePanelHost;
  private root: HTMLElement | null = null;
  private view: "hall" | "table" = "hall";
  private mode: "hall" | "table" | null = null;
  /** 大厅只在内容真的变了时才重建：500ms 一次 replaceChildren 会让按钮点不中、动画一直重播。 */
  private hallKey = "";
  private snap: TableSnapshot | null = null;
  /** 面板自己的根：paintMain 反复 replaceChildren 也不会把它抖掉。 */
  private readonly el: HTMLElement = h("div", "ddz-root");
  private scores: ScoresView | null = null;
  private picked = new Set<number>();
  private invited = new Set<string>();
  private busy = false;
  /** 按住不放的时候不重画（重画换节点会把这一下点击弄丢）。 */
  private pointerDown = false;
  private renderPending = false;
  private active = false;
  private pollTimer: number | null = null;
  private tickTimer: number | null = null;
  private offset = 0;
  private table: TableView | null = null;
  /** 在途 state 请求的序号：慢的那条回来时不许盖掉新的（rev 会回退、手牌闪一下）。 */
  private reqSeq = 0;

  constructor(host: GamePanelHost) {
    this.host = host;
    // 监听挂在面板自己的根上，只注册一次：mount() 会在换壳（窗口变窄）时被再调一次，
    // 写在那里就会一层层叠加回调。
    this.el.addEventListener("pointerdown", () => {
      this.pointerDown = true;
    });
    // 松手挂在 window 上：在大厅里按下、拖到面板外（导航栏 / 聊天列）再松，
    // el 收不到 pointerup，pointerDown 就永久是 true，之后大厅再也不重画（评审 #13）。
    const up = () => {
      this.pointerDown = false;
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    // 切窗口 / 切标签回来：布局可能是在「隐藏」或另一个尺寸下画的，回到前台时重铺一次。
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      this.table?.relayout();
      if (this.active) void this.refresh();
    });
  }

  /** 只在「游戏」页可见时轮询（D510：心跳就是轮询本身）。 */
  setActive(on: boolean): void {
    if (this.active === on) return;
    this.active = on;
    if (on) {
      void this.refresh();
      this.pollTimer ??= window.setInterval(() => void this.refresh(), POLL_MS);
      this.tickTimer ??= window.setInterval(() => this.paintClock(), 250);
      // 在别的页上待着的时候窗口可能被拉过：回来先按新尺寸重铺手牌。
      this.table?.relayout();
    } else {
      if (this.pollTimer !== null) window.clearInterval(this.pollTimer);
      if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
      this.pollTimer = null;
      this.tickTimer = null;
    }
  }

  /** 从 `/game/state` 同步一次；404/410 = 现在没坐桌，回大厅。 */
  async refresh(): Promise<void> {
    const seq = ++this.reqSeq;
    const res = await this.api("/api/peer/game/state");
    if (seq !== this.reqSeq) return;
    const synced = snapOf(res.data);
    if (res.status === 200 && synced) {
      const next = synced;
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
  }

  private async loadScores(): Promise<void> {
    const res = await this.api("/api/peer/game/scores");
    if (res.status === 200) this.scores = scoresOf(res.data);
    this.render();
  }

  async openTable(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const res = await this.api("/api/peer/game/open", {});
    this.busy = false;
    if (res.status !== 200) {
      this.host.toast(textOf(res.data, "error") || tr("开桌失败"));
      return;
    }
    await this.refresh();
  }

  async closeTable(): Promise<void> {
    const sure = window.confirm(tr("关掉牌桌？局中关桌这一局就作废了"));
    if (!sure) return;
    const res = await this.api("/api/peer/game/close", {});
    if (res.status !== 200) this.host.toast(textOf(res.data, "error") || tr("关桌失败"));
    this.picked.clear();
    this.snap = null;
    this.view = "hall";
    await this.refresh();
    void this.loadScores();
  }

  async leaveTable(): Promise<void> {
    const res = await this.api("/api/peer/game/leave", {});
    if (res.status !== 200) this.host.toast(textOf(res.data, "error") || tr("离开失败"));
    // 选中的牌是上一张桌的：不清掉，下一张桌会拿手里没有的牌去出。
    this.picked.clear();
    this.snap = null;
    this.view = "hall";
    await this.refresh();
    void this.loadScores();
  }

  /** 点别人的邀请卡：直接进这张桌（D510 的「加入」）。 */
  async join(invite: GameInvite): Promise<void> {
    if (
      this.snap &&
      this.snap.tableId !== invite.tableId &&
      !window.confirm(tr("你已经在一张桌上了，离开当前这张去新的？"))
    ) {
      return;
    }
    const res = await this.api("/api/peer/game/join", invite);
    const joined = snapOf(res.data);
    if (res.status !== 200 || !joined) {
      this.host.toast(textOf(res.data, "error") || tr("这张桌进不去"));
      return;
    }
    this.snap = joined;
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
    if (optimistic) this.applyOptimistic(before, optimistic);
    this.busy = true;
    const res = await this.sendAct(act, before);
    this.busy = false;
    this.settleAct(res, before);
  }

  /** 自己这一手先在本地抹掉（乐观回显），服务端回来的快照会覆盖它。 */
  private applyOptimistic(before: TableSnapshot, optimistic: (snap: TableSnapshot) => void): void {
    const copy = structuredClone(before);
    optimistic(copy);
    copy.rev = before.rev + 1;
    this.snap = copy;
    this.render();
  }

  /**
   * 发这一手。409「状态落后」时服务端把最新快照一起回来了，拿它重放 —— 三个人几乎同时点准备时，
   * 后点的那个必被前一个人的操作挤掉；一次不够，别人还可能再动一次。
   */
  private async sendAct(act: Record<string, unknown>, before: TableSnapshot): Promise<ApiReply> {
    let res: ApiReply = { status: 0, data: {} };
    const round = before.roundId;
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await this.api("/api/peer/game/act", {
        act,
        rev: attempt === 0 ? before.rev : (snapOf(res.data)?.rev ?? before.rev),
        roundId: round,
      });
      const latest = snapOf(res.data);
      if (res.status !== 409 || !latest) break;
      this.snap = latest;
      if (latest.roundId !== round) break; // 换局了就不重放
      if (attempt < 3) await sleep(40 * (attempt + 1));
    }
    return res;
  }

  /** 收尾：200 就吃服务端那份；否则回滚乐观改动并提示（409 可能是落后，也可能是这局结束了）。 */
  private settleAct(res: ApiReply, before: TableSnapshot): void {
    const accepted = snapOf(res.data);
    if (res.status === 200 && accepted) {
      this.offset = accepted.now - Date.now();
      this.snap = accepted;
      this.picked.clear();
      this.render();
      return;
    }
    this.snap = snapOf(res.data) ?? before;
    this.host.toast(textOf(res.data, "error") || tr("这一手没生效"));
    this.render();
  }

  private async invitePeople(): Promise<void> {
    if (!this.invited.size) return;
    const res = await this.api("/api/peer/game/invite", { to: [...this.invited] });
    if (res.status !== 200) {
      this.host.toast(textOf(res.data, "error") || tr("邀请没发出去"));
      return;
    }
    this.invited.clear();
    // 部分失败也要说：房主看到「已发出」会以为勾的人都收到了。
    const failed = Array.isArray((res.data as { failed?: unknown } | null)?.failed)
      ? (res.data as { failed: unknown[] }).failed.length
      : 0;
    this.host.toast(failed ? tr("邀请卡发出去了，有 {p1} 个没送到", { p1: String(failed) }) : tr("邀请卡已经发出去了"));
  }

  private async api(path: string, body?: unknown): Promise<ApiReply> {
    try {
      const res = await fetch(path, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data: unknown = await res.json().catch(() => ({}));
      return { status: res.status, data };
    } catch {
      return { status: 0, data: { error: tr("连不上本机的内网通") } };
    }
  }

  /** 聊天里的邀请卡（D510）：旧版本看到的是 `text`，这边认出 `game` 就画成卡片。 */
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
    const join = h("button", "btn pri", tr("加入牌桌"));
    join.type = "button";
    if (GAME_ENTRY_OPEN) join.addEventListener("click", () => void this.join(invite));
    else join.disabled = true;
    card.append(join);
    return card;
  }

  mount(host: HTMLElement): void {
    // paintMain 每次状态轮询都会调一次；已经挂在这个容器里就别重画（选牌会被抖掉）。
    // 判「挂在谁身上」而不是 isConnected：窗口变窄时内网通会换一套壳，旧的 SECTION
    // 还连着文档、只是不再显示，isConnected 会一直是 true，牌桌就跟着旧壳一起消失。
    if (this.el.parentElement === host) {
      this.paintClock();
      this.table?.relayout();
      return;
    }
    host.replaceChildren(this.el);
    this.root = this.el;
    this.render();
    this.table?.relayout();
  }

  private render(): void {
    if (!this.root) return;
    if (this.view === "table" && this.snap) {
      const view = this.tableView();
      if (this.mode !== "table") {
        this.root.replaceChildren(view.el);
        this.mode = "table";
        this.hallKey = "";
      }
      // 牌桌是差量更新的（不换节点），按住期间也可以画：选牌当场就能看到。
      view.update(this.snap);
      return;
    }
    // 大厅是整块 replaceChildren：重画会换掉按钮节点，手指/鼠标还没松开的这一下
    // 会跟着没（点不中）。所以只在按住期间把这一下拖到松手后。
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
    this.table = null;
    this.mode = "hall";
    const key = `${this.scores?.recent.length ?? 0}|${this.scores?.total ?? 0}|${this.invited.size}|${this.view}`;
    if (key === this.hallKey) return;
    this.hallKey = key;
    this.root.replaceChildren(this.renderHall());
  }

  /** 牌桌视图只建一次：它自己缓存手牌节点，重建就等于把动画和选牌都抖掉。 */
  private tableView(): TableView {
    if (this.table) return this.table;
    this.table = new TableView({
      act: (act, optimistic) => void this.act(act, optimistic),
      leave: () => void this.leaveTable(),
      close: () => void this.closeTable(),
      invite: () => this.inviteModal(),
      toast: (msg) => this.host.toast(msg),
      picked: this.picked,
      setPicked: (cards) => {
        this.picked.clear();
        for (const card of cards) this.picked.add(card);
        // 只是选中的牌变了：只切 `.sel` 与按钮，不整桌重画。拖动连选时每划过一张都会走这里，
        // 整桌重画会把手牌节点重新量一遍、动画重启，手感就是「胶黏」。
        if (this.table) this.table.refreshPicked();
        else this.render();
      },
      serverNow: () => Date.now() + this.offset,
    });
    return this.table;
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
    const go = h("button", "btn pri", tr("开一张桌"));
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

  // ---------------------------------------------------------------- 邀请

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
      const box = h("input");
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
        const box = h("input");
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

  private btn(text: string, cls: string, run: () => void): HTMLButtonElement {
    const b = h("button", cls, text);
    b.type = "button";
    b.addEventListener("click", run);
    return b;
  }

  /** 倒计时交给牌桌视图（它只改那一行字，不整块重画）。 */
  private paintClock(): void {
    this.table?.paintClock();
  }
}
