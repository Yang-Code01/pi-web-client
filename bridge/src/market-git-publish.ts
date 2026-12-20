/**
 * 局域网市场 · git 技能发布链路（受控同步 + 基线校验 + Mirror 同步）。
 *
 * 相比旧版 `clearWorktree()` 盲目清空整仓覆盖：
 * - 默认保护保留仓库自有文件（README.md / LICENSE / .gitignore / .gitea/** / .github/**）；
 * - 可选 `selectedPaths`（只提交勾选文件）与 `resolutionMap`（冲突文件按 ours/theirs/manual 处理）；
 * - 可选 `baseCommit`（TOCTOU 并发护栏：远端 HEAD 变了且非 forceOverwrite 时拒绝覆盖）；
 * - 推送成功后更新旁侧 `<state>/market-git/bindings.json`，支持自定义 commit message 与可选 tag。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { carrierToken, readMarketGitConfig } from "./market-git-config.ts";
import type { MarketGitCarrier, MarketGitConfig } from "./market-git-config.ts";
import {
  giteaCloneUrl,
  giteaCreateMirror,
  giteaCreateOrgRepo,
  giteaCreateTag,
  giteaGetRepo,
  giteaSyncMirror,
  type GiteaRepo,
} from "./market-git-api.ts";
import { isProtectedRepoFile, normalizeRelPath, putBinding } from "./market-git-bindings.ts";
import {
  cloneWorkingTree,
  gitAuthFor,
  gitCommit,
  gitHead,
  gitPushBranch,
  initWorkingTree,
  type GitAuth,
} from "./market-git-remote.ts";
import { snapshotDir } from "./market-git-sync.ts";
import { updateSkillFrontmatter, type SkillMarketFields } from "./market-git-skill.ts";
import { frontmatter } from "./skills.ts";
import { safeName } from "./market-zip.ts";

export type ConflictResolution = "ours" | "theirs" | "manual";

export interface GitPublishInput {
  publisher?: unknown;
  cwd?: unknown;
  sourcePath?: unknown;
  id?: unknown;
  name?: unknown;
  description?: unknown;
  category?: unknown;
  dependencies?: unknown;
  notes?: unknown;
  carrierIds?: unknown;
  branch?: unknown;
  baseCommit?: unknown;
  message?: unknown;
  tag?: unknown;
  selectedPaths?: unknown;
  keepProtected?: unknown;
  resolutionMap?: unknown;
  forceOverwrite?: unknown;
}

export interface GitPublishResult {
  ok: boolean;
  error?: string;
  conflict?: boolean;
  remoteHead?: string;
  id?: string;
  branch?: string;
  commit?: string;
  tag?: string;
  tagWarning?: string;
  url?: string;
  mirrors?: string[];
  empty?: boolean;
}

interface CarrierState {
  carrier: MarketGitCarrier;
  token: string;
  login: string;
  repo: GiteaRepo | null;
}

interface ResolvedInput {
  id: string;
  sourceDir: string;
  selected: MarketGitCarrier[];
  skillText: string;
  branch: string;
  baseCommit: string;
  message: string;
  tag: string;
  selectedPaths: Set<string> | null;
  keepProtected: boolean;
  resolutionMap: Map<string, ConflictResolution>;
  forceOverwrite: boolean;
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function selectCarriers(cfg: MarketGitConfig, rawIds: unknown): MarketGitCarrier[] {
  if (!Array.isArray(rawIds)) return cfg.carriers;
  const wanted = new Set(rawIds.filter((x): x is string => typeof x === "string"));
  return cfg.carriers.filter((c) => wanted.has(c.id));
}

function parseSelectedPaths(raw: unknown): Set<string> | null {
  if (!Array.isArray(raw)) return null;
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const norm = normalizeRelPath(item);
    if (norm) out.add(norm);
  }
  return out;
}

function parseResolutions(raw: unknown): Map<string, ConflictResolution> {
  const out = new Map<string, ConflictResolution>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const norm = normalizeRelPath(k);
    if (!norm) continue;
    if (v === "ours" || v === "theirs" || v === "manual") out.set(norm, v);
  }
  return out;
}

function resolveInput(input: GitPublishInput, cfg: MarketGitConfig): ResolvedInput | { error: string } {
  if (!cfg.org || !cfg.carriers.length) {
    return { error: "还没配置 git 载体与组织（设置 → 插件与 MCP → Git 载体）" };
  }
  const rawPath = text(input.sourcePath);
  const sourceDir = path.resolve(rawPath);
  if (!rawPath || !fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
    return { error: "技能来源目录不存在" };
  }
  let id: string;
  try {
    id = safeName(text(input.id) || text(input.name) || path.basename(sourceDir));
  } catch (err) {
    return { error: String((err as Error)?.message ?? err) };
  }
  const selected = selectCarriers(cfg, input.carrierIds);
  if (!selected.length) return { error: "请至少勾选一个载体" };
  const skillFile = path.join(sourceDir, "SKILL.md");
  if (!fs.existsSync(skillFile) || !fs.statSync(skillFile).isFile()) {
    return { error: "技能目录根要有 SKILL.md（市场元数据写在它的 frontmatter 里）" };
  }
  return {
    id,
    sourceDir,
    selected,
    skillText: fs.readFileSync(skillFile, "utf8"),
    branch: text(input.branch),
    baseCommit: text(input.baseCommit).toLowerCase(),
    message: text(input.message),
    tag: text(input.tag),
    selectedPaths: parseSelectedPaths(input.selectedPaths),
    keepProtected: input.keepProtected !== false,
    resolutionMap: parseResolutions(input.resolutionMap),
    forceOverwrite: input.forceOverwrite === true,
  };
}

async function loadStates(carriers: MarketGitCarrier[], org: string, id: string): Promise<CarrierState[]> {
  return Promise.all(
    carriers.map(async (carrier) => {
      let token: string;
      try {
        token = await carrierToken(carrier.id);
      } catch (err) {
        throw new Error(`读取 ${carrier.url} 的 PAT 失败：${String((err as Error)?.message ?? err)}`, { cause: err });
      }
      if (!token) throw new Error(`载体 ${carrier.url} 还没配置 PAT（设置 → 插件与 MCP → Git 载体）`);
      const auth = await gitAuthFor(carrier, token);
      const repo = await giteaGetRepo(carrier, org, id, token);
      return { carrier, token, login: auth.username ?? "oauth2", repo };
    }),
  );
}

function pickPrimary(states: CarrierState[], org: string, id: string): { primary: CarrierState; rest: CarrierState[] } {
  const originals = states.filter((s) => s.repo && !s.repo.mirror);
  if (originals.length > 1) {
    throw new Error(
      `多个载体上都有同名非镜像仓库「${id}」：${originals.map((s) => s.carrier.url).join("、")}，请先确认哪台是主载体`,
    );
  }
  let primary = originals[0];
  if (!primary) {
    const mirror = states.find((s) => s.repo?.mirror);
    if (mirror?.repo?.original_url) {
      const hit = states.find(
        (s) =>
          giteaCloneUrl(s.carrier, org, id, s.repo?.clone_url) === mirror.repo?.original_url ||
          s.carrier.url === mirror.repo?.original_url,
      );
      primary = hit ?? mirror;
    }
  }
  if (!primary) primary = states[0];
  return { primary, rest: states.filter((s) => s !== primary) };
}

async function preparePrimary(
  primary: CarrierState,
  org: string,
  id: string,
  branchReq: string,
  workDir: string,
): Promise<{ branch: string; cloneUrl: string; auth: GitAuth; emptyRepo: boolean }> {
  let repo = primary.repo;
  const created = !repo;
  if (!repo) {
    repo = await giteaCreateOrgRepo(primary.carrier, org, id, primary.token);
    primary.repo = repo;
  }
  if (repo.archived) {
    throw new Error(`仓库「${org}/${id}」已归档下架，请先在「载体与运维」恢复上架后再发布`);
  }
  const branch = branchReq || repo.default_branch || "main";
  const cloneUrl = giteaCloneUrl(primary.carrier, org, id, repo.clone_url);
  const auth: GitAuth = { token: primary.token, username: primary.login };
  const emptyRepo = created || Boolean(repo.empty);
  const cloned = emptyRepo
    ? await initWorkingTree(workDir, branch)
    : await cloneWorkingTree(cloneUrl, workDir, branch, auth);
  if (!cloned.ok) throw new Error(cloned.error ?? "准备仓库工作树失败");
  return { branch, cloneUrl, auth, emptyRepo };
}

function writeFileAt(workDir: string, rel: string, buf: Buffer): void {
  const dest = path.join(workDir, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
}

function removeFileAt(workDir: string, rel: string): void {
  const dest = path.join(workDir, rel);
  if (fs.existsSync(dest)) fs.rmSync(dest, { force: true });
}

function removeEmptyParents(dir: string, root: string): void {
  let cur = dir;
  while (cur !== root && cur.startsWith(root)) {
    try {
      if (fs.readdirSync(cur).length) break;
      fs.rmdirSync(cur);
    } catch {
      break;
    }
    cur = path.dirname(cur);
  }
}

function listWorktreeFiles(workDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) {
        const rel = normalizeRelPath(path.relative(workDir, abs));
        if (rel) out.push(rel);
      }
    }
  };
  walk(workDir);
  return out;
}

/** 受控同步：按勾选集或全量（默认保留保护文件）把本地技能树写入仓库工作树。 */
function applyControlledSync(workDir: string, localFiles: Map<string, Buffer>, resolved: ResolvedInput): string[] {
  const remoteFiles = new Set(listWorktreeFiles(workDir));
  if (resolved.selectedPaths) {
    for (const rel of resolved.selectedPaths) {
      if (resolved.resolutionMap.get(rel) === "theirs") continue;
      const buf = localFiles.get(rel);
      if (buf) writeFileAt(workDir, rel, buf);
      else if (remoteFiles.has(rel)) {
        removeFileAt(workDir, rel);
        removeEmptyParents(path.dirname(path.join(workDir, rel)), workDir);
      }
    }
    return listWorktreeFiles(workDir);
  }
  // 兼容未传 selectedPaths 的旧调用：保留远端保护文件不被删除。
  for (const rel of remoteFiles) {
    if (localFiles.has(rel)) continue;
    if (resolved.keepProtected && isProtectedRepoFile(rel)) continue;
    removeFileAt(workDir, rel);
    removeEmptyParents(path.dirname(path.join(workDir, rel)), workDir);
  }
  for (const [rel, buf] of localFiles) {
    if (resolved.resolutionMap.get(rel) === "theirs") continue;
    writeFileAt(workDir, rel, buf);
  }
  return listWorktreeFiles(workDir);
}

function buildFields(input: GitPublishInput, existingText: string, nameFallback: string): SkillMarketFields {
  const old = frontmatter(existingText);
  const pick = (raw: unknown, fallback: string): string => {
    const v = text(raw);
    return v ? v : fallback;
  };
  return {
    name: pick(input.name, old.name ?? nameFallback),
    description: pick(input.description, old.description ?? ""),
    category: pick(input.category, old.category ?? ""),
    dependencies: pick(input.dependencies, old.dependencies ?? ""),
    ...(input.notes !== undefined ? { notes: text(input.notes) } : old.notes ? { notes: old.notes } : {}),
  };
}

async function syncMirrors(rest: CarrierState[], org: string, id: string, primaryCloneUrl: string): Promise<string[]> {
  return Promise.all(
    rest.map(async (sec) => {
      let repo = sec.repo;
      if (repo && !repo.mirror) {
        throw new Error(`载体 ${sec.carrier.url} 已有同名非镜像仓库「${id}」，不能挂成从载体`);
      }
      if (!repo) {
        await giteaCreateMirror(sec.carrier, org, id, sec.token, primaryCloneUrl);
        repo = await giteaGetRepo(sec.carrier, org, id, sec.token);
      }
      if (!repo?.mirror) {
        throw new Error(`载体 ${sec.carrier.url} 上的「${id}」不是 mirror 仓库，无法触发同步`);
      }
      await giteaSyncMirror(sec.carrier, org, id, sec.token);
      return sec.carrier.url;
    }),
  );
}

async function maybeCreateTag(
  primary: CarrierState,
  org: string,
  id: string,
  tag: string,
  commit: string,
): Promise<string | undefined> {
  if (!tag || !commit) return undefined;
  try {
    await giteaCreateTag(primary.carrier, org, id, primary.token, tag, commit);
    return undefined;
  } catch (err) {
    return `推送成功，但创建 Tag「${tag}」失败：${String((err as Error)?.message ?? err)}`;
  }
}

function checkRemoteBaseline(emptyRepo: boolean, resolved: ResolvedInput, remoteHead: string): string | null {
  if (emptyRepo || resolved.forceOverwrite || !remoteHead) return null;
  if (!resolved.baseCommit && resolved.selectedPaths !== null) {
    return "远端仓库已有提交但缺少基线 commit，已拦截覆盖推送，请先重新预检后再发布";
  }
  if (resolved.baseCommit && remoteHead !== resolved.baseCommit) {
    return `远端 ${resolved.branch || "main"} 已推进至 ${remoteHead.slice(0, 7)}（本地基线 ${resolved.baseCommit.slice(0, 7)}），已拦截覆盖推送，请重新预检并合并`;
  }
  return null;
}

async function finishPublish(
  primary: CarrierState,
  rest: CarrierState[],
  org: string,
  resolved: ResolvedInput,
  cloneUrl: string,
  branch: string,
  commit: string,
  empty: boolean,
  managedFiles: string[],
): Promise<GitPublishResult> {
  const tagWarning = await maybeCreateTag(primary, org, resolved.id, resolved.tag, commit);
  const mirrors = empty ? [] : await syncMirrors(rest, org, resolved.id, cloneUrl);
  putBinding({
    sourcePath: resolved.sourceDir,
    org,
    id: resolved.id,
    repoUrl: cloneUrl,
    branch,
    baseCommit: commit,
    managedFiles,
    updatedAt: Date.now(),
  });
  return {
    ok: true,
    id: resolved.id,
    branch,
    commit,
    ...(resolved.tag && !tagWarning ? { tag: resolved.tag } : {}),
    ...(tagWarning ? { tagWarning } : {}),
    url: cloneUrl,
    mirrors,
    empty,
  };
}

function persistLocalSkillFields(resolved: ResolvedInput, fields: SkillMarketFields, managedFiles: string[]): void {
  if (!managedFiles.includes("SKILL.md")) return;
  if (resolved.selectedPaths && !resolved.selectedPaths.has("SKILL.md")) return;
  if (resolved.resolutionMap.get("SKILL.md") === "theirs") return;
  const file = path.join(resolved.sourceDir, "SKILL.md");
  try {
    const cur = fs.readFileSync(file, "utf8");
    const next = updateSkillFrontmatter(cur, fields);
    if (next !== cur) fs.writeFileSync(file, next);
  } catch {
    /* 回写失败不撤销已成功的推送；下次预检/发布再对齐 */
  }
}

async function publishInto(
  input: GitPublishInput,
  cfg: MarketGitConfig,
  resolved: ResolvedInput,
  temp: string,
): Promise<GitPublishResult> {
  const states = await loadStates(resolved.selected, cfg.org, resolved.id);
  const { primary, rest } = pickPrimary(states, cfg.org, resolved.id);
  const fields = buildFields(input, resolved.skillText, resolved.id);
  const { branch, cloneUrl, auth, emptyRepo } = await preparePrimary(
    primary,
    cfg.org,
    resolved.id,
    resolved.branch,
    temp,
  );
  const remoteHead = emptyRepo ? "" : (await gitHead(temp)).toLowerCase();
  const mismatch = checkRemoteBaseline(emptyRepo, resolved, remoteHead);
  if (mismatch) {
    return {
      ok: false,
      conflict: true,
      remoteHead,
      error: mismatch,
    };
  }
  const snap = snapshotDir(resolved.sourceDir, fields);
  if (!snap.included.has("SKILL.md")) {
    return { ok: false, error: "技能目录根要有 SKILL.md（市场元数据写在它的 frontmatter 里）" };
  }
  const managedFiles = applyControlledSync(temp, snap.included, resolved);
  const authorName = primary.login || text(input.publisher) || "pi-web-client";
  const committed = await gitCommit(temp, resolved.message || `market: publish ${resolved.id}`, {
    name: authorName,
    email: `${authorName}@users.noreply.local`,
  });
  if (!committed.ok) return { ok: false, error: committed.error ?? "git commit 失败" };
  if (!committed.empty) {
    const pushed = await gitPushBranch(temp, cloneUrl, branch, auth);
    if (!pushed.ok) return { ok: false, error: pushed.error ?? "推送主载体失败" };
  }
  const commit = (await gitHead(temp)).toLowerCase();
  persistLocalSkillFields(resolved, fields, managedFiles);
  return finishPublish(
    primary,
    rest,
    cfg.org,
    resolved,
    cloneUrl,
    branch,
    commit,
    Boolean(committed.empty),
    managedFiles,
  );
}

/** 发布一个本地技能目录到配置的 git 载体（首发建仓 / 受控同步 push + 从载体 mirror 同步）。 */
export async function publishGitSkill(input: GitPublishInput): Promise<GitPublishResult> {
  const cfg = readMarketGitConfig();
  const resolved = resolveInput(input, cfg);
  if ("error" in resolved) return { ok: false, error: resolved.error };
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-market-publish-"));
  try {
    return await publishInto(input, cfg, resolved, temp);
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
