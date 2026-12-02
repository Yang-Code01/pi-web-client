/**
 * 左栏「台前调度」的缩略图条（D498）。
 *
 * 这里只负责把 `tree.live`（owned、没锁、没归档的会话）画成一列**倾斜的小窗口**，并把点击 / 关闭
 * 交回 `App`。为什么单独一个模块：`app.ts` 有行数预算（web/size-budget.json），而且这一块的样式、
 * 折角角度、动画曲线都只在台前调度里用得上，留在 16000 行的 App 里谁也找不着。
 *
 * 约定：
 * - 每张缩略图**不带** `.session-card` —— 拖动 / 焦点 / 「跳到当前会话」都按 `.session-card[data-id]`
 *   取节点，同 id 出现两个会认错人（D480 的 `.live-card` 踩过同一条）。
 * - **当前会话不在条上**：它在中栏，是「台前」那一个（D498）。传进来的 rows 里有也过滤掉。
 * - 缩略图里是视线入口不是摘要：正文取 `preview`（首条用户消息），clamp 三行；读内容请点开。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import { sessionBadge } from "./session-badge.ts";
import { wsColor, type LiveKind, type LiveRow } from "./tree.ts";
import type { SessionState } from "./types.ts";
import "./stage-strip.css";

export interface StageGroupRef {
  id: string;
  name: string;
}

export interface StageStripOpts {
  /** `tree.live`：已经按档位排好序；当前会话会被过滤掉。 */
  rows: LiveRow<SessionState>[];
  /** 过滤时命中的会话（含休眠）；非空时整条改成结果行。 */
  hits: SessionState[] | null;
  /** 过滤框里的原文，只用于空态文案。 */
  filter: string;
  currentId: string | null;
  /** 删除已待确认的那条 id（`App.deleteOne` 的两步确认）：缩略图上的 × 变红。 */
  armedId?: string | null;
  /** 工作区顺序（与左栏树一致），用来决定组头的先后。 */
  groups: StageGroupRef[];
  onOpen: (id: string, groupId: string) => void;
  onKill: (id: string) => void;
}

const EASE = "cubic-bezier(0.25, 0.46, 0.45, 0.94)";
const GROW_MS = 340;

function reduced(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 这一档在缩略图上写什么：只有「要人」的两档挂胶囊，其余是标题条右侧的淡字。 */
function stateOf(s: SessionState, kind: LiveKind): { text: string; cls: string; urgent: boolean } {
  if (kind === "start") return { text: tr("启动中"), cls: "run", urgent: false };
  if (kind === "idle") return { text: tr("待命"), cls: "idle", urgent: false };
  const badge = sessionBadge(s);
  const cls = badge?.cls ?? "idle";
  return { text: badge?.text ?? tr("待命"), cls, urgent: cls === "wait" };
}

/**
 * 点击缩略图时让中栏「从这张缩略图的矩形长开」（D498）：不是淡入，是同一个矩形在动。
 * 只在没有 `.chat-pane` 或系统要求减少动态时退化为不动。
 */
export function growChatFrom(thumb: HTMLElement | null, pane: HTMLElement | null): void {
  if (!thumb || !pane || reduced() || typeof pane.animate !== "function") return;
  const from = thumb.getBoundingClientRect();
  const to = pane.getBoundingClientRect();
  if (!from.width || !from.height || !to.width || !to.height) return;
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  const sx = from.width / to.width;
  const sy = from.height / to.height;
  pane.animate(
    [
      { transformOrigin: "0 0", transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, borderRadius: "10px" },
      { transformOrigin: "0 0", transform: "none", borderRadius: "0px" },
    ],
    { duration: GROW_MS, easing: EASE },
  );
}

export function renderStageStrip(opts: StageStripOpts): HTMLElement {
  const sec = el("div", "stage-sec");

  if (opts.hits) {
    sec.append(renderHits(opts));
    return sec;
  }

  const rows = opts.rows.filter((r) => r.session.id !== opts.currentId);
  if (!rows.length) {
    sec.append(el("div", "empty stage-empty", tr("台前没有别的窗口了。开一个新会话，或在这里等它跑起来。")));
    return sec;
  }

  // 组顺序跟左栏树一致：先按 `groups` 排，遇到没登记的组按出现顺序接在后面。
  const order = new Map(opts.groups.map((g, i) => [g.id, i]));
  const buckets = new Map<string, { name: string; items: LiveRow<SessionState>[] }>();
  for (const row of rows) {
    const found = buckets.get(row.groupId);
    if (found) found.items.push(row);
    else buckets.set(row.groupId, { name: row.group, items: [row] });
  }
  const sorted = [...buckets.entries()].sort((a, b) => (order.get(a[0]) ?? 1e6) - (order.get(b[0]) ?? 1e6));

  for (const [id, bucket] of sorted) {
    const head = el("div", "stage-ws");
    const dot = el("span", "dot");
    dot.style.background = wsColor(id);
    head.append(dot, el("span", "name", bucket.name), el("span", "n", String(bucket.items.length)));
    sec.append(head);
    for (const row of bucket.items) sec.append(thumb(row, opts));
  }
  return sec;
}

function thumb(row: LiveRow<SessionState>, opts: StageStripOpts): HTMLElement {
  const s = row.session;
  const state = stateOf(s, row.kind);
  const name = s.name || s.id.slice(0, 8);

  // 外层只是个壳（倾斜、定位）：「打开」与「删除」是两颗并列的真按钮，不嵌套 ——
  // 交互元素套在 <button> 里，键盘 / 读屏碰不到里面那颗。
  const card = el("div", "stage-thumb");
  card.dataset.id = s.id;
  card.title = `${row.group} · ${name} · ${state.text}`;

  const open = el("button", "stage-open");
  open.type = "button";
  open.setAttribute("aria-label", `${row.group} · ${name} · ${state.text}`);

  const mini = el("div", "stage-mini");
  const bar = el("div", "stage-bar");
  const dot = el("span", "dot");
  dot.style.background = wsColor(row.groupId);
  bar.append(dot, el("span", "stage-name", name));
  if (state.urgent) bar.append(el("span", `stage-badge ${state.cls}`, state.text));
  else bar.append(el("span", "stage-state", state.text));

  const body = el("div", "stage-body");
  const line = el("div", "stage-line", (s.preview || tr("（还没有输入）")).slice(0, 240));
  body.append(line, el("div", "stage-input"));
  mini.append(bar, body);

  const kill = el("button", "stage-x", "×");
  kill.type = "button";
  if (opts.armedId === s.id) {
    kill.classList.add("armed");
    kill.title = tr("再点一次就删掉");
  } else kill.title = tr("删除这条会话");
  kill.setAttribute("aria-label", kill.title);
  kill.onclick = (ev) => {
    ev.stopPropagation();
    opts.onKill(s.id);
  };

  open.append(mini);
  card.append(open, kill);
  if (state.urgent) card.classList.add("need");
  open.onclick = () => {
    growChatFrom(card, document.querySelector<HTMLElement>(".chat-pane"));
    opts.onOpen(s.id, row.groupId);
  };
  return card;
}

function renderHits(opts: StageStripOpts): HTMLElement {
  const wrap = el("div", "stage-hits");
  const hits = opts.hits ?? [];
  if (!hits.length) {
    wrap.append(
      el("div", "empty stage-empty", tr("没有会话命中「{p1}」。台前调度只放在跑的；休眠的会话也能从这里搜到。", { p1: opts.filter })),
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
    dot.style.background = wsColor(String(s.ws ?? ""));
    const name = el("span", "nm", s.name || s.id.slice(0, 8));
    const meta = el("span", "meta", running ? tr("在跑") : tr("休眠"));
    row.append(dot, name, meta);
    const open = () => opts.onOpen(s.id, String(s.ws ?? ""));
    row.onclick = open;
    row.onkeydown = (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        open();
      }
    };
    wrap.append(row);
  }
  return wrap;
}
