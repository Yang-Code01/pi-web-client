/**
 * 局域网市场「技能与插件」主从详情视图（Variant A，与插件市场 / MCP 市场同构）。
 *
 * 左栏：搜索 + 筛选弹出（类型 / 分类 / 排序）+ 5 颗互斥快捷筛选芯片（全部 / 已安装 / 可更新 / git / 收藏）+ 紧凑条目清单（按载体换图标 + 常显星标）。
 * 右栏：标题 / 星标 / 状态徽标 / 操作区 + 展平顶层页签（方案 A，切换条目默认落回「概览」；本地条目直接内嵌 Git 工作台或 v1 提交更新）。
 *
 * 状态与安装逻辑仍在 `ExtManager`；选中键与详情页签放模块内存（与 `armedAt` 同一惯例），
 * 不额外扩张 `ext-manager.ts`（受 size-budget 棘轮约束）。
 */
import { formatBytes } from "./bytes.ts";
import { giteaWebUrl } from "./lan-git-wb-types.ts";
import { createEl as el } from "./chat.ts";
import { fmtRelative, tr } from "./i18n/index.ts";
import { icon, type IconName } from "./icons.ts";
import { pushEscLayer } from "./modal.ts";
import {
  filterExceptCats,
  lanCategories,
  lanChipOf,
  LAN_PAGE,
  LAN_PLUGIN_TYPES,
  lanRowActs,
  lanSearchBox,
  lanTypeLabel,
  setLanChip,
  SORTS,
  topCat,
  type LanFilter,
  type LanQuickChip,
  type LanRowActions,
  type LanSort,
} from "./lan-market-filter.ts";
import {
  isGitWorkbenchItem,
  isOtherV1LocalItem,
  isSelfV1LocalItem,
  type LanMarketWorkbench,
} from "./lan-market-workbench.ts";
import type { LanPublishSources } from "./lan-publish-form.ts";
import type { LanMarketItem } from "./ext-manager.ts";

export type LanDetailTab = "overview" | "changes" | "history" | "carriers" | "publish" | "nodes" | "meta";

export interface LanMarketMasterOpts {
  items: LanMarketItem[];
  filtered: LanMarketItem[];
  filter: LanFilter;
  visible: number;
  loading: boolean;
  acts: LanRowActions;
  sources: LanPublishSources;
  workbench: LanMarketWorkbench;
  isItemFav: (it: LanMarketItem) => boolean;
  onToggleFav: (it: LanMarketItem) => void;
  onChange: () => void;
  onRepaint: () => void;
  onVisible: (n: number) => void;
  onOpenPopover?: () => void;
}

let selectedKey: string | null = null;
let detailTab: LanDetailTab = "overview";
let filterOpen = false;
let filterEscOff: (() => void) | null = null;

/** 供外层（切页签 / 开节点气泡）同步收起筛选弹出并摘掉 Esc 层。 */
export function closeLanFilterPopover(): void {
  filterOpen = false;
  filterEscOff?.();
  filterEscOff = null;
  const open = document.querySelector<HTMLDetailsElement>(".lan-filter-pop[open]");
  if (open) open.open = false;
}

function syncFilterEsc(det: HTMLDetailsElement): void {
  filterEscOff?.();
  filterEscOff = null;
  if (!det.open) return;
  filterEscOff = pushEscLayer({
    el: det,
    onEsc: () => closeLanFilterPopover(),
  });
}

function itemIconName(it: Pick<LanMarketItem, "type" | "delivery">): IconName {
  if (it.delivery === "git") return "branch";
  if (it.type === "extension") return "box";
  if (it.type === "mcp") return "tool";
  return "layers";
}

function typeGlyph(it: Pick<LanMarketItem, "type" | "delivery">, size: number, cls = ""): HTMLElement {
  const box = el("div", `lan-type-ico ${it.type}${cls ? ` ${cls}` : ""}`);
  box.title = it.delivery === "git" ? tr("git 载体") : tr("直接上传");
  box.append(icon(itemIconName(it), { size }));
  return box;
}

function hasActiveFilter(f: LanFilter): boolean {
  return Boolean(f.cats.length || f.type);
}

function resolveSelected(list: LanMarketItem[]): LanMarketItem | null {
  const prev = selectedKey;
  const hit = selectedKey ? list.find((it) => it.key === selectedKey) : undefined;
  const cur = hit ?? list[0] ?? null;
  selectedKey = cur?.key ?? null;
  // 方案 A：切换条目时重置到「概览」，同一条目的后台重画保留当前页签。
  if (selectedKey !== prev) detailTab = "overview";
  return cur;
}

function makeBadge(text: string, tone = ""): HTMLElement {
  return el("span", `lan-badge${tone ? ` ${tone}` : ""}`, text);
}

function deliveryText(it: LanMarketItem): string {
  if (it.delivery === "archive") return `${tr("实体包")} · ${formatBytes(it.size)}`;
  if (it.delivery === "git") return tr("git 载体");
  return tr("无实体包");
}

function addFilterCats(menu: HTMLElement, o: LanMarketMasterOpts): void {
  const f = o.filter;
  const scope = filterExceptCats(o.items, f, o.isItemFav);
  const cats = lanCategories(scope);
  const seen = new Set(cats.map((c) => c.name));
  for (const name of f.cats) if (!seen.has(name)) cats.push({ name, n: 0 });
  const wrap = el("div", "lan-pop-pills");
  const all = el("button", `lan-pill${f.cats.length ? "" : " on"}`, tr("全部 ({p1})", { p1: scope.length }));
  all.type = "button";
  all.onclick = () => {
    f.cats = [];
    o.onChange();
  };
  wrap.append(all);
  for (const c of cats) {
    const label = c.name || tr("未分类");
    const on = f.cats.includes(c.name);
    const pill = el("button", `lan-pill${on ? " on" : ""}`, `${label} (${c.n})`);
    pill.type = "button";
    pill.onclick = () => {
      f.cats = on ? f.cats.filter((x) => x !== c.name) : [...f.cats, c.name];
      o.onChange();
    };
    wrap.append(pill);
  }
  menu.append(el("div", "lan-pop-h", tr("分类")), wrap);
}

function addFilterTypes(menu: HTMLElement, o: LanMarketMasterOpts): void {
  const f = o.filter;
  const wrap = el("div", "lan-pop-pills");
  for (const t of LAN_PLUGIN_TYPES) {
    const pill = el("button", `lan-pill${f.type === t.id ? " on" : ""}`, tr(t.label));
    pill.type = "button";
    pill.onclick = () => {
      f.type = t.id;
      o.onChange();
    };
    wrap.append(pill);
  }
  menu.append(el("div", "lan-pop-h", tr("类型")), wrap);
}

function buildFilterPopover(o: LanMarketMasterOpts): HTMLElement {
  const f = o.filter;
  const det = document.createElement("details");
  det.className = "lan-filter-pop";
  det.open = filterOpen;
  det.onclick = (ev) => ev.stopPropagation();
  det.ontoggle = () => {
    filterOpen = det.open;
    if (det.open) o.onOpenPopover?.();
    syncFilterEsc(det);
  };
  if (det.open) syncFilterEsc(det);
  const sum = el("summary", "lan-filter-btn");
  sum.title = tr("筛选与排序");
  sum.append(icon("updown", { size: 14 }));
  if (hasActiveFilter(f)) sum.append(el("span", "lan-filter-dot"));
  const menu = el("div", "lan-popover");
  addFilterTypes(menu, o);
  addFilterCats(menu, o);
  const sortRow = el("div", "lan-pop-sort");
  const sort = document.createElement("select");
  sort.className = "lan-sort";
  sort.title = tr("排序");
  for (const s of SORTS) sort.append(new Option(tr(s.label), s.id));
  sort.value = f.sort;
  sort.onchange = () => {
    f.sort = sort.value as LanSort;
    o.onChange();
  };
  sortRow.append(el("span", "lan-pop-h", tr("排序")), sort);
  menu.append(sortRow);
  det.append(sum, menu);
  return det;
}

function buildQuickChips(o: LanMarketMasterOpts, updateCount: number): HTMLElement {
  const f = o.filter;
  const cur = lanChipOf(f);
  const row = el("div", "lan-quick-chips");
  const installedCount = o.items.filter((it) => it.installed).length;
  const gitCount = o.items.filter((it) => it.delivery === "git").length;
  const favCount = o.items.filter((it) => o.isItemFav(it)).length;
  const defs: [LanQuickChip, string, number][] = [
    ["all", tr("全部"), o.items.length],
    ["installed", tr("已安装"), installedCount],
  ];
  if (updateCount > 0 || cur === "updates") defs.push(["updates", tr("可更新"), updateCount]);
  defs.push(["git", tr("git"), gitCount], ["fav", tr("收藏"), favCount]);
  for (const [id, label, count] of defs) {
    const b = el("button", `lan-qchip${cur === id ? " on" : ""}`);
    b.type = "button";
    b.dataset.chip = id;
    b.append(el("span", "", label), el("span", "lan-qchip-cnt", String(count)));
    b.onclick = () => {
      setLanChip(f, id);
      o.onChange();
    };
    row.append(b);
  }
  for (const c of f.cats) {
    const label = c || tr("未分类");
    const chip = el("button", "lan-qchip on", `${label} ×`);
    chip.type = "button";
    chip.onclick = () => {
      f.cats = f.cats.filter((x) => x !== c);
      o.onChange();
    };
    row.append(chip);
  }
  return row;
}

function makeFavButton(
  it: LanMarketItem,
  favOn: boolean,
  ro: boolean,
  onToggle: (it: LanMarketItem) => void,
): HTMLElement {
  const btn = el("button", `lan-fav-btn${favOn ? " on" : ""}`);
  btn.type = "button";
  const label = favOn ? tr("取消收藏") : tr("收藏");
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.setAttribute("aria-pressed", String(favOn));
  btn.disabled = ro;
  btn.append(icon("star", { size: 14 }));
  btn.onkeydown = (ev) => ev.stopPropagation();
  btn.onclick = (ev) => {
    ev.stopPropagation();
    onToggle(it);
  };
  return btn;
}

function buildListItem(it: LanMarketItem, active: boolean, o: LanMarketMasterOpts): HTMLElement {
  const row = el("div", `lan-md-item${active ? " on" : ""}`);
  row.setAttribute("role", "button");
  row.tabIndex = 0;
  row.dataset.key = it.key;
  const pick = (): void => {
    if (selectedKey !== it.key) detailTab = "overview";
    selectedKey = it.key;
    o.onRepaint();
  };
  row.onclick = pick;
  row.onkeydown = (ev) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    ev.preventDefault();
    pick();
  };
  const main = el("div", "lan-md-item-main");
  const top = el("div", "lan-md-item-top");
  top.append(el("span", "lan-md-item-name", it.name || it.id));
  if (it.installed) top.append(el("span", `lan-dot${it.hasUpdate ? " warn" : " ok"}`));
  else if (it.localExists) top.append(el("span", "lan-dot warn"));
  else if (it.delivery === "archive" && !it.providers.length) top.append(el("span", "lan-dot danger"));
  const desc = it.description || (it.delivery === "git" && it.git ? it.git.url : it.category || tr("未分类"));
  let deliveryShort = tr("直传");
  if (it.delivery === "git") deliveryShort = tr("git");
  else if (it.delivery === "config-fragment") deliveryShort = tr("配置");
  const meta = el(
    "div",
    "lan-md-item-meta",
    [tr(lanTypeLabel(it.type)), deliveryShort, `v${it.version}`, it.nickname || it.hostname]
      .filter(Boolean)
      .join(" · "),
  );
  main.append(top, el("div", "lan-md-item-desc", desc), meta);
  row.append(typeGlyph(it, 14), main, makeFavButton(it, o.isItemFav(it), o.acts.ro, o.onToggleFav));
  return row;
}

function lanListScrollKey(f: LanFilter): string {
  return JSON.stringify([f.cats, f.type, f.installed, f.onlyUpdates ?? false, f.chip ?? "all", f.q, f.sort]);
}

function buildListPane(o: LanMarketMasterOpts, list: LanMarketItem[], cur: LanMarketItem | null): HTMLElement {
  const pane = el("aside", "lan-md-list");
  const head = el("div", "lan-md-list-head");
  const updateCount = o.items.filter((it) => it.installed && it.hasUpdate).length;
  const searchRow = el("div", "lan-md-search-row");
  searchRow.append(
    lanSearchBox({
      value: o.filter.q,
      onCommit: (q) => {
        o.filter.q = q;
        o.onChange();
      },
    }),
    buildFilterPopover(o),
  );
  const sortLabel = SORTS.find((s) => s.id === o.filter.sort)?.label ?? SORTS[0].label;
  const meta = el("div", "lan-md-list-meta");
  meta.append(
    el("span", "", tr("共 {p1} 条", { p1: list.length })),
    el("span", "spacer"),
    el("span", "", tr(sortLabel)),
  );
  head.append(searchRow, buildQuickChips(o, updateCount), meta);

  const body = el("div", "lan-md-items");
  // 整页重画（`paintExtIfOpen`）后按 key 还原滚动位置；换筛选 / 搜索时 key 变了，新结果从顶部看起。
  body.dataset.keepScroll = `lan-md-list:${lanListScrollKey(o.filter)}`;
  if (!list.length) {
    body.append(el("div", "lan-md-empty", o.loading ? tr("查询中…") : tr("没有符合筛选的条目")));
  } else {
    const shown = Math.min(o.visible, list.length);
    for (const it of list.slice(0, shown)) body.append(buildListItem(it, cur?.key === it.key, o));
    if (shown < list.length) {
      const more = el(
        "button",
        "btn lan-md-more",
        tr("再显示 {p1} 条", { p1: Math.min(LAN_PAGE, list.length - shown) }),
      );
      more.type = "button";
      more.onclick = () => o.onVisible(shown + LAN_PAGE);
      body.append(more);
    }
  }
  pane.append(head, body);
  return pane;
}

function detailBadges(it: LanMarketItem): HTMLElement | null {
  const badges: HTMLElement[] = [];
  if (it.installed) badges.push(makeBadge(it.hasUpdate ? tr("有新版本") : tr("已安装"), it.hasUpdate ? "warn" : "ok"));
  if (!it.installed && it.localExists) badges.push(makeBadge(tr("本地已有"), "warn"));
  if (it.delivery === "git") badges.push(makeBadge(tr("git 载体"), "accent"));
  if (it.delivery === "archive" && !it.providers.length) badges.push(makeBadge(tr("无镜像"), "danger"));
  if (it.needsNetwork && it.delivery !== "git") badges.push(makeBadge(tr("需联网"), "lan-review"));
  if (it.needsVars) badges.push(makeBadge(tr("需填变量"), "warn"));
  if (it.gitStale === "mirror") badges.push(makeBadge(tr("可能陈旧"), "warn"));
  if (it.gitStale === "offline") badges.push(makeBadge(tr("离线：可能不是最新"), "warn"));
  if (!badges.length) return null;
  const row = el("div", "lan-dh-badges");
  row.append(...badges);
  return row;
}

function kvCard(label: string, value: string, mono = false, full = false): HTMLElement {
  const card = el("div", `lan-kv${full ? " full" : ""}`);
  card.append(el("div", "lan-kv-k", label), el("div", `lan-kv-v${mono ? " mono" : ""}`, value || "—"));
  return card;
}

function buildOverviewTab(it: LanMarketItem, o: LanMarketMasterOpts): HTMLElement {
  const box = el("div", "lan-detail-section");
  if (isOtherV1LocalItem(it, o.acts.selfNodeId)) {
    box.append(
      el(
        "div",
        "lan-detail-warn",
        tr("此条目为他人发布的直接上传包（v1）；非原发布者不能提交覆盖，如需修改请回「发布共享…」以自己名义另发。"),
      ),
    );
  }
  if (it.description) box.append(el("div", "lan-detail-desc", it.description));
  const grid = el("div", "lan-kv-grid");
  const who = `${it.nickname || it.hostname} · ${it.publisher.slice(0, 8)}`;
  grid.append(
    kvCard(tr("交付形式"), deliveryText(it)),
    kvCard(
      it.delivery === "git" ? tr("Git 仓库") : tr("提供字节"),
      it.delivery === "git" && it.git ? it.git.url : it.providerLabel || tr("本机"),
      it.delivery === "git",
    ),
    kvCard(tr("原发布者"), who),
    kvCard(tr("分类"), it.category || tr("未分类")),
  );
  if (it.installedPath && !o.acts.ro) grid.append(kvCard(tr("本地路径"), it.installedPath, true, true));
  box.append(grid);
  if (it.notes) box.append(kvCard(tr("发布备注"), it.notes, false, true));
  return box;
}

function gitLinkCard(label: string, text: string, href: string): HTMLElement {
  const card = el("div", "lan-kv full");
  card.append(el("div", "lan-kv-k", label));
  if (!href) {
    card.append(el("div", "lan-kv-v mono", text || "—"));
    return card;
  }
  const a = el("a", "lan-kv-v mono gw-detail-link", text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  card.append(a);
  return card;
}

function buildNodesTab(it: LanMarketItem): HTMLElement {
  const box = el("div", "lan-detail-section");
  if (it.delivery === "git") {
    if (!it.git) {
      box.append(el("div", "lan-detail-warn", tr("缺少 Git 载体信息，暂无法读取仓库地址与提交。")));
      return box;
    }
    const grid = el("div", "lan-kv-grid");
    grid.append(
      gitLinkCard(tr("仓库地址"), it.git.url, giteaWebUrl(it.git.url)),
      gitLinkCard(
        tr("当前提交"),
        it.git.commit,
        giteaWebUrl(it.git.url, `/commit/${encodeURIComponent(it.git.commit)}`),
      ),
    );
    const collab = giteaWebUrl(it.git.url, "/settings/collaboration");
    box.append(grid);
    if (collab) {
      const a = el("a", "btn gw-btn-sm gw-collab-link", tr("管理协作者"));
      a.href = collab;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      box.append(a);
    }
    return box;
  }
  box.append(kvCard("SHA-256", it.sha256, true, true));
  box.append(el("div", "lan-detail-subh", tr("提供字节的在线节点")));
  if (!it.providers.length) {
    box.append(el("div", "lan-detail-warn", tr("当前没有在线节点持有这个条目的字节，暂时无法安装。")));
    return box;
  }
  const list = el("div", "lan-provider-list");
  for (const p of it.providers) {
    const row = el("div", "lan-provider-row");
    row.append(
      el("span", "lan-dot ok"),
      el("span", "lan-provider-name", p.nickname || p.hostname || p.nodeId.slice(0, 8)),
      el("span", "lan-provider-id mono", p.nodeId.slice(0, 8)),
      el("span", "spacer"),
      makeBadge(tr("已校验"), "ok"),
    );
    list.append(row);
  }
  box.append(list);
  return box;
}

function buildMetaTab(it: LanMarketItem): HTMLElement {
  const box = el("div", "lan-detail-section");
  box.append(
    kvCard(tr("依赖"), it.dependencies ?? tr("无"), Boolean(it.dependencies), true),
    kvCard(
      tr("环境变量"),
      it.requiredVars?.length ? it.requiredVars.join(", ") : tr("不需要"),
      Boolean(it.requiredVars?.length),
      true,
    ),
    kvCard(tr("备注"), it.notes ?? tr("无"), false, true),
  );
  return box;
}

interface TabDef {
  id: LanDetailTab;
  label: string;
  cnt?: string;
  tone?: string;
}

function detailTabsFor(it: LanMarketItem, o: LanMarketMasterOpts): TabDef[] {
  if (isGitWorkbenchItem(it)) {
    const cnt = o.workbench.tabBadges(it, o.sources);
    return [
      { id: "overview", label: tr("概览") },
      { id: "changes", label: tr("变更与发布"), cnt: cnt.changes, tone: cnt.changesTone },
      { id: "history", label: tr("历史与回滚"), cnt: cnt.history },
      { id: "carriers", label: tr("载体与运维"), cnt: cnt.carriers, tone: cnt.carriersTone },
      { id: "meta", label: tr("依赖与备注") },
    ];
  }
  const tabs: TabDef[] = [{ id: "overview", label: tr("概览") }];
  if (isSelfV1LocalItem(it, o.acts.selfNodeId)) tabs.push({ id: "publish", label: tr("提交更新") });
  tabs.push({
    id: "nodes",
    label: it.delivery === "git" ? tr("Git 载体") : tr("节点与校验 ({p1})", { p1: it.providers.length }),
  });
  tabs.push({ id: "meta", label: tr("依赖与备注") });
  return tabs;
}

function buildDetailBody(it: LanMarketItem, tab: LanDetailTab, o: LanMarketMasterOpts): HTMLElement {
  const isGw = tab === "changes" || tab === "history" || tab === "carriers";
  const body = el("div", `lan-detail-body${isGw || tab === "publish" ? " is-gw" : ""}`);
  // 同一条目 / 同一页签的后台重画保住滚动；切条目或切页签时 key 变了，从顶部看起。
  body.dataset.keepScroll = `lan-md-detail:${it.key}:${tab}`;
  if (isGw) body.append(o.workbench.renderGitTab(tab, it, o.sources));
  else if (tab === "publish") body.append(o.workbench.renderV1UpdateTab(it, o.sources));
  else if (tab === "nodes") body.append(buildNodesTab(it));
  else if (tab === "meta") body.append(buildMetaTab(it));
  else body.append(buildOverviewTab(it, o));
  return body;
}

function buildDetailPane(it: LanMarketItem | null, o: LanMarketMasterOpts): HTMLElement {
  const pane = el("section", "lan-md-detail");
  if (!it) {
    pane.append(el("div", "lan-md-empty is-center", tr("从左侧选择一个条目查看详情")));
    return pane;
  }
  const head = el("div", "lan-detail-head");
  const top = el("div", "lan-dh-top");
  const info = el("div", "lan-dh-info");
  const titleRow = el("div", "lan-dh-title");
  titleRow.append(el("span", "", it.name || it.id), makeBadge(it.id, "mono"));
  const sub = el(
    "div",
    "lan-dh-sub",
    [
      `${tr(lanTypeLabel(it.type))} · v${it.version}`,
      topCat(it.category) || tr("未分类"),
      tr("{p1} 发布于 {p2}", { p1: it.nickname || it.hostname, p2: it.at ? fmtRelative(it.at) : "—" }),
    ].join(" · "),
  );
  info.append(titleRow, sub);
  const actWrap = lanRowActs(it, o.acts);
  actWrap.classList.add("lan-detail-acts");
  top.append(typeGlyph(it, 20, "lg"), info, makeFavButton(it, o.isItemFav(it), o.acts.ro, o.onToggleFav), actWrap);
  head.append(top);
  const badges = detailBadges(it);
  if (badges) head.append(badges);

  const def = detailTabsFor(it, o);
  if (!def.some((d) => d.id === detailTab)) detailTab = "overview";
  const tabs = el("div", "lan-detail-tabs");
  for (const d of def) {
    const b = el("button", `lan-dtab${detailTab === d.id ? " on" : ""}`);
    b.type = "button";
    b.dataset.tab = d.id;
    b.append(el("span", "", d.label));
    if (d.cnt) b.append(el("span", `gw-tab-cnt${d.tone ? ` ${d.tone}` : ""}`, d.cnt));
    b.onclick = () => {
      detailTab = d.id;
      if (d.id === "changes" || d.id === "history" || d.id === "carriers") {
        o.workbench.openGitTab(d.id, it, o.sources);
      }
      o.onRepaint();
    };
    tabs.append(b);
  }
  pane.append(head, tabs, buildDetailBody(it, detailTab, o));
  return pane;
}

/** 渲染「技能与插件」主从双栏视图。 */
export function lanMarketMaster(o: LanMarketMasterOpts): HTMLElement {
  o.workbench.setTabSync((tab) => {
    detailTab = tab;
  });
  const cur = resolveSelected(o.filtered);
  const box = el("div", "lan-md-box");
  const root = el("div", "lan-md-root");
  root.append(buildListPane(o, o.filtered, cur), buildDetailPane(cur, o));
  box.append(root);
  return box;
}
