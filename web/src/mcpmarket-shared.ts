/**
 * MCP 市场的类型与纯函数 / 小工具，供 mcpmarket.ts 与 mcpmarket-detail.ts 共用。
 */
import { tr } from "./i18n/index.ts";
import { createEl as el } from "./chat.ts";
import { formatCount, type MarketOp } from "./pluginmarket.ts";

export type McpCategory = "all" | "npm" | "pypi" | "oci" | "remote";
export type McpSort = "stars" | "name";
export type McpDir = "desc" | "asc";
export type McpDetailTab = "overview" | "config" | "tools";

export interface McpFieldView {
  name: string;
  description: string;
  required: boolean;
  secret: boolean;
  default: string | null;
  template?: string | null;
}

export interface McpOptionView {
  kind: "npm" | "pypi" | "oci" | "remote";
  label: string;
  identifier: string;
  version: string | null;
  url?: string;
  transport: string;
  env: McpFieldView[];
  headers: McpFieldView[];
  args: string[];
  unavailable?: string;
}

export interface McpMarketItem {
  name: string;
  title: string;
  description: string;
  version: string;
  repo: string | null;
  stars: number;
  options: McpOptionView[];
}

export interface McpInstalledServer {
  name: string;
  scope: string;
  source: string;
  enabled: boolean;
  exposure: string | null;
  transport: string | null;
  state: string | null;
  tools: string[];
  error: string | null;
  version: {
    registry: string | null;
    identifier: string | null;
    version: string | null;
    latest: string | null;
    update: boolean;
  };
}

export interface McpAdapterServer {
  name: string;
  file: string;
  transport: string | null;
  enabled: boolean;
}

export interface McpMarketState {
  query: string;
  category: McpCategory;
  sort: McpSort;
  dir: McpDir;
  items: McpMarketItem[] | null;
  error: string | null;
  loading: boolean;
  installedMcp: McpInstalledServer[];
  mcpErrors: string[];
  adapters: McpAdapterServer[];
  installedText: string;
  readOnly: boolean;
  scope: "global" | "project";
  canProject: boolean;
  building: boolean;
  starsComplete: boolean;
  hasToken: boolean;
  truncated: boolean;
  onlyInstalled: boolean;
  visible: number;
  ops: MarketOp[];
  selected: string | null;
  detailTab: McpDetailTab;
  formItem: string | null;
  manual: { name: string; url: string; cmd: string };
  checkedAt: number | null;
  mcpReady: boolean;
  checking: boolean;
  armedKey: string | null;
}

export interface McpMarketActions {
  onQuery(query: string): void;
  onCategory(category: McpCategory): void;
  onSort(sort: McpSort, dir: McpDir): void;
  onOnlyInstalled(only: boolean): void;
  onVisible(n: number): void;
  onSelect(key: string): void;
  onDetailTab(tab: McpDetailTab): void;
  onOpenInstall(item: McpMarketItem): void;
  renderInstallForm(host: HTMLElement, item: McpMarketItem): void;
  onUpdate(server: McpInstalledServer): void;
  onUpdateAll(): void;
  onToggleServer(server: McpInstalledServer): void;
  onLogin(server: McpInstalledServer): void;
  onRemove(server: McpInstalledServer): void;
  isInstalled(identifier: string): boolean;
  onRefresh(): void;
  onRefreshInventory(): void;
  onExportLog(): void;
  onManualInput(field: "name" | "url" | "cmd", value: string): void;
  onManualAdd(): void;
  onScope(scope: "global" | "project"): void;
}

export const MCP_KINDS: { id: McpCategory }[] = [
  { id: "all" },
  { id: "npm" },
  { id: "pypi" },
  { id: "oci" },
  { id: "remote" },
];

export function mcpKinds(item: McpMarketItem): Exclude<McpCategory, "all">[] {
  const kinds = new Set<Exclude<McpCategory, "all">>();
  for (const option of item.options) kinds.add(option.kind);
  return [...kinds];
}

export function kindLabel(kind: Exclude<McpCategory, "all">): string {
  if (kind === "oci") return tr("Docker");
  if (kind === "remote") return tr("远程");
  return kind === "pypi" ? tr("PyPI") : tr("npm");
}

export function sortMcp(items: McpMarketItem[], sort: McpSort, dir: McpDir): McpMarketItem[] {
  const mul = dir === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    if (sort === "name") return mul * (a.title || a.name).localeCompare(b.title || b.name);
    return mul * (a.stars - b.stars) || (a.title || a.name).localeCompare(b.title || b.name);
  });
}

/** Exact name/title matches first, then the rest in the chosen order. */
export function rankMcpSearch(items: McpMarketItem[], query: string, sort: McpSort, dir: McpDir): McpMarketItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return sortMcp(items, sort, dir);
  // The bridge already ranked a query's hits by how well they match (name > title > package > description,
  // then stars). Re-sorting by stars here buried `desktop-touch-mcp` under popular servers that only
  // mention the word in their description; only an exact name jumps the queue.
  const exact: McpMarketItem[] = [];
  const rest: McpMarketItem[] = [];
  for (const item of items) {
    const title = (item.title || "").toLowerCase();
    const name = item.name.toLowerCase();
    if (title === q || name === q || name.split("/").pop() === q) exact.push(item);
    else rest.push(item);
  }
  return [...exact, ...rest];
}

export function repoOwner(repo: string | null): string | null {
  if (!repo) return null;
  const m = /github\.com\/([^/]+)\//i.exec(repo);
  return m?.[1] ?? null;
}

export interface McpRow {
  key: string;
  kind: "registry" | "installed" | "adapter";
  name: string;
  sub: string;
  installed: boolean;
  update: boolean;
  item?: McpMarketItem;
  server?: McpInstalledServer;
  adapter?: McpAdapterServer;
}

export function serverForItem(item: McpMarketItem, state: McpMarketState): McpInstalledServer | null {
  const ids = item.options.map((o) => o.identifier).filter(Boolean);
  for (const s of state.installedMcp) {
    if (s.name === item.name) return s;
    if (s.version.identifier && ids.includes(s.version.identifier)) return s;
    if (s.transport && ids.some((id) => s.transport!.includes(id))) return s;
  }
  return null;
}

export function installedByName(item: McpMarketItem, state: McpMarketState, actions: McpMarketActions): boolean {
  if (serverForItem(item, state)) return true;
  return item.options.some((o) => o.identifier && actions.isInstalled(o.identifier)) || actions.isInstalled(item.name);
}

export function opBusy(state: McpMarketState, key: string, running: string): string | null {
  const op = state.ops.find((o) => o.key === key);
  if (!op) return null;
  return op.state === "queued" ? tr("排队中…") : running;
}

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function linkNode(href: string, label: string): HTMLElement {
  const a = el("a", "md-link", label);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

export function scopeLabel(scope: string): string {
  return scope === "project" ? tr("当前项目") : tr("全局");
}

export function stateTone(state: string | null): "ok" | "warn" | "danger" | "muted" {
  if (state === "connected") return "ok";
  if (state === "needs-auth") return "warn";
  if (state === "error") return "danger";
  return "muted";
}

export function stateText(state: string | null): string {
  if (state === "connected") return tr("已连接");
  if (state === "connecting") return tr("连接中…");
  if (state === "needs-auth") return tr("需要登录");
  if (state === "error") return tr("连接失败");
  return state ?? tr("未知");
}

export function itemSub(item: McpMarketItem): string {
  const owner = repoOwner(item.repo);
  const parts = [owner, `v${item.version}`, `★ ${formatCount(item.stars)}`].filter(Boolean) as string[];
  return parts.join(" · ");
}
