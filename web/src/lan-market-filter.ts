/**
 * 局域网市场的侧栏与卡片（D582）：界面这一半 —— 左侧类型 / 分类导航 + 右侧「搜索 / 排序 / 卡片网格」。
 *
 * 筛选与排序的判据在 `lan-market-query.ts`（那边不碰 DOM，能在 node 里单测）；这里只管画。
 * 2026-12 重设计（用户选原型 A）：类型从右栏的一排胶囊挪进侧栏导航（带条数），分类改成侧栏
 * 多选勾选，条目从密集文字行换成卡片 —— 图标磁贴、两行截断的描述、底部发布者与大小。
 */
import { formatBytes } from "./bytes.ts";
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";
import {
  filterExceptCats,
  lanCategories,
  LAN_PAGE,
  LAN_PLUGIN_TYPES,
  LAN_SUBTABS,
  lanTypeLabel,
  SORTS,
  type LanFilter,
  type LanSort,
} from "./lan-market-query.ts";
import type { LanMarketItem } from "./ext-manager.ts";

export * from "./lan-market-query.ts";

export interface LanMarketBodyOpts {
  /** 全部条目（算导航条数用）。 */
  items: LanMarketItem[];
  /** `applyLanFilter` 的结果（已排序）。 */
  filtered: LanMarketItem[];
  filter: LanFilter;
  /** 已经画出来的条数（`LAN_PAGE` 的整数倍）。 */
  visible: number;
  /** 控件改动了筛选：模块已经把 `filter` 改好，调用方负责存盘、重置批次并重画。 */
  onChange: () => void;
  /** 只改批次（「再显示 30 条」）。 */
  onVisible: (n: number) => void;
  /** 一张卡片怎么画（安装 / 卸载 / 删除的动作还在 ext-manager：`LanRowActions`）。 */
  cardOf: (it: LanMarketItem) => HTMLElement;
}

/**
 * 搭出这一栏：左侧导航（类型 / 分类 / 只看已安装）+ 右侧搜索、排序、计数、卡片网格。
 * 容器由调用方 `append` 进面板；分页按钮也已经画好。
 */
export function lanMarketBody(o: LanMarketBodyOpts): HTMLElement {
  // 容器查询要一个能做容器的祖先：`.lan-market-box` 自己 `container-type: inline-size`，
  // 窄到放不下两列时由 `.lan-market` 的 `@container` 规则把导航折到上方（D263）。
  const box = el("div", "lan-market-box");
  const root = el("div", "lan-market");
  root.append(lanSide(o), lanMain(o));
  box.append(root);
  return box;
}

/* ------------------------------------------------------------------ 侧栏 */

/** 侧栏：类型（单选、带条数）+ 分类（多选勾选）+ 只看已安装。条数只数「类型以外」筛过的条目。 */
function lanSide(o: LanMarketBodyOpts): HTMLElement {
  const side = el("aside", "lan-side");
  const scope = filterExceptCats(o.items, { ...o.filter, type: "" });
  side.append(lanSideTypes(o, scope), lanSideCats(o, scope), lanSideInstalled(o));
  return side;
}

function lanSideTypes(o: LanMarketBodyOpts, scope: LanMarketItem[]): HTMLElement {
  const f = o.filter;
  const group = el("div", "lan-side-group");
  group.append(el("div", "lan-side-h", tr("类型")));
  const items = el("div", "lan-side-items");
  const counts = new Map<string, number>();
  for (const it of scope) counts.set(it.type, (counts.get(it.type) ?? 0) + 1);
  for (const t of LAN_PLUGIN_TYPES) {
    const n = t.id ? (counts.get(t.id) ?? 0) : scope.length;
    const b = el("button", `lan-side-item${f.type === t.id ? " on" : ""}`);
    b.type = "button";
    b.append(lanTypeIcon(t.id || "all"), el("span", "", tr(t.label)), el("span", "lan-side-n", String(n)));
    b.onclick = () => {
      f.type = t.id;
      o.onChange();
    };
    items.append(b);
  }
  group.append(items);
  return group;
}

/** 分类勾选：条数与「全部」都只数分类以外筛过的条目，切了类型后数字跟着变（D558 的老理由）。 */
function lanSideCats(o: LanMarketBodyOpts, scope: LanMarketItem[]): HTMLElement {
  const f = o.filter;
  const group = el("div", "lan-side-group");
  group.append(el("div", "lan-side-h", tr("分类")));
  const cats = lanCategories(scope);
  // 选中但这次没数据的分类也要有行：条目下线后勾选消失、筛选还在，列表会空且看不出为什么。
  const seen = new Set(cats.map((c) => c.name));
  for (const name of f.cats) if (!seen.has(name)) cats.push({ name, n: 0 });
  for (const c of cats) {
    const name = c.name || tr("未分类");
    const on = f.cats.includes(c.name);
    const label = el("label", "lan-side-check");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = on;
    cb.title = c.name ? tr("按一级分类筛选：{p1}", { p1: c.name }) : tr("没有填分类的条目");
    cb.onchange = () => {
      f.cats = on ? f.cats.filter((x) => x !== c.name) : [...f.cats, c.name];
      o.onChange();
    };
    label.append(cb, el("span", "", name), el("span", "lan-side-n", `(${c.n})`));
    group.append(label);
  }
  return group;
}

function lanSideInstalled(o: LanMarketBodyOpts): HTMLElement {
  const f = o.filter;
  const label = el("label", "lan-only");
  const cb = el("input");
  cb.type = "checkbox";
  cb.checked = f.installed;
  cb.onchange = () => {
    f.installed = cb.checked;
    o.onChange();
  };
  label.append(cb, el("span", "", tr("只看已安装")));
  return label;
}

/** 类型的线性图标（24 网格 / 1.5 stroke / currentColor，照 UI-STYLE 的手绘规范）。 */
function lanTypeIcon(t: string): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const paths: Record<string, string[]> = {
    all: ["M4 4h7v7H4V4zM13 4h7v7h-7V4zM4 13h7v7H4v-7zM13 13h7v7h-7v-7z"],
    skill: ["M13 2 4.5 12.5H11L9.5 22 19 10h-6.5L13 2z"],
    extension: ["M12 2.5 20 7v10l-8 4.5L4 17V7l8-4.5z", "M12 11.5 20 7M12 11.5v10M12 11.5 4 7"],
    mcp: ["M4 4h16v6H4V4zM4 14h16v6H4v-6zM8 7h.01M8 17h.01"],
    e2e: ["M5 4h14v16H5V4zM9 9l2 2 4-4M9 16h6"],
  };
  for (const d of paths[t] ?? paths.all) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

/* ------------------------------------------------------------------ 主区 */

function lanMain(o: LanMarketBodyOpts): HTMLElement {
  const { filter: f } = o;
  const main = el("div", "lan-main");
  const tools = el("div", "lan-tools");
  tools.append(
    lanSearchBox({
      value: f.q,
      onCommit: (q) => {
        f.q = q;
        o.onChange();
      },
    }),
  );
  const sort = el("select", "lan-sort");
  sort.title = tr("排序");
  for (const s of SORTS) {
    const opt = el("option", "", tr(s.label));
    opt.value = s.id;
    sort.append(opt);
  }
  sort.value = f.sort;
  sort.onchange = () => {
    f.sort = sort.value as LanSort;
    o.onChange();
  };
  tools.append(sort);
  const total = o.filtered.length;
  const shown = Math.min(o.visible, total);
  tools.append(
    el(
      "div",
      "lan-count",
      total > shown
        ? tr("已加载 {p1} / 共 {p2}（再显示 {p3} 条）", { p1: shown, p2: total, p3: Math.min(LAN_PAGE, total - shown) })
        : tr("共 {p1} 条", { p1: total }),
    ),
  );
  main.append(tools);
  if (!total) {
    main.append(el("div", "settings-hint", tr("没有符合筛选的条目")));
    return main;
  }
  const grid = el("div", "lan-cards");
  for (const it of o.filtered.slice(0, shown)) grid.append(o.cardOf(it));
  main.append(grid);
  if (shown < total) {
    const more = el("button", "btn", tr("再显示 {p1} 条", { p1: Math.min(LAN_PAGE, total - shown) }));
    more.type = "button";
    more.onclick = () => o.onVisible(shown + LAN_PAGE);
    main.append(more);
  }
  return main;
}

/* ------------------------------------------------------------------ 卡片 */

/** 市场里的一张卡片：图标磁贴 + 名称 / 版本 / 徽标 + 两行描述 + 底部发布者、大小与动作。 */
export function lanMarketCard(it: LanMarketItem, a: LanRowActions): HTMLElement {
  const card = el("article", "lan-card");
  card.title = tr("原发布者：{p1} · 提供字节：{p2} · sha256 {p3}", {
    p1: `${it.nickname || it.hostname} · ${it.publisher.slice(0, 8)}`,
    p2: it.providerLabel || tr("本机"),
    p3: it.sha256.slice(0, 12),
  });
  card.append(lanCardHead(it), lanCardBody(it), lanCardFoot(it, a));
  return card;
}

function lanCardHead(it: LanMarketItem): HTMLElement {
  const top = el("div", "lan-card-top");
  const tile = el("span", `lan-tile lan-tile-${it.type}`);
  tile.append(lanTypeIcon(it.type));
  const head = el("div", "lan-card-head");
  const name = el("div", "lan-card-name");
  name.append(el("strong", "", it.name || it.id), el("span", "lan-ver", `v${it.version}`));
  for (const b of lanBadges(it)) name.append(b);
  head.append(name);
  head.append(el("div", "lan-card-sub", [tr(lanTypeLabel(it.type)), it.category || tr("未分类")].join(" · ")));
  top.append(tile, head);
  return top;
}

/** 状态徽标：已安装（绿）/ 有新版本、需填变量（橙）/ 需联网（灰）。 */
function lanBadges(it: LanMarketItem): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (it.installed)
    out.push(el("span", `lan-badge ${it.hasUpdate ? "warn" : "ok"}`, it.hasUpdate ? tr("有新版本") : tr("已安装")));
  if (it.needsVars) out.push(el("span", "lan-badge warn", tr("需填变量")));
  if (it.needsNetwork) out.push(el("span", "lan-badge", tr("需联网")));
  return out;
}

function lanCardBody(it: LanMarketItem): HTMLElement {
  const wrap = el("div", "lan-card-body");
  wrap.append(el("p", "lan-card-desc", it.description || tr("（没有描述）")));
  const extra = [
    it.dependencies ? tr("依赖：{p1}", { p1: it.dependencies }) : "",
    it.notes ? tr("备注：{p1}", { p1: it.notes }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  if (extra) wrap.append(el("div", "lan-card-extra", extra));
  return wrap;
}

function lanCardFoot(it: LanMarketItem, a: LanRowActions): HTMLElement {
  const who = it.nickname || it.hostname;
  const av = el("i", "lan-av", (who || "?").slice(0, 1).toUpperCase());
  av.title = who;
  const meta = [it.delivery === "archive" ? formatBytes(it.size) : tr("无实体包"), lanDay(it.at)]
    .filter(Boolean)
    .join(" · ");
  const pub = el("span", "lan-pub");
  pub.append(av, el("span", "", who));
  const foot = el("div", "lan-card-foot");
  foot.append(pub, el("span", "lan-meta", meta), el("span", "grow"));
  for (const node of lanCardActs(it, a)) foot.append(node);
  return foot;
}

function lanDay(at: number): string {
  if (!at) return "";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getMonth() + 1}-${d.getDate()}`;
}

/** 动作区：回归用例先给「执行」，然后 安装 / 更新；卸载、删除是两步确认的告警态。 */
function lanCardActs(it: LanMarketItem, a: LanRowActions): HTMLElement[] {
  const acts: HTMLElement[] = [];
  const go = runButton(it, a);
  if (go) acts.push(go);
  if (!it.installed || it.hasUpdate) {
    const install = el("button", "btn primary", it.hasUpdate ? tr("更新") : tr("安装"));
    install.disabled = a.ro || a.busy || (it.delivery === "archive" && !it.providers.length);
    install.onclick = () => a.install(it);
    acts.push(install);
  }
  if (it.installed) acts.push(actButton(tr("卸载"), tr("确认卸载？"), a, () => a.uninstall(it), `uninstall:${it.key}`));
  if (a.selfNodeId === it.publisher)
    acts.push(actButton(tr("删除"), tr("确认删除？"), a, () => a.remove(it), `remove:${it.key}`));
  return acts;
}

/** 回归用例那一颗（D566）：有命令的给「执行 / 安装并执行」，手工用例给「交给 agent 做」。 */
function runButton(it: LanMarketItem, a: LanRowActions): HTMLButtonElement | null {
  if (it.type !== "e2e" || (!a.run && !a.handoff)) return null;
  const hasCmd = Boolean(it.e2e?.command?.trim());
  const label = hasCmd ? (it.installed ? tr("执行|run") : tr("安装并执行")) : tr("交给 agent 做");
  const go = el("button", "btn primary", label);
  go.disabled = a.ro || a.busy || (it.delivery === "archive" && !it.providers.length);
  go.onclick = () => (hasCmd ? a.run?.(it) : a.handoff?.(it));
  return go;
}

/**
 * 两步确认的告警态：记在模块上（`键 → 过期时间`）。不能只放在按钮闭包里 —— 面板整栏重画
 * （市场回包 / 进度帧）会换掉按钮，闭包里的状态跟着没，用户第二次点只是重新告警、永远点不成。
 */
const armedAt = new Map<string, number>();

/** 第一次点把按钮变成「确认…？」，3 秒内再点才真跑；状态在 `armedAt` 里，重画之后照样在。 */
function actButton(label: string, confirm: string, a: LanRowActions, run: () => void, key: string): HTMLButtonElement {
  const armed = (): boolean => {
    const until = armedAt.get(key) ?? 0;
    if (Date.now() < until) return true;
    armedAt.delete(key);
    return false;
  };
  const hot = armed();
  const b = el("button", "btn ghost", hot ? confirm : label);
  if (hot) b.classList.add("danger");
  b.disabled = a.ro || a.busy;
  const show = (on: boolean): void => {
    b.textContent = on ? confirm : label;
    b.classList.toggle("danger", on);
  };
  b.onclick = () => {
    if (!armed()) {
      armedAt.set(key, Date.now() + 3000);
      show(true);
      // 3 秒内没再点就把按钮变回原样：不靠「下一次恰好有重画」，否则过期了还写着「确认…？」。
      window.setTimeout(() => {
        if (!armed()) show(false);
      }, 3050);
      return;
    }
    armedAt.delete(key);
    run();
  };
  return b;
}

/* ------------------------------------------------------------------ 子页签 / 顶栏 / 搜索 */

/** 局域网市场的三颗子页签（D566 / D571）：技能 / 插件的分享、回归用例市场、我的用例库。 */
export type LanSub = "plugin" | "e2e" | "library";

export function lanSubtabs(cur: LanSub, onPick: (v: LanSub) => void): HTMLElement {
  const tabs = el("div", "lan-subtabs");
  for (const t of LAN_SUBTABS) {
    const b = el("button", `chip${cur === t.id ? " on" : ""}`, tr(t.label));
    b.type = "button";
    b.onclick = () => onPick(t.id);
    tabs.append(b);
  }
  return tabs;
}

/** 顶栏那几行的数据：本机身份 / 在线节点 / 进度与错误。全部由 `ExtManager` 传进来。 */
export interface LanTopBarOpts {
  self: { nickname?: string; hostname?: string; nodeId: string } | null;
  peers: { ok: boolean; unsupported?: boolean }[];
  loading: boolean;
  busy: boolean;
  error?: string;
  progress?: string;
  truncated?: boolean;
  onRefresh: () => void;
}

/** 页头：本机是谁 + 在线节点统计 + 刷新；下面接错误 / 进度 / 截断提示（D558 那几行搬过来）。 */
export function lanMarketTopBar(o: LanTopBarOpts): HTMLElement {
  const wrap = el("div", "lan-top");
  const bar = el("div", "settings-foot");
  const refresh = el("button", "btn", o.loading ? tr("查询中…") : tr("刷新"));
  refresh.disabled = Boolean(o.loading || o.busy);
  refresh.onclick = () => o.onRefresh();
  const who = o.self ? (o.self.nickname?.trim() ? o.self.nickname : o.self.hostname) : "";
  bar.append(
    el("span", "lan-dot"),
    el(
      "span",
      "settings-hint",
      o.self ? tr("本机：{p1}", { p1: `${who} · ${o.self.nodeId.slice(0, 8)}` }) : tr("正在连接局域网…"),
    ),
    el("span", "spacer"),
    refresh,
  );
  wrap.append(bar);
  if (o.self) {
    const good = o.peers.filter((p) => p.ok && !p.unsupported).length;
    const old = o.peers.filter((p) => p.unsupported).length;
    wrap.append(
      el(
        "div",
        "settings-hint",
        tr("在线节点 {p1} 个，其中 {p2} 个支持市场、{p3} 个是旧节点。", { p1: o.peers.length, p2: good, p3: old }),
      ),
    );
  }
  if (o.error) wrap.append(el("div", "takeover warn", o.error));
  if (o.progress) wrap.append(el("div", "settings-hint", o.progress));
  if (o.truncated) wrap.append(el("div", "takeover warn", tr("有节点的清单太长被截断了，旧条目可能没显示。")));
  return wrap;
}

/**
 * 防抖窗口里已经敲进输入框、还没落进 `f.q` 的字：整栏重画时靠它把内容带过去。
 * 计时器也不能挂在元素上 —— 重画会换掉输入框，旧计时器醒来读到的是已经脱离文档的旧值。
 */
let pendingQuery: string | null = null;
let searchTimer = 0;

export interface LanSearchOpts {
  /** 当前的关键字（重画后要带回输入框）。 */
  value: string;
  placeholder?: string;
  /** 防抖结束 / 选词结束 / 点「×」时调：拿到的就是新的关键字。 */
  onCommit: (q: string) => void;
}

/**
 * 搜索框（两页共用）：面板每次 onChange 都整栏重建，所以这里要管两件容易被忘掉的事：
 * - 输入法合成中（中文 / 日文选词）既不提交也不排期 —— 一重画元素就被摘掉，选词面板跟着消失；
 * - 普通打字防抖 250ms：逐字重画整栏 + 逐字同步写一次 localStorage 太费。
 */
export function lanSearchBox(o: LanSearchOpts): HTMLElement {
  const search = el("label", "lan-search");
  const input = el("input");
  input.type = "search";
  input.placeholder = o.placeholder ?? tr("搜索名称、描述、发布者、分类…");
  input.value = pendingQuery ?? o.value;
  input.spellcheck = false;
  const apply = (): void => {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    if (pendingQuery === null) return;
    const q = pendingQuery;
    pendingQuery = null;
    o.onCommit(q);
  };
  input.oninput = (ev: Event) => {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    pendingQuery = input.value;
    if ((ev as InputEvent).isComposing) return; // 合成中：记字但不提交、也不排期
    searchTimer = window.setTimeout(apply, 250);
  };
  input.addEventListener("compositionend", () => {
    pendingQuery = input.value;
    apply();
  });
  search.append(input);
  if (o.value) {
    const clear = el("button", "lan-clear", "×");
    clear.type = "button";
    clear.title = tr("清除搜索");
    clear.onclick = () => {
      pendingQuery = null;
      window.clearTimeout(searchTimer);
      searchTimer = 0;
      input.value = "";
      o.onCommit("");
    };
    search.append(clear);
  }
  return search;
}

/** 一行上的动作全由 `ExtManager` 提供：这一栏只管画，不碰桥、不碰装 / 卸的逻辑。 */
export interface LanRowActions {
  /** 只读（公网 / 非本机）：所有写动作禁掉。 */
  ro: boolean;
  /** 有写操作在飞：按钮一律禁用。 */
  busy: boolean;
  /** 自己的节点 id（等于发布者的条目多一颗「删除」）。 */
  selfNodeId: string | null;
  install: (it: LanMarketItem) => void;
  uninstall: (it: LanMarketItem) => void;
  remove: (it: LanMarketItem) => void;
  /** 回归用例那一页：有命令的条目「执行」（没装会先装），D566。 */
  run?: (it: LanMarketItem) => void;
  /** 回归用例那一页：手工用例「交给 agent 做」（只预填不发送）。 */
  handoff?: (it: LanMarketItem) => void;
}
