/**
 * 局域网市场发布动作（从 ext-manager.ts 搬出来给体积预算腾空间）。
 * 两种入口共用：从已安装发布 v1 公告、发布技能到 git 载体（issue #1027 PR③）。
 */
import { tr } from "./i18n/index.ts";
import {
  openLanPublishModal,
  type LanPublishModalHandle,
  type LanPublishSources,
  type LanPublishState,
} from "./lan-publish-form.ts";
import type { GitPublishPayload } from "./lan-git-workbench.ts";
import type { LanV1UpdatePayload } from "./lan-market-workbench.ts";
import type { LanGitConfigView } from "./market-git-settings.ts";
import { resetMarketGitSettingsDraft } from "./market-git-settings.ts";
export interface LanMarketProvider {
  nodeId: string;
  nickname: string;
  hostname: string;
  addr: string;
  port: number;
}

export interface LanMarketPeer extends LanMarketProvider {
  ok: boolean;
  self: boolean;
  unsupported: boolean;
  error?: string;
}

export interface LanMarketItem {
  key: string;
  schema: string;
  action: "publish";
  publisher: string;
  id: string;
  type: "skill" | "extension" | "mcp" | "e2e";
  name: string;
  description: string;
  version: number;
  category: string;
  nickname: string;
  hostname: string;
  at: number;
  delivery: "archive" | "source-ref" | "config-fragment" | "git";
  size: number;
  sha256: string;
  dependencies?: string;
  notes?: string;
  source?: string;
  requiresNetwork?: boolean;
  config?: { mcpServers?: Record<string, Record<string, unknown>> };
  requiredVars?: string[];
  providers: LanMarketProvider[];
  providerLabel: string;
  installed: boolean;
  installedVersion: number | null;
  installedPath?: string | null;
  hasUpdate: boolean;
  needsNetwork: boolean;
  needsVars: boolean;
  /** git 技能：仓库 URL + 清单里的 commit。 */
  git?: { url: string; commit: string };
  /** 已装 git 技能来自镜像 / 离线缓存时的陈旧标记。 */
  gitStale?: "mirror" | "offline";
  localExists?: boolean;
  /**
   * `type: "e2e"` 的公告子对象（D566 / Issue #1021）：供回归用例市场三栏按组/子组/依赖聚合展示。
   * 只读展示用，写盘仍以包里的 `case.json` 为准（D561）。
   */
  e2e?: {
    group?: string;
    name?: string;
    command?: string;
    expect?: string;
    cwd?: string;
    jira?: string;
    suite?: string;
    dependsOn?: string[];
  };
}

export interface LanMarketSource {
  id: string;
  name: string;
  description: string;
  path: string;
  scope: "global" | "project" | "user" | "other";
  kind: string;
  origin?: string;
  /** 其他项目的显示名（scope === "other" 时下发）。 */
  project?: string;
  /** 其他项目的工程根目录（scope === "other" 时下发）。 */
  projectPath?: string;
}

export interface LanPublishDialogHost {
  ops: LanPublishOpsHost;
  sources: LanPublishSources;
  gitConfig: LanGitConfigView | null;
  scope: "global" | "project";
  hasCwd: boolean;
  ro: boolean;
  favorites?: ReadonlySet<string>;
  gitRepos?: ReadonlySet<string>;
  onToggleFavorite?: (key: string) => void;
  onState: (p: LanPublishState) => void;
  onScope: (v: "global" | "project") => void;
  onOpenGitSettings: () => void;
  send: (frame: Record<string, unknown>) => void;
  onChanged: () => void;
  overlay: (node: HTMLElement) => void;
  onClose: () => void;
}

export function notifyPublishModal(modal: LanPublishModalHandle | null, msg: unknown): boolean {
  if (!modal || !msg || typeof msg !== "object") return false;
  return modal.handleMsg(msg as Record<string, unknown>);
}

export function openLanPublishDialog(h: LanPublishDialogHost): LanPublishModalHandle | null {
  return openLanPublishModal(
    {
      state: h.ops.state,
      sources: h.sources,
      gitConfig: h.gitConfig,
      scope: h.scope,
      hasCwd: h.hasCwd,
      ro: h.ro,
      busy: h.ops.busy,
      favorites: h.favorites,
      gitRepos: h.gitRepos,
      onToggleFavorite: h.onToggleFavorite,
      onState: h.onState,
      onScope: h.onScope,
      onOpenGitSettings: h.onOpenGitSettings,
      send: h.send,
      flash: h.ops.flash,
      onGitPublish: (p) => submitGitWorkbenchPublish(h.ops, p),
      onChanged: h.onChanged,
      overlay: h.overlay,
      submit: () => submitLanPublish(h.ops),
    },
    h.overlay,
    h.onClose,
  );
}

export interface LanPublishOpsHost {
  state: LanPublishState | null;
  busy: boolean;
  extScope: "global" | "project";
  cwd: string | null;
  selfNodeId: string | null;
  lanOp: (req: Record<string, unknown>, key?: string) => boolean;
  flash: (text: string, bad?: boolean) => void;
}

export function submitGitWorkbenchPublish(o: LanPublishOpsHost, payload: GitPublishPayload): boolean {
  return o.lanOp(
    {
      type: "market.git.publish",
      input: { ...payload, publisher: o.selfNodeId },
    },
    "publish:git",
  );
}

function submitGit(o: LanPublishOpsHost, p: LanPublishState): boolean {
  const sourcePath = p.sourcePath ?? "";
  if (p.sourceKind !== "skill" || !sourcePath) {
    o.flash(tr("请先选一个技能来源。"), true);
    return false;
  }
  o.lanOp(
    {
      type: "market.git.publish",
      input: {
        sourcePath,
        id: p.id || p.name,
        name: p.name,
        description: p.description,
        category: p.category,
        publisher: o.selfNodeId,
        carrierIds: p.carrierIds,
      },
    },
    "publish:git",
  );
  return true;
}

function submitV1(o: LanPublishOpsHost, p: LanPublishState): boolean {
  const sourcePath = p.sourcePath ?? "";
  const kind = p.sourceKind;
  if (!kind || !sourcePath) {
    o.flash(tr("请先选一个来源。"), true);
    return false;
  }
  o.lanOp({
    type: "market.publish",
    input: {
      item: {
        id: p.id || p.name,
        name: p.name,
        type: kind,
        delivery: kind === "mcp" ? "config-fragment" : "archive",
        category: p.category,
        description: p.description,
        version: p.version,
      },
      source: { kind, path: sourcePath, name: p.name },
      scope: p.scope,
      cwd: o.cwd,
    },
  });
  return true;
}

export function parseMarketListFrame(msg: Record<string, unknown>): {
  items: LanMarketItem[];
  peers: LanMarketPeer[];
  self: { nodeId: string; nickname: string; hostname: string } | null;
  generatedAt: number;
  truncated: boolean;
  error?: string;
  gitErrors?: string[];
} {
  const self = msg.self;
  return {
    items: Array.isArray(msg.items) ? (msg.items as LanMarketItem[]) : [],
    peers: Array.isArray(msg.peers) ? (msg.peers as LanMarketPeer[]) : [],
    self: self && typeof self === "object" ? (self as { nodeId: string; nickname: string; hostname: string }) : null,
    generatedAt: Number(msg.generatedAt) || 0,
    truncated: Boolean(msg.truncated),
    error: typeof msg.error === "string" && msg.error ? msg.error : undefined,
    gitErrors: Array.isArray(msg.gitErrors)
      ? msg.gitErrors.filter((x): x is string => typeof x === "string")
      : undefined,
  };
}

export function parseMarketSourcesFrame(
  msg: Record<string, unknown>,
  cwd: string | null,
): LanPublishSources & { cwd: string | null; loaded: true } {
  return {
    skills: Array.isArray(msg.skills) ? (msg.skills as LanMarketSource[]) : [],
    extensions: Array.isArray(msg.extensions) ? (msg.extensions as LanMarketSource[]) : [],
    mcp: Array.isArray(msg.mcp) ? (msg.mcp as LanMarketSource[]) : [],
    cwd,
    loaded: true,
  };
}

export function parseMarketGitConfigFrame(m: Record<string, unknown>): {
  error: string | null;
  config?: LanGitConfigView;
} {
  const error = typeof m.error === "string" && m.error ? m.error : null;
  if (typeof m.org !== "string" && !Array.isArray(m.carriers)) return { error };
  if (m.ok === true) resetMarketGitSettingsDraft();
  return {
    error,
    config: {
      org: typeof m.org === "string" ? m.org : "",
      carriers: Array.isArray(m.carriers) ? (m.carriers as LanGitConfigView["carriers"]) : [],
    },
  };
}

export function submitLanPublish(o: LanPublishOpsHost): boolean {
  const p = o.state;
  if (!p || o.busy) return false;
  if (p.kind === "git") return submitGit(o, p);
  return submitV1(o, p);
}

/** 详情页「提交更新」直发 v1 下一版本（id 保持不变，version 自动递增）。 */
export function submitV1Update(o: LanPublishOpsHost, p: LanV1UpdatePayload): boolean {
  if (o.busy || !p.sourcePath) return false;
  return o.lanOp({
    type: "market.publish",
    input: {
      item: {
        id: p.item.id,
        name: p.name,
        type: p.item.type,
        delivery: p.item.type === "mcp" ? "config-fragment" : "archive",
        category: p.category,
        description: p.description,
        version: p.version,
      },
      source: { kind: p.item.type, path: p.sourcePath, name: p.item.id },
      scope: p.scope,
      cwd: o.cwd,
    },
  });
}
