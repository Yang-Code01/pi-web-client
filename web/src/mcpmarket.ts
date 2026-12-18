/**
 * MCP 市场：列表 + 详情的双栏界面（与插件市场同一套 `.md-*`）。
 * 左边是 Registry 服务 + 本机已装的 MCP（含 pi-mcp-adapter 管的那些），右边是选中项的详情：
 * 概览 / 配置（含安装表单、启停、更新、删除）/ 工具。安装表单仍由 App 的 `mcpInstallForm` 画。
 */
import { tr } from "./i18n/index.ts";
import { createEl as el } from "./chat.ts";
import { mdBtn, mdEmpty, mdFilter, mdMenuGroup, mdNote, mdRoot, mdRow, mdSearch } from "./ext-md.ts";
import {
  fmtClock,
  formatCount,
  installedByName,
  itemSub,
  kindLabel,
  mcpKinds,
  rankMcpSearch,
  scopeLabel,
  serverForItem,
  MCP_KINDS,
  type McpCategory,
  type McpMarketActions,
  type McpMarketItem,
  type McpMarketState,
  type McpRow,
  type McpInstalledServer,
} from "./mcpmarket-shared.ts";
import { adapterDetail, manualDetail, registryDetail, serverDetail } from "./mcpmarket-detail.ts";

export type {
  McpAdapterServer,
  McpCategory,
  McpDetailTab,
  McpDir,
  McpFieldView,
  McpInstalledServer,
  McpMarketActions,
  McpMarketItem,
  McpMarketState,
  McpOptionView,
  McpSort,
} from "./mcpmarket-shared.ts";
export { mcpKinds, rankMcpSearch, sortMcp } from "./mcpmarket-shared.ts";

const MANUAL_KEY = "__manual__";

interface McpRowSet {
  rows: McpRow[];
  rankedCount: number;
  limit: number;
}

function mcpMatchesFilter(item: McpMarketItem, state: McpMarketState, actions: McpMarketActions): boolean {
  if (state.category !== "all" && !mcpKinds(item).includes(state.category)) return false;
  if (state.onlyInstalled && !installedByName(item, state, actions)) return false;
  return true;
}

function registryRowFor(
  item: McpMarketItem,
  state: McpMarketState,
  actions: McpMarketActions,
  matched: Set<McpInstalledServer>,
): McpRow {
  const server = serverForItem(item, state);
  if (server) matched.add(server);
  return {
    key: `reg:${item.name}`,
    kind: "registry",
    name: item.title || item.name,
    sub: itemSub(item),
    installed: Boolean(server) || installedByName(item, state, actions),
    update: Boolean(server?.version.update),
    item,
    server: server ?? undefined,
  };
}

function installedExtraRows(state: McpMarketState, matched: Set<McpInstalledServer>): McpRow[] {
  const q = state.query.trim().toLowerCase();
  const out: McpRow[] = [];
  for (const s of state.installedMcp) {
    if (matched.has(s)) continue;
    if (q && !`${s.name} ${s.transport ?? ""} ${s.source}`.toLowerCase().includes(q)) continue;
    out.push({
      key: `srv:${s.source}:${s.name}`,
      kind: "installed",
      name: s.name,
      sub: [s.transport ?? "—", scopeLabel(s.scope)].join(" · "),
      installed: true,
      update: Boolean(s.version.update),
      server: s,
    });
  }
  for (const a of state.adapters) {
    if (q && !`${a.name} ${a.file}`.toLowerCase().includes(q)) continue;
    out.push({
      key: `adp:${a.name}`,
      kind: "adapter",
      name: a.name,
      sub: tr("由扩展管理"),
      installed: a.enabled,
      update: false,
      adapter: a,
    });
  }
  return out;
}

function buildMcpRows(state: McpMarketState, actions: McpMarketActions): McpRowSet {
  const items = state.items ?? [];
  const filtered = items.filter((item) => mcpMatchesFilter(item, state, actions));
  const ranked = rankMcpSearch(filtered, state.query, state.sort, state.dir);
  const limit = Math.max(12, state.visible);
  const matched = new Set<McpInstalledServer>();
  const rows = ranked.slice(0, limit).map((item) => registryRowFor(item, state, actions, matched));
  rows.push(...installedExtraRows(state, matched));
  return { rows, rankedCount: ranked.length, limit };
}

function mcpKindCount(k: string, items: McpMarketItem[]): number {
  return k === "all"
    ? items.length
    : items.filter((p) => mcpKinds(p).includes(k as Exclude<McpCategory, "all">)).length;
}

function mcpFilterGroups(
  state: McpMarketState,
  actions: McpMarketActions,
  items: McpMarketItem[],
): { label: string; active?: boolean; onclick: () => void }[][] {
  const kinds = MCP_KINDS.map((k) => {
    const label =
      k.id === "all"
        ? `${tr("全部")} (${formatCount(items.length)})`
        : `${kindLabel(k.id)} (${formatCount(mcpKindCount(k.id, items))})`;
    return { label, active: state.category === k.id, onclick: () => actions.onCategory(k.id) };
  });
  return [
    kinds,
    [
      { label: tr("Star 数"), active: state.sort === "stars", onclick: () => actions.onSort("stars", state.dir) },
      { label: tr("名称"), active: state.sort === "name", onclick: () => actions.onSort("name", state.dir) },
    ],
    [
      { label: tr("降序"), active: state.dir === "desc", onclick: () => actions.onSort(state.sort, "desc") },
      { label: tr("升序"), active: state.dir === "asc", onclick: () => actions.onSort(state.sort, "asc") },
    ],
    [
      {
        label: tr("只显示已安装"),
        active: state.onlyInstalled,
        onclick: () => actions.onOnlyInstalled(!state.onlyInstalled),
      },
      { label: tr("重新读取已装清单"), onclick: () => actions.onRefreshInventory() },
      { label: tr("刷新目录"), onclick: () => actions.onRefresh() },
      { label: tr("导出日志"), onclick: () => actions.onExportLog() },
    ],
  ];
}

function mcpToolsRow(state: McpMarketState, actions: McpMarketActions, items: McpMarketItem[]): HTMLElement {
  const tools = el("div", "md-list-tools");
  tools.append(mdSearch(tr("搜索 MCP 服务（官方 MCP Registry）"), state.query, (v) => actions.onQuery(v)));
  const dirty = state.category !== "all" || state.sort !== "stars" || state.dir !== "desc" || state.onlyInstalled;
  tools.append(
    mdFilter(tr("筛选"), dirty, (menu) => {
      const [kinds, sorts, dirs, ops] = mcpFilterGroups(state, actions, items);
      const groups = [
        mdMenuGroup(tr("安装方式"), kinds),
        mdMenuGroup(tr("排序字段"), sorts),
        mdMenuGroup(tr("排序方向"), dirs),
        mdMenuGroup(tr("操作"), ops),
      ];
      for (const g of groups) menu.append(g);
    }),
  );
  return tools;
}

function mcpMetaRow(state: McpMarketState, actions: McpMarketActions, rows: McpRow[]): HTMLElement {
  const meta = el("div", "md-list-meta");
  meta.append(el("span", "md-grow", tr("共 {p1} 项", { p1: rows.length })));
  const onlyBtn = el(
    "button",
    `md-chip${state.onlyInstalled ? " on" : ""}`,
    tr("只看已安装（{p1}）", { p1: state.installedMcp.length + state.adapters.length }),
  );
  onlyBtn.type = "button";
  onlyBtn.onclick = () => actions.onOnlyInstalled(!state.onlyInstalled);
  const manualBtn = el("button", "md-chip", tr("手动添加"));
  manualBtn.type = "button";
  manualBtn.onclick = () => actions.onSelect(MANUAL_KEY);
  meta.append(onlyBtn, manualBtn);
  return meta;
}

function mcpNoteText(state: McpMarketState): { text: string; tone: "danger" | "muted" } | null {
  if (state.error) return { text: state.error, tone: "danger" };
  if (!state.items) return null;
  if (state.building) {
    return {
      text: tr(
        "排行数据正在后台建立（第一次要几分钟，取决于网络），现在显示的是 Registry 的直接搜索结果，没有 star；建好后这里会自动换成排行。",
      ),
      tone: "muted",
    };
  }
  if (state.truncated) return { text: tr("Registry 条目太多，排行只统计了前面的一部分。"), tone: "muted" };
  if (state.starsComplete) return null;
  if (state.hasToken) return { text: tr("部分仓库的 star 没查到。"), tone: "muted" };
  return { text: tr("没登录 GitHub CLI（gh），star 只查到一部分：运行 gh auth login 后排行更准。"), tone: "muted" };
}

function mcpNotes(state: McpMarketState): HTMLElement[] {
  const out: HTMLElement[] = [];
  const note = mcpNoteText(state);
  if (note) out.push(mdNote(note.text, note.tone));
  if (state.mcpErrors.length) out.push(mdNote(state.mcpErrors.join("; "), "danger"));
  if (!state.items && state.loading) out.push(mdNote(tr("正在加载 MCP 目录…"), "muted"));
  if (!state.mcpReady) out.push(mdNote(tr("后台连接 MCP 服务器中，连上一个更新一个状态…"), "muted"));
  return out;
}

function mcpUpdateBanner(state: McpMarketState, actions: McpMarketActions, updates: number): HTMLElement | null {
  if (!updates) return null;
  const banner = el("div", "md-banner");
  banner.append(el("span", "", tr("有 {p1} 项已安装的 MCP 可更新", { p1: updates })));
  const updating = state.ops.some((o) => o.op === "pkg.update" || o.op === "mcp.bump");
  banner.append(
    mdBtn(updating ? tr("更新中…") : tr("全部更新（{p1}）", { p1: updates }), {
      kind: "primary",
      busy: updating,
      disabled: state.readOnly || updating,
      onclick: () => actions.onUpdateAll(),
    }),
  );
  return banner;
}

function fillMcpListHead(
  listHead: HTMLElement,
  state: McpMarketState,
  actions: McpMarketActions,
  items: McpMarketItem[],
  rows: McpRow[],
  updates: number,
): void {
  listHead.append(mcpToolsRow(state, actions, items), mcpMetaRow(state, actions, rows));
  for (const n of mcpNotes(state)) listHead.append(n);
  const banner = mcpUpdateBanner(state, actions, updates);
  if (banner) listHead.append(banner);
}

function mcpRowEnd(r: McpRow): { text?: string; tone?: "ok" | "warn" } {
  if (r.update) return { text: tr("可更新"), tone: "warn" };
  if (r.kind === "registry") return r.installed ? { text: tr("✓ 已安装"), tone: "ok" } : {};
  const disabled = r.kind === "installed" ? !r.server?.enabled : !r.adapter?.enabled;
  if (disabled) return { text: tr("已停用"), tone: "warn" };
  return r.kind === "installed" ? { text: tr("已连接"), tone: "ok" } : {};
}

function fillMcpListBody(
  listBody: HTMLElement,
  state: McpMarketState,
  actions: McpMarketActions,
  rows: McpRow[],
  selectedKey: string,
): void {
  if (!state.items && !state.error) {
    listBody.append(mdEmpty(tr("正在加载 MCP 目录…")));
    return;
  }
  if (!state.items) {
    const box = el("div", "md-empty fill");
    box.append(el("div", "", tr("读不到 MCP 目录")), mdBtn(tr("重试"), { onclick: () => actions.onRefresh() }));
    listBody.append(box);
    return;
  }
  if (!rows.length) {
    listBody.append(mdEmpty(tr("没有找到匹配的 MCP 服务。")));
    return;
  }
  for (const r of rows) {
    const end = mcpRowEnd(r);
    listBody.append(
      mdRow({
        active: r.key === selectedKey,
        iconName: "tool",
        iconKind: r.kind === "adapter" ? "adapter" : "mcp",
        name: r.name,
        sub: r.sub,
        end: end.text,
        endTone: end.tone,
        onclick: () => actions.onSelect(r.key),
      }),
    );
  }
}

function fillMcpListFoot(
  listFoot: HTMLElement,
  state: McpMarketState,
  actions: McpMarketActions,
  rankedCount: number,
  limit: number,
): void {
  if (!state.items) return;
  const shown = Math.min(rankedCount, limit);
  if (rankedCount > shown) {
    listFoot.append(
      mdBtn(tr("加载更多（还有 {p1} 个）", { p1: rankedCount - shown }), {
        onclick: () => actions.onVisible(limit + 30),
      }),
    );
  }
  if (state.checkedAt) {
    listFoot.append(
      el(
        "div",
        "md-list-more",
        state.checking ? tr("检查版本中…") : tr("检查于 {p1}", { p1: fmtClock(state.checkedAt) }),
      ),
    );
  }
}

function fillMcpDetail(
  detail: HTMLElement,
  state: McpMarketState,
  actions: McpMarketActions,
  selectedKey: string,
  selectedRow: McpRow | null,
): void {
  if (selectedKey === MANUAL_KEY) detail.append(...manualDetail(state, actions));
  else if (!selectedRow) detail.append(mdEmpty(tr("从左边选一个 MCP 服务")));
  else if (selectedRow.kind === "adapter") detail.append(...adapterDetail(selectedRow.adapter!));
  else if (selectedRow.kind === "installed") detail.append(...serverDetail(selectedRow.server!, state, actions));
  else detail.append(...registryDetail(selectedRow.item!, selectedRow.server ?? null, state, actions));
}

export function renderMcpMarket(state: McpMarketState, actions: McpMarketActions): HTMLElement {
  const { root, listHead, listBody, listFoot, detail } = mdRoot();
  const items = state.items ?? [];
  const { rows, rankedCount, limit } = buildMcpRows(state, actions);
  const allKeys = [...rows.map((r) => r.key), MANUAL_KEY];
  const selectedKey =
    state.selected && allKeys.includes(state.selected) ? state.selected : (rows[0]?.key ?? MANUAL_KEY);
  const selectedRow = rows.find((r) => r.key === selectedKey) ?? null;
  const updates = state.installedMcp.filter((s) => s.version.update).length;
  fillMcpListHead(listHead, state, actions, items, rows, updates);
  fillMcpListBody(listBody, state, actions, rows, selectedKey);
  fillMcpListFoot(listFoot, state, actions, rankedCount, limit);
  fillMcpDetail(detail, state, actions, selectedKey, selectedRow);
  return root;
}
