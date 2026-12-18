/**
 * 插件市场的类型与纯函数/文案小工具，供 pluginmarket.ts 与 pluginmarket-detail.ts 共用。
 */
import { tr } from "./i18n/index.ts";
import { createEl as el } from "./chat.ts";

export type MarketSort = "downloads" | "published" | "name";
export type MarketDir = "desc" | "asc";
export type PluginDetailTab = "overview" | "settings";

export interface MarketPackage {
  name: string;
  version: string;
  description: string;
  monthly: number;
  weekly: number;
  link: string;
  publisher: string | null;
  owner?: string | null;
  repository?: string | null;
  homepage?: string | null;
  published?: number;
  keywords?: string[];
}

export interface MarketOp {
  key: string;
  op: string;
  state: "queued" | "running";
}

export interface PluginInstalledPkg {
  scope: "user" | "project";
  source: string;
  path: string | null;
  name: string | null;
  version: string | null;
  origin: "npm" | "git" | "local";
  pinned: boolean;
  latest: string | null;
  update: boolean;
  checkError?: string;
  disabled: boolean;
  alsoEnabled: boolean;
}

export interface PluginLooseExt {
  id: string;
  label: string;
  scope: "user" | "project" | "builtin";
  how: "builtin" | "discovered" | "listed";
  enabled: boolean;
}

export interface PluginMarketState {
  query: string;
  category: string;
  sort: MarketSort;
  dir: MarketDir;
  onlyInstalled: boolean;
  onlyFavorites: boolean;
  showBlocked: boolean;
  visible: number;
  items: MarketPackage[] | null;
  error: string | null;
  loading: boolean;
  installed: Set<string>;
  installedPkgs: PluginInstalledPkg[];
  installedExts: PluginLooseExt[];
  favorites: Set<string>;
  blocked: Set<string>;
  scope: "global" | "project";
  canProject: boolean;
  readOnly: boolean;
  updates: number;
  ops: MarketOp[];
  moreRemote: boolean;
  checkedAt: number | null;
  checking: boolean;
  inventoryReady: boolean;
  packagesReady: boolean;
  selected: string | null;
  detailTab: PluginDetailTab;
  armedKey: string | null;
  sourceDraft: string;
}

export interface PluginMarketActions {
  onQuery(query: string): void;
  onCategory(category: string): void;
  onSort(sort: MarketSort, dir: MarketDir): void;
  onOnlyInstalled(only: boolean): void;
  onOnlyFavorites(only: boolean): void;
  onShowBlocked(show: boolean): void;
  onVisible(n: number): void;
  onMoreRemote(): void;
  onSelect(key: string): void;
  onDetailTab(tab: PluginDetailTab): void;
  onInstall(pkg: MarketPackage): void;
  onInstallSource(source: string): void;
  onSourceDraft(value: string): void;
  onUpdate(pkg: PluginInstalledPkg): void;
  onUpdateAll(): void;
  onTogglePkg(pkg: PluginInstalledPkg): void;
  onRemovePkg(pkg: PluginInstalledPkg): void;
  onToggleExt(x: PluginLooseExt): void;
  onToggleFavorite(name: string): void;
  onToggleBlock(name: string): void;
  onUnblock(name: string): void;
  onRefresh(): void;
  onRefreshInventory(): void;
  onScope(scope: "global" | "project"): void;
  onExportLog(): void;
}

export function formatCount(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, n) : 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(v));
}

export interface CategoryDef {
  id: string;
  label: string;
  keywords: string[];
  text?: RegExp;
}

/** Category ids are stable (used by filters / localStorage); labels go through tr(). */
export const CATEGORY_DEFS: CategoryDef[] = [
  {
    id: "context",
    label: "上下文与记忆",
    keywords: [
      "context",
      "memory",
      "compact",
      "compression",
      "compress",
      "history",
      "session",
      "recall",
      "token-saving",
      "summarize",
    ],
    text: /上下文|记忆|压缩|摘要|会话历史/i,
  },
  {
    id: "tools",
    label: "工具与能力",
    keywords: [
      "mcp",
      "tool",
      "tools",
      "search",
      "web-search",
      "browser",
      "terminal",
      "computer-use",
      "vision",
      "image",
      "skill",
      "skills",
      "sandbox",
      "exec",
      "shell",
      "code-search",
    ],
    text: /工具|搜索|浏览器|终端|技能|视觉|图片|沙箱/i,
  },
  {
    id: "model",
    label: "模型与账号接入",
    keywords: ["provider", "model-provider", "openrouter", "ollama", "oauth", "auth", "usage", "billing", "gateway"],
    text: /模型接入|模型提供|provider|账号接入|登录|计费|用量统计|网关/i,
  },
  {
    id: "ui",
    label: "界面与主题",
    keywords: [
      "ui",
      "tui",
      "theme",
      "skin",
      "appearance",
      "statusline",
      "status-line",
      "sidebar",
      "notification",
      "layout",
      "render",
      "design",
      "font",
    ],
    text: /主题|皮肤|界面|侧栏|通知|状态栏|字体|外观/i,
  },
  {
    id: "workflow",
    label: "工作流与自动化",
    keywords: [
      "workflow",
      "automation",
      "subagent",
      "subagents",
      "agent",
      "agents",
      "orchestration",
      "multi-agent",
      "task",
      "todo",
      "goal",
      "review",
      "code-review",
      "planning",
      "parallel",
      "team",
    ],
    text: /工作流|自动化|子代理|智能体|任务|计划|评审|并行/i,
  },
  {
    id: "dev",
    label: "开发与运行时",
    keywords: [
      "runtime",
      "native-runtime",
      "developer-tools",
      "build",
      "compiler",
      "debug",
      "lint",
      "test",
      "types",
      "sdk",
    ],
    text: /开发工具|运行时|编译|构建|调试|测试|代码质量/i,
  },
  {
    id: "security",
    label: "安全与权限",
    keywords: ["security", "permission", "approval", "guard", "audit", "secret", "safety", "escape"],
    text: /安全|权限|审批|审计|密钥/i,
  },
  {
    id: "other",
    label: "其他",
    keywords: [],
  },
];

const CATEGORY_BY_ID = new Map(CATEGORY_DEFS.map((c) => [c.id, c]));

/** The category chips to show at the top; all categories are kept, like dshmarket. */
export function categoryLabel(id: string): string {
  const def = CATEGORY_BY_ID.get(id);
  return def ? tr(def.label) : id;
}

/**
 * Which categories a pi package belongs to. Keyword hits win first (they are the author's own
 * labels), then a description/name regex catches packages that did not tag themselves. One
 * chip per card, and never an empty list.
 */
export function categoriesOf(pkg: MarketPackage): string[] {
  const kw = new Set((pkg.keywords ?? []).map((k) => k.toLowerCase()));
  const text = `${pkg.name} ${pkg.description}`;
  const hits: string[] = [];
  for (const def of CATEGORY_DEFS) {
    if (def.id === "other") continue;
    let hit = def.keywords.some((k) => kw.has(k));
    if (!hit && def.text) hit = def.text.test(text);
    if (hit) {
      hits.push(def.id);
      break;
    }
  }
  return hits.length ? hits : ["other"];
}

export interface PluginItem {
  key: string;
  name: string;
  pkg: MarketPackage | null;
  instPkg: PluginInstalledPkg | null;
  instExt: PluginLooseExt | null;
  installed: boolean;
  blocked?: boolean;
}

export function opBusy(state: { ops: MarketOp[] }, key: string, running: string): string | null {
  const op = state.ops.find((o) => o.key === key);
  if (!op) return null;
  return op.state === "queued" ? tr("排队中…") : running;
}

/** 同一行共用 key 的几种操作（如 pkg.update / pkg.toggle）只认自己那一种的忙碌态。 */
export function opBusyFor(state: { ops: MarketOp[] }, key: string, op: string, running: string): string | null {
  const hit = state.ops.find((o) => o.key === key && o.op === op);
  if (!hit) return null;
  return hit.state === "queued" ? tr("排队中…") : running;
}

export function scopeLabel(scope: string): string {
  if (scope === "builtin") return tr("内置");
  return scope === "project" ? tr("当前项目") : tr("全局");
}

export function fmtClock(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function linkNode(href: string, label: string): HTMLElement {
  const a = el("a", "md-link", label);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

export function howLabel(how: "builtin" | "discovered" | "listed"): string {
  if (how === "builtin") return tr("内置");
  return how === "discovered" ? tr("自动发现") : tr("已登记");
}

export function pluginDesc(item: PluginItem): string {
  if (item.pkg?.description) return item.pkg.description;
  if (item.instPkg) return tr("已安装的插件包。");
  return tr("pi 启动时加载的扩展。");
}
