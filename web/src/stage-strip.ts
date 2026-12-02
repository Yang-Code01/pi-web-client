/**
 * 左栏「台前调度」（D499）：照 macOS 台前调度做 —— 在跑的会话画成一列倾斜的迷你窗，点一张它从左栏飞进中栏，
 * 刚才那个飞回第一格。原型与选型（四片里选了 B+）在分支 `proto/stage-manager` 的 `proto/stage-manager/`。
 *
 * 性能约定（#837 被回退就是因为卡，这一版的全部理由）：
 * - 条目**按会话 id 复用**：socket 每推一次只改胶囊文字与 `--i`，不重建；位置全靠 `transform`。
 * - 缩略图内容是离开那个会话时的**快照**（聊天区最后几条的克隆，`inert`），按中栏同尺寸排版再整体缩小；
 *   没打开过的会话画首条消息占位。页面上只有当前会话的消息，别的会话没有内容可画。
 * - 换台：两个替身（快照克隆）分别从缩略图飞进中栏、从中栏飞回第一格，只动 transform（WAAPI，合成线程）。
 *   真中栏飞行期间 `opacity: 0`，新会话照常在底下渲染，落地时替身撤掉。
 * - 滚动就是左栏自己的原生滚动（合成线程）；鼠标按住可以上下拖。滚出视口的条目 `content-visibility: auto`。
 *
 * 约定：条目**不带** `.session-card` —— 拖动 / 焦点 / 「跳到当前会话」都按 `.session-card[data-id]` 取节点。
 */
import { createEl as el } from "./chat.ts";
import { fmtRelative, tr } from "./i18n/index.ts";
import { SPEED_MS, readStagePrefs, stageSettings, type StagePrefs } from "./stage-prefs.ts";
import { dropSnap, loadSnap, placeholderOf, saveSnap, snapshotOf } from "./stage-snap.ts";
import { sessionBadge } from "./session-badge.ts";
import { wsColor, type LiveKind, type LiveRow } from "./tree.ts";
import type { SessionState } from "./types.ts";
import "./stage-strip.css";

export interface StageHost {
  /** 左栏的滚动容器（`section.pane[data-region=sessions]`）。 */
  scroller(): HTMLElement;
  chatPane(): HTMLElement;
  /** 聊天记录（`.chat-scroll`）：离开会话时从这里拍快照。 */
  chatScroll(): HTMLElement;
  /** `#app` 的 zoom（外观「字号」）：量到的是视觉 px，写进 style 的是布局 px。 */
  uiScale(): number;
  open(id: string, groupId: string): void;
  kill(id: string): void;
}

export interface StageSync {
  /** `tree.live`：owned、没锁、没归档的会话；当前会话会被滤掉。 */
  rows: LiveRow<SessionState>[];
  currentId: string | null;
  /** 删除已待确认的那条（`App.deleteOne` 的两步确认）：× 变红。 */
  armedId: string | null;
}

interface Item {
  it: HTMLElement;
  card: HTMLElement;
  inner: HTMLElement;
  app: HTMLElement;
  cap: HTMLElement;
  kill: HTMLElement;
  sig: string;
  snap: HTMLElement | null;
}

const PERSP = 340;
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
/** 落地后最多等中栏多久（新会话的消息要从桥上来）；等到了再用 FADE_MS 交叉淡入。 */
const REVEAL_WAIT = 1500;
const FADE_MS = 160;
const CARD_X = 22;
const CAP_H = 34;
/** 卡片在格子里的上边距（与 CSS `.stage-card { top }` 一致）：给阴影留地方，条目有 paint containment。 */
const item0Top = 8;
const GAP = 16;

function reduced(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 这一档在缩略图下写什么：「启动中」「待命」是 live 独有，其余五档借 `sessionBadge()`。 */
export function stageState(s: SessionState, kind: LiveKind): { text: string; cls: string } {
  if (kind === "start") return { text: tr("启动中"), cls: "run" };
  if (kind === "idle") return { text: tr("待命"), cls: "idle" };
  const badge = sessionBadge(s);
  return { text: badge?.text ?? tr("待命"), cls: badge?.cls ?? "idle" };
}

/**
 * 同一个矩形的 transform：先平移到 (x,y)，按 k 缩放，再以竖直中线为灭点绕左边倾斜 rot 度。
 * 透视距离换算到缩放后的单位里（屏幕上始终是 PERSP px），所以缩略图与飞行中的替身倾斜得一样。
 */
export function stagePose(x: number, y: number, k: number, rot: number, h: number): string {
  const persp = (PERSP / k).toFixed(1);
  return `translate(${x}px, ${y}px) scale(${k}) translateY(${h / 2}px) perspective(${persp}px) rotateY(${rot}deg) translateY(${-h / 2}px)`;
}

/**
 * 等新会话的历史到：`ChatView.reset()` 整页换完会把「回到底部」（`.chat-jump`）重新挂到末尾，
 * 而逐条追加用的是 insertBefore —— 所以看到 `.chat-jump` 被加进来，就是这一页历史落定了（空会话也一样）。
 */
function watchHistory(scroll: HTMLElement): { done: () => boolean; stop: () => void } {
  let loaded = false;
  const mo = new MutationObserver((recs) => {
    for (const r of recs) {
      for (const n of r.addedNodes) if (n instanceof HTMLElement && n.classList.contains("chat-jump")) loaded = true;
    }
    if (loaded) mo.disconnect();
  });
  mo.observe(scroll, { childList: true });
  return { done: () => loaded, stop: () => mo.disconnect() };
}

export class StageStrip {
  /** 挂进左栏的整块：上方 ⚙ 设置 + 缩略图条。 */
  readonly el = el("div", "stage-wrap");
  private readonly strip = el("div", "stage-strip");
  private prefs: StagePrefs = readStagePrefs();
  private readonly items = new Map<string, Item>();
  private readonly snaps = new Map<string, HTMLElement>();
  /** 最近用过的在前（mac 的顺序）：刚离开台前的那个回到第一格。 */
  private order: string[] = [];
  private currentId: string | null = null;
  /** 正在飞回第一格的那个：落地前它的条目透明。 */
  private landing: string | null = null;
  private flight: Animation[] = [];
  private flyEls: HTMLElement[] = [];
  /** 第几次换台：上一次的回调晚到时认得出来，不去碰这一次的替身。 */
  private gen = 0;
  private revealRaf = 0;
  private history: { done: () => boolean; stop: () => void } | null = null;
  private readonly empty = el("div", "empty stage-empty", tr("台前没有别的窗口了。开一个新会话，或在这里等它跑起来。"));
  private dragged = false;
  /** 直接换会话（过滤结果行用）：不飞，交给 App。 */
  readonly open = (id: string, groupId: string): void => this.host.open(id, groupId);

  private readonly host: StageHost;

  constructor(host: StageHost) {
    this.host = host;
    this.strip.setAttribute("role", "list");
    this.strip.setAttribute("aria-label", tr("台前调度"));
    this.el.append(
      stageSettings(
        () => this.prefs,
        (p) => this.applyPrefs(p),
      ),
      this.strip,
    );
    this.applyPrefs(this.prefs);
    const ro = new ResizeObserver(() => this.measure());
    ro.observe(host.chatPane());
    ro.observe(this.strip);
    this.wireDrag();
  }

  /** 尺寸只在中栏 / 左栏改变时算一次，写成变量；条目自己不量任何东西。 */
  private measure(): void {
    const pane = this.host.chatPane();
    const W = pane.clientWidth;
    const H = pane.clientHeight;
    const side = this.strip.clientWidth;
    if (!W || !H || !side) return;
    // 宽度是设置里定的（用户 2026-12-02：不做自适应，给设置）；高度按中栏的宽高比 —— 快照按中栏同尺寸排版，比例得一样。
    const tw = this.prefs.size;
    const k = tw / W;
    const ch = Math.round(H * k);
    const st = this.el.style;
    st.setProperty("--st-W", `${W}px`);
    st.setProperty("--st-H", `${H}px`);
    st.setProperty("--st-k", String(k));
    st.setProperty("--st-capw", `${Math.max(60, side - CARD_X - 10)}px`);
    st.setProperty("--st-tw", `${tw}px`);
    st.setProperty("--st-ch", `${ch}px`);
    st.setProperty("--st-slot", `${ch + CAP_H + GAP}px`);
  }

  /** 设置改了：倾斜 / 时长写成变量，说明行与图标用类开关，大小交给 measure。 */
  private applyPrefs(p: StagePrefs): void {
    this.prefs = p;
    const st = this.el.style;
    st.setProperty("--st-rot", `${p.tilt}deg`);
    st.setProperty("--st-rot-h", `${Math.round(p.tilt * 0.42)}deg`);
    st.setProperty("--st-move", `${SPEED_MS[p.speed]}ms`);
    this.el.classList.toggle("no-ago", !p.ago);
    this.el.classList.toggle("no-icon", !p.icon);
    this.measure();
  }

  /** 第 i 格：只改变量，位置由 CSS 的 transform 过渡。 */
  private grid(item: Item, i: number): void {
    if (item.it.style.getPropertyValue("--i") !== String(i)) item.it.style.setProperty("--i", String(i));
  }

  /** 离开一个会话前拍它的快照（`App.openSession` 在换 `currentId` 之前调）。 */
  capture(id: string | null): void {
    if (!id) return;
    const snap = snapshotOf(this.host.chatScroll());
    if (!snap) return;
    this.snaps.set(id, snap);
    saveSnap(id, snap);
    const item = this.items.get(id);
    if (item) this.paintSnap(item, null, false);
  }

  sync(opts: StageSync): void {
    const rows = opts.rows.filter((r) => r.session.id !== opts.currentId);
    const byId = new Map(rows.map((r) => [r.session.id, r]));
    const prev = this.currentId;
    this.currentId = opts.currentId;
    // 顺序：刚离开台前的放第一格；新出现的也放前面；不在跑了的出局。
    let order = this.order.filter((id) => byId.has(id));
    const fresh = rows.map((r) => r.session.id).filter((id) => !order.includes(id));
    order = [...fresh, ...order];
    if (prev && prev !== opts.currentId && byId.has(prev)) order = [prev, ...order.filter((id) => id !== prev)];
    this.order = order;

    for (const [id, item] of this.items) {
      if (byId.has(id)) continue;
      item.it.remove();
      this.items.delete(id);
    }
    for (const id of [...this.snaps.keys()]) {
      if (byId.has(id) || id === opts.currentId) continue;
      this.snaps.delete(id);
      dropSnap(id);
    }
    order.forEach((id, i) => this.place(byId.get(id)!, i, opts.armedId));
    this.el.style.setProperty("--rows", String(order.length));
    if (!order.length) this.strip.append(this.empty);
    else this.empty.remove();
  }

  private place(row: LiveRow<SessionState>, i: number, armedId: string | null): void {
    const id = row.session.id;
    let item = this.items.get(id);
    if (!item) {
      item = this.build(id);
      this.items.set(id, item);
      this.strip.append(item.it);
    }
    this.grid(item, i);
    item.it.classList.toggle("landing", id === this.landing);
    this.paint(item, row, armedId === id);
  }

  private build(id: string): Item {
    const it = el("div", "stage-item");
    it.dataset.id = id;
    it.setAttribute("role", "listitem");
    const card = el("div", "stage-card");
    card.setAttribute("role", "button");
    card.tabIndex = 0;
    const inner = el("div", "stage-inner");
    card.append(inner);
    const kill = el("button", "stage-x", "×");
    kill.type = "button";
    it.append(card, el("span", "stage-app"), el("div", "stage-cap"), kill);
    const item: Item = {
      it,
      card,
      inner,
      app: it.children[1] as HTMLElement,
      cap: it.children[2] as HTMLElement,
      kill,
      sig: "",
      snap: null,
    };
    kill.onclick = (ev) => {
      ev.stopPropagation();
      this.host.kill(id);
    };
    const open = () => this.activate(id, it.dataset.group ?? "");
    // 双击的第二下不算：第一下已经换台，第二下会落在顶上来的另一张上。
    card.onclick = (ev) => {
      if (ev.detail <= 1) open();
    };
    card.onkeydown = (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      open();
    };
    return item;
  }

  /** 名字、状态胶囊、工作区图标、快照：签名没变就一个字节都不写。 */
  private paint(item: Item, row: LiveRow<SessionState>, armed: boolean): void {
    const s = row.session;
    const state = stageState(s, row.kind);
    const name = s.name || s.id.slice(0, 8);
    const ago = s.updatedAt ? fmtRelative(s.updatedAt) : "";
    const sig = [name, ago, row.group, row.groupId, state.text, state.cls, armed ? 1 : 0].join("\u0001");
    const changed = item.sig !== sig;
    this.paintSnap(item, s, changed);
    if (!changed) return;
    item.sig = sig;
    item.it.dataset.group = row.groupId;
    const label = `${row.group} · ${name} · ${state.text}`;
    item.card.title = label;
    item.card.setAttribute("aria-label", label);
    item.app.textContent = (row.group || "·").slice(0, 1).toUpperCase();
    item.app.style.backgroundColor = wsColor(row.groupId);
    item.app.classList.toggle("att", state.cls === "wait");
    // 同名会话靠最后活跃时间分开（用户 2026-12-02：两个都叫 test，点了像是同一个又弹了一次）。
    item.cap.replaceChildren(
      el("span", "nm", name),
      el("span", "ago", ago),
      el("span", `stage-chip ${state.cls}`, state.text),
    );
    item.kill.classList.toggle("armed", armed);
    item.kill.title = armed ? tr("再点一次就删掉") : tr("删除这条会话");
    item.kill.setAttribute("aria-label", item.kill.title);
  }

  /** 有快照就把快照本身挂进卡片（不复制：替身起飞时才克隆）；没有就画占位，名字变了才重画。 */
  private paintSnap(item: Item, s: SessionState | null, changed: boolean): void {
    const id = item.it.dataset.id ?? "";
    let snap = this.snaps.get(id) ?? null;
    // 刷新页面后内存里没有了：从 sessionStorage 取回上次那张（第一次画这张卡时取一次）。
    if (!snap && !item.snap && !item.inner.firstChild) {
      snap = loadSnap(id);
      if (snap) this.snaps.set(id, snap);
    }
    if (snap) {
      if (item.snap !== snap) item.inner.replaceChildren(snap);
      item.snap = snap;
      return;
    }
    if (!s || (!item.snap && !changed && item.inner.firstChild)) return;
    item.inner.replaceChildren(placeholderOf(s));
    item.snap = null;
  }

  /** 点一张缩略图：量好起点 → 交给 App 换会话（它会回调 `capture` 与 `sync`）→ 两个替身起飞。 */
  private activate(id: string, groupId: string): void {
    // 拖过的那一下、点的就是当前会话（条刚换完还没重排时可能点中）：什么都不做，更不飞。
    if (this.dragged || id === this.currentId) return;
    this.finish();
    const item = this.items.get(id);
    const from = item && this.canFly(item) ? this.cardRect(item) : null;
    const out = this.currentId;
    const inSnap = item?.inner.firstElementChild?.cloneNode(true) as HTMLElement | undefined;
    if (from) this.landing = out;
    this.host.open(id, groupId);
    if (!from || !inSnap || this.currentId !== id) {
      this.land();
      return;
    }
    this.fly(from, inSnap, out ? (this.snaps.get(out) ?? null) : null);
  }

  /** 窄屏（左栏与中栏是两个页签，同时只看得见一个）、减少动态、设置里关了动画：直接换，不飞。 */
  private canFly(item: Item): boolean {
    if (reduced() || SPEED_MS[this.prefs.speed] <= 0 || typeof item.card.animate !== "function") return false;
    return this.host.chatPane().offsetWidth > 0;
  }

  /** 缩略图卡片**没倾斜时**的矩形（视觉 px）：条目只有 translateY，卡片的偏移是布局量。 */
  private cardRect(item: Item): { x: number; y: number; w: number } {
    const s = this.host.uiScale();
    const r = item.it.getBoundingClientRect();
    return { x: r.left + item.card.offsetLeft * s, y: r.top + item.card.offsetTop * s, w: item.card.offsetWidth * s };
  }

  private fly(from: { x: number; y: number; w: number }, inSnap: HTMLElement, outSnap: HTMLElement | null): void {
    const s = this.host.uiScale();
    const pane = this.host.chatPane();
    const pr = pane.getBoundingClientRect();
    const W = pr.width / s;
    const H = pr.height / s;
    const k = from.w / s / W;
    const at = (x: number, y: number) => stagePose((x - pr.left) / s, (y - pr.top) / s, k, this.prefs.tilt, H);
    const home = stagePose(0, 0, 1, 0, H);
    // 第一格在哪：条的顶（滚回最上面之后的位置）。左栏滚下去了就顺手平滑滚回去，旧台前落在看得见的地方。
    const scroller = this.host.scroller();
    const box = this.strip.getBoundingClientRect();
    const top = box.top + scroller.scrollTop * s;
    const left = box.left + CARD_X * s; // 第一格永远在第一列
    if (scroller.scrollTop > 0) scroller.scrollTo({ top: 0, behavior: "smooth" });
    const opt: KeyframeAnimationOptions = { duration: SPEED_MS[this.prefs.speed], easing: EASE, fill: "forwards" };
    const gin = this.ghost(inSnap, pr, s, 61);
    this.flight = [gin.animate([{ transform: at(from.x, from.y) }, { transform: home }], opt)];
    if (outSnap) {
      const gout = this.ghost(outSnap.cloneNode(true) as HTMLElement, pr, s, 60);
      this.flight.push(gout.animate([{ transform: home }, { transform: at(left, top + item0Top * s) }], opt));
    }
    pane.style.opacity = "0";
    this.history = watchHistory(this.host.chatScroll());
    const gen = ++this.gen;
    void Promise.all(this.flight.map((a) => a.finished)).then(
      () => gen === this.gen && this.reveal(gin, gen),
      () => undefined,
    );
  }

  /**
   * 落地：飞回第一格的那个直接换成条目；飞进中栏的那个**停在原地等中栏准备好**（消息与输入框都画出来了），
   * 再跟真中栏交叉淡入淡出 —— 否则会先露出半截中栏（先消息、后输入框），视觉上割裂。最多等 REVEAL_WAIT。
   */
  private reveal(gin: HTMLElement, gen: number): void {
    for (const g of this.flyEls) if (g !== gin) g.remove();
    this.flyEls = [gin];
    this.flight = [];
    this.showLanding();
    const pane = this.host.chatPane();
    const t0 = performance.now();
    let settled = 0;
    const wait = () => {
      if (gen !== this.gen) return;
      // 历史到了之后再多等一帧：输入框是同一轮 renderAll 里画的，别让它晚一拍冒出来。
      if (this.history?.done()) settled++;
      if (settled < 2 && performance.now() - t0 < REVEAL_WAIT) {
        this.revealRaf = requestAnimationFrame(wait);
        return;
      }
      this.revealRaf = 0;
      this.history?.stop();
      this.history = null;
      this.flyEls = [];
      // 先把真中栏整个放出来（在替身底下），再只淡出替身：两边同时半透明会透出底色，看起来就是闪一下。
      pane.style.opacity = "";
      const fade = gin.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: FADE_MS,
        easing: "linear",
        fill: "forwards",
      });
      void fade.finished.then(
        () => gin.remove(),
        () => gin.remove(),
      );
    };
    wait();
  }

  /** 替身：跟中栏一样大、钉在中栏的位置，里面是快照克隆。挂 `#app` 里（跟着字号缩放）。 */
  private ghost(snap: HTMLElement, pr: DOMRect, s: number, z: number): HTMLElement {
    const g = el("div", "stage-fly");
    Object.assign(g.style, {
      left: `${pr.left / s}px`,
      top: `${pr.top / s}px`,
      width: `${pr.width / s}px`,
      height: `${pr.height / s}px`,
      zIndex: String(z),
    });
    g.append(snap);
    (document.getElementById("app") ?? document.body).append(g);
    this.flyEls.push(g);
    return g;
  }

  /** 上一次还在飞就直接落地，不叠动画。 */
  private finish(): void {
    this.gen++;
    cancelAnimationFrame(this.revealRaf);
    this.history?.stop();
    this.history = null;
    for (const a of this.flight) a.cancel();
    this.land();
  }

  private land(): void {
    for (const g of this.flyEls) g.remove();
    this.flyEls = [];
    this.flight = [];
    this.host.chatPane().style.opacity = "";
    this.showLanding();
  }

  private showLanding(): void {
    const id = this.landing;
    this.landing = null;
    if (id) this.items.get(id)?.it.classList.remove("landing");
  }

  /** 鼠标按住上下拖 = 滚左栏（滚轮 / 触控板 / 触屏走原生滚动，不经过这里）。拖过就吞掉那一下点击。 */
  private wireDrag(): void {
    let y0 = 0;
    let s0 = 0;
    let down = false;
    this.strip.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType !== "mouse" || ev.button !== 0 || (ev.target as Element).closest(".stage-x")) return;
      down = true;
      this.dragged = false;
      y0 = ev.clientY;
      s0 = this.host.scroller().scrollTop;
    });
    this.strip.addEventListener("pointermove", (ev) => {
      if (!down) return;
      const dy = ev.clientY - y0;
      if (!this.dragged && Math.abs(dy) > 5) {
        this.dragged = true;
        this.strip.setPointerCapture(ev.pointerId);
        this.strip.classList.add("dragging");
      }
      if (this.dragged) this.host.scroller().scrollTop = s0 - dy / this.host.uiScale();
    });
    const up = () => {
      down = false;
      this.strip.classList.remove("dragging");
      // 松手后紧跟的那次 click 还要被拦下来，下一轮事件再放开。
      setTimeout(() => (this.dragged = false), 0);
    };
    this.strip.addEventListener("pointerup", up);
    this.strip.addEventListener("pointercancel", up);
  }
}

/** 过滤时：命中（含休眠，按名字 / 目录，与树的过滤同一口径）平铺成行，新的在前，点了直接打开。 */
export function renderStageHits(
  sessions: SessionState[],
  filter: string,
  onOpen: (id: string, groupId: string) => void,
): HTMLElement {
  const q = filter.trim().toLowerCase();
  const hits = sessions
    .filter((s) => !s.scratch && `${s.name} ${s.cwd}`.toLowerCase().includes(q))
    .sort((x, y) => y.updatedAt - x.updatedAt);
  const wrap = el("div", "stage-hits");
  if (!hits.length) {
    wrap.append(
      el(
        "div",
        "empty stage-empty",
        tr("没有会话命中「{p1}」。台前调度只放在跑的；休眠的会话也能从这里搜到。", { p1: filter }),
      ),
    );
    return wrap;
  }
  wrap.append(el("div", "stage-hint", tr("命中 {p1} 个（含休眠）", { p1: hits.length })));
  for (const s of hits) {
    const running = s.owned && !s.locked && !s.archived;
    const row = el("div", "stage-hit");
    row.dataset.id = s.id;
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    const dot = el("span", "dot");
    dot.style.background = wsColor(s.ws ?? "");
    row.append(
      dot,
      el("span", "nm", s.name || s.id.slice(0, 8)),
      el("span", "meta", running ? tr("在跑") : tr("休眠")),
    );
    const open = () => onOpen(s.id, s.ws ?? "");
    row.onclick = open;
    row.onkeydown = (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      open();
    };
    wrap.append(row);
  }
  return wrap;
}

/**
 * 左栏第一次画的时候用哪种模式。默认台前调度；但自动化探针都按 `.session-card` 走工作区树，
 * `navigator.webdriver` 为真时默认「全部会话」。要验台前调度的探针在首次导航前往 `sessionStorage`
 * 写 `pi.probe.stageMode = "stage"`（与 `pi.probe.wsClosedDefault` 同一套约定）。
 */
export function initialStageMode(pref: boolean | undefined): boolean {
  try {
    const forced = sessionStorage.getItem("pi.probe.stageMode");
    if (forced === "stage") return true;
    if (forced === "tree") return false;
  } catch {
    /* 隐私模式下 sessionStorage 会抛，按默认走 */
  }
  if (navigator.webdriver) return false;
  return pref !== false;
}

/** 「开新会话」下面那颗模式开关的文案。 */
export function paintStageToggle(btn: HTMLElement, stage: boolean, running: number): void {
  btn.replaceChildren(el("span", "label", stage ? tr("台前调度") : tr("全部会话")));
  if (stage) btn.append(el("span", "n", String(running)));
  btn.title = stage ? tr("切到全部会话：工作区、归档、拖拽都在那边") : tr("切到台前调度：只放在跑的会话");
  btn.setAttribute("aria-label", btn.title);
}
