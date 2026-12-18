/**
 * 局域网市场 · git 仓库目录（issue #1027 PR④）：按配置的 Gitea 载体与固定组织枚举仓库。
 *
 * 每个技能 = 一个仓库；市场元数据读仓库根 SKILL.md 的 frontmatter，更新看默认分支当前 commit。
 * 同一仓库名在多个载体出现时，非 mirror 的那份是主载体；主不可达时用 mirror 的 commit 与内容。
 * 枚举结果按协议 §6 双写进本机 peer manifest（publisher 用 `git:<org>`），旧节点照样看见、可见不可装。
 */
import crypto from "node:crypto";
import type { PeerHost } from "./peer.ts";
import { frontmatter } from "./skills.ts";
import { carrierToken, readMarketGitConfig } from "./market-git-config.ts";
import type { MarketGitCarrier } from "./market-git-config.ts";
import { giteaBranchCommit, giteaListOrgRepos, giteaRawFile, type GiteaRepo } from "./market-git-api.ts";
import type { MarketRecord } from "./market-lan.ts";

const SCHEMA = "pi-lan-market/1";
const MAX_CONCURRENCY = 4;

interface Candidate {
  carrier: MarketGitCarrier;
  token: string;
  repo: GiteaRepo;
}

function digestWithoutSha(rec: MarketRecord): string {
  const { sha256: _ignored, ...rest } = rec;
  return crypto.createHash("sha256").update(JSON.stringify(rest), "utf8").digest("hex");
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function cloneUrlOf(carrier: MarketGitCarrier, org: string, name: string, repo?: GiteaRepo): string {
  if (repo?.clone_url) return repo.clone_url;
  return `${carrier.url}/${encodeURIComponent(org)}/${encodeURIComponent(name)}.git`;
}

function choosePrimary(rows: Candidate[], org: string, name: string): Candidate {
  const original = rows.find((x) => !x.repo.mirror);
  if (original) return original;
  const withOrigin = rows.find((x) => {
    const origin = x.repo.original_url ?? "";
    return origin && rows.some((y) => !y.repo.mirror || cloneUrlOf(y.carrier, org, name, y.repo) === origin);
  });
  return withOrigin ?? rows[0];
}

function ordered(rows: Candidate[], primary: Candidate): Candidate[] {
  return [primary, ...rows.filter((x) => x !== primary)];
}

async function tokenFor(carrier: MarketGitCarrier): Promise<{ token: string; error?: string }> {
  try {
    return { token: await carrierToken(carrier.id) };
  } catch (err) {
    return { token: "", error: `读取 ${carrier.url} 的 PAT 失败：${String((err as Error)?.message ?? err)}` };
  }
}

async function collectRepos(
  carriers: MarketGitCarrier[],
  org: string,
  errors: string[],
): Promise<Map<string, Candidate[]>> {
  const groups = new Map<string, Candidate[]>();
  for (const carrier of carriers) {
    const { token, error } = await tokenFor(carrier);
    if (error) errors.push(error);
    try {
      const repos = await giteaListOrgRepos(carrier, org, token || undefined);
      for (const repo of repos) {
        if (repo.archived) continue;
        const list = groups.get(repo.name) ?? [];
        list.push({ carrier, token, repo });
        groups.set(repo.name, list);
      }
    } catch (err) {
      errors.push(`${carrier.url}：${String((err as Error)?.message ?? err)}`);
    }
  }
  return groups;
}

async function readSkillMeta(
  rows: Candidate[],
  org: string,
  name: string,
  branch: string,
): Promise<{ meta: ReturnType<typeof frontmatter>; commit: string } | null> {
  let meta: ReturnType<typeof frontmatter> = {};
  let commit = "";
  let rawSkill = "";
  for (const row of rows) {
    if (!commit) {
      try {
        commit = await giteaBranchCommit(row.carrier, org, name, branch, row.token || undefined);
      } catch {
        /* 换下一个载体 */
      }
    }
    if (!rawSkill) {
      try {
        rawSkill = await giteaRawFile(row.carrier, org, name, "SKILL.md", branch, row.token || undefined);
      } catch {
        /* 换下一个载体 */
      }
    }
    if (commit && rawSkill) break;
  }
  if (!commit) return null;
  if (rawSkill) meta = frontmatter(rawSkill);
  return { meta, commit };
}

async function recordFor(org: string, name: string, rows: Candidate[]): Promise<MarketRecord | null> {
  const primary = choosePrimary(rows, org, name);
  const candidates = ordered(rows, primary);
  const branch = primary.repo.default_branch || "main";
  const read = await readSkillMeta(candidates, org, name, branch);
  if (!read) return null;
  const meta = read.meta;
  const primaryClone =
    (primary.repo.clone_url && !primary.repo.mirror ? primary.repo.clone_url : "") ||
    (primary.repo.original_url ?? "") ||
    cloneUrlOf(primary.carrier, org, name, primary.repo);
  const at = Math.max(
    ...rows.map((x) => {
      const t = Date.parse(x.repo.updated_at ?? "");
      return Number.isFinite(t) ? t : 0;
    }),
    0,
  );
  const rec: MarketRecord = {
    schema: SCHEMA,
    action: "publish",
    publisher: `git:${org}`.slice(0, 200),
    id: name,
    type: "skill",
    name: meta.name ?? name,
    description: meta.description ?? "",
    version: 1,
    category: meta.category ?? "",
    nickname: org,
    hostname: hostOf(primaryClone),
    at: at > 0 ? at : Date.now(),
    delivery: "git",
    size: 0,
    sha256: "",
    dependencies: meta.dependencies ?? "",
    notes: "",
    git: { url: primaryClone, commit: read.commit },
  };
  rec.sha256 = digestWithoutSha(rec);
  return rec;
}

async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = Array.from({ length: items.length });
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function frameOf(manifest: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(manifest), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(json.length, 0);
  return Buffer.concat([head, json]);
}

/** 把枚举到的 git 条目双写进本机 peer manifest（mirror 动作，publisher 不是本机 nodeId 也能落）。 */
async function dualWrite(host: PeerHost, records: MarketRecord[]): Promise<void> {
  for (const rec of records) {
    try {
      await host.marketPublishLocal(frameOf({ ...rec, action: "mirror" }));
    } catch {
      /* 本机 peer 不可用时不影响本次列表；下次打开再双写 */
    }
  }
}

export interface GitCatalogResult {
  records: MarketRecord[];
  errors: string[];
}

/** 枚举配置里所有载体的组织仓库；没配置载体/组织时返回空列表。 */
export async function listGitCatalog(host?: PeerHost): Promise<GitCatalogResult> {
  const cfg = readMarketGitConfig();
  if (!cfg.org || !cfg.carriers.length) return { records: [], errors: [] };
  const errors: string[] = [];
  const groups = await collectRepos(cfg.carriers, cfg.org, errors);
  const names = [...groups.keys()];
  const records = await pool(names, MAX_CONCURRENCY, async (name) => {
    try {
      return await recordFor(cfg.org, name, groups.get(name) ?? []);
    } catch (err) {
      errors.push(`${name}：${String((err as Error)?.message ?? err)}`);
      return null;
    }
  });
  const out = records.filter((r): r is MarketRecord => Boolean(r));
  if (host && out.length) await dualWrite(host, out);
  return { records: out, errors };
}
