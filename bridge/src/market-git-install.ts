/**
 * 局域网市场 · git 技能的安装 / 更新（issue #1027 PR②，设计稿 docs/lan-market-git-skills.md）。
 *
 * 安装 = 从主载体 / 任一从载体拉进本地裸仓缓存 → 检出清单里的 commit 到技能目录 → 账本记
 * `{ url, commit }`；更新复用同一条路径（清单的 commit 变了就会重装到新 commit）。
 * 全部载体不可达时退回本地裸仓里装过的旧 commit，记 `gitSource:"offline"` 让页面标「可能不是最新」。
 */
import path from "node:path";
import { carrierForUrl, carrierToken, normalizeCarrierUrl, readMarketGitConfig } from "./market-git-config.ts";
import type { MarketGitCarrier } from "./market-git-config.ts";
import { giteaCurrentUser } from "./market-git-api.ts";
import { cacheDirFor, cacheHasCommit, fetchIntoCache, materializeCommit, type GitAuth } from "./market-git-remote.ts";
import { installedAll, marketRoot, putLedger, writeMeta, type InstalledRecord } from "./market-store.ts";
import type { MarketGitRef } from "./market-git.ts";
import { safeName } from "./market-zip.ts";

export interface GitInstallItem {
  publisher: string;
  id: string;
  name: string;
  version: number;
  sha256: string;
  type: string;
  git?: MarketGitRef;
}

export interface GitInstallResult {
  ok: boolean;
  error?: string;
  path?: string;
  commit?: string;
  source?: "primary" | "mirror" | "offline";
  git?: MarketGitRef;
}

interface Candidate {
  url: string;
  kind: "primary" | "mirror";
  carrier?: MarketGitCarrier;
}

type Source = "primary" | "mirror" | "offline";

function urlKey(url: string): string {
  return normalizeCarrierUrl(url) || url.trim().replace(/\/+$/, "");
}

/** 候选顺序：清单里的主地址 → 配置里各载体上的同名 mirror 地址（去重）。 */
export function gitCandidates(primaryUrl: string, org: string, id: string, carriers: MarketGitCarrier[]): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const add = (url: string, kind: "primary" | "mirror", carrier?: MarketGitCarrier): void => {
    const trimmed = url.trim().replace(/\/+$/, "");
    if (!trimmed) return;
    const key = urlKey(trimmed);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ url: trimmed, kind, carrier });
  };
  add(primaryUrl, "primary");
  if (org) {
    for (const carrier of carriers) {
      add(`${carrier.url}/${encodeURIComponent(org)}/${encodeURIComponent(id)}.git`, "mirror", carrier);
    }
  }
  const primary = out[0];
  if (primary && !primary.carrier) {
    const hit = carriers.find((c) => primary.url.startsWith(`${c.url}/`) || primary.url === c.url);
    if (hit) primary.carrier = hit;
  }
  return out;
}

function findCarrier(
  cfg: ReturnType<typeof readMarketGitConfig>,
  url: string,
  fallback?: MarketGitCarrier,
): MarketGitCarrier | undefined {
  if (fallback) return fallback;
  const hit = carrierForUrl(cfg, url);
  if (hit) return hit.carrier;
  return cfg.carriers.find((c) => url.startsWith(`${c.url}/`) || url === c.url);
}

class TokenCache {
  private readonly users = new Map<string, string>();
  private readonly cfg: ReturnType<typeof readMarketGitConfig>;
  constructor(cfg: ReturnType<typeof readMarketGitConfig>) {
    this.cfg = cfg;
  }

  async authFor(url: string, fallback?: MarketGitCarrier): Promise<{ auth?: GitAuth; error?: string }> {
    const carrier = findCarrier(this.cfg, url, fallback);
    if (!carrier) return {};
    let token: string;
    try {
      token = await carrierToken(carrier.id);
    } catch (err) {
      return { error: `读取 ${carrier.url} 的 PAT 失败：${String((err as Error)?.message ?? err)}` };
    }
    if (!token) return {};
    let username = this.users.get(carrier.id) ?? "";
    if (!username) {
      try {
        username = (await giteaCurrentUser(carrier, token)).login;
        this.users.set(carrier.id, username);
      } catch {
        username = "oauth2";
      }
    }
    return { auth: { token, username } };
  }
}

async function tryCandidates(
  candidates: Candidate[],
  cacheDir: string,
  commit: string,
  tokens: TokenCache,
): Promise<{ source?: "primary" | "mirror"; errors: string[] }> {
  const errors: string[] = [];
  for (const cand of candidates) {
    const { auth, error } = await tokens.authFor(cand.url, cand.carrier);
    if (error) errors.push(error);
    const fetched = await fetchIntoCache(cacheDir, cand.url, commit, auth);
    if (fetched.ok) return { source: cand.kind, errors };
    errors.push(`${cand.url}：${fetched.error ?? "拉取失败"}`);
  }
  return { errors };
}

async function fallbackOffline(
  cacheDir: string,
  item: GitInstallItem,
  installed: InstalledRecord | undefined,
): Promise<{ commit?: string; error?: string }> {
  const tries = [installed?.git?.commit, item.git?.commit].filter((x): x is string => Boolean(x));
  for (const commit of tries) {
    if (await cacheHasCommit(cacheDir, commit)) return { commit };
  }
  return { error: "本地缓存也没有可重装的 commit" };
}

function checkItem(item: GitInstallItem): { name: string } | { error: string } {
  if (item.type !== "skill") return { error: "git 载体目前只支持技能（skill）" };
  if (!item.git?.url || !item.git.commit) return { error: "这个 git 条目缺少仓库地址或 commit" };
  try {
    return { name: safeName(item.id) };
  } catch (err) {
    return { error: String((err as Error)?.message ?? err) };
  }
}

async function resolveSource(
  item: GitInstallItem,
  cfg: ReturnType<typeof readMarketGitConfig>,
  name: string,
  cacheDir: string,
  installed: InstalledRecord | undefined,
  say: (text: string) => void,
): Promise<{ source?: Source; commit?: string; error?: string }> {
  const commit = item.git?.commit ?? "";
  const candidates = gitCandidates(item.git?.url ?? "", cfg.org, name, cfg.carriers);
  say("正在从 git 载体拉取技能…");
  const tried = await tryCandidates(candidates, cacheDir, commit, new TokenCache(cfg));
  if (tried.source) {
    if (tried.source === "mirror") say("主载体不可达，已从镜像载体拉取（可能陈旧）");
    return { source: tried.source, commit };
  }
  const offline = await fallbackOffline(cacheDir, item, installed);
  if (!offline.commit) {
    const detail = tried.errors.length ? tried.errors.join("；") : "没有配置可用的 git 载体";
    return { error: `git 载体都拉不到：${detail}` };
  }
  say("所有 git 载体不可达，改用本地缓存（可能不是最新）");
  return { source: "offline", commit: offline.commit };
}

/** 执行 git 技能安装 / 更新；调用方负责把结果写进度并回页面。 */
export async function installGitSkill(
  item: GitInstallItem,
  cwd: string | null,
  scope: "global" | "project",
  onProgress?: (text: string) => void,
): Promise<GitInstallResult> {
  const say =
    onProgress ??
    (() => {
      /* 进度回调可省略 */
    });
  const checked = checkItem(item);
  if ("error" in checked) return { ok: false, error: checked.error };
  const name = checked.name;
  const cfg = readMarketGitConfig();
  const cacheDir = cacheDirFor(item.publisher, name);
  const installed = installedAll(cwd).find((r) => r.publisher === item.publisher && r.id === item.id);
  const resolved = await resolveSource(item, cfg, name, cacheDir, installed, say);
  if (!resolved.source || !resolved.commit) {
    return { ok: false, error: resolved.error ?? "没有可用的 git 来源" };
  }
  const target = path.join(marketRoot(scope, cwd), "skills", name);
  const written = await materializeCommit(cacheDir, resolved.commit, target);
  if (!written.ok) return { ok: false, error: written.error ?? "检出技能文件失败" };
  const git: MarketGitRef = { url: item.git?.url ?? "", commit: resolved.commit };
  const record: InstalledRecord = {
    publisher: item.publisher,
    id: item.id,
    version: item.version,
    sha256: item.sha256,
    installedAt: Date.now(),
    scope,
    type: "skill",
    name: item.name || name,
    path: target,
    git,
    gitSource: resolved.source,
  };
  putLedger(scope, cwd, record);
  writeMeta(target, record);
  const label =
    resolved.source === "offline"
      ? "离线缓存（可能不是最新）"
      : resolved.source === "mirror"
        ? "镜像载体（可能陈旧）"
        : "主载体";
  say(`已安装 git 技能（${label}，commit ${resolved.commit.slice(0, 12)}）`);
  return { ok: true, path: target, commit: resolved.commit, source: resolved.source, git };
}
