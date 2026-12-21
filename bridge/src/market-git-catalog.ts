/**
 * 局域网市场 · git 仓库目录（issue #1027 PR④）：按配置的 Gitea 载体与固定组织枚举仓库。
 *
 * 每个技能 = 一个仓库；市场元数据读仓库根 SKILL.md 的 frontmatter，更新看默认分支当前 commit。
 * 同一仓库名在多个载体出现时，非 mirror 的那份是主载体；主不可达时用 mirror 的 commit 与内容。
 * 枚举结果按协议 §6 双写进本机 peer manifest（publisher 用 `git:<org>`），旧节点照样看见、可见不可装。
 */
import type { PeerHost } from "./peer.ts";
import { frameOf, recordDigest } from "./market-wire.ts";
import { frontmatter } from "./skills.ts";
import { carrierToken, readMarketGitConfig } from "./market-git-config.ts";
import type { MarketGitCarrier } from "./market-git-config.ts";
import { giteaBranchCommit, giteaListOrgRepos, giteaRawFile, type GiteaRepo } from "./market-git-api.ts";
import type { MarketRecord } from "./market-lan.ts";
import { canonicalGitPublisher, gitPublisherKey } from "./market-git.ts";

const SCHEMA = "pi-lan-market/1";
const MAX_CONCURRENCY = 4;

interface Candidate {
  carrier: MarketGitCarrier;
  token: string;
  repo: GiteaRepo;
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
  const results = await Promise.all(
    carriers.map(async (carrier) => {
      const { token, error } = await tokenFor(carrier);
      try {
        const repos = await giteaListOrgRepos(carrier, org, token || undefined);
        return { carrier, token, repos, warn: error };
      } catch (err) {
        const repos: GiteaRepo[] = [];
        return {
          carrier,
          token,
          repos,
          warn: error ?? `${carrier.url}：${String((err as Error)?.message ?? err)}`,
        };
      }
    }),
  );
  for (const result of results) {
    if (result.warn) errors.push(result.warn);
    for (const repo of result.repos) {
      if (repo.archived) continue;
      const list = groups.get(repo.name) ?? [];
      list.push({ carrier: result.carrier, token: result.token, repo });
      groups.set(repo.name, list);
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
    publisher: canonicalGitPublisher(org),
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
  rec.sha256 = recordDigest(rec);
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

interface LocalRow {
  publisher: string;
  id: string;
  version: number;
  at: number;
  delivery?: string;
}

function rowsOf(raw: unknown): LocalRow[] {
  if (!Array.isArray(raw)) return [];
  const out: LocalRow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const publisher = typeof o.publisher === "string" ? o.publisher : "";
    const id = typeof o.id === "string" ? o.id : "";
    if (!publisher || !id) continue;
    out.push({
      publisher,
      id,
      version: typeof o.version === "number" && Number.isFinite(o.version) ? o.version : 0,
      at: typeof o.at === "number" && Number.isFinite(o.at) ? o.at : 0,
      delivery: typeof o.delivery === "string" ? o.delivery : undefined,
    });
  }
  return out;
}

function keyOfGit(publisher: string, id: string): string {
  return `${gitPublisherKey(publisher)}\u0000${id}`;
}

function tombMapOf(tombstones: LocalRow[]): Map<string, LocalRow> {
  const out = new Map<string, LocalRow>();
  for (const tomb of tombstones) {
    const k = keyOfGit(tomb.publisher, tomb.id);
    const prev = out.get(k);
    if (!prev || tomb.version > prev.version || (tomb.version === prev.version && tomb.at > prev.at)) {
      out.set(k, tomb);
    }
  }
  return out;
}

function liftAboveTombstones(
  records: MarketRecord[],
  published: LocalRow[],
  tombByKey: Map<string, LocalRow>,
): MarketRecord[] {
  const toWrite: MarketRecord[] = [];
  for (const rec of records) {
    const tomb = tombByKey.get(keyOfGit(rec.publisher, rec.id));
    if (tomb && (rec.version < tomb.version || (rec.version === tomb.version && rec.at <= tomb.at))) {
      rec.version = tomb.version + 1;
      rec.at = Math.max(tomb.at + 1, rec.at);
      rec.sha256 = recordDigest(rec);
    }
    const same = published.some(
      (p) =>
        gitPublisherKey(p.publisher) === gitPublisherKey(rec.publisher) &&
        p.id === rec.id &&
        p.version === rec.version &&
        p.at === rec.at,
    );
    if (!same) toWrite.push(rec);
  }
  return toWrite;
}

async function cleanupStale(
  host: PeerHost,
  prefix: string,
  published: LocalRow[],
  present: Set<string>,
  tombByKey: Map<string, LocalRow>,
): Promise<void> {
  for (const old of published) {
    if (gitPublisherKey(old.publisher) !== gitPublisherKey(prefix) || old.delivery !== "git") continue;
    const k = keyOfGit(old.publisher, old.id);
    if (present.has(k)) continue;
    const tomb = tombByKey.get(k);
    if (tomb && (tomb.version > old.version || (tomb.version === old.version && tomb.at >= old.at))) continue;
    const frame = {
      schema: SCHEMA,
      action: "delete",
      publisher: old.publisher,
      id: old.id,
      version: old.version + 1,
      at: Math.max(Date.now(), old.at + 1),
    };
    try {
      await host.marketPublishLocal(frameOf(frame));
    } catch {
      /* 下次打开再清理 */
    }
  }
}

/**
 * 枚举结果同步进本机 peer manifest：
 * - 仍在的仓库：写 mirror 记录；本地已有墓碑且压着它时把 version/at 抬到墓碑之上（unarchive / 改名复活）。
 * - 这次没枚举到的 git:<org> 旧记录：发 delete 墓碑，否则 archive / 删仓后市场页仍会从本机 manifest 读到它。
 */
async function syncManifest(host: PeerHost, org: string, records: MarketRecord[], cleanup: boolean): Promise<void> {
  let raw: unknown = {};
  try {
    raw = await host.marketManifestLocal();
  } catch {
    /* 读不到本机 manifest 时只做双写，不做清理 */
  }
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const published = rowsOf(obj.published);
  const tombByKey = tombMapOf(rowsOf(obj.tombstones));
  const toWrite = liftAboveTombstones(records, published, tombByKey);
  if (toWrite.length) await dualWrite(host, toWrite);
  if (!cleanup) return;
  const present = new Set(records.map((r) => keyOfGit(r.publisher, r.id)));
  await cleanupStale(host, canonicalGitPublisher(org), published, present, tombByKey);
}

export interface GitCatalogResult {
  records: MarketRecord[];
  errors: string[];
  /** 配置里的组织（已配上载体时才有），供调用方按规范 publisher 过滤别的节点留下的旧记录。 */
  org?: string;
  /** 枚举完整成功时才有：这次在组织里看到的未归档仓库名。undefined = 枚举不全，别拿它判断删仓。 */
  present?: string[];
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
  const complete = errors.length === 0;
  if (host && (out.length || complete)) await syncManifest(host, cfg.org, out, complete);
  return { records: out, errors, org: cfg.org, ...(complete ? { present: names } : {}) };
}
