/**
 * 局域网市场 · git 技能发布链路（issue #1027 PR③，设计稿 docs/lan-market-git-skills.md）。
 *
 * 首发：用主载体的 PAT 自动建仓（组织不存在直接回 Gitea 的错误）；把本地技能目录拷进仓库工作树，
 * 市场元数据写入根 SKILL.md 的 frontmatter，commit 后 push 默认分支。
 * 从载体：Gitea pull-mirror 指向主载体克隆地址，push 完调 mirror-sync 触发一次同步即一致。
 * 主载体 = 仓库在配置载体里唯一的那份非镜像仓库；都没有就是本次勾选的第一台。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { carrierToken, readMarketGitConfig } from "./market-git-config.ts";
import type { MarketGitCarrier, MarketGitConfig } from "./market-git-config.ts";
import {
  giteaCreateMirror,
  giteaCreateOrgRepo,
  giteaCurrentUser,
  giteaGetRepo,
  giteaSyncMirror,
  type GiteaRepo,
} from "./market-git-api.ts";
import {
  clearWorktree,
  cloneWorkingTree,
  copySkillInto,
  gitCommit,
  gitHead,
  gitPushBranch,
  initWorkingTree,
  type GitAuth,
} from "./market-git-remote.ts";
import { updateSkillFrontmatter, type SkillMarketFields } from "./market-git-skill.ts";
import { frontmatter } from "./skills.ts";
import { safeName } from "./market-zip.ts";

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
}

export interface GitPublishResult {
  ok: boolean;
  error?: string;
  id?: string;
  commit?: string;
  url?: string;
  mirrors?: string[];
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
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function selectCarriers(cfg: MarketGitConfig, rawIds: unknown): MarketGitCarrier[] {
  if (!Array.isArray(rawIds)) return cfg.carriers;
  const wanted = new Set(rawIds.filter((x): x is string => typeof x === "string"));
  return cfg.carriers.filter((c) => wanted.has(c.id));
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
  return { id, sourceDir, selected };
}

function cloneUrlFor(carrier: MarketGitCarrier, org: string, name: string, repo: GiteaRepo | null): string {
  if (repo?.clone_url) return repo.clone_url;
  return `${carrier.url}/${encodeURIComponent(org)}/${encodeURIComponent(name)}.git`;
}

async function loadStates(carriers: MarketGitCarrier[], org: string, id: string): Promise<CarrierState[]> {
  const states: CarrierState[] = [];
  for (const carrier of carriers) {
    let token: string;
    try {
      token = await carrierToken(carrier.id);
    } catch (err) {
      throw new Error(`读取 ${carrier.url} 的 PAT 失败：${String((err as Error)?.message ?? err)}`, { cause: err });
    }
    if (!token) throw new Error(`载体 ${carrier.url} 还没配置 PAT（设置 → 插件与 MCP → Git 载体）`);
    let login = "oauth2";
    try {
      const me = await giteaCurrentUser(carrier, token);
      if (me.login) login = me.login;
    } catch {
      /* 用户信息拿不到时退到 oauth2，API 权限错误留给后续步骤直说 */
    }
    const repo = await giteaGetRepo(carrier, org, id, token);
    states.push({ carrier, token, login, repo });
  }
  return states;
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
          cloneUrlFor(s.carrier, org, id, s.repo) === mirror.repo?.original_url ||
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
  workDir: string,
): Promise<{ branch: string; cloneUrl: string; auth: GitAuth }> {
  let repo = primary.repo;
  const created = !repo;
  if (!repo) {
    repo = await giteaCreateOrgRepo(primary.carrier, org, id, primary.token);
    primary.repo = repo;
  }
  const branch = repo.default_branch || "main";
  const cloneUrl = cloneUrlFor(primary.carrier, org, id, repo);
  const auth: GitAuth = { token: primary.token, username: primary.login };
  const cloned =
    created || repo.empty
      ? await initWorkingTree(workDir, branch)
      : await cloneWorkingTree(cloneUrl, workDir, branch, auth);
  if (!cloned.ok) throw new Error(cloned.error ?? "准备仓库工作树失败");
  return { branch, cloneUrl, auth };
}

function writeSkillMd(workDir: string, sourceDir: string, fields: SkillMarketFields): { ok: boolean; error?: string } {
  const skillFile = path.join(sourceDir, "SKILL.md");
  if (!fs.existsSync(skillFile) || !fs.statSync(skillFile).isFile()) {
    return { ok: false, error: "技能目录根要有 SKILL.md（市场元数据写在它的 frontmatter 里）" };
  }
  clearWorktree(workDir);
  copySkillInto(sourceDir, workDir);
  const targetFile = path.join(workDir, "SKILL.md");
  const current = fs.readFileSync(targetFile, "utf8");
  const next = updateSkillFrontmatter(current, fields);
  if (next !== current) fs.writeFileSync(targetFile, next, "utf8");
  return { ok: true };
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
  };
}

async function syncMirrors(rest: CarrierState[], org: string, id: string, primaryCloneUrl: string): Promise<string[]> {
  const out: string[] = [];
  for (const sec of rest) {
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
    out.push(sec.carrier.url);
  }
  return out;
}

async function publishInto(
  input: GitPublishInput,
  cfg: MarketGitConfig,
  resolved: ResolvedInput,
  temp: string,
): Promise<GitPublishResult> {
  const { id, sourceDir, selected } = resolved;
  const states = await loadStates(selected, cfg.org, id);
  const { primary, rest } = pickPrimary(states, cfg.org, id);
  const originalText = fs.readFileSync(path.join(sourceDir, "SKILL.md"), "utf8");
  const fields = buildFields(input, originalText, id);
  const { branch, cloneUrl, auth } = await preparePrimary(primary, cfg.org, id, temp);
  const written = writeSkillMd(temp, sourceDir, fields);
  if (!written.ok) return { ok: false, error: written.error ?? "写入 SKILL.md 失败" };
  const committed = await gitCommit(temp, `market: publish ${id}`, {
    name: primary.login || text(input.publisher) || "pi-web-client",
    email: `${primary.login || "pi-web-client"}@users.noreply.local`,
  });
  if (!committed.ok) return { ok: false, error: committed.error ?? "git commit 失败" };
  const pushed = await gitPushBranch(temp, cloneUrl, branch, auth);
  if (!pushed.ok) return { ok: false, error: pushed.error ?? "推送主载体失败" };
  const commit = await gitHead(temp);
  const mirrors = await syncMirrors(rest, cfg.org, id, cloneUrl);
  return { ok: true, id, commit, url: cloneUrl, mirrors };
}

/** 发布一个本地技能目录到配置的 git 载体（首发建仓 / 已有仓库 push + 从载体 mirror 同步）。 */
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
