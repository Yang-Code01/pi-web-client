/**
 * 局域网市场 · git 技能管理工作台后端操作集（inspect / history / diff / pull / branch / tag / revert / probe / sync / archive / resetBinding）。
 *
 * 所有只读分析复用 `<state>/market-git/cache/<hash>.git` 裸仓与 `<state>/market-git/bindings.json` 旁侧基线；
 * 不往用户技能目录塞陌生 dotfile，不执行 force push。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { carrierToken, readMarketGitConfig, type MarketGitCarrier, type MarketGitConfig } from "./market-git-config.ts";
import {
  giteaBranchCommit,
  giteaCloneUrl,
  giteaCreateBranch,
  giteaCreateMirror,
  giteaCreateTag,
  giteaCurrentUser,
  giteaGetRepo,
  giteaListBranches,
  giteaProbeCarrier,
  giteaSetArchived,
  giteaSyncMirror,
  type GiteaProbeResult,
  type GiteaRepo,
} from "./market-git-api.ts";
import {
  getBinding,
  initialBaseCommitOf,
  isIgnoredSkillFile,
  isProtectedRepoFile,
  normalizeRelPath,
  putBinding,
  removeBinding,
  type SkillGitBinding,
} from "./market-git-bindings.ts";
import {
  cacheDirFor,
  cloneWorkingTree,
  fetchIntoCache,
  gitAuthFor,
  gitCommit,
  gitHead,
  gitPushBranch,
  runGit,
} from "./market-git-remote.ts";
import {
  bufEq,
  computeSyncState,
  computeThreeWayFiles,
  parseUnifiedDiff,
  snapshotCommit,
  snapshotDir,
  type DiffLine,
  type FileChangeItem,
  type SyncState,
} from "./market-git-sync.ts";
import { frontmatter } from "./skills.ts";
import { safeName } from "./market-zip.ts";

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

export interface WorkbenchInspectResult {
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
  binding?: SkillGitBinding | null;
  skillMeta?: { name: string; description: string; category: string; dependencies: string; notes: string };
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

interface CarrierLoaded {
  carrier: MarketGitCarrier;
  token: string;
  login: string;
  repo: GiteaRepo | null;
  error?: string;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const pickText = (...vals: (string | undefined)[]): string => vals.find((v) => Boolean(v)) ?? "";
const safeIdOf = (raw: unknown, sourceDir: string): string => safeName(pickText(str(raw), path.basename(sourceDir)));
const cacheKeyOf = (org: string, id: string): string => cacheDirFor(`git:${org}`, id);
const baseCommitOf = (sourceDir: string): string =>
  pickText(getBinding(sourceDir)?.baseCommit, initialBaseCommitOf(sourceDir)).toLowerCase();
const branchOf = (input: Record<string, unknown>, sourceDir: string, repo?: GiteaRepo | null): string =>
  pickText(str(input.branch), getBinding(sourceDir)?.branch, repo?.default_branch, "main");

async function loadCarriers(cfg: MarketGitConfig, id: string): Promise<CarrierLoaded[]> {
  return Promise.all(
    cfg.carriers.map(async (carrier) => {
      try {
        const token = await carrierToken(carrier.id);
        let login = "oauth2";
        if (token) {
          const user = await giteaCurrentUser(carrier, token).catch(() => null);
          login = pickText(user?.login, "oauth2");
        }
        const repo = await giteaGetRepo(carrier, cfg.org, id, token || undefined);
        return { carrier, token, login, repo };
      } catch (err) {
        return { carrier, token: "", login: "oauth2", repo: null, error: String((err as Error)?.message ?? err) };
      }
    }),
  );
}

function pickPrimaryLoaded(rows: CarrierLoaded[]): CarrierLoaded | null {
  return (
    rows.find((r) => r.repo && !r.repo.mirror) ??
    rows.find((r) => r.repo) ??
    rows.find((r) => !r.error) ??
    rows[0] ??
    null
  );
}

function readSkillMeta(sourceDir: string, id: string) {
  try {
    const fm = frontmatter(fs.readFileSync(path.join(sourceDir, "SKILL.md"), "utf8"));
    return {
      name: fm.name ?? id,
      description: fm.description ?? "",
      category: fm.category ?? "",
      dependencies: fm.dependencies ?? "",
      notes: fm.notes ?? "",
    };
  } catch {
    return { name: id, description: "", category: "", dependencies: "", notes: "" };
  }
}

async function countBehind(cacheDir: string, baseCommit: string, remoteHead: string): Promise<number> {
  if (!baseCommit || !remoteHead || baseCommit === remoteHead) return 0;
  const res = await runGit(["-C", cacheDir, "rev-list", "--count", `${baseCommit}..${remoteHead}`]);
  if (res.code !== 0) return 0;
  const n = Number(res.stdout.trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
}

async function buildMirrorStatus(
  r: CarrierLoaded,
  org: string,
  id: string,
  branch: string,
  remoteHead: string,
  cacheDir: string,
): Promise<CarrierRepoStatus> {
  let mHead = "";
  let mirrorErr: string | undefined;
  try {
    mHead = (await giteaBranchCommit(r.carrier, org, id, branch, r.token || undefined)).toLowerCase();
  } catch (err) {
    mirrorErr = String((err as Error)?.message ?? err);
  }
  const mismatch = Boolean(remoteHead && mHead !== remoteHead);
  const lagCount = mHead && mismatch ? await countBehind(cacheDir, mHead, remoteHead) : 0;
  const status: CarrierRepoStatus["status"] = mirrorErr ? "offline" : mismatch ? "lag" : "ok";
  return {
    id: r.carrier.id,
    url: r.carrier.url,
    role: "mirror",
    hasToken: Boolean(r.token),
    hasMirror: Boolean(r.repo?.mirror),
    status,
    lag: lagCount > 0 ? lagCount : mismatch ? 1 : 0,
    updatedAt: r.repo?.updated_at,
    ...(mirrorErr ? { error: mirrorErr } : {}),
  };
}

async function carrierStatusOne(
  r: CarrierLoaded,
  isPrimary: boolean,
  org: string,
  id: string,
  branch: string,
  remoteHead: string,
  cacheDir: string,
): Promise<CarrierRepoStatus> {
  const role: "primary" | "mirror" = isPrimary ? "primary" : "mirror";
  if (r.error) {
    return {
      id: r.carrier.id,
      url: r.carrier.url,
      role,
      hasToken: Boolean(r.token),
      hasMirror: false,
      status: "offline",
      lag: 0,
      error: r.error,
    };
  }
  if (!r.repo) {
    return {
      id: r.carrier.id,
      url: r.carrier.url,
      role,
      hasToken: Boolean(r.token),
      hasMirror: false,
      status: isPrimary ? "ok" : "missing",
      lag: 0,
    };
  }
  if (isPrimary) {
    return {
      id: r.carrier.id,
      url: r.carrier.url,
      role: "primary",
      hasToken: Boolean(r.token),
      hasMirror: true,
      status: "ok",
      lag: 0,
      updatedAt: r.repo.updated_at,
    };
  }
  return buildMirrorStatus(r, org, id, branch, remoteHead, cacheDir);
}

async function syncRemoteMeta(
  primary: CarrierLoaded | null,
  org: string,
  id: string,
  branch: string,
  cacheDir: string,
  warnings: string[],
): Promise<{ branches: string[]; remoteHead: string; repoUrl: string }> {
  const repo = primary?.repo;
  if (!repo || !primary) return { branches: [branch], remoteHead: "", repoUrl: "" };
  const repoUrl = giteaCloneUrl(primary.carrier, org, id, repo.clone_url);
  const listed = await giteaListBranches(primary.carrier, org, id, primary.token || undefined).catch(() => []);
  const branches = listed.length ? listed.map((b) => b.name) : [branch];
  if (!branches.includes(branch)) branches.unshift(branch);
  if (repo.empty) return { branches, remoteHead: "", repoUrl };
  const auth = primary.token ? { token: primary.token, username: primary.login } : undefined;
  const fetched = await fetchIntoCache(cacheDir, repoUrl, "", auth);
  if (!fetched.ok) warnings.push(fetched.error ?? "拉取远端缓存失败");
  const rev = await runGit(["-C", cacheDir, "rev-parse", `refs/heads/${branch}`]);
  const remoteHead =
    rev.code === 0
      ? rev.stdout.trim().toLowerCase()
      : (await giteaBranchCommit(primary.carrier, org, id, branch, primary.token || undefined)).toLowerCase();
  return { branches, remoteHead, repoUrl };
}

function resolveInspectTarget(
  input: Record<string, unknown>,
  cfg: MarketGitConfig,
): { sourceDir: string; id: string } | { error: string } {
  if (!cfg.org || !cfg.carriers.length) return { error: "还没配置 git 载体与组织（设置 → 插件与 MCP → Git 载体）" };
  const raw = str(input.sourcePath);
  const sourceDir = path.resolve(raw);
  if (!raw || !fs.existsSync(sourceDir)) return { error: "技能来源目录不存在" };
  try {
    return { sourceDir, id: safeIdOf(input.id, sourceDir) };
  } catch (err) {
    return { error: String((err as Error)?.message ?? err) };
  }
}

async function computeInspectFiles(
  sourceDir: string,
  id: string,
  cacheDir: string,
  baseCommit: string,
  remoteHead: string,
  repo: GiteaRepo | null | undefined,
) {
  const hasBase = Boolean(baseCommit);
  const behindCount = hasBase && remoteHead ? await countBehind(cacheDir, baseCommit, remoteHead) : 0;
  const snap = snapshotDir(sourceDir);
  const [baseFiles, remoteFiles] = await Promise.all([
    hasBase ? snapshotCommit(cacheDir, baseCommit) : Promise.resolve(new Map<string, Buffer>()),
    remoteHead ? snapshotCommit(cacheDir, remoteHead) : Promise.resolve(new Map<string, Buffer>()),
  ]);
  const remoteMoved = behindCount > 0 || (hasBase && Boolean(remoteHead) && baseCommit !== remoteHead);
  const threeWay = await computeThreeWayFiles({
    base: baseFiles,
    local: snap.included,
    remote: remoteFiles,
    ignored: snap.ignored,
    hasBase,
    repoExists: Boolean(repo),
    remoteMoved,
    skillId: id,
  });
  const state = computeSyncState({
    repoExists: Boolean(repo),
    archived: Boolean(repo?.archived),
    behindCount,
    hasLocalChanges: threeWay.hasLocalChanges,
    hasConflicts: threeWay.hasConflicts,
    hasBase,
  });
  return { state, behindCount, files: threeWay.files };
}

/** 只读预检：拉取远端到裸仓缓存、比对三方差异并算出 6 态同步状态机。 */
export async function inspectGitSkill(input: Record<string, unknown>): Promise<WorkbenchInspectResult> {
  const cfg = readMarketGitConfig();
  const target = resolveInspectTarget(input, cfg);
  if ("error" in target) return { ok: false, error: target.error };
  const warnings: string[] = [];
  const rows = await loadCarriers(cfg, target.id);
  const primary = pickPrimaryLoaded(rows);
  const binding = getBinding(target.sourceDir);
  const branch = branchOf(input, target.sourceDir, primary?.repo);
  const cacheDir = cacheKeyOf(cfg.org, target.id);
  const remote = await syncRemoteMeta(primary, cfg.org, target.id, branch, cacheDir, warnings);
  const baseCommit = baseCommitOf(target.sourceDir);
  const diff = await computeInspectFiles(
    target.sourceDir,
    target.id,
    cacheDir,
    baseCommit,
    remote.remoteHead,
    primary?.repo,
  );
  const carriers = await Promise.all(
    rows.map((r) => carrierStatusOne(r, r === primary, cfg.org, target.id, branch, remote.remoteHead, cacheDir)),
  );
  const htmlUrl = primary?.repo?.html_url ?? (primary ? `${primary.carrier.url}/${cfg.org}/${target.id}` : "");
  return {
    ok: true,
    state: diff.state,
    org: cfg.org,
    id: target.id,
    repoUrl: remote.repoUrl,
    htmlUrl,
    branch,
    branches: remote.branches,
    baseCommit,
    remoteHead: remote.remoteHead,
    behindCount: diff.behindCount,
    files: diff.files,
    carriers,
    currentUser: primary?.token ? { login: primary.login, role: "PAT" } : undefined,
    binding,
    skillMeta: readSkillMeta(target.sourceDir, target.id),
    warnings,
  };
}

async function readTagMap(cacheDir: string): Promise<Map<string, string[]>> {
  const tagMap = new Map<string, string[]>();
  const tags = await runGit(["-C", cacheDir, "show-ref", "--tags", "-d"]);
  if (tags.code !== 0) return tagMap;
  for (const line of tags.stdout.split(/\r?\n/).filter(Boolean)) {
    const [sha, ref] = line.split(/\s+/);
    if (!sha || !ref) continue;
    const name = ref.replace(/^refs\/tags\//, "").replace(/\^\{\}$/, "");
    const list = tagMap.get(sha.toLowerCase()) ?? [];
    if (!list.includes(name)) list.push(name);
    tagMap.set(sha.toLowerCase(), list);
  }
  return tagMap;
}

async function readRemoteOnly(cacheDir: string, baseCommit: string, branch: string): Promise<Set<string>> {
  const out = new Set<string>();
  if (!baseCommit) return out;
  const ro = await runGit(["-C", cacheDir, "rev-list", `${baseCommit}..refs/heads/${branch}`]);
  if (ro.code === 0) for (const h of ro.stdout.split(/\r?\n/).filter(Boolean)) out.add(h.toLowerCase());
  return out;
}

async function refreshHistoryCache(cfg: MarketGitConfig, id: string, cacheDir: string): Promise<void> {
  if (!cfg.org || !cfg.carriers.length) return;
  const primary = pickPrimaryLoaded(await loadCarriers(cfg, id));
  if (!primary?.repo || primary.repo.empty) return;
  const url = giteaCloneUrl(primary.carrier, cfg.org, id, primary.repo.clone_url);
  const auth = primary.token ? { token: primary.token, username: primary.login } : undefined;
  await fetchIntoCache(cacheDir, url, "", auth);
}

/** 读取分支提交历史与 Tag 列表（尽量同步远端最新 refs/tags）。 */
export async function historyGitSkill(
  input: Record<string, unknown>,
): Promise<{ ok: boolean; error?: string; commits: HistoryCommitItem[] }> {
  const cfg = readMarketGitConfig();
  const sourceDir = path.resolve(str(input.sourcePath));
  const id = safeIdOf(input.id, sourceDir);
  const branch = branchOf(input, sourceDir);
  const cacheDir = cacheKeyOf(cfg.org, id);
  await refreshHistoryCache(cfg, id, cacheDir);
  if (!fs.existsSync(path.join(cacheDir, "HEAD"))) return { ok: true, commits: [] };
  const baseCommit = baseCommitOf(sourceDir);
  const [remoteOnlySet, tagMap, log] = await Promise.all([
    readRemoteOnly(cacheDir, baseCommit, branch),
    readTagMap(cacheDir),
    runGit(["-C", cacheDir, "log", `refs/heads/${branch}`, "-n", "50", "--format=%H%x1f%an%x1f%at%x1f%s"]),
  ]);
  if (log.code !== 0) return { ok: true, commits: [] };
  const commits: HistoryCommitItem[] = [];
  for (const line of log.stdout.split(/\r?\n/).filter(Boolean)) {
    const [hash, author, atSec, msg] = line.split("\x1f");
    if (!hash) continue;
    const filesRes = await runGit(["-C", cacheDir, "diff-tree", "--no-commit-id", "--name-only", "-r", hash]);
    const files = filesRes.code === 0 ? filesRes.stdout.split(/\r?\n/).filter(Boolean) : [];
    const low = hash.toLowerCase();
    commits.push({
      hash: low,
      shortHash: low.slice(0, 7),
      author: author || "unknown",
      time: Number(atSec) * 1000 || 0,
      msg: msg || "",
      tags: tagMap.get(low) ?? [],
      files,
      isBase: Boolean(baseCommit && low.startsWith(baseCommit.slice(0, 7))),
      remoteOnly: remoteOnlySet.has(low),
    });
  }
  return { ok: true, commits };
}

/** 读取某个历史提交的 unified diff。 */
export async function commitDiffGitSkill(
  input: Record<string, unknown>,
): Promise<{ ok: boolean; error?: string; diff: DiffLine[]; ins: number; del: number }> {
  const cfg = readMarketGitConfig();
  const sourceDir = path.resolve(str(input.sourcePath));
  const id = safeIdOf(input.id, sourceDir);
  const hash = str(input.commit);
  if (!/^[0-9a-f]{4,64}$/i.test(hash)) return { ok: false, error: "无效的 commit hash", diff: [], ins: 0, del: 0 };
  const res = await runGit(["-C", cacheKeyOf(cfg.org, id), "show", "--no-color", "-U3", "--pretty=format:", hash]);
  if (res.code !== 0) return { ok: false, error: "读取提交差异失败", diff: [], ins: 0, del: 0 };
  return { ok: true, ...parseUnifiedDiff(res.stdout) };
}

async function resolvePrimaryToken(
  cfg: MarketGitConfig,
  id: string,
): Promise<{ primary: CarrierLoaded; cloneUrl: string }> {
  const primary = pickPrimaryLoaded(await loadCarriers(cfg, id));
  if (!primary?.repo) throw new Error(`远端组织「${cfg.org}」中找不到仓库「${id}」`);
  if (!primary.token) throw new Error(`载体 ${primary.carrier.url} 还没配置 PAT`);
  return { primary, cloneUrl: giteaCloneUrl(primary.carrier, cfg.org, id, primary.repo.clone_url) };
}

function writeSnapshotToDir(dir: string, files: Map<string, Buffer>): string[] {
  const managed: string[] = [];
  for (const [rel, buf] of files) {
    if (isProtectedRepoFile(rel) && !fs.existsSync(path.join(dir, rel))) continue;
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
    managed.push(rel);
  }
  return managed;
}

function applyThreeWayMerge(
  sourceDir: string,
  base: Map<string, Buffer>,
  local: Map<string, Buffer>,
  remote: Map<string, Buffer>,
): string[] {
  const all = new Set<string>([...base.keys(), ...local.keys(), ...remote.keys()]);
  const managed: string[] = [];
  for (const rel of all) {
    const b = base.get(rel);
    const l = local.get(rel);
    const r = remote.get(rel);
    if (isProtectedRepoFile(rel) && !l) continue;
    if (r) {
      if (!bufEq(b, r) && (bufEq(b, l) || bufEq(l, r) || !l)) {
        const dest = path.join(sourceDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, r);
      }
      managed.push(rel);
    } else if (b && l && bufEq(b, l)) {
      const dest = path.join(sourceDir, rel);
      if (fs.existsSync(dest)) fs.rmSync(dest, { force: true });
    }
  }
  return managed;
}

/** 将远端分支的技能文件 3-way 合并到本地源目录；有冲突时不覆盖本地并返回冲突文件列表。 */
export async function pullGitSkill(input: Record<string, unknown>): Promise<{
  ok: boolean;
  error?: string;
  conflict?: boolean;
  conflicts?: string[];
  remoteHead?: string;
  commit?: string;
}> {
  const cfg = readMarketGitConfig();
  const sourceDir = path.resolve(str(input.sourcePath));
  const id = safeIdOf(input.id, sourceDir);
  const { primary, cloneUrl } = await resolvePrimaryToken(cfg, id);
  const branch = branchOf(input, sourceDir, primary.repo);
  const cacheDir = cacheKeyOf(cfg.org, id);
  const auth = await gitAuthFor(primary.carrier, primary.token);
  const fetched = await fetchIntoCache(cacheDir, cloneUrl, "", auth);
  if (!fetched.ok) return { ok: false, error: fetched.error ?? "拉取远端失败" };
  const rev = await runGit(["-C", cacheDir, "rev-parse", `refs/heads/${branch}`]);
  if (rev.code !== 0) return { ok: false, error: `远端找不到分支 ${branch}` };
  const head = rev.stdout.trim().toLowerCase();
  const baseCommit = baseCommitOf(sourceDir);
  const hasBase = Boolean(baseCommit);
  const [baseFiles, remoteFiles] = await Promise.all([
    hasBase ? snapshotCommit(cacheDir, baseCommit) : Promise.resolve(new Map<string, Buffer>()),
    snapshotCommit(cacheDir, head),
  ]);
  const localSnap = snapshotDir(sourceDir);
  const threeWay = await computeThreeWayFiles({
    base: baseFiles,
    local: localSnap.included,
    remote: remoteFiles,
    ignored: localSnap.ignored,
    hasBase,
    repoExists: true,
    remoteMoved: !hasBase || baseCommit !== head,
    skillId: id,
  });
  const conflicts = threeWay.files.filter((f) => f.status === "C").map((f) => f.path);
  if (conflicts.length) {
    return {
      ok: false,
      conflict: true,
      conflicts,
      remoteHead: head,
      error: `本地与远端存在 ${conflicts.length} 个冲突文件（${conflicts.slice(0, 3).join(", ")}），已保留本地改动，请先解决冲突`,
    };
  }
  const managed = applyThreeWayMerge(sourceDir, baseFiles, localSnap.included, remoteFiles);
  putBinding({
    sourcePath: sourceDir,
    org: cfg.org,
    id,
    repoUrl: cloneUrl,
    branch,
    baseCommit: head,
    managedFiles: managed,
    updatedAt: Date.now(),
  });
  return { ok: true, commit: head };
}

/** 创建新分支。 */
export async function createGitBranch(
  input: Record<string, unknown>,
): Promise<{ ok: boolean; error?: string; branch?: string }> {
  const cfg = readMarketGitConfig();
  const sourceDir = path.resolve(str(input.sourcePath));
  const id = safeIdOf(input.id, sourceDir);
  const newBranch = str(input.newBranch);
  if (!newBranch || /[\s\\~^:?*[]/.test(newBranch)) return { ok: false, error: "分支名不合法" };
  const { primary } = await resolvePrimaryToken(cfg, id);
  const fromRef = pickText(str(input.fromRef), primary.repo?.default_branch, "main");
  const created = await giteaCreateBranch(primary.carrier, cfg.org, id, primary.token, newBranch, fromRef);
  return { ok: true, branch: created.name };
}

/** 给指定 commit 创建 Tag。 */
export async function createGitTag(
  input: Record<string, unknown>,
): Promise<{ ok: boolean; error?: string; tag?: string }> {
  const cfg = readMarketGitConfig();
  const sourceDir = path.resolve(str(input.sourcePath));
  const id = safeIdOf(input.id, sourceDir);
  const tagName = str(input.tag);
  if (!tagName) return { ok: false, error: "Tag 名称不能为空" };
  const { primary } = await resolvePrimaryToken(cfg, id);
  const target = pickText(str(input.commit), primary.repo?.default_branch, "main");
  const res = await giteaCreateTag(primary.carrier, cfg.org, id, primary.token, tagName, target);
  return { ok: true, tag: res.name };
}

function removeUnprotectedRecursive(root: string, dir: string, keep: Map<string, Buffer>): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = normalizeRelPath(path.relative(root, abs));
    if (!rel || isIgnoredSkillFile(rel)) continue;
    if (entry.isDirectory()) {
      removeUnprotectedRecursive(root, abs, keep);
      if (!fs.readdirSync(abs).length) fs.rmdirSync(abs);
      continue;
    }
    if (isProtectedRepoFile(rel) && !keep.has(rel)) continue;
    fs.rmSync(abs, { force: true });
  }
}

async function revertByNewCommit(
  cfg: MarketGitConfig,
  sourceDir: string,
  id: string,
  branchReq: string,
  targetCommit: string,
  targetFiles: Map<string, Buffer>,
): Promise<{ ok: boolean; error?: string; commit?: string; mode?: string }> {
  const { primary, cloneUrl } = await resolvePrimaryToken(cfg, id);
  const branch = pickText(branchReq, getBinding(sourceDir)?.branch, primary.repo?.default_branch, "main");
  const auth = await gitAuthFor(primary.carrier, primary.token);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-revert-"));
  try {
    const cloned = await cloneWorkingTree(cloneUrl, temp, branch, auth);
    if (!cloned.ok) return { ok: false, error: cloned.error ?? "克隆仓库失败" };
    removeUnprotectedRecursive(temp, temp, targetFiles);
    for (const [rel, buf] of targetFiles) {
      const dest = path.join(temp, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    }
    const committed = await gitCommit(temp, `revert(${id}): restore to ${targetCommit.slice(0, 7)}`, {
      name: primary.login,
      email: `${primary.login}@users.noreply.local`,
    });
    if (!committed.ok) return { ok: false, error: committed.error ?? "生成回滚提交失败" };
    if (!committed.empty) {
      const pushed = await gitPushBranch(temp, cloneUrl, branch, auth);
      if (!pushed.ok) return { ok: false, error: pushed.error ?? "推送回滚提交失败" };
    }
    const nextHead = (await gitHead(temp)).toLowerCase();
    putBinding({
      sourcePath: sourceDir,
      org: cfg.org,
      id,
      repoUrl: cloneUrl,
      branch,
      baseCommit: nextHead,
      managedFiles: [...targetFiles.keys()],
      updatedAt: Date.now(),
    });
    return { ok: true, mode: "commit", commit: nextHead };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

/** 安全回滚：local 仅恢复到本地源目录预览；commit 生成新回滚提交推送（不 force push）。 */
export async function revertGitSkill(
  input: Record<string, unknown>,
): Promise<{ ok: boolean; error?: string; commit?: string; mode?: string }> {
  const cfg = readMarketGitConfig();
  const sourceDir = path.resolve(str(input.sourcePath));
  const id = safeIdOf(input.id, sourceDir);
  const targetCommit = str(input.commit).toLowerCase();
  if (!/^[0-9a-f]{4,64}$/i.test(targetCommit)) return { ok: false, error: "无效的目标 commit" };
  const targetFiles = await snapshotCommit(cacheKeyOf(cfg.org, id), targetCommit);
  if (!targetFiles.size) return { ok: false, error: "缓存里找不到目标提交内容，请先重新预检" };
  if (input.mode === "local") {
    removeUnprotectedRecursive(sourceDir, sourceDir, targetFiles);
    writeSnapshotToDir(sourceDir, targetFiles);
    return { ok: true, mode: "local", commit: targetCommit };
  }
  return revertByNewCommit(cfg, sourceDir, id, str(input.branch), targetCommit, targetFiles);
}

/** 探测全部已配置载体的连通性、延迟与组织存在性。 */
export async function probeGitCarriers(): Promise<{ ok: boolean; probes: GiteaProbeResult[] }> {
  const cfg = readMarketGitConfig();
  const probes = await Promise.all(
    cfg.carriers.map(async (carrier) =>
      giteaProbeCarrier(carrier, (await carrierToken(carrier.id).catch(() => "")) || undefined, cfg.org),
    ),
  );
  return { ok: true, probes };
}

/** 触发单个或全部 Mirror 同步；`createIfMissing: true` 支持补建 Mirror。 */
export async function syncGitMirrors(
  input: Record<string, unknown>,
): Promise<{ ok: boolean; error?: string; synced: string[] }> {
  const cfg = readMarketGitConfig();
  const id = safeName(str(input.id));
  const targetId = str(input.carrierId);
  const createIfMissing = input.createIfMissing === true;
  const rows = await loadCarriers(cfg, id);
  const primary = pickPrimaryLoaded(rows);
  if (!primary?.repo) return { ok: false, error: "找不到主载体仓库", synced: [] };
  const primaryUrl = giteaCloneUrl(primary.carrier, cfg.org, id, primary.repo.clone_url);
  const synced: string[] = [];
  for (const r of rows) {
    if (r === primary || (targetId && r.carrier.id !== targetId) || !r.token) continue;
    if (!r.repo && createIfMissing) {
      await giteaCreateMirror(r.carrier, cfg.org, id, r.token, primaryUrl);
      r.repo = await giteaGetRepo(r.carrier, cfg.org, id, r.token);
    }
    if (r.repo?.mirror) {
      await giteaSyncMirror(r.carrier, cfg.org, id, r.token);
      synced.push(r.carrier.url);
    }
  }
  return { ok: true, synced };
}

/** 可逆下架（Archive）或恢复上架（Unarchive）。 */
export async function archiveGitSkill(
  input: Record<string, unknown>,
): Promise<{ ok: boolean; error?: string; archived?: boolean }> {
  const cfg = readMarketGitConfig();
  const id = safeName(str(input.id));
  const { primary } = await resolvePrimaryToken(cfg, id);
  const repo = await giteaSetArchived(primary.carrier, cfg.org, id, primary.token, input.archived === true);
  return { ok: true, archived: repo.archived };
}

/** 重置本地基线绑定记录。 */
export function resetGitBinding(input: Record<string, unknown>): { ok: boolean; removed: boolean } {
  return { ok: true, removed: removeBinding(path.resolve(str(input.sourcePath))) };
}
