/**
 * 局域网市场「技能与插件」主从详情视图（Variant A，与插件市场 / MCP 市场同构）。
 *
 * 左栏：搜索 + 筛选弹出（类型 / 分类 / 只看已安装 / 只看有更新 / 排序）+ 快捷筛选芯片 + 紧凑条目清单。
 * 右栏：标题 / 状态徽标 / 操作区 + 概览 / 节点与校验（或 Git 载体） / 依赖与备注。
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
  LAN_PAGE,
  LAN_PLUGIN_TYPES,
  lanRowActs,
  lanSearchBox,
  lanTypeLabel,
  SORTS,
  topCat,
  type LanFilter,
  type LanRowActions,
  type LanSort,
} from "./lan-market-filter.ts";
import type { LanMarketItem } from "./ext-manager.ts";

export type LanDetailTab = "overview" | "nodes" | "meta";

export interface LanMarketMasterOpts {
  items: LanMarketItem[];
  filtered: LanMarketItem[];
  filter: LanFilter;
  visible: number;
  loading: boolean;
  acts: LanRowActions;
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

function typeIconName(type: LanMarketItem["type"]): IconName {
  if (type === "extension") return "box";
  if (type === "mcp") return "tool";
  return "layers";
}

function typeGlyph(type: LanMarketItem["type"], size: number, cls = ""): HTMLElement {
  const box = el("div", `lan-type-ico ${type}${cls ? ` ${cls}` : ""}`);
  box.append(icon(typeIconName(type), { size }));
  return box;
}

function hasActiveFilter(f: LanFilter): boolean {
  return Boolean(f.cats.length || f.type || f.installed || f.onlyUpdates);
}

function resolveSelected(list: LanMarketItem[]): LanMarketItem | null {
  const hit = selectedKey ? list.find((it) => it.key === selectedKey) : undefined;
  const cur = hit ?? list[0] ?? null;
  selectedKey = cur?.key ?? null;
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
  const scope = filterExceptCats(o.items, f);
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

function buildToggleRow(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const row = el("label", "lan-only lan-pop-only");
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = checked;
  cb.onchange = () => onChange(cb.checked);
  row.append(cb, el("span", "", label));
  return row;
}

function buildFilterPopover(o: LanMarketMasterOpts, updateCount: number): HTMLElement {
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
  menu.append(
    buildToggleRow(tr("只看已安装"), f.installed, (checked) => {
      f.installed = checked;
      if (checked) f.onlyUpdates = false;
      o.onChange();
    }),
    buildToggleRow(tr("只看有更新 ({p1})", { p1: updateCount }), Boolean(f.onlyUpdates), (checked) => {
      f.onlyUpdates = checked;
      if (checked) f.installed = false;
      o.onChange();
    }),
  );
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
  const row = el("div", "lan-quick-chips");
  const allOn = !f.installed && !f.onlyUpdates && !f.type;
  const bAll = el("button", `lan-qchip${allOn ? " on" : ""}`, tr("全部"));
  bAll.type = "button";
  bAll.onclick = () => {
    f.installed = false;
    f.onlyUpdates = false;
    f.type = "";
    o.onChange();
  };
  const bInst = el("button", `lan-qchip${f.installed && !f.onlyUpdates ? " on" : ""}`, tr("已安装"));
  bInst.type = "button";
  bInst.onclick = () => {
    f.installed = true;
    f.onlyUpdates = false;
    o.onChange();
  };
  row.append(bAll, bInst);
  if (updateCount > 0 || f.onlyUpdates) {
    const bUpd = el("button", `lan-qchip${f.onlyUpdates ? " on" : ""}`, tr("可更新 {p1}", { p1: updateCount }));
    bUpd.type = "button";
    bUpd.onclick = () => {
      f.onlyUpdates = !f.onlyUpdates;
      if (f.onlyUpdates) f.installed = false;
      o.onChange();
    };
    row.append(bUpd);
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

function buildListItem(it: LanMarketItem, active: boolean, onRepaint: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.className = `lan-md-item${active ? " on" : ""}`;
  btn.type = "button";
  const main = el("div", "lan-md-item-main");
  const top = el("div", "lan-md-item-top");
  top.append(el("span", "lan-md-item-name", it.name || it.id));
  if (it.installed) top.append(el("span", `lan-dot${it.hasUpdate ? " warn" : " ok"}`));
  else if (it.delivery === "archive" && !it.providers.length) top.append(el("span", "lan-dot danger"));
  const desc = it.description || (it.delivery === "git" && it.git ? it.git.url : it.category || tr("未分类"));
  const meta = el(
    "div",
    "lan-md-item-meta",
    [tr(lanTypeLabel(it.type)), `v${it.version}`, it.nickname || it.hostname].filter(Boolean).join(" · "),
  );
  main.append(top, el("div", "lan-md-item-desc", desc), meta);
  btn.append(typeGlyph(it.type, 14), main);
  btn.onclick = () => {
    selectedKey = it.key;
    onRepaint();
  };
  return btn;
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
    buildFilterPopover(o, updateCount),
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
  if (!list.length) {
    body.append(el("div", "lan-md-empty", o.loading ? tr("查询中…") : tr("没有符合筛选的条目")));
  } else {
    const shown = Math.min(o.visible, list.length);
    for (const it of list.slice(0, shown)) body.append(buildListItem(it, cur?.key === it.key, o.onRepaint));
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

function buildOverviewTab(it: LanMarketItem): HTMLElement {
  const box = el("div", "lan-detail-section");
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

function buildDetailPane(it: LanMarketItem | null, acts: LanRowActions, onRepaint: () => void): HTMLElement {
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
  const actWrap = lanRowActs(it, acts);
  actWrap.classList.add("lan-detail-acts");
  top.append(typeGlyph(it.type, 20, "lg"), info, actWrap);
  head.append(top);
  const badges = detailBadges(it);
  if (badges) head.append(badges);

  const tabs = el("div", "lan-detail-tabs");
  const def: [LanDetailTab, string][] = [
    ["overview", tr("概览")],
    ["nodes", it.delivery === "git" ? tr("Git 载体") : tr("节点与校验 ({p1})", { p1: it.providers.length })],
    ["meta", tr("依赖与备注")],
  ];
  for (const [id, label] of def) {
    const b = el("button", `lan-dtab${detailTab === id ? " on" : ""}`, label);
    b.type = "button";
    b.onclick = () => {
      detailTab = id;
      onRepaint();
    };
    tabs.append(b);
  }
  const body = el("div", "lan-detail-body");
  if (detailTab === "nodes") body.append(buildNodesTab(it));
  else if (detailTab === "meta") body.append(buildMetaTab(it));
  else body.append(buildOverviewTab(it));
  pane.append(head, tabs, body);
  return pane;
}

/** 渲染「技能与插件」主从双栏视图。 */
export function lanMarketMaster(o: LanMarketMasterOpts): HTMLElement {
  const cur = resolveSelected(o.filtered);
  const box = el("div", "lan-md-box");
  const root = el("div", "lan-md-root");
  root.append(buildListPane(o, o.filtered, cur), buildDetailPane(cur, o.acts, o.onRepaint));
  box.append(root);
  return box;
}
