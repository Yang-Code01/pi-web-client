/**
 * 局域网市场 · Git 技能管理工作台共享类型与纯渲染小工具。
 * 与 bridge/src/market-git-sync.ts、bridge/src/market-git-workbench.ts 字段保持一致。
 */
import { createEl as el } from "./chat.ts";
import { tr } from "./i18n/index.ts";

export type SyncState = "untracked" | "clean" | "ahead" | "behind" | "diverged" | "archived";
export type FileChangeStatus = "A" | "M" | "D" | "C" | "S" | "I";
export type ConflictResolution = "ours" | "theirs" | "manual";
export type WbTab = "changes" | "history" | "carriers";

export const isChangedFileStatus = (status: FileChangeStatus): boolean =>
  status === "A" || status === "M" || status === "D" || status === "C";

export interface DiffLine {
  t: "hunk" | "ctx" | "add" | "del" | "conf";
  o?: number | "";
  n?: number | "";
  txt: string;
}

export interface FileChangeItem {
  path: string;
  status: FileChangeStatus;
  ins: number;
  del: number;
  reason?: string;
  diff: DiffLine[];
}

export interface CarrierRepoStatus {
  id: string;
  url: string;
  role: "primary" | "mirror";
  hasToken: boolean;
  hasMirror: boolean;
  status: "ok" | "lag" | "missing" | "offline";
  lag: number;
  updatedAt?: string;
  error?: string;
}

export interface SkillGitBindingView {
  sourcePath: string;
  org: string;
  id: string;
  repoUrl: string;
  branch: string;
  baseCommit: string;
  managedFiles: string[];
  updatedAt: number;
}

export interface WorkbenchInspectData {
  ok: boolean;
  error?: string;
  state?: SyncState;
  org?: string;
  id?: string;
  repoUrl?: string;
  htmlUrl?: string;
  branch?: string;
  branches?: string[];
  baseCommit?: string;
  remoteHead?: string;
  behindCount?: number;
  files?: FileChangeItem[];
  carriers?: CarrierRepoStatus[];
  currentUser?: { login: string; role: string };
  binding?: SkillGitBindingView | null;
  skillMeta?: { name: string; description: string; category: string; dependencies: string; notes?: string };
  warnings?: string[];
}

export interface HistoryCommitItem {
  hash: string;
  shortHash: string;
  author: string;
  time: number;
  msg: string;
  tags: string[];
  files: string[];
  isBase: boolean;
  remoteOnly: boolean;
}

export interface ProbeResult {
  id: string;
  url: string;
  ok: boolean;
  latencyMs: number;
  login?: string;
  orgExists?: boolean;
  error?: string;
}

export interface GitStateBadgeMeta {
  label: string;
  short: string;
  tone: "" | "ok" | "warn" | "danger" | "lan-review" | "accent";
}

export function stateMeta(state: SyncState | undefined): GitStateBadgeMeta {
  if (state === "diverged") return { label: tr("存在分歧 · 已拦截"), short: tr("冲突"), tone: "danger" };
  if (state === "ahead") return { label: tr("有未发布变更"), short: tr("可发布"), tone: "accent" };
  if (state === "behind") return { label: tr("远端领先"), short: tr("需拉取"), tone: "warn" };
  if (state === "untracked") return { label: tr("首发 · 待建仓"), short: tr("首发"), tone: "lan-review" };
  if (state === "clean") return { label: tr("已与远端同步"), short: tr("已同步"), tone: "ok" };
  if (state === "archived") return { label: tr("已归档下架"), short: tr("已归档"), tone: "" };
  return { label: tr("待预检"), short: tr("待检"), tone: "" };
}

export function giteaWebUrl(url: string, suffix = ""): string {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    const base = `${u.origin}${u.pathname.replace(/\/+$/, "").replace(/\.git$/, "")}`;
    return `${base}${suffix}`;
  } catch {
    return "";
  }
}

export function makeBadge(text: string, tone = "", extraCls = ""): HTMLElement {
  return el("span", `lan-badge${tone ? ` ${tone}` : ""}${extraCls ? ` ${extraCls}` : ""}`, text);
}

export function renderDiffCode(lines: DiffLine[], emptyMsg?: string): HTMLElement {
  const box = el("div", "gw-diff-code");
  if (!lines.length) {
    box.append(el("div", "gw-empty", emptyMsg ?? tr("无文本差异可预览")));
    return box;
  }
  for (const d of lines) {
    if (d.t === "hunk") {
      box.append(el("div", "gw-diff-line hunk", d.txt));
      continue;
    }
    const row = el("div", `gw-diff-line ${d.t}`);
    let sg = " ";
    if (d.t === "add") sg = "+";
    else if (d.t === "del") sg = "−";
    else if (d.t === "conf") sg = "!";
    row.append(
      el("span", "ln", d.o === undefined ? "" : String(d.o)),
      el("span", "ln", d.n === undefined ? "" : String(d.n)),
      el("span", "sg", sg),
      el("span", "tx", d.txt),
    );
    box.append(row);
  }
  return box;
}
