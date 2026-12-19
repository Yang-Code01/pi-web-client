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
import type { LanGitConfigView } from "./market-git-settings.ts";
import { resetMarketGitSettingsDraft } from "./market-git-settings.ts";

export interface LanMarketSource {
  id: string;
  name: string;
  description: string;
  path: string;
  scope: "global" | "project" | "user";
  kind: string;
  origin?: string;
}

export interface LanPublishDialogHost {
  state: LanPublishState | null;
  sources: LanPublishSources;
  gitConfig: LanGitConfigView | null;
  scope: "global" | "project";
  hasCwd: boolean;
  ro: boolean;
  busy: boolean;
  onState: (p: LanPublishState) => void;
  onScope: (v: "global" | "project") => void;
  onOpenGitSettings: () => void;
  submit: () => boolean;
  overlay: (node: HTMLElement) => void;
  onClose: () => void;
}

export function openLanPublishDialog(h: LanPublishDialogHost): LanPublishModalHandle | null {
  return openLanPublishModal(
    {
      state: h.state,
      sources: h.sources,
      gitConfig: h.gitConfig,
      scope: h.scope,
      hasCwd: h.hasCwd,
      ro: h.ro,
      busy: h.busy,
      onState: h.onState,
      onScope: h.onScope,
      onOpenGitSettings: h.onOpenGitSettings,
      submit: h.submit,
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
  lanOp: (req: Record<string, unknown>, key?: string) => void;
  flash: (text: string, bad?: boolean) => void;
}

function submitGit(o: LanPublishOpsHost, p: LanPublishState): boolean {
  const [label, ...rest] = p.source.split(":");
  const sourcePath = rest.join(":");
  if (label !== tr("技能") || !sourcePath) {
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
  const [label, ...rest] = p.source.split(":");
  const sourcePath = rest.join(":");
  if (!sourcePath) {
    o.flash(tr("请先选一个来源。"), true);
    return false;
  }
  let kind: "skill" | "mcp" | "extension" = "extension";
  if (label === tr("技能")) kind = "skill";
  else if (label === tr("MCP 服务")) kind = "mcp";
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
